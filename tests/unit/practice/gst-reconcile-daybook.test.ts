import { describe, expect, it } from "vitest";
import type { GstInvoice } from "@/lib/practice/gst/invoices";
import { reconcileGstr2b } from "@/lib/practice/gst/reconcile";

const inv = (o: Partial<GstInvoice>): GstInvoice => ({ gstin: "", party: "Alpha", no: "A-1", date: "2025-08-19", pos: "36", taxable: 1000, igst: 180, cgst: 0, sgst: 0, cess: 0, total: null, rate: null, hsn: "", irn: "", reverseCharge: false, itc: null, docType: "invoice", filedIn: null, row: 1, lines: 1, repeats: 0, ...o });

describe("item 5: Day Book purchases against 2B go by party, date and amount", () => {
  it("a Tally voucher number and no GSTIN still matches the portal invoice with the same date and tax", () => {
    const books = [inv({ party: "Action Construction Equipment Ltd", no: "PV/3321", voucherNo: true, taxable: 2_805_100.4, igst: 504_919.08 })];
    const portal = [inv({ gstin: "36AACCA1111A1Z5", party: "ACTION CONSTRUCTION EQUIPMENT LIMITED", no: "GVIZ/2600043", taxable: 2_805_100.4, igst: 504_919.08, itc: "Y" })];
    const r = reconcileGstr2b(books, portal);
    expect(r.matched).toHaveLength(1);
    expect(r.missingInPortal).toHaveLength(0);
  });
  it("rupee rounding across invoices is not ITC at risk", () => {
    const g = "36AACCS2222S1Z5";
    const books = Array.from({ length: 16 }, (_, i) => inv({ gstin: g, party: "Sree Lakshmi Durga Tyres", no: `V${i}`, date: `2025-09-${String(i + 1).padStart(2, "0")}`, taxable: 12_300 + i * 100, igst: 2_214 + i * 18 + 1 }));
    const portal = books.map((b, i) => inv({ ...b, no: `T/${i}`, igst: b.igst - 1, itc: "Y" }));
    const r = reconcileGstr2b(books, portal);
    expect(r.matched).toHaveLength(16);
    expect(r.totals.itcAtRisk).toBe(0);
  });
  it("a voucher number never matches a supplier's invoice number by its digits", () => {
    // Voucher 1 against another supplier's invoice 1: same digits, different party, different amounts.
    const books = [inv({ party: "Beta Traders", no: "1", voucherNo: true, taxable: 5000, igst: 900 })];
    const portal = [inv({ gstin: "36AAAAA1111A1Z5", party: "GAMMA STEELS", no: "INV-1", taxable: 700, igst: 126 })];
    const r = reconcileGstr2b(books, portal);
    expect(r.matched).toHaveLength(0);
    expect(r.missingInPortal).toHaveLength(1);
  });
  it("a real difference is still a mismatch", () => {
    const g = "36AACCS2222S1Z5";
    const r = reconcileGstr2b([inv({ gstin: g, no: "A-1", igst: 180 })], [inv({ gstin: g, no: "A-1", igst: 150 })]);
    expect(r.mismatched).toHaveLength(1);
  });
});
