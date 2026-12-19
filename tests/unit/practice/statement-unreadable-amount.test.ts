import { describe, expect, it } from "vitest";
import { rowsFromTable } from "@/lib/practice/extract/table";
import { scoreRow } from "@/lib/practice/extract/classify";

/** D-039 and D-041: a dated line whose amount is words ("abc", "n/a") is sent to review, never dropped; a blank or a dash is a real nil. */
const head = [["Date", "Narration", "Debit", "Credit", "Balance"]];
const read = (...rows: string[][]) => rowsFromTable([...head, ...rows], "bank")!;

describe("an unreadable amount is not dropped", () => {
  it("keeps the line, with no amount, a low confidence and the reason", () => {
    const r = read(["01/04/2025", "UPI TO X", "100.00", "", "900.00"], ["02/04/2025", "ODD ROW", "abc", "", "900.00"], ["03/04/2025", "UPI TO Y", "50.00", "", "850.00"]);
    expect(r.map((x) => x.amount)).toEqual([100, null, 50]);
    const bad = r[1]!;
    expect(bad.parse_confidence).toBeLessThan(0.5);
    expect(bad.parse_issues.join(" ")).toMatch(/Amount "abc" could not be read/);
  });
  it("n/a is unreadable too", () => {
    const r = read(["02/04/2025", "ODD ROW", "n/a", "", "900.00"]);
    expect(r).toHaveLength(1);
    expect(r[0]!.amount).toBeNull();
  });
  it("a blank, a dash or a zero is a nil line, not a question", () => {
    const r = read(["02/04/2025", "NIL ROW", "-", "", "900.00"], ["03/04/2025", "ZERO ROW", "0.00", "", "900.00"], ["04/04/2025", "BLANK", "", "", "900.00"]);
    expect(r).toHaveLength(0);
  });
  it("and the scored row is routed to review with the reason, not to the lines read", () => {
    const row = read(["02/04/2025", "ODD ROW", "abc", "", "900.00"])[0]!;
    const scored = scoreRow(row, undefined);
    expect(scored.route).toBe("review");
    expect(scored.reason).toMatch(/could not be read/);
  });
});
