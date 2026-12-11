// @vitest-environment node
/** The harness itself: it must pass a correct reading, and fail loudly on a wrong one. Runs on a small synthetic client, always. */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { compare, invariants, observe, parseExpected } from "./harness";

vi.mock("@/lib/practice/orchestrator.server", () => ({
  startRun: async () => "run1", finishRun: async () => undefined, afterExtraction: async () => ({ pipeline: [] }),
  afterRecon: async () => false, loadMemories: async () => [], markMemoriesApplied: async () => undefined, teachFromReview: async () => undefined,
}));
vi.mock("@/lib/practice/llm.server", () => ({ practiceLlm: () => null, withinAiCap: async () => false }));
vi.mock("@/lib/practice/ocr.server", () => ({ practiceOcr: () => null }));

function client() {
  const dir = mkdtempSync(`${tmpdir()}/pack-`);
  // A statement with 0.00 printed in the unused column: the case that once lost a ₹10,00,000 deposit.
  const aoa = [
    ["Date", "Narration", "Withdrawals", "Deposits", "Balance"],
    ["01-04-2025", "Opening Balance", "", "", "100000.00"],
    ["05-04-2025", "NEFT CR CUSTOMER A", "0.00", "1000000.00", "1100000.00"],
    ["09-04-2025", "CHQ PAID VENDOR B", "25000.00", "0.00", "1075000.00"],
    ["12-04-2025", "UPI DR RENT", "10000.00", "0.00", "1065000.00"],
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "Statement");
  writeFileSync(`${dir}/ICICI CA 0366.xlsx`, XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
  return dir;
}

describe("regression pack harness", () => {
  it("reads the CA's CSV, including quoted cells", () => {
    const e = parseExpected('file,measure,value,period_start,period_end\n"a, b.pdf",lines,10,,\n,matched_bank_lines,77,2025-04-01,2025-04-30\n');
    expect(e).toEqual([{ file: "a, b.pdf", measure: "lines", value: "10", start: "", end: "" }, { file: "", measure: "matched_bank_lines", value: "77", start: "2025-04-01", end: "2025-04-30" }]);
  });

  it("passes a statement whose figures the CA signed, and the deposit keeps its amount", async () => {
    const dir = client();
    const expects = parseExpected("file,measure,value,period_start,period_end\nICICI CA 0366.xlsx,side,bank,,\nICICI CA 0366.xlsx,lines,3,,\nICICI CA 0366.xlsx,credits,1000000,,\nICICI CA 0366.xlsx,debits,35000,,\n");
    const obs = await observe(dir, expects);
    expect(compare(expects, obs)).toEqual([]);
    expect(invariants(expects, obs)).toEqual([]);
  });

  it("fails when the product's figure differs from the CA's", async () => {
    const dir = client();
    const expects = parseExpected("file,measure,value,period_start,period_end\nICICI CA 0366.xlsx,credits,900000,,\nICICI CA 0366.xlsx,lines,4,,\nmissing.pdf,lines,5,,\n");
    const obs = await observe(dir, expects);
    const out = compare(expects, obs);
    expect(out.join("\n")).toMatch(/credits is 1000000/);
    expect(out.join("\n")).toMatch(/lines is 3/);
    expect(out.join("\n")).toMatch(/missing\.pdf: no row at all/);
  });

  it("flags a file marked passed whose balances do not tie", () => {
    const obs = { files: [{ file: "x.pdf", side: "bank", status: "parsed", txns: 2, debits: 10, credits: 5, opening: 100, closing: 100, verification: "pass", nilAmountLines: 0, reviewNoAmount: 0, vouchers: null, error: null }], recon: new Map(), gst: { cashClosing: null, creditCloses: null } };
    expect(invariants([], obs).join()).toMatch(/marked passed, but/);
  });
});
