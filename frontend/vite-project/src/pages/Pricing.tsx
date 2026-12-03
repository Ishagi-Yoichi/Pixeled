import { useAuth } from "@clerk/clerk-react";
import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ApiError, apiRequest } from "../lib/api";

type BillingSummary = {
  paid: boolean;
  balance: number;
  trialAvailable: boolean;
  configured: boolean;
  portalAvailable: boolean;
  subscriptionStatus: string | null;
  paidThrough: string | null;
};

type BillingState = {
  ownerId: string;
  summary?: BillingSummary;
  error?: string;
};

type BillingAction = "plan" | "topup" | "portal";

const SIGN_IN = "/auth/signin?next=%2Fpricing";
const EPISODE_EDITOR = "/editor/episodes";
const PAYMENT_POLL_DELAYS_MS = [2000, 4000, 8000];
const billingStatuses: Record<string, string> = {
  active: "Creator subscription active",
  canceled: "Creator subscription canceled",
  incomplete: "Creator subscription awaiting payment",
  incomplete_expired: "Creator checkout expired",
  past_due: "Creator subscription payment overdue",
  paused: "Creator subscription paused",
  unpaid: "Creator subscription unpaid",
};

const buttonBase = "inline-flex w-full items-center justify-center rounded-full px-5 py-3 text-center text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-300 disabled:cursor-not-allowed disabled:opacity-50";
const secondaryButton = `${buttonBase} border border-white/15 text-white hover:border-amber-300/60`;
const primaryButton = `${buttonBase} bg-amber-400 text-neutral-950 hover:bg-amber-300`;

function billingError(error: unknown, fallback: string) {
  if (error instanceof ApiError) {
    if (error.status === 503) return "Billing is temporarily unavailable. Try again later.";
    return error.message;
  }
  return fallback;
}

function Features({ items }: { items: string[] }) {
  return (
    <ul className="mb-8 mt-7 space-y-3 text-sm leading-5 text-zinc-300">
      {items.map((item) => (
        <li key={item} className="flex items-start gap-3">
          <Check aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          {item}
        </li>
      ))}
    </ul>
  );
}

export default function PricingPage() {
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  const [searchParams] = useSearchParams();
  const paymentReturn = searchParams.get("billing");
  const [state, setState] = useState<BillingState | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [action, setAction] = useState<{ ownerId: string; kind: BillingAction; error?: string } | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const signedIn = isLoaded && isSignedIn;
  const status = signedIn && state?.ownerId === userId ? state : null;
  const summary = status?.summary;
  const actionForUser = signedIn && action?.ownerId === userId ? action : null;
  const pendingAction = actionForUser && !actionForUser.error ? actionForUser.kind : null;
  const subscriptionStatus = summary?.subscriptionStatus;
  const hasSubscription = subscriptionStatus &&
    subscriptionStatus !== "canceled" && subscriptionStatus !== "incomplete_expired";

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !userId) return;
    const ownerId = userId;
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function loadSummary(attempt: number) {
      try {
        const response = await apiRequest("/billing/summary", getToken, { signal: request.signal });
        const summary: BillingSummary = await response.json();
        if (request.signal.aborted) return;
        setState({ ownerId, summary });
        const delay = PAYMENT_POLL_DELAYS_MS[attempt];
        if (paymentReturn === "success" && delay !== undefined && summary.configured) {
          timer = setTimeout(() => void loadSummary(attempt + 1), delay);
        }
      } catch (error) {
        if (!request.signal.aborted) {
          setState((current) => ({
            ownerId,
            summary: current?.ownerId === ownerId ? current.summary : undefined,
            error: billingError(error, "Could not load your billing details. Try again."),
          }));
        }
      }
    }

    void loadSummary(0);
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [getToken, isLoaded, isSignedIn, paymentReturn, refreshKey, userId]);

  useEffect(() => () => {
    activeRequest.current?.abort();
    activeRequest.current = null;
  }, [userId]);

  function refreshSummary() {
    setState(null);
    setRefreshKey((current) => current + 1);
  }

  async function openBilling(kind: BillingAction) {
    if (!signedIn || !userId || activeRequest.current) return;
    const request = new AbortController();
    activeRequest.current = request;
    setAction({ ownerId: userId, kind });

    try {
      const portal = kind === "portal";
      const response = await apiRequest(portal ? "/billing/portal" : "/billing/checkout", getToken, {
        method: "POST",
        signal: request.signal,
        ...(portal ? {} : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind }),
        }),
      });
      const { url } = await response.json();
      const redirect = typeof url === "string" ? new URL(url) : null;
      if (redirect?.protocol !== "https:") throw new Error("Invalid billing URL");
      if (!request.signal.aborted) {
        window.location.assign(redirect.href);
        setAction(null);
      }
    } catch (error) {
      if (!request.signal.aborted) {
        setAction({ ownerId: userId, kind, error: billingError(error, "Could not open Stripe. Try again.") });
      }
    } finally {
      if (activeRequest.current === request) activeRequest.current = null;
    }
  }

  function checkoutButton(kind: "plan" | "topup", label: string, style: string) {
    if (isLoaded && !signedIn) return <Link className={style} to={SIGN_IN}>{label}</Link>;
    return (
      <button
        type="button"
        className={style}
        disabled={!summary?.configured || Boolean(pendingAction)}
        onClick={() => void openBilling(kind)}
      >
        {pendingAction === kind ? "Opening Stripe…" : label}
      </button>
    );
  }

  const card = "flex flex-col rounded-3xl border p-7 sm:p-8";
  const paidThrough = summary?.paidThrough ? new Date(summary.paidThrough) : null;
  const accessThrough = paidThrough && paidThrough > new Date()
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(paidThrough)
    : null;

  return (
    <main className="min-h-screen bg-[#0a0a0b] text-white">
      <div className="mx-auto max-w-6xl px-5 pb-20 sm:px-8">
        <div className="flex items-center justify-between border-b border-white/10 py-5 text-sm">
          <Link to="/" className="text-lg font-semibold">Pixeled</Link>
          <Link to="/editor/video" className="font-medium text-amber-300 hover:underline">
            Local video tools
          </Link>
        </div>

        <header className="my-12 max-w-2xl sm:my-16">
          <h1 className="text-4xl font-bold tracking-tight sm:text-6xl">Episode pack pricing</h1>
          <p className="mt-4 text-base leading-relaxed text-zinc-300 sm:text-lg">
            Turn a recording into clips, covers, and subtitle files. Try one export free, then pay for the renders you need.
          </p>
        </header>

        {paymentReturn === "success" && (
          <p role="status" className="mb-5 rounded-xl border border-amber-400/30 bg-amber-400/10 p-4 text-sm text-amber-100">
            Credits appear once Stripe confirms the payment.
            {signedIn && " If they’re still missing after a moment, refresh your balance."}
            {isLoaded && !signedIn && (
              <> <Link to={SIGN_IN} className="font-semibold underline">Sign in</Link> to check your balance.</>
            )}
          </p>
        )}
        {paymentReturn === "cancelled" && (
          <p role="status" className="mb-5 rounded-xl border border-white/15 p-4 text-sm text-zinc-300">
            You left checkout. You can return to it whenever you’re ready.
          </p>
        )}

        {signedIn && (
          <section aria-label="Your billing account" className="mb-6 rounded-2xl border border-white/10 bg-white/5 p-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div aria-live="polite">
                {!status && <p className="text-sm text-zinc-300">Loading your billing details…</p>}
                {summary && (
                  <>
                    <p className="font-semibold">
                      {summary.balance} {summary.balance === 1 ? "credit" : "credits"} available
                    </p>
                    <p className="mt-1 text-sm text-zinc-300">
                      {accessThrough
                        ? `Creator access through ${accessThrough}`
                        : (subscriptionStatus && billingStatuses[subscriptionStatus]) ||
                          (summary.paid ? "Paid exports available" : "Free account")}
                    </p>
                    {!summary.configured && (
                      <p className="mt-2 text-sm text-amber-200">Checkout is temporarily unavailable.</p>
                    )}
                  </>
                )}
                {status?.error && <p role="alert" className="mt-2 text-sm text-red-300">{status.error}</p>}
                {actionForUser?.error && <p role="alert" className="mt-2 text-sm text-red-300">{actionForUser.error}</p>}
              </div>
              {status && (
                <div className="flex flex-wrap gap-4 text-sm font-semibold text-amber-300">
                  <button type="button" onClick={refreshSummary} className="hover:underline">
                    {summary ? "Refresh balance" : "Retry"}
                  </button>
                  {summary?.portalAvailable && (
                    <button
                      type="button"
                      disabled={Boolean(pendingAction)}
                      onClick={() => void openBilling("portal")}
                      className="hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {pendingAction === "portal" ? "Opening Stripe…" : "Manage billing"}
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>
        )}

        <div className="grid items-stretch gap-4 lg:grid-cols-3">
          <section className={`${card} border-white/10 bg-white/5`}>
            <h2 className="text-xl font-semibold">Free</h2>
            <p className="mt-4 text-4xl font-bold">$0</p>
            <Features items={["One clean vertical clip in 720p", "Up to 10 minutes of source footage", "Free local video tools"]} />
            <div className="mt-auto">
              {isLoaded ? (
                <Link to={signedIn ? EPISODE_EDITOR : SIGN_IN} className={secondaryButton}>
                  {summary?.trialAvailable === false ? "Open episode editor" : "Try an episode pack"}
                </Link>
              ) : (
                <button className={secondaryButton} disabled>Loading…</button>
              )}
            </div>
          </section>

          <section className={`${card} border-amber-300/40 bg-amber-400/10`}>
            <h2 className="text-xl font-semibold text-amber-200">Creator</h2>
            <p className="mt-4 text-4xl font-bold">$15 <span className="text-sm font-medium text-zinc-300">/ month</span></p>
            <Features items={[
              "120 credits per month",
              "Exports up to 1080p in vertical, square, or landscape",
              "Up to five clips and nine output sets per render",
              "Up to two active renders and 30-minute source videos",
              "Reusable show templates",
            ]} />
            <div className="mt-auto">
              {hasSubscription
                ? <Link to={EPISODE_EDITOR} className={primaryButton}>Open episode editor</Link>
                : checkoutButton("plan", "Choose Creator", primaryButton)}
            </div>
          </section>

          <section className={`${card} border-white/10 bg-white/5`}>
            <h2 className="text-xl font-semibold">Credit top-up</h2>
            <p className="mt-4 text-4xl font-bold">$9 <span className="text-sm font-medium text-zinc-300">one-time</span></p>
            <Features items={["60 credits per pack", "Use credits for the same 1080p exports", "Purchased credits carry over until used"]} />
            <div className="mt-auto">{checkoutButton("topup", "Buy 60 credits", secondaryButton)}</div>
          </section>
        </div>

        <p className="mt-6 text-sm leading-relaxed text-zinc-400">
          Each credit covers 30 seconds of output. Pixeled counts each format separately and rounds up once per render.
          Monthly Creator credits expire at the end of the billing period.
        </p>
      </div>
    </main>
  );
}
