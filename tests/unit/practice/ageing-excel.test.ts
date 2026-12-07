import { describe, expect, it } from "vitest";
import { detectRegister, summariseRegister } from "@/lib/practice/extract/registers";

const sheet = [
  ["Debtors Ageing Report as on 30-09-2026"],
  [],
  ["Party Name", "Current", "31-60", "61-90", "Above 90", "Total"],
  ["Kaveri Fashions", "40,000", "0", "0", "0", "40,000"],
  ["Malhotra Retail", "1,000", "0", "500", "9,540", "11,040"],
  ["Total", "41,000", "0", "500", "9,540", "51,040"],
];

describe("a debtors ageing Excel", () => {
  it("is read as an ageing report, not empty", () => {
    expect(detectRegister(sheet, "debtors_ageing.xlsx")).toBe("ageing_report");
    const r = summariseRegister("ageing_report", sheet);
    expect(r.entries).toBe(2);
    expect(r.totals.find((t) => t.label === "Over 90 days")?.amount).toBe(9540);
    expect(r.groups).toEqual([{ key: "Malhotra Retail", amount: 9540, count: 1 }]);
    expect(r.note).toContain("Malhotra Retail");
  });
  it("does not take a bank statement for an ageing report", () => {
    expect(detectRegister([["Date", "Narration", "Debit", "Credit", "Balance"], ["01/09/2026", "NEFT", "", "100", "100"]], "stmt.xlsx")).not.toBe("ageing_report");
  });
});
