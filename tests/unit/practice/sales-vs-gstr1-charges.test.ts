import { describe, it, expect } from "vitest";
import { salesVsGstr1 } from "@/lib/practice/review/yearChecks";

const v = (no: string, date: string, type: string, legs: [string, number, number][]) => ({ no, date, type, party: "", narration: "", row: 1, legs: legs.map(([ledger, debit, credit]) => ({ ledger, debit, credit })) }) as never;

describe("items 3 and 4: sales against GSTR-1", () => {
  // A sale of 1,000 goods + 100 loading, 9% + 9% GST, tax ledgers named only by head and rate.
  const sale = (no: string, date: string) => v(no, date, "Sales", [["Customer A", 1_298, 0], ["Sales Accounts", 0, 1_000], ["Loading Charges", 0, 100], ["CGST @9%", 0, 99], ["SGST @9%", 0, 99]]);
  it("loading and freight billed in the sales voucher are part of the sales, and CGST @9% is output tax", () => {
    const r = salesVsGstr1([sale("1", "2025-04-10")], [{ month: "2025-04", taxable: 1100, tax: 198 }]);
    expect(r.status).toBe("clear");
    expect(r.summary).not.toMatch(/combined ledger/i);
  });
  it("without the charges the same GSTR-1 would differ", () => {
    const r = salesVsGstr1([v("1", "2025-04-10", "Sales", [["Customer A", 1_198, 0], ["Sales Accounts", 0, 1_000], ["CGST @9%", 0, 99], ["SGST @9%", 0, 99]])], [{ month: "2025-04", taxable: 1100, tax: 198 }]);
    expect(r.status).toBe("findings");
  });
  it("a month the GSTR-1 file has no figure for is called out as partial, not as a difference", () => {
    const r = salesVsGstr1([sale("1", "2025-04-10"), sale("2", "2025-06-10")], [{ month: "2025-04", taxable: 1100, tax: 198 }]);
    expect(r.summary).toMatch(/partial/);
    expect(r.summary).toMatch(/2025-06/);
    expect(r.summary).not.toMatch(/months differ/);
  });
});
