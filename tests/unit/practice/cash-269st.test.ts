import { describe, expect, it } from "vitest";
import { reviewCash } from "@/lib/practice/review/cash";

const v = (no: string, date: string, type: string, legs: [string, number, number][]) => ({ no, date, type, party: "", narration: "", row: 1, legs: legs.map(([ledger, debit, credit]) => ({ ledger, debit, credit })) }) as never;

describe("item 12: 269ST counts persons, not the day's cash sales", () => {
  const sales = [1, 2, 3].map((i) => v(`S${i}`, "2025-06-10", "Sales", [["Cash", 90_000, 0], ["Sales", 0, 80_000], ["CGST @9%", 0, 5_000], ["SGST @9%", 0, 5_000]]));
  const receipt = v("R1", "2025-06-11", "Receipt", [["Cash", 250_000, 0], ["Acme Traders", 0, 250_000]]);
  const twoReceipts = [v("R2", "2025-06-12", "Receipt", [["Cash", 120_000, 0], ["Beta Co", 0, 120_000]]), v("R3", "2025-06-12", "Receipt", [["Cash", 90_000, 0], ["Beta Co", 0, 90_000]])];
  it("cash sales credited to Sales are not one payer of 2,70,000", () => {
    const r = reviewCash([...sales, receipt]);
    expect(r.receiptsOverLimit.map((b) => b.party)).toEqual(["Acme Traders"]);
    expect(r.unnamedReceiptDays).toHaveLength(1);
  });
  it("two receipts from one party on one day add up", () => {
    const r = reviewCash(twoReceipts);
    expect(r.receiptsOverLimit).toMatchObject([{ party: "Beta Co", amount: 210_000 }]);
  });
  it("cash paid on an expense ledger is still listed for 40A(3)", () => {
    const r = reviewCash([v("P1", "2025-06-10", "Payment", [["Labour Charges", 25_000, 0], ["Cash", 0, 25_000]])]);
    expect(r.paymentsOverLimit).toHaveLength(1);
  });
});
