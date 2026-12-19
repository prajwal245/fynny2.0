// @vitest-environment node
import { describe, expect, it } from "vitest";
import { compareBalances, expectedClosingOn } from "@/lib/practice/tallyBalance";
// @ts-expect-error plain JavaScript module shipped to customers
import * as connector from "../../../public/downloads/fynhelp-tally-connector.mjs";

const L = (txn_date: string, row_index: number, balance: number | string | null) => ({ txn_date, row_index, balance });

describe("the statement's balance on a date", () => {
  it("takes the balance after the last line of that day, by row order", () => {
    expect(expectedClosingOn([L("2026-11-10", 5, 900), L("2026-11-10", 2, 1000), L("2026-11-11", 6, 700)], "2026-11-10")).toBe(900);
  });
  it("is null when the day has no line or the last line has no printed balance", () => {
    expect(expectedClosingOn([L("2026-11-10", 1, 1000)], "2026-11-12")).toBeNull();
    expect(expectedClosingOn([L("2026-11-10", 1, 1000), L("2026-11-10", 2, null)], "2026-11-10")).toBeNull();
    expect(expectedClosingOn([L("2026-11-10", 1, "n/a")], "2026-11-10")).toBeNull();
  });
  it("reads a balance supplied as text", () => {
    expect(expectedClosingOn([L("2026-11-10", 1, "1250.50")], "2026-11-10")).toBe(1250.5);
  });
});

describe("comparing Tally with the statement", () => {
  it("agrees to the paisa, whichever sign either side printed", () => {
    expect(compareBalances(1250.5, 1250.5, "2026-11-10", "HDFC Bank").state).toBe("agree");
    expect(compareBalances(1250.5, -1250.5, "2026-11-10", "HDFC Bank").state).toBe("agree");
  });
  it("a difference is a figure to explain, with both sides in the note", () => {
    const v = compareBalances(1000, 1118, "2026-11-10", "HDFC Bank");
    expect(v.state).toBe("differs");
    expect(v.diff).toBe(118);
    expect(v.note).toMatch(/not yet in Tally/);
    expect(v.note).toContain("1,118.00");
  });
  it("a one-paisa difference is not ignored", () => {
    expect(compareBalances(1000, 1000.01, "2026-11-10", "B").state).toBe("differs");
  });
});

describe("connector 1.8.0 balance read", () => {
  it("asks only to read: an export of one ledger for the year to the date", () => {
    const x = connector.balanceRequest("Acme & Co", "HDFC Bank", "2026-04-01", "2026-11-10");
    expect(x).toContain("<TALLYREQUEST>Export</TALLYREQUEST>");
    expect(x).toContain("<SVFROMDATE>20260401</SVFROMDATE>");
    expect(x).toContain("<SVTODATE>20261110</SVTODATE>");
    expect(x).toContain("Acme &amp; Co");
    expect(x).not.toMatch(/Import|<VOUCHER/);
  });
  it("reads the closing balance in the forms Tally prints", () => {
    const r = (v: string) => connector.readLedgerBalance(`<ENVELOPE><BODY><DATA><TALLYMESSAGE><LEDGER NAME="HDFC Bank"><CLOSINGBALANCE>${v}</CLOSINGBALANCE></LEDGER></TALLYMESSAGE></DATA></BODY></ENVELOPE>`);
    expect(r("-12345.67")).toEqual({ amount: 12345.67, side: "dr" });
    expect(r("12,345.67 Dr")).toEqual({ amount: 12345.67, side: "dr" });
    expect(r("500.00 Cr")).toEqual({ amount: 500, side: "cr" });
    expect(r("")).toEqual({ amount: 0, side: null });
  });
  it("does not guess from an answer with no readable balance, or an error", () => {
    expect(connector.readLedgerBalance("<ENVELOPE></ENVELOPE>")).toBeNull();
    expect(connector.readLedgerBalance("<RESPONSE><LINEERROR>Ledger not found</LINEERROR></RESPONSE>")).toBeNull();
    expect(connector.readLedgerBalance("<LEDGER><CLOSINGBALANCE>abc</CLOSINGBALANCE></LEDGER>")).toBeNull();
  });
});
