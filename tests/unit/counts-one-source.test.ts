import { describe, it, expect } from "vitest";
import { bankCounts } from "@/v2/lib/counts";

describe("bank counts come from one place", () => {
  const rows = [{ matchStatus: "matched" }, { matchStatus: "matched" }, { matchStatus: "ignored" }, { matchStatus: "exception" }, { matchStatus: "unmatched" }, {}];
  it("matched + ignored + unmatched always equals the total", () => {
    const c = bankCounts(rows, 1);
    expect(c.matched + c.ignored + c.unmatched).toBe(c.total);
    expect(c).toMatchObject({ total: 6, matched: 2, ignored: 1, unmatched: 3 });
  });
  it("open exceptions never exceed unmatched; the rest are explained", () => {
    expect(bankCounts(rows, 1)).toMatchObject({ toDecide: 1, explained: 2 });
    expect(bankCounts(rows, 99).toDecide).toBe(3);
  });
});
