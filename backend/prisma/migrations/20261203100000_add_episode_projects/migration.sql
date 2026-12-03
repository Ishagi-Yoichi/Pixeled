-- CreateEnum
CREATE TYPE "EpisodeStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELED');

-- CreateTable
CREATE TABLE "EpisodeProject" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "uploadId" TEXT,
    "sourceETag" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EpisodeProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShowTemplate" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "showName" TEXT NOT NULL,
    "accent" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShowTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EpisodeRender" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "status" "EpisodeStatus" NOT NULL DEFAULT 'PENDING',
    "clips" JSONB NOT NULL,
    "formats" JSONB NOT NULL,
    "template" JSONB NOT NULL,
    "resolution" INTEGER NOT NULL,
    "maxSourceSeconds" INTEGER NOT NULL,
    "credits" INTEGER NOT NULL,
    "priority" BOOLEAN NOT NULL DEFAULT false,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "outputs" JSONB,
    "processingToken" TEXT,
    "processingAttempts" INTEGER NOT NULL DEFAULT 0,
    "nextDispatchAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EpisodeRender_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EpisodeProject_sourceKey_key" ON "EpisodeProject"("sourceKey");

-- CreateIndex
CREATE INDEX "EpisodeProject_ownerId_createdAt_idx" ON "EpisodeProject"("ownerId", "createdAt");

-- CreateIndex
CREATE INDEX "EpisodeProject_expiresAt_idx" ON "EpisodeProject"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShowTemplate_ownerId_name_key" ON "ShowTemplate"("ownerId", "name");

-- CreateIndex
CREATE INDEX "EpisodeRender_projectId_createdAt_idx" ON "EpisodeRender"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "EpisodeRender_status_nextDispatchAt_idx" ON "EpisodeRender"("status", "nextDispatchAt");

-- CreateIndex
CREATE UNIQUE INDEX "EpisodeRender_projectId_requestId_key" ON "EpisodeRender"("projectId", "requestId");

-- AddForeignKey
ALTER TABLE "EpisodeRender" ADD CONSTRAINT "EpisodeRender_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "EpisodeProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
