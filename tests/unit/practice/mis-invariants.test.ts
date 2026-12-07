import { describe, expect, it } from "vitest";
import { misBucket, relinkAdvanceReturns, type MisBucket } from "@/lib/practice/narrate/flows";
import { misConservation } from "@/lib/practice/narrate/conservation";

// A small deterministic generator, so a failure can be replayed.
const rng = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const WORDS = ["NEFT", "RTGS", "IMPS", "UPI", "TRANSFER FROM", "TRANSFER TO", "SELF", "advance", "ADV", "refund", "reversal", "loan", "EMI", "GST", "TDS", "interest", "INT.PD", "bank charges", "CC A/C", "sweep", "Kaveri Fashions", "Deepti Art", "Suspense", "salary", "rent", "cheque returned", "drawings", "FD maturity", "advance tax", "challan"];

describe("MIS classification invariants (generated lines)", () => {
  it("never counts a payment as income or a receipt as an expense, and always gives exactly one bucket", () => {
    const r = rng(20261207);
    for (let i = 0; i < 4000; i++) {
      const direction = r() < 0.5 ? "in" : "out";
      const text = Array.from({ length: 1 + Math.floor(r() * 4) }, () => WORDS[Math.floor(r() * WORDS.length)]).join(" ");
      const b = misBucket({ direction, category: null, description: text, counterparty: null });
      if (direction === "out") expect(["revenue", "other_income", "advance_received", "unidentified", "refund_in"]).not.toContain(b);
      if (direction === "in") expect(["expense", "tax_payment", "advance_paid"]).not.toContain(b);
    }
  });
  it("the conservation check catches a line in the wrong place and a total that does not add up", () => {
    const matched = [{ id: "a", direction: "in" as const, amount: 100 }, { id: "b", direction: "out" as const, amount: 40 }];
    const ok = new Map<string, MisBucket>([["a", "revenue"], ["b", "expense"]]);
    expect(misConservation({ matched, bucketOf: ok, totalReceipts: 100, totalPayments: 40 })).toEqual([]);
    expect(misConservation({ matched, bucketOf: new Map<string, MisBucket>([["a", "expense"], ["b", "revenue"]]), totalReceipts: 100, totalPayments: 40 }).length).toBe(2);
    expect(misConservation({ matched, bucketOf: new Map([["a", "revenue"]]), totalReceipts: 100, totalPayments: 40 }).length).toBeGreaterThan(0);
    expect(misConservation({ matched, bucketOf: ok, totalReceipts: 99, totalPayments: 40 }).length).toBe(1);
  });
  it("relinking advances keeps every line in one bucket and never turns an out line into income", () => {
    const r = rng(7);
    for (let i = 0; i < 500; i++) {
      const lines = Array.from({ length: 12 }, (_, k) => ({ id: String(k), direction: (r() < 0.5 ? "in" : "out") as "in" | "out", amount: Math.round(r() * 1e5) / 100, counterparty: ["Deepti Art", "Kaveri Fashions", null][Math.floor(r() * 3)] as string | null, txn_date: `2026-07-${String(1 + Math.floor(r() * 28)).padStart(2, "0")}`, description: r() < 0.3 ? "advance" : "NEFT" }));
      const b = new Map<string, MisBucket>(lines.map((l) => [l.id, misBucket({ direction: l.direction, category: null, description: l.description, counterparty: l.counterparty })]));
      relinkAdvanceReturns(lines, b);
      for (const l of lines) {
        expect(b.has(l.id)).toBe(true);
        if (l.direction === "out") expect(["revenue", "advance_received", "other_income"]).not.toContain(b.get(l.id) === "advance_received" ? "x" : b.get(l.id));
      }
      expect(misConservation({ matched: lines, bucketOf: b, totalReceipts: lines.filter((l) => l.direction === "in").reduce((n, l) => n + l.amount, 0), totalPayments: lines.filter((l) => l.direction === "out").reduce((n, l) => n + l.amount, 0) })).toEqual([]);
    }
  });
});
