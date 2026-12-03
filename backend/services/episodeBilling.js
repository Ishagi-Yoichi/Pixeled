export const CREATOR_CYCLE_CREDITS = 120;
export const TOPUP_CREDITS = 60;

export class EpisodeBillingError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "EpisodeBillingError";
    this.status = status;
  }
}

export function lockEpisodeBilling(tx, ownerId) {
  return tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${ownerId}, 0))`;
}

function spendableGrants(ownerId, now) {
  return {
    ownerId,
    remaining: { gt: 0 },
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
  };
}

export async function readEpisodeBilling(tx, ownerId) {
  const now = new Date();
  const [account, grants, trial] = await Promise.all([
    tx.episodeBillingAccount.findUnique({ where: { ownerId } }),
    tx.episodeCreditGrant.findMany({
      where: spendableGrants(ownerId, now),
      select: { kind: true, remaining: true },
    }),
    tx.episodeCreditReservation.findUnique({
      where: { trialKey: ownerId },
      select: { renderId: true },
    }),
  ]);

  return {
    paid: account?.paidThrough > now || grants.some((grant) => grant.kind === "TOPUP"),
    balance: grants.reduce((total, grant) => total + grant.remaining, 0),
    subscriptionStatus: account?.subscriptionStatus ?? null,
    paidThrough: account?.paidThrough ?? null,
    trialAvailable: !trial,
    hasBillingCustomer: Boolean(account?.stripeCustomerId),
  };
}

export async function getEpisodeAccess(tx, ownerId) {
  const { paid, balance } = await readEpisodeBilling(tx, ownerId);
  return { paid, balance };
}

export async function reserveEpisodeCredits(tx, { ownerId, renderId, credits, paid }) {
  if (!Number.isSafeInteger(credits) || credits < 0 || (paid && credits === 0)) {
    throw new EpisodeBillingError(400, "Invalid episode credit estimate.");
  }

  await lockEpisodeBilling(tx, ownerId);
  const existing = await tx.episodeCreditReservation.findUnique({ where: { renderId } });
  if (existing) {
    if (existing.ownerId === ownerId && existing.status !== "REFUNDED" && existing.credits === (paid ? credits : 0)) {
      return existing;
    }
    throw new EpisodeBillingError(409, "This episode already has a credit reservation.");
  }

  const access = await readEpisodeBilling(tx, ownerId);
  if (paid !== access.paid) {
    throw new EpisodeBillingError(409, "Your billing access changed. Refresh and try again.");
  }

  if (!paid) {
    if (!access.trialAvailable) {
      throw new EpisodeBillingError(402, "Your free episode has already been used.");
    }
    await tx.episodeBillingAccount.upsert({
      where: { ownerId },
      update: {},
      create: { ownerId },
    });

    return tx.episodeCreditReservation.create({
      data: { renderId, ownerId, credits: 0, trialKey: ownerId },
    });
  }

  if (access.balance < credits) {
    throw new EpisodeBillingError(402, "You do not have enough credits for this episode.");
  }

  const grants = await tx.episodeCreditGrant.findMany({
    where: spendableGrants(ownerId, new Date()),
    orderBy: [{ expiresAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }, { id: "asc" }],
    select: { id: true, remaining: true },
  });
  let remaining = credits;
  const allocations = [];
  for (const grant of grants) {
    const amount = Math.min(remaining, grant.remaining);
    await tx.episodeCreditGrant.update({
      where: { id: grant.id },
      data: { remaining: { decrement: amount } },
    });
    allocations.push({ grantId: grant.id, credits: amount });
    remaining -= amount;
    if (remaining === 0) break;
  }

  if (remaining !== 0) {
    throw new EpisodeBillingError(402, "You do not have enough unexpired credits for this episode.");
  }

  return tx.episodeCreditReservation.create({
    data: { renderId, ownerId, credits, allocations: { create: allocations } },
  });
}

export async function finalizeEpisodeCredits(tx, renderId, { refund }) {
  const reservation = await tx.episodeCreditReservation.findUnique({
    where: { renderId },
    include: { allocations: true },
  });
  if (!reservation || reservation.status !== "RESERVED") return false;

  await lockEpisodeBilling(tx, reservation.ownerId);
  const outcome = await tx.episodeCreditReservation.updateMany({
    where: { renderId, status: "RESERVED" },
    data: refund ? { status: "REFUNDED", trialKey: null } : { status: "SETTLED" },
  });
  if (!outcome.count) return false;

  if (refund) {
    for (const allocation of reservation.allocations) {
      await tx.episodeCreditGrant.update({
        where: { id: allocation.grantId },
        data: { remaining: { increment: allocation.credits } },
      });
    }
  }
  return true;
}
