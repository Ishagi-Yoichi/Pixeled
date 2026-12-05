import { randomUUID } from "node:crypto";
import { Router } from "express";
import prisma from "../lib/prisma.js";
import {
  EpisodeError, MAX_SOURCE_SECONDS, MAX_TRIAL_SOURCE_SECONDS, parseEpisodeSource, parseRender, parseTemplate, renderCreditCost,
} from "../services/episodeSpec.js";
import { abortUpload, beginUpload, finishUpload, signOutput, uploadParts } from "../services/episodeStorage.js";
import { STUDIO_LIMITS, parseStudioRender, studioEnabled, studioQuota } from "../services/studioVideoSpec.js";
import {
  EpisodeBillingError, finalizeEpisodeCredits, lockEpisodeBilling, readEpisodeBilling, reserveEpisodeCredits,
} from "../services/episodeBilling.js";

const dayMs = 24 * 60 * 60 * 1000;
const active = ["PENDING", "PROCESSING"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const renderSelection = {
  id: true, kind: true, status: true, progress: true, error: true, clips: true, formats: true,
  credits: true, createdAt: true, resolution: true,
};
const projectSelection = {
  id: true, title: true, sourceETag: true, contentType: true, size: true, expiresAt: true,
  renders: { select: renderSelection, orderBy: { createdAt: "desc" }, take: 5 },
};

export const episodeRouter = Router();

function handle(callback) {
  return async (req, res) => {
    try {
      return await callback(req, res);
    } catch (error) {
      if (error instanceof EpisodeError || error instanceof EpisodeBillingError) {
        return res.status(error.status).json({ error: error.message });
      }
      console.error("Episode request failed:", error.code || error.name);
      return res.status(500).json({ error: "The episode request could not be completed." });
    }
  };
}

async function ownedProject(req) {
  const project = await prisma.episodeProject.findFirst({
    where: { id: req.params.projectId, ownerId: req.clerkUserId, expiresAt: { gt: new Date() } },
  });
  if (!project) throw new EpisodeError("Episode project not found.", 404);
  return project;
}

function renderWhere(req, project) {
  return { id: req.params.renderId, projectId: project.id };
}

function requireCloudAccess(access) {
  if (!access.paid && !access.trialAvailable) {
    throw new EpisodeError("Your cloud trial has been used. Choose a paid plan to continue.", 402);
  }
  if (access.paid && access.balance < 1) throw new EpisodeError("Top up your credits before starting another project.", 402);
}

episodeRouter.use((_req, res, next) => {
  if (process.env.EPISODE_ENABLED !== "true") {
    return res.status(503).json({ error: "Cloud video rendering is currently unavailable." });
  }
  next();
});

episodeRouter.get("/projects", handle(async (req, res) => {
  const projects = await prisma.episodeProject.findMany({
    where: { ownerId: req.clerkUserId, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" }, select: projectSelection, take: 30,
  });
  return res.json({ projects });
}));

function requireStudio() {
  if (!studioEnabled()) throw new EpisodeError("Video Studio cloud exports are currently unavailable.", 503);
}

episodeRouter.get("/studio/access", handle(async (req, res) => {
  requireStudio();
  return res.json({ limits: STUDIO_LIMITS, remaining: await studioQuota(prisma, req.clerkUserId) });
}));

async function createSource(req, res, studio) {
  if (studio) requireStudio();
  const source = parseEpisodeSource(req.body ?? {});
  const id = studio ? req.body.id : randomUUID();
  if (typeof id !== "string" || !uuid.test(id)) throw new EpisodeError("A source request ID is required.");
  const sourceKey = `episodes/${id}/source`;
  const project = await prisma.$transaction(async (tx) => {
    await lockEpisodeBilling(tx, req.clerkUserId);
    if (studio) {
      const existing = await tx.episodeProject.findFirst({ where: { id, ownerId: req.clerkUserId } });
      if (existing) {
        if (existing.expiresAt <= new Date()) throw new EpisodeError("This upload has expired. Start a new upload.", 410);
        if (existing.size !== source.size || existing.contentType !== source.contentType) {
          throw new EpisodeError("Choose the same source file to resume the upload.", 409);
        }
        return existing;
      }
    }
    const access = await readEpisodeBilling(tx, req.clerkUserId);
    if (!studio) requireCloudAccess(access);
    const recent = await tx.episodeProject.count({
      where: { ownerId: req.clerkUserId, createdAt: { gte: new Date(Date.now() - dayMs) } },
    });
    if (recent >= (access.paid ? 10 : 3)) throw new EpisodeError("Daily source upload limit reached.", 429);
    return tx.episodeProject.create({
      data: { ...source, id, sourceKey, ownerId: req.clerkUserId,
        expiresAt: new Date(Date.now() + dayMs * (!studio && access.paid ? 30 : 1)) },
    });
  });
  if (project.sourceETag) return res.json({ id, parts: [], ready: true });
  if (project.uploadId) return res.json({ id, parts: await uploadParts(project, true) });
  const uploadId = await beginUpload(project.sourceKey, source.contentType);
  let assigned;
  try {
    assigned = await prisma.episodeProject.updateMany({ where: { id, uploadId: null, sourceETag: null }, data: { uploadId } });
  } catch (error) {
    await abortUpload({ ...project, uploadId }).catch(() => {});
    throw error;
  }
  if (!assigned.count) {
    await abortUpload({ ...project, uploadId }).catch(() => {});
    const resumed = await prisma.episodeProject.findUniqueOrThrow({ where: { id } });
    return resumed.sourceETag ? res.json({ id, parts: [], ready: true }) : res.json({ id, parts: await uploadParts(resumed, true) });
  }
  return res.status(201).json({ id, parts: await uploadParts({ ...project, uploadId }) });
}

episodeRouter.post("/projects", handle((req, res) => createSource(req, res, false)));
episodeRouter.post("/studio/projects", handle((req, res) => createSource(req, res, true)));

episodeRouter.get("/projects/:projectId/parts", handle(async (req, res) => {
  const project = await ownedProject(req);
  if (!project.uploadId) throw new EpisodeError("There is no active upload for this source.", 409);
  return res.json({ parts: await uploadParts(project, true) });
}));

episodeRouter.post("/projects/:projectId/complete", handle(async (req, res) => {
  const project = await ownedProject(req);
  if (project.sourceETag) return res.json({ ready: true });
  if (!project.uploadId) throw new EpisodeError("There is no active upload for this source.", 409);
  const sourceETag = await finishUpload(project);
  await prisma.episodeProject.update({
    where: { id: project.id }, data: { sourceETag, uploadId: null },
  });
  return res.json({ ready: true });
}));

episodeRouter.get("/templates", handle(async (req, res) => {
  const templates = await prisma.showTemplate.findMany({
    where: { ownerId: req.clerkUserId },
    select: { id: true, name: true, showName: true, accent: true },
    orderBy: { name: "asc" },
  });
  return res.json({ templates });
}));

episodeRouter.post("/templates", handle(async (req, res) => {
  const draft = parseTemplate(req.body);
  const template = await prisma.$transaction(async (tx) => {
    const ownerId = req.clerkUserId;
    await lockEpisodeBilling(tx, ownerId);
    if (!(await readEpisodeBilling(tx, ownerId)).paid) {
      throw new EpisodeError("Saving show templates requires paid access.", 402);
    }
    const where = { ownerId_name: { ownerId, name: draft.name } };
    if (await tx.showTemplate.count({ where: { ownerId } }) >= 20 && !await tx.showTemplate.findUnique({ where })) {
      throw new EpisodeError("You can save up to 20 show templates.", 409);
    }
    return tx.showTemplate.upsert({ where, update: draft, create: { ...draft, ownerId },
      select: { id: true, name: true, showName: true, accent: true } });
  });
  return res.status(201).json(template);
}));

episodeRouter.post("/projects/:projectId/renders", handle(async (req, res) => {
  const project = await ownedProject(req);
  if (!project.sourceETag) throw new EpisodeError("Finish the upload before rendering.", 409);
  if (project.expiresAt.getTime() - Date.now() < 30 * 60 * 1000) {
    throw new EpisodeError("This source is too close to expiration. Upload it again to create a new render.", 409);
  }
  const { requestId, templateId } = req.body ?? {};
  if (typeof requestId !== "string" || !uuid.test(requestId)) {
    throw new EpisodeError("A render request ID is required.");
  }
  const spec = parseRender(req.body);
  const render = await prisma.$transaction(async (tx) => {
    const ownerId = req.clerkUserId;
    await lockEpisodeBilling(tx, ownerId);
    const existing = await tx.episodeRender.findUnique({ where: { projectId_requestId: { projectId: project.id, requestId } },
      select: renderSelection });
    if (existing) {
      if (existing.kind !== "episode") throw new EpisodeError("The request ID is already in use.", 409);
      return existing;
    }
    const access = await readEpisodeBilling(tx, ownerId);
    requireCloudAccess(access);
    const inFlight = await tx.episodeRender.count({
      where: { project: { ownerId }, status: { in: active } },
    });
    if (inFlight >= (access.paid ? 2 : 1)) throw new EpisodeError("Wait for an active render to finish.", 409);
    if (!access.paid) {
      if (spec.clips.length > 1 || spec.formats.join() !== "vertical" || templateId) {
        throw new EpisodeError("The free trial includes one vertical clip at 720p.");
      }
      const today = new Date(Date.now() - dayMs);
      const attempts = await tx.episodeRender.count({
        where: { project: { ownerId }, resolution: 720, createdAt: { gte: today } },
      });
      if (attempts >= 3) throw new EpisodeError("Daily trial render limit reached.", 429);
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('pixeled-episode-admission'), 0)`;
      const trialCount = await tx.episodeRender.count({ where: { resolution: 720, createdAt: { gte: today } } });
      const trialLimit = Number(process.env.EPISODE_DAILY_TRIAL_LIMIT || 25);
      if (trialCount >= trialLimit || !Number.isSafeInteger(trialLimit) || trialLimit < 1) {
        throw new EpisodeError("The trial queue reached its daily limit. Try again tomorrow.", 429);
      }
    }
    const storedTemplate = templateId ? await tx.showTemplate.findFirst({
      where: { id: templateId, ownerId }, select: { name: true, showName: true, accent: true },
    }) : null;
    if (templateId && !storedTemplate) throw new EpisodeError("Show template not found.", 404);
    const template = storedTemplate || { name: "Default", showName: "", accent: "#FBBF24" };
    const credits = access.paid ? renderCreditCost(spec) : 0;
    const created = await tx.episodeRender.create({
      data: { projectId: project.id, requestId, ...spec, template, resolution: access.paid ? 1080 : 720,
        maxSourceSeconds: access.paid ? MAX_SOURCE_SECONDS : MAX_TRIAL_SOURCE_SECONDS,
        credits, priority: access.paid },
      select: renderSelection,
    });
    await reserveEpisodeCredits(tx, { ownerId, renderId: created.id, credits, paid: access.paid });
    if (access.paid) {
      await tx.episodeProject.update({
        where: { id: project.id }, data: { expiresAt: new Date(Date.now() + 30 * dayMs) },
      });
    }
    return created;
  });
  return res.status(202).json(render);
}));

episodeRouter.post("/projects/:projectId/studio-renders", handle(async (req, res) => {
  requireStudio();
  const project = await ownedProject(req);
  if (!project.sourceETag) throw new EpisodeError("Finish uploading the source before rendering.", 409);
  if (project.expiresAt.getTime() - Date.now() < 30 * 60_000) throw new EpisodeError("Upload the source again to create a new export.", 409);
  const requestId = req.body?.requestId;
  if (typeof requestId !== "string" || !uuid.test(requestId)) throw new EpisodeError("A render request ID is required.");
  const studioSpec = parseStudioRender(req.body?.spec);
  const render = await prisma.$transaction(async (tx) => {
    const ownerId = req.clerkUserId;
    await lockEpisodeBilling(tx, ownerId);
    const existing = await tx.episodeRender.findUnique({ where: { projectId_requestId: { projectId: project.id, requestId } }, select: renderSelection });
    if (existing) {
      if (existing.kind !== "studio") throw new EpisodeError("The request ID is already in use.", 409);
      return existing;
    }
    if (await tx.episodeRender.count({ where: { project: { ownerId }, status: { in: active } } })) {
      throw new EpisodeError("Wait for the active render to finish.", 409);
    }
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('pixeled-video-studio-admission'), 0)`;
    if (await studioQuota(tx, ownerId) < 1) throw new EpisodeError("Today's free cloud allowance has been used.", 429);
    return tx.episodeRender.create({
      data: { projectId: project.id, requestId, kind: "studio", studioSpec, clips: [], formats: [], template: {},
        resolution: studioSpec.resolution, maxSourceSeconds: STUDIO_LIMITS.sourceSeconds, credits: 0 },
      select: renderSelection,
    });
  });
  return res.status(202).json(render);
}));

episodeRouter.get("/projects/:projectId/renders/:renderId", handle(async (req, res) => {
  const project = await ownedProject(req);
  const render = await prisma.episodeRender.findFirst({
    where: renderWhere(req, project), select: { ...renderSelection, outputs: true },
  });
  if (!render) throw new EpisodeError("Render not found.", 404);
  return res.json({ ...render, outputs: render.outputs?.map(({ name, contentType }) => ({ name, contentType })) });
}));

episodeRouter.get("/projects/:projectId/renders/:renderId/download/:filename", handle(async (req, res) => {
  const project = await ownedProject(req);
  const render = await prisma.episodeRender.findFirst({
    where: { ...renderWhere(req, project), status: "COMPLETED" }, select: { outputs: true },
  });
  const output = render?.outputs?.find((entry) => entry.name === req.params.filename);
  if (!output) throw new EpisodeError("Output not found.", 404);
  return res.json({ url: await signOutput(output.key, output.name, project.expiresAt) });
}));

episodeRouter.post("/projects/:projectId/renders/:renderId/cancel", handle(async (req, res) => {
  const project = await ownedProject(req);
  const changed = await prisma.$transaction(async (tx) => {
    await lockEpisodeBilling(tx, req.clerkUserId);
    const result = await tx.episodeRender.updateMany({
      where: { ...renderWhere(req, project), status: { in: active } },
      data: { status: "CANCELED", processingToken: null },
    });
    if (result.count) await finalizeEpisodeCredits(tx, req.params.renderId, { refund: true });
    return result;
  });
  if (!changed.count) throw new EpisodeError("This render is no longer active.", 409);
  return res.json({ status: "CANCELED" });
}));
