import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDb } from "../../helpers/memoryDb";

vi.mock("@/lib/practice/billing.server", () => ({ firmCanWork: async () => true }));
vi.mock("@/lib/practice/billing/pageCredits.server", () => ({ spendForDocument: async () => ({ ok: true, charged: false }), refundDocument: async () => undefined }));
vi.mock("@/lib/practice/tallyReconView.server", () => ({ approvalHolds: async () => null }));

import { autoApproveFirm } from "@/lib/practice/tallyAutoApprove.server";
import { cancelPosting, claimPostings } from "@/lib/practice/tallyPosting.server";
import { ledgerPattern } from "@/lib/practice/ledgerLearning";

const F = "f1", B = "b1", CO = "co1", CN = "cn1";
const DESC = "Bank service charges quarterly";
const PATTERN = ledgerPattern({ direction: "out", description: DESC });
const tx = (id: string, ex: string, amount: number, extra: Record<string, unknown> = {}) => ({
  id, ca_firm_id: F, business_id: B, extraction_id: ex, side: "bank", direction: "out", amount, txn_date: "2026-11-10",
  counterparty: null, description: DESC, reference: null, match_status: "unmatched", ...extra,
});

function world(opts: { on?: boolean; taught?: number; other?: unknown } = {}) {
  return memoryDb({
    ca_tally_auto_settings: [{ ca_firm_id: F, enabled: opts.on ?? true, cap_inr: 5000, undo_minutes: 30, enabled_by: "u-partner" }],
    ca_tally_connectors: [{ id: CN, ca_firm_id: F, agent_version: "1.7.1" }],
    ca_tally_companies: [{ id: CO, ca_firm_id: F, connector_id: CN, company_name: "Acme Traders Pvt Ltd", business_id: B, last_synced_at: "2026-11-30T00:00:00Z", fy_start: "2026-04-01", fy_end: "2027-03-31", period_source: "tally" }],
    ca_tally_ledgers: [
      { id: "l1", company_id: CO, name: "HDFC Bank", parent: "Bank Accounts" },
      { id: "l2", company_id: CO, name: "Bank Charges", parent: "Indirect Expenses" },
    ],
    ca_txns: [
      tx("t1", "ex1", 118), // a person already approved this one, so the bank for statement ex1 is known
      tx("t2", "ex1", 118),
      tx("t3", "ex1", 9000), // above the cap
      tx("t4", "ex2", 118), // a statement nobody has approved a line on
    ],
    ca_tally_postings: [{ id: "p0", ca_firm_id: F, business_id: B, company_id: CO, txn_id: "t1", line_key: "fh-t1", direction: "out", amount: 118, txn_date: "2026-11-10", bank_ledger: "HDFC Bank", party_ledger: "Bank Charges", status: "posted", approval_basis: "chosen", approved_at: "2026-11-11T00:00:00Z" }],
    ca_agent_memory: [{ id: "m1", ca_firm_id: F, business_id: B, kind: "ledger_choice", pattern: PATTERN, lesson: { ledger: "Bank Charges", taught: opts.taught ?? 3, ...(opts.other ? { other: opts.other } : {}) }, times_taught: opts.taught ?? 3 }],
  });
}
const posting = (tables: Record<string, Record<string, unknown>[]>, txn: string) => (tables["ca_tally_postings"] ?? []).find((p) => p.txn_id === txn);

beforeEach(() => { process.env["PRACTICE_TALLY_POSTING"] = "on"; });

describe("auto-approve for repeat entries", () => {
  it("the pattern is learnable at all (guards the fixture)", () => expect(PATTERN).not.toBe(""));

  it("approves the repeat line, marks it auto, holds it for the undo window, and does not teach", async () => {
    const { db, tables } = world();
    const r = await autoApproveFirm(db as never, F);
    expect(r.approved).toBe(1);
    const p = posting(tables, "t2")!;
    expect(p.status).toBe("queued");
    expect(p.approval_basis).toBe("auto");
    expect(p.bank_ledger).toBe("HDFC Bank");
    expect(p.party_ledger).toBe("Bank Charges");
    expect(Date.parse(String(p.next_attempt_at))).toBeGreaterThan(Date.now() + 25 * 60_000);
    expect((tables["ca_agent_memory"] ?? [])[0]!.times_taught).toBe(3);
    expect((tables["ca_tally_sync_events"] ?? []).map((e) => e.event)).toContain("auto_approved");
  });

  it("leaves an amount above the cap and a statement no person has approved a line on", async () => {
    const { db, tables } = world();
    await autoApproveFirm(db as never, F);
    expect(posting(tables, "t3")).toBeUndefined();
    expect(posting(tables, "t4")).toBeUndefined();
  });

  it("does nothing when it is off, when taught fewer than 3 times, or when a different ledger was also chosen", async () => {
    for (const w of [world({ on: false }), world({ taught: 2 }), world({ other: { ledger: "Rent", taught: 1 } })]) {
      expect((await autoApproveFirm(w.db as never, F)).approved).toBe(0);
      expect(posting(w.tables, "t2")).toBeUndefined();
    }
  });

  it("does not run twice on the same line", async () => {
    const { db, tables } = world();
    await autoApproveFirm(db as never, F);
    expect((await autoApproveFirm(db as never, F)).approved).toBe(0);
    expect((tables["ca_tally_postings"] ?? []).filter((p) => p.txn_id === "t2")).toHaveLength(1);
  });

  it("the connector is not given the entry during the undo window", async () => {
    const { db } = world();
    await autoApproveFirm(db as never, F);
    const handed = await claimPostings(db as never, { id: CN, ca_firm_id: F, name: "PC" } as never);
    expect(handed.find((h) => h.id)).toBeUndefined();
  });

  it("cancelling an auto-approved entry demotes the rule", async () => {
    const { db, tables } = world();
    await autoApproveFirm(db as never, F);
    const id = String(posting(tables, "t2")!.id);
    await cancelPosting(db as never, { firmId: F, firmName: "", firmEmail: null, userId: "u-partner", role: "partner" } as never, id);
    expect(posting(tables, "t2")!.status).toBe("cancelled");
    expect((tables["ca_agent_memory"] ?? [])[0]!.times_taught).toBe(0);
    expect((tables["ca_tally_sync_events"] ?? []).map((e) => e.event)).toContain("auto_undone");
    // And the rule needs earning again: nothing is auto-approved now.
    expect((await autoApproveFirm(db as never, F)).approved).toBe(0);
  });
});
