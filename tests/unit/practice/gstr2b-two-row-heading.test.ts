import { describe, expect, it } from "vitest";
import { readInvoiceRows } from "@/lib/practice/gst/invoices";

const portal2b = [
  ["Goods and Services Tax - GSTR-2B"], ["Taxable inward supplies received from registered persons"], [],
  ["GSTIN of supplier", "Trade/Legal name", "Invoice details", "", "", "", "Place of supply", "Supply Attract Reverse Charge", "Taxable Value (₹)", "Tax Amount", "", "", "", "GSTR-1/IFF/GSTR-5 Period", "ITC Availability"],
  ["", "", "Invoice number", "Invoice type", "Invoice Date", "Invoice Value(₹)", "", "", "", "Integrated Tax(₹)", "Central Tax(₹)", "State/UT Tax(₹)", "Cess(₹)", "", ""],
  ["29ABCDE1234F1Z5", "ABC Ltd", "INV-1", "Regular", "05-04-2024", "11800", "Karnataka", "No", "10000", "0", "900", "900", "0", "042024", "Yes"],
  ["27PQRSX9876K1Z2", "XYZ Pvt Ltd", "INV-2", "Regular", "07-04-2024", "23600", "Maharashtra", "No", "20000", "3600", "0", "0", "0", "042024", "Yes"],
];

describe("GSTR-2B portal Excel with a two-row heading", () => {
  it("reads the tax columns, the GSTIN, the date and the invoice number", () => {
    const r = readInvoiceRows(portal2b);
    expect(r.invoices).toHaveLength(2);
    expect(r.invoices[0]).toMatchObject({ gstin: "29ABCDE1234F1Z5", no: "INV-1", date: "2024-04-05", taxable: 10000, igst: 0, cgst: 900, sgst: 900 });
    expect(r.invoices[1]).toMatchObject({ no: "INV-2", igst: 3600, taxable: 20000 });
    expect(r.notes.join(" ")).not.toMatch(/No column found/);
  });
  it("leaves an ordinary one-row heading alone", () => {
    const r = readInvoiceRows([["Invoice No", "Date", "GSTIN", "Taxable Value", "CGST", "SGST", "IGST"], ["A1", "05-04-2024", "29ABCDE1234F1Z5", "1000", "90", "90", "0"]]);
    expect(r.invoices).toHaveLength(1);
    expect(r.invoices[0]).toMatchObject({ no: "A1", taxable: 1000, cgst: 90 });
  });
});
