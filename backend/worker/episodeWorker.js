import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { ZipArchive } from "archiver";
import prisma from "../lib/prisma.js";
import { EpisodeError } from "../services/episodeSpec.js";
import { finalizeEpisodeCredits, lockEpisodeBilling } from "../services/episodeBilling.js";
import { downloadSource, saveOutput } from "../services/episodeStorage.js";
import { probeSource, renderClip } from "../services/nativeVideo.js";
import { renderStudioVideo } from "../services/nativeStudioVideo.js";
import { consumeQueue, publishToQueue } from "../utils/rabbitmq.js";
import { runEpisodeRetention } from "./episodeRetention.js";

const QUEUE = "episode_renders";
const MAX_ATTEMPTS = 3;
const LEASE_MS = 2 * 60_000;
const SWEEP_MS = 2_000;
const REDELIVERY_MS = 60_000;
const TRANSFER_TIMEOUT_MS = 5 * 60_000;
const RENDER_TIMEOUT_MS = 40 * 60_000;
const MAX_OUTPUT_BYTES = 750 * 1024 * 1024;
const ARCHIVE = { name: "episode-pack.zip", contentType: "application/zip" };

function activeProject(now = new Date()) {
  return { expiresAt: { gt: now }, sourceETag: { not: null } };
}

async function recoverJobs() {
  let dispatchCount = 0;
  for (;;) {
    try {
      const now = new Date();
      const jobs = await prisma.episodeRender.findMany({
        where: {
          status: { in: ["PENDING", "PROCESSING"] },
          nextDispatchAt: { lte: now },
          project: activeProject(now),
        },
        orderBy: process.env.EPISODE_PRIORITY_SCHEDULING === "true" && dispatchCount % 5 !== 4
          ? [{ priority: "desc" }, { nextDispatchAt: "asc" }]
          : { nextDispatchAt: "asc" },
        take: 1,
        select: { id: true, status: true, processingToken: true, nextDispatchAt: true },
      });

      for (const job of jobs) {
        const ticket = (job.status === "PENDING" && job.processingToken) || randomUUID();
        const reserved = await prisma.episodeRender.updateMany({
          where: { ...job, project: activeProject() },
          data: {
            status: "PENDING",
            processingToken: ticket,
            nextDispatchAt: new Date(Date.now() + REDELIVERY_MS),
          },
        });
        if (!reserved.count) continue;

        const published = await publishToQueue(QUEUE, { renderId: job.id, ticket });
        if (!published) {
          await prisma.episodeRender.updateMany({
            where: { id: job.id, status: "PENDING", processingToken: ticket },
            data: { nextDispatchAt: new Date(Date.now() + SWEEP_MS) },
          });
          break;
        }
        dispatchCount += 1;
      }
    } catch (error) {
      console.error("Episode dispatch failed:", error.code || error.name);
    }
    await sleep(SWEEP_MS);
  }
}

async function assemblePack(directory, files, signal) {
  const archive = new ZipArchive({ store: true });
  archive.on("warning", (error) => archive.destroy(error));
  const written = pipeline(archive, createWriteStream(path.join(directory, ARCHIVE.name)), { signal });
  for (const { name } of files) archive.file(path.join(directory, name), { name });
  try {
    await Promise.all([written, archive.finalize()]);
  } catch (error) {
    archive.abort();
    throw error;
  }
}

function nextLease(id, token) {
  return {
    id,
    status: "PROCESSING",
    processingToken: token,
    nextDispatchAt: { gt: new Date() },
    project: activeProject(),
  };
}

function startLease(id, token) {
  const controller = new AbortController();
  let validUntil = Date.now() + LEASE_MS;
  let renewing = false;
  const timer = setInterval(async () => {
    if (renewing || controller.signal.aborted) return;
    renewing = true;
    try {
      const until = Date.now() + LEASE_MS;
      const result = await prisma.episodeRender.updateMany({
        where: nextLease(id, token),
        data: { nextDispatchAt: new Date(until) },
      });
      if (result.count) validUntil = until;
      else controller.abort();
    } catch (error) {
      if (Date.now() >= validUntil) controller.abort();
      console.error("Episode lease renewal failed:", id, error.code || error.name);
    } finally {
      renewing = false;
    }
  }, LEASE_MS / 4);
  timer.unref();
  return { signal: controller.signal, stop: () => clearInterval(timer) };
}

function persistProgress(id, token, progress) {
  return prisma.episodeRender.updateMany({
    where: nextLease(id, token),
    data: { progress },
  });
}

function failureMessage(error) {
  if (error instanceof EpisodeError) return error.message;
  return "We couldn't render this episode. Check the source and try submitting it again.";
}

function isTransient(error) {
  return error.retryable === true || Boolean(error.$retryable)
    || error.name === "TimeoutError" || error.name === "AbortError" || error.killed === true
    || ["EIO", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "P1001", "P1002", "P2024", "P2034"].includes(error.code);
}

async function finishRender(where, status, values = {}) {
  const data = { ...values, status, processingToken: null };
  if (status === "PENDING") return prisma.episodeRender.updateMany({ where, data });
  return prisma.$transaction(async (tx) => {
    const render = await tx.episodeRender.findUnique({
      where: { id: where.id },
      select: { project: { select: { ownerId: true } } },
    });
    if (!render) return { count: 0 };
    await lockEpisodeBilling(tx, render.project.ownerId);
    const changed = await tx.episodeRender.updateMany({ where, data });
    if (changed.count) await finalizeEpisodeCredits(tx, where.id, { refund: status !== "COMPLETED" });
    return changed;
  });
}

async function runRender(render, token, directory, signal) {
  const { id, project, clips, formats, template, resolution, maxSourceSeconds } = render;
  const source = "source-video";
  const transferSignal = () => AbortSignal.any([signal, AbortSignal.timeout(TRANSFER_TIMEOUT_MS)]);
  await downloadSource(project, path.join(directory, source), transferSignal());
  const sourceInfo = await probeSource(directory, source, maxSourceSeconds, signal);
  const prefix = project.sourceKey.slice(0, project.sourceKey.lastIndexOf("/") + 1);
  if (render.kind === "studio") {
    let written = Promise.resolve();
    let latest = 5;
    let pending = false;
    const report = (ratio) => {
      latest = Math.floor(5 + ratio * 84);
      if (pending) return;
      pending = true;
      written = persistProgress(id, token, latest).catch((error) => {
        console.warn("Studio progress update failed:", id, error.code || error.name);
      }).finally(() => { pending = false; });
    };
    let output;
    try { output = await renderStudioVideo({ directory, source, sourceInfo, spec: render.studioSpec, signal, report }); }
    finally { await written; }
    if (!(await persistProgress(id, token, 92)).count) return null;
    const key = `${prefix}renders/${id}/${token}/${output.name}`;
    await saveOutput(path.join(directory, output.name), key, output.contentType, transferSignal());
    return [{ ...output, key }];
  }
  const files = [];
  const total = clips.length * formats.length;
  let completed = 0;
  let outputBytes = 0;

  for (const [index, clip] of clips.entries()) {
    for (const format of formats) {
      signal.throwIfAborted();
      const rendered = await renderClip({
        directory, source, sourceInfo, clip, format, resolution, template, index, signal,
      });
      for (const file of rendered) {
        outputBytes += (await stat(path.join(directory, file.name))).size;
        if (outputBytes > MAX_OUTPUT_BYTES) {
          throw new EpisodeError("This episode pack is too large. Choose shorter clips or fewer formats.");
        }
      }
      files.push(...rendered);
      completed += 1;
      const progress = await persistProgress(id, token, Math.floor(10 + (completed / total) * 70));
      if (!progress.count) return null;
    }
  }

  await assemblePack(directory, files, signal);
  const outputs = [];
  for (const { name, contentType } of [...files, ARCHIVE]) {
    signal.throwIfAborted();
    const key = `${prefix}renders/${id}/${token}/${name}`;
    await saveOutput(path.join(directory, name), key, contentType, transferSignal());
    outputs.push({ name, key, contentType });
    const progress = await persistProgress(id, token, Math.floor(80 + (outputs.length / (files.length + 1)) * 19));
    if (!progress.count) return null;
  }
  return outputs;
}

async function handleEpisodeDelivery(message) {
  let data;
  try {
    data = JSON.parse(message.content.toString());
  } catch {
    console.warn("Discarding malformed episode queue message");
    return;
  }
  const { renderId, ticket } = data ?? {};
  if (typeof renderId !== "string" || typeof ticket !== "string") return;

  const pending = {
    id: renderId,
    status: "PENDING",
    processingToken: ticket,
    project: activeProject(),
  };
  const token = randomUUID();
  const claim = await prisma.episodeRender.updateMany({
    where: { ...pending, processingAttempts: { lt: MAX_ATTEMPTS } },
    data: {
      status: "PROCESSING",
      progress: 1,
      error: null,
      processingToken: token,
      processingAttempts: { increment: 1 },
      nextDispatchAt: new Date(Date.now() + LEASE_MS),
    },
  });
  if (!claim.count) {
    await finishRender({ ...pending, processingAttempts: { gte: MAX_ATTEMPTS } }, "FAILED", {
      error: "Processing was interrupted repeatedly. Please submit a new render.",
    });
    return;
  }

  const render = await prisma.episodeRender.findFirst({
    where: nextLease(renderId, token),
    include: { project: true },
  });
  if (!render) return;
  const lease = startLease(renderId, token);
  const processingStarted = Date.now();
  let directory;
  const scratchRoot = path.resolve(tmpdir());
  const scratchPrefix = "pixeled-episode-";
  try {
    directory = await mkdtemp(path.join(scratchRoot, scratchPrefix));
    const signal = AbortSignal.any([lease.signal, AbortSignal.timeout(RENDER_TIMEOUT_MS)]);
    const outputs = await runRender(render, token, directory, signal);
    if (outputs) {
      const completed = await finishRender(nextLease(renderId, token), "COMPLETED", { outputs, progress: 100 });
      if (completed.count) {
        console.info("Episode completed", { renderId, attempt: render.processingAttempts,
          queueWaitMs: processingStarted - render.createdAt.getTime(),
          processingMs: Date.now() - processingStarted, sourceBytes: render.project.size, outputs: outputs.length });
      }
    }
  } catch (error) {
    if (lease.signal.aborted) return;
    console.error("Episode render attempt failed:", renderId, error.code || error.name);
    if (isTransient(error) && render.processingAttempts < MAX_ATTEMPTS) {
      await finishRender(nextLease(renderId, token), "PENDING", {
        progress: 0,
        nextDispatchAt: new Date(Date.now() + 5_000 * 2 ** (render.processingAttempts - 1)),
      });
    } else {
      await finishRender(nextLease(renderId, token), "FAILED", { error: failureMessage(error) });
    }
  } finally {
    lease.stop();
    if (directory && path.dirname(directory) === scratchRoot && path.basename(directory).startsWith(scratchPrefix)) {
      await rm(directory, { recursive: true, force: true }).catch((error) => {
        console.warn("Could not remove episode scratch space:", renderId, error.code || error.name);
      });
    }
  }
}

// A broker reconnect can deliver a second message before the prior callback exits.
// Serialize locally as well as using a prefetch of one.
let activeDelivery = Promise.resolve();
function processDelivery(message) {
  const done = activeDelivery.then(() => handleEpisodeDelivery(message));
  activeDelivery = done.catch(() => {});
  return done;
}

await Promise.all([
  recoverJobs(),
  consumeQueue(QUEUE, processDelivery, { prefetch: 1 }),
  runEpisodeRetention(),
]);
