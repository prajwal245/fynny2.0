import { describe, expect, it } from "vitest";
import { runExtract } from "@/lib/practice/extract/pipeline";
import { rowsFromPositioned, type PosItem } from "@/lib/practice/extract/pdfTable";
import { checkStatement } from "@/lib/practice/extract/statementCheck";

const csv = (text: string) => runExtract({ bytes: new TextEncoder().encode(text), filename: "statement.csv", mime: "text/csv", side: "bank", businessId: "b1" }, { llm: null, ocr: null });

describe("one unsigned amount column and a running balance (D-068)", () => {
  it("each line's direction is taken from the change in the balance, with no assumption", async () => {
    const o = await csv(`Date,Description,Amount,Balance
01/04/2025,OPENING BALANCE,,10000.00
02/04/2025,NEFT FROM ABC TRADERS,5000.00,15000.00
03/04/2025,UPI TO XYZ STORES,2000.00,13000.00
04/04/2025,CHEQUE 000123 PAID,3000.00,10000.00
05/04/2025,CASH DEPOSIT,1000.00,11000.00`);
    expect(o.rows.map((r) => r.direction)).toEqual(["in", "out", "out", "in"]);
    expect(o.rows.every((r) => r.route === "transaction")).toBe(true);
    const c = checkStatement(o.rows.map((r) => ({ index: r.row_index, date: r.date!, amount: r.amount!, direction: r.direction!, balance: r.balance ?? null })), {});
    expect(c.status).not.toBe("fail");
    expect(c.closing).toBe(11000);
  });
  it("with no opening line the first line stays assumed and flagged, the rest follow from the balance", async () => {
    const o = await csv(`Date,Description,Amount,Balance
02/04/2025,NEFT FROM ABC TRADERS,5000.00,15000.00
03/04/2025,UPI TO XYZ STORES,2000.00,13000.00
04/04/2025,CHEQUE 000123 PAID,3000.00,10000.00`);
    expect(o.rows[0]!.route).toBe("review");
    expect(o.rows.slice(1).map((r) => r.direction)).toEqual(["out", "out"]);
  });
  it("a line whose amount does not equal the balance change keeps its flag", async () => {
    const o = await csv(`Date,Description,Amount,Balance
01/04/2025,OPENING BALANCE,,10000.00
02/04/2025,NEFT FROM ABC TRADERS,5000.00,15000.00
03/04/2025,UPI TO XYZ STORES,2000.00,12000.00`);
    expect(o.rows[1]!.route).toBe("review");
  });
  it("when the only breaks are lines of assumed direction, the headline says so and does not say lines are missing", () => {
    const c = checkStatement([
      { index: 1, date: "2025-04-02", amount: 5000, direction: "in", balance: 15000 },
      { index: 2, date: "2025-04-03", amount: 2000, direction: "in", balance: 13000, flagged: "Statement has one unsigned amount column; money in/out was assumed" },
    ], {});
    expect(c.status).toBe("fail");
    expect(c.headline).toMatch(/Money in or out is not known/);
    expect(c.headline).not.toMatch(/missing from/);
  });
});

describe("a balance printed as .31 in a left-aligned statement (D-064, real KVB layout)", () => {
  const it2 = (str: string, x: number, y: number): PosItem => ({ str, x, y, width: str.length * 5.2 });
  it("is read as 0.31 and the row keeps its balance", () => {
    const items: PosItem[] = [it2("Date", 43, 700), it2("Particulars", 165, 700), it2("Debit", 380, 700), it2("Credit", 440, 700), it2("Balance", 500, 700)];
    const tx: [string, string, string, string, string][] = [
      ["07-JUL-2025", "UPI-DR-1111", "6,500.00", "0.00", "3,300.31"],
      ["08-JUL-2025", "UPI-DR-2222", "3,300.00", "0.00", ".31"],
      ["09-JUL-2025", "NEFT CR-3333", "0.00", "50,000.00", "50,000.31"],
      ["10-JUL-2025", "UPI-DR-4444", "3,000.00", "0.00", "47,000.31"],
    ];
    let y = 680;
    for (const [d, n, dr, cr, bal] of tx) { items.push(it2(d, 43, y), it2(n, 165, y), it2(dr, 380, y), it2(cr, 440, y), it2(bal, 500, y)); y -= 20; }
    const r = rowsFromPositioned([items]);
    expect(r).not.toBeNull();
    expect(r!.rows.map((x) => x.balance)).toEqual([3300.31, 0.31, 50000.31, 47000.31]);
  });
});
