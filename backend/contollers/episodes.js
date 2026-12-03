import { randomUUID } from "node:crypto";
import { Router } from "express";
import prisma from "../lib/prisma.js";
import {
  EpisodeError, MAX_TRIAL_SOURCE_SECONDS, parseEpisodeSource, parseRender, parseTemplate, renderCreditCost,
} from "../services/episodeSpec.js";
import { abortUpload, beginUpload, finishUpload, signOutput, uploadParts } from "../services/episodeStorage.js";

const dayMs = 24 * 60 * 60 * 1000;
const active = ["PENDING", "PROCESSING"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const renderSelection = {
  id: true, status: true, progress: true, error: true, clips: true, formats: true,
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
      if (error instanceof EpisodeError) return res.status(error.status).json({ error: error.message });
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

export function lockEpisodeOwner(tx, ownerId) {
  return tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${ownerId}, 0))`;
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

episodeRouter.post("/projects", handle(async (req, res) => {
  const source = parseEpisodeSource(req.body ?? {});
  const id = randomUUID();
  const sourceKey = `episodes/${id}/source`;
  const project = await prisma.$transaction(async (tx) => {
    await lockEpisodeOwner(tx, req.clerkUserId);
    const recent = await tx.episodeProject.count({
      where: { ownerId: req.clerkUserId, createdAt: { gte: new Date(Date.now() - dayMs) } },
    });
    if (recent >= 5) throw new EpisodeError("Daily source upload limit reached.", 429);
    return tx.episodeProject.create({
      data: { ...source, id, sourceKey, ownerId: req.clerkUserId, expiresAt: new Date(Date.now() + dayMs) },
    });
  });
  const uploadId = await beginUpload(sourceKey, source.contentType);
  try {
    await prisma.episodeProject.update({ where: { id }, data: { uploadId } });
  } catch (error) {
    await abortUpload({ ...project, uploadId }).catch(() => {});
    throw error;
  }
  return res.status(201).json({ id, parts: await uploadParts({ ...project, uploadId }) });
}));

episodeRouter.get("/projects/:projectId/parts", handle(async (req, res) => {
  const project = await ownedProject(req);
  if (!project.uploadId) throw new EpisodeError("There is no active upload for this source.", 409);
  return res.json({ parts: await uploadParts(project) });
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
    await lockEpisodeOwner(tx, ownerId);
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
    await lockEpisodeOwner(tx, ownerId);
    const existing = await tx.episodeRender.findUnique({ where: { projectId_requestId: { projectId: project.id, requestId } },
      select: renderSelection });
    if (existing) return existing;
    const inFlight = await tx.episodeRender.count({
      where: { project: { ownerId }, status: { in: active } },
    });
    if (inFlight >= 1) throw new EpisodeError("Wait for your active render to finish.", 409);
    if (spec.clips.length > 1 || spec.formats.join() !== "vertical") {
      throw new EpisodeError("The pilot supports one vertical clip per render.");
    }
    const storedTemplate = templateId ? await tx.showTemplate.findFirst({
      where: { id: templateId, ownerId }, select: { name: true, showName: true, accent: true },
    }) : null;
    if (templateId && !storedTemplate) throw new EpisodeError("Show template not found.", 404);
    const template = storedTemplate || { name: "Default", showName: "", accent: "#FBBF24" };
    return tx.episodeRender.create({
      data: { projectId: project.id, requestId, ...spec, template, resolution: 720,
        maxSourceSeconds: MAX_TRIAL_SOURCE_SECONDS, credits: renderCreditCost(spec) },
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
  const changed = await prisma.episodeRender.updateMany({
    where: { ...renderWhere(req, project), status: { in: active } },
    data: { status: "CANCELED", processingToken: null },
  });
  if (!changed.count) throw new EpisodeError("This render is no longer active.", 409);
  return res.json({ status: "CANCELED" });
}));
