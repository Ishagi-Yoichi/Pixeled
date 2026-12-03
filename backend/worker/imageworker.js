import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import prisma from "../lib/prisma.js";
import { processImageJob } from "../services/imageProcessor.js";
import { consumeQueue, IMAGE_QUEUE, publishToQueue, sendToQueue } from "../utils/rabbitmq.js";

const DEAD_LETTER_QUEUE = "image_tasks.dead";
const DISPATCH_INTERVAL_MS = 5_000;
const REDISPATCH_AFTER_MS = 60_000;
const DISPATCH_BATCH_SIZE = 25;

async function recoverImageJobs() {
  for (;;) {
    try {
      const jobs = await prisma.image.findMany({
        where: {
          status: { in: ["PENDING", "PROCESSING"] },
          nextDispatchAt: { lte: new Date() },
        },
        orderBy: { nextDispatchAt: "asc" },
        take: DISPATCH_BATCH_SIZE,
        select: { id: true, status: true, nextDispatchAt: true, processingToken: true },
      });

      for (const job of jobs) {
        // Preserve a pending ticket so messages still waiting in the broker remain valid.
        const dispatchToken = job.status === "PENDING" && job.processingToken
          ? job.processingToken
          : randomUUID();
        const reservation = await prisma.image.updateMany({
          where: job,
          data: {
            status: "PENDING",
            processingToken: dispatchToken,
            nextDispatchAt: new Date(Date.now() + REDISPATCH_AFTER_MS),
          },
        });
        if (!reservation.count) continue;
        const queued = await sendToQueue({ imageId: job.id, type: "image-edit", dispatchToken });
        if (!queued) {
          await prisma.image.updateMany({
            where: { id: job.id, status: "PENDING", processingToken: dispatchToken },
            data: { nextDispatchAt: new Date(Date.now() + DISPATCH_INTERVAL_MS) },
          });
          break;
        }
      }
    } catch (error) {
      console.error("Image recovery sweep failed:", error.code || error.name);
    }
    await sleep(DISPATCH_INTERVAL_MS);
  }
}

async function deadLetterImage(data) {
  const published = await publishToQueue(DEAD_LETTER_QUEUE, data);
  if (!published) throw new Error("Could not confirm image dead letter");
}

async function handleImageDelivery(message) {
  let data;
  try {
    data = JSON.parse(message.content.toString());
  } catch {
    await deadLetterImage({ reason: "INVALID_JSON" });
    return;
  }

  if (typeof data?.imageId !== "string" || !data.imageId || data.imageId.length > 100
      || (data.dispatchToken !== undefined && typeof data.dispatchToken !== "string")) {
    await deadLetterImage({ reason: "INVALID_PAYLOAD" });
    return;
  }

  const { imageId, status } = await processImageJob(data);
  if (status === "FAILED" || status === "MISSING") {
    await deadLetterImage({ imageId, reason: status });
  }
}

await Promise.all([
  consumeQueue(IMAGE_QUEUE, handleImageDelivery),
  recoverImageJobs(),
]);
