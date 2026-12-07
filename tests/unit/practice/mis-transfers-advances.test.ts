import { describe, expect, it } from "vitest";
import { misBucket, relinkAdvanceReturns, type MisBucket } from "@/lib/practice/narrate/flows";
import { pairOwnTransfers } from "@/lib/practice/recon/ownTransfers";

const ln = (id: string, direction: "in" | "out", amount: number, counterparty: string | null, description: string, txn_date = "2026-09-10") => ({ id, direction, amount, counterparty, description, category: null, txn_date });

describe("advances that come back are not receipts", () => {
  it("nets Deepti Art's 50,000 returns inside advances paid", () => {
    const lines = [
      ln("a", "out", 200000, "Deepti Art", "NEFT Deepti Art advance", "2026-07-02"),
      ln("b", "out", 200000, "Deepti Art", "NEFT Deepti Art advance", "2026-07-05"),
      ln("c", "in", 50000, "Deepti Art", "NEFT CR Deepti Art", "2026-07-20"),
      ln("d", "in", 50000, "Deepti Art", "NEFT CR Deepti Art", "2026-07-25"),
      ln("e", "in", 90000, "Kaveri Fashions", "NEFT CR Kaveri Fashions", "2026-07-26"),
    ];
    const b = new Map<string, MisBucket>(lines.map((l) => [l.id, misBucket(l)]));
    expect(b.get("c")).toBe("revenue"); // the narration alone does not say advance
    relinkAdvanceReturns(lines, b);
    expect(b.get("c")).toBe("advance_paid");
    expect(b.get("d")).toBe("advance_paid");
    expect(b.get("e")).toBe("revenue"); // a different party stays a sale
  });
  it("never moves more than was advanced: the rest is a sale", () => {
    const lines = [ln("a", "out", 100000, "Deepti Art", "advance to Deepti Art", "2026-07-02"), ln("c", "in", 150000, "Deepti Art", "NEFT CR Deepti Art", "2026-07-20")];
    const b = new Map<string, MisBucket>(lines.map((l) => [l.id, misBucket(l)]));
    relinkAdvanceReturns(lines, b);
    expect(b.get("c")).toBe("revenue");
  });
});

describe("own transfers need no wording when two statements prove them", () => {
  it("pairs a 5 crore move from the current account to the cash credit", () => {
    const pairs = pairOwnTransfers([
      { id: "o", extractionId: "ca", direction: "out", amount: 50000000, date: "2026-09-12", reference: "N2609120012345", description: "NEFT N2609120012345 CC" },
      { id: "i", extractionId: "cc", direction: "in", amount: 50000000, date: "2026-09-12", reference: "N2609120012345", description: "NEFT CR N2609120012345" },
    ]);
    expect(pairs).toHaveLength(1);
  });
  it("does not pair on amount alone", () => {
    expect(pairOwnTransfers([
      { id: "o", extractionId: "ca", direction: "out", amount: 5000000, date: "2026-09-12", description: "NEFT to Vendor" },
      { id: "i", extractionId: "cc", direction: "in", amount: 5000000, date: "2026-09-12", description: "NEFT from Customer" },
    ])).toHaveLength(0);
  });
});
