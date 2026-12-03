import { open } from "node:fs/promises";
import sharp from "sharp";

const MAX_IMAGE_EDGE = 8192;
const MAX_IMAGE_PIXELS = 40_000_000;
const FORMAT = {
  jpeg: { extension: "jpg", contentType: "image/jpeg" },
  png: { extension: "png", contentType: "image/png" },
  webp: { extension: "webp", contentType: "image/webp" },
};

export const IMAGE_UPLOAD_LIMITS = {
  fileSize: 50 * 1024 * 1024,
  files: 1,
  fields: 16,
  parts: 18,
  fieldNameSize: 32,
  fieldSize: 128,
};

export class ImageUploadError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function detectFormat(filePath) {
  const file = await open(filePath, "r");
  const header = Buffer.alloc(12);
  try {
    await file.read(header, 0, header.length, 0);
  } finally {
    await file.close();
  }

  if (header.subarray(0, 3).toString("hex") === "ffd8ff") return "jpeg";
  if (header.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "png";
  if (header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8) === "WEBP") {
    return "webp";
  }

  throw new ImageUploadError(415, "Upload a JPEG, PNG, or WebP image.");
}

function readDimension(value, label) {
  if (value === undefined) return null;
  if (typeof value !== "string" || !/^\d+$/.test(value) || Number(value) < 1) {
    throw new ImageUploadError(400, `${label} must be a positive whole number.`);
  }

  return Number(value);
}

function checkBounds(width, height, label) {
  if (
    width > MAX_IMAGE_EDGE ||
    height > MAX_IMAGE_EDGE ||
    width * height > MAX_IMAGE_PIXELS
  ) {
    throw new ImageUploadError(413, `${label} exceeds 8192 pixels per side or 40 megapixels.`);
  }
}

export async function validateImageUpload(file, fields) {
  const width = readDimension(fields.width, "Width");
  const height = readDimension(fields.height, "Height");
  if (fields.rotation !== undefined && !["0", "90", "180", "270"].includes(fields.rotation)) {
    throw new ImageUploadError(400, "Rotation must be 0, 90, 180, or 270 degrees.");
  }
  checkBounds(width || 1, height || 1, "Export");

  const format = await detectFormat(file.path);
  let metadata;
  try {
    metadata = await sharp(file.path, {
      failOn: "error",
      limitInputPixels: MAX_IMAGE_PIXELS,
    }).metadata();
  } catch {
    throw new ImageUploadError(422, "The image could not be read within the upload limits.");
  }

  if (metadata.format !== format || !metadata.width || !metadata.height) {
    throw new ImageUploadError(422, "The image could not be read.");
  }
  if ((metadata.pages || 1) > 1) {
    throw new ImageUploadError(415, "Upload a single-frame image.");
  }

  const source = metadata.autoOrient ?? metadata;
  checkBounds(source.width, source.height, "Source image");

  const aspectRatio = source.width / source.height;
  const exportWidth = width ?? Math.max(1, Math.round((height ?? source.height) * aspectRatio));
  const exportHeight = height ?? Math.max(1, Math.round((width ?? source.width) / aspectRatio));
  checkBounds(exportWidth, exportHeight, "Export");

  return { ...FORMAT[format], width, height };
}
