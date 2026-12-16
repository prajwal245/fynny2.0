import { describe, expect, it } from "vitest";
import { readTrialBalance } from "@/lib/practice/review/trialBalance";
import { detectLedgerFile } from "@/lib/practice/gst/ledgers";
import { signedDrCr } from "@/lib/practice/review/tallyTrialBalance";

// A Tally Trial Balance as exported: one Particulars column, amounts with Dr/Cr only in the number format, groups and ledgers in one column.
const TB: string[][] = [
  ["Shira Diamonds Pvt Ltd"], ["Trial Balance"], ["1-Apr-2025 to 31-Mar-2026"], [""],
  ["Particulars", "Opening Balance", "Transactions", "", "Closing Balance"],
  ["", "", "Debit", "Credit", ""],
  ["Capital Account", "50,00,000.00 Cr", "", "", "50,00,000.00 Cr"],
  ["Share Capital", "50,00,000.00 Cr", "", "", "50,00,000.00 Cr"],
  ["Current Assets", "9,00,000.00 Dr", "20,00,000.00", "15,00,000.00", "14,00,000.00 Dr"],
  ["Bank Accounts", "4,00,000.00 Dr", "12,00,000.00", "10,00,000.00", "6,00,000.00 Dr"],
  ["Union Bank CA 0001", "1,00,000.00 Dr", "7,00,000.00", "6,00,000.00", "2,00,000.00 Dr"],
  ["Union Bank CC 0007", "3,00,000.00 Dr", "5,00,000.00", "4,00,000.00", "4,00,000.00 Dr"],
  ["Sundry Debtors", "5,00,000.00 Dr", "8,00,000.00", "5,00,000.00", "8,00,000.00 Dr"],
  ["Mehta Gems", "5,00,000.00 Dr", "8,00,000.00", "5,00,000.00", "8,00,000.00 Dr"],
  ["Sales Accounts", "", "", "30,00,000.00", "30,00,000.00 Cr"],
  ["3% Sales", "", "", "30,00,000.00", "30,00,000.00 Cr"],
  ["Cash", "36,00,000.00 Dr", "", "", "36,00,000.00 Dr"],
  ["Grand Total", "", "", "", ""],
];

describe("the Trial Balance as Tally exports it", () => {
  it("reads Dr and Cr from the amounts, and groups from their totals", () => {
    const tb = readTrialBalance(TB);
    const by = Object.fromEntries(tb.ledgers.map((l) => [l.name, l]));
    expect(tb.ledgers.map((l) => l.name)).toEqual(["Share Capital", "Union Bank CA 0001", "Union Bank CC 0007", "Mehta Gems", "3% Sales", "Cash"]);
    expect(by["Share Capital"]).toMatchObject({ opening: -5000000, closing: -5000000, group: "Capital Account" });
    expect(by["Union Bank CC 0007"]).toMatchObject({ opening: 300000, closing: 400000, group: "Bank Accounts", primary: "Current Assets" });
    expect(by["3% Sales"]).toMatchObject({ closing: -3000000, movementCr: 3000000 });
    // A ledger that sits at the top level with no group of its own is a ledger, not a group.
    expect(by["Cash"]!.closing).toBe(3600000);
  });
  it("is recognised as a Trial Balance, not a Day Book", () => {
    expect(detectLedgerFile([{ name: "Trial Balance", rows: TB }]).map((d) => d.kind)).toEqual(["trial_balance"]);
  });
  it("reads a closing-only export (Debit and Credit columns)", () => {
    const rows = [["Trial Balance"], ["Particulars", "Debit", "Credit"], ["Sundry Debtors", "500.00", ""], ["Mehta Gems", "500.00", ""], ["Capital Account", "", "500.00"], ["Owner", "", "500.00"]];
    const tb = readTrialBalance(rows);
    expect(tb.ledgers.map((l) => [l.name, l.closing])).toEqual([["Mehta Gems", 500], ["Owner", -500]]);
  });
  it("signs Dr and Cr from the text", () => {
    expect(signedDrCr("1,25,000.00 Dr")).toBe(125000);
    expect(signedDrCr("1,25,000.00 Cr")).toBe(-125000);
    expect(signedDrCr("(500.00)")).toBe(-500);
    expect(signedDrCr("-")).toBeNull();
  });
});

describe("other layouts the Tally export comes in", () => {
  const ledgerNames = (rows: string[][]) => readTrialBalance(rows).ledgers.map((l) => [l.name, l.closing]);
  it("numeric cells with the sign in the value (credit negative), headings over three rows", () => {
    const rows = [["Co"], ["Trial Balance"], ["Particulars", "Closing Balance"], ["", "Debit", "Credit"], ["Current Assets", "500", ""], ["Cash", "500", ""], ["Capital Account", "", "500"], ["Owner", "", "500"]];
    expect(ledgerNames(rows)).toEqual([["Cash", 500], ["Owner", -500]]);
  });
  it("Dr and Cr as column headings, amounts unsigned", () => {
    const rows = [["Trial Balance"], ["Particulars", "Dr", "Cr"], ["Sundry Debtors", "900.00", ""], ["Mehta", "900.00", ""], ["Sundry Creditors", "", "900.00"], ["Gems Ltd", "", "900.00"]];
    expect(ledgerNames(rows)).toEqual([["Mehta", 900], ["Gems Ltd", -900]]);
  });
  it("no usable headings: two amount columns are closing debit and credit", () => {
    const rows = [["Trial Balance"], ["Particulars", "", ""], ["Cash-in-Hand", "300", ""], ["Cash", "300", ""], ["Capital Account", "", "300"], ["Owner", "", "300"]];
    expect(ledgerNames(rows)).toEqual([["Cash", 300], ["Owner", -300]]);
  });
  it("four headingless amount columns are opening, debit, credit and closing", () => {
    const rows = [["Trial Balance"], ["Particulars", "", "", "", ""], ["Bank Accounts", "100 Dr", "50", "30", "120 Dr"], ["HDFC", "100 Dr", "50", "30", "120 Dr"], ["Bank OD A/c", "40 Cr", "0", "10", "50 Cr"], ["SBI OD", "40 Cr", "0", "10", "50 Cr"]];
    const tb = readTrialBalance(rows);
    expect(tb.ledgers.map((l) => [l.name, l.opening, l.closing])).toEqual([["HDFC", 100, 120], ["SBI OD", -40, -50]]);
  });
});

describe("a heading that names only Opening Balance (D-051)", () => {
  // The title "Opening Balance" sits over the first amount column; the three columns to its right have no title at all.
  const ONE_TITLE: string[][] = [
    ["Client AY"], ["Trial Balance"], [""],
    ["Particulars", "Opening Balance", "", "", ""],
    ["Capital Account", "41,14,475.60 Cr", "0.00", "9,98,887.10", "51,13,362.70 Cr"],
    ["Cash-in-hand", "10,000.00 Dr", "5,000.00", "3,000.00", "12,000.00 Dr"],
    ["Sundry Debtors", "4,00,000.00 Dr", "9,00,000.00", "1,00,000.00", "12,00,000.00 Dr"],
  ];
  it("takes movement and closing from the numbers, so closing is not the opening", () => {
    const tb = readTrialBalance(ONE_TITLE);
    const cap = tb.ledgers.find((l) => l.name === "Capital Account")!;
    expect(cap.opening).toBe(-4114475.6);
    expect(cap.closing).toBe(-5113362.7);
    expect(tb.ledgers.find((l) => l.name === "Cash-in-hand")!.closing).toBe(12000);
    expect(tb.closingStated).toBe(true);
    expect(tb.notes.join(" ")).toMatch(/names only "Opening Balance"/);
  });
  it("leaves a fully titled Trial Balance alone", () => {
    const tb = readTrialBalance(TB);
    expect(tb.notes.join(" ")).not.toMatch(/names only/);
  });
});
