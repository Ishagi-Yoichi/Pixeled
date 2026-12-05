import { createReadStream, createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand,
  DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command,
  ListPartsCommand, UploadPartCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createObjectStorageClient } from "../storage.js";
import { EpisodeError, MULTIPART_SIZE } from "./episodeSpec.js";

const UPLOAD_URL_SECONDS = 15 * 60;
const DOWNLOAD_URL_SECONDS = 5 * 60;

function bucket() {
  return process.env.EPISODE_BUCKET || process.env.FILEBASE_BUCKET || "pixeled";
}

let s3;
function client() {
  s3 ??= createObjectStorageClient({
    endpoint: process.env.EPISODE_S3_ENDPOINT || "https://s3.filebase.com",
    region: process.env.EPISODE_S3_REGION || "us-east-1",
    accessKeyId: process.env.EPISODE_S3_ACCESS_KEY,
    secretAccessKey: process.env.EPISODE_S3_SECRET_KEY,
  });
  return s3;
}

function object(key) {
  return { Bucket: bucket(), Key: key };
}

function multipart(project) {
  return { ...object(project.sourceKey), UploadId: project.uploadId };
}

export async function beginUpload(sourceKey, contentType) {
  const response = await client().send(new CreateMultipartUploadCommand({
    ...object(sourceKey), ContentType: contentType,
  }));
  if (!response.UploadId) throw new Error("Storage did not start the multipart upload.");
  return response.UploadId;
}

export async function uploadParts(project, resume = false) {
  const expiresIn = Math.min(UPLOAD_URL_SECONDS, Math.floor((project.expiresAt.getTime() - Date.now()) / 1000));
  if (expiresIn < 1) throw new EpisodeError("The upload has expired.", 410);
  const count = Math.ceil(project.size / MULTIPART_SIZE);
  const completed = new Map();
  if (resume) {
    const { Parts = [] } = await client().send(new ListPartsCommand(multipart(project)));
    for (const part of Parts) if (part.ETag) completed.set(part.PartNumber, part.Size);
  }
  return Promise.all(Array.from({ length: count }, async (_, i) => {
    const start = i * MULTIPART_SIZE;
    const end = Math.min(project.size, start + MULTIPART_SIZE);
    const partNumber = i + 1;
    const command = new UploadPartCommand({
      ...multipart(project), PartNumber: partNumber, ContentLength: end - start,
    });
    return { start, end, uploaded: completed.get(partNumber) === end - start, url: await getSignedUrl(client(), command, {
      expiresIn, signableHeaders: new Set(["content-length"]),
    }) };
  }));
}

export async function finishUpload(project) {
  try {
    const { Parts = [], IsTruncated } = await client().send(new ListPartsCommand(multipart(project)));
    if (IsTruncated || Parts.length !== Math.ceil(project.size / MULTIPART_SIZE) ||
        Parts.some((part, i) => part.PartNumber !== i + 1 || !part.ETag ||
          part.Size !== Math.min(MULTIPART_SIZE, project.size - i * MULTIPART_SIZE))) {
      throw new EpisodeError("The video upload is incomplete. Upload all parts before rendering.", 409);
    }
    await client().send(new CompleteMultipartUploadCommand({
      ...multipart(project), MultipartUpload: { Parts: Parts.map(({ PartNumber, ETag }) => ({ PartNumber, ETag })) },
    }));
  } catch (error) {
    if (error.name !== "NoSuchUpload") throw error;
    // Completion may have succeeded before the API response or database write was interrupted.
  }
  const { ETag, ContentLength } = await client().send(new HeadObjectCommand(object(project.sourceKey)));
  if (!ETag || ContentLength !== project.size) throw new EpisodeError("The completed video does not match the upload.", 409);
  return ETag;
}

export async function abortUpload(project, signal) {
  if (!project.uploadId) return;
  try {
    await client().send(new AbortMultipartUploadCommand(multipart(project)), { abortSignal: signal });
  } catch (error) {
    if (error.name !== "NoSuchUpload") throw error;
  }
}

export async function downloadSource(project, destination, signal) {
  const { Body, ContentLength } = await client().send(new GetObjectCommand({
    ...object(project.sourceKey), IfMatch: project.sourceETag,
  }), { abortSignal: signal });
  if (ContentLength !== project.size) {
    Body?.destroy();
    throw new EpisodeError("The source file changed after upload.");
  }
  let received = 0;
  const limit = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received > project.size) callback(new EpisodeError("The source file exceeds its expected size."));
      else callback(null, chunk);
    },
  });
  await pipeline(Body, limit, createWriteStream(destination), { signal });
  if (received !== project.size) throw new EpisodeError("The source file was incomplete.");
}

export async function saveOutput(filename, key, contentType, signal) {
  signal?.throwIfAborted();
  const { size } = await stat(filename);
  const upload = new Upload({
    client: client(),
    params: { ...object(key), Body: createReadStream(filename), ContentType: contentType, ContentLength: size },
    queueSize: 1,
  });
  const abort = () => { void upload.abort(); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) await upload.abort();
    await upload.done();
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

export function signOutput(key, filename, expiresAt) {
  const expiresIn = Math.min(DOWNLOAD_URL_SECONDS, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  if (expiresIn < 1) throw new EpisodeError("These outputs have expired.", 410);
  return getSignedUrl(client(), new GetObjectCommand({
    ...object(key), ResponseContentDisposition: `attachment; filename="${filename}"`,
  }), { expiresIn });
}

export async function deleteProjectFiles(project, signal) {
  await abortUpload(project, signal);
  const prefix = project.sourceKey.slice(0, project.sourceKey.lastIndexOf("/") + 1);
  let continuation;
  do {
    const result = await client().send(new ListObjectsV2Command({
      Bucket: bucket(), Prefix: prefix, ContinuationToken: continuation,
    }), { abortSignal: signal });
    if (result.Contents?.length) {
      const removed = await client().send(new DeleteObjectsCommand({
        Bucket: bucket(), Delete: { Objects: result.Contents.map(({ Key }) => ({ Key })) },
      }), { abortSignal: signal });
      if (removed.Errors?.length) throw new Error("Storage failed to delete expired episode media.");
    }
    continuation = result.NextContinuationToken;
  } while (continuation);
}
