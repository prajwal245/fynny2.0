/**
 * Sales dashboard data for the admin panel.
 *
 * Who may see what is decided HERE, from the signed-in user's own roles (never from anything the browser sends):
 *   sales_manager / admin   every rep, targets, corrections
 *   sales_rep               only the rows credited to their own handle, no team totals, no other people's firms
 * Nothing about billing amounts, documents, clients' names, transactions, MIS, AI usage or audit logs is read at all.
 */
import { PracticeError } from "../practice/core";
import { fetchAll } from "../practice/db.server";
import { audit, type AdminCtx } from "./security.server";
import { can } from "./rbac";
import { buildDashboard, CAMPAIGN_DEFAULT, GOAL, type BillingIn, type DemoIn, type FirmIn, type Params, type RepIn } from "../sales/dashboard";
import { istDay, istWeek } from "../sales/credit";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TAG_RE = /^[a-z0-9_.-]{1,60}$/;

export interface SalesScope {
  kind: "all" | "own";
  handle?: string;
}

/** The scope the signed-in person has. A rep with no handle set up sees nothing, with the reason. */
export async function salesScope(ctx: AdminCtx): Promise<{ kind: "all" } | { kind: "own"; handle: string }> {
  if (can(ctx.roles, "sales.view_all")) return { kind: "all" };
  if (!can(ctx.roles, "sales.view_own")) throw new PracticeError("forbidden", "Your role does not allow this.");
  const { data } = await ctx.db.from("sales_reps").select("handle, active").eq("user_id", ctx.userId).maybeSingle();
  const row = data as { handle: string; active: boolean } | null;
  if (!row || !row.active) throw new PracticeError("no_handle", "No sales handle is set up for your login yet. Ask a sales manager to add you.");
  return { kind: "own", handle: row.handle };
}

export function normaliseParams(raw: Partial<Params> | undefined, now = Date.now()): Params {
  const week = istWeek(istDay(now));
  const from = raw?.from && DAY_RE.test(raw.from) ? raw.from : week.from;
  const to = raw?.to && DAY_RE.test(raw.to) ? raw.to : week.to;
  const tag = (v: string | undefined, dflt: string) => (v === "all" ? "all" : v && TAG_RE.test(v) ? v : dflt);
  return {
    from: from <= to ? from : to,
    to: from <= to ? to : from,
    campaign: tag(raw?.campaign, CAMPAIGN_DEFAULT),
    rep: tag(raw?.rep, "all"),
    medium: tag(raw?.medium, "all"),
  };
}

async function loadReps(ctx: AdminCtx): Promise<RepIn[]> {
  const { data, error } = await ctx.db.from("sales_reps").select("user_id, handle, display_name, active, daily_targets").order("display_name").limit(500);
  if (error) throw new PracticeError("db_error", error.message);
  return (data ?? []) as RepIn[];
}

export async function salesDashboard(ctx: AdminCtx, rawParams: Partial<Params> | undefined, now = Date.now()) {
  const scope = await salesScope(ctx);
  const params = normaliseParams(rawParams, now);
  if (scope.kind === "own") params.rep = "all";
  // One load covers the screen's range and the team goal's range.
  const from = params.from < GOAL.start ? params.from : GOAL.start;
  const to = params.to > istDay(now) ? params.to : istDay(now);
  const since = new Date(Date.parse(`${from}T00:00:00Z`) - 5.5 * 3_600_000).toISOString();
  const until = new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000 - 5.5 * 3_600_000).toISOString();
  const [reps, firms] = await Promise.all([
    loadReps(ctx),
    fetchAll<FirmIn & { is_test: boolean | null; is_demo: boolean | null; credited_rep_by: string | null }>((a, b) =>
      ctx.db
        .from("ca_firms")
        .select("id, firm_name, email, phone, created_at, lead_attribution, credited_rep, credited_rep_reason, credited_rep_by, signup_helped_by, is_test, is_demo")
        .gte("created_at", since)
        .lt("created_at", until)
        .order("created_at", { ascending: false })
        .order("id")
        .range(a, b),
    ),
  ]);
  const real = firms.filter((f) => !f.is_test && !f.is_demo);
  // Who set a correction, by name, so the screen can say "(set by Name)".
  const setters = [...new Set(real.map((f) => f.credited_rep_by).filter((x): x is string => Boolean(x)))];
  const names = new Map<string, string>();
  if (setters.length) {
    const { data: r } = await ctx.db.from("sales_reps").select("user_id, display_name").in("user_id", setters);
    for (const x of (r ?? []) as { user_id: string; display_name: string }[]) names.set(x.user_id, x.display_name);
  }
  const ids = real.map((f) => f.id);
  const billing: BillingIn[] = [];
  const clientCounts = new Map<string, number>();
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const { data: b } = await ctx.db.from("ca_billing").select("ca_firm_id, status, trial_started_at, trial_ends_at").in("ca_firm_id", part);
    billing.push(...((b ?? []) as BillingIn[]));
    const c = await fetchAll<{ ca_firm_id: string }>((x, y) => ctx.db.from("ca_clients").select("ca_firm_id").in("ca_firm_id", part).order("id").range(x, y));
    for (const r of c) clientCounts.set(r.ca_firm_id, (clientCounts.get(r.ca_firm_id) ?? 0) + 1);
  }
  const demos = await fetchAll<DemoIn>((a, b) => ctx.db.from("sales_demo_events").select("created_at, handle, medium, campaign").gte("created_at", since).lt("created_at", until).order("created_at").range(a, b)).catch(() => [] as DemoIn[]);
  const out = buildDashboard({
    params,
    firms: real.map((f) => ({ ...f, credited_rep_by_name: f.credited_rep_by ? (names.get(f.credited_rep_by) ?? "a manager") : null })),
    billing,
    clientCounts,
    reps: scope.kind === "own" ? reps.filter((r) => r.handle === scope.handle) : reps,
    demos,
    now,
    scope,
  });
  return { ...out, canManage: can(ctx.roles, "sales.manage"), repsList: scope.kind === "all" ? reps.filter((r) => r.active).map((r) => ({ handle: r.handle, name: r.display_name })) : [] };
}

/** A manager says who gets the credit for one firm. The captured tags are never touched. */
export async function setCreditedRep(ctx: AdminCtx, firmId: string, handle: string | null, reason: string) {
  if (!can(ctx.roles, "sales.manage")) throw new PracticeError("forbidden", "Your role does not allow this.");
  if (!/^[0-9a-f-]{36}$/i.test(firmId)) throw new PracticeError("bad_firm", "Firm not found.");
  const why = reason.trim();
  if (handle && why.length < 5) throw new PracticeError("reason_required", "Say why, so the team knows later.");
  if (handle) {
    const { data } = await ctx.db.from("sales_reps").select("handle").eq("handle", handle).eq("active", true).maybeSingle();
    if (!data) throw new PracticeError("bad_rep", "Pick one of the active reps.");
  }
  const { data: before } = await ctx.db.from("ca_firms").select("firm_name, credited_rep").eq("id", firmId).maybeSingle();
  if (!before) throw new PracticeError("not_found", "Firm not found.");
  const { error } = await ctx.db
    .from("ca_firms")
    .update({ credited_rep: handle, credited_rep_reason: handle ? why : null, credited_rep_by: handle ? ctx.userId : null, credited_rep_at: handle ? new Date().toISOString() : null })
    .eq("id", firmId);
  if (error) throw new PracticeError("db_error", error.message);
  await audit(ctx, handle ? "sales_credit_set" : "sales_credit_cleared", "ca_firm", firmId, { firm: (before as { firm_name?: string }).firm_name, from: (before as { credited_rep?: string | null }).credited_rep ?? null, to: handle, reason: why });
  return { ok: true };
}

export async function listRepsForManager(ctx: AdminCtx) {
  if (!can(ctx.roles, "sales.manage")) throw new PracticeError("forbidden", "Your role does not allow this.");
  const reps = await loadReps(ctx);
  const { data: users } = await ctx.db.from("user_roles").select("user_id, role").in("role", ["sales_rep", "sales_manager"]);
  const haveRole = new Set(((users ?? []) as { user_id: string }[]).map((u) => u.user_id));
  // People who have a sales role but no handle yet: the ones to set up.
  const have = new Set(reps.map((r) => r.user_id));
  const candidates: { userId: string; email: string }[] = [];
  for (const id of [...haveRole].filter((x) => !have.has(x)).slice(0, 50)) {
    const { data: u } = await ctx.db.auth.admin.getUserById(id);
    if (u?.user?.email) candidates.push({ userId: id, email: u.user.email });
  }
  return { reps: reps.map((r) => ({ ...r, hasRole: haveRole.has(r.user_id) })), candidates, canInvite: can(ctx.roles, "team.manage") };
}

export async function saveRep(ctx: AdminCtx, input: { userId: string; handle: string; displayName: string; active: boolean; dailyTargets: { links: number; signups: number; demos: number } }) {
  if (!can(ctx.roles, "sales.manage")) throw new PracticeError("forbidden", "Your role does not allow this.");
  const handle = input.handle.trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,40}$/.test(handle)) throw new PracticeError("bad_handle", "A handle is lower-case letters, numbers and hyphens, like vaibhav.");
  if (/-group-\d+$/.test(handle)) throw new PracticeError("bad_handle", "That ending is for group links. Use the plain first name.");
  const { error } = await ctx.db.from("sales_reps").upsert({ user_id: input.userId, handle, display_name: input.displayName.trim().slice(0, 80) || handle, active: input.active, daily_targets: input.dailyTargets }, { onConflict: "user_id" });
  if (error) throw new PracticeError(/duplicate|unique/i.test(error.message) ? "handle_taken" : "db_error", /duplicate|unique/i.test(error.message) ? "That handle belongs to someone else." : error.message);
  await audit(ctx, "sales_rep_saved", "user", input.userId, { handle, active: input.active, dailyTargets: input.dailyTargets });
  return { ok: true };
}

/**
 * Invites a new person as a Sales rep and sets their handle in one step, so a firm with no reps yet can start from this screen.
 * The handle is checked first: nothing is sent when it cannot be used. Needs the right to manage the team (the caller checks it).
 */
export async function inviteRep(ctx: AdminCtx, input: { email: string; displayName: string; handle: string }) {
  if (!can(ctx.roles, "team.manage")) throw new PracticeError("forbidden", "Your role does not allow this.");
  const handle = input.handle.trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,40}$/.test(handle) || /-group-\d+$/.test(handle)) throw new PracticeError("bad_handle", "A handle is lower-case letters, numbers and hyphens, like vaibhav.");
  const { data: taken } = await ctx.db.from("sales_reps").select("user_id").eq("handle", handle).limit(1);
  if (taken?.length) throw new PracticeError("handle_taken", "That handle belongs to someone else.");
  const { inviteAdmin } = await import("./admin.server");
  const { userId } = await inviteAdmin(ctx, input.email, "sales_rep");
  await saveRep(ctx, { userId, handle, displayName: input.displayName, active: true, dailyTargets: { links: 15, signups: 1, demos: 1 } });
  return { userId };
}
