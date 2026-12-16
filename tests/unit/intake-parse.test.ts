import { describe, expect, it } from "vitest";
import { splitDelimited, readDate, readMoney, findUnreadableCells } from "@/lib/intakeParse";
import { normaliseAmountDetailed } from "@/lib/bankAmount";

describe("quote-aware line split (D-038)", () => {
  it("keeps a comma that sits inside quotes in one cell", () => {
    expect(splitDelimited('02/04/2025,"NEFT, ABC TRADERS, PUNE",5000.00,', ",")).toEqual([
      "02/04/2025", "NEFT, ABC TRADERS, PUNE", "5000.00", "",
    ]);
  });
  it("reads a doubled quote as one quote", () => {
    expect(splitDelimited('a,"he said ""hi""",b', ",")).toEqual(["a", 'he said "hi"', "b"]);
  });
  it("splits on tabs and pipes the same way", () => {
    expect(splitDelimited('x|"y|z"|w', "|")).toEqual(["x", "y|z", "w"]);
  });
});

describe("dates are day-first and never invented (D-036, D-037)", () => {
  it("05/04/2025 is 5 April, not 4 May, and does not move a day", () => {
    expect(readDate("05/04/2025")).toBe("2025-04-05");
    expect(readDate("5-4-25")).toBe("2025-04-05");
  });
  it("an unreadable date is null, not today", () => {
    expect(readDate("")).toBeNull();
    expect(readDate("not a date")).toBeNull();
    expect(readDate("31/02/2025")).toBeNull();
  });
});

describe("amounts are read or refused, never 0 (D-039)", () => {
  it("reads Dr/Cr, brackets and rupee grouping", () => {
    expect(readMoney("1,00,000.00 Dr").value).toBe(-100000);
    expect(readMoney("(5,000.00)").value).toBe(-5000);
    expect(readMoney("₹ 2,50,000.50").value).toBe(250000.5);
  });
  it("text that is not an amount is an error", () => {
    expect(readMoney("TBD 12 lakh").ok).toBe(false);
    expect(readMoney("").ok).toBe(true);
  });
  it("lists every row that cannot be posted", () => {
    const problems = findUnreadableCells([
      { date: "02/04/2025", amount: 100 },
      { date: "", amount: "abc 5" },
    ]);
    expect(problems.map((p) => `${p.row}:${p.field}`)).toEqual(["2:date", "2:amount"]);
  });
});

describe("a guess in the bank amount reader is flagged (D-040, D-041)", () => {
  it("both debit and credit filled: flagged, not silently resolved", () => {
    expect(normaliseAmountDetailed(undefined, undefined, "1,000.00", "50,000.00").issue).toBe("both_sides");
  });
  it("an unsigned amount with no type column is flagged as assumed credit", () => {
    expect(normaliseAmountDetailed("500.00").issue).toBe("unsigned_assumed_credit");
  });
  it("an unreadable amount is flagged, not read as money out", () => {
    const r = normaliseAmountDetailed("see note 7", "DR");
    expect(r.issue).toBe("unreadable");
    expect(r.value).toBe(0);
  });
  it("a clean row has no flag", () => {
    expect(normaliseAmountDetailed("500.00", "DR").issue).toBeUndefined();
    expect(normaliseAmountDetailed(undefined, undefined, "500.00", "").issue).toBeUndefined();
  });
});
