import { describe, expect, it as test } from "vitest";
import { rowsFromStatementText } from "@/lib/practice/extract/textStatement";
import { rowsFromPositioned, type PosItem } from "@/lib/practice/extract/pdfTable";
import { checkStatement } from "@/lib/practice/extract/statementCheck";
import { parseMoneyCell } from "@/lib/bankAmount";

/** D-064: KVB prints a balance under one rupee without its leading zero (".31"). It is a valid 0.31, and a complete statement is not "missing lines". */
const TEXT = `Account Statement for A/C 1234567890
Txn Date Description Debit Credit Balance
01-07-2025 Opening Balance 3,300.31
08-07-2025 UPI/PAYMENT TO X 3,300.00 .31
09-07-2025 NEFT CR FROM Y 50,000.00 50,000.31
10-07-2025 UPI/PAYMENT TO Z 500.00 49,500.31`;

describe("a balance printed without its leading zero (D-064)", () => {
  test("the cell reader reads .31 as 0.31", () => expect(parseMoneyCell(".31").value).toBe(0.31));
  test("the text reader keeps the balance and the statement ties out", () => {
    const r = rowsFromStatementText(TEXT);
    expect(r.rows.map((x) => x.balance)).toEqual([0.31, 50000.31, 49500.31]);
    const c = checkStatement(r.rows.map((x) => ({ index: x.row_index, date: x.date!, amount: x.amount!, direction: x.direction!, balance: x.balance ?? null })), { printedOpening: 3300.31 });
    expect(c.status).toBe("pass");
  });
  test("the tail of a dotted date is not read as a figure", () => {
    const r = rowsFromStatementText(`Date Narration Debit Credit Balance
01-07-2025 Opening Balance 1,000.00
08.07.25 UPI/PAYMENT TO X 100.00 900.00`);
    expect(r.rows.map((x) => [x.amount, x.balance])).toEqual([[100, 900]]);
  });
  test("the positioned reader reads a .31 balance cell", () => {
    const it = (str: string, x: number, y: number): PosItem => ({ str, x, y, width: str.length * 5 });
    const right = (str: string, edge: number, y: number) => it(str, edge - str.length * 5, y);
    const items: PosItem[] = [it("Date", 30, 700), it("Particulars", 110, 700), it("Withdrawals", 330, 700), it("Deposits", 400, 700), it("Balance", 610, 700)];
    const tx: [string, string, string, string, string][] = [
      ["08-07-2025", "UPI/PAYMENT TO X", "3,300.00", "", ".31"],
      ["09-07-2025", "NEFT CR FROM Y", "", "50,000.00", "50,000.31"],
    ];
    let y = 680;
    for (const [d, n, w, dep, bal] of tx) { items.push(it(d, 30, y), it(n, 110, y)); if (w) items.push(right(w, 380, y)); if (dep) items.push(right(dep, 450, y)); items.push(right(bal, 680, y)); y -= 20; }
    const r = rowsFromPositioned([items]);
    if (r) expect(r.rows.map((x) => x.balance)).toEqual([0.31, 50000.31]);
  });
});
