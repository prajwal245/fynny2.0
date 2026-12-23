import { describe, expect, it } from "vitest";
import { reverseChargeSummary } from "@/lib/practice/gst/reports";

describe("reverse charge on its own line", () => {
  it("counts only reverse-charge documents, with their taxable value and tax", () => {
    const s = reverseChargeSummary([
      { reverseCharge: true, taxable: 1000, cgst: 90, sgst: 90 },
      { reverseCharge: false, taxable: 5000, igst: 900 },
      { reverseCharge: true, taxable: -200, igst: -36 },
    ]);
    expect(s).toEqual({ count: 2, taxable: 800, tax: 144 });
  });
  it("is nil when no document is reverse charge", () => {
    expect(reverseChargeSummary([{ reverseCharge: false, taxable: 10, igst: 2 }])).toEqual({ count: 0, taxable: 0, tax: 0 });
  });
});
