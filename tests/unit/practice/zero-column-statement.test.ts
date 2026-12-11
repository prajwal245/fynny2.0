/**
 * DP wider test, items 1, 3 and 6: a bank that prints both a Withdrawals and a Deposits column fills the idle one with 0.00
 * ("0.00 Dr 10,00,000.00 Cr"). The 0.00 is no amount. The B/F line is the opening balance, not a transaction. A statement that
 * starts from a different figure than its own B/F must not pass.
 */
import { describe, expect, it as test } from "vitest";
import { rowsFromPositioned, type PosItem } from "@/lib/practice/extract/pdfTable";
import { rowsFromStatementText } from "@/lib/practice/extract/textStatement";
import { checkStatement, printedBalances, tieToPrinted } from "@/lib/practice/extract/statementCheck";

const it = (str: string, x: number, y: number, width = str.length * 5): PosItem => ({ str, x, y, width });
const right = (str: string, edge: number, y: number) => it(str, edge - str.length * 5, y);

const TEXT = `Date  Particulars  Chq.No.  Withdrawals  Deposits  Autosweep  Reverse Sweep  Balance(INR )
01-08-2025  B/F  1,14,705.31 Cr
20-08-2025  TRFR FROM:KESARAPU LAKSHMI  0.00 Dr  10,00,000.00 Cr  11,14,705.31 Cr
20-08-2025  NEFT:ICICN52025082000762138/RESERVE BANK OF/GST  1426  7,85,458.00 Dr  0.00 Cr  3,29,247.31 Cr
25-08-2025  NEFT:ICICN52025082500289333/HDFC BANK LTD./VARDHAM  1427  1,00,000.00 Dr  0.00 Cr  2,29,247.31 Cr
28-08-2025  TRFR TO: S V S TYRES  1428  1,01,000.00 Dr  0.00 Cr  1,28,247.31 Cr
Page Total:  9,86,458.00 Dr  10,00,000.00 Cr  0.00  0.00  1,28,247.31 Cr`;

describe("a Withdrawals and a Deposits column that both print a figure", () => {
  test("text reader: the non-zero figure is the amount, in both directions", () => {
    const { rows } = rowsFromStatementText(TEXT);
    expect(rows.map((r) => [r.amount, r.direction])).toEqual([
      [1000000, "in"],
      [785458, "out"],
      [100000, "out"],
      [101000, "out"],
    ]);
    expect(rows.every((r) => r.parse_confidence >= 0.9)).toBe(true);
  });

  test("the B/F line is the opening balance, not a transaction", () => {
    const { rows } = rowsFromStatementText(TEXT);
    expect(rows.some((r) => r.amount === 114705.31)).toBe(false);
    expect(printedBalances(TEXT).opening).toBe(114705.31);
  });

  test("positioned reader: 0.00 in the idle column is not the amount", () => {
    const items: PosItem[] = [it("Date", 34, 600), it("Particulars", 120, 600), it("Withdrawals", 380, 600), it("Deposits", 450, 600), it("Balance(INR )", 540, 600)];
    const lines: [string, string, string, string, string][] = [
      ["20-08-2025", "TRFR FROM KESARAPU", "0.00", "10,00,000.00", "11,14,705.31"],
      ["20-08-2025", "NEFT GST", "7,85,458.00", "0.00", "3,29,247.31"],
      ["25-08-2025", "NEFT VARDHAM", "1,00,000.00", "0.00", "2,29,247.31"],
      ["28-08-2025", "TRFR TO TYRES", "1,01,000.00", "0.00", "1,28,247.31"],
    ];
    let y = 580;
    for (const [d, n, w, dep, bal] of lines) {
      items.push(it(d, 34, y), it(n, 120, y), right(w, 420, y), right(dep, 500, y), right(bal, 600, y));
      y -= 17;
    }
    const got = rowsFromPositioned([items]);
    expect(got).not.toBeNull();
    expect(got!.rows.map((r) => [r.amount, r.direction])).toEqual([
      [1000000, "in"],
      [785458, "out"],
      [100000, "out"],
      [101000, "out"],
    ]);
  });
});

describe("a statement is anchored to its own printed opening balance", () => {
  const row = (index: number, date: string, amount: number, direction: "in" | "out", balance: number) => ({ index, date, amount, direction, balance });
  test("a deposit dropped from the top is a failure, never 'Passed'", () => {
    // The deposit of 10,00,000 was lost, so the lines imply an opening of 11,14,705.31 while the statement says 1,14,705.31.
    const check = checkStatement([
      row(0, "2025-08-20", 785458, "out", 329247.31),
      row(1, "2025-08-25", 100000, "out", 229247.31),
      row(2, "2025-08-28", 101000, "out", 128247.31),
    ]);
    expect(check.status).toBe("pass"); // the chain alone cannot see it
    const tie = tieToPrinted(check, TEXT);
    expect(tie.ok).toBe(false);
    expect(tie.failure).toMatch(/opens at ₹?1,14,705\.31.*start from ₹?11,14,705\.31/);
  });
  test("all lines read: the opening ties", () => {
    const check = checkStatement([
      row(0, "2025-08-20", 1000000, "in", 1114705.31),
      row(1, "2025-08-20", 785458, "out", 329247.31),
      row(2, "2025-08-25", 100000, "out", 229247.31),
      row(3, "2025-08-28", 101000, "out", 128247.31),
    ]);
    const tie = tieToPrinted(check, TEXT);
    expect(tie.ok).toBe(true);
    expect(tie.failure).toBeNull();
  });
  test("a bank that prints no opening gets no check", () => {
    const check = checkStatement([row(0, "2025-08-20", 5, "in", 10), row(1, "2025-08-21", 5, "in", 15)]);
    expect(tieToPrinted(check, "nothing here").ok).toBeNull();
  });
});
