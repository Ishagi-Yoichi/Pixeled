-- Some existing databases already received the account and edit fields via schema push.
CREATE TABLE IF NOT EXISTS "Users" (
    "id" SERIAL NOT NULL,
    "clerk_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Users_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "Users_clerk_id_key" ON "Users"("clerk_id");
CREATE UNIQUE INDEX IF NOT EXISTS "Users_email_key" ON "Users"("email");

ALTER TABLE "Image"
    ADD COLUMN IF NOT EXISTS "grayscale" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "blur" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "brightness" INTEGER NOT NULL DEFAULT 100,
    ADD COLUMN IF NOT EXISTS "contrast" INTEGER NOT NULL DEFAULT 100,
    ADD COLUMN IF NOT EXISTS "flipHorizontal" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "flipVertical" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "processingAttempts" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "nextDispatchAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN "processingToken" TEXT;

CREATE INDEX "Image_status_nextDispatchAt_idx" ON "Image"("status", "nextDispatchAt");
