import { describe, expect, it } from "vitest";
import { readTrialBalance } from "@/lib/practice/review/trialBalance";
import { looksLikeGstr1Software, readGstr1Software } from "@/lib/practice/gst/gstr1Software";

describe("Tally Trial Balance tree (ragged indents)", () => {
  const head = [["Co"], ["City"], ["Trial Balance"], ["1-Apr-25 to 31-Mar-26"], ["", "Co"], ["Particulars", "1-Apr-25 to 31-Mar-26"], ["", "Opening", "Transactions", "", "Closing"], ["", "Balance", "Debit", "Credit", "Balance"]];
  const rows = [...head,
    ["Current Assets", "300.00 Dr", "", "", "300.00 Dr"],
    ["Cash-in-Hand", "100.00 Dr", "", "", "100.00 Dr"],
    ["Cash", "100.00 Dr", "", "", "100.00 Dr"],
    ["Sundry Debtors", "200.00 Dr", "", "", "200.00 Dr"],
    ["A Ltd", "150.00 Dr", "", "", "150.00 Dr"],
    ["B Ltd", "50.00 Dr", "", "", "50.00 Dr"],
    ["Capital Account", "300.00 Cr", "", "", "300.00 Cr"],
    ["Owner", "300.00 Cr", "", "", "300.00 Cr"],
  ];
  const indent = [0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 4, 4, 6, 2, 0, 4];
  const bold = indent.map((_, i) => i === 8 || i === 14);
  it("reads groups by what they add up to, not by indent alone", () => {
    const tb = readTrialBalance(rows, indent, bold);
    expect(tb.ledgers.map((l) => l.name)).toEqual(["Cash", "A Ltd", "B Ltd", "Owner"]);
    expect(tb.ledgers.reduce((n, l) => n + l.closing, 0)).toBe(0);
    expect(tb.ledgers.find((l) => l.name === "Cash")!.group).toBe("Cash-in-Hand");
  });
});

describe("GSTR-1 from billing software", () => {
  const sheet = (name: string, title: string, rows: string[][]) => ({ name, rows: [["", "", "Trade Name::", "X"], ["", "", "Year::", "2025 - 2026"], ["", "", "Report Name", title], ...rows] });
  const sheets = [
    sheet("B2B Invoices", "GSTR-1 - B2B Invoices", [["Month", "GSTIN", "Taxable Value", "IGST", "CGST", "SGST", "Cess"], ["April", "g", "1000", "0", "90", "90", "0"], ["January", "g", "500", "90", "0", "0", "0"]]),
    sheet("CDN", "Credit Note / Debit Note Issued to registered Person", [["Month", "Type of Note (Cr. / Dr.)", "Taxable Value", "IGST", "CGST", "SGST", "CESS"], ["April", "Credit Note", "100", "0", "9", "9", "0"]]),
    sheet("HSN", "GSTR-1 - HSN", [["Month", "Taxable Value", "IGST", "CGST", "SGST", "Cess"], ["April", "1500", "0", "0", "0", "0"]]),
  ];
  it("puts months in the financial year, nets credit notes and ignores the HSN table", () => {
    expect(looksLikeGstr1Software(sheets)).toBe(true);
    const r = readGstr1Software(sheets)!;
    expect(r.months).toEqual([{ month: "2025-04", taxable: 900, tax: 162 }, { month: "2026-01", taxable: 500, tax: 90 }]);
  });
});

describe("purchase vouchers from the Day Book", () => {
  it("reads a purchase whose goods ledger is named after its tax (3% Igst Purchases)", async () => {
    const { purchaseInvoicesFromVouchers } = await import("@/lib/practice/gst/dayBookPurchases");
    const v = { date: "2025-04-03", type: "Purchase", no: "SG-8", narration: "", row: 1, legs: [{ ledger: "S K SETH", debit: 0, credit: 427536.52 }, { ledger: "3% Igst Purchases", debit: 415084, credit: 0 }, { ledger: "3% Igst Input", debit: 12452.52, credit: 0 }] };
    const r = purchaseInvoicesFromVouchers([v as never]);
    expect(r.invoices).toHaveLength(1);
    expect(r.invoices[0]).toMatchObject({ taxable: 415084, igst: 12452.52 });
  });
});
