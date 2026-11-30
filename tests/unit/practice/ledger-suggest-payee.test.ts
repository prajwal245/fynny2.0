import { describe, expect, it } from "vitest";
import { payeeWords, suggestLedger } from "@/lib/practice/tallyLedgerSuggest";

const LEDGERS = ["THUMMALAPUDI SRINIVAS", "KALAGANTI HARIHARA KUMAR", "VISAKHA POLYMERS", "Bank Charges", "SATKAARIKA ENTERPRISES PRIVATE LIMITED", "R K READY MIX CONCRETE"];

describe("ledger sorting from a bank line", () => {
  it("drops the bank's plumbing and keeps the payee, joined where the bank broke the name", () => {
    expect(payeeWords("VISAKHAPATN AM /ONLINE B ULULK NEFT TRF 8 NEFT BARB IDIBN520260317342 60912 THUMMALA Txn Amt.")).toEqual(["thummala"]);
    expect(payeeWords("VISAKHAPATN AM WITHDRAWAL TRANSFER NEFT/SBIN/IDIBN52026031634090738/K ALAGANT/ UL ULK NEFT TRF 1 / Txn Amt. 7,007.00 Charges. 2.66")).toContain("kalagant");
  });
  it("matches a payee the bank cut short to the full ledger, and is not led by the city into 'Visakha Polymers'", () => {
    const s = suggestLedger({ counterparty: "VISAKHAPATN AM", description: "VISAKHAPATN AM /ONLINE B ULULK NEFT TRF 8 NEFT BARB IDIBN520260317342 60912 THUMMALA Txn Amt.", reference: null, direction: "out" }, LEDGERS);
    expect(s.kind).toBe("suggest");
    if (s.kind === "suggest") expect(s.ledger).toBe("THUMMALAPUDI SRINIVAS");
  });
  it("does not read the transfer fee ('Charges. 2.66') as a bank charge to the payee", () => {
    const s = suggestLedger({ counterparty: null, description: "NEFT/SBIN/IDIBN52026031634090738/K ALAGANT/ Txn Amt. 7,007.00 Charges. 2.66", reference: null, direction: "out" }, LEDGERS);
    if (s.kind === "suggest") expect(s.ledger).not.toBe("Bank Charges");
  });
  it("never suggests the client's own name for a transfer to itself", () => {
    const s = suggestLedger({ counterparty: "SATKAARIKA ENTERPRISES PVT LTD", description: "SATKAARIKA ENTERPRISES PVT LTD /TRANSFER TO 6407563276", reference: null, direction: "out" }, LEDGERS, undefined, "Satkaarika Enterprises Private Limited");
    expect(s.kind === "suggest" && s.ledger).not.toBe("SATKAARIKA ENTERPRISES PRIVATE LIMITED");
  });
});
