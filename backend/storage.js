import "dotenv/config";
import { S3Client } from "@aws-sdk/client-s3";

export function createObjectStorageClient({
  endpoint = "https://s3.filebase.com",
  region = "us-east-1",
  accessKeyId = process.env.FILEBASE_ACCESS_KEY,
  secretAccessKey = process.env.FILEBASE_SECRET_KEY,
} = {}) {
  return new S3Client({
    endpoint,
    region,
    forcePathStyle: true,
    credentials: accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

export default createObjectStorageClient();
