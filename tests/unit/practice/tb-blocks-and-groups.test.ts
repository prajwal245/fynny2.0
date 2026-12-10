import { describe, expect, it } from "vitest";
import { readTrialBalance } from "@/lib/practice/review/trialBalance";
import { dayBookAgainstTrialBalance } from "@/lib/practice/review/yearChecks";

const head = (year: string): string[][] => [["Particulars", "Opening Balance", "Transactions", "", "Closing Balance"], ["", "", "Debit", "Credit", ""]];
const block = (amount: string): string[][] => [
  ...head(""),
  ["Capital Account", `${amount} Cr`, "", "", `${amount} Cr`], ["Share Capital", `${amount} Cr`, "", "", `${amount} Cr`],
  ["Cash", `${amount} Dr`, "", "", `${amount} Dr`],
  ["Grand Total", "", "", "", ""],
];

describe("item 6: a sheet with three Trial Balances one below the other", () => {
  const rows = [["Firm"], ["Trial Balance"], ...block("10,00,000.00"), [""], ["Trial Balance"], ...block("7,00,000.00"), [""], ["Trial Balance"], ...block("4,00,000.00")];
  it("reads the first block only and says so", () => {
    const tb = readTrialBalance(rows);
    expect(tb.blocks).toBe(3);
    expect(tb.ledgers.reduce((n, l) => n + Math.abs(l.closing), 0)).toBe(2_000_000);
    expect(tb.notes.join(" ")).toMatch(/3 Trial Balances one below the other/);
  });
});

describe("item 6: a group-level Trial Balance is not compared ledger by ledger", () => {
  const groups = ["Capital Account", "Current Assets", "Sundry Debtors", "Sundry Creditors", "Sales Accounts", "Purchase Accounts", "Duties & Taxes"];
  const rows = [["Firm"], ["Trial Balance"], ...head(""), ...groups.map((g) => [g, "1,00,000.00 Dr", "", "", "1,00,000.00 Dr"]), ["Grand Total", "", "", "", ""]];
  it("is flagged and asks for the ledger-wise export", () => {
    const tb = readTrialBalance(rows);
    expect(tb.groupLevel).toBe(true);
    expect(tb.notes.join(" ")).toMatch(/ledger-wise Trial Balance/);
    const tie = dayBookAgainstTrialBalance([], tb);
    expect(tie.groupLevel).toBe(true);
    expect(tie.differ).toHaveLength(0);
  });
});

describe("item 10: a collapsed group and the closing stock are not Day Book differences", () => {
  it("names them and does not compare", () => {
    const tb = { ledgers: [
      { name: "Plant and Machinery", group: "Fixed Assets", primary: "Fixed Assets", opening: 0, movement: 500, closing: 500, movementDr: 500, movementCr: 0, row: 1 },
      { name: "Closing Stock", group: "Stock-in-hand", primary: "Stock-in-hand", opening: 0, movement: 900, closing: 900, movementDr: 900, movementCr: 0, row: 2 },
      { name: "Cash", group: "Cash-in-hand", primary: "Cash-in-hand", opening: 0, movement: 100, closing: 100, movementDr: 100, movementCr: 0, row: 3 },
    ], statedOpeningDiff: null, closingStated: true, notes: [] };
    const v = [{ no: "1", date: "2025-04-01", type: "Receipt", party: "", narration: "", row: 1, legs: [{ ledger: "Cash", debit: 100, credit: 0 }, { ledger: "Sales", debit: 0, credit: 100 }] }] as never;
    const tie = dayBookAgainstTrialBalance(v, tb);
    expect(tie.differ).toHaveLength(0);
    expect(tie.notLedgers).toEqual(["Plant and Machinery", "Closing Stock"]);
    expect(tie.agree).toBe(1);
  });
});
