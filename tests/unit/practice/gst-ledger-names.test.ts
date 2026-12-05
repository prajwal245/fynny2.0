import { expect, it } from "vitest";
import { suggestLedgerMap } from "@/lib/practice/review/ledgerMap";

it("recognises GST ledgers by head and direction, with any rate in front", () => {
  const f = (name: string) => suggestLedgerMap([{ name, group: "Duties & Taxes" }])[0]!.family;
  expect(f("1.5% Cgst Output")).toBe("output_tax");
  expect(f("1.5% Sgst Output")).toBe("output_tax");
  expect(f("IGST Output")).toBe("output_tax");
  expect(f("Cgst Payable 2.5%")).toBe("output_tax");
  expect(f("9% Cgst Input")).toBe("input_tax");
  expect(f("3% Igst Purchases")).toBe("input_tax");
  expect(f("CGST @ 9% Receivable")).toBe("input_tax");
  expect(f("RCM CGST PAYABLE")).toBe("rcm_liability");
  expect(f("3% Sales")).toBe("sales");
});
