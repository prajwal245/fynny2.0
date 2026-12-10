import { describe, expect, it } from "vitest";
import { reviewCash } from "@/lib/practice/review/cash";
import type { Voucher } from "@/lib/practice/review/dayBook";

const v = (no: string, date: string, legs: { ledger: string; debit: number; credit: number }[]): Voucher => ({ date, type: "Payment", no, narration: "", legs, row: 1 });

describe("40A(3) list: a voucher with several heads is not given to one ledger", () => {
  // Payment 1645 of ₹2,45,566 paid in cash across six expense heads; rent is only ₹1,44,000 of it.
  const heads = [["Office Rent", 144000], ["Salaries", 60000], ["Electricity", 21566], ["Repairs", 10000], ["Stationery", 6000], ["Telephone", 4000]] as const;
  const voucher = v("1645", "2025-05-10", [...heads.map(([ledger, debit]) => ({ ledger, debit, credit: 0 })), { ledger: "Cash", debit: 0, credit: 245566 }]);

  it("lists the voucher once, with its split, and does not say Office Rent was paid ₹2,45,566", () => {
    const r = reviewCash([voucher]);
    expect(r.paymentsOverLimit).toHaveLength(1);
    const b = r.paymentsOverLimit[0]!;
    expect(b.amount).toBe(245566);
    expect(b.payeeKnown).toBe(false);
    expect(b.party).not.toMatch(/Office Rent/);
    expect(b.legs!.find((l) => l.ledger === "Office Rent")!.amount).toBe(144000);
    expect(b.legs!.reduce((n, l) => n + l.amount, 0)).toBe(245566);
  });
  it("two such vouchers on one day stay two payments", () => {
    const b = v("1646", "2025-05-10", [{ ledger: "Repairs", debit: 8000, credit: 0 }, { ledger: "Stationery", debit: 5000, credit: 0 }, { ledger: "Cash", debit: 0, credit: 13000 }]);
    expect(reviewCash([voucher, b]).paymentsOverLimit.map((x) => x.vouchers[0])).toEqual(["Payment 1645", "Payment 1646"]);
  });
  it("a single-party voucher is still one party, merged across the day", () => {
    const a = v("1", "2025-05-10", [{ ledger: "Sharma Traders", debit: 6000, credit: 0 }, { ledger: "Cash", debit: 0, credit: 6000 }]);
    const b = v("2", "2025-05-10", [{ ledger: "Sharma Traders", debit: 7000, credit: 0 }, { ledger: "Cash", debit: 0, credit: 7000 }]);
    const r = reviewCash([a, b]);
    expect(r.paymentsOverLimit).toHaveLength(1);
    expect(r.paymentsOverLimit[0]).toMatchObject({ party: "Sharma Traders", amount: 13000, payeeKnown: true });
  });
});
