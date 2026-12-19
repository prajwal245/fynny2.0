import { beforeEach, describe, expect, it } from "vitest";
import { memoryDb } from "../../helpers/memoryDb";
import { claimBalances, latestBalanceChecks, reportBalance, requestBalanceCheck } from "@/lib/practice/tallyBalance.server";

const F = "f1", B = "b1", CO = "co1", CN = "cn1";
const conn = { id: CN, ca_firm_id: F, name: "PC" } as never;
const posting = { ca_firm_id: F, business_id: B, company_id: CO, txn_id: "t2", bank_ledger: "HDFC Bank", txn_date: "2026-11-10" };

function world(o: { version?: string; fy?: string | null; lastBalance?: number | null } = {}) {
  return memoryDb({
    ca_tally_connectors: [{ id: CN, ca_firm_id: F, agent_version: o.version ?? "1.8.0" }],
    ca_tally_companies: [{ id: CO, ca_firm_id: F, connector_id: CN, company_name: "Acme Traders Pvt Ltd", business_id: B, fy_start: o.fy === undefined ? "2026-04-01" : o.fy }],
    ca_txns: [
      { id: "t1", extraction_id: "ex1", txn_date: "2026-11-10", row_index: 1, balance: 5000 },
      { id: "t2", extraction_id: "ex1", txn_date: "2026-11-10", row_index: 2, balance: o.lastBalance === undefined ? 4882 : o.lastBalance },
      { id: "t3", extraction_id: "ex1", txn_date: "2026-11-11", row_index: 3, balance: 4000 },
    ],
  });
}
beforeEach(() => { process.env["PRACTICE_TALLY_POSTING"] = "on"; });

describe("balance read-back", () => {
  it("asks once for the statement's balance after the last line of the day, and asking again resets rather than duplicates", async () => {
    const { db, tables } = world();
    expect(await requestBalanceCheck(db as never, posting)).toBe(true);
    expect(await requestBalanceCheck(db as never, posting)).toBe(true);
    const rows = tables["ca_tally_balance_checks"] ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "requested", expected: 4882, as_on: "2026-11-10", from_date: "2026-04-01", bank_ledger: "HDFC Bank" });
  });
  it("asks for nothing when the connector is too old, the year is unknown, or the last line has no printed balance", async () => {
    for (const w of [world({ version: "1.7.1" }), world({ fy: null }), world({ lastBalance: null })]) {
      expect(await requestBalanceCheck(w.db as never, posting)).toBe(false);
      expect(w.tables["ca_tally_balance_checks"] ?? []).toHaveLength(0);
    }
  });
  it("hands a request to the connector once, with the company, ledger and dates", async () => {
    const { db } = world();
    await requestBalanceCheck(db as never, posting);
    const first = await claimBalances(db as never, conn);
    expect(first).toEqual([{ id: expect.any(String), company: "Acme Traders Pvt Ltd", ledger: "HDFC Bank", from: "2026-04-01", asOn: "2026-11-10" }]);
    expect(await claimBalances(db as never, conn)).toHaveLength(0);
  });
  it("records agreement, a difference, and an unreadable answer", async () => {
    for (const [balance, error, want] of [[4882, undefined, "agree"], [5000, undefined, "differs"], [undefined, "Tally said no", "unknown"]] as const) {
      const { db, tables } = world();
      await requestBalanceCheck(db as never, posting);
      const [c] = await claimBalances(db as never, conn);
      const r = await reportBalance(db as never, conn, c!.id, { balance, error });
      expect(r.status).toBe(want);
      expect((tables["ca_tally_sync_events"] ?? []).map((e) => e.event)).toContain("balance_checked");
      const [v] = await latestBalanceChecks(db as never, F, CO);
      expect(v!.status).toBe(want);
      if (want === "differs") expect(v!.diff).toBe(118);
    }
  });
  it("ignores an answer for a request that was not handed out, and one from another firm's connector", async () => {
    const { db } = world();
    await requestBalanceCheck(db as never, posting);
    const rows = (await db.from("ca_tally_balance_checks").select("id")).data as { id: string }[];
    expect((await reportBalance(db as never, conn, rows[0]!.id, { balance: 4882 })).status).toBe("requested");
    await expect(reportBalance(db as never, { id: "other", ca_firm_id: "f2", name: "x" } as never, rows[0]!.id, { balance: 1 })).rejects.toThrow();
  });
  it("closes a request the connector never answered", async () => {
    const { db, tables } = world();
    await requestBalanceCheck(db as never, posting);
    await claimBalances(db as never, conn);
    (tables["ca_tally_balance_checks"] ?? [])[0]!["claimed_at"] = new Date(Date.now() - 20 * 60_000).toISOString();
    await claimBalances(db as never, conn);
    expect((tables["ca_tally_balance_checks"] ?? [])[0]!["status"]).toBe("unknown");
  });
});
