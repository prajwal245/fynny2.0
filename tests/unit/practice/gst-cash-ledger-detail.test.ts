// @vitest-environment node
import { describe, expect, it } from "vitest";
import { detectLedgerFile, readPortalLedger } from "@/lib/practice/gst/ledgers";

/** The portal's "CashLedgerDetail" download: one block per month, "Date of Deposit/Debit", one "Amount (Dr/Cr)" column per head and a Debit/Credit type column. */
const HEAD = ["S.No.", "Month", "Date of Deposit/Debit", "Time of Deposit", "Repoting Date (by bank)", "Reference No.", "Tax Period if Applicable", "Description", "Transaction Type (Debit/Credit)",
  "Amount (Dr/Cr) Integrated Tax", "Amount (Dr/Cr) Central Tax", "Amount (Dr/Cr) State Tax", "Amount (Dr/Cr) Cess", "Total",
  "Balance Integrated Tax", "Balance Central Tax", "Balance State Tax", "Balance Cess", "Total"];
const row = (...c: (string | number)[]) => c.map(String);
const ROWS: string[][] = [
  row("ACME TRADERS"), row("GSTIN :: 37AAAAA0000A1Z5"), row("CashLedgerDetail"), row("2025 - 2026"), [], HEAD,
  row(1, "January", "", "", "", "", "-", "Opening Balance", "", 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
  row(2, "January", "08/01/2026", "11:38:13", "08/01/2026", "R1", "-", "Amount deposited", "Credit", 0, 1000, 1000, 0, 2000, 0, 1000, 1000, 0, 2000),
  row(3, "January", "09/01/2026", "", "", "DC1", "112025", "Other than reverse charge", "Debit", 0, 1000, 1000, 0, 2000, 0, 0, 0, 0, 0),
  row(4, "January", "", "", "", "", "-", "Closing Balance", "", 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
  row(1, "February", "", "", "", "", "-", "Opening Balance", "", 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
  row(2, "February", "", "", "", "", "-", "Closing Balance", "", 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
];

describe("portal cash ledger, month-block layout", () => {
  it("is recognised as a cash ledger", () => {
    expect(detectLedgerFile([{ name: "CashLedgerDetail", rows: ROWS }])).toEqual([{ kind: "cash_ledger", sheet: "CashLedgerDetail" }]);
  });
  it("reads credits, debits and the last closing balance by head", () => {
    const l = readPortalLedger(ROWS)!;
    expect(l.kind).toBe("cash");
    expect(l.entries).toBe(2);
    expect(l.credits).toMatchObject({ cgst: 1000, sgst: 1000, igst: 0 });
    expect(l.debits).toMatchObject({ cgst: 1000, sgst: 1000 });
    expect(l.closing).toEqual({ igst: 0, cgst: 0, sgst: 0, cess: 0 });
  });
  it("a closing balance still held is carried, not lost", () => {
    const rows = ROWS.map((r) => r.slice());
    rows[rows.length - 1] = row(2, "February", "", "", "", "", "-", "Closing Balance", "", 0, 500, 500, 0, 1000, 0, 500, 500, 0, 1000);
    expect(readPortalLedger(rows)!.closing).toMatchObject({ cgst: 500, sgst: 500 });
  });
});
