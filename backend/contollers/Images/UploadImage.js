import { createReadStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { finished } from "node:stream/promises";
import prisma from "../../lib/prisma.js";
import { sendToQueue } from "../../utils/rabbitmq.js";
import { normalizeImageEdits, uploadOriginalImage } from "../../services/imageProcessor.js";
import { ImageUploadError, validateImageUpload } from "./imageValidation.js";

export async function Upload(req, res) {
  if (!req.file) {
    return res.status(400).json({ error: "Image file is required." });
  }

  try {
    const { contentType, extension, width, height } = await validateImageUpload(
      req.file,
      req.body,
    );
    const edits = normalizeImageEdits(req.body);
    const key = `original/${randomUUID()}.${extension}`;
    const filename = (req.file.originalname || "")
      .replace(/[\x00-\x1f\x7f]/g, "")
      .slice(0, 255) || "image";

    const source = createReadStream(req.file.path);
    const closed = finished(source, { cleanup: true }).catch(() => {});
    try {
      await uploadOriginalImage({ file: { mimetype: contentType }, buffer: source, key });
    } finally {
      source.destroy();
      await closed;
    }

    const image = await prisma.image.create({
      data: {
        ...edits,
        width,
        height,
        key,
        filename,
        contentType,
        size: req.file.size,
        ownerId: req.clerkUserId,
        versions: { create: { type: "original", key, url: key } },
      },
      select: { id: true, status: true },
    });

    let queued = false;
    try {
      queued = await sendToQueue({ imageId: image.id, type: "image-edit" });
    } catch (error) {
      console.warn("Image dispatch deferred:", image.id, error.code || error.name);
    }

    return res.status(202).json({
      message: queued ? "Image queued for processing." : "Image accepted and waiting for dispatch.",
      imageId: image.id,
      status: image.status,
      queued,
      statusUrl: `/image/status/${image.id}`,
    });
  } catch (error) {
    if (error instanceof ImageUploadError) {
      return res.status(error.status).json({ error: error.message });
    }

    console.error("Image upload failed:", error.code || error.name);
    return res.status(500).json({ error: "Could not accept the image." });
  } finally {
    try {
      await unlink(req.file.path);
    } catch (error) {
      if (error.code !== "ENOENT") console.error("Could not remove temporary image:", error.code);
    }
  }
}
