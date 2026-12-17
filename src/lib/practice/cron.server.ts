/**
 * Background work for the practice agents, driven by cron:
 *   - check connected Gmail inboxes for client documents (gmailIntake.server)
 *   - extract queued documents (Gmail / WhatsApp arrivals) and retry ones that
 *     failed for a temporary reason, with backoff
 *   - send chaser follow-ups that are due and escalate unanswered ones
 *   - open the "missing bank statement" chase after each firm's chase day
 *   - bill last month's extra clients and document overage (hourly at most)
 *   - send trial, usage and retention emails (hourly, 9 am to 8 pm IST)
 * Extract chains into Recon by itself (see orchestrator.server).
 */
import { runDueFollowups } from "./chaser.server";
import { processQueue } from "./documents.server";
import { runAutoChases } from "./orchestrator.server";
import { pollGmailInboxes } from "./gmailIntake.server";

export async function practiceTick(
  opts: { queueLimit?: number; now?: Date; gmailBudgetMs?: number } = {},
) {
  const started = Date.now();
  const now = opts.now ?? new Date();
  void import("@/lib/rateLimit.server").then((m) => m.pruneRateLimits()).catch(() => undefined);
  // Gmail first, so documents that just arrived are read in this same run.
  const gmail = await pollGmailInboxes({ budgetMs: opts.gmailBudgetMs ?? 20_000 })
    .then((g) => ({ inboxes: g.inboxes.length, documents: g.documents, errors: g.inboxes.filter((i) => i.error).length }))
    .catch((e) => ({ inboxes: 0, documents: 0, error: (e as Error).message }));
  const queue = await processQueue(opts.queueLimit ?? 5).catch((e) => ({
    processed: 0,
    error: (e as Error).message,
  }));
  // Parse jobs of the optional fallback reader that were still running: a no-op unless that reader is on.
  await import("./extract/fallback/sweep").then(async (m) => m.sweepPendingJobs(await (await import("./db.server")).adminDb())).catch(() => undefined);
  const autoChase = await runAutoChases(now).catch((e) => ({
    created: 0,
    error: (e as Error).message,
  }));
  const chaser = await runDueFollowups(now).catch((e) => ({
    error: (e as Error).message,
  }));
  const renewals = await import("./billing.server")
    .then(async (b) => b.sendRenewalReminders(await (await import("./db.server")).adminDb(), now))
    .catch((e) => ({ sent: 0, error: (e as Error).message }));
  const db = await (await import("./db.server")).adminDb();
  const { claimJob, istParts } = await import("./jobs.server");
  // Extras are billed before the usage summary emails that describe them.
  const arrears = await claimJob(db, "arrears", istParts(now).hourKey)
    .then(async (mine) => (mine ? (await import("./billing/arrears.server")).runArrearsBilling(db, now) : { skipped: "already ran this hour" }))
    .catch((e) => ({ error: (e as Error).message }));
  // First-payment coupons: move the plan back to the normal price once Razorpay lets us.
  await import("./billing.server").then((b) => b.settleCouponReverts(db)).catch(() => undefined);
  // Once a day: drop WhatsApp reply-window rows older than a week.
  await claimJob(db, "wa_contacts_prune", istParts(now).date)
    .then(async (mine) => mine && (await import("./whatsappSend.server")).pruneWhatsappContacts(db, now))
    .catch(() => undefined);
  const lifecycle = await import("./lifecycle/lifecycle.server")
    .then((m) => m.runLifecycle(db, now))
    .then((r) => ({ ...r, sent: r.sent.length }))
    .catch((e) => ({ error: (e as Error).message }));
  // People who stall on the way (no client, no upload, plan chosen but not paid): follow-ups and one email each.
  const touchpoints = await import("./touchpoints/touchpoints.server")
    .then((m) => m.runTouchpoints(db, now))
    .catch((e) => ({ error: (e as Error).message }));
  // Zoho Books: read each connected client's current month and check the entries FynHelp created. Reads only.
  const zoho = await import("./zoho.server")
    .then((m) => m.zohoTick(db, { now }))
    .catch((e) => ({ error: (e as Error).message }));
  // Tally: close hand imports the Day Book now shows, hold writes the connector never reported on, and say what is stuck. It never approves or writes.
  const tally = await import("./tallyAgent.server")
    .then((m) => m.tallyTick(db, { now }))
    .catch((e) => ({ error: (e as Error).message }));
  // Tally auto-approve: a separate step, and only for firms whose partner turned it on. Never part of the sync agent above.
  const tallyAuto = await import("./tallyAutoApprove.server")
    .then((m) => m.autoApproveTick(db, { now }))
    .catch((e) => ({ error: (e as Error).message }));
  return { gmail, queue, autoChase, chaser, renewals, arrears, lifecycle, touchpoints, zoho, tally, tallyAuto, ms: Date.now() - started };
}
