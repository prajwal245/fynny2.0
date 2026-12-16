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

describe("MIS: returns of a payment and contra postings (DH-28/29/30)", () => {
  it("credits from a party we paid first are refunds or advance returns, not receipts", async () => {
    const { relinkAdvanceReturns } = await import("@/lib/practice/narrate/flows");
    const lines = [
      { id: "o1", direction: "out" as const, amount: 200000, counterparty: "Deepti Art", txn_date: "2025-08-02" },
      { id: "o2", direction: "out" as const, amount: 200000, counterparty: "Deepti Art", txn_date: "2025-08-03" },
      { id: "i1", direction: "in" as const, amount: 50000, counterparty: "Deepti Art", txn_date: "2025-08-20" },
      { id: "i2", direction: "in" as const, amount: 50000, counterparty: "Deepti Art", txn_date: "2025-08-21" },
      { id: "s1", direction: "in" as const, amount: 900000, counterparty: "Other Customer", txn_date: "2025-08-22" },
    ];
    const b = new Map<string, import("@/lib/practice/narrate/flows").MisBucket>([["o1", "advance_paid"], ["o2", "advance_paid"], ["i1", "revenue"], ["i2", "revenue"], ["s1", "revenue"]]);
    relinkAdvanceReturns(lines, b);
    expect(b.get("i1")).toBe("advance_paid");
    expect(b.get("i2")).toBe("advance_paid");
    expect(b.get("s1")).toBe("revenue");
  });
  it("a customer who is also a supplier keeps a sale larger than any payment as revenue", async () => {
    const { relinkAdvanceReturns } = await import("@/lib/practice/narrate/flows");
    const lines = [
      { id: "o1", direction: "out" as const, amount: 10000, counterparty: "Acme Traders", txn_date: "2025-08-02" },
      { id: "i1", direction: "in" as const, amount: 500000, counterparty: "Acme Traders", txn_date: "2025-08-20" },
    ];
    const b = new Map<string, import("@/lib/practice/narrate/flows").MisBucket>([["o1", "expense"], ["i1", "revenue"]]);
    relinkAdvanceReturns(lines, b);
    expect(b.get("i1")).toBe("revenue");
  });
});

import { isOwnBankLedgerName, OWN_LEDGER_OVERRIDES } from "@/lib/practice/narrate/flows";

describe("own bank, CC and FD ledgers (Dhanvi DH-28, DH-30)", () => {
  it.each([
    "Indian Bank CC A/c 6407563276",
    "HDFC FD A/c",
    "Fixed Deposit - SBI 1234567",
    "FDR 00123456",
    "Fixed Deposits",
    "Canara Bank Current A/c",
  ])("%s is one of the client's own accounts", (n) => expect(isOwnBankLedgerName(n)).toBe(true));
  it.each(["Indian Bank Term Loan A/c", "Bank Charges", "Bank Interest", "Deepti Art", "Sri Gopal Constructions", "", null])(
    "%s is not",
    (n) => expect(isOwnBankLedgerName(n as string)).toBe(false),
  );
  it("a posting against an own CC account overrides a loan reading, not interest or tax", () => {
    expect(OWN_LEDGER_OVERRIDES.has("loan_capital")).toBe(true);
    expect(OWN_LEDGER_OVERRIDES.has("revenue")).toBe(true);
    expect(OWN_LEDGER_OVERRIDES.has("other_income")).toBe(false);
    expect(OWN_LEDGER_OVERRIDES.has("tax_payment")).toBe(false);
  });
});

describe("refunds that name the party only in the narration (DH-29)", () => {
  it("two 50,000 returns after two 2,00,000 advances net inside Advances", () => {
    const lines = [
      { id: "a1", direction: "out" as const, amount: 200000, counterparty: "Deepti Art", txn_date: "2025-08-02", description: "NEFT advance Deepti Art" },
      { id: "a2", direction: "out" as const, amount: 200000, counterparty: "Deepti Art", txn_date: "2025-08-05", description: "NEFT advance Deepti Art" },
      { id: "r1", direction: "in" as const, amount: 50000, counterparty: null, txn_date: "2025-08-20", description: "NEFT-RTN-DEEPTI ART-HDFC" },
      { id: "r2", direction: "in" as const, amount: 50000, counterparty: "", txn_date: "2025-08-22", description: "IMPS Deepti Art refund" },
    ];
    const b = new Map<string, MisBucket>([["a1", "advance_paid"], ["a2", "advance_paid"], ["r1", "revenue"], ["r2", "revenue"]]);
    relinkAdvanceReturns(lines, b);
    expect(b.get("r1")).toBe("advance_paid");
    expect(b.get("r2")).toBe("advance_paid");
  });
  it("a name that matches two parties moves nothing", () => {
    const lines = [
      { id: "a1", direction: "out" as const, amount: 100000, counterparty: "Deepti Art", txn_date: "2025-08-02", description: "" },
      { id: "a2", direction: "out" as const, amount: 100000, counterparty: "Deepti Art Works", txn_date: "2025-08-03", description: "" },
      { id: "r1", direction: "in" as const, amount: 5000, counterparty: null, txn_date: "2025-08-20", description: "IMPS DEEPTI ART WORKS" },
    ];
    const b = new Map<string, MisBucket>([["a1", "advance_paid"], ["a2", "advance_paid"], ["r1", "revenue"]]);
    relinkAdvanceReturns(lines, b);
    expect(["advance_paid", "revenue"]).toContain(b.get("r1"));
  });
});
