import { describe, expect, it } from "vitest";
import { cleanParty } from "@/lib/practice/narrate/flows";
import { decisionPattern, isDistinctiveName } from "@/lib/practice/memory";
import { checkState, CHECKS } from "@/lib/practice/readiness/model";
import { inputKeyOfDoc, type DocFact } from "@/lib/practice/readiness/documents";

describe("11 Dec doc: medium and low items", () => {
  it('"(as per details)" is never a party name and is never learned', () => {
    expect(cleanParty("(as per details)")).toBe("Several ledgers");
    expect(isDistinctiveName("(as per details)")).toBe(false);
    expect(decisionPattern({ side: "books", direction: "out", description: "(as per details)" })).toBe("");
  });

  it("a Tally bank ledger is the books side of recon, but not a Day Book", () => {
    const recon = CHECKS.find((c) => c.id === "recon")!;
    const base = { bank_statements: { status: "received" as const } };
    expect(checkState(recon, base).status).toBe("blocked");
    expect(checkState(recon, { ...base, bank_ledger: { status: "received" } }).status).toBe("ready");
    // Other checks that need a real Day Book stay blocked.
    const ageing = CHECKS.find((c) => c.id === "ageing")!;
    expect(checkState(ageing, { tb_opening: { status: "received" }, bank_ledger: { status: "received" } }).status).toBe("blocked");
  });

  it("only a bank ledger counts, not a party ledger", () => {
    const doc = (filename: string) => ({ classification: "bank_statement_books", side: "books", source: "Manual", booksKind: "ledger", filename, createdAt: "2026-11-30" }) as unknown as DocFact;
    expect(inputKeyOfDoc(doc("Satkaarika - Ledger Indian Bank CA 7856871247 FY 2025-26.xlsx"))).toBe("bank_ledger");
    expect(inputKeyOfDoc(doc("Sri Gopal - Ledger FY 2025-26.xlsx"))).toBeNull();
  });
});
