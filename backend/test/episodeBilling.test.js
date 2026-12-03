import assert from "node:assert/strict";
import test from "node:test";
import {
  finalizeEpisodeCredits,
  getEpisodeAccess,
  reserveEpisodeCredits,
} from "../services/episodeBilling.js";

const ownerId = "creator";
const later = () => new Date(Date.now() + 3_600_000);
const earlier = () => new Date(Date.now() - 3_600_000);

function ledger({ account = null, grants = [] } = {}) {
  const reservations = new Map();
  const tx = {
    $queryRaw: async (_query, owner) => assert.equal(owner, ownerId),
    episodeBillingAccount: {
      findUnique: async () => account,
      upsert: async ({ create }) => (account ??= create),
    },
    episodeCreditGrant: {
      findMany: async ({ where, orderBy }) => {
        const now = where.OR[1].expiresAt.gt;
        const available = grants.filter((grant) =>
          grant.remaining > 0 && (!grant.expiresAt || grant.expiresAt > now),
        );
        return orderBy
          ? available.sort((left, right) =>
              (left.expiresAt?.getTime() ?? Infinity) - (right.expiresAt?.getTime() ?? Infinity),
            )
          : available;
      },
      update: async ({ where, data }) => {
        const grant = grants.find((entry) => entry.id === where.id);
        grant.remaining += (data.remaining.increment ?? 0) - (data.remaining.decrement ?? 0);
      },
    },
    episodeCreditReservation: {
      findUnique: async ({ where }) => (where.renderId
        ? reservations.get(where.renderId)
        : [...reservations.values()].find((entry) => entry.trialKey === where.trialKey)),
      create: async ({ data }) => {
        assert.ok(!reservations.has(data.renderId));
        const reservation = {
          status: "RESERVED",
          ...data,
          allocations: data.allocations?.create ?? [],
        };
        reservations.set(data.renderId, reservation);
        return reservation;
      },
      updateMany: async ({ where, data }) => {
        const reservation = reservations.get(where.renderId);
        if (reservation?.status !== where.status) return { count: 0 };
        Object.assign(reservation, data);
        return { count: 1 };
      },
    },
  };
  return { tx, grants };
}

test("paid access excludes expired monthly credits and includes unspent top-ups", async () => {
  const { tx } = ledger({
    account: { paidThrough: earlier() },
    grants: [
      { id: "expired", kind: "MONTHLY", remaining: 40, expiresAt: earlier() },
      { id: "topup", kind: "TOPUP", remaining: 3, expiresAt: null },
    ],
  });
  assert.deepEqual(await getEpisodeAccess(tx, ownerId), { paid: true, balance: 3 });
});

test("a reservation spends earlier-expiring credits first and retries safely", async () => {
  const { tx, grants } = ledger({
    account: { paidThrough: later() },
    grants: [
      { id: "topup", kind: "TOPUP", remaining: 9, expiresAt: null },
      { id: "monthly", kind: "MONTHLY", remaining: 5, expiresAt: later() },
    ],
  });
  const job = { ownerId, renderId: "render1", credits: 6, paid: true };
  const held = await reserveEpisodeCredits(tx, job);
  assert.equal(await reserveEpisodeCredits(tx, job), held);
  assert.deepEqual(grants.map((entry) => entry.remaining), [8, 0]);
  assert.equal(await finalizeEpisodeCredits(tx, job.renderId, { refund: false }), true);
  assert.equal(await finalizeEpisodeCredits(tx, job.renderId, { refund: true }), false);
  assert.deepEqual(grants.map((entry) => entry.remaining), [8, 0]);
});

test("failed renders restore their original credits once", async () => {
  const { tx, grants } = ledger({
    account: { paidThrough: later() },
    grants: [{ id: "monthly", kind: "MONTHLY", remaining: 5, expiresAt: later() }],
  });
  await reserveEpisodeCredits(tx, { ownerId, renderId: "failed", credits: 5, paid: true });
  assert.equal(await finalizeEpisodeCredits(tx, "failed", { refund: true }), true);
  assert.equal(await finalizeEpisodeCredits(tx, "failed", { refund: true }), false);
  assert.equal(grants[0].remaining, 5);
  await assert.rejects(
    reserveEpisodeCredits(tx, { ownerId, renderId: "insufficient", credits: 6, paid: true }),
    { status: 402 },
  );
  assert.equal(grants[0].remaining, 5);
});

test("an in-flight trial blocks a second trial, failure releases it and settlement consumes it", async () => {
  const { tx } = ledger();
  const render = (renderId) => reserveEpisodeCredits(tx, { ownerId, renderId, credits: 12, paid: false });
  assert.equal((await render("trial1")).credits, 0);
  await assert.rejects(render("trial2"), { status: 402 });
  assert.equal(await finalizeEpisodeCredits(tx, "trial1", { refund: true }), true);
  await render("trial2");
  assert.equal(await finalizeEpisodeCredits(tx, "trial2", { refund: false }), true);
  await assert.rejects(render("trial3"), { status: 402 });
});
