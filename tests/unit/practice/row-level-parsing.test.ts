import { describe, it, expect } from "vitest";
import { rowsFromTable } from "@/lib/practice/extract/table";
import { checkStatement } from "@/lib/practice/extract/statementCheck";

const H = ["Date", "Narration", "Amount", "Balance"];

describe("C4: Cr and Dr suffixes declare their own direction", () => {
  const rows = rowsFromTable([H,
    ["01/04/2026", "NEFT FROM ACME", "85,000.00 Cr", "1,85,000.00"],
    ["02/04/2026", "RENT", "1,234.50 Dr", "1,83,765.50"],
    ["03/04/2026", "REFUND", "(500.00)", "1,83,265.50"],
    ["04/04/2026", "NEFT FROM BETA", "40,250.75 Cr", "2,23,516.25"],
  ])!;
  it("reads Cr as money in and does not call it an assumption", () => {
    expect(rows.map((r) => [r.amount, r.direction])).toEqual([[85000, "in"], [1234.5, "out"], [500, "out"], [40250.75, "in"]]);
    expect(rows.every((r) => r.parse_issues.length === 0)).toBe(true);
  });
  it("a bare number is still flagged as an assumption", () => {
    const r = rowsFromTable([H, ["01/04/2026", "X", "500.00", "500.00"]])!;
    expect(r[0]!.parse_issues.join(" ")).toMatch(/assumed/);
  });
});

describe("C5: Debit and Credit both filled", () => {
  const T = [["Date", "Narration", "Debit", "Credit", "Balance"],
    ["01/04/2026", "OPENING SALARY", "", "10,000.00", "10,000.00"],
    ["02/04/2026", "IMPS REV 99812 RETURNED", "2,500.00", "2,500.00", "10,000.00"],
    ["03/04/2026", "RENT", "1,000.00", "", "9,000.00"]];
  it("is flagged on the line, not silently read as money out", () => {
    const r = rowsFromTable(T)!;
    expect(r[1]!.parse_issues.join(" ")).toMatch(/both filled/);
    expect(r[1]!.parse_confidence).toBeLessThanOrEqual(0.3);
  });
  it("the balance check names that line as the reason", () => {
    const r = rowsFromTable(T)!;
    const c = checkStatement(r.map((x, i) => ({ index: i, date: x.date!, amount: x.amount!, direction: x.direction!, balance: x.balance ?? null, flagged: x.parse_issues.find((p) => /both filled/.test(p)) })));
    expect(c.breaks.length).toBeGreaterThan(0);
    expect(c.breaks[0]!.note).toMatch(/flagged when it was read/);
  });
});

describe("C2: a line with a balance but no date is flagged, not merged", () => {
  it("keeps the narration clean and warns on the line above", () => {
    const r = rowsFromTable([H,
      ["01/04/2026", "NEFT FROM ACME", "1,000.00 Cr", "11,000.00"],
      ["", "SOMETHING ELSE", "", "12,500.00"],
    ])!;
    expect(r).toHaveLength(1);
    expect(r[0]!.description).not.toMatch(/SOMETHING/);
    expect(r[0]!.parse_issues.join(" ")).toMatch(/no date/);
  });
  it("a plain wrapped narration is still joined", () => {
    const r = rowsFromTable([H, ["01/04/2026", "NEFT FROM ACME", "1,000.00 Cr", "11,000.00"], ["", "LTD REF 123", "", ""]])!;
    expect(r[0]!.description).toMatch(/LTD REF 123/);
  });
});

describe("N3: narrations under a sale do not land on the bank line above", () => {
  it("drops continuation lines of non-bank vouchers in a Day Book", () => {
    const T = [
      ["Day Book"],
      ["Date", "Particulars", "Vch Type", "Vch No.", "Debit", "Credit"],
      ["05-Apr-2026", "Rent", "Payment", "7", "25,000.00", ""],
      ["", "HDFC Bank", "", "", "", "25,000.00"],
      ["", "Being rent for April", "", "", "", ""],
      ["06-Apr-2026", "Cash", "Sales", "8", "1,000.00", ""],
      ["", "Sales A/c", "", "", "", "1,000.00"],
      ["", "Being goods sold 2", "", "", "", ""],
      ["", "Being goods sold 3", "", "", "", ""],
    ];
    const r = rowsFromTable(T, "books") ?? [];
    expect(r).toHaveLength(1);
    expect(r[0]!.description).toMatch(/Rent/);
    expect(r[0]!.description).not.toMatch(/goods sold/);
  });
});
