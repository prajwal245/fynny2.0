// @vitest-environment node
/** Connector 1.7.0: the company's year, where a failed write stopped, looking an entry up by its id, and agreeing with the server on Tally's reply. */
import { describe, expect, it } from "vitest";
import { parseTallyReply } from "@/lib/practice/tallyReply";
import { importVoucherXml, type ApprovedLine } from "@/lib/practice/tallyVoucher";
// @ts-expect-error plain JavaScript module shipped to customers
import * as connector from "../../../public/downloads/fynhelp-tally-connector.mjs";

const line: ApprovedLine = { id: "fh-t1", company: "Acme Traders Pvt Ltd", date: "2026-11-06", direction: "out", amount: 1000, bankLedger: "HDFC Bank", partyLedger: "Rent", narration: "Rent" };
const sent = importVoucherXml(line);
const blocks = (x: string) => x.match(/<VOUCHER\b[\s\S]*?<\/VOUCHER>/g) ?? [];
const ours = blocks(sent)[0]!;
const dayBook = (...vs: string[]) => `<ENVELOPE><BODY><DATA><TALLYMESSAGE>${vs.join("")}</TALLYMESSAGE></DATA></BODY></ENVELOPE>`;
const other = (id: string, amount: string, ledger = "Electricity") =>
  `<VOUCHER REMOTEID="${id}" VCHTYPE="Payment"><DATE>20261106</DATE><VOUCHERTYPENAME>Payment</VOUCHERTYPENAME><ALLLEDGERENTRIES.LIST><LEDGERNAME>${ledger}</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-${amount}</AMOUNT></ALLLEDGERENTRIES.LIST><ALLLEDGERENTRIES.LIST><LEDGERNAME>HDFC Bank</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>${amount}</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER>`;

describe("the connector and the server read Tally's answer the same way", () => {
  const R = (o: Record<string, number> = {}, extra = "") => {
    const c = { CREATED: 0, ALTERED: 0, COMBINED: 0, IGNORED: 0, ERRORS: 0, CANCELLED: 0, ...o };
    return `<RESPONSE>${Object.entries(c).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}${extra}</RESPONSE>`;
  };
  const replies: [string, string][] = [
    ["one clean creation", R({ CREATED: 1 })],
    ["a creation with a line error", R({ CREATED: 1 }, "<LINEERROR>Date outside the financial year</LINEERROR>")],
    ["errors", R({ ERRORS: 1 }, "<LINEERROR>Ledger does not exist</LINEERROR>")],
    ["errors without a message", R({ ERRORS: 2 })],
    ["exceptions", R({ CREATED: 1, EXCEPTIONS: 1 })],
    ["two created", R({ CREATED: 2 })],
    ["altered", R({ ALTERED: 1 })],
    ["combined", R({ COMBINED: 1 })],
    ["ignored", R({ IGNORED: 1 })],
    ["created and altered", R({ CREATED: 1, ALTERED: 1 })],
    ["nothing created", R({ CREATED: 0 })],
    ["a bare refusal", "<RESPONSE>Unknown Request, cannot be processed</RESPONSE>"],
    ["empty", ""],
    ["a web page", "<html><body>502 Bad Gateway</body></html>"],
    ["counters inside an envelope", `<ENVELOPE><BODY><DATA>${R({ CREATED: 1 })}</DATA></BODY></ENVELOPE>`],
  ];
  for (const [name, xml] of replies)
    it(`agrees on: ${name}`, () => {
      const c = connector.readReply(xml);
      const s = parseTallyReply(xml);
      expect(c.outcome).toBe(s.outcome);
      expect(c.outcome === "created").toBe(s.ok);
    });
});

describe("where a failed attempt stopped", () => {
  const err = (code: string) => Object.assign(new Error("fetch failed"), { cause: { code } });
  it("a request that could not have arrived is not_sent", () => {
    for (const code of ["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN"]) expect(connector.failurePhase(err(code))).toBe("not_sent");
  });
  it("a timeout, a reset after sending or an HTTP error might have reached Tally", () => {
    for (const code of ["ECONNRESET", "UND_ERR_HEADERS_TIMEOUT", "ETIMEDOUT", ""]) expect(connector.failurePhase(err(code))).toBe("no_reply");
    expect(connector.failurePhase(new Error("Tally answered 500"))).toBe("no_reply");
    expect(connector.failurePhase(Object.assign(new Error("The operation was aborted"), { name: "TimeoutError" }))).toBe("no_reply");
  });
});

describe("the company's financial year", () => {
  it("reads Tally's date styles and refuses anything that is not a clean date", () => {
    expect(connector.tallyDateToIso("20260401")).toBe("2026-04-01");
    expect(connector.tallyDateToIso("1-Apr-2026")).toBe("2026-04-01");
    expect(connector.tallyDateToIso("1-Apr-26")).toBe("2026-04-01");
    expect(connector.tallyDateToIso("01-04-2026")).toBe("2026-04-01");
    for (const bad of ["", "20261301", "yesterday", "2026-04-01", "31-Feb-2026", undefined]) expect(connector.tallyDateToIso(bad)).toBeNull();
    expect(connector.fyEndIso("2026-04-01")).toBe("2027-03-31");
  });

  it("asks for the company's start and books-from, and keeps only companies whose year is a clean first of a month", () => {
    expect(connector.companyYearRequest()).toContain("<NATIVEMETHOD>StartingFrom</NATIVEMETHOD>");
    const xml = `<ENVELOPE><BODY><DATA><COLLECTION>
      <COMPANY NAME="Acme Traders Pvt Ltd"><STARTINGFROM>20260401</STARTINGFROM><BOOKSFROM>20240401</BOOKSFROM></COMPANY>
      <COMPANY NAME="No Year Ltd"><STARTINGFROM></STARTINGFROM></COMPANY>
      <COMPANY NAME="Mid Month Ltd"><STARTINGFROM>20260415</STARTINGFROM></COMPANY>
      <COMPANY NAME="Bare &amp; Co"><STARTINGFROM>20250401</STARTINGFROM></COMPANY>
    </COLLECTION></DATA></BODY></ENVELOPE>`;
    expect(connector.parseCompanyYears(xml)).toEqual([
      { name: "Acme Traders Pvt Ltd", fyStart: "2026-04-01", booksFrom: "2024-04-01" },
      { name: "Bare & Co", fyStart: "2025-04-01", booksFrom: null },
    ]);
    expect(connector.parseCompanyYears("<ENVELOPE/>")).toEqual([]);
  });

  it("refuses to write an entry dated outside the year, before the books begin, and says why", () => {
    const period = { fyStart: "2026-04-01", fyEnd: "2027-03-31", booksFrom: "2024-04-01" };
    expect(connector.refuseImport(sent, line.company, [line.company], period)).toBeNull();
    const outside = importVoucherXml({ ...line, date: "2027-04-02" });
    expect(connector.refuseImport(outside, line.company, [line.company], period)).toMatch(/outside the company's financial year 2026-04-01 to 2027-03-31/);
    const early = importVoucherXml({ ...line, date: "2026-04-01" });
    expect(connector.refuseImport(early, line.company, [line.company], { ...period, booksFrom: "2026-05-01" })).toMatch(/before the company's books begin/);
    // an unknown year here is not a refusal: FynHelp's own guard decides
    expect(connector.refuseImport(outside, line.company, [line.company], null)).toBeNull();
    expect(connector.refuseImport(outside, line.company, [line.company])).toBeNull();
  });

  it("still refuses the other unsound entries when a year is given", () => {
    const period = { fyStart: "2026-04-01" };
    expect(connector.refuseImport(sent, "Another Company", [line.company], period)).toMatch(/not a linked, open company/);
    expect(connector.refuseImport(sent.replace('ACTION="Create"', 'ACTION="Alter"'), line.company, [line.company], period)).toMatch(/only be created/);
  });
});

describe("looking an entry up by its id", () => {
  it("finds it, and says whether it matches", async () => {
    const r = await connector.lookupWritten(async () => dayBook(other("x1", "50"), ours), line.company, sent);
    expect(r).toMatchObject({ lookup: "present", verified: true });
  });

  it("finds an entry with this id that holds different money, and does not call it verified", async () => {
    const changed = ours.replace(/1000\.00/g, "999.00");
    const r = await connector.lookupWritten(async () => dayBook(changed), line.company, sent);
    expect(r.lookup).toBe("present");
    expect(r.verified).toBe(false);
  });

  it("two entries with the same id are a duplicate", async () => {
    const r = await connector.lookupWritten(async () => dayBook(ours, ours), line.company, sent);
    expect(r.lookup).toBe("duplicate");
  });

  it("is absent only when the Day Book was read, carries ids, and nothing holds this id or this money", async () => {
    const r = await connector.lookupWritten(async () => dayBook(other("x1", "50"), other("x2", "75")), line.company, sent);
    expect(r).toMatchObject({ lookup: "absent", verified: false });
    const none = await connector.lookupWritten(async () => dayBook(), line.company, sent);
    expect(none.lookup).toBe("absent");
  });

  it("is unknown, never absent, when the same money is there under another id", async () => {
    const typed = ours.replace('REMOTEID="fh-t1"', 'REMOTEID="typed-by-hand"');
    const r = await connector.lookupWritten(async () => dayBook(typed), line.company, sent);
    expect(r.lookup).toBe("unknown");
    expect(r.note).toMatch(/similar one exists under another id/);
  });

  it("is unknown when Tally does not export ids, when it cannot be read, or when it says there is an error", async () => {
    const noIds = (v: string) => v.replace(/ REMOTEID="[^"]*"/, "");
    expect((await connector.lookupWritten(async () => dayBook(noIds(other("x1", "50"))), line.company, sent)).lookup).toBe("unknown");
    expect((await connector.lookupWritten(async () => { throw new Error("connection refused"); }, line.company, sent)).lookup).toBe("unknown");
    expect((await connector.lookupWritten(async () => "<RESPONSE>Unknown Request, cannot be processed</RESPONSE>", line.company, sent)).lookup).toBe("unknown");
  });

  it("is unknown for an entry that carries no id or date", async () => {
    expect((await connector.lookupWritten(async () => dayBook(), line.company, "<ENVELOPE/>")).lookup).toBe("unknown");
  });
});

describe("the connector announces itself as the year-aware version", () => {
  it("is 1.7.1", () => expect(connector.VERSION).toBe("1.7.1"));
});
