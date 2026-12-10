import { describe, it, expect } from "vitest";
import { identifyWorkbook, summariseWorkbook, headerGstin } from "@/lib/practice/extract/identity";
import { detectRegister } from "@/lib/practice/extract/registers";
import { gstinOwnership, headerRegion, judgeOwnership } from "@/lib/practice/extract/statementOwner";
import { titleCompany } from "@/lib/practice/extract/xmlOwner";

const OWN = "36AAAPA1111A1Z5";
const b2bHead = [
  ["Goods and Services Tax - GSTR-2B"],
  ["GSTIN", OWN],
  ["Legal name", "SREE AYYAPPA SAI ENTERPRISES"],
  ["GSTIN of supplier", "Trade/Legal name", "Invoice details", "", "", "", "", "Tax Amount", "", "", ""],
  ["", "", "Invoice number", "Invoice type", "Invoice Date", "Invoice Value(₹)", "Taxable Value (₹)", "Integrated Tax(₹)", "Central Tax(₹)", "State/UT Tax(₹)", "Cess(₹)"],
];
const inv = (n: number) => [`36BBBBB${1000 + n}B1Z5`, `SUPPLIER ${n}`, `INV/${n}`, "Regular", `0${(n % 9) + 1}-04-2026`, "1180", "1000", "0", "90", "90", "0"];
const b2b = [...b2bHead, ...Array.from({ length: 30 }, (_, i) => inv(i))];
// A sheet that would pass for a bank statement if read alone.
const itcSummary = [["Date", "Description", "Debit", "Credit", "Balance"], ["01/04/2026", "x", "", "100", "100"], ["02/04/2026", "y", "50", "", "50"], ["03/04/2026", "z", "", "10", "60"]];

describe("a GST portal workbook is identified from the whole file", () => {
  const sheets = [{ name: "Read me", rows: [["Read me"], ["GSTR-2B"]] }, { name: "ITC Summary", rows: itcSummary }, { name: "B2B", rows: b2b }, { name: "B2BA", rows: [["B2BA"]] }, { name: "CDNR", rows: [["CDNR"]] }];
  it("is GSTR-2B, never a bank statement, whatever sheet comes first", () => {
    const id = identifyWorkbook(sheets, "2B.xlsx")!;
    expect(id.kind).toBe("gstr2b");
    expect(id.sheet.name).toBe("B2B");
    expect(id.gstin).toBe(OWN);
  });
  it("reads every invoice, not one", () => {
    const id = identifyWorkbook(sheets, "2B.xlsx")!;
    expect(summariseWorkbook(id, sheets).register.entries).toBe(30);
  });
  it("reads the GSTIN from the heading lines only, never from the table", () => {
    expect(headerGstin(sheets)).toBe(OWN);
    expect(headerGstin([{ name: "B2B", rows: [...b2bHead.slice(3), inv(1)] }])).toBeNull();
  });
  it("a GSTR-1 workbook is a sales register", () => {
    const g1 = [{ name: "b2b", rows: [["GSTR-1"], ["GSTIN/UIN of Recipient", "Invoice Number", "Invoice date", "Invoice Value", "Taxable Value", "Integrated Tax", "Central Tax", "State/UT Tax"], ["36BBBBB1000B1Z5", "A1", "05-04-2025", "1180", "1000", "0", "90", "90"]] }, { name: "b2cs", rows: [["Type", "Place Of Supply", "Rate", "Taxable Value"], ["OE", "36", "18", "100"]] }, { name: "hsn", rows: [["HSN", "UQC", "Total Quantity"], ["1001", "NOS", "2"]] }, { name: "docs", rows: [["Nature of Document", "Sr. No. From"], ["Invoices", "1"]] }];
    expect(identifyWorkbook(g1, "GSTR1.xlsx")!.kind).toBe("gst_sales_register");
  });
  it("a bank statement workbook is not identified as a GST file", () => {
    expect(identifyWorkbook([{ name: "Sheet1", rows: [["Date", "Narration", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"], ["01/04/2026", "NEFT", "", "100", "100"]] }], "hdfc.xlsx")).toBeNull();
  });
});

describe("the portal ledgers are known without a title line", () => {
  it("credit ledger by its headings", () => {
    const rows = [["Sr. No.", "Date", "Reference No.", "Tax Period", "Description", "Transaction Type", "IGST", "CGST", "SGST", "Cess", "Balance"], ["1", "05/04/2025", "AB1", "042025", "ITC credited", "Cr", "0", "100", "100", "0", "200"]];
    expect(detectRegister(rows, "ledger.xlsx")).toBe("gst_credit_ledger");
  });
});

describe("whose file is it", () => {
  it("a GST file is the client's by GSTIN; another client's GSTIN is named", () => {
    expect(gstinOwnership(OWN, OWN, "Ayyappa", []).state).toBe("match");
    const g = gstinOwnership(OWN, "36CCCCC2222C1Z5", "Ayyappa", [{ name: "Sri Manikanta Sai Steel Tubes", gstin: OWN }]);
    expect(g.state).toBe("mismatch");
    expect(g.other).toBe("Sri Manikanta Sai Steel Tubes");
    expect(gstinOwnership(OWN, null, "Ayyappa", []).state).toBe("unknown");
  });
  it("party names inside the table never decide the owner of a bank statement", () => {
    const text = "HDFC BANK\nAccount Name: SREE AYYAPPA SAI ENTERPRISES\nAccount No 50100012345\n\nDate,Narration,Debit,Credit,Balance\n01/04/2026,NEFT-SREE LAKSHMI DURGA TYRES,100,,900\n";
    expect(headerRegion(text)).not.toMatch(/LAKSHMI/);
    const j = judgeOwnership({ text, filename: "s.csv", clientId: "a", clientName: "Sree Ayyappa Sai Enterprises", clients: [{ id: "a", name: "Sree Ayyappa Sai Enterprises" }, { id: "b", name: "Sree Lakshmi Durga Tyres" }], bankLedgers: null });
    expect(j.hold).toBe(false);
    expect(j.owner.state).toBe("match");
  });
  it("a Tally Excel export names its company on the first line", () => {
    expect(titleCompany("Sree Ayyappa Sai Enterprises\nHyderabad\nDay Book\n1-Apr-2025 to 31-Mar-2026\nDate, Particulars")).toBe("Sree Ayyappa Sai Enterprises");
    expect(titleCompany("Date, Particulars, Vch Type\n01-04-2025, X, Sales")).toBeNull();
  });
});

import { periodOutsideBooks } from "@/lib/practice/extract/registers";
describe("item 11: a GST file for a month outside the client's books is called out", () => {
  it("April 2026 against a 2025-26 client", () => {
    expect(periodOutsideBooks("2026-04", "2025-04-01", "2026-03-31")).toMatch(/April 2026.*outside that period/);
  });
  it("a month inside the year is fine, and no books means no opinion", () => {
    expect(periodOutsideBooks("2025-09", "2025-04-01", "2026-03-31")).toBeNull();
    expect(periodOutsideBooks("2026-04", null, null)).toBeNull();
  });
});

describe("item 8: a GSTR-1 export from billing software is a sales register, with its entries counted", () => {
  const sheet = (name: string, title: string, rows: string[][]) => ({ name, rows: [["", "", "Trade Name::", "X"], ["", "", "Year::", "2025 - 2026"], ["", "", "Report Name", title], ...rows] });
  const sheets = [
    sheet("B2B Invoices", "GSTR-1 - B2B Invoices", [["Month", "GSTIN", "Taxable Value", "IGST", "CGST", "SGST", "Cess"], ["April", "g", "1000", "0", "90", "90", "0"], ["May", "g", "500", "90", "0", "0", "0"]]),
    sheet("HSN", "GSTR-1 - HSN", [["Month", "Taxable Value", "IGST", "CGST", "SGST", "Cess"], ["April", "1500", "0", "0", "0", "0"]]),
  ];
  it("is identified and summarised, not read as zero entries", () => {
    const id = identifyWorkbook(sheets, "GSTR1 2025-26.xlsx")!;
    expect(id.kind).toBe("gst_sales_register");
    const s = summariseWorkbook(id, sheets).register;
    expect(s.entries).toBe(2);
    expect(s.totals[0]).toEqual({ label: "Taxable value", amount: 1500 });
  });
});
