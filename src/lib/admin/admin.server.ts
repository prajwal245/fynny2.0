/**
 * What the admin panel reads and changes. Every function takes an AdminCtx
 * from requireAdmin, so the caller's network, MFA, session and role were
 * already checked; changes write an audit row.
 */
import { PracticeError } from "../practice/core";
import { zohoConfigProblems } from "../practice/zohoConfig";
import { PLANS, planAmountPaise, type Cycle, type PlanKey } from "../practice/billing/plans";
import { audit, type AdminCtx } from "./security.server";
import { ADMIN_ROLES, ASSIGNABLE_ROLES, can, SUPPORT_REFUND_LIMIT, type AdminRole } from "./rbac";
import { looksLikeTest } from "./testLook";
import { ledgerRows, type BillingEvent, type LedgerRow } from "./ledger";

const DAY = 86_400_000;
const IST = 5.5 * 3600_000;
const istDay = (iso: string) => new Date(new Date(iso).getTime() + IST).toISOString().slice(0, 10);
const istHour = (iso: string) => new Date(new Date(iso).getTime() + IST).getUTCHours();
const monthlyValue = (plan: PlanKey, cycle: Cycle) => (cycle === "annual" ? PLANS[plan].annual / 12 : PLANS[plan].monthly);

interface BillingRow {
  ca_firm_id: string;
  plan: PlanKey;
  cycle: Cycle;
  status: string;
  trial_ends_at: string;
  current_period_end: string | null;
  cancel_at_period_end: boolean | null;
  razorpay_subscription_id: string | null;
  updated_at: string;
  coupon_code?: string | null;
}

/* ── dashboard ───────────────────────────────────────────── */

export async function dashboard(ctx: AdminCtx) {
  const { db } = ctx;
  const now = Date.now();
  const since = new Date(now - 30 * DAY).toISOString();
  const [firms, billing, docs, runs, reports] = await Promise.all([
    db.from("ca_firms").select("id, created_at, is_demo, is_test").limit(20000),
    db.from("ca_billing").select("ca_firm_id, plan, cycle, status, trial_ends_at, current_period_end, cancel_at_period_end, updated_at").limit(20000),
    db.from("ca_document_extractions").select("created_at").gte("created_at", since).limit(50000),
    db.from("ca_agent_runs").select("agent, status, started_at").gte("started_at", since).limit(50000),
    db.from("ca_reports_log").select("created_at").gte("created_at", since).limit(20000),
  ]);
  // Test (tester) and demo firms never count in the business's numbers.
  const realFirms = (firms.data ?? []).filter((f) => !f.is_demo && !f.is_test);
  const real = new Set(realFirms.map((f) => f.id));
  const rows = ((billing.data ?? []) as BillingRow[]).filter((b) => real.has(b.ca_firm_id));
  const paid = rows.filter((b) => ["active", "past_due", "pending"].includes(b.status));
  const trials = rows.filter((b) => b.status === "trialing" && new Date(b.trial_ends_at).getTime() > now);
  const churned = rows.filter((b) => b.status === "cancelled" && new Date(b.updated_at).getTime() > now - 30 * DAY);
  const mrr = paid.reduce((a, b) => a + monthlyValue(b.plan, b.cycle), 0);
  const byPlan = (Object.keys(PLANS) as PlanKey[]).map((p) => ({
    plan: PLANS[p].name,
    mrr: Math.round(paid.filter((b) => b.plan === p).reduce((a, b) => a + monthlyValue(b.plan, b.cycle), 0)),
    firms: paid.filter((b) => b.plan === p).length,
  }));
  const days: { day: string; documents: number; signups: number; mis: number }[] = [];
  for (let i = 29; i >= 0; i--) days.push({ day: istDay(new Date(now - i * DAY).toISOString()), documents: 0, signups: 0, mis: 0 });
  const at = new Map(days.map((d) => [d.day, d]));
  for (const d of docs.data ?? []) { const x = at.get(istDay(d.created_at)); if (x) x.documents++; }
  for (const f of realFirms) { const x = at.get(istDay(f.created_at)); if (x) x.signups++; }
  for (const r of reports.data ?? []) { const x = at.get(istDay(r.created_at)); if (x) x.mis++; }
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, documents: 0 }));
  for (const d of docs.data ?? []) hours[istHour(d.created_at)].documents++;
  const runRows = runs.data ?? [];
  return {
    kpis: {
      firms: realFirms.length,
      newFirms30: realFirms.filter((f) => new Date(f.created_at).getTime() > now - 30 * DAY).length,
      trials: trials.length,
      paid: paid.length,
      mrr: Math.round(mrr),
      churnRate: paid.length + churned.length ? Math.round((churned.length / (paid.length + churned.length)) * 1000) / 10 : 0,
      documents30: (docs.data ?? []).length,
      mis30: (reports.data ?? []).length,
      runningNow: runRows.filter((r) => r.status === "running").length,
      failed24h: runRows.filter((r) => r.status === "failed" && new Date(r.started_at).getTime() > now - DAY).length,
    },
    days,
    hours,
    byPlan,
  };
}

/** Newest activity across all firms, for the live feed. */
export async function activity(ctx: AdminCtx, after?: string | null) {
  let q = ctx.db
    .from("ca_activity_log")
    .select("id, ca_firm_id, action_type, description, created_at")
    .order("created_at", { ascending: false })
    .limit(40);
  if (after) q = q.gt("created_at", after);
  const { data } = await q;
  const rows = (data ?? []) as { id: string; ca_firm_id: string; action_type: string; description: string; created_at: string }[];
  const names = await firmNames(ctx, rows.map((r) => r.ca_firm_id));
  return rows.map((r) => ({ id: r.id, firm: names.get(r.ca_firm_id) ?? "—", firmId: r.ca_firm_id, kind: r.action_type, text: r.description, at: r.created_at }));
}

async function firmNames(ctx: AdminCtx, ids: string[]) {
  const uniq = [...new Set(ids.filter(Boolean))];
  const out = new Map<string, string>();
  for (let i = 0; i < uniq.length; i += 300) {
    const { data } = await ctx.db.from("ca_firms").select("id, firm_name").in("id", uniq.slice(i, i + 300));
    for (const f of data ?? []) out.set(f.id, f.firm_name);
  }
  return out;
}

/* ── firms (the customers) ───────────────────────────────── */

const ATTR_COLS = "signup_channel, signup_source, signup_medium, signup_campaign, signup_content, signup_landing, signup_referrer_host";
type FirmRow = {
  id: string; firm_name: string; email: string | null; city: string | null; created_at: string; admin_status: string | null; user_id: string;
  is_demo: boolean | null; is_test: boolean | null;
  signup_channel?: string | null; signup_source?: string | null; signup_medium?: string | null; signup_campaign?: string | null;
  signup_content?: string | null; signup_landing?: string | null; signup_referrer_host?: string | null;
};

export type FirmFilter = { q?: string; status?: "active" | "suspended" | "flagged" | ""; plan?: "trial" | "paid" | "paused" | "cancelled" | ""; page?: number; /** Show the test (tester) firms instead of the real ones. */ tests?: boolean };

function planState(b: BillingRow | undefined, now = Date.now()): "trial" | "paid" | "paused" | "cancelled" {
  if (!b) return "trial";
  if (["active", "past_due", "pending"].includes(b.status)) return "paid";
  if (b.status === "cancelled") return b.current_period_end && new Date(b.current_period_end).getTime() > now ? "paid" : "cancelled";
  if (b.status === "halted") return "paused";
  return new Date(b.trial_ends_at).getTime() > now ? "trial" : "paused";
}

export async function listFirms(ctx: AdminCtx, f: FirmFilter) {
  const base = "id, firm_name, email, city, created_at, admin_status, user_id, is_demo, is_test";
  const run = async (cols: string) => {
    let q = ctx.db.from("ca_firms").select(cols).order("created_at", { ascending: false }).limit(2000);
    if (f.q?.trim()) {
      const t = f.q.trim().replace(/[%,()]/g, " ");
      q = q.or(`firm_name.ilike.%${t}%,email.ilike.%${t}%,city.ilike.%${t}%`);
    }
    if (f.status) q = q.eq("admin_status", f.status);
    return q;
  };
  // The source columns come with a database change; until it is applied the list still works, without them.
  let res = await run(`${base}, ${ATTR_COLS}`);
  if (res.error && /signup_/.test(res.error.message)) res = await run(base);
  if (res.error) throw new PracticeError("db_error", res.error.message);
  const data = (res.data ?? []) as unknown as FirmRow[];
  // Test firms are listed only when asked for (f.tests); they are never mixed in with real ones.
  const firms = data.filter((x) => !x.is_demo && Boolean(x.is_test) === Boolean(f.tests));
  const ids = firms.map((x) => x.id);
  const billing = new Map<string, BillingRow>();
  const clients = new Map<string, number>();
  for (let i = 0; i < ids.length; i += 300) {
    const part = ids.slice(i, i + 300);
    const [{ data: b }, { data: c }] = await Promise.all([
      ctx.db.from("ca_billing").select("ca_firm_id, plan, cycle, status, trial_ends_at, current_period_end, cancel_at_period_end, razorpay_subscription_id, updated_at").in("ca_firm_id", part),
      ctx.db.from("ca_clients").select("ca_firm_id").in("ca_firm_id", part).neq("client_status", "archived").limit(50000),
    ]);
    for (const r of (b ?? []) as BillingRow[]) billing.set(r.ca_firm_id, r);
    for (const r of c ?? []) clients.set(r.ca_firm_id, (clients.get(r.ca_firm_id) ?? 0) + 1);
  }
  const owners = firms.map((x) => x.user_id).filter(Boolean);
  const { data: logins } = owners.length ? await ctx.db.rpc("admin_user_logins", { ids: owners }) : { data: [] };
  const login = new Map(((logins ?? []) as { user_id: string; provider: string; last_sign_in_at: string | null }[]).map((l) => [l.user_id, l]));
  let rows = firms.map((x) => {
    const b = billing.get(x.id);
    const l = login.get(x.user_id);
    return {
      id: x.id,
      name: x.firm_name,
      email: x.email,
      city: x.city,
      createdAt: x.created_at,
      status: (x.admin_status ?? "active") as "active" | "suspended" | "flagged",
      plan: b ? `${PLANS[b.plan]?.name ?? b.plan}${b.cycle === "annual" ? " yearly" : ""}` : "Trial",
      planState: planState(b),
      trialEnds: b?.status === "trialing" ? b.trial_ends_at : null,
      clients: clients.get(x.id) ?? 0,
      /** How they sign in (email or Google). Where they came from is `channel` and `campaign`. */
      source: l?.provider ?? "email",
      channel: x.signup_channel ?? null,
      from: [x.signup_source, x.signup_campaign].filter(Boolean).join(" / ") || x.signup_referrer_host || null,
      isTest: Boolean(x.is_test),
      looksLikeTest: !x.is_test && looksLikeTest(x.firm_name, x.email),
      lastSignIn: l?.last_sign_in_at ?? null,
    };
  });
  if (f.plan) rows = rows.filter((r) => r.planState === f.plan);
  const page = Math.max(0, f.page ?? 0);
  return { total: rows.length, rows: rows.slice(page * 50, page * 50 + 50) };
}

export async function firmDetail(ctx: AdminCtx, firmId: string) {
  const { db } = ctx;
  const [{ data: firm }, { data: attr }, { data: billing }, { data: members }, { count: clients }, { count: docs }, { data: reports }, { data: log }] = await Promise.all([
    db.from("ca_firms").select("id, firm_name, email, phone, city, state, created_at, admin_status, admin_note, icai_membership_number, verification_status, user_id, is_test").eq("id", firmId).maybeSingle(),
    db.from("ca_firms").select(ATTR_COLS).eq("id", firmId).maybeSingle(),
    db.from("ca_billing").select("*").eq("ca_firm_id", firmId).maybeSingle(),
    db.from("ca_firm_members").select("invited_email, role, status, created_at").eq("ca_firm_id", firmId).limit(100),
    db.from("ca_clients").select("id", { count: "exact", head: true }).eq("ca_firm_id", firmId),
    db.from("ca_document_extractions").select("id", { count: "exact", head: true }).eq("ca_firm_id", firmId),
    db.from("ca_reports_log").select("id, report_name, period, status, created_at").eq("ca_firm_id", firmId).order("created_at", { ascending: false }).limit(10),
    db.from("ca_activity_log").select("description, action_type, created_at").eq("ca_firm_id", firmId).order("created_at", { ascending: false }).limit(25),
  ]);
  if (!firm) throw new PracticeError("not_found", "Firm not found.");
  // Tolerant: until the database change is applied this simply returns nothing.
  const { data: leadRow } = await db.from("ca_firms").select("lead_attribution").eq("id", firmId).maybeSingle();
  const showBilling = can(ctx.roles, "billing.view");
  return {
    firm,
    /** Null until the source database change is applied, or for firms from before it. */
    attribution: attr ?? null,
    /** First click and last click campaign tags (utm_*, gclid, fbclid), when saved. */
    lead: (leadRow as { lead_attribution?: Record<string, Record<string, string>> } | null)?.lead_attribution ?? null,
    billing: billing ? (showBilling ? billing : { plan: billing.plan, cycle: billing.cycle, status: billing.status, trial_ends_at: billing.trial_ends_at }) : null,
    members: members ?? [],
    clients: clients ?? 0,
    documents: docs ?? 0,
    reports: reports ?? [],
    activity: log ?? [],
  };
}

export async function setFirmStatus(ctx: AdminCtx, firmId: string, status: "active" | "suspended" | "flagged", note: string) {
  if (status !== "active" && !note.trim()) throw new PracticeError("note_required", "Say why, so the team knows later.");
  const { data, error } = await ctx.db.from("ca_firms").update({ admin_status: status, admin_note: note.trim() || null }).eq("id", firmId).select("firm_name").maybeSingle();
  if (error || !data) throw new PracticeError("not_found", "Firm not found.");
  await audit(ctx, `firm_${status}`, "ca_firm", firmId, { note: note.trim(), firm: data.firm_name });
  return { ok: true };
}

export async function extendTrial(ctx: AdminCtx, firmId: string, days: number) {
  if (!Number.isInteger(days) || days < 1 || days > 60) throw new PracticeError("bad_days", "Between 1 and 60 days.");
  const { data: b } = await ctx.db.from("ca_billing").select("status, trial_ends_at").eq("ca_firm_id", firmId).maybeSingle();
  if (!b) throw new PracticeError("not_found", "This firm has no billing record yet.");
  if (b.status !== "trialing") throw new PracticeError("not_trial", "Only a firm on the free trial can be given more days.");
  const ends = new Date(Math.max(Date.now(), new Date(b.trial_ends_at).getTime()) + days * DAY).toISOString();
  await ctx.db.from("ca_billing").update({ trial_ends_at: ends, updated_at: new Date().toISOString() }).eq("ca_firm_id", firmId);
  await audit(ctx, "trial_extended", "ca_firm", firmId, { days, ends });
  return { trialEnds: ends };
}

/** Mark firms as test (kept out of every report and the revenue figures) or as real again. Reversible. */
export async function setFirmsTest(ctx: AdminCtx, firmIds: string[], isTest: boolean, note: string) {
  const ids = [...new Set(firmIds)].slice(0, 100);
  if (!ids.length) throw new PracticeError("none", "Pick at least one firm.");
  const { data: rows } = await ctx.db.from("ca_firms").select("id, firm_name, is_demo, is_test").in("id", ids);
  const found = rows ?? [];
  // Demo firms are never switched; firms already in the wanted state are left alone, so Undo never touches them.
  const todo = found.filter((r) => !r.is_demo && Boolean(r.is_test) !== isTest);
  const alreadyThere = found.filter((r) => !r.is_demo && Boolean(r.is_test) === isTest).length;
  const skippedDemo = found.filter((r) => r.is_demo).length;
  const failed: string[] = [];
  const changedIds: string[] = [];
  for (const r of todo) {
    // The database refuses a test firm and a real firm sharing one person; say so plainly.
    const { error } = await ctx.db.from("ca_firms").update({ is_test: isTest } as never).eq("id", r.id);
    if (error) failed.push(`${r.firm_name}: ${/cannot be part|tester/i.test(error.message) ? "its owner also belongs to another firm of the other kind" : error.message}`);
    else {
      changedIds.push(r.id);
      await audit(ctx, isTest ? "firm_marked_test" : "firm_marked_real", "ca_firm", r.id, { firm: r.firm_name, note: note.trim() });
    }
  }
  return { changed: changedIds.length, changedIds, failed, alreadyThere, skippedDemo };
}

/**
 * Permanently deletes a firm and everything it owns (clients, documents, reports, chases, billing record).
 * Guarded: a typed-name confirmation, no paid history, no demo firm. Optionally removes the owner's login.
 */
export async function deleteFirm(ctx: AdminCtx, firmId: string, confirmName: string, alsoDeleteLogin: boolean) {
  const { db } = ctx;
  const { data: firm } = await db.from("ca_firms").select("id, firm_name, email, user_id, is_test, is_demo, created_at").eq("id", firmId).maybeSingle();
  if (!firm) throw new PracticeError("not_found", "Firm not found.");
  if (firm.is_demo) throw new PracticeError("demo_firm", "The demo firm cannot be deleted.");
  if (confirmName.trim() !== String(firm.firm_name).trim()) throw new PracticeError("confirm_mismatch", "Type the firm's name exactly to confirm.");
  const { data: b } = await db.from("ca_billing").select("razorpay_subscription_id, first_payment_id, status").eq("ca_firm_id", firmId).maybeSingle();
  if (b && (b.razorpay_subscription_id || b.first_payment_id || ["active", "past_due", "pending"].includes(String(b.status))))
    throw new PracticeError("has_payments", "This firm has paid or has a live subscription. Cancel and refund it first; paying firms are not deleted from here.");
  const [{ count: clients }, { count: docs }, { count: reports }] = await Promise.all([
    db.from("ca_clients").select("id", { count: "exact", head: true }).eq("ca_firm_id", firmId),
    db.from("ca_document_extractions").select("id", { count: "exact", head: true }).eq("ca_firm_id", firmId),
    db.from("ca_reports_log").select("id", { count: "exact", head: true }).eq("ca_firm_id", firmId),
  ]);
  // Logged first, so the record exists even if something fails half way.
  await audit(ctx, "firm_deleted", "ca_firm", firmId, { firm: firm.firm_name, email: firm.email, wasTest: Boolean(firm.is_test), createdAt: firm.created_at, clients: clients ?? 0, documents: docs ?? 0, reports: reports ?? 0, alsoDeleteLogin });
  const { error } = await db.from("ca_firms").delete().eq("id", firmId);
  if (error) throw new PracticeError("db_error", `Could not delete: ${error.message}`);
  let loginDeleted = false;
  if (alsoDeleteLogin && firm.user_id) {
    const uid = firm.user_id as string;
    const [{ count: otherFirms }, { count: otherSeats }, { count: roles }] = await Promise.all([
      db.from("ca_firms").select("id", { count: "exact", head: true }).eq("user_id", uid),
      db.from("ca_firm_members").select("id", { count: "exact", head: true }).eq("user_id", uid).neq("status", "revoked"),
      db.from("user_roles").select("id", { count: "exact", head: true }).eq("user_id", uid),
    ]);
    // Never remove a login that still belongs to another firm, or that has an admin role.
    if (!otherFirms && !otherSeats && !roles) {
      const { error: authErr } = await db.auth.admin.deleteUser(uid);
      loginDeleted = !authErr;
      await audit(ctx, "firm_owner_login_deleted", "ca_firm", firmId, { ok: loginDeleted, error: authErr?.message ?? null });
    }
  }
  return { deleted: true, loginDeleted };
}

/** Sign-ups by where they came from, for real firms only (test and demo firms are left out). */
export async function signupSources(ctx: AdminCtx, days: number) {
  const since = new Date(Date.now() - Math.min(Math.max(days, 1), 365) * DAY).toISOString();
  const res = await ctx.db
    .from("ca_firms")
    .select("id, is_demo, is_test, signup_channel, signup_source, signup_campaign, signup_content")
    .gte("created_at", since)
    .limit(20000);
  if (res.error) return { ready: false as const, total: 0, tracked: 0, channels: [], campaigns: [] };
  const firms = (res.data ?? []).filter((x) => !x.is_demo && !x.is_test);
  const ids = firms.map((x) => x.id);
  const clientsBy = new Set<string>();
  const paidBy = new Set<string>();
  for (let i = 0; i < ids.length; i += 300) {
    const part = ids.slice(i, i + 300);
    const [{ data: c }, { data: b }] = await Promise.all([
      ctx.db.from("ca_clients").select("ca_firm_id").in("ca_firm_id", part).limit(50000),
      ctx.db.from("ca_billing").select("ca_firm_id, status").in("ca_firm_id", part),
    ]);
    for (const r of c ?? []) clientsBy.add(r.ca_firm_id);
    for (const r of b ?? []) if (["active", "past_due", "pending"].includes(String(r.status))) paidBy.add(r.ca_firm_id);
  }
  const group = (key: (f: (typeof firms)[number]) => string | null) => {
    const m = new Map<string, { label: string; signups: number; activated: number; paid: number }>();
    for (const f of firms) {
      const label = key(f);
      if (!label) continue;
      const row = m.get(label) ?? { label, signups: 0, activated: 0, paid: 0 };
      row.signups++;
      if (clientsBy.has(f.id)) row.activated++;
      if (paidBy.has(f.id)) row.paid++;
      m.set(label, row);
    }
    return [...m.values()].sort((a, b) => b.signups - a.signups).slice(0, 25);
  };
  return {
    ready: true as const,
    total: firms.length,
    tracked: firms.filter((f) => f.signup_channel).length,
    channels: group((f) => f.signup_channel ?? "not tracked"),
    campaigns: group((f) => (f.signup_campaign ? `${f.signup_campaign}${f.signup_content ? ` · ${f.signup_content}` : ""}` : null)),
  };
}

/* ── operations: the agents' work across firms ───────────── */

export async function listRuns(ctx: AdminCtx, f: { status?: string; agent?: string }) {
  let q = ctx.db
    .from("ca_agent_runs")
    .select("id, ca_firm_id, agent, trigger, status, subject_label, subject_id, summary, error, started_at, finished_at, attempt")
    .order("started_at", { ascending: false })
    .limit(150);
  if (f.status === "stuck") q = q.eq("status", "running").lt("started_at", new Date(Date.now() - 10 * 60_000).toISOString());
  else if (f.status) q = q.eq("status", f.status);
  if (f.agent) q = q.eq("agent", f.agent);
  const { data } = await q;
  const rows = data ?? [];
  const names = await firmNames(ctx, rows.map((r) => r.ca_firm_id));
  return rows.map((r) => ({
    ...r,
    firm: names.get(r.ca_firm_id) ?? "—",
    stuck: r.status === "running" && Date.now() - new Date(r.started_at).getTime() > 10 * 60_000,
    retryable: r.agent === "extract" && !!r.subject_id && (r.status === "failed" || r.status === "running"),
  }));
}

/** Reads a document again: the one kind of stuck or failed work an admin can push through. */
export async function retryRun(ctx: AdminCtx, runId: string) {
  const { data: run } = await ctx.db.from("ca_agent_runs").select("id, agent, subject_id, ca_firm_id, status").eq("id", runId).maybeSingle();
  if (!run || run.agent !== "extract" || !run.subject_id) throw new PracticeError("not_retryable", "Only document reads can be retried from here.");
  await ctx.db.from("ca_document_extractions").update({ extract_status: "queued", extract_attempts: 0, extract_next_attempt_at: null, error_message: null }).eq("id", run.subject_id).eq("ca_firm_id", run.ca_firm_id);
  if (run.status === "running") await ctx.db.from("ca_agent_runs").update({ status: "failed", error: "Stopped by an admin and queued again", finished_at: new Date().toISOString() }).eq("id", run.id);
  await audit(ctx, "run_retried", "ca_agent_run", run.id, { document: run.subject_id });
  const { processExtraction } = await import("../practice/documents.server");
  const r = await processExtraction(ctx.db, run.subject_id, { trigger: "retry" }).catch((e) => ({ status: "failed", error: (e as Error).message }));
  return { status: r.status, error: (r as { error?: string }).error ?? null };
}

/* ── billing: subscriptions, ledger, refunds ─────────────── */

export async function subscriptions(ctx: AdminCtx) {
  const { data } = await ctx.db
    .from("ca_billing")
    .select("ca_firm_id, plan, cycle, status, trial_ends_at, current_period_end, cancel_at_period_end, razorpay_subscription_id, updated_at, coupon_code")
    .order("updated_at", { ascending: false })
    .limit(1000);
  const rows = (data ?? []) as BillingRow[];
  const names = await firmNames(ctx, rows.map((r) => r.ca_firm_id));
  return rows.map((r) => ({
    firmId: r.ca_firm_id,
    firm: names.get(r.ca_firm_id) ?? "—",
    plan: PLANS[r.plan]?.name ?? r.plan,
    cycle: r.cycle,
    status: r.cancel_at_period_end ? "cancelling" : r.status,
    state: planState(r),
    mrr: ["active", "past_due", "pending"].includes(r.status) ? Math.round(monthlyValue(r.plan, r.cycle)) : 0,
    renews: r.current_period_end,
    trialEnds: r.status === "trialing" ? r.trial_ends_at : null,
    subscriptionId: r.razorpay_subscription_id,
    coupon: r.coupon_code ?? null,
  }));
}


/** Money that moved, from Razorpay's webhooks and the refunds FynHelp started. Prices include 18% GST. */
export async function ledger(ctx: AdminCtx, days = 90): Promise<LedgerRow[]> {
  const { data, error } = await ctx.db
    .from("ca_billing_events")
    .select("id, event, ca_firm_id, payload, received_at")
    .gte("received_at", new Date(Date.now() - days * DAY).toISOString())
    .order("received_at", { ascending: false })
    .limit(5000);
  if (error) throw new PracticeError("db_error", error.message);
  const rows = (data ?? []) as BillingEvent[];
  const names = await firmNames(ctx, rows.map((r) => r.ca_firm_id ?? ""));
  return ledgerRows(rows, names);
}

export async function ledgerCsv(ctx: AdminCtx, days = 90) {
  const rows = await ledger(ctx, days);
  const esc = (v: unknown) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"` : s;
  };
  const head = ["Date (UTC)", "Firm", "Event", "Payment ID", "Refund ID", "Method", "Amount incl. GST (INR)", "GST 18% (INR)", "Net of GST (INR)"];
  const lines = rows.map((r) => [r.at, r.firm, r.event, r.paymentId, r.refundId, r.method, r.amount.toFixed(2), r.gst.toFixed(2), r.net.toFixed(2)].map(esc).join(","));
  await audit(ctx, "ledger_exported", "billing", null, { days, rows: rows.length });
  return [head.join(","), ...lines].join("\n");
}

/** Full or part refund of a Razorpay payment. Support Agents are capped at ₹5,000. */
export async function refundPayment(ctx: AdminCtx, paymentId: string, amountRupees: number | null, reason: string) {
  if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) throw new PracticeError("bad_payment", "That is not a Razorpay payment ID (pay_…).");
  if (!reason.trim()) throw new PracticeError("reason_required", "Say why this is refunded.");
  const { razorpayApi } = await import("../practice/billing.server");
  const pay = await razorpayApi<{ id: string; amount: number; amount_refunded: number; status: string; notes?: Record<string, string> }>(
    "GET",
    `/payments/${paymentId}`,
    undefined,
    "Razorpay could not find that payment.",
  );
  const left = (pay.amount - (pay.amount_refunded ?? 0)) / 100;
  const amount = amountRupees ?? left;
  if (!(amount > 0) || amount > left) throw new PracticeError("bad_amount", `You can refund up to ₹${left.toLocaleString("en-IN")} on this payment.`);
  if (!can(ctx.roles, "billing.refund.unlimited") && amount > SUPPORT_REFUND_LIMIT)
    throw new PracticeError("over_limit", `Support can refund up to ₹${SUPPORT_REFUND_LIMIT.toLocaleString("en-IN")}. Ask Finance for more.`);
  const refund = await razorpayApi<{ id: string; amount: number }>(
    "POST",
    `/payments/${paymentId}/refund`,
    { amount: Math.round(amount * 100), speed: "normal", notes: { reason: reason.trim().slice(0, 200), by_admin: ctx.userId } },
    "Razorpay could not start the refund. Try again, or refund from the Razorpay Dashboard.",
  );
  const { data: b } = await ctx.db.from("ca_billing").select("ca_firm_id").or(`first_payment_id.eq.${paymentId}`).maybeSingle();
  const { error: logErr } = await ctx.db.from("ca_billing_events").insert({
    id: `admin_refund:${refund.id}`,
    event: "admin.refund",
    ca_firm_id: b?.ca_firm_id ?? pay.notes?.firm_id ?? null,
    payload: { refund_id: refund.id, payment_id: paymentId, amount: refund.amount ?? Math.round(amount * 100), reason: reason.trim(), by: ctx.userId },
  });
  if (logErr) console.error(`[admin] refund ${refund.id} not added to the ledger: ${logErr.message}`);
  await audit(ctx, "refund_issued", "payment", paymentId, { refund: refund.id, amount, reason: reason.trim() });
  return { refundId: refund.id, amount };
}

/* ── coupons ─────────────────────────────────────────────── */

export interface CouponInput {
  code: string;
  kind: "percent" | "flat" | "trial_days";
  value: number;
  razorpayOfferId?: string | null;
  /** Money codes: the first payment only (default), or every payment. */
  duration?: "first" | "forever";
  plans?: PlanKey[] | null;
  cycles?: Cycle[] | null;
  expiresAt?: string | null;
  maxRedemptions?: number | null;
  perFirmLimit?: number;
  note?: string | null;
}

export async function listCoupons(ctx: AdminCtx) {
  const [{ data: coupons }, { data: red }] = await Promise.all([
    ctx.db.from("ca_coupons").select("*").order("created_at", { ascending: false }),
    ctx.db.from("ca_coupon_redemptions").select("code, plan, cycle, subscription_id, at").limit(20000),
  ]);
  return (coupons ?? []).map((c) => {
    const uses = (red ?? []).filter((r) => r.code === c.code);
    const paid = uses.filter((u) => u.subscription_id && u.plan && u.cycle);
    // Revenue each code brought in: first-period list price of the plans it started.
    const revenue = paid.reduce((a, u) => a + planAmountPaise(u.plan as PlanKey, u.cycle as Cycle) / 100, 0);
    const discount = paid.reduce((a, u) => {
      const price = planAmountPaise(u.plan as PlanKey, u.cycle as Cycle) / 100;
      return a + (c.kind === "percent" ? (price * Number(c.value)) / 100 : c.kind === "flat" ? Math.min(price, Number(c.value)) : 0);
    }, 0);
    return {
      ...c,
      uses: uses.length,
      paidUses: paid.length,
      revenue: Math.round(revenue),
      discount: Math.round(discount),
      roi: discount > 0 ? Math.round(((revenue - discount) / discount) * 10) / 10 : null,
      lastUsed: uses.map((u) => u.at).sort().pop() ?? null,
    };
  });
}

export async function createCoupon(ctx: AdminCtx, c: CouponInput) {
  const code = c.code.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,32}$/.test(code)) throw new PracticeError("bad_code", "Codes are 3 to 32 letters, digits, - or _.");
  if (c.kind === "trial_days" && (!Number.isInteger(c.value) || c.value < 1 || c.value > 90)) throw new PracticeError("bad_value", "Trial codes add 1 to 90 whole days.");
  const { couponAmountPaise, PLAN_ORDER } = await import("../practice/billing/plans");
  const plans = c.plans?.length ? c.plans : PLAN_ORDER;
  const cycles = c.cycles?.length ? c.cycles : (["monthly", "annual"] as Cycle[]);
  if (c.kind === "percent") {
    if (!(c.value >= 1 && c.value <= 90)) throw new PracticeError("bad_value", "A percentage is between 1 and 90. For a free first month or longer, use free trial days.");
  } else if (c.kind === "flat") {
    if (!(c.value >= 1)) throw new PracticeError("bad_value", "Enter how many rupees the code takes off.");
  }
  // A money code must leave every plan it covers with a price of at least ₹1.
  if (c.kind !== "trial_days") {
    const { gstPercent } = await import("../practice/billing.server");
    const tooBig = plans.flatMap((p) => cycles.map((y) => ({ p, y }))).find(({ p, y }) => couponAmountPaise(p, y, gstPercent(), { kind: c.kind, value: c.value }) === null);
    if (tooBig) throw new PracticeError("bad_value", `That is more than the ${PLANS[tooBig.p].name} ${tooBig.y === "annual" ? "yearly" : "monthly"} plan costs. Lower it, or limit the code to bigger plans.`);
  }
  const { error } = await ctx.db.from("ca_coupons").insert({
    code,
    kind: c.kind,
    value: c.value,
    // Older codes carry a Razorpay offer made by hand; new ones do not need one.
    razorpay_offer_id: c.kind === "trial_days" ? null : c.razorpayOfferId?.trim() || null,
    duration: c.duration === "forever" ? "forever" : "first",
    plans: c.plans?.length ? c.plans : null,
    cycles: c.cycles?.length ? c.cycles : null,
    expires_at: c.expiresAt || null,
    max_redemptions: c.maxRedemptions || null,
    per_firm_limit: c.perFirmLimit && c.perFirmLimit > 0 ? c.perFirmLimit : 1,
    note: c.note?.trim() || null,
    created_by: ctx.userId,
  });
  if (error) throw new PracticeError("db_error", /duplicate/i.test(error.message) ? "That code already exists." : error.message);

  // Set it up in Razorpay now, so a problem shows here and the first customer is not the one who finds it.
  let prepared = 0;
  let warning: string | null = null;
  if (c.kind !== "trial_days" && !c.razorpayOfferId?.trim()) {
    const billing = await import("../practice/billing.server");
    if (!billing.razorpayReady()) {
      warning = "Payments are not connected yet, so the Razorpay plans will be created the first time someone uses the code.";
    } else {
      try {
        for (const p of plans) for (const y of cycles) {
          await billing.discountedPlanId(ctx.db, p, y, { code, kind: c.kind, value: c.value });
          prepared++;
        }
      } catch (e) {
        await ctx.db.from("ca_coupons").delete().eq("code", code);
        throw new PracticeError("razorpay_error", `Razorpay would not set the code up (${(e as Error).message}). Nothing was created. Try again in a minute.`);
      }
    }
  }
  await audit(ctx, "coupon_created", "coupon", code, { ...c, code, prepared });
  return { code, prepared, warning };
}

export async function setCouponActive(ctx: AdminCtx, code: string, active: boolean) {
  await ctx.db.from("ca_coupons").update({ active }).eq("code", code);
  await audit(ctx, active ? "coupon_enabled" : "coupon_disabled", "coupon", code, {});
  return { ok: true };
}

/* ── admin team ──────────────────────────────────────────── */

export async function team(ctx: AdminCtx) {
  const { data, error } = await ctx.db.rpc("admin_team");
  if (error) throw new PracticeError("db_error", error.message);
  const people = (data ?? []) as { user_id: string; email: string; roles: string[]; mfa_enabled: boolean; last_sign_in_at: string | null; banned_until: string | null }[];
  const { data: sessions } = await ctx.db
    .from("admin_sessions")
    .select("user_id, ip, created_at, last_seen_at, revoked_at")
    .in("user_id", people.map((p) => p.user_id).length ? people.map((p) => p.user_id) : ["00000000-0000-0000-0000-000000000000"])
    .order("created_at", { ascending: false })
    .limit(2000);
  return people.map((p) => {
    const mine = (sessions ?? []).filter((s) => s.user_id === p.user_id);
    const last = mine[0];
    return {
      userId: p.user_id,
      email: p.email,
      roles: p.roles,
      mfa: p.mfa_enabled,
      lastLoginAt: last?.created_at ?? p.last_sign_in_at,
      lastLoginIp: last?.ip ?? null,
      activeSessions: mine.filter((s) => !s.revoked_at && Date.now() - new Date(s.last_seen_at).getTime() < 15 * 60_000).length,
      deactivated: !!(p.banned_until && new Date(p.banned_until).getTime() > Date.now()),
      you: p.user_id === ctx.userId,
    };
  });
}

async function superAdmins(ctx: AdminCtx) {
  const { data } = await ctx.db.from("user_roles").select("user_id").in("role", ["super_admin", "admin"]);
  return new Set((data ?? []).map((r) => r.user_id));
}

export async function setRole(ctx: AdminCtx, userId: string, role: AdminRole) {
  if (!ASSIGNABLE_ROLES.includes(role)) throw new PracticeError("bad_role", "Pick one of the available roles.");
  if (userId === ctx.userId) throw new PracticeError("self", "Ask another Super Admin to change your own role.");
  const supers = await superAdmins(ctx);
  if (supers.has(userId) && role !== "super_admin" && supers.size <= 1) throw new PracticeError("last_super", "Keep at least one Super Admin.");
  await ctx.db.from("user_roles").delete().eq("user_id", userId).in("role", ADMIN_ROLES);
  const { error } = await ctx.db.from("user_roles").insert({ user_id: userId, role });
  if (error) throw new PracticeError("db_error", error.message);
  await ctx.db.rpc("admin_revoke_sessions", { target: userId });
  await audit(ctx, "admin_role_set", "user", userId, { role });
  return { ok: true };
}

export async function inviteAdmin(ctx: AdminCtx, email: string, role: AdminRole) {
  if (!ASSIGNABLE_ROLES.includes(role)) throw new PracticeError("bad_role", "Pick one of the available roles.");
  const addr = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) throw new PracticeError("bad_email", "Enter a work email.");
  const site = process.env["SITE_URL"] || process.env["PUBLIC_SITE_URL"] || "https://fynhelp.com";
  let userId: string | null = null;
  const invited = await ctx.db.auth.admin.inviteUserByEmail(addr, { redirectTo: `${site}/reset-password` });
  if (invited.data?.user) userId = invited.data.user.id;
  else {
    // Already has an account: find it and give it the role.
    const { data: list } = await ctx.db.auth.admin.listUsers({ page: 1, perPage: 1000 });
    userId = list?.users.find((u) => u.email?.toLowerCase() === addr)?.id ?? null;
  }
  if (!userId) throw new PracticeError("invite_failed", invited.error?.message ?? "The invite could not be sent.");
  await ctx.db.from("user_roles").delete().eq("user_id", userId).in("role", ADMIN_ROLES);
  const { error } = await ctx.db.from("user_roles").insert({ user_id: userId, role });
  if (error) throw new PracticeError("db_error", error.message);
  await audit(ctx, "admin_invited", "user", userId, { email: addr, role });
  return { userId };
}

export async function revokeSessions(ctx: AdminCtx, userId: string) {
  const { data } = await ctx.db.rpc("admin_revoke_sessions", { target: userId });
  await audit(ctx, "admin_sessions_revoked", "user", userId, { sessions: data });
  return { revoked: Number(data ?? 0) };
}

export async function deactivateAdmin(ctx: AdminCtx, userId: string) {
  if (userId === ctx.userId) throw new PracticeError("self", "You cannot deactivate yourself.");
  const supers = await superAdmins(ctx);
  if (supers.has(userId) && supers.size <= 1) throw new PracticeError("last_super", "Keep at least one Super Admin.");
  await ctx.db.from("user_roles").delete().eq("user_id", userId).in("role", ADMIN_ROLES);
  await ctx.db.rpc("admin_revoke_sessions", { target: userId });
  await audit(ctx, "admin_deactivated", "user", userId, {});
  return { ok: true };
}

/* ── audit trail ─────────────────────────────────────────── */

export async function auditLog(ctx: AdminCtx) {
  const { data } = await ctx.db
    .from("admin_audit_logs")
    .select("id, admin_user_id, action, target_type, target_id, details, ip_address, created_at")
    .order("created_at", { ascending: false })
    .limit(300);
  const { data: people } = await ctx.db.rpc("admin_team");
  const email = new Map(((people ?? []) as { user_id: string; email: string }[]).map((p) => [p.user_id, p.email]));
  return (data ?? []).map((r) => ({ ...r, admin: email.get(r.admin_user_id) ?? r.admin_user_id }));
}

/* ── system health ───────────────────────────────────────── */

type Check = { key: string; name: string; status: "ok" | "warn" | "down"; detail: string; ms?: number };

const has = (...keys: string[]) => keys.every((k) => !!process.env[k]);

/** Live checks of the services FynHelp depends on. Reports whether settings exist, never their values. */
export async function systemHealth(ctx: AdminCtx) {
  const checks: Check[] = [];
  const timed = async (key: string, name: string, fn: () => Promise<string | null>) => {
    const t = Date.now();
    try {
      const err = await fn();
      const ms = Date.now() - t;
      checks.push({ key, name, ms, status: err ? "down" : ms > 1500 ? "warn" : "ok", detail: err ?? (ms > 1500 ? "Slow response" : "Responding") });
    } catch (e) {
      checks.push({ key, name, ms: Date.now() - t, status: "down", detail: (e as Error).message });
    }
  };
  await timed("db", "Database", async () => (await ctx.db.from("ca_firms").select("id", { count: "exact", head: true })).error?.message ?? null);
  await timed("auth", "Sign-in service", async () => (await ctx.db.auth.admin.listUsers({ page: 1, perPage: 1 })).error?.message ?? null);

  const keyId = process.env["RAZORPAY_KEY_ID"] ?? "";
  const config = (key: string, name: string, ok: boolean, okText: string, missing: string, warn = false): Check => ({
    key, name, status: ok ? "ok" : warn ? "warn" : "down", detail: ok ? okText : missing,
  });
  checks.push(
    config("razorpay", "Razorpay payments", has("RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"),
      keyId.startsWith("rzp_live_") ? "Live keys set" : "Test keys set", "RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET is not set"),
    config("razorpay_webhook", "Razorpay webhook", has("RAZORPAY_WEBHOOK_SECRET"), "Signing secret set", "RAZORPAY_WEBHOOK_SECRET is not set; payments will not update plans"),
    config("email", "Outgoing email", has("RESEND_API_KEY"), "Resend key set", "RESEND_API_KEY is not set; reminders and chasers will not send"),
    config("gmail", "Gmail intake", has("GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_ENCRYPTION_KEY"), "Google sign-in and encryption key set", "Gmail settings are incomplete; firms cannot connect Gmail", true),
    (() => {
      const problems = zohoConfigProblems(process.env);
      // Not set at all is a choice (Zoho Books stays off); a wrong value is a fault firms will hit.
      const unset = !process.env["ZOHO_CLIENT_ID"] && !process.env["ZOHO_CLIENT_SECRET"];
      return config("zoho", "Zoho Books sign-in", problems.length === 0, "Client id and secret set and clean", unset ? "Zoho Books is not set up (ZOHO_CLIENT_ID and ZOHO_CLIENT_SECRET)" : problems.join(". "), true);
    })(),
    config("ocr", "Scanned document reading", has("OCR_SPACE_API_KEY"), "OCR key set", "OCR_SPACE_API_KEY is not set; scans and photos cannot be read", true),
    config("cron", "Scheduled jobs", has("CRON_SECRET") || has("CA_CRON_SECRET"), "Cron secret set", "No cron secret; scheduled chasers and reminders will not run", true),
  );

  // The WhatsApp reminder messages are FynHelp's to run, so their approval status lives here and not in firms' Settings.
  await timed("whatsapp_templates", "WhatsApp reminder messages", async () => {
    const { touchSender } = await import("@/lib/practice/touchpoints/whatsapp.server");
    const sender = touchSender();
    if (!sender) return "WhatsApp is not set up (access token or number ID missing)";
    if (!sender.wabaId) return "WHATSAPP_WABA_ID is not set, so message approval cannot be checked";
    const { stagesView } = await import("@/lib/practice/whatsappTemplates.server");
    const stages = await stagesView(sender);
    const names = stages.map((s) => `${s.label}: ${s.using ? (s.status === "approved" ? "ready" : `using ${s.using}`) : s.status}`).join(" · ");
    if (!stages.some((s) => s.using)) return `No reminder can be sent. ${names}`;
    // Ready, but a button that opens the wrong page makes the link "not valid" for the client: that is an admin problem, said here.
    const wrong = stages.find((s) => (s as { linkProblem?: string | null }).linkProblem);
    if (wrong) return `Upload button problem: "${wrong.using}" ${(wrong as { linkProblem?: string }).linkProblem}`;
    return null;
  });

  const since = new Date(Date.now() - DAY).toISOString();
  const stuckBefore = new Date(Date.now() - 10 * 60_000).toISOString();
  // The AI reader: which providers this deployment can reach, and what the last day's calls actually did. The reason a call failed
  // is for admins only; firms see a plain message.
  const aiCalls = await ctx.db.from("ca_ai_calls").select("ca_firm_id, purpose, provider, model, status, error, created_at").gte("created_at", since).order("created_at", { ascending: false }).limit(2000);
  const allCalls = (aiCalls.data ?? []) as { ca_firm_id: string | null; purpose: string; provider: string | null; model: string | null; status: string; error: string | null; created_at: string }[];
  // WhatsApp faults share the table but are not AI calls: kept apart so they never move the AI reader's status.
  const waFaults = allCalls.filter((r) => r.purpose === "whatsapp_send" || r.purpose === "whatsapp_inbound");
  const aiRows = allCalls.filter((r) => r.purpose !== "whatsapp_send" && r.purpose !== "whatsapp_inbound");
  // A step that ran out of its own time budget and carried on with rules is slow, not broken: counted apart from real failures.
  const isSlow = (r: { error: string | null }) => /took too long; rules used/i.test(String(r.error ?? ""));
  const aiSlow = aiRows.filter((r) => r.status === "error" && isSlow(r));
  const aiFailed = aiRows.filter((r) => r.status === "error" && !isSlow(r));
  {
    const keyed = Boolean(process.env["GEMINI_API_KEY"] || process.env["GOOGLE_API_KEY"] || process.env["GOOGLE_GENERATIVE_AI_API_KEY"] || process.env["GEMINI_KEY"] || process.env["GROQ_API_KEY"] || process.env["LOVABLE_API_KEY"]);
    const edge = Boolean((process.env["SUPABASE_URL"] ?? process.env["NEXT_PUBLIC_SUPABASE_URL"]) && process.env["SUPABASE_SERVICE_ROLE_KEY"]) && process.env["PRACTICE_AI_DISABLED"] !== "1";
    const rate = aiRows.length ? aiFailed.length / aiRows.length : 0;
    const last = aiFailed[0]?.error ? String(aiFailed[0].error).replace(/(AIza[0-9A-Za-z_-]{10,}|sk-[0-9A-Za-z_-]{10,}|key=[^&\s]+)/g, "[key]").slice(0, 200) : null;
    checks.push({
      key: "ai", name: "AI reader (document reading)",
      status: !keyed && !edge ? "down" : rate > 0.5 && aiRows.length >= 3 ? "down" : rate > 0.2 || aiSlow.length / Math.max(1, aiRows.length) > 0.5 ? "warn" : "ok",
      detail: !keyed && !edge ? "No AI key is visible to the server. Set GEMINI_API_KEY for Production and redeploy."
        : `${keyed ? "A provider key is set" : "No provider key; using the built-in fallback"}. Last 24 hours: ${aiRows.length} calls, ${aiFailed.length} failed${aiSlow.length ? `, ${aiSlow.length} ran out of time and used rules (documents still read)` : ""}${last ? `. Last error: ${last}` : ""}`,
    });
  }
  {
    const last = waFaults[0];
    checks.push({
      key: "whatsapp_send", name: "WhatsApp sending and receiving (last 24 hours)",
      status: waFaults.length ? "warn" : "ok",
      detail: waFaults.length ? `${waFaults.length} problem${waFaults.length === 1 ? "" : "s"} (sends not delivered, or messages from numbers not linked to a firm). Latest: ${String(last!.error ?? "").slice(0, 220)}` : "No send failures recorded",
    });
  }
  const [runs, stuck, failedRuns, queue, lastWebhook, lastSchedule] = await Promise.all([
    ctx.db.from("ca_agent_runs").select("status").gte("started_at", since).limit(5000),
    ctx.db.from("ca_agent_runs").select("id", { count: "exact", head: true }).eq("status", "running").lt("started_at", stuckBefore),
    ctx.db.from("ca_agent_runs").select("id, ca_firm_id, agent, error, detail, started_at").eq("status", "failed").gte("started_at", since).order("started_at", { ascending: false }).limit(8),
    ctx.db.from("ca_document_extractions").select("extract_status").in("extract_status", ["queued", "retry", "processing", "failed"]).limit(5000),
    ctx.db.from("ca_billing_events").select("event, received_at").order("received_at", { ascending: false }).limit(1).maybeSingle(),
    ctx.db.from("ca_agent_runs").select("started_at").eq("trigger", "schedule").order("started_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const byStatus: Record<string, number> = {};
  for (const r of runs.data ?? []) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  const docs: Record<string, number> = {};
  for (const r of queue.data ?? []) docs[r.extract_status] = (docs[r.extract_status] ?? 0) + 1;
  const total = (runs.data ?? []).length;
  const failRate = total ? (byStatus["failed"] ?? 0) / total : 0;
  checks.push({
    key: "agents", name: "Agents (last 24 hours)",
    status: (stuck.count ?? 0) > 0 || failRate > 0.25 ? "warn" : "ok",
    detail: total ? `${total} runs, ${byStatus["failed"] ?? 0} failed, ${stuck.count ?? 0} stuck` : "No runs in the last 24 hours",
  });
  const names = await firmNames(ctx, (failedRuns.data ?? []).map((r) => r.ca_firm_id));
  const aiNames = await firmNames(ctx, [...aiFailed.slice(0, 15), ...waFaults.slice(0, 15)].map((r) => r.ca_firm_id).filter((x): x is string => Boolean(x)));
  return {
    checkedAt: new Date().toISOString(),
    checks,
    runs: { total, byStatus, stuck: stuck.count ?? 0 },
    documents: docs,
    lastWebhook: lastWebhook.data ?? null,
    lastScheduledRun: lastSchedule.data?.started_at ?? null,
    recentFailures: (failedRuns.data ?? []).map((r) => ({ id: r.id, agent: r.agent, error: r.error, started_at: r.started_at, firm: names.get(r.ca_firm_id) ?? "—", adminNote: ((r.detail ?? {}) as { admin_note?: string }).admin_note ?? null })),
    waFailures: waFaults.slice(0, 15).map((r) => ({ at: r.created_at, firm: r.ca_firm_id ? (aiNames.get(r.ca_firm_id) ?? "—") : "—", error: String(r.error ?? "").slice(0, 400) })),
    aiFailures: aiFailed.slice(0, 15).map((r) => ({ at: r.created_at, firm: r.ca_firm_id ? (aiNames.get(r.ca_firm_id) ?? "—") : "—", purpose: r.purpose, provider: r.provider ?? "—", model: r.model ?? "—", error: String(r.error ?? "").replace(/(AIza[0-9A-Za-z_-]{10,}|sk-[0-9A-Za-z_-]{10,}|key=[^&\s]+)/g, "[key]").slice(0, 300) })),
  };
}

/** Admin only: asks every AI provider this deployment has a tiny question and says which answered, or why not. No key is shown. */
export async function aiReaderCheck(_ctx: AdminCtx) {
  return (await import("@/lib/practice/llm.server")).checkAiProviders();
}

/* ── follow-ups: people who stalled on the way ───────────── */

const IST_DAY = (iso: string) => new Date(new Date(iso).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

export async function followUps(ctx: AdminCtx, status: "open" | "closed", refresh = false) {
  const { db } = ctx;
  const now = new Date();
  const thirty = new Date(now.getTime() - 30 * DAY).toISOString();
  const q = db.from("ca_touchpoints").select("*");
  const { data } = await (status === "open"
    ? q.eq("status", "open").order("hot", { ascending: false }).order("due_at", { ascending: true }).limit(300)
    : q.neq("status", "open").gte("created_at", thirty).order("created_at", { ascending: false }).limit(300));
  const rows = (data ?? []).filter((r) => status === "closed" || !r.snoozed_until || new Date(String(r.snoozed_until)) <= now);
  const { scriptFor } = await import("../practice/touchpoints/rules");

  // The funnel for everyone who signed up in the last 30 days (test and demo firms never count).
  const { data: firms } = await db.from("ca_firms").select("id, created_at, is_demo, is_test").gte("created_at", thirty).limit(5000);
  const real = (firms ?? []).filter((f) => !f.is_demo && !f.is_test);
  const ids = real.map((f) => String(f.id));
  const [clients, docs, bills, unfinished] = ids.length
    ? await Promise.all([
        db.from("ca_clients").select("ca_firm_id").in("ca_firm_id", ids).limit(50000),
        db.from("ca_document_extractions").select("ca_firm_id").in("ca_firm_id", ids).limit(50000),
        db.from("ca_billing").select("ca_firm_id, activated_at, first_paid_at").in("ca_firm_id", ids).limit(5000),
        db.from("ca_touchpoints").select("id", { count: "exact", head: true }).eq("kind", "signup_unfinished").gte("created_at", thirty),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }, { count: 0 }];
  const has = (r: { data: { ca_firm_id: unknown }[] | null }) => new Set((r.data ?? []).map((x) => String(x.ca_firm_id)));
  const withClient = has(clients as never);
  const withDoc = has(docs as never);
  const activated = new Set(((bills.data ?? []) as { ca_firm_id: string; activated_at: string | null }[]).filter((b) => b.activated_at).map((b) => b.ca_firm_id));
  const paying = new Set(((bills.data ?? []) as { ca_firm_id: string; first_paid_at: string | null }[]).filter((b) => b.first_paid_at).map((b) => b.ca_firm_id));
  const count = (s: Set<string>) => ids.filter((i) => s.has(i)).length;
  const funnel = [
    { label: "Signed up", n: real.length + Number((unfinished as { count?: number }).count ?? 0) },
    { label: "Firm created", n: real.length },
    { label: "First client", n: count(withClient) },
    { label: "First upload", n: count(withDoc) },
    { label: "First reconciliation", n: count(activated) },
    { label: "Paying", n: count(paying) },
  ];

  const { data: recent } = await db.from("ca_touchpoints").select("status, recovered, outcome, email_sent_at, whatsapp_sent_at, callback_requested_at").gte("created_at", thirty).limit(5000);
  const r = recent ?? [];
  const stats = {
    opened: r.length,
    open: r.filter((x) => x.status === "open").length,
    cameBack: r.filter((x) => x.status === "auto_resolved" && x.recovered).length,
    movedOn: r.filter((x) => x.status === "auto_resolved" && !x.recovered).length,
    reached: r.filter((x) => x.status === "done" && x.outcome === "reached").length,
    emailed: r.filter((x) => x.email_sent_at).length,
    whatsapped: r.filter((x) => x.whatsapp_sent_at).length,
    asked: r.filter((x) => x.callback_requested_at).length,
  };

  // Is it running? When the hourly job last ran, whether email can leave the server, and what actually went out.
  const [{ data: runs }, lifecycleSent] = await Promise.all([
    db.from("ca_job_runs").select("job, ran_at, result").in("job", ["touchpoints", "lifecycle"]).order("ran_at", { ascending: false }).limit(60),
    db.from("ca_lifecycle_emails").select("id", { count: "exact", head: true }).gte("sent_at", thirty),
  ]);
  const lastRun = (job: string) => {
    const r = (runs ?? []).find((x) => x.job === job);
    if (!r) return null;
    const res = (r.result ?? {}) as Record<string, unknown>;
    const n = (k: string) => (typeof res[k] === "number" ? (res[k] as number) : null);
    return { at: String(r.ran_at), opened: n("opened"), emailed: n("emailed"), whatsapped: n("whatsapped"), checked: n("checked"), sent: n("sent"), errors: n("errors") };
  };
  const delivery = {
    emailConnected: Boolean(process.env["RESEND_API_KEY"]),
    touchpoints: lastRun("touchpoints"),
    lifecycle: lastRun("lifecycle"),
    lifecycleEmails30: lifecycleSent.count ?? 0,
  };

  // Is WhatsApp ready for follow-ups? One line per template, in words.
  const { touchSender } = await import("../practice/touchpoints/whatsapp.server");
  const { listTemplates } = await import("../practice/whatsappTemplates.server");
  const { TOUCH_TEMPLATES, TOUCH_TEMPLATES_UTILITY, pickTouchTemplate, marketingAllowed } = await import("../practice/touchpoints/whatsapp");
  const sender = touchSender();
  const language = (process.env["WHATSAPP_TEMPLATE_LANG"] ?? "").trim() || "en";
  // "Check again" reads Meta now instead of the list kept for a few minutes.
  const metaList = sender?.wabaId ? await listTemplates({ wabaId: sender.wabaId, token: sender.token }, Date.now(), { fresh: refresh }) : null;
  const names = { setup: process.env["WHATSAPP_TOUCH_SETUP_TEMPLATE"], trial: process.env["WHATSAPP_TOUCH_TRIAL_TEMPLATE"], plan: process.env["WHATSAPP_TOUCH_PLAN_TEMPLATE"], issue: process.env["WHATSAPP_TOUCH_ISSUE_TEMPLATE"], ready: process.env["WHATSAPP_TOUCH_READY_TEMPLATE"], engage: process.env["WHATSAPP_TOUCH_ENGAGE_TEMPLATE"] };
  // The wording to submit for each template; the "get started" nudge has only its Marketing wording.
  const submit = (k: "setup" | "trial" | "plan" | "issue" | "ready" | "engage") => (k === "engage" ? TOUCH_TEMPLATES.engage : TOUCH_TEMPLATES_UTILITY[k]);
  const whatsapp = {
    ready: Boolean(sender?.wabaId && metaList),
    problem: !sender ? "FynHelp's WhatsApp number or token is not set up." : !sender.wabaId ? "Add WHATSAPP_WABA_ID so FynHelp can check the templates." : !metaList ? "Could not read the templates from Meta." : null,
    marketingAllowed: marketingAllowed(process.env["WHATSAPP_TOUCH_ALLOW_MARKETING"]),
    language,
    /** The last four characters of the account id the templates were read from, so a wrong account is easy to spot. */
    account: sender?.wabaId ? `…${sender.wabaId.slice(-4)}` : null,
    /** Every FynHelp template Meta returned for that account, exactly as Meta spells it. */
    found: (metaList ?? [])
      .filter((t) => /^fh_/i.test(t.name))
      .map((t) => ({ name: t.name, language: t.language, status: t.status, category: t.category ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    totalTemplates: metaList?.length ?? 0,
    templates: (["setup", "trial", "plan", "issue", "ready", "engage"] as const).map((k) => {
      const pick = metaList
        ? pickTouchTemplate(k, metaList, { envName: names[k], language, allowMarketing: marketingAllowed(process.env["WHATSAPP_TOUCH_ALLOW_MARKETING"]) })
        : { name: names[k] || submit(k).name, template: undefined, marketing: false, why: "not checked" };
      return {
        key: k,
        /** The template that will be used (or the one to submit, when none works). */
        name: pick.name,
        ok: Boolean(pick.template),
        /** Sending, but at the Marketing rate: submit the plain wording as Utility to bring the cost down. */
        marketing: pick.marketing,
        why: pick.template ? null : pick.why,
        submitName: submit(k).name,
        body: submit(k).body,
        /** Marketing by nature: there is no Utility wording to submit instead. */
        marketingOnly: k === "engage",
      };
    }),
  };

  return {
    funnel,
    stats,
    delivery,
    whatsapp,
    rows: rows.map((t) => ({
      id: String(t.id),
      kind: String(t.kind),
      headline: String(t.headline),
      hot: Boolean(t.hot),
      status: String(t.status),
      name: (t.name as string | null) ?? null,
      email: (t.email as string | null) ?? null,
      phone: (t.phone as string | null) ?? null,
      whatsappOk: Boolean(t.whatsapp_ok),
      firmId: (t.ca_firm_id as string | null) ?? null,
      since: IST_DAY(String(t.created_at)),
      dueAt: String(t.due_at),
      emailSentAt: (t.email_sent_at as string | null) ?? null,
      whatsappSentAt: (t.whatsapp_sent_at as string | null) ?? null,
      whatsappError: (t.whatsapp_error as string | null) ?? null,
      callbackRequested: Boolean(t.callback_requested_at),
      replied: Boolean(t.replied_at),
      outcome: (t.outcome as string | null) ?? null,
      note: (t.note as string | null) ?? null,
      doneBy: (t.done_by as string | null) ?? null,
      recovered: Boolean(t.recovered),
      script: scriptFor(t.kind as never, { name: (t.name as string | null) ?? null, firmName: ((t.detail ?? {}) as { firmName?: string }).firmName ?? null, clients: Number(((t.detail ?? {}) as { clients?: number }).clients ?? 0), documents: Number(((t.detail ?? {}) as { documents?: number }).documents ?? 0) }, ctx.email?.split("@")[0]),
    })),
  };
}

const OUTCOMES = ["reached", "no_answer", "not_interested", "needs_demo", "wrong_number", "other"] as const;

export async function followUpAct(
  ctx: AdminCtx,
  id: string,
  act: { action: "done" | "snooze" | "dismiss" | "reopen"; outcome?: (typeof OUTCOMES)[number]; note?: string },
) {
  const { db } = ctx;
  const { data: t } = await db.from("ca_touchpoints").select("id, status, kind, ca_firm_id").eq("id", id).maybeSingle();
  if (!t) throw new PracticeError("not_found", "That follow-up no longer exists.");
  const note = act.note?.trim().slice(0, 500) || null;
  const patch: Record<string, unknown> =
    act.action === "done"
      ? { status: "done", outcome: act.outcome ?? "other", note, done_by: ctx.email, done_at: new Date().toISOString() }
      : act.action === "snooze"
        ? { snoozed_until: new Date(Date.now() + 2 * DAY).toISOString(), ...(note ? { note } : {}) }
        : act.action === "dismiss"
          ? { status: "dismissed", note, done_by: ctx.email, done_at: new Date().toISOString() }
          : { status: "open", snoozed_until: null, done_at: null };
  const { error } = await db.from("ca_touchpoints").update(patch).eq("id", id);
  if (error) throw new PracticeError("db_error", error.message);
  await audit(ctx, `followup_${act.action}`, "ca_touchpoint", id, { kind: t.kind, outcome: act.outcome ?? null });
  return { ok: true };
}

/* ── Tally connector health ──────────────────────────────── */

/** One row per active connector across every firm, worst first. Read-only: it changes nothing and sends nothing. */
export async function listTallyHealth(ctx: AdminCtx) {
  const { summariseTallyHealth } = await import("./tallyHealth");
  const { updateOffer } = await import("@/lib/practice/tallyConnector");
  const [{ data: cons }, { data: cos }, { data: posts }] = await Promise.all([
    ctx.db.from("ca_tally_connectors").select("id, ca_firm_id, name, agent_version, last_seen_at, is_active, last_error").eq("is_active", true).limit(1000),
    ctx.db.from("ca_tally_companies").select("id, ca_firm_id, connector_id, company_name, business_id, fy_start").limit(5000),
    ctx.db.from("ca_tally_postings").select("company_id, status, approved_at, updated_at").in("status", ["queued", "failed"]).limit(5000),
  ]);
  const latest = updateOffer(process.env).latest_version ?? "1.8.0";
  const out = summariseTallyHealth(
    { connectors: (cons ?? []) as never, companies: (cos ?? []) as never, postings: (posts ?? []) as never },
    Date.now(),
    latest,
  );
  const names = await firmNames(ctx, out.rows.map((r) => r.firmId));
  return { latest, summary: out.summary, rows: out.rows.map((r) => ({ ...r, firm: names.get(r.firmId) ?? "—" })) };
}
