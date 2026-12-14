/**
 * The sales roles see sign-ups and nothing else, and a rep sees only their own.
 * Enforced on the server (sales.server.ts and rbac.ts), so these tests call the server code with a fake database.
 */
import { describe, expect, it } from "vitest";
import { ADMIN_ROLES, ASSIGNABLE_ROLES, can, PERMISSIONS, type AdminRole, type Permission } from "@/lib/admin/rbac";
import { buildDashboard, FIRM_ROW_KEYS, type FirmIn, type RepIn } from "@/lib/sales/dashboard";
import { salesDashboard, salesScope, setCreditedRep, saveRep, listRepsForManager, inviteRep } from "@/lib/admin/sales.server";
import type { AdminCtx } from "@/lib/admin/security.server";

const ALL_PERMS = Object.values(PERMISSIONS).flat() as Permission[];

describe("what the sales roles may do", () => {
  it("a rep may only see their own sign-ups; nothing else in the admin panel", () => {
    expect(PERMISSIONS.sales_rep).toEqual(["sales.view_own"]);
    for (const p of new Set(ALL_PERMS)) if (p !== "sales.view_own") expect(can(["sales_rep"], p), p).toBe(false);
  });
  it("a manager sees every rep and manages them; still no billing, firms data, support, audit or settings", () => {
    expect(PERMISSIONS.sales_manager.sort()).toEqual(["sales.manage", "sales.view_all", "sales.view_own"]);
    for (const p of ["billing.view", "billing.refund", "billing.export", "firms.view", "firms.update", "firms.delete", "support.manage", "audit.view", "ops.view", "dashboard.view", "team.manage", "coupons.manage", "kyc.review", "press.manage"] as Permission[])
      expect(can(["sales_manager"], p), p).toBe(false);
  });
  it("only a super admin hands the roles out, and they are assignable roles", () => {
    expect(ASSIGNABLE_ROLES).toContain("sales_rep");
    expect(ASSIGNABLE_ROLES).toContain("sales_manager");
    expect(ADMIN_ROLES).toContain("sales_rep");
    expect(can(["sales_manager"], "team.manage")).toBe(false);
    expect(can(["super_admin"], "team.manage")).toBe(true);
    expect(can(["admin"], "sales.manage")).toBe(true);
  });
  it("no other role was given the sales permissions by accident", () => {
    for (const r of ["ops_admin", "support_agent", "finance_manager", "analyst", "content_collaborator"] as AdminRole[]) expect(can([r], "sales.view_all"), r).toBe(false);
  });
});

// A minimal stand-in for the database client: tables hold rows, filters narrow them.
function fakeDb(tables: Record<string, Record<string, unknown>[]>) {
  const q = (name: string) => {
    let rows = [...(tables[name] ?? [])];
    const api: Record<string, unknown> = {
      select: () => api,
      eq: (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] === v)), api),
      in: (c: string, v: unknown[]) => ((rows = rows.filter((r) => v.includes(r[c]))), api),
      gte: (c: string, v: string) => ((rows = rows.filter((r) => String(r[c]) >= v)), api),
      lt: (c: string, v: string) => ((rows = rows.filter((r) => String(r[c]) < v)), api),
      order: () => api,
      limit: () => api,
      range: (a: number, b: number) => ((rows = rows.slice(a, b + 1)), api),
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      update: () => ({ eq: () => Promise.resolve({ error: null }) }),
      upsert: () => Promise.resolve({ error: null }),
      then: (res: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(res),
    };
    return api;
  };
  return { from: (n: string) => q(n), auth: { admin: { getUserById: () => Promise.resolve({ data: { user: null } }) } } } as unknown as AdminCtx["db"];
}

const NOW = Date.parse("2026-12-16T10:00:00Z");
const lead = (content: string) => ({ last: { utm_source: "whatsapp", utm_medium: "call-followup", utm_campaign: "signups-dec26", utm_content: content, ts: Date.parse("2026-12-14T10:00:00Z") }, first: {} });
const firm = (id: string, content: string, extra: Record<string, unknown> = {}) => ({
  id, firm_name: `Firm ${id}`, email: `${id}@example.test`, phone: "9000000000", created_at: "2026-12-15T05:00:00Z", lead_attribution: lead(content),
  credited_rep: null, credited_rep_reason: null, credited_rep_by: null, signup_helped_by: null, is_test: false, is_demo: false,
  // Fields a sales role must never be shown. They are in the table; they must not come out.
  plan_amount: 99999, gstin: "27AAAAA0000A1Z5", admin_note: "secret", ...extra,
});
const tables = {
  sales_reps: [
    { user_id: "u-vaibhav", handle: "vaibhav", display_name: "Vaibhav", active: true, daily_targets: { signups: 1 } },
    { user_id: "u-sanvi", handle: "sanvi", display_name: "Sanvi", active: true, daily_targets: { signups: 1 } },
    { user_id: "u-gone", handle: "neil", display_name: "Neil", active: false, daily_targets: null },
  ],
  ca_firms: [firm("f1", "vaibhav"), firm("f2", "sanvi"), firm("f3", "vaibhav-group-2"), firm("f4", "vaibav"), firm("f5", "sanvi", { is_test: true })],
  ca_billing: [{ ca_firm_id: "f1", status: "trialing", trial_started_at: "2026-12-15T08:00:00Z", trial_ends_at: "2026-12-29T08:00:00Z", plan: "pro", amount: 5000 }, { ca_firm_id: "f2", status: "active", trial_started_at: "2026-12-15T09:00:00Z", trial_ends_at: null }],
  ca_clients: [{ ca_firm_id: "f1", id: "c1", client_name: "SECRET CLIENT" }, { ca_firm_id: "f1", id: "c2", client_name: "OTHER CLIENT" }],
  sales_demo_events: [{ created_at: "2026-12-15T06:00:00Z", handle: "vaibhav", medium: "call-followup", campaign: "signups-dec26" }, { created_at: "2026-12-15T06:30:00Z", handle: "sanvi", medium: "dm", campaign: "signups-dec26" }],
};
const ctxOf = (userId: string, roles: AdminRole[]): AdminCtx => ({ db: fakeDb(tables), userId, email: null, roles, adminSessionId: "s", ip: "1.1.1.1" });
const params = { from: "2026-12-14", to: "2026-12-20", campaign: "signups-dec26", rep: "all", medium: "all" };

describe("a sales rep sees only their own firms", () => {
  it("the rep's handle comes from their own login, not from anything sent", async () => {
    expect(await salesScope(ctxOf("u-vaibhav", ["sales_rep"]))).toEqual({ kind: "own", handle: "vaibhav" });
    expect(await salesScope(ctxOf("u-boss", ["sales_manager"]))).toEqual({ kind: "all" });
  });
  it("a rep with no handle, or a deactivated one, sees nothing and is told why", async () => {
    await expect(salesScope(ctxOf("u-nobody", ["sales_rep"]))).rejects.toThrow(/No sales handle/);
    await expect(salesScope(ctxOf("u-gone", ["sales_rep"]))).rejects.toThrow(/No sales handle/);
  });
  it("another rep's firms never come back, even when the request names that rep", async () => {
    const out = await salesDashboard(ctxOf("u-vaibhav", ["sales_rep"]), { ...params, rep: "sanvi" }, NOW);
    expect(out.scope).toBe("own");
    expect(out.firms.map((f) => f.id).sort()).toEqual(["f1", "f3"]);
    expect(out.reps.map((r) => r.handle)).toEqual(["vaibhav"]);
    expect(JSON.stringify(out)).not.toMatch(/Firm f2|f2@example|sanvi/i);
  });
  it("a rep gets no team totals, no goal, no unattributed or mistyped-link lists, no other reps", async () => {
    const out = await salesDashboard(ctxOf("u-vaibhav", ["sales_rep"]), params, NOW);
    expect(out.team).toBeNull();
    expect(out.goal).toBeNull();
    expect(out.unattributed).toBeNull();
    expect(out.unknownHandles).toBeNull();
    expect(out.repsList).toEqual([]);
    expect(out.canManage).toBe(false);
  });
  it("a firm row carries only the permitted fields: no billing amounts, GSTIN, notes or client names", async () => {
    const out = await salesDashboard(ctxOf("u-vaibhav", ["sales_rep"]), params, NOW);
    for (const row of out.firms) expect(Object.keys(row).sort()).toEqual([...FIRM_ROW_KEYS].sort());
    const text = JSON.stringify(out);
    for (const secret of ["99999", "27AAAAA0000A1Z5", "secret", "SECRET CLIENT", "OTHER CLIENT", "pro", "5000"]) expect(text, secret).not.toContain(`"${secret}"`);
    expect(text).not.toMatch(/SECRET CLIENT|OTHER CLIENT|27AAAAA0000A1Z5|admin_note/);
    // Their own firm's client count is shown (a number), not the clients.
    expect(out.firms.find((f) => f.id === "f1")?.clients).toBe(2);
  });
  it("test firms are never counted", async () => {
    const out = await salesDashboard(ctxOf("u-boss", ["sales_manager"]), params, NOW);
    expect(out.firms.map((f) => f.id)).not.toContain("f5");
  });
  it("a role with no sales permission is refused before any data is read", async () => {
    await expect(salesScope(ctxOf("u-x", ["support_agent"]))).rejects.toThrow(/does not allow/);
    await expect(salesDashboard(ctxOf("u-x", ["finance_manager"]), params, NOW)).rejects.toThrow(/does not allow/);
  });
});

describe("a sales manager", () => {
  it("sees every rep, the team row, the goal, and the mistyped link", async () => {
    const out = await salesDashboard(ctxOf("u-boss", ["sales_manager"]), params, NOW);
    expect(out.scope).toBe("all");
    expect(out.reps.map((r) => r.handle).sort()).toEqual(["sanvi", "vaibhav"]);
    expect(out.team).toMatchObject({ signups: 3, activated: 2, paid: 1 });
    expect(out.unknownHandles).toEqual([{ raw: "vaibav", count: 1 }]);
    expect(out.goal).toMatchObject({ signups: 3, activated: 2, targetSignups: 100 });
    const v = out.reps.find((r) => r.handle === "vaibhav")!;
    expect(v).toMatchObject({ signups: 2, activated: 1, demos: 1, trialsActive: 1, target: 5 });
  });
  it("the rep filter narrows the scorecard and the list", async () => {
    const out = await salesDashboard(ctxOf("u-boss", ["sales_manager"]), { ...params, rep: "sanvi" }, NOW);
    expect(out.reps.map((r) => r.handle)).toEqual(["sanvi"]);
    expect(out.firms.map((f) => f.id)).toEqual(["f2"]);
  });
  it("only a manager (or admin) can change credit or manage reps", async () => {
    await expect(setCreditedRep(ctxOf("u-vaibhav", ["sales_rep"]), "11111111-1111-1111-1111-111111111111", "vaibhav", "because I said so")).rejects.toThrow(/does not allow/);
    await expect(saveRep(ctxOf("u-vaibhav", ["sales_rep"]), { userId: "u", handle: "x1", displayName: "X", active: true, dailyTargets: { links: 1, signups: 1, demos: 1 } })).rejects.toThrow(/does not allow/);
    await expect(listRepsForManager(ctxOf("u-vaibhav", ["sales_rep"]))).rejects.toThrow(/does not allow/);
  });
  it("a correction needs a reason, and an active rep", async () => {
    const boss = ctxOf("u-boss", ["sales_manager"]);
    await expect(setCreditedRep(boss, "11111111-1111-1111-1111-111111111111", "sanvi", "")).rejects.toThrow(/Say why/);
    await expect(setCreditedRep(boss, "11111111-1111-1111-1111-111111111111", "neil", "phone then laptop")).rejects.toThrow(/active reps/);
  });
});

describe("buildDashboard on its own", () => {
  const reps: RepIn[] = [{ user_id: "u1", handle: "vaibhav", display_name: "Vaibhav", active: true, daily_targets: { signups: 2 } }];
  it("a correction by a manager is credited and labelled, the tags untouched", () => {
    const f: FirmIn = { ...(firm("fx", "someoneelse") as unknown as FirmIn), credited_rep: "vaibhav", credited_rep_reason: "Clicked on phone", credited_rep_by_name: "Tarun" };
    const out = buildDashboard({ params, firms: [f], billing: [], clientCounts: new Map(), reps, demos: [], now: NOW, scope: { kind: "all" } });
    expect(out.firms[0]).toMatchObject({ handle: "vaibhav", via: "override", setBy: "Tarun" });
    expect(out.firms[0]!.lastClick).toContain("someoneelse");
    expect(out.reps[0]!.target).toBe(10);
  });
  it("switching a rep off keeps their past sign-ups credited to them, not 'unknown handle'", () => {
    const off: RepIn[] = [{ ...reps[0]!, active: false }];
    const out = buildDashboard({ params, firms: [firm("fy", "vaibhav") as unknown as FirmIn], billing: [], clientCounts: new Map(), reps: off, demos: [], now: NOW, scope: { kind: "all" } });
    expect(out.firms[0]).toMatchObject({ handle: "vaibhav", credit: "credited" });
    expect(out.unknownHandles).toEqual([]);
    expect(out.team!.signups).toBe(1);
  });
});

describe("adding the first rep from the Sales screen", () => {
  const input = { email: "new.rep@example.com", displayName: "New Rep", handle: "newrep" };
  it("is refused for anyone who may not manage the team, so a manager cannot hand out admin access", async () => {
    await expect(inviteRep(ctxOf("u1", ["sales_manager"]), input)).rejects.toMatchObject({ code: "forbidden" });
    await expect(inviteRep(ctxOf("u1", ["sales_rep"]), input)).rejects.toMatchObject({ code: "forbidden" });
  });
  it("checks the handle before anything is sent", async () => {
    await expect(inviteRep(ctxOf("u1", ["super_admin"]), { ...input, handle: "New Rep!" })).rejects.toMatchObject({ code: "bad_handle" });
    await expect(inviteRep(ctxOf("u1", ["super_admin"]), { ...input, handle: "samiksha-group-2" })).rejects.toMatchObject({ code: "bad_handle" });
  });
  it("tells the screen whether the person may invite", async () => {
    expect((await listRepsForManager(ctxOf("u1", ["super_admin"]))).canInvite).toBe(true);
    expect((await listRepsForManager(ctxOf("u1", ["sales_manager"]))).canInvite).toBe(false);
  });
});
