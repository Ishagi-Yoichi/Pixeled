BEGIN;

CREATE TABLE "EpisodeBillingAccount" (
    "ownerId" TEXT NOT NULL,
    "stripeCustomerId" TEXT,
    "stripeSubscriptionId" TEXT,
    "subscriptionStatus" TEXT,
    "paidThrough" TIMESTAMP(3),
    "subscriptionEventCreatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EpisodeBillingAccount_pkey" PRIMARY KEY ("ownerId")
);

CREATE TABLE "EpisodeCreditGrant" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "credits" INTEGER NOT NULL,
    "remaining" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EpisodeCreditGrant_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EpisodeCreditGrant_balance_check" CHECK ("credits" > 0 AND "remaining" BETWEEN 0 AND "credits"),
    CONSTRAINT "EpisodeCreditGrant_kind_check" CHECK (
        ("kind" = 'MONTHLY' AND "expiresAt" IS NOT NULL) OR ("kind" = 'TOPUP' AND "expiresAt" IS NULL)
    )
);

CREATE TABLE "EpisodeCreditReservation" (
    "renderId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "credits" INTEGER NOT NULL,
    "trialKey" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RESERVED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EpisodeCreditReservation_pkey" PRIMARY KEY ("renderId"),
    CONSTRAINT "EpisodeCreditReservation_status_check" CHECK ("status" IN ('RESERVED', 'SETTLED', 'REFUNDED')),
    CONSTRAINT "EpisodeCreditReservation_trial_check" CHECK (
        ("credits" > 0 AND "trialKey" IS NULL)
        OR ("credits" = 0 AND "trialKey" IS NOT NULL AND "trialKey" = "ownerId" AND "status" <> 'REFUNDED')
        OR ("credits" = 0 AND "trialKey" IS NULL AND "status" = 'REFUNDED')
    )
);

CREATE TABLE "EpisodeCreditAllocation" (
    "renderId" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "credits" INTEGER NOT NULL,

    CONSTRAINT "EpisodeCreditAllocation_pkey" PRIMARY KEY ("renderId", "grantId"),
    CONSTRAINT "EpisodeCreditAllocation_credits_check" CHECK ("credits" > 0)
);

CREATE UNIQUE INDEX "EpisodeBillingAccount_stripeCustomerId_key" ON "EpisodeBillingAccount"("stripeCustomerId");
CREATE UNIQUE INDEX "EpisodeBillingAccount_stripeSubscriptionId_key" ON "EpisodeBillingAccount"("stripeSubscriptionId");
CREATE UNIQUE INDEX "EpisodeCreditGrant_source_key" ON "EpisodeCreditGrant"("source");
CREATE UNIQUE INDEX "EpisodeCreditReservation_trialKey_key" ON "EpisodeCreditReservation"("trialKey");
CREATE INDEX "EpisodeCreditGrant_ownerId_expiresAt_idx" ON "EpisodeCreditGrant"("ownerId", "expiresAt");
CREATE INDEX "EpisodeCreditReservation_ownerId_idx" ON "EpisodeCreditReservation"("ownerId");
CREATE INDEX "EpisodeCreditAllocation_grantId_idx" ON "EpisodeCreditAllocation"("grantId");

ALTER TABLE "EpisodeCreditGrant"
    ADD CONSTRAINT "EpisodeCreditGrant_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "EpisodeBillingAccount"("ownerId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EpisodeCreditReservation"
    ADD CONSTRAINT "EpisodeCreditReservation_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "EpisodeBillingAccount"("ownerId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EpisodeCreditAllocation"
    ADD CONSTRAINT "EpisodeCreditAllocation_renderId_fkey" FOREIGN KEY ("renderId") REFERENCES "EpisodeCreditReservation"("renderId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EpisodeCreditAllocation"
    ADD CONSTRAINT "EpisodeCreditAllocation_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "EpisodeCreditGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Preserve successful trials and the one pending render allowed per account in the pilot.
INSERT INTO "EpisodeBillingAccount" ("ownerId", "updatedAt")
SELECT DISTINCT project."ownerId", CURRENT_TIMESTAMP
FROM "EpisodeRender" AS render
JOIN "EpisodeProject" AS project ON project."id" = render."projectId"
WHERE render."status" IN ('COMPLETED', 'PENDING', 'PROCESSING');

INSERT INTO "EpisodeCreditReservation" ("renderId", "ownerId", "credits", "trialKey", "status", "createdAt")
SELECT DISTINCT ON (project."ownerId")
    render."id", project."ownerId", 0, project."ownerId",
    CASE WHEN render."status" = 'COMPLETED' THEN 'SETTLED' ELSE 'RESERVED' END,
    render."createdAt"
FROM "EpisodeRender" AS render
JOIN "EpisodeProject" AS project ON project."id" = render."projectId"
WHERE render."status" IN ('COMPLETED', 'PENDING', 'PROCESSING')
ORDER BY project."ownerId", (render."status" = 'COMPLETED') DESC, render."createdAt", render."id";

COMMIT;
