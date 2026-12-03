import { setTimeout as sleep } from "node:timers/promises";
import prisma from "../lib/prisma.js";
import { finalizeEpisodeCredits } from "../services/episodeBilling.js";
import { deleteProjectFiles } from "../services/episodeStorage.js";

const ACTIVE_STATUSES = ["PENDING", "PROCESSING"];
const SWEEP_INTERVAL_MS = 60_000;
const PURGE_GRACE_MS = 15 * 60_000;
const PURGE_TIMEOUT_MS = 60_000;
const BATCH_SIZE = 10;

async function expireRenders({ id, ownerId }, now) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${ownerId}, 0))`;
    const project = await tx.episodeProject.findFirst({
      where: { id, ownerId, expiresAt: { lte: now }, purgedAt: null },
      select: { id: true },
    });
    if (!project) return false;

    const renders = await tx.episodeRender.findMany({
      where: { projectId: id, status: { in: ACTIVE_STATUSES } },
      select: { id: true },
    });
    for (const render of renders) {
      const canceled = await tx.episodeRender.updateMany({
        where: { id: render.id, status: { in: ACTIVE_STATUSES } },
        data: {
          status: "CANCELED",
          processingToken: null,
          error: "The source expired before the render could finish.",
        },
      });
      if (canceled.count) await finalizeEpisodeCredits(tx, render.id, { refund: true });
    }
    return true;
  });
}

async function purgeProject({ id, ownerId }, cutoff) {
  return prisma.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw`
      SELECT pg_try_advisory_xact_lock(hashtextextended(${`episode-storage:${id}`}, 1)) AS locked
    `;
    if (!lock?.locked) return;

    const project = await tx.episodeProject.findFirst({
      where: {
        id,
        ownerId,
        expiresAt: { lte: cutoff },
        purgedAt: null,
        renders: { none: { status: { in: ACTIVE_STATUSES } } },
      },
      select: { id: true, uploadId: true, sourceKey: true },
    });
    if (!project) return;
    if (project.sourceKey !== `episodes/${id}/source`) {
      throw new Error("Project storage key does not match its expected prefix.");
    }

    // Keep the project-only lock until S3 confirms deletion. The owner lock
    // was released when cancellation and any refund committed.
    const signal = AbortSignal.timeout(PURGE_TIMEOUT_MS);
    await deleteProjectFiles(project, signal);
    signal.throwIfAborted();
    await tx.episodeProject.update({
      where: { id },
      data: { purgedAt: new Date(), uploadId: null },
    });
  }, { timeout: PURGE_TIMEOUT_MS + 15_000 });
}

export async function sweepEpisodeRetention({ now = new Date(), after = null } = {}) {
  const cutoff = new Date(now.getTime() - PURGE_GRACE_MS);
  const projects = await prisma.episodeProject.findMany({
    where: {
      purgedAt: null,
      expiresAt: { lte: now },
      OR: [
        { expiresAt: { lte: cutoff } },
        { renders: { some: { status: { in: ACTIVE_STATUSES } } } },
      ],
      ...(after && {
        AND: [{
          OR: [
            { expiresAt: { gt: after.expiresAt } },
            { expiresAt: after.expiresAt, id: { gt: after.id } },
          ],
        }],
      }),
    },
    select: { id: true, ownerId: true, expiresAt: true },
    orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
    take: BATCH_SIZE,
  });

  for (const project of projects) {
    try {
      const expired = await expireRenders(project, now);
      if (expired && project.expiresAt <= cutoff) await purgeProject(project, cutoff);
    } catch (error) {
      console.error("Episode retention failed:", project.id, error.code || error.name);
    }
  }

  if (projects.length < BATCH_SIZE) return null;
  const { id, expiresAt } = projects.at(-1);
  return { id, expiresAt };
}

export async function runEpisodeRetention() {
  let after = null;
  for (;;) {
    try {
      after = await sweepEpisodeRetention({ after });
    } catch (error) {
      console.error("Episode retention sweep failed:", error.code || error.name);
    }
    await sleep(SWEEP_INTERVAL_MS);
  }
}
