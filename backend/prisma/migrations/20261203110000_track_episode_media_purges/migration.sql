ALTER TABLE "EpisodeProject" ADD COLUMN "purgedAt" TIMESTAMP(3);
CREATE INDEX "EpisodeProject_purgedAt_expiresAt_idx" ON "EpisodeProject"("purgedAt", "expiresAt");
