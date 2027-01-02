import { describe, expect, it } from "vitest";
import type { GstInvoice } from "@/lib/practice/gst/invoices";
import { reconcileGstr2b, vendorMessage } from "@/lib/practice/gst/reconcile";

const inv = (o: Partial<GstInvoice>): GstInvoice => ({ gstin: "29ABCDE1234F1Z5", party: "Alpha", no: "A-1", date: "2026-09-05", pos: "27", taxable: 1000, igst: 180, cgst: 0, sgst: 0, cess: 0, total: null, rate: null, hsn: "", irn: "", reverseCharge: false, itc: null, docType: "invoice", filedIn: null, row: 1, lines: 1, repeats: 0, ...o });

describe("GSTR-2B reconciliation", () => {
  it("matches the same invoice and counts its tax", () => {
    const r = reconcileGstr2b([inv({})], [inv({ itc: "Y" })]);
    expect(r.matched).toHaveLength(1);
    expect(r.totals.matchedTax).toBe(180);
    expect(r.missingInBooks).toHaveLength(0);
  });

  it("matches numbers written differently", () => {
    const r = reconcileGstr2b([inv({ no: "INV/0042" })], [inv({ no: "inv42" })]);
    expect(r.matched[0]!.how).toBe("loose");
  });

  it("matches a mistyped number by supplier, amounts and date", () => {
    const r = reconcileGstr2b([inv({ no: "A-1" })], [inv({ no: "A-7", date: "2026-09-08" })]);
    expect(r.matched[0]!.how).toBe("amount");
  });

  it("reports an amount difference instead of accepting it", () => {
    const r = reconcileGstr2b([inv({ taxable: 1000, igst: 180 })], [inv({ taxable: 900, igst: 162 })]);
    expect(r.matched).toHaveLength(0);
    expect(r.mismatched).toHaveLength(1);
    expect(r.mismatched[0]!.diffs.map((d) => d.field)).toEqual(["taxable", "igst"]);
    expect(r.totals.mismatchTaxDiff).toBe(18);
  });

  it("finds invoices on only one side and builds the vendor follow-up with ITC at risk", () => {
    const r = reconcileGstr2b(
      [inv({ no: "B-1" }), inv({ no: "B-2", taxable: 500, igst: 90 }), inv({ gstin: "", party: "Local Vendor", no: "C-1" })],
      [inv({ no: "B-1" }), inv({ gstin: "27PQRST5678K1Z6", party: "Beta", no: "P-9", taxable: 200, igst: 36 })],
    );
    expect(r.missingInPortal.map((i) => i.no)).toEqual(["B-2", "C-1"]);
    expect(r.missingInBooks.map((i) => i.no)).toEqual(["P-9"]);
    expect(r.vendors).toHaveLength(1);
    expect(r.vendors[0]!.itcAtRisk).toBe(90);
    expect(r.totals.unbookedItc).toBe(36);
  });

  it("uses each invoice once", () => {
    const r = reconcileGstr2b([inv({ no: "A-1" }), inv({ no: "A-1", row: 2 })], [inv({ no: "A-1" })]);
    expect(r.matched).toHaveLength(1);
    expect(r.missingInPortal).toHaveLength(1);
  });

  it("separates credit notes from invoices", () => {
    const r = reconcileGstr2b([inv({ no: "A-1", docType: "credit_note", taxable: -1000, igst: -180 })], [inv({ no: "A-1" })]);
    expect(r.matched).toHaveLength(0);
  });

  it("lists ITC the portal marks not available", () => {
    expect(reconcileGstr2b([], [inv({ itc: "N" })]).itcBlocked).toHaveLength(1);
  });

  it("writes a vendor message with the numbers", () => {
    const r = reconcileGstr2b([inv({ no: "B-2", taxable: 500, igst: 90 })], []);
    const m = vendorMessage(r.vendors[0]!, "2026-09", "Sharma & Co");
    expect(m).toContain("B-2");
    expect(m).toContain("₹90");
    expect(m).toContain("Sharma & Co");
  });
});

import { reconcileGstr2b } from "@/lib/practice/gst/reconcile";
describe("books built from a Day Book (supplier name, no GSTIN)", () => {
  const inv = (o: Partial<import("@/lib/practice/gst/invoices").GstInvoice>) => ({ gstin: "", party: "", no: "", date: "2025-12-05", pos: "", taxable: 1000, igst: 30, cgst: 0, sgst: 0, cess: 0, total: null, rate: null, hsn: "", irn: "", reverseCharge: false, itc: null, docType: "invoice" as const, filedIn: null, row: 1, lines: 1, repeats: 0, ...o });
  it("takes the GSTIN from the portal supplier of the same name, then matches on the invoice number", () => {
    const books = [inv({ party: "Sharda Gold Pvt Ltd", no: "SG-8" }), inv({ party: "Unknown Traders", no: "CSL270", taxable: 500, igst: 15 })];
    const portal = [inv({ gstin: "27AAAAA0000A1Z5", party: "SHARDA GOLD PRIVATE LIMITED", no: "SG-8" }), inv({ gstin: "24BBBBB1111B1Z6", party: "CSL Exports", no: "CSL270", taxable: 500, igst: 15 })];
    const r = reconcileGstr2b(books, portal);
    expect(r.matched).toHaveLength(2);
    expect(r.missingInPortal).toHaveLength(0);
    expect(r.notes.join(" ")).toMatch(/taken from the supplier of the same name/);
  });
  it("does not claim a clean result when a books invoice has no GSTIN and no match", () => {
    const r = reconcileGstr2b([inv({ party: "Nobody", no: "X1" })], [inv({ gstin: "27AAAAA0000A1Z5", party: "Other", no: "Y9", taxable: 99 })]);
    expect(r.missingInPortal).toHaveLength(1);
    expect(r.vendors).toHaveLength(0);
    expect(r.notes.join(" ")).toMatch(/no supplier GSTIN and no match by number/);
  });
});

describe("debit note against the supplier's credit note", () => {
  it("matches them and keeps unmatched notes out of ITC at risk", async () => {
    const { reconcileGstr2b } = await import("@/lib/practice/gst/reconcile");
    const base = { gstin: "36AAAAA0000A1Z5", party: "Baltic", pos: "", total: null, rate: null, hsn: "", irn: "", reverseCharge: false, itc: null, filedIn: null, bookedOn: null, row: 1, lines: 1, repeats: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
    const books = [{ ...base, no: "DN1", date: "2025-06-01", taxable: -1000, igst: -180, docType: "debit_note" }, { ...base, no: "DN2", date: "2025-06-02", taxable: -500, igst: -90, docType: "debit_note" }];
    const portal = [{ ...base, no: "DN1", date: "2025-06-01", taxable: -1000, igst: -180, docType: "credit_note" }];
    const r = reconcileGstr2b(books as never, portal as never);
    expect(r.matched.length + r.mismatched.length).toBeGreaterThanOrEqual(1);
    expect(r.vendors.every((v) => v.itcAtRisk >= 0)).toBe(true);
    expect(r.vendors.length).toBe(0);
  });
});

describe("GSTR-2B matching: what the Day Book cannot say (D-056, D-057, D-058)", () => {
  // The Day Book carries Tally's voucher number, never the supplier's invoice number.
  const book = (o: Partial<GstInvoice>) => inv({ voucherNo: "PV-1", ...o });

  it("same supplier, same date and same tax with a different taxable value is a mismatch, not 'not on 2B'", () => {
    const r = reconcileGstr2b(
      [book({ date: "2025-08-19", taxable: 2805106, igst: 504919.08 })],
      [inv({ no: "S/19", date: "2025-08-19", taxable: 2805000, igst: 504919.08, itc: "Y" })],
    );
    expect(r.missingInPortal).toHaveLength(0);
    expect(r.missingInBooks).toHaveLength(0);
    expect(r.mismatched).toHaveLength(1);
    expect(r.totals.itcAtRisk).toBe(0);
  });

  it("books dated the 1st against a supplier invoice weeks later still match when the amounts agree", () => {
    const r = reconcileGstr2b(
      [book({ date: "2025-09-01", taxable: 50000, igst: 9000 })],
      [inv({ no: "X-88", date: "2025-10-12", taxable: 50000, igst: 9000, itc: "Y" })],
    );
    expect(r.matched).toHaveLength(1);
    expect(r.missingInPortal).toHaveLength(0);
  });

  it("about ₹60 of tax difference on a large invoice is a mismatch to review, not ₹3 lakh of ITC at risk", () => {
    const r = reconcileGstr2b(
      [book({ date: "2025-06-01", taxable: 1800000, igst: 324000 })],
      [inv({ no: "M-5", party: "M/S Alpha", date: "2025-06-03", taxable: 1800000, igst: 324060, itc: "Y" })],
    );
    expect(r.missingInPortal).toHaveLength(0);
    expect(r.mismatched).toHaveLength(1);
    expect(r.mismatched[0]!.diffs.map((d) => d.field)).toEqual(["igst"]);
    expect(r.totals.itcAtRisk).toBe(0);
  });

  it("the nearest date wins when the same supplier has the same amounts twice", () => {
    const r = reconcileGstr2b(
      [book({ date: "2025-04-01", taxable: 1000, igst: 180 }), book({ date: "2025-05-01", taxable: 1000, igst: 180, voucherNo: "PV-2" })],
      [inv({ no: "J", date: "2025-05-02", taxable: 1000, igst: 180, itc: "Y" }), inv({ no: "I", date: "2025-04-02", taxable: 1000, igst: 180, itc: "Y" })],
    );
    expect(r.matched).toHaveLength(2);
    const aprilPair = r.matched.find((m) => m.books.date === "2025-04-01")!;
    expect(aprilPair.portal.no).toBe("I");
  });

  it("our debit note and the supplier's credit note of the same size are one document", () => {
    const r = reconcileGstr2b(
      [book({ docType: "debit_note", date: "2026-03-23", taxable: 4900, igst: 882 })],
      [inv({ docType: "credit_note", no: "CN-2", date: "2026-03-23", taxable: -4900, igst: -882, itc: "Y" })],
    );
    expect(r.matched).toHaveLength(1);
    expect(r.missingInPortal).toHaveLength(0);
  });

  it("an invoice with genuinely different tax from the same supplier is still missing", () => {
    const r = reconcileGstr2b(
      [book({ date: "2025-06-01", taxable: 1000, igst: 180 })],
      [inv({ no: "Z", date: "2025-06-02", taxable: 90000, igst: 16200, itc: "Y" })],
    );
    expect(r.missingInPortal).toHaveLength(1);
    expect(r.missingInBooks).toHaveLength(1);
  });
  it("a reverse-charge document on GSTR-2B that is not in the books is listed, but is not credit not booked (D-083)", () => {
    const r = reconcileGstr2b([], [inv({ no: "BR/2291", taxable: 42000, igst: 2100, reverseCharge: true, itc: "Y" }), inv({ no: "X-2", taxable: 1000, igst: 180, itc: "Y" })]);
    expect(r.missingInBooks.map((i) => i.no).sort()).toEqual(["BR/2291", "X-2"]);
    expect(r.totals.unbookedItc).toBe(180);
  });
});
