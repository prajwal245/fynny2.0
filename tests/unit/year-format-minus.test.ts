import { describe, expect, it } from "vitest";
import { salesVsGstr1 } from "@/lib/practice/review/yearChecks";

describe("one minus sign, and the direction in words (D-062)", () => {
  it("never prints a double minus or a negative amount after 'higher by'", () => {
    const v = [{ date: "2025-04-10", type: "Sales", no: "1", narration: "", row: 1, legs: [{ ledger: "Debtor", debit: 1000, credit: 0 }, { ledger: "Sales", debit: 0, credit: 1000 }] }];
    const g = [{ month: "2025-04", taxable: 2213.16, tax: 0 }];
    const check = salesVsGstr1(v as never, g, [{ name: "Sales", group: "Sales Accounts" }]);
    const text = check.rows.map((r) => r.detail).join(" ") + check.summary;
    expect(text).not.toMatch(/−−|--/);
    expect(text).not.toMatch(/higher by −/);
    expect(text).toMatch(/GSTR-1 higher by ₹1,213\.16/);
  });
});
