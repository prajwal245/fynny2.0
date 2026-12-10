import { describe, expect, it } from "vitest";
import { memoryDb } from "../../helpers/memoryDb";

const ctx = { firmId: "f1", firmName: "F", firmEmail: null, userId: "u1", role: "owner" as const };
const bank = (id: string, o: Record<string, unknown> = {}) => ({ id, ca_firm_id: "f1", business_id: "b1", side: "bank", txn_date: "2026-09-10", match_status: "matched", recon_tag: null, ...o });
const match = (id: string, stage: string) => ({ id, ca_firm_id: "f1", business_id: "b1", period_start: "2026-09-01", period_end: "2026-09-30", match_stage: stage });
const exc = (id: string, o: Record<string, unknown> = {}) => ({ id, ca_firm_id: "f1", business_id: "b1", status: "open", work_status: "open", txn_id: id, txn_side: "bank", candidates: [], period_start: "2026-09-01", period_end: "2026-09-30", ...o });

describe("the month's value, from the database", () => {
  it("counts automatic and manual matches, set-asides and the decisions left", async () => {
    const { db } = memoryDb({
      ca_txns: [bank("t1"), bank("t2"), bank("t3"), bank("t4"), bank("t5", { match_status: "ignored", recon_tag: "own_account:t6" }), bank("t6", { match_status: "exception" }), bank("t7", { txn_date: "2026-08-30" })],
      ca_recon_matches: [match("m1", "exact"), match("m2", "fuzzy"), match("m3", "manual"), match("m4", "exact")],
      ca_exceptions: [exc("t6", { candidates: [{ txn_id: "k3" }] }), exc("x2", { work_status: "accepted_timing" }), exc("x3", { txn_side: "books", txn_id: "k3", candidates: [{ txn_id: "t6" }] })],
    });
    const { periodValue } = await import("@/lib/practice/value.server");
    const v = await periodValue(db, ctx, "September 2026");
    expect(v.bankLines).toBe(6); // the August line is not in September
    expect(v.setAside).toBe(1);
    expect(v.autoMatched).toBe(3);
    expect(v.manualMatched).toBe(1);
    // t6 and its book twin are one decision; x2 was accepted as timing, so it is explained.
    expect(v.decisionsLeft).toBe(1);
    expect(v.autoPct).toBe(60); // 3 of 5 work lines
  });
  it("one client's figures do not include another's", async () => {
    const { db } = memoryDb({
      ca_txns: [bank("t1"), bank("t2", { business_id: "b2" })],
      ca_recon_matches: [match("m1", "exact"), { ...match("m2", "exact"), business_id: "b2" }],
      ca_exceptions: [],
    });
    const { periodValue } = await import("@/lib/practice/value.server");
    const v = await periodValue(db, ctx, "September 2026", "b1");
    expect(v.bankLines).toBe(1);
    expect(v.autoMatched).toBe(1);
  });
});

describe("time to close, and the assumption, from the database", () => {
  const doc = (id: string, at: string, b = "b1") => ({ id, ca_firm_id: "f1", business_id: b, created_at: at, extract_status: "parsed" });
  const txn = (id: string, ex: string, b = "b1") => ({ ...bank(id, { extraction_id: ex, business_id: b }) });
  const run = (b: string, at: string) => ({ ca_firm_id: "f1", business_id: b, agent: "recon", status: "succeeded", finished_at: at });
  it("closes a month at the later of the last Recon run and the last change to an exception, once no decision is left", async () => {
    const { db } = memoryDb({
      ca_document_extractions: [doc("d1", "2026-10-01T09:00:00Z"), doc("d2", "2026-10-02T09:00:00Z"), doc("d9", "2026-10-01T09:00:00Z", "b2")],
      ca_txns: [txn("t1", "d1"), txn("t2", "d2"), txn("t3", "d9", "b2")],
      ca_agent_runs: [run("b1", "2026-10-02T12:00:00Z"), run("b2", "2026-10-02T12:00:00Z")],
      ca_exceptions: [
        { id: "e1", ca_firm_id: "f1", business_id: "b1", status: "resolved", work_status: "resolved", period_start: "2026-09-01", period_end: "2026-09-30", updated_at: "2026-10-04T09:00:00Z" },
        { id: "e2", ca_firm_id: "f1", business_id: "b2", status: "open", work_status: "open", period_start: "2026-09-01", period_end: "2026-09-30", updated_at: "2026-10-03T09:00:00Z" },
      ],
    });
    const { closeTiming } = await import("@/lib/practice/value.server");
    // b1: first upload 1 Oct 09:00, last exception change 4 Oct 09:00 = 3 days. b2 has a decision left: not closed.
    expect(await closeTiming(db, ctx, "September 2026", "b1")).toEqual({ closed: 1, total: 1, days: 3 });
    expect(await closeTiming(db, ctx, "September 2026", "b2")).toEqual({ closed: 0, total: 1, days: null });
    expect(await closeTiming(db, ctx, "September 2026")).toEqual({ closed: 1, total: 2, days: 3 });
  });
  it("does not call a month closed before Recon has run, and shows nothing for a month with no lines", async () => {
    const { db } = memoryDb({ ca_document_extractions: [doc("d1", "2026-10-01T09:00:00Z")], ca_txns: [txn("t1", "d1")], ca_exceptions: [] });
    const { closeTiming } = await import("@/lib/practice/value.server");
    expect((await closeTiming(db, ctx, "September 2026", "b1")).closed).toBe(0);
    expect(await closeTiming(db, ctx, "March 2020")).toEqual({ closed: 0, total: 0, days: null });
  });
  it("uses the firm's own seconds per line, and the default when none is set", async () => {
    const { handSecondsPerLine } = await import("@/lib/practice/value.server");
    expect(await handSecondsPerLine(memoryDb({ ca_firms: [{ id: "f1" }] }).db, "f1")).toBe(45);
    expect(await handSecondsPerLine(memoryDb({ ca_firms: [{ id: "f1", hand_seconds_per_line: 90 }] }).db, "f1")).toBe(90);
    const { db } = memoryDb({ ca_firms: [{ id: "f1", hand_seconds_per_line: 90 }], ca_txns: [bank("t1"), bank("t2")], ca_recon_matches: [match("m1", "exact"), match("m2", "exact")], ca_exceptions: [] });
    const { periodValue } = await import("@/lib/practice/value.server");
    const v = await periodValue(db, ctx, "September 2026");
    expect(v.secondsPerLine).toBe(90);
    expect(v.hoursSaved).toBe(0.1); // 2 lines x 90 s = 0.05 h, shown to one decimal
  });
});
