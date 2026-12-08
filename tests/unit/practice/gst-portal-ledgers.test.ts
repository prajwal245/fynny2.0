import { describe, expect, it } from "vitest";
import { detectRegister, summariseRegister } from "@/lib/practice/extract/registers";

const cash = [["Electronic Cash Ledger"], [], ["Sr. No.", "Date of deposit", "Time of deposit", "Reporting date (by bank)", "Reference no.", "Tax period, if any", "Type of transaction", "Description", "IGST", "CGST", "SGST", "CESS", "Total"],
  ["1", "05/04/2024", "11:02:15", "05/04/2024", "KBIB2404", "", "Deposit", "Deposit", "0", "5000", "5000", "0", "10000"],
  ["2", "20/04/2024", "09:10:00", "20/04/2024", "KBIB2405", "", "Deposit", "Deposit", "0", "300", "300", "0", "600"]];
const credit = [["Electronic Credit Ledger"], [], ["Sr. No.", "Date", "Reference no.", "Tax period", "Description", "IGST", "CGST", "SGST", "Cess", "Total"], ["1", "05/04/2024", "AB1", "042024", "ITC credited", "0", "100", "100", "0", "200"]];
const g3b = [["Form GSTR-3B"], ["Year", "2024-25"], [], ["Description", "Integrated Tax", "Central Tax", "State/UT Tax", "Cess"], ["3.1 (a) Outward taxable supplies", "0", "5000", "5000", "0"]];

describe("GST portal files are references, never bank or books lines", () => {
  it("knows the cash ledger, the credit ledger and the GSTR-3B summary", () => {
    expect(detectRegister(cash, "ledger.xlsx")).toBe("gst_cash_ledger");
    expect(detectRegister(credit, "x.xlsx")).toBe("gst_credit_ledger");
    expect(detectRegister(g3b, "x.xlsx")).toBe("gstr3b");
    expect(summariseRegister("gst_cash_ledger", cash).entries).toBe(2);
    expect(summariseRegister("gst_credit_ledger", credit).entries).toBe(1);
  });
  it("a GSTR-3B summary is not called GSTR-2B", () => {
    expect(detectRegister(g3b, "GSTR3B_summary.xlsx")).not.toBe("gstr2b");
  });
  it("a bank statement with deposit columns is still a bank statement", () => {
    expect(detectRegister([["Date", "Narration", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"], ["01/04/2024", "NEFT", "", "100", "100"]], "hdfc.xlsx")).toBeNull();
  });
});

import { unidentifiedTableReason } from "@/lib/practice/extract/table";
import { assessIntake } from "@/lib/practice/intake/gate";

describe("a file nobody can identify is held, not guessed into reconciliation", () => {
  it("holds a bare date and amount sheet with a message that shows its headings", () => {
    const msg = unidentifiedTableReason([["Date", "Amount"], ["01/04/2024", "100"]]);
    expect(msg).toContain("could not tell what this file is");
    expect(msg).toContain("Date | Amount");
  });
  it("accepts a bank statement and a ledger", () => {
    expect(unidentifiedTableReason([["Date", "Narration", "Debit", "Credit", "Balance"], ["01/04/2024", "NEFT", "", "100", "100"]])).toBeNull();
  });
  it("does not call a read register an empty file", () => {
    const issues = assessIntake({ filename: "credit_ledger.xlsx", bytes: 9000, kind: "sheet", linesRead: 0, textChars: 800, documentKind: "gst_credit_ledger" });
    expect(issues.find((i) => i.code === "empty")).toBeUndefined();
    expect(assessIntake({ filename: "x.xlsx", bytes: 9000, kind: "sheet", linesRead: 0, textChars: 0 }).find((i) => i.code === "empty")).toBeDefined();
  });
});
