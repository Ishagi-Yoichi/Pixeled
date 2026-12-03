import prisma from "../../lib/prisma.js";
import s3 from "../../storage.js";

const DOWNLOAD_TTL_SECONDS = 300;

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
  const downloadUrl = edited
    ? await s3.getSignedUrlPromise("getObject", {
        Bucket: process.env.FILEBASE_BUCKET || "pixeled",
        Key: edited.key,
        Expires: DOWNLOAD_TTL_SECONDS,
      })
    : null;

  return res.json({
    imageId: image.id,
    status: image.status,
    downloadUrl,
    filename: image.filename,
    exportFormat: image.exportFormat,
  });
}
