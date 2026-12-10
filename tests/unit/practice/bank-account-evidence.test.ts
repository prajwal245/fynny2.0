import { describe, expect, it } from "vitest";
import { aliasStatementAccounts, ledgerTail } from "@/lib/practice/recon.server";
import { isBankLedgerName } from "@/lib/practice/extract/tally";

describe("bank ledger names a CA actually uses", () => {
  it.each(["KVB CA 4850135000000866", "KVB-0866", "Karur Vysya Bank", "UBI SB 727702010000394", "SBI-9269", "ICICI Bank CA 6205", "Indian bank CA 7856871247", "CA 110805500646", "Savings A/c 4567890"])("%s is a bank", (n) => {
    expect(isBankLedgerName(n)).toBe(true);
  });
  it.each(["Guntur Chilli Growers Co-op", "Bank Charges", "Interest on Loan", "Sundry Creditors", "Current Liabilities"])("%s is not", (n) => {
    expect(isBankLedgerName(n)).toBe(false);
  });
  it("reads the account tail of a book line for a KVB or SBI ledger", () => {
    expect(ledgerTail("Sharma Traders (KVB CA 4850135000000866)")).toBe("0866");
    expect(ledgerTail("Rent (SBI-9269)")).toBe("9269");
  });
});

describe("a statement whose account number was misread is matched to its ledger by evidence", () => {
  const day = (n: number) => `2025-04-${String(n).padStart(2, "0")}`;
  const lines = Array.from({ length: 77 }, (_, i) => `${day((i % 28) + 1)}|${i % 2 ? "in" : "out"}|${(1000 + i * 37) * 100}`);
  it("77 statement lines with the same 77 Day Book lines on SBI-9269: it is account 9269", () => {
    const out = aliasStatementAccounts([{ id: "sbi", tail: "5331" /* a CIF number read as the account */, lines }], new Map([["9269", [...lines]]]));
    expect(out.get("sbi")).toBe("9269");
  });
  it("also when no account number could be read at all", () => {
    expect(aliasStatementAccounts([{ id: "s", tail: null, lines }], new Map([["9269", [...lines]]])).get("s")).toBe("9269");
  });
  it("never overrides a tail that already agrees with a ledger", () => {
    expect(aliasStatementAccounts([{ id: "s", tail: "9269", lines }], new Map([["9269", [...lines]], ["1111", [...lines]]])).size).toBe(0);
  });
  it("does not guess when the lines do not mirror each other", () => {
    const other = lines.map((k, i) => (i < 40 ? k : `2025-05-01|in|${i}`));
    expect(aliasStatementAccounts([{ id: "s", tail: null, lines }], new Map([["9269", other]])).size).toBe(0);
  });
  it("does not give one ledger to two statements", () => {
    const out = aliasStatementAccounts([{ id: "a", tail: null, lines }, { id: "b", tail: null, lines }], new Map([["9269", [...lines]]]));
    expect([...out.values()]).toEqual(["9269"]);
  });
});
