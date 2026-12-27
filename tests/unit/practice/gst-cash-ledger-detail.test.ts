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

describe("GSTR-3B annual report: interest and late fee by name (D-014)", () => {
  it("reads the Interest and Late Fees rows for the month", async () => {
    const { readGstr3bPayment } = await import("@/lib/practice/gst/reports");
    const blank = () => Array.from({ length: 70 }, () => "");
    const rows: string[][] = [];
    for (let i = 0; i < 12; i++) rows.push(blank());
    rows[4]![7] = "April";
    rows[5]![0] = "Payment of tax (other than RCM)";
    rows[6]![1] = "Tax payable";
    rows[8]![0] = "INTEREST & LATE FEES";
    rows[9]![0] = "1)"; rows[9]![1] = "Interest";
    rows[10]![0] = "2)"; rows[10]![1] = "Late Fees";
    // December is the 9th month of the year: columns 7 + 5 * 8.
    const b = 7 + 5 * 8;
    rows[9]![b + 1] = "1528.41"; rows[9]![b + 2] = "1529.01";
    rows[10]![b + 1] = "475"; rows[10]![b + 2] = "475";
    const p = readGstr3bPayment(rows, "2025-12");
    expect(p.interest).toBe(3057.42);
    expect(p.lateFee).toBe(950);
    expect(readGstr3bPayment(rows, "2026-01")).toMatchObject({ interest: 0, lateFee: 0 });
  });
});
