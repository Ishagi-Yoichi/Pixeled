import prisma from "../../lib/prisma.js";
import { createSignedImageUrl } from "../../services/imageProcessor.js";

export async function ReadImageStatus(req, res) {
  const image = await prisma.image.findUnique({
    where: { id: req.params.id, ownerId: req.clerkUserId },
    select: {
      id: true,
      status: true,
      filename: true,
      exportFormat: true,
      versions: {
        where: { type: "edited" },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { key: true },
      },
    },
  });

  if (!image) return res.status(404).json({ error: "Image not found." });

  const edited = image.status === "COMPLETED" ? image.versions[0] : null;
  const downloadUrl = edited ? await createSignedImageUrl(edited.key) : null;

  return res.json({
    imageId: image.id,
    status: image.status,
    downloadUrl,
    filename: image.filename,
    exportFormat: image.exportFormat,
  });
}
