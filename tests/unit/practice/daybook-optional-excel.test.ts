import { describe, expect, it } from "vitest";
import { rowsFromTable } from "@/lib/practice/extract/table";

/**
 * D-066: a Day Book exported from Tally to Excel marks a voucher that does not post as "(Optional) 4" in the Vch No. column. It is not
 * posted to any ledger, so it is never a book entry for bank reconciliation, whatever its amount.
 */
const head = [["Test Company"], ["Day Book"], ["1-Apr-25 to 30-Apr-25"], ["Date", "Particulars", "Vch Type", "Vch No.", "Debit", "Credit"]];
const day = (rowsAfter: string[][]) => rowsFromTable([...head, ...rowsAfter], "books");

describe("an Optional voucher in a Tally Day Book (D-066)", () => {
  const rows = [
    ["08-04-2025", "Rao Steels", "Payment", "3", "3,000.00", ""],
    ["", "Test Bank", "", "", "", "3,000.00"],
    ["09-04-2025", "Mehta Traders", "Payment", "(Optional) 4", "3,000.00", ""],
    ["", "Test Bank", "", "", "", "3,000.00"],
    ["10-04-2025", "Rao Steels", "Payment", "5", "2,000.00", ""],
    ["", "Test Bank", "", "", "", "2,000.00"],
  ];
  it("is not read as a book entry; the others are", () => {
    const r = day(rows)!;
    const lines = r.filter((x) => x.amount);
    expect(lines.map((x) => x.amount)).toEqual([3000, 2000]);
    expect(lines.some((x) => /optional/i.test(`${x.description} ${x.reference ?? ""}`))).toBe(false);
  });
  it("a Memorandum or Cancelled marker is treated the same way", () => {
    for (const mark of ["(Memorandum) 7", "*(Cancelled)* 8", "Cancelled"]) {
      const r = day([["08-04-2025", "Rao Steels", "Payment", mark, "3,000.00", ""], ["", "Test Bank", "", "", "", "3,000.00"], ["10-04-2025", "Rao Steels", "Payment", "5", "2,000.00", ""], ["", "Test Bank", "", "", "", "2,000.00"]])!;
      expect(r.filter((x) => x.amount).map((x) => x.amount)).toEqual([2000]);
    }
  });
  it("an ordinary voucher number that merely contains the word is not set aside", () => {
    const r = day([["08-04-2025", "Rao Steels", "Payment", "OPT-12/25", "3,000.00", ""], ["", "Test Bank", "", "", "", "3,000.00"]])!;
    expect(r.filter((x) => x.amount).map((x) => x.amount)).toEqual([3000]);
  });
});
