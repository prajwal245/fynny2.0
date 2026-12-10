import { describe, expect, it } from "vitest";
import { reviewCash } from "@/lib/practice/review/cash";
import type { Voucher } from "@/lib/practice/review/dayBook";

const v = (no: string, date: string, legs: { ledger: string; debit: number; credit: number }[], type = "Payment"): Voucher => ({ date, type, no, narration: "", legs, row: 1 });

describe("audit rule: each ledger line of a voucher stands on its own (40A(3))", () => {
  // Payment 1645 of ₹2,45,566 paid in cash across six expense heads; rent is only ₹1,44,000 of it.
  const heads = [["Office Rent", 144000], ["Salaries", 60000], ["Electricity", 21566], ["Repairs", 10000], ["Stationery", 6000], ["Telephone", 4000]] as const;
  const voucher = v("1645", "2025-05-10", [...heads.map(([ledger, debit]) => ({ ledger, debit, credit: 0 })), { ledger: "Cash", debit: 0, credit: 245566 }]);

  it("tests each head with its own amount; no head carries the whole voucher", () => {
    const r = reviewCash([voucher]);
    const by = Object.fromEntries(r.paymentsOverLimit.map((b) => [b.party, b.amount]));
    expect(by["Office Rent"]).toBe(144000);
    expect(by["Salaries"]).toBe(60000);
    expect(by["Electricity"]).toBe(21566);
    expect(by["Repairs"]).toBeUndefined(); // ₹10,000 is not over the limit
    expect(r.paymentsOverLimit.reduce((n, b) => n + b.amount, 0)).toBe(144000 + 60000 + 21566);
  });
  it("a part-cash voucher gives each head its share of the cash only", () => {
    const part = v("9", "2025-05-11", [{ ledger: "Rent", debit: 60000, credit: 0 }, { ledger: "Repairs", debit: 40000, credit: 0 }, { ledger: "Cash", debit: 0, credit: 50000 }, { ledger: "HDFC Bank", debit: 0, credit: 50000 }]);
    const by = Object.fromEntries(reviewCash([part]).paymentsOverLimit.map((b) => [b.party, b.amount]));
    expect(by["Rent"]).toBe(30000);
    expect(by["Repairs"]).toBe(20000);
  });
  it("the same ledger across vouchers on one day still adds up", () => {
    const a = v("1", "2025-05-10", [{ ledger: "Sharma Traders", debit: 6000, credit: 0 }, { ledger: "Cash", debit: 0, credit: 6000 }]);
    const b = v("2", "2025-05-10", [{ ledger: "Sharma Traders", debit: 7000, credit: 0 }, { ledger: "Cash", debit: 0, credit: 7000 }]);
    expect(reviewCash([a, b]).paymentsOverLimit[0]).toMatchObject({ party: "Sharma Traders", amount: 13000 });
  });
});

describe("audit rule: each ledger line stands on its own (269ST)", () => {
  it("a receipt from two people is two receipts, not one given to the larger", () => {
    const r = v("5", "2025-06-01", [{ ledger: "Cash", debit: 450000, credit: 0 }, { ledger: "Ravi Traders", debit: 0, credit: 250000 }, { ledger: "Kiran Stores", debit: 0, credit: 200000 }], "Receipt");
    const by = Object.fromEntries(reviewCash([r]).receiptsOverLimit.map((b) => [b.party, b.amount]));
    expect(by).toEqual({ "Ravi Traders": 250000, "Kiran Stores": 200000 });
  });
});
