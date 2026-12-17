import { describe, expect, it } from "vitest";
import { dayBookProblem, readDayBook, readDayBookVouchers } from "@/lib/practice/review/dayBook";

const H = ["Date", "Particulars", "", "", "Vch Type", "Vch No.", "Debit Amount", "Credit Amount"];
const v = (date: string, type: string, no: string, legs: [string, number, number][]) => legs.map(([n, dr, cr], i) => [i ? "" : date, n, "", "", i ? "" : type, i ? "" : no, dr || "", cr || ""]);

describe("a Day Book is read in full or not at all", () => {
  it("sets Optional vouchers aside, counts them, and keeps them out of cash and sales", () => {
    const rows = [["Day Book"], H,
      ...v("1-Apr-25", "Sales", "1", [["Cash", 1000, 0], ["Sales", 0, 1000]]),
      ...v("2-Apr-25", "Receipt (Optional)", "2", [["Cash", 500000, 0], ["Debtor", 0, 500000]]),
      ...v("3-Apr-25", "Optional", "3", [["Cash", 7, 0], ["Sales", 0, 7]]),
    ];
    const r = readDayBook(rows);
    expect(r.inFile).toBe(3);
    expect(r.read).toBe(1);
    expect(r.setAside.optional.count).toBe(2);
    expect(r.setAside.optional.amount).toBe(500007);
    expect(r.vouchers.flatMap((x) => x.legs).filter((l) => l.ledger === "Cash").reduce((n, l) => n + l.debit, 0)).toBe(1000);
  });
  it("sets Memorandum and Cancelled aside too", () => {
    const rows = [H, ...v("1-Apr-25", "Memorandum", "1", [["A", 5, 0], ["B", 0, 5]]), ...v("1-Apr-25", "Sales", "2", [["*(cancelled)* X", 9, 0], ["Sales", 0, 9]])];
    const r = readDayBook(rows);
    expect(r.setAside.memorandum.count).toBe(1);
    expect(r.setAside.cancelled.count).toBe(1);
    expect(r.read).toBe(0);
  });
  it("stops with a clear message when most dates are not dates (Tally Educational mode), and never glues their legs to the voucher above", () => {
    const rows = [H, ...v("1-Apr-25", "Sales", "1", [["Cash", 100, 0], ["Sales", 0, 100]])];
    for (let i = 0; i < 49; i++) rows.push(...v("Educational", "Sales", `${i + 2}`, [["Cash", 9999, 0], ["Sales", 0, 9999]]));
    const r = readDayBook(rows);
    expect(r.inFile).toBe(50);
    expect(r.read).toBe(1);
    expect(r.unreadableDate).toBe(49);
    expect(r.vouchers[0]!.legs).toHaveLength(2); // the 49 unreadable vouchers did not add legs to it
    const msg = dayBookProblem(r, "The Day Book")!;
    expect(msg).toMatch(/Educational mode/);
    expect(msg).toMatch(/50 vouchers but only 1 could be read/);
  });
  it("reads the date styles Indian software prints", () => {
    const rows = [H, ...v("01/04/2025", "Sales", "1", [["A", 1, 0], ["S", 0, 1]]), ...v("2025-04-02", "Sales", "2", [["A", 1, 0], ["S", 0, 1]]), ...v("3-Apr-2025", "Sales", "3", [["A", 1, 0], ["S", 0, 1]])];
    expect(readDayBookVouchers(rows).map((x) => x.date)).toEqual(["2025-04-01", "2025-04-02", "2025-04-03"]);
  });
  it("a whole file has no problem", () => {
    expect(dayBookProblem(readDayBook([H, ...v("1-Apr-25", "Sales", "1", [["A", 1, 0], ["S", 0, 1]])]))).toBeNull();
  });
});

import { purchaseInvoicesFromVouchers } from "@/lib/practice/gst/dayBookPurchases";
import { detectRegister } from "@/lib/practice/extract/registers";

describe("purchases for the GSTR-2B check come from the Day Book", () => {
  it("reads rate-wise tax ledgers and the supplier", () => {
    const vs = readDayBookVouchers([H,
      ...v("5-Apr-25", "Purchase", "P1", [["Gold Supplier", 0, 1030], ["Gold Purchases", 1000, 0], ["3% Igst Purchases", 30, 0]]),
      ...v("6-Apr-25", "Sales", "S1", [["Debtor", 100, 0], ["Sales", 0, 100]]),
    ]);
    const r = purchaseInvoicesFromVouchers(vs, (p) => (p === "Gold Supplier" ? "36AAAAA0000A1Z5" : ""));
    expect(r.invoices).toHaveLength(1);
    expect(r.invoices[0]).toMatchObject({ party: "Gold Supplier", gstin: "36AAAAA0000A1Z5", taxable: 1000, igst: 30, cgst: 0 });
  });
});

describe("file classification", () => {
  const portal = [["Original Period", "Amendment Period", "GSTIN", "Document Type", "Party Name", "Invoice No.", "Invoice Date", "Taxable Value", "IGST", "CGST", "SGST"], ["Apr-25", "", "37AACCS4019G1ZI", "B2B", "X", "1", "4/22/25", "100", "0", "9", "9"]];
  it("a GSTR-1 workbook is a sales register, never the purchase books", () => {
    expect(detectRegister(portal, "GSTR-1 FY 2025-26.xlsx")).toBe("gst_sales_register");
  });
  it("a GSTR-3B vs 2B comparison is not a GSTR-2B", () => {
    const itc = [["Month", "GSTR-3B ITC", "GSTR-2B ITC", "Difference", "Taxable value", "IGST", "CGST", "SGST"], ["Apr", "1", "1", "0", "1", "1", "1", "1"]];
    expect(detectRegister(itc, "GSTR-3B vs 2B ITC FY 2025-26.xlsx")).not.toBe("gstr2b");
  });
});

import { tieOut } from "@/lib/practice/extract/bankSummary";
describe("a cash credit statement whose printed debit total includes the brought-forward balance", () => {
  it("ties, and says why", () => {
    const lines = [{ amount: 1000, direction: "out" as const }, { amount: 400, direction: "in" as const }];
    const t = tieOut({ source: "total_row", debits: 25051787.47 + 1000, credits: 400, opening: 25051787.47 }, { lines, opening: 25051787.47, closing: 25052387.47 });
    expect(t.tied).toBe(true);
    expect(t.checks[0]!.detail).toMatch(/includes the brought-forward balance/);
  });
  it("still fails when a total is out by some other amount", () => {
    const lines = [{ amount: 1000, direction: "out" as const }];
    expect(tieOut({ source: "total_row", debits: 5000, opening: 300 }, { lines, opening: 300, closing: 1300 }).tied).toBe(false);
  });
});

import { looksLikeLoanStatement } from "@/lib/practice/extract/loanStatement";
describe("loan statements from NBFCs", () => {
  it("a repayment schedule with due date, EMI, principal, interest and outstanding is a loan statement", () => {
    expect(looksLikeLoanStatement("Kinara Capital  Account Statement\nSr No  Due Date  EMI  Principal  Interest  Outstanding\n1 05-04-2025 12,000.00 8,000.00 4,000.00 2,40,000.00")).toBe(true);
  });
  it("a bank statement is not", () => {
    expect(looksLikeLoanStatement("Statement of account\nDate  Narration  Withdrawal  Deposit  Balance\n01-04-2025 EMI debit 12,000.00 1,00,000.00")).toBe(false);
  });
});

describe("a GSTR-1 with only B2C small supplies", () => {
  it("is a sales return, not an empty file", () => {
    const rows = [["Type", "Place Of Supply", "Rate", "Applicable % of Tax Rate", "Taxable Value", "Cess Amount"], ["OE", "37-Andhra Pradesh", "18", "", "120000", "0"]];
    expect(detectRegister(rows, "GSTR-1 B2CS FY 2025-26.xlsx")).toBe("gst_sales_register");
  });
});

describe("Day Book reader: party names and impossible dates (D-042, D-043)", () => {
  it("a party whose name contains Memo, Cancelled or Optional is still read", () => {
    const rows = [H,
      ...v("1-Apr-25", "Sales", "1", [["Memo Enterprises", 100, 0], ["Sales", 0, 100]]),
      ...v("2-Apr-25", "Sales", "2", [["Cancelled Cheque Traders", 200, 0], ["Sales", 0, 200]]),
      ...v("3-Apr-25", "Sales", "3", [["Optional Pumps Pvt Ltd", 300, 0], ["Sales", 0, 300]]),
    ];
    const r = readDayBook(rows);
    expect(r.read).toBe(3);
    expect(r.setAside.memorandum.count + r.setAside.cancelled.count + r.setAside.optional.count).toBe(0);
  });
  it("Tally's own markers in the party column still set a voucher aside", () => {
    const rows = [H, ...v("1-Apr-25", "Sales", "1", [["*(cancelled)* X", 9, 0], ["Sales", 0, 9]]), ...v("2-Apr-25", "Sales", "2", [["(Optional) Y", 4, 0], ["Sales", 0, 4]])];
    const r = readDayBook(rows);
    expect(r.setAside.cancelled.count).toBe(1);
    expect(r.setAside.optional.count).toBe(1);
  });
  it("31-02-2025 and 45-04-2025 are not dates", () => {
    const rows = [H, ...v("31-02-2025", "Sales", "1", [["A", 5, 0], ["Sales", 0, 5]]), ...v("45-04-2025", "Sales", "2", [["A", 5, 0], ["Sales", 0, 5]]), ...v("28-02-2025", "Sales", "3", [["A", 5, 0], ["Sales", 0, 5]])];
    const r = readDayBook(rows);
    expect(r.unreadableDate).toBe(2);
    expect(r.read).toBe(1);
    expect(r.vouchers[0]!.date).toBe("2025-02-28");
  });
});
