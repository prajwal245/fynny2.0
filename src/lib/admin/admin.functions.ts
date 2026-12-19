/**
 * Server functions for the admin panel. Each one checks network, admin role,
 * MFA (when required), the admin session cookie and its permission before doing anything.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { ASSIGNABLE_ROLES, type AdminRole, type Permission } from "./rbac";

type Ctx = { userId: string; claims: Record<string, unknown> };

async function gate(context: Ctx, perm: Permission | null) {
  const { requireAdmin } = await import("./security.server");
  return requireAdmin(context.userId, context.claims as never, perm);
}

/* ── sign-in ─────────────────────────────────────────────── */

/** Step 1: email and password, checked and counted on the server. */
export const adminPasswordLogin = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) }).parse(d))
  .handler(async ({ data }) => (await import("./security.server")).passwordSignIn(data.email, data.password));

/** First-time set-up: emails a link to set a password, for founder-list emails only. */
export const adminRequestSetup = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ email: z.string().email().max(200) }).parse(d))
  .handler(async ({ data }) => (await import("./security.server")).requestAdminSetup(data.email));

/** Opens the admin session once the password (and code, if any) has been checked. */
export const adminStartSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { startAdminSession } = await import("./security.server");
    const { PERMISSIONS } = await import("./rbac");
    const ctx = await startAdminSession(context.userId, context.claims as never);
    return { roles: ctx.roles, permissions: [...new Set(ctx.roles.flatMap((r) => PERMISSIONS[r]))] };
  });

/** Who is signed in, and what they may do. Also keeps the 15-minute idle timer alive. */
export const adminWhoAmI = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    // Any signed-in admin may ask who they are; the business dashboard has its own permission.
    const ctx = await gate(context, null);
    const { PERMISSIONS } = await import("./rbac");
    return { userId: ctx.userId, email: ctx.email, roles: ctx.roles, permissions: [...new Set(ctx.roles.flatMap((r) => PERMISSIONS[r]))], ip: ctx.ip };
  });

export const adminLogout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await (await import("./security.server")).endAdminSession(context.userId);
    return { ok: true };
  });

/** Lets the admin login page say "not from this network" before anyone types a password. */
export const adminNetworkCheck = createServerFn({ method: "GET" }).handler(async () => {
  const { clientIp, mfaRequired, networkAllowed } = await import("./security.server");
  return { allowed: networkAllowed(clientIp()), mfaRequired: mfaRequired() };
});

/* ── dashboard ───────────────────────────────────────────── */

export const adminDashboard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./admin.server")).dashboard(await gate(context, "dashboard.view")));

export const adminActivity = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ after: z.string().max(40).nullable().optional() }).parse(d ?? {}))
  .handler(async ({ data, context }) => (await import("./admin.server")).activity(await gate(context, "dashboard.view"), data.after));

/* ── firms ───────────────────────────────────────────────── */

export const adminFirms = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        q: z.string().max(100).optional(),
        status: z.enum(["active", "suspended", "flagged", ""]).optional(),
        plan: z.enum(["trial", "paid", "paused", "cancelled", ""]).optional(),
        page: z.number().int().min(0).max(1000).optional(),
        tests: z.boolean().optional(),
      })
      .parse(d ?? {}),
  )
  .handler(async ({ data, context }) => (await import("./admin.server")).listFirms(await gate(context, "firms.view"), data));

export const adminFirm = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ firmId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => (await import("./admin.server")).firmDetail(await gate(context, "firms.view"), data.firmId));

export const adminFirmActivity = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ firmId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => (await import("./firmActivity.server")).firmActivity(await gate(context, "firms.view"), data.firmId));

export const adminFirmReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ firmId: z.string().uuid(), reportId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => (await import("./firmActivity.server")).firmReport(await gate(context, "firms.view"), data.firmId, data.reportId));

export const adminSetFirmStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ firmId: z.string().uuid(), status: z.enum(["active", "suspended", "flagged"]), note: z.string().max(500) }).parse(d))
  .handler(async ({ data, context }) =>
    (await import("./admin.server")).setFirmStatus(await gate(context, "firms.update"), data.firmId, data.status, data.note),
  );

export const adminExtendTrial = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ firmId: z.string().uuid(), days: z.number().int().min(1).max(60) }).parse(d))
  .handler(async ({ data, context }) => (await import("./admin.server")).extendTrial(await gate(context, "firms.update"), data.firmId, data.days));

export const adminSetFirmsTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ firmIds: z.array(z.string().uuid()).min(1).max(100), isTest: z.boolean(), note: z.string().max(300).optional() }).parse(d))
  .handler(async ({ data, context }) => (await import("./admin.server")).setFirmsTest(await gate(context, "firms.update"), data.firmIds, data.isTest, data.note ?? ""));

const FIRM = z.string().uuid();
const REASON = z.string().max(300);

/** Plan, credits and this month's usage for one firm. */
export const adminFirmBilling = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ firmId: FIRM }).parse(d))
  .handler(async ({ data, context }) => (await import("./adminBilling.server")).firmBillingView(await gate(context, "billing.view"), data.firmId));

export const adminSetFirmPlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ firmId: FIRM, plan: z.enum(["starter", "professional", "scale"]), cycle: z.enum(["monthly", "annual"]), endsOn: z.string().max(10).nullable(), reason: REASON, mode: z.enum(["auto", "manual"]).default("auto"), endRazorpay: z.boolean().default(false) }).parse(d),
  )
  .handler(async ({ data, context }) =>
    (await import("./adminBilling.server")).setFirmPlan(await gate(context, "billing.adjust"), data.firmId, data.plan, data.cycle, data.endsOn, data.reason, { mode: data.mode, endRazorpay: data.endRazorpay }),
  );

export const adminAdjustCredits = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ firmId: FIRM, delta: z.number().int().min(-10000).max(10000), reason: REASON }).parse(d))
  .handler(async ({ data, context }) =>
    (await import("./adminBilling.server")).adjustFirmCredits(await gate(context, "billing.adjust"), data.firmId, data.delta, data.reason),
  );

export const adminWaiveCharge = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ firmId: FIRM, month: z.string().regex(/^\d{4}-\d{2}$/), reason: REASON }).parse(d))
  .handler(async ({ data, context }) =>
    (await import("./adminBilling.server")).waiveUsageCharge(await gate(context, "billing.adjust"), data.firmId, data.month, data.reason),
  );

export const adminDeleteFirm = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ firmId: z.string().uuid(), confirmName: z.string().max(300), alsoDeleteLogin: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => (await import("./admin.server")).deleteFirm(await gate(context, "firms.delete"), data.firmId, data.confirmName, data.alsoDeleteLogin));

export const adminSignupSources = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ days: z.number().int().min(1).max(365) }).parse(d))
  .handler(async ({ data, context }) => (await import("./admin.server")).signupSources(await gate(context, "firms.view"), data.days));

/* ── press ───────────────────────────────────────────────── */

const pressInput = z.object({
  id: z.string().uuid().optional(),
  kind: z.enum(["news", "release"]),
  outlet: z.string().max(120),
  headline: z.string().max(300),
  summary: z.string().max(400).nullable().optional(),
  url: z.string().max(1000),
  publishedOn: z.string().max(10),
  logoUrl: z.string().max(500).nullable().optional(),
  logoInvert: z.boolean().optional(),
  imageUrl: z.string().max(500).nullable().optional(),
  status: z.enum(["published", "hidden"]),
});

export const adminPressList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const ctx = await gate(context, "press.manage");
    return (await import("../press.server")).listPress(ctx.db as never);
  });

export const adminPressMeta = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ url: z.string().max(1000) }).parse(d))
  .handler(async ({ data, context }) => {
    await gate(context, "press.manage");
    return (await import("../press.server")).readArticleMeta(data.url);
  });

export const adminPressSave = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => pressInput.parse(d))
  .handler(async ({ data, context }) => {
    const ctx = await gate(context, "press.manage");
    const r = await (await import("../press.server")).savePress(ctx.db as never, data);
    const { audit } = await import("./security.server");
    await audit(ctx, r.created ? "press_added" : "press_updated", "press_item", r.id, { headline: r.headline, status: data.status });
    return r;
  });

export const adminPressDelete = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const ctx = await gate(context, "press.manage");
    const r = await (await import("../press.server")).deletePress(ctx.db as never, data.id);
    const { audit } = await import("./security.server");
    await audit(ctx, "press_deleted", "press_item", data.id, { headline: r.headline });
    return { ok: true };
  });

/* ── operations ──────────────────────────────────────────── */

export const adminRuns = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ status: z.string().max(20).optional(), agent: z.string().max(20).optional() }).parse(d ?? {}))
  .handler(async ({ data, context }) => (await import("./admin.server")).listRuns(await gate(context, "ops.view"), data));

export const adminRetryRun = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ runId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => (await import("./admin.server")).retryRun(await gate(context, "ops.retry"), data.runId));

/* ── billing ─────────────────────────────────────────────── */

export const adminSubscriptions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./admin.server")).subscriptions(await gate(context, "billing.view")));

export const adminLedger = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ days: z.number().int().min(1).max(730).default(90) }).parse(d ?? {}))
  .handler(async ({ data, context }) => (await import("./admin.server")).ledger(await gate(context, "billing.view"), data.days));

export const adminLedgerCsv = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ days: z.number().int().min(1).max(730).default(90) }).parse(d ?? {}))
  .handler(async ({ data, context }) => (await import("./admin.server")).ledgerCsv(await gate(context, "billing.export"), data.days));

export const adminRefund = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ paymentId: z.string().min(4).max(40), amount: z.number().positive().max(10_000_000).nullable(), reason: z.string().min(3).max(300) }).parse(d),
  )
  .handler(async ({ data, context }) =>
    (await import("./admin.server")).refundPayment(await gate(context, "billing.refund"), data.paymentId, data.amount, data.reason),
  );

/* ── coupons ─────────────────────────────────────────────── */

export const adminCoupons = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./admin.server")).listCoupons(await gate(context, "coupons.manage")));

export const adminCreateCoupon = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        code: z.string().min(3).max(32),
        kind: z.enum(["percent", "flat", "trial_days"]),
        value: z.number().positive().max(1_000_000),
        razorpayOfferId: z.string().max(60).nullable().optional(),
        duration: z.enum(["first", "forever"]).optional(),
        plans: z.array(z.enum(["starter", "professional", "scale"])).nullable().optional(),
        cycles: z.array(z.enum(["monthly", "annual"])).nullable().optional(),
        expiresAt: z.string().max(40).nullable().optional(),
        maxRedemptions: z.number().int().positive().nullable().optional(),
        perFirmLimit: z.number().int().positive().max(100).optional(),
        note: z.string().max(300).nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => (await import("./admin.server")).createCoupon(await gate(context, "coupons.manage"), data));

export const adminSetCoupon = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ code: z.string().min(3).max(32), active: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => (await import("./admin.server")).setCouponActive(await gate(context, "coupons.manage"), data.code, data.active));

/* ── team and audit ──────────────────────────────────────── */

export const adminTeam = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./admin.server")).team(await gate(context, "team.manage")));

// Every role the Team screen offers. It used to be a shorter list, so inviting someone as a Sales rep or Sales manager was refused.
const ROLE = z.enum(ASSIGNABLE_ROLES as [AdminRole, ...AdminRole[]]);

export const adminSetRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ userId: z.string().uuid(), role: ROLE }).parse(d))
  .handler(async ({ data, context }) => (await import("./admin.server")).setRole(await gate(context, "team.manage"), data.userId, data.role));

export const adminInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ email: z.string().email().max(200), role: ROLE }).parse(d))
  .handler(async ({ data, context }) => (await import("./admin.server")).inviteAdmin(await gate(context, "team.manage"), data.email, data.role));

export const adminRevokeSessions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ userId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => (await import("./admin.server")).revokeSessions(await gate(context, "team.manage"), data.userId));

export const adminDeactivate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ userId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => (await import("./admin.server")).deactivateAdmin(await gate(context, "team.manage"), data.userId));

export const adminAudit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./admin.server")).auditLog(await gate(context, "audit.view")));

export const adminSystemHealth = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./admin.server")).systemHealth(await gate(context, "ops.view")));

export const adminAiReaderCheck = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./admin.server")).aiReaderCheck(await gate(context, "ops.view")));

export const adminApiUsage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ days: z.number().int().min(1).max(365), basis: z.enum(["ist", "pacific"]).optional() }).parse(d))
  .handler(async ({ data, context }) => (await import("./apiUsage.server")).apiUsage(await gate(context, "ops.view"), data.days, data.basis ?? "ist"));

/* ── follow-ups ──────────────────────────────────────────── */

export const adminFollowUps = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ status: z.enum(["open", "closed"]), refresh: z.boolean().optional() }).parse(d))
  .handler(async ({ data, context }) => (await import("./admin.server")).followUps(await gate(context, "support.manage"), data.status, data.refresh ?? false));

export const adminFollowUpAct = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        id: z.string().uuid(),
        action: z.enum(["done", "snooze", "dismiss", "reopen"]),
        outcome: z.enum(["reached", "no_answer", "not_interested", "needs_demo", "wrong_number", "other"]).optional(),
        note: z.string().max(500).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => (await import("./admin.server")).followUpAct(await gate(context, "support.manage"), data.id, data));

/* ── sales ───────────────────────────────────────────────── */

const salesParams = z
  .object({
    from: z.string().max(10).optional(),
    to: z.string().max(10).optional(),
    campaign: z.string().max(60).optional(),
    rep: z.string().max(60).optional(),
    medium: z.string().max(60).optional(),
  })
  .partial();

/** The sales dashboard. What a rep may see is decided on the server from their own role, never from these inputs. */
export const adminSalesDashboard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => salesParams.parse(d ?? {}))
  .handler(async ({ data, context }) => (await import("./sales.server")).salesDashboard(await gate(context, "sales.view_own"), data));

export const adminSalesSetCredit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ firmId: z.string().uuid(), handle: z.string().max(40).nullable(), reason: z.string().max(300) }).parse(d))
  .handler(async ({ data, context }) => (await import("./sales.server")).setCreditedRep(await gate(context, "sales.manage"), data.firmId, data.handle, data.reason));

export const adminSalesReps = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./sales.server")).listRepsForManager(await gate(context, "sales.manage")));

export const adminSalesSaveRep = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        userId: z.string().uuid(),
        handle: z.string().min(2).max(40),
        displayName: z.string().max(80),
        active: z.boolean(),
        dailyTargets: z.object({ links: z.number().int().min(0).max(500), signups: z.number().min(0).max(100), demos: z.number().min(0).max(100) }),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => (await import("./sales.server")).saveRep(await gate(context, "sales.manage"), data));

/** One step for a person with no account or role yet: invites them as a Sales rep and sets their handle. Needs the right to manage the team. */
export const adminSalesInviteRep = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ email: z.string().email().max(200), displayName: z.string().max(80), handle: z.string().min(2).max(40) }).parse(d))
  .handler(async ({ data, context }) => (await import("./sales.server")).inviteRep(await gate(context, "team.manage"), data));

export const adminTallyHealth = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./admin.server")).listTallyHealth(await gate(context, "ops.view")));
