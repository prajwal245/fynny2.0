import { describe, expect, it } from "vitest";
import { isCamt053, readCamt053, tallyCompanyName } from "@/lib/practice/extract/xmlOwner";
import { compareOwner, holderName } from "@/lib/practice/extract/statementOwner";

const camt = `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt><Acct><Id><IBAN>IN001234567890</IBAN></Id><Ownr><Nm>Zenith Traders Pvt Ltd</Nm></Ownr></Acct>
<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="INR">1000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>
<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="INR">1750.00</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>
<Ntry><Amt Ccy="INR">1000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-09-02</Dt></BookgDt><AddtlNtryInf>NEFT from Kaveri</AddtlNtryInf></Ntry>
<Ntry><Amt Ccy="INR">250.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-09-03</Dt></BookgDt><AddtlNtryInf>Bank charges</AddtlNtryInf></Ntry></Stmt></BkToCstmrStmt></Document>`;

describe("camt.053 and Tally company names", () => {
  it("reads a camt.053 statement with its holder, balances and entries", () => {
    expect(isCamt053(camt)).toBe(true);
    const r = readCamt053(camt);
    expect(r.holder).toBe("Zenith Traders Pvt Ltd");
    expect(r.rows.map((x) => [x.date, x.amount, x.direction, x.balance])).toEqual([["2026-09-02", 1000, "in", 2000], ["2026-09-03", 250, "out", 1750]]);
    expect(r.closing).toBe(1750);
  });
  it("another company's statement is a mismatch against this client", () => {
    const text = `Account Name: ${readCamt053(camt).holder}\n`;
    expect(compareOwner(holderName(text), "Satkaarika Enterprises Pvt Ltd").state).toBe("mismatch");
    expect(compareOwner(holderName(text), "Zenith Traders Pvt Ltd").state).toBe("match");
  });
  it("reads the company a Tally export came from", () => {
    expect(tallyCompanyName("<ENVELOPE><SVCURRENTCOMPANY>Orbit Foods LLP</SVCURRENTCOMPANY></ENVELOPE>")).toBe("Orbit Foods LLP");
    expect(compareOwner("Orbit Foods LLP", "Satkaarika Enterprises Pvt Ltd").state).toBe("mismatch");
    expect(tallyCompanyName("<ENVELOPE></ENVELOPE>")).toBeNull();
  });
});
