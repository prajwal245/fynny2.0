// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { RcmLine } from "@/v2/components/RcmLine";

describe("reverse-charge line on a GSTR-2B", () => {
  it("shows the count, taxable value and tax of the reverse-charge documents (Satkaarika: 1 document, 1,484.20, tax 74.21)", () => {
    render(<RcmLine invoices={[{ reverseCharge: true, taxable: 1484.2, cgst: 37.105, sgst: 37.105 }, { reverseCharge: false, taxable: 5000, igst: 900 }]} />);
    const t = screen.getByTestId("rcm-line").textContent!;
    expect(t).toMatch(/1 document, taxable value ₹1,484\.20, tax ₹74\.21/);
  });
  it("says so when no document is reverse charge, instead of showing nothing", () => {
    render(<RcmLine invoices={[{ reverseCharge: false, taxable: 10, igst: 2 }]} />);
    expect(screen.getByTestId("rcm-line").textContent).toMatch(/no document is marked reverse charge/);
  });
});
