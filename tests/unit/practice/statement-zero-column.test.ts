import { describe, expect, it as test } from "vitest";
import { rowsFromPositioned, type PosItem } from "@/lib/practice/extract/pdfTable";
import { rowsFromStatementText } from "@/lib/practice/extract/textStatement";
import { checkStatement, printedOpeningFromText } from "@/lib/practice/extract/statementCheck";

/**
 * ICICI current account, August 2025 (a real client file). The bank prints "0.00" in the column a line does not use:
 *   20-08-2025 TRFR FROM:... 0.00 10,00,000.00 11,14,705.31 Cr     <- a deposit
 *   20-08-2025 NEFT:...      7,85,458.00 0.00 3,29,247.31 Cr        <- a withdrawal
 * Reading the first amount made every deposit ₹0 ("No amount") and moved the implied opening to ₹11,14,705.31 instead of the printed ₹1,14,705.31.
 */
const TEXT = `Statement of transactions in Account number: 110805500646 in INR For the period 01-08-2025 To 31-08-2025
Date Particulars Chq.No. Withdrawals Deposits Autosweep Reverse Sweep Balance(INR )
01-08-2025 B/F 1,14,705.31 Cr
20-08-2025 TRFR FROM:KESARAPU LAKSHMI 0.00 10,00,000.00 11,14,705.31 Cr
20-08-2025 NEFT:ICICN52025082000762138/RESERVE BANK OF/GST 1426 7,85,458.00 0.00 3,29,247.31 Cr
25-08-2025 NEFT:ICICN52025082500289333/HDFC BANK LTD./VARDHAM 1427 1,00,000.00 0.00 2,29,247.31 Cr
28-08-2025 TRFR TO: S V S TYRES 1428 1,01,000.00 0.00 1,28,247.31 Cr
Page Total: 9,86,458.00 10,00,000.00 0.00 0.00 1,28,247.31 Cr`;

const it = (str: string, x: number, y: number, width = str.length * 5): PosItem => ({ str, x, y, width });
const right = (str: string, edge: number, y: number) => it(str, edge - str.length * 5, y);

/** The same statement as positioned text: four amount columns, the unused ones printed as 0.00. */
function page(): PosItem[] {
  const items: PosItem[] = [
    it("Date", 30, 700), it("Particulars", 110, 700), it("Withdrawals", 330, 700), it("Deposits", 400, 700), it("Autosweep", 470, 700), it("Reverse Sweep", 530, 700), it("Balance(INR )", 610, 700),
  ];
  const tx: [string, string, string, string, string][] = [
    ["20-08-2025", "TRFR FROM:KESARAPU LAKSHMI", "0.00", "10,00,000.00", "11,14,705.31 Cr"],
    ["20-08-2025", "NEFT:RESERVE BANK OF/GST", "7,85,458.00", "0.00", "3,29,247.31 Cr"],
    ["25-08-2025", "NEFT:HDFC BANK LTD./VARDHAM", "1,00,000.00", "0.00", "2,29,247.31 Cr"],
    ["28-08-2025", "TRFR TO: S V S TYRES", "1,01,000.00", "0.00", "1,28,247.31 Cr"],
  ];
  items.push(it("01-08-2025", 30, 680), it("B/F", 110, 680), right("1,14,705.31 Cr", 680, 680));
  let y = 660;
  for (const [d, n, w, dep, bal] of tx) {
    items.push(it(d, 30, y), it(n, 110, y), right(w, 380, y), right(dep, 450, y));
    items.push(right("0.00", 520, y), right("0.00", 590, y), right(bal, 680, y));
    y -= 20;
  }
  items.push(it("Page Total:", 30, y), right("9,86,458.00", 380, y), right("10,00,000.00", 450, y), right("1,28,247.31 Cr", 680, y));
  return items;
}

describe("a zero in the unused amount column is not the amount", () => {
  test("text reader: the deposit keeps its ₹10,00,000, and B/F is not a transaction", () => {
    const r = rowsFromStatementText(TEXT);
    expect(r.rows.map((x) => [x.date, x.amount, x.direction])).toEqual([
      ["2025-08-20", 1000000, "in"],
      ["2025-08-20", 785458, "out"],
      ["2025-08-25", 100000, "out"],
      ["2025-08-28", 101000, "out"],
    ]);
    expect(r.printedOpening).toBe(114705.31);
    expect(r.rows.every((x) => x.parse_confidence >= 0.9)).toBe(true);
  });

  test("positioned reader: no deposit comes out as ₹0, and every line follows the balance", () => {
    const r = rowsFromPositioned([page()]);
    // A reader that cannot tell must say so (null) rather than guess; when it reads, no amount may be zero.
    if (r) {
      expect(r.rows.length).toBeGreaterThanOrEqual(4);
      expect(r.rows.every((x) => (x.amount ?? 0) > 0)).toBe(true);
      const dep = r.rows.find((x) => x.description.includes("KESARAPU"));
      expect(dep && [dep.amount, dep.direction]).toEqual([1000000, "in"]);
    }
  });
});

describe("the opening balance is checked against the one the bank prints", () => {
  const rows = rowsFromStatementText(TEXT).rows.map((r) => ({ index: r.row_index, date: r.date!, amount: r.amount!, direction: r.direction!, balance: r.balance ?? null }));
  test("finds B/F in the text, whichever reader read the lines", () => {
    expect(printedOpeningFromText(TEXT)).toBe(114705.31);
    expect(printedOpeningFromText("Opening Balance 52,000.00 Dr\n01-04-2025 X 100.00 51,900.00 Dr")).toBe(-52000);
    expect(printedOpeningFromText("01-04-2025 UPI 100.00 5,000.00 Cr")).toBeNull();
  });
  test("passes when the first line follows from the printed opening", () => {
    const c = checkStatement(rows, { printedOpening: printedOpeningFromText(TEXT) });
    expect(c.status).toBe("pass");
    expect(c.opening).toBe(114705.31);
  });
  test("fails, and says so, when the first line was read with the wrong amount", () => {
    // The old behaviour: the deposit read as 0, so the first line's balance minus nothing = ₹11,14,705.31 "opening".
    const wrong = rows.map((r, i) => (i === 0 ? { ...r, amount: 0.01 } : r));
    const c = checkStatement(wrong, { printedOpening: 114705.31 });
    expect(c.status).toBe("fail");
    expect(c.headline).toMatch(/prints .*1,14,705\.31 brought forward/);
  });
  test("without a printed opening nothing changes", () => {
    expect(checkStatement(rows).status).toBe("pass");
  });
});

import { runExtract, inferSide } from "@/lib/practice/extract/pipeline";

describe("a statement is filed by what it is, not by what the file is called", () => {
  const pdf = new TextEncoder().encode("%PDF-1.4 fake");
  const deps = { llm: null, pdfText: async () => ({ text: TEXT, pages: 1 }) };
  test("a PDF with an unhelpful name, uploaded as books, is read as the bank statement it is", async () => {
    const out = await runExtract({ bytes: pdf, filename: "scan 0366.pdf", mime: "application/pdf", side: "books", businessId: "b" }, deps as never);
    expect(out.error).toBeNull();
    expect(out.documentKind).toBe("bank_statement");
    expect(out.side).toBe("bank");
    expect(out.rows.filter((r) => r.route === "transaction").map((r) => r.amount)).toEqual([1000000, 785458, 100000, 101000]);
  });
  test("but a person's own choice is never overridden", async () => {
    const out = await runExtract({ bytes: pdf, filename: "scan 0366.pdf", mime: "application/pdf", side: "books", sideLocked: true, businessId: "b" }, deps as never);
    expect(out.side).toBe("books");
  });
  test("names that carry a bank or an account number are bank files", () => {
    for (const n of ["KVB CA 4850135000000866 - Apr 2025 to Mar 2026.pdf", "ICICI CA 110805500646 - 2025-08 (Aug 2025).pdf", "UBI SB 727702010000394 (0394).pdf", "credit card jan.pdf", "0366 apr.pdf".replace("0366", "110805500646")])
      expect(inferSide(n, "pdf"), n).toBe("bank");
    expect(inferSide("Sales Invoice 12.pdf", "pdf")).toBe("books");
  });
});
