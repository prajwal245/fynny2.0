// @vitest-environment node
import { describe, expect, it } from "vitest";
import { runExtract } from "@/lib/practice/extract/pipeline";
import { detectSlashDateOrder, parseDateIn } from "@/lib/practice/core";

const run = (csv: string) =>
  runExtract({ bytes: new TextEncoder().encode(csv), filename: "s.csv", mime: "text/csv", side: "bank", businessId: "b", clientName: null, clientGstin: null }, { llm: null });

describe("bank headings the banks really print (D-076, D-079)", () => {
  it("reads Axis's BAL column as the running balance", async () => {
    const o = await run("Name :- ACME\nTran Date,CHQNO,PARTICULARS,DR,CR,BAL,SOL\n01-04-2025,1,UPI/DR/1/X,500.00, ,9500.00,3104\n02-04-2025,2,NEFT/CR/2/Y, ,2000.00,11500.00,3104\n03-04-2025,3,UPI/DR/3/Z,100.00, ,11400.00,3104\n");
    const rows = o.rows as { balance: number | null; direction: string }[];
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.balance)).toEqual([9500, 11500, 11400]);
  });
  it("reads IOB's NARATION heading as the narration", async () => {
    const o = await run("DATE,CHQ NO,NARATION,DEBIT,CREDIT,BALANCE\n01/04/2025,,NEFT FROM A,,1000.00,11000.00\n02/04/2025,,UPI TO B,200.00,,10800.00\n03/04/2025,,ATM WDL,300.00,,10500.00\n");
    const rows = o.rows as { description: string; route: string }[];
    expect(rows.map((r) => r.description)).toEqual(expect.arrayContaining([expect.stringMatching(/NEFT FROM A/)]));
    expect(rows.every((r) => r.route === "transaction")).toBe(true);
  });
});

describe("month-first dates (D-077)", () => {
  it("settles the order from a date with a second part above 12, or from the period line", () => {
    expect(detectSlashDateOrder(["4/1/2025", "5/25/2025"])).toBe("mdy");
    expect(detectSlashDateOrder(["25/5/2025", "4/1/2025"])).toBe("dmy");
    expect(detectSlashDateOrder(["4/1/2025", "5/2/2025"], ["Period 4/1/2025 to 6/30/2025"])).toBe("mdy");
    expect(detectSlashDateOrder(["4/1/2025", "5/2/2025"])).toBeNull();
    expect(detectSlashDateOrder(["25/5/2025", "5/25/2025"])).toBeNull();
  });
  it("reads 4/1/2025 as 1 April and 5/25/2025 as 25 May in a month-first file, and stays day first otherwise", () => {
    expect(parseDateIn("4/1/2025", "mdy")).toBe("2025-04-01");
    expect(parseDateIn("5/25/2025", "mdy")).toBe("2025-05-25");
    expect(parseDateIn("4/1/2025", null)).toBe("2025-01-04");
    expect(parseDateIn("25/5/2025", "dmy")).toBe("2025-05-25");
  });
  it("a statement printed month first reads every line, none in review", async () => {
    const o = await run("Account Statement\nPeriod,4/1/2025 to 6/30/2025\nDate,Particulars,Withdrawals,Deposits,Balance\n4/1/2025,UPI/DR/1/A,500.00,,9500.00\n4/25/2025,NEFT/CR/2/B,,2000.00,11500.00\n5/25/2025,UPI/DR/3/C,100.00,,11400.00\n");
    const rows = o.rows as { date: string; route: string }[];
    expect(rows.map((r) => r.date)).toEqual(["2025-04-01", "2025-04-25", "2025-05-25"]);
    expect(rows.every((r) => r.route === "transaction")).toBe(true);
  });
});

describe("purchase register headed the Tally way (D-082)", () => {
  it('"Supplier Invoice No." is the invoice number, not the party', async () => {
    const { readInvoiceRows } = await import("@/lib/practice/gst/invoices");
    const rows = [
      ["Date", "Supplier Invoice No.", "Particulars", "GSTIN/UIN", "Taxable Value", "IGST", "CGST", "SGST", "Gross Total"],
      ["01-04-2025", "SC/124", "Sagar Cartons", "37AAKFS2345H1Z1", "377134.02", "0", "33942.06", "33942.06", "445018.14"],
      ["06-04-2025", "SVP/102", "Sri Venkata Packaging", "37ABCPV5678D1Z9", "237699.14", "0", "0", "0", "237699.14"],
    ];
    const r = readInvoiceRows(rows);
    expect(r.invoices.map((i) => [i.no, i.party])).toEqual([["SC/124", "Sagar Cartons"], ["SVP/102", "Sri Venkata Packaging"]]);
  });
});

describe("a statement the bank itself says is cut off (D-085)", () => {
  it("reads the limit the bank printed", async () => {
    const { bankCutOffFromText } = await import("@/lib/practice/extract/statementCheck");
    expect(bankCutOffFromText("Account Statement from 1 Apr 2025 to 31 Mar 2026\nThe number of transactions in this statement exceeds 299 entries. Please use a shorter period.")).toBe(299);
    expect(bankCutOffFromText("Closing balance 1,000.00")).toBeNull();
    expect(bankCutOffFromText(null)).toBeNull();
  });
});

describe("dates shown as the day in India (D-088)", () => {
  it("01:40 IST on 30 Dec is 30 Dec, not the UTC day", async () => {
    const { dateLabel } = await import("@/lib/format");
    expect(dateLabel("2026-12-29T20:10:00Z")).toBe("30 Dec 2026");
    expect(dateLabel("2026-12-30T10:00:00+05:30")).toBe("30 Dec 2026");
    expect(dateLabel("2026-12-30")).toBe("30 Dec 2026");
    expect(dateLabel(new Date("2026-12-29T20:10:00Z"))).toBe("30 Dec 2026");
  });
});

describe("the AI doubting the party never holds back a fully read line (D-074)", () => {
  it("keeps a read line as a transaction when the AI is unsure who the party is, but holds it when the AI doubts the direction", async () => {
    const { scoreRow } = await import("@/lib/practice/extract/classify");
    const row: any = { row_index: 1, raw_text: "01-04-25 NEFT/CR/123/MISC RECEIPT 5000.00 Cr 15000.00", date: "2025-04-01", amount: 5000, direction: "in", description: "NEFT/CR/123/MISC RECEIPT", counterparty: null, reference: "123", category: "receipt", currency: "INR", balance: 15000, parse_confidence: 0.97, parse_issues: [] };
    const low = scoreRow(row, { index: 1, confidence: 0.4, reason: "specific transporter not named" });
    expect(low.route).toBe("transaction");
    expect(low.reason).toBeNull();
    const doubt = scoreRow({ ...row, balance: null, parse_issues: ["Direction from the Debit or Credit column, not confirmed by a running balance"] }, { index: 1, confidence: 0.4, reason: "direction", direction_doubt: true });
    expect(doubt.route).toBe("review");
    const total = scoreRow({ ...row, raw_text: "Total 5000.00 Cr 15000.00" }, { index: 1, confidence: 0.4, reason: "total line" });
    expect(total.route).toBe("review");
  });
});

describe("a returned NEFT the running balance proves is a credit (D-075)", () => {
  it("does not hold the line for an AI direction doubt when the balance confirms the direction", async () => {
    const { scoreRow } = await import("@/lib/practice/extract/classify");
    const row: any = { row_index: 1, raw_text: "11-06-25 NEFT RETURN-ACCOUNT DOES NOT EXIST 250000.00 Cr 900000.00", date: "2025-06-11", amount: 250000, direction: "in", description: "NEFT RETURN-ACCOUNT DOES NOT EXIST", counterparty: null, reference: null, category: "receipt", currency: "INR", balance: 900000, parse_confidence: 0.97, parse_issues: [] };
    expect(scoreRow(row, { index: 1, confidence: 0.6, direction_doubt: true }).route).toBe("transaction");
    const unproven = scoreRow({ ...row, balance: null, parse_confidence: 0.8, parse_issues: ["Direction from the Debit or Credit column, not confirmed by a running balance"] }, { index: 1, confidence: 0.6, direction_doubt: true });
    expect(unproven.route).toBe("review");
  });
});
