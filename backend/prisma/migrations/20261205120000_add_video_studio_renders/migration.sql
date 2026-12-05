ALTER TABLE "EpisodeRender"
ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'episode',
ADD COLUMN "studioSpec" JSONB;

CREATE INDEX "EpisodeRender_kind_createdAt_idx" ON "EpisodeRender"("kind", "createdAt");
