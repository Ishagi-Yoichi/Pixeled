import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import s3 from "../storage.js";
import prisma from "../lib/prisma.js";

const BUCKET = process.env.FILEBASE_BUCKET || "pixeled";
const SIGNED_URL_EXPIRES_SECONDS = 5 * 60;
const MAX_EDGE = 8192;
const MAX_PIXELS = 40_000_000;
const MAX_INPUT_BYTES = 50 * 1024 * 1024;
const SUPPORTED_INPUTS = new Set(["jpeg", "png", "webp"]);
const MAX_PROCESSING_ATTEMPTS = 3;
const IMAGE_JOB_LEASE_MS = 2 * 60_000;

export function normalizeImageEdits(input = {}) {
  const numberOrNull = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0
      ? Math.max(1, Math.round(parsed))
      : null;
  };

  const intWithDefault = (value, fallback) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.round(parsed) : fallback;
  };

  const boolValue = (value) => value === true || value === "true";

  return {
    width: numberOrNull(input.width),
    height: numberOrNull(input.height),
    rotation: ((intWithDefault(input.rotation, 0) % 360) + 360) % 360,
    sharpness: Math.min(200, Math.max(0, intWithDefault(input.sharpness, 0))),
    exportFormat: normalizeFormat(input.exportFormat || input.format || "png"),
    exportQuality: Math.min(
      100,
      Math.max(1, intWithDefault(input.exportQuality || input.quality, 92)),
    ),
    grayscale: boolValue(input.grayscale),
    blur: Math.min(50, Math.max(0, intWithDefault(input.blur, 0))),
    brightness: Math.min(200, Math.max(10, intWithDefault(input.brightness, 100))),
    contrast: Math.min(200, Math.max(10, intWithDefault(input.contrast, 100))),
    flipHorizontal: boolValue(input.flipHorizontal),
    flipVertical: boolValue(input.flipVertical),
  };
}

export function createSignedImageUrl(key) {
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: key }), {
    expiresIn: SIGNED_URL_EXPIRES_SECONDS,
  });
}

export function contentTypeForFormat(format) {
  return `image/${format === "jpg" ? "jpeg" : format}`;
}

export async function uploadOriginalImage({ file, buffer, key }) {
  await new Upload({
    client: s3,
    params: {
      Bucket: BUCKET,
      Key: key,
      Body: buffer,
      ContentType: file.mimetype,
    },
    queueSize: 1,
  }).done();
}

export async function processImageJob({ imageId, dispatchToken }) {
  const now = new Date();
  const pending = {
    id: imageId,
    status: "PENDING",
    processingToken: dispatchToken ?? null,
    ...(!dispatchToken && {
      OR: [{ processingAttempts: 0 }, { nextDispatchAt: { lte: now } }],
    }),
  };
  const processingToken = randomUUID();
  const claim = await prisma.image.updateMany({
    where: { ...pending, processingAttempts: { lt: MAX_PROCESSING_ATTEMPTS } },
    data: {
      status: "PROCESSING",
      processingToken,
      nextDispatchAt: new Date(now.getTime() + IMAGE_JOB_LEASE_MS),
      processingAttempts: { increment: 1 },
    },
  });

  if (!claim.count) {
    await prisma.image.updateMany({
      where: { ...pending, processingAttempts: { gte: MAX_PROCESSING_ATTEMPTS } },
      data: { status: "FAILED", processingToken: null },
    });
    const settled = await prisma.image.findUnique({
      where: { id: imageId },
      select: { status: true },
    });
    return { imageId, status: settled?.status ?? "MISSING" };
  }

  const owner = { id: imageId, status: "PROCESSING", processingToken };
  const image = await prisma.image.findUnique({ where: { id: imageId } });
  if (!image) return { imageId, status: "MISSING" };

  let heartbeat;
  const renew = async () => {
    const result = await prisma.image.updateMany({
      where: { ...owner, nextDispatchAt: { gt: new Date() } },
      data: { nextDispatchAt: new Date(Date.now() + IMAGE_JOB_LEASE_MS) },
    });
    return result.count === 1;
  };
  const keepLeaseAlive = () => {
    heartbeat = setTimeout(async () => {
      try {
        if (await renew() && heartbeat) keepLeaseAlive();
      } catch (error) {
        console.error("Image lease renewal failed:", imageId, error.code || error.name);
        if (heartbeat) keepLeaseAlive();
      }
    }, IMAGE_JOB_LEASE_MS / 4);
    heartbeat.unref();
  };
  keepLeaseAlive();

  try {
    if (image.size > MAX_INPUT_BYTES) throw new Error("Image input is too large");
    const original = await s3.send(
      new GetObjectCommand({
        Bucket: BUCKET,
        Key: image.key,
        Range: `bytes=0-${MAX_INPUT_BYTES}`,
      }),
    );
    if (!original.Body || original.ContentLength > MAX_INPUT_BYTES) {
      original.Body?.destroy();
      throw new Error("Image input is too large or missing");
    }
    const input = Buffer.from(await original.Body.transformToByteArray());
    if (input.length > MAX_INPUT_BYTES) throw new Error("Image input is too large");
    const editedBuffer = await applySharpEdits(input, image);
    const format = normalizeFormat(image.exportFormat);
    const extension = format === "jpeg" ? "jpg" : format;
    const editedKey = `edited/${imageId}.${extension}`;
    if (!(await renew())) return { imageId, status: "SUPERSEDED" };

    await s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: editedKey,
        Body: editedBuffer,
        ContentType: contentTypeForFormat(format),
      }),
    );

    const completed = await prisma.$transaction(async (transaction) => {
      const result = await transaction.image.updateMany({
        where: { ...owner, nextDispatchAt: { gt: new Date() } },
        data: { status: "COMPLETED", processingToken: null },
      });
      if (!result.count) return false;
      await transaction.imageVersion.upsert({
        where: { key: editedKey },
        update: {},
        create: { imageId, type: "edited", key: editedKey, url: editedKey },
      });
      return true;
    });

    return completed
      ? { imageId, key: editedKey, status: "COMPLETED" }
      : { imageId, status: "SUPERSEDED" };
  } catch (error) {
    const retryable = error.retryable === true || error.$retryable
      || error.name === "PrismaClientInitializationError"
      || /^P(?:100[0128]|1017|2024|2034)$/.test(error.code ?? "");
    const retry = Boolean(retryable) && image.processingAttempts < MAX_PROCESSING_ATTEMPTS;
    const status = retry ? "PENDING" : "FAILED";
    const delay = 5_000 * 2 ** (image.processingAttempts - 1);
    const result = await prisma.image.updateMany({
      where: { ...owner, nextDispatchAt: { gt: new Date() } },
      data: {
        status,
        processingToken: null,
        nextDispatchAt: new Date(Date.now() + delay),
      },
    });
    console.error("Image processing attempt failed:", imageId, error.code || error.name, status);
    return { imageId, status: result.count ? status : "SUPERSEDED" };
  } finally {
    clearTimeout(heartbeat);
    heartbeat = undefined;
  }
}

export async function applySharpEdits(inputBuffer, image) {
  const pipeline = sharp(inputBuffer, {
    failOn: "error",
    limitInputPixels: MAX_PIXELS,
  }).autoOrient();
  const metadata = await pipeline.metadata();
  const source = metadata.autoOrient ?? metadata;
  if (!SUPPORTED_INPUTS.has(metadata.format) || (metadata.pages ?? 1) > 1
      || !fitsLimits(source.width, source.height)) {
    throw new Error("Image input is outside supported formats or dimensions");
  }

  const width = image.width
    ?? (image.height ? Math.max(1, Math.round(source.width * image.height / source.height)) : source.width);
  const height = image.height
    ?? (image.width ? Math.max(1, Math.round(source.height * image.width / source.width)) : source.height);
  const radians = image.rotation * Math.PI / 180;
  const sin = Math.abs(Math.sin(radians));
  const cos = Math.abs(Math.cos(radians));
  const rotatedWidth = Math.ceil(width * cos + height * sin - 1e-8);
  const rotatedHeight = Math.ceil(width * sin + height * cos - 1e-8);
  if (!fitsLimits(width, height) || !fitsLimits(rotatedWidth, rotatedHeight)) {
    throw new Error("Image output is outside supported dimensions");
  }

  // Call resize first so Sharp applies resizing in the oriented source axes.
  if (image.width || image.height) pipeline.resize(width, height, { fit: "fill" });
  if (image.flipHorizontal) pipeline.flop();
  if (image.flipVertical) pipeline.flip();
  if (image.rotation) pipeline.rotate(image.rotation, { background: "#00000000" });
  if (image.grayscale) pipeline.grayscale();
  if (image.brightness !== 100 || image.contrast !== 100) {
    const brightness = image.brightness / 100;
    const contrast = image.contrast / 100;
    pipeline.linear(brightness * contrast, 127.5 * (1 - contrast));
  }
  if (image.blur > 0) pipeline.blur(Math.max(0.3, image.blur / 10));
  if (image.sharpness > 0) {
    pipeline.sharpen({
      sigma: 1,
      m1: 0,
      m2: image.sharpness / 25,
      x1: 2,
      y2: 10,
      y3: 20,
    });
  }

  const format = normalizeFormat(image.exportFormat);
  if (format === "jpeg") return pipeline.jpeg({ quality: image.exportQuality, mozjpeg: true }).toBuffer();
  if (format === "webp") return pipeline.webp({ quality: image.exportQuality }).toBuffer();
  return pipeline.png().toBuffer();
}

function fitsLimits(width, height) {
  return Number.isInteger(width) && Number.isInteger(height)
    && width > 0 && height > 0
    && width <= MAX_EDGE && height <= MAX_EDGE
    && width * height <= MAX_PIXELS;
}

function normalizeFormat(format) {
  const normalized = String(format).toLowerCase();
  if (normalized === "jpg") return "jpeg";
  if (["jpeg", "png", "webp"].includes(normalized)) return normalized;
  return "png";
}
