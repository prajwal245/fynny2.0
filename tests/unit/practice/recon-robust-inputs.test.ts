import { describe, expect, it } from "vitest";
import { AliasBook, DEFAULT_RECON_CONFIG, fuzzyScore, reconcile, type ReconTxn } from "@/lib/practice/recon/engine";

const tx = (id: string, side: "bank" | "books", date: string, amount: number, o: Partial<ReconTxn> = {}): ReconTxn => ({
  id, side, direction: "out", amount, txn_date: date, counterparty: null, reference: null, category: null, description: "", ...o,
});

describe("D-044: a book entry with no readable direction", () => {
  it("does not stop the run, is left unmatched, and the other lines still match", () => {
    const bank = [tx("b1", "bank", "2026-11-10", 1000), tx("b2", "bank", "2026-11-10", 700)];
    const books = [
      tx("k1", "books", "2026-11-10", 1000),
      tx("k2", "books", "2026-11-10", 700, { direction: undefined as never }),
    ];
    const r = reconcile(bank, books);
    expect(r.matches.map((m) => m.bank_txn_id)).toEqual(["b1"]);
    expect(r.exceptions.map((e) => e.txn_id)).toContain("b2");
  });
});

describe("D-045: a date that is not a calendar date", () => {
  const cfg = DEFAULT_RECON_CONFIG;
  it("scores zero for the date instead of NaN, and says the date was unreadable", () => {
    const f = fuzzyScore(tx("b", "bank", "not a date", 1000), tx("k", "books", "2026-11-10", 1000), cfg, new AliasBook([]));
    expect(Number.isNaN(f.score)).toBe(false);
    expect(f.explanation).toMatchObject({ date_unreadable: true });
  });
  it("a normal pair is unchanged and carries no unreadable flag", () => {
    const f = fuzzyScore(tx("b", "bank", "2026-11-10", 1000), tx("k", "books", "2026-11-12", 1000), cfg, new AliasBook([]));
    expect(f.explanation.date_gap_days).toBe(2);
    expect(f.explanation).not.toHaveProperty("date_unreadable");
  });
});
