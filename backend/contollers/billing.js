import { Router } from "express";
import Stripe from "stripe";
import prisma from "../lib/prisma.js";
import {
  CREATOR_CYCLE_CREDITS,
  EpisodeBillingError,
  TOPUP_CREDITS,
  lockEpisodeBilling,
  readEpisodeBilling,
} from "../services/episodeBilling.js";

const MONTHLY_REASONS = new Set(["subscription_create", "subscription_cycle"]);
const TERMINAL_SUBSCRIPTIONS = new Set(["canceled", "incomplete_expired"]);
let stripe;

export const billingRouter = Router();

function getBillingConfig() {
  return {
    secretKey: process.env.STRIPE_SECRET_KEY,
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
    planPrice: process.env.STRIPE_CREATOR_PRICE_ID,
    topupPrice: process.env.STRIPE_TOPUP_PRICE_ID,
    frontendOrigins: (process.env.FRONTEND_ORIGINS || "").split(",").map((value) => value.trim()).filter(Boolean),
  };
}

function isConfigured(config) {
  return Boolean(
    config.secretKey && config.webhookSecret && config.planPrice && config.topupPrice &&
    config.planPrice !== config.topupPrice && config.frontendOrigins.length,
  );
}

function requireBillingConfig() {
  const config = getBillingConfig();
  if (!isConfigured(config)) {
    throw new EpisodeBillingError(503, "Billing is unavailable.");
  }
  stripe ??= new Stripe(config.secretKey, { timeout: 6000, maxNetworkRetries: 0 });
  return { ...config, stripe };
}

function frontendOrigin(req, config) {
  const requested = req.get("origin");
  const allowed = config.frontendOrigins.includes(requested) ? requested : config.frontendOrigins[0];
  let url;
  try {
    url = new URL(allowed);
  } catch {
    throw new EpisodeBillingError(503, "Billing is unavailable.");
  }
  if (url.origin !== allowed || !["https:", "http:"].includes(url.protocol)) {
    throw new EpisodeBillingError(503, "Billing is unavailable.");
  }
  return url.origin;
}

function objectId(value) {
  return typeof value === "string" ? value : value?.id;
}

function handleBilling(handler) {
  return async (req, res) => {
    try {
      if (!req.clerkUserId) {
        return res.status(401).json({ error: "Authentication required." });
      }
      return await handler(req, res);
    } catch (error) {
      if (error instanceof EpisodeBillingError) {
        return res.status(error.status).json({ error: error.message });
      }
      console.error("Billing request failed:", error.code || error.type || error.name);
      return res.status(502).json({ error: "Billing could not complete the request. Try again." });
    }
  };
}

async function getOrCreateCustomer(client, ownerId) {
  const account = await prisma.$transaction(async (tx) => {
    await lockEpisodeBilling(tx, ownerId);
    return tx.episodeBillingAccount.upsert({
      where: { ownerId },
      create: { ownerId },
      update: {},
    });
  });
  if (account.stripeCustomerId) return account.stripeCustomerId;

  const customer = await client.customers.create({
    metadata: { pixeledOwnerId: ownerId },
  }, { idempotencyKey: `pixeled-customer:${ownerId}` });
  return prisma.$transaction(async (tx) => {
    await lockEpisodeBilling(tx, ownerId);
    const current = await tx.episodeBillingAccount.findUnique({ where: { ownerId } });
    if (current.stripeCustomerId) return current.stripeCustomerId;
    await tx.episodeBillingAccount.update({ where: { ownerId }, data: { stripeCustomerId: customer.id } });
    return customer.id;
  });
}

billingRouter.get("/summary", handleBilling(async (req, res) => {
  const { hasBillingCustomer, ...billing } = await readEpisodeBilling(prisma, req.clerkUserId);
  const configured = isConfigured(getBillingConfig());
  return res.json({
    ...billing,
    configured: configured && process.env.EPISODE_ENABLED === "true",
    portalAvailable: configured && hasBillingCustomer,
  });
}));

billingRouter.post("/checkout", handleBilling(async (req, res) => {
  if (process.env.EPISODE_ENABLED !== "true") {
    throw new EpisodeBillingError(503, "Purchases open when cloud video rendering is available.");
  }
  const { kind } = req.body ?? {};
  if (kind !== "plan" && kind !== "topup") {
    throw new EpisodeBillingError(400, "Choose a Creator plan or credit pack.");
  }

  const config = requireBillingConfig();
  const ownerId = req.clerkUserId;
  const origin = frontendOrigin(req, config);
  const customer = await getOrCreateCustomer(config.stripe, ownerId);
  const mode = kind === "plan" ? "subscription" : "payment";
  const price = kind === "plan" ? config.planPrice : config.topupPrice;
  const metadata = { pixeledOwnerId: ownerId, pixeledPurchase: kind, pixeledPriceId: price };

  const session = await prisma.$transaction(async (tx) => {
    // Serialize checkout creation separately from render admission and webhook updates.
    await lockEpisodeBilling(tx, `stripe-checkout:${ownerId}`);
    const { data: openSessions } = await config.stripe.checkout.sessions.list({
      customer, status: "open", limit: 100,
    });
    const open = openSessions.find((entry) =>
      entry.mode === mode && entry.metadata?.pixeledPriceId === price &&
      entry.client_reference_id === ownerId && entry.url,
    );
    if (open) return open;

    if (kind === "plan") {
      const { data: subscriptions } = await config.stripe.subscriptions.list({
        customer, status: "all", limit: 100,
      });
      const existingPlan = subscriptions.some((subscription) =>
        !TERMINAL_SUBSCRIPTIONS.has(subscription.status) &&
        (subscription.metadata?.pixeledPurchase === "plan" ||
          subscription.items.data.some((item) => objectId(item.price) === price)),
      );
      if (existingPlan) {
        throw new EpisodeBillingError(409, "Manage your existing Creator plan in the billing portal.");
      }
    }

    return config.stripe.checkout.sessions.create({
      customer,
      mode,
      client_reference_id: ownerId,
      line_items: [{ price, quantity: 1 }],
      metadata,
      ...(kind === "plan" ? { subscription_data: { metadata } } : {}),
      success_url: `${origin}/pricing?billing=success`,
      cancel_url: `${origin}/pricing?billing=cancelled`,
    });
  }, { timeout: 25_000 });

  if (!session.url) throw new EpisodeBillingError(502, "Checkout could not be created. Try again.");
  return res.json({ url: session.url });
}));

billingRouter.post("/portal", handleBilling(async (req, res) => {
  const config = requireBillingConfig();
  const account = await prisma.episodeBillingAccount.findUnique({
    where: { ownerId: req.clerkUserId },
  });
  if (!account?.stripeCustomerId) {
    throw new EpisodeBillingError(404, "No billing account is available yet.");
  }
  const portal = await config.stripe.billingPortal.sessions.create({
    customer: account.stripeCustomerId,
    return_url: `${frontendOrigin(req, config)}/pricing`,
  });
  return res.json({ url: portal.url });
}));

async function accountForCustomer(customer, expectedOwnerId) {
  if (!customer || !expectedOwnerId) return null;
  const account = await prisma.episodeBillingAccount.findUnique({
    where: { stripeCustomerId: customer },
  });
  return account?.ownerId === expectedOwnerId ? account : null;
}

async function applyCreditGrant(tx, { ownerId, source, kind, credits, expiresAt }) {
  const grant = await tx.episodeCreditGrant.upsert({
    where: { source },
    update: {},
    create: { ownerId, source, kind, credits, remaining: credits, expiresAt },
    select: { ownerId: true },
  });
  if (grant.ownerId !== ownerId) throw new Error("Stripe payment is already bound to another account.");
}

async function applyTopup(config, session) {
  const intentId = objectId(session.payment_intent);
  if (
    session.mode !== "payment" || session.payment_status !== "paid" || !(session.amount_total > 0) ||
    session.metadata?.pixeledPurchase !== "topup" || !intentId ||
    session.metadata.pixeledPriceId !== config.topupPrice ||
    session.client_reference_id !== session.metadata.pixeledOwnerId
  ) return;

  const account = await accountForCustomer(
    objectId(session.customer), session.metadata.pixeledOwnerId,
  );
  if (!account) return;

  const items = await config.stripe.checkout.sessions.listLineItems(session.id, { limit: 2 });
  if (
    items.has_more || items.data.length !== 1 ||
    objectId(items.data[0].price) !== config.topupPrice || items.data[0].quantity !== 1
  ) return;

  await prisma.$transaction(async (tx) => {
    await lockEpisodeBilling(tx, account.ownerId);
    await applyCreditGrant(tx, {
      ownerId: account.ownerId,
      source: `stripe-topup:${intentId}`,
      kind: "TOPUP",
      credits: TOPUP_CREDITS,
      expiresAt: null,
    });
  });
}

function creatorPeriod(line, price) {
  const details = line.parent?.subscription_item_details;
  const linePrice = objectId(line.pricing?.price_details?.price ?? line.price);
  return linePrice === price &&
    (line.parent?.type === "subscription_item_details" || line.type === "subscription") &&
    !details?.proration && !line.proration && line.quantity === 1;
}

async function invoiceCreatorLine(config, invoice) {
  const match = invoice.lines?.data?.find((line) => creatorPeriod(line, config.planPrice));
  if (match) return match;
  if (!invoice.lines?.has_more) return null;

  for await (const line of config.stripe.invoices.listLineItems(invoice.id, { limit: 100 })) {
    if (creatorPeriod(line, config.planPrice)) return line;
  }
  return null;
}

function subscriptionUpdate(account, subscription, createdAt) {
  if (account.subscriptionEventCreatedAt && createdAt < account.subscriptionEventCreatedAt) {
    return {};
  }
  if (
    account.stripeSubscriptionId === subscription.id &&
    TERMINAL_SUBSCRIPTIONS.has(account.subscriptionStatus) &&
    !TERMINAL_SUBSCRIPTIONS.has(subscription.status)
  ) return {};
  if (
    account.stripeSubscriptionId && account.stripeSubscriptionId !== subscription.id &&
    TERMINAL_SUBSCRIPTIONS.has(subscription.status)
  ) return {};

  return {
    stripeSubscriptionId: subscription.id,
    subscriptionStatus: subscription.status,
    subscriptionEventCreatedAt: createdAt,
  };
}

async function applyPaidInvoice(config, invoice, createdAt) {
  if (
    invoice.status !== "paid" || !(invoice.amount_paid > 0) ||
    !MONTHLY_REASONS.has(invoice.billing_reason)
  ) return;

  const subscriptionId = objectId(invoice.parent?.subscription_details?.subscription ?? invoice.subscription);
  if (!subscriptionId) return;
  const line = await invoiceCreatorLine(config, invoice);
  if (
    !Number.isSafeInteger(line?.period?.start) || !Number.isSafeInteger(line?.period?.end) ||
    line.period.end <= line.period.start
  ) return;

  const subscription = await config.stripe.subscriptions.retrieve(subscriptionId);
  if (
    subscription.metadata?.pixeledPurchase !== "plan" ||
    objectId(subscription.customer) !== objectId(invoice.customer)
  ) return;
  const account = await accountForCustomer(
    objectId(subscription.customer), subscription.metadata.pixeledOwnerId,
  );
  if (!account) return;

  const expiresAt = new Date(line.period.end * 1000);
  await prisma.$transaction(async (tx) => {
    await lockEpisodeBilling(tx, account.ownerId);
    const current = await tx.episodeBillingAccount.findUnique({ where: { ownerId: account.ownerId } });
    await applyCreditGrant(tx, {
      ownerId: account.ownerId,
      // The subscription period also dedupes replacement invoices for the same cycle.
      source: `stripe-plan:${subscriptionId}:${line.period.start}`,
      kind: "MONTHLY",
      credits: CREATOR_CYCLE_CREDITS,
      expiresAt,
    });
    await tx.episodeBillingAccount.update({
      where: { ownerId: account.ownerId },
      data: {
        ...subscriptionUpdate(current, subscription, createdAt),
        ...(current.paidThrough && current.paidThrough >= expiresAt ? {} : { paidThrough: expiresAt }),
      },
    });
  });
}

async function applySubscriptionEvent(config, snapshot, createdAt, deleted) {
  if (snapshot.metadata?.pixeledPurchase !== "plan") return;
  const account = await accountForCustomer(
    objectId(snapshot.customer), snapshot.metadata.pixeledOwnerId,
  );
  if (!account) return;

  const subscription = deleted ? snapshot : await config.stripe.subscriptions.retrieve(snapshot.id);
  await prisma.$transaction(async (tx) => {
    await lockEpisodeBilling(tx, account.ownerId);
    const current = await tx.episodeBillingAccount.findUnique({ where: { ownerId: account.ownerId } });
    const changes = subscriptionUpdate(current, subscription, createdAt);
    if (Object.keys(changes).length) {
      await tx.episodeBillingAccount.update({ where: { ownerId: account.ownerId }, data: changes });
    }
  });
}

export async function billingWebhook(req, res) {
  let config;
  try {
    config = requireBillingConfig();
  } catch (error) {
    if (!(error instanceof EpisodeBillingError)) throw error;
    return res.status(error.status).json({ error: error.message });
  }

  const signature = req.get("Stripe-Signature");
  if (!signature || !Buffer.isBuffer(req.body)) {
    return res.status(400).json({ error: "Invalid Stripe event." });
  }

  let event;
  try {
    event = config.stripe.webhooks.constructEvent(req.body, signature, config.webhookSecret);
  } catch {
    return res.status(400).json({ error: "Invalid Stripe event." });
  }

  try {
    const object = event.data.object;
    const createdAt = new Date(event.created * 1000);
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        await applyTopup(config, object);
        break;
      case "invoice.paid":
        await applyPaidInvoice(config, object, createdAt);
        break;
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
        await applySubscriptionEvent(config, object, createdAt, event.type === "customer.subscription.deleted");
        break;
    }
    return res.json({ received: true });
  } catch (error) {
    console.error("Stripe event processing failed:", event.id, event.type, error.code || error.type || error.name);
    return res.status(500).json({ error: "Stripe event could not be applied." });
  }
}
