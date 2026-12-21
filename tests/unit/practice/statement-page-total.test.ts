import { describe, expect, it as test } from "vitest";
import { rowsFromPositioned, type PosItem } from "@/lib/practice/extract/pdfTable";
import { rowsFromStatementText } from "@/lib/practice/extract/textStatement";

/**
 * D-063: ICICI current account, April 2025. The last line is a deposit of 48,179.00; the "Page Total" printed below it holds the
 * withdrawals total 9,87,500.00. The deposit was read as money out 9,87,500.00 and the statement was held as incomplete.
 * A total line printed in a statement is never a transaction and never gives the amount of one.
 */
const it = (str: string, x: number, y: number, width = str.length * 5): PosItem => ({ str, x, y, width });
const right = (str: string, edge: number, y: number) => it(str, edge - str.length * 5, y);

function page(): PosItem[] {
  const items: PosItem[] = [
    it("Date", 30, 700), it("Particulars", 110, 700), it("Withdrawals", 330, 700), it("Deposits", 400, 700), it("Balance(INR )", 610, 700),
  ];
  items.push(it("01-04-2025", 30, 680), it("B/F", 110, 680), right("11,61,622.58 Cr", 680, 680));
  const tx: [string, string, string, string, string][] = [
    ["10-04-2025", "NEFT:RENT PAYMENT", "9,00,000.00", "0.00", "2,61,622.58 Cr"],
    ["29-04-2025", "NEFT:ABC TRADERS", "0.00", "48,179.00", "3,09,801.58 Cr"],
  ];
  let y = 660;
  for (const [d, n, w, dep, bal] of tx) {
    items.push(it(d, 30, y), it(n, 110, y), right(w, 380, y), right(dep, 450, y), right(bal, 680, y));
    y -= 20;
  }
  items.push(it("Page Total:", 30, y), right("9,87,500.00", 380, y), right("15,98,594.00", 450, y), right("3,09,801.58 Cr", 680, y));
  return items;
}

describe("a Page Total line is not a transaction (D-063)", () => {
  test("positioned reader: the deposit keeps its own amount and direction", () => {
    const r = rowsFromPositioned([page()]);
    if (r) {
      const last = r.rows.find((x) => x.description.includes("ABC TRADERS"));
      expect(last && [last.amount, last.direction]).toEqual([48179, "in"]);
      expect(r.rows.some((x) => /page total/i.test(x.description))).toBe(false);
    }
  });
  test("text reader: the deposit keeps its own amount, whatever follows it", () => {
    const text = `Statement of transactions in Account number: 110805506566 For the period 01-04-2025 To 30-04-2025
Date Particulars Chq.No. Withdrawals Deposits Balance(INR )
01-04-2025 B/F 11,61,622.58 Cr
10-04-2025 NEFT:RENT PAYMENT 9,00,000.00 0.00 2,61,622.58 Cr
29-04-2025 NEFT:ABC TRADERS 0.00 48,179.00 3,09,801.58 Cr
Page Total: 9,87,500.00 15,98,594.00 3,09,801.58 Cr`;
    const r = rowsFromStatementText(text);
    expect(r.rows.map((x) => [x.date, x.amount, x.direction])).toEqual([["2025-04-10", 900000, "out"], ["2025-04-29", 48179, "in"]]);
  });
});
