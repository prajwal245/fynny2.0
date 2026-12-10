import { describe, expect, it } from "vitest";
import { cashLedgerLoop, creditLedgerLoop, detectLedgerFile, proveItcReport, readPortalLedger, type ItcReport, type ItcUtil } from "@/lib/practice/gst/ledgers";

const H = (igst = 0, cgst = 0, sgst = 0, cess = 0) => ({ igst, cgst, sgst, cess });
const month = (m: string, claimed: number, twoB: number, diff = claimed - twoB) => ({ month: m, claimed: H(claimed), twoB: H(twoB), diff: H(diff), claimedNet: H(claimed), diffNet: H(diff) });

describe("ITC vs 2B verdict", () => {
  it("cannot judge when the 2B column is nil in every month", () => {
    const rep: ItcReport = { months: [month("2025-04", 1000, 0), month("2025-05", 2000, 0)], total: null, notes: [] };
    const p = proveItcReport(rep);
    expect(p.reliable).toBe(false);
    expect(p.reason).toMatch(/GSTR-2B column is nil/);
  });
  it("is reliable when 2B is present and the arithmetic holds", () => {
    const p = proveItcReport({ months: [month("2025-04", 1000, 1000), month("2025-05", 2000, 1900)], total: null, notes: [] });
    expect(p.reliable).toBe(true);
  });
});

const portalCredit = [
  ["Electronic Credit Ledger"], ["2025 - 2026"],
  ["Date", "Description", "Tax Period", "IGST", "", "", "CGST", "", "", "SGST", "", ""],
  ["", "", "", "Credit", "Debit", "Balance", "Credit", "Debit", "Balance", "Credit", "Debit", "Balance"],
  ["", "Opening Balance", "", "", "", "100", "", "", "50", "", "", "50"],
  ["17-04-2025", "ITC for March return", "March 2025", "1971160", "0", "2071260", "0", "0", "50", "0", "0", "50"],
  ["20-05-2025", "Set off", "April 2025", "0", "1000", "2070260", "0", "10", "40", "0", "10", "40"],
  ["", "Closing Balance", "", "", "", "2070260", "", "", "40", "", "", "40"],
];

describe("portal credit ledger", () => {
  it("is recognised and read with opening, credits, debits and closing", () => {
    expect(detectLedgerFile([{ name: "S", rows: portalCredit }])[0]?.kind).toBe("credit_ledger");
    const l = readPortalLedger(portalCredit)!;
    expect(l.kind).toBe("credit");
    expect(l.opening.igst).toBe(100);
    expect(l.credits.igst).toBe(1971160);
    expect(l.debits.igst).toBe(1000);
    expect(l.closing.igst).toBe(2070260);
    expect(l.priorYearCredits.igst).toBe(1971160);
  });
  it("uses the portal figures for the credit loop instead of Tally's opening", () => {
    const l = readPortalLedger(portalCredit)!;
    const util: ItcUtil = { months: [], claimed: H(), utilised: H(), notes: [] };
    const loop = creditLedgerLoop(util, [{ name: "Input IGST", head: "igst", opening: 0, closing: 2070260 }], 1, l);
    expect(loop.derivedClosing.igst).toBe(2070260);
    expect(loop.notes.join(" ")).not.toMatch(/not on file/);
  });
  it("says so when Tally carries the same amount on the other side", () => {
    const util: ItcUtil = { months: [], claimed: H(954270.19), utilised: H(), notes: [] };
    const loop = creditLedgerLoop(util, [{ name: "Input IGST", head: "igst", opening: 0, closing: -954270.19 }]);
    expect(loop.ok).toBe(false);
    expect(loop.notes.join(" ")).toMatch(/opposite side/);
  });
});

describe("cash ledger with the portal's own ledger", () => {
  const cashRows = [
    ["Electronic Cash Ledger"], ["2025 - 2026"],
    ["Date", "Description", "IGST", "", "", "CGST", "", ""],
    ["", "", "Credit", "Debit", "Balance", "Credit", "Debit", "Balance"],
    ["", "Opening Balance", "", "", "0", "", "", "0"],
    ["10-05-2025", "Deposit", "0", "0", "0", "100000", "0", "100000"],
    ["20-05-2025", "Return", "0", "0", "0", "0", "83301", "16699"],
    ["21-05-2025", "Interest", "0", "0", "0", "0", "268", "16431"],
    ["", "Closing Balance", "", "", "0", "", "", "0"],
  ];
  it("reads debits and counts interest as used", () => {
    expect(detectLedgerFile([{ name: "S", rows: cashRows }])[0]?.kind).toBe("cash_ledger");
    const l = readPortalLedger(cashRows)!;
    expect(l.debits.cgst).toBe(83569);
    const loop = cashLedgerLoop([], [], [], 0, { ...l, closing: H() });
    expect(loop.derivedBalance).toBe(0);
  });
});

import { loadWorkspaceWithRetry, WorkspaceUnavailable } from "@/v2/lib/workspaceLoad";
describe("workspace load never hangs", () => {
  it("gives up with a retry screen when every attempt hangs", async () => {
    const never = () => new Promise<never>(() => {});
    await expect(loadWorkspaceWithRetry(never, async () => {}, 5)).rejects.toBeInstanceOf(WorkspaceUnavailable);
  });
});
