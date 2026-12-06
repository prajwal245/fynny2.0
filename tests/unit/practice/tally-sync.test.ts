import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDb } from "../../helpers/memoryDb";

// The approval path charges pages, checks the plan and looks for an entry Tally already holds; none of that is under test here.
vi.mock("@/lib/practice/billing.server", () => ({ firmCanWork: async () => true }));
vi.mock("@/lib/practice/billing/pageCredits.server", () => ({ spendForDocument: async () => ({ ok: true, charged: false }), refundDocument: async () => undefined }));
vi.mock("@/lib/practice/tallyReconView.server", () => ({ approvalHolds: async () => null }));

import {
  approvePosting,
  claimLookups,
  claimPostings,
  confirmCompanyYear,
  exportManualImport,
  ingestCompanyPeriods,
  reportLookup,
  reportResult,
  requestRecheck,
  settleManualPostings,
} from "@/lib/practice/tallyPosting.server";

const F = "f1";
const B = "b1";
const CO = "co1";
const CN = "cn1";
const ctx = (role: string) => ({ firmId: F, firmName: "Firm", firmEmail: null, userId: `u-${role}`, role }) as never;
const conn = { id: CN, ca_firm_id: F, name: "PC" } as never;

const created = "<RESPONSE><CREATED>1</CREATED><ERRORS>0</ERRORS></RESPONSE>";
const lineError = "<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Ledger &apos;Rent&apos; does not exist</LINEERROR></RESPONSE>";

function world(extra: Record<string, Record<string, unknown>[]> = {}, company: Record<string, unknown> = {}) {
  return memoryDb({
    ca_tally_connectors: [{ id: CN, ca_firm_id: F, agent_version: "1.6.0" }],
    ca_tally_companies: [{ id: CO, ca_firm_id: F, connector_id: CN, company_name: "Acme Traders Pvt Ltd", business_id: B, last_synced_at: "2026-11-30T00:00:00Z", fy_start: "2026-04-01", fy_end: "2027-03-31", period_source: "tally", ...company }],
    ca_tally_ledgers: [
      { id: "l1", company_id: CO, name: "HDFC Bank", parent: "Bank Accounts" },
      { id: "l2", company_id: CO, name: "Rent", parent: "Indirect Expenses" },
      { id: "l3", company_id: CO, name: "ICICI Bank", parent: "Bank Accounts" },
    ],
    ca_txns: [
      { id: "t1", ca_firm_id: F, business_id: B, extraction_id: null, side: "bank", direction: "out", amount: 1000, txn_date: "2026-11-10", counterparty: "Rent", description: "Rent for November", reference: null, match_status: "unmatched" },
      { id: "t2", ca_firm_id: F, business_id: B, extraction_id: null, side: "bank", direction: "out", amount: 500, txn_date: "2026-09-12", counterparty: "Rent", description: "Rent for September", reference: null, match_status: "unmatched" },
      { id: "t3", ca_firm_id: F, business_id: B, extraction_id: null, side: "bank", direction: "out", amount: 700, txn_date: "2027-04-02", counterparty: "Rent", description: "Rent next year", reference: null, match_status: "unmatched" },
    ],
    ...extra,
  });
}
const approve = (db: never, role: string, txnId = "t1", over: Record<string, unknown> = {}) => approvePosting(db, ctx(role), { txnId, partyLedger: "Rent", bankLedger: "HDFC Bank", ...over });
const rows = (t: Record<string, Record<string, unknown>[]>, name = "ca_tally_postings") => t[name] ?? [];
const events = (t: Record<string, Record<string, unknown>[]>) => rows(t, "ca_tally_sync_events").map((e) => e.event as string);

beforeEach(() => {
  process.env["PRACTICE_TALLY_POSTING"] = "on";
});

describe("nothing is queued without a person's approval", () => {
  it("a junior cannot approve, and posting switched off stops everyone", async () => {
    const { db, tables } = world();
    await expect(approve(db as never, "junior")).rejects.toThrow(/Only a partner or manager/);
    process.env["PRACTICE_TALLY_POSTING"] = "off";
    await expect(approve(db as never, "partner")).rejects.toThrow(/switched off/);
    expect(rows(tables)).toHaveLength(0);
  });

  it("only a ledger that already exists in that company can be used", async () => {
    const { db, tables } = world();
    await expect(approvePosting(db as never, ctx("partner"), { txnId: "t1", partyLedger: "Invented Ledger", bankLedger: "HDFC Bank" })).rejects.toThrow();
    expect(rows(tables)).toHaveLength(0);
  });

  it("an approved entry is queued with who approved it, what it rested on, and a history row", async () => {
    const { db, tables } = world();
    const r = await approve(db as never, "partner");
    expect(r.status).toBe("queued");
    const p = rows(tables)[0]!;
    expect(p).toMatchObject({ status: "queued", approved_by: "u-partner", line_key: "fh-t1", company_id: CO, party_ledger: "Rent", bank_ledger: "HDFC Bank" });
    expect(["suggested", "chosen"]).toContain(p.approval_basis);
    expect(events(tables)).toEqual(["approved"]);
  });

  it("claim hands out only approved, queued entries: never a cancelled, held, exported or sent one", async () => {
    const base = { ca_firm_id: F, business_id: B, company_id: CO, direction: "out", amount: 10, txn_date: "2026-11-10", bank_ledger: "HDFC Bank", party_ledger: "Rent", narration: "", approved_by: "u", attempts: 0 };
    const { db } = world({
      ca_tally_postings: [
        { ...base, id: "q", txn_id: "t1", line_key: "fh-t1", status: "queued" },
        { ...base, id: "c", txn_id: "t2", line_key: "fh-t2", status: "cancelled" },
        { ...base, id: "f", txn_id: "t3", line_key: "fh-t3", status: "failed" },
        { ...base, id: "m", txn_id: "t4", line_key: "fh-t4", status: "manual" },
        { ...base, id: "s", txn_id: "t5", line_key: "fh-t5", status: "sent", claimed_at: new Date().toISOString() },
      ],
    });
    const out = await claimPostings(db as never, conn);
    expect(out.map((o) => o.id)).toEqual(["q"]);
  });
});

describe("a retry cannot make a second voucher", () => {
  it("the voucher id is the entry's fixed key, and a second claim hands out nothing", async () => {
    const { db } = world();
    await approve(db as never, "partner");
    const first = await claimPostings(db as never, conn);
    expect(first).toHaveLength(1);
    expect(first[0]!.xml).toContain('REMOTEID="fh-t1"');
    expect(first[0]!.xml).toContain("<SVCURRENTCOMPANY>Acme Traders Pvt Ltd</SVCURRENTCOMPANY>");
    expect(await claimPostings(db as never, conn)).toHaveLength(0);
  });

  it("an entry proven absent after a timeout is queued again with the SAME id, after a wait, and counted", async () => {
    const { db, tables } = world();
    await approve(db as never, "partner");
    const [a] = await claimPostings(db as never, conn);
    expect(rows(tables)[0]!.attempts).toBe(1);
    expect(await reportResult(db as never, conn, a!.id, { error: "timeout", phase: "no_reply", lookup: "absent" })).toEqual({ status: "queued" });
    const p = rows(tables)[0]!;
    expect(p).toMatchObject({ status: "queued", line_key: "fh-t1" });
    expect(String(p.next_attempt_at) > new Date().toISOString()).toBe(true);
    // not handed out while it waits
    expect(await claimPostings(db as never, conn)).toHaveLength(0);
    // once the wait is over it goes out again under the same id
    p.next_attempt_at = new Date(Date.now() - 1000).toISOString();
    const [b] = await claimPostings(db as never, conn);
    expect(b!.xml).toContain('REMOTEID="fh-t1"');
    expect(rows(tables)[0]!.attempts).toBe(2);
    expect(events(tables)).toEqual(["approved", "claimed", "requeued", "claimed"]);
  });

  it("gives up after three retries and leaves it for a person", async () => {
    const { db, tables } = world();
    await approve(db as never, "partner");
    for (let attempt = 1; attempt <= 4; attempt++) {
      rows(tables)[0]!.next_attempt_at = null;
      const [a] = await claimPostings(db as never, conn);
      expect(a).toBeTruthy();
      const r = await reportResult(db as never, conn, a!.id, { error: "Tally is not reachable.", phase: "not_sent" });
      expect(r.status).toBe(attempt < 4 ? "queued" : "failed");
    }
    const p = rows(tables)[0]!;
    expect(p.status).toBe("failed");
    expect(p.dead_lettered_at).toBeTruthy();
    expect(String(p.last_error)).toMatch(/tried 4 times/);
    expect(events(tables).filter((e) => e === "requeued")).toHaveLength(3);
    expect(events(tables).at(-1)).toBe("dead_lettered");
  });

  it("an entry that may be in Tally is held, never retried by itself", async () => {
    const { db, tables } = world();
    await approve(db as never, "partner");
    const [a] = await claimPostings(db as never, conn);
    expect(await reportResult(db as never, conn, a!.id, { error: "connection reset", phase: "no_reply" })).toEqual({ status: "failed" });
    const p = rows(tables)[0]!;
    expect(p.status).toBe("failed");
    expect(p.dead_lettered_at).toBeNull();
    expect(String(p.last_error)).toMatch(/may or may not have been created/);
    expect(await claimPostings(db as never, conn)).toHaveLength(0);
  });
});

describe("Tally's answer is read, not its status code", () => {
  it("an answer with a line error is a failure with Tally's words, and is not retried", async () => {
    const { db, tables } = world();
    await approve(db as never, "partner");
    const [a] = await claimPostings(db as never, conn);
    expect(await reportResult(db as never, conn, a!.id, { reply: lineError, phase: "reply" })).toEqual({ status: "failed" });
    const p = rows(tables)[0]!;
    expect(p.status).toBe("failed");
    expect(p.last_error).toBe("Ledger 'Rent' does not exist");
    expect(p.dead_lettered_at).toBeTruthy();
    expect(events(tables).at(-1)).toBe("dead_lettered");
    const e = rows(tables, "ca_tally_sync_events").at(-1)!;
    expect(String(e.reply_xml)).toContain("LINEERROR");
  });

  it("a creation that reads back becomes posted; one that does not is held", async () => {
    const a1 = world();
    await approve(a1.db as never, "partner");
    const [c1] = await claimPostings(a1.db as never, conn);
    expect(await reportResult(a1.db as never, conn, c1!.id, { reply: created, phase: "reply", verified: true, verifyNote: "Payment 1,000.00 on Rent" })).toEqual({ status: "posted" });
    expect(rows(a1.tables)[0]!.status).toBe("posted");

    const a2 = world();
    await approve(a2.db as never, "partner");
    const [c2] = await claimPostings(a2.db as never, conn);
    expect(await reportResult(a2.db as never, conn, c2!.id, { reply: created, phase: "reply", verified: false, verifyNote: "Tally kept different money." })).toEqual({ status: "failed" });
    expect(rows(a2.tables)[0]!.status).toBe("failed");
  });

  it("an answer that says altered or ignored is never posted without a matching read-back", async () => {
    const { db, tables } = world();
    await approve(db as never, "partner");
    const [a] = await claimPostings(db as never, conn);
    await reportResult(db as never, conn, a!.id, { reply: "<RESPONSE><CREATED>0</CREATED><ALTERED>1</ALTERED><ERRORS>0</ERRORS></RESPONSE>", phase: "reply" });
    expect(rows(tables)[0]!.status).toBe("failed");
    expect(String(rows(tables)[0]!.last_error)).toMatch(/already has this entry|Check Tally/);
  });

  it("a result for an entry that is not waiting for one is refused", async () => {
    const { db } = world();
    await approve(db as never, "partner");
    await expect(reportResult(db as never, conn, "ca_tally_postings-1", { reply: created })).rejects.toThrow(/not waiting for a result/);
  });
});

describe("the right company and the right period", () => {
  it("never sends an entry for a company the connector does not own", async () => {
    const { db } = world();
    await approve(db as never, "partner");
    const other = { id: "cn-other", ca_firm_id: F, name: "Other PC" } as never;
    expect(await claimPostings(db as never, other)).toHaveLength(0);
    const stranger = { id: CN, ca_firm_id: "another-firm", name: "PC" } as never;
    expect(await claimPostings(db as never, stranger)).toHaveLength(0);
    await expect(reportResult(db as never, other, "ca_tally_postings-1", { reply: created })).rejects.toThrow(/Unknown entry/);
  });

  it("refuses to approve a date outside the company's financial year, and says why", async () => {
    const { db, tables } = world();
    await expect(approve(db as never, "partner", "t3")).rejects.toThrow(/outside the company's financial year 01-04-2026 to 31-03-2027/);
    expect(rows(tables)).toHaveLength(0);
    expect(events(tables)).toEqual(["blocked_period"]);
  });

  it("refuses everything while the year is unknown, tells the person to update the connector, and records it", async () => {
    const { db, tables } = world({}, { fy_start: null, fy_end: null, period_source: null });
    await expect(approve(db as never, "partner")).rejects.toThrow(/connector to 1\.6\.0/);
    expect(rows(tables)).toHaveLength(0);
    expect(events(tables)).toEqual(["blocked_connector"]);
  });

  it("an entry approved before the year was known waits in the queue and goes out once it is", async () => {
    const base = { ca_firm_id: F, business_id: B, company_id: CO, direction: "out", amount: 10, txn_date: "2026-11-10", bank_ledger: "HDFC Bank", party_ledger: "Rent", narration: "", approved_by: "u", attempts: 0, status: "queued", txn_id: "t1", line_key: "fh-t1", id: "q" };
    const { db, tables } = world({ ca_tally_postings: [base] }, { fy_start: null, fy_end: null, period_source: null });
    expect(await claimPostings(db as never, conn)).toHaveLength(0);
    expect(rows(tables)[0]!.status).toBe("queued");
    rows(tables, "ca_tally_companies")[0]!.fy_start = "2026-04-01";
    expect(await claimPostings(db as never, conn)).toHaveLength(1);
  });

  it("stops an entry at claim time if its date is outside the year", async () => {
    const base = { ca_firm_id: F, business_id: B, company_id: CO, direction: "out", amount: 10, txn_date: "2027-04-02", bank_ledger: "HDFC Bank", party_ledger: "Rent", narration: "", approved_by: "u", attempts: 0, status: "queued", txn_id: "t3", line_key: "fh-t3", id: "q" };
    const { db, tables } = world({ ca_tally_postings: [base] });
    expect(await claimPostings(db as never, conn)).toHaveLength(0);
    expect(rows(tables)[0]).toMatchObject({ status: "failed" });
    expect(String(rows(tables)[0]!.last_error)).toMatch(/outside the company's financial year/);
    expect(events(tables)).toEqual(["blocked_period"]);
  });

  describe("a month a partner has signed off", () => {
    const signed = { ca_close_steps: [{ id: "s1", ca_firm_id: F, business_id: B, period: "2026-09", step_key: "partner_signoff" }] };

    it("a manager cannot post into it, and a partner needs a real reason", async () => {
      const { db, tables } = world(signed);
      await expect(approve(db as never, "manager", "t2")).rejects.toThrow(/signed off.*Only a partner/);
      await expect(approve(db as never, "partner", "t2")).rejects.toThrow(/reason of at least ten/);
      await expect(approve(db as never, "partner", "t2", { overrideReason: "ok" })).rejects.toThrow(/reason of at least ten/);
      expect(rows(tables)).toHaveLength(0);
    });

    it("a partner with a reason can, and the reason and the person are kept and shown in the history", async () => {
      const { db, tables } = world(signed);
      await approve(db as never, "partner", "t2", { overrideReason: "Bank charge found after sign-off, client agreed" });
      expect(rows(tables)[0]).toMatchObject({ override_reason: "Bank charge found after sign-off, client agreed", override_by: "u-partner", status: "queued" });
      expect(events(tables)).toEqual(["approved", "overridden"]);
      // the override carries through to the connector: it is not stopped again at claim time
      expect(await claimPostings(db as never, conn)).toHaveLength(1);
    });

    it("an entry approved earlier is stopped if its month is signed off afterwards without a reason", async () => {
      const { db, tables } = world();
      await approve(db as never, "partner", "t2");
      rows(tables, "ca_close_steps").push({ id: "s1", ca_firm_id: F, business_id: B, period: "2026-09", step_key: "partner_signoff" });
      expect(await claimPostings(db as never, conn)).toHaveLength(0);
      expect(rows(tables)[0]!.status).toBe("failed");
    });
  });
});

describe("the company's year", () => {
  it("is stored when the connector reports it, with the end derived and the source recorded", async () => {
    const { db, tables } = world({}, { fy_start: null, fy_end: null, period_source: null });
    const n = await ingestCompanyPeriods(db as never, conn, [{ name: "Acme Traders Pvt Ltd", fyStart: "2026-04-01", booksFrom: "2024-04-01" }, { name: "Nobody Ltd", fyStart: "2026-04-01" }, { name: "Acme Traders Pvt Ltd", fyStart: "garbage" }]);
    expect(n).toBe(1);
    expect(rows(tables, "ca_tally_companies")[0]).toMatchObject({ fy_start: "2026-04-01", fy_end: "2027-03-31", books_from: "2024-04-01", period_source: "tally" });
    expect(events(tables)).toEqual(["year_read"]);
  });

  it("a partner can confirm it when the connector cannot read it; a manager cannot; a year read from Tally is not overwritten", async () => {
    const { db, tables } = world({}, { fy_start: null, fy_end: null, period_source: null });
    await expect(confirmCompanyYear(db as never, ctx("manager"), B, "2026-04-01")).rejects.toThrow(/Only a partner/);
    await expect(confirmCompanyYear(db as never, ctx("partner"), B, "2026-04-15")).rejects.toThrow(/first day/);
    expect(await confirmCompanyYear(db as never, ctx("partner"), B, "2026-04-01")).toMatchObject({ ok: true, fyEnd: "2027-03-31" });
    expect(rows(tables, "ca_tally_companies")[0]).toMatchObject({ period_source: "person", fy_start: "2026-04-01" });
    // and now an entry can be approved
    await expect(approve(db as never, "partner")).resolves.toMatchObject({ status: "queued" });
    rows(tables, "ca_tally_companies")[0]!.period_source = "tally";
    await expect(confirmCompanyYear(db as never, ctx("partner"), B, "2025-04-01")).rejects.toThrow(/already read this company's year from Tally/);
  });
});

describe("checking a held entry in Tally by its id", () => {
  const held = { id: "h", ca_firm_id: F, business_id: B, company_id: CO, txn_id: "t1", line_key: "fh-t1", direction: "out", amount: 1000, txn_date: "2026-11-10", bank_ledger: "HDFC Bank", party_ledger: "Rent", narration: "", approved_by: "u", attempts: 1, status: "failed", last_error: "no answer" };

  it("only a held entry can be checked, only by a partner or manager, and it is handed to the connector once", async () => {
    const { db } = world({ ca_tally_postings: [{ ...held }, { ...held, id: "q", status: "queued", txn_id: "t2", line_key: "fh-t2" }] });
    await expect(requestRecheck(db as never, ctx("junior"), "h")).rejects.toThrow(/Only a partner or manager/);
    await expect(requestRecheck(db as never, ctx("manager"), "q")).rejects.toThrow(/waiting for a check/);
    await requestRecheck(db as never, ctx("manager"), "h");
    const first = await claimLookups(db as never, conn);
    expect(first.map((l) => l.id)).toEqual(["h"]);
    expect(first[0]!.xml).toContain('REMOTEID="fh-t1"');
    expect(await claimLookups(db as never, conn)).toHaveLength(0);
  });

  it("found and matching: posted. Not there: queued once more. Duplicate or doubtful: stays held", async () => {
    const mk = () => world({ ca_tally_postings: [{ ...held }] });
    const a = mk();
    await reportLookup(a.db as never, conn, "h", { lookup: "present", verified: true, verifyNote: "Payment 1,000.00 on Rent" });
    expect(rows(a.tables)[0]!.status).toBe("posted");

    const b = mk();
    expect(await reportLookup(b.db as never, conn, "h", { lookup: "absent" })).toEqual({ status: "queued" });
    expect(rows(b.tables)[0]).toMatchObject({ status: "queued", line_key: "fh-t1" });

    for (const lookup of ["duplicate", "unknown", "present"]) {
      const c = mk();
      await reportLookup(c.db as never, conn, "h", { lookup, verified: false });
      expect(rows(c.tables)[0]!.status).toBe("failed");
    }
  });

  it("will not touch an entry that belongs to another connector", async () => {
    const { db } = world({ ca_tally_postings: [{ ...held }] });
    await expect(reportLookup(db as never, { id: "cn-x", ca_firm_id: F, name: "x" } as never, "h", { lookup: "absent" })).rejects.toThrow(/Unknown entry/);
  });
});

describe("the manual fallback", () => {
  const base = { ca_firm_id: F, business_id: B, company_id: CO, direction: "out", amount: 1000, bank_ledger: "HDFC Bank", party_ledger: "Rent", narration: "Rent", approved_by: "u", attempts: 0 };

  it("exports the waiting entries as one Tally import file for the right company and takes them away from the connector", async () => {
    const { db, tables } = world({ ca_tally_postings: [{ ...base, id: "a", txn_id: "t1", line_key: "fh-t1", txn_date: "2026-11-10", status: "queued" }, { ...base, id: "b", txn_id: "t2", line_key: "fh-t2", txn_date: "2026-09-12", status: "queued" }, { ...base, id: "h", txn_id: "t3", line_key: "fh-t3", txn_date: "2026-10-01", status: "failed" }] });
    const r = await exportManualImport(db as never, ctx("manager"), B);
    expect(r.count).toBe(2);
    expect(r.xml).toContain("<SVCURRENTCOMPANY>Acme Traders Pvt Ltd</SVCURRENTCOMPANY>");
    expect(r.xml).toContain('REMOTEID="fh-t1"');
    expect(r.xml).toContain('REMOTEID="fh-t2"');
    expect(r.xml).not.toContain('REMOTEID="fh-t3"');
    expect(r.filename).toMatch(/^fynhelp-tally-import-acme-traders-pvt-ltd-\d{4}-\d{2}-\d{2}\.xml$/);
    expect(rows(tables).map((p) => p.status)).toEqual(["manual", "manual", "failed"]);
    // the connector never also writes them
    expect(await claimPostings(db as never, conn)).toHaveLength(0);
    expect(events(tables)).toEqual(["manual_export", "manual_export"]);
  });

  it("leaves out an entry outside the year and says why; exports nothing when nothing is eligible", async () => {
    const { db, tables } = world({ ca_tally_postings: [{ ...base, id: "a", txn_id: "t3", line_key: "fh-t3", txn_date: "2027-04-02", status: "queued" }] });
    const r = await exportManualImport(db as never, ctx("partner"), B);
    expect(r.count).toBe(0);
    expect(r.xml).toBe("");
    expect(r.skipped[0]!.why).toMatch(/outside the company's financial year/);
    expect(rows(tables)[0]!.status).toBe("queued");
  });

  it("only a partner or manager can export", async () => {
    const { db } = world();
    await expect(exportManualImport(db as never, ctx("junior"), B)).rejects.toThrow(/Only a partner or manager/);
  });

  it("closes an exported entry when the Day Book shows it, and not before", async () => {
    const { db, tables } = world({ ca_tally_postings: [{ ...base, id: "a", txn_id: "t1", line_key: "fh-t1", txn_date: "2026-11-10", status: "manual" }] });
    expect(await settleManualPostings(db as never, F, B)).toBe(0);
    expect(rows(tables)[0]!.status).toBe("manual");
    rows(tables, "ca_txns")[0]!.match_status = "matched";
    expect(await settleManualPostings(db as never, F, B)).toBe(1);
    expect(rows(tables)[0]!.status).toBe("posted");
    expect(events(tables)).toEqual(["manual_settled"]);
  });
});
