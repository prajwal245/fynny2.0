import { describe, expect, it } from "vitest";
import { reconcile, type ReconTxn } from "@/lib/practice/recon/engine";

const tx = (id: string, side: "bank" | "books", date: string, amount: number, o: Partial<ReconTxn> = {}): ReconTxn => ({
  id, side, direction: "in", amount, txn_date: date, counterparty: null, reference: null, category: null, description: "", ...o,
});

describe("deposits that together are one book entry", () => {
  const day = "2025-12-16";
  const deposits = [27400, 44500, 75000, 3100].map((a, i) => tx(`b${i}`, "bank", day, a, { description: "CASH DEPOSIT CDM" }));
  it("joins four cardless deposits to the one ₹1,50,000 entry", () => {
    const r = reconcile(deposits, [tx("k1", "books", day, 150000, { description: "Cash deposited" })]);
    expect(r.exceptions).toHaveLength(0);
    expect(r.matches).toHaveLength(4);
    expect(r.matches.every((m) => m.book_txn_ids[0] === "k1")).toBe(true);
    expect(r.matches[0]!.explanation.note).toMatch(/Deposit 1 of 4/);
  });
  it("does nothing when the total is not exact, or the deposits are on another day", () => {
    expect(reconcile(deposits, [tx("k1", "books", day, 150001)]).matches).toHaveLength(0);
    expect(reconcile(deposits, [tx("k1", "books", "2025-12-17", 150000)]).matches.length).toBe(0);
  });
  it("does not guess when two different sets add up to the same total", () => {
    const amb = [10000, 20000, 30000, 30000].map((a, i) => tx(`b${i}`, "bank", day, a, { description: "CASH DEPOSIT" }));
    expect(reconcile(amb, [tx("k1", "books", day, 60000)]).matches).toHaveLength(0);
  });
});
