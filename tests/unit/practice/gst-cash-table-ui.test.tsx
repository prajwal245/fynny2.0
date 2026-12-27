// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import GstLedgerLoops from "@/v2/components/GstLedgerLoops";

vi.mock("@/v2/store", () => ({ useV2: () => ({ docs: [], clients: [] }) }));

const pad = (r: (string | number)[], n: number) => { const o = r.map(String); while (o.length < n) o.push(""); return o; };
const utilRows = [
  pad(["ACME PVT LTD"], 11), pad(["Input Tax Credit Claimed & Utilized"], 11), pad(["2025 - 2026"], 11), pad(["Month", "ITC Claimed"], 11), pad(["", "IGST", "CGST"], 11),
  pad(["April", 100, 50, 50, 0, 200, "100.00", "30", "30", "0", "160"], 11),
  pad(["Total", 100, 50, 50, 0, 200, 100, 30, 30, 0, 160], 11),
];
const chRows = [
  pad(["ACME PVT LTD"], 15), pad(["Challan Deposit Summary Report"], 15), pad(["2025 - 2026"], 15),
  pad(["Month", "CPIN", "Created Date", "Created Time", "Total IGST", "Total CGST", "Total SGST", "Total CESS", "Total Amount", "Mode", "Expiry", "Reason", "Deposit Date", "Deposit Status"], 15),
  pad(["May", "111", "21/05/2025", "10:00", 0, 500, 500, 0, 1000, "E-Payment", "05/06/2025", "AOP", "21/05/2025", "PAID"], 15),
  pad(["June", "115", "23/06/2025", "10:00", 0, 400, 400, 0, 800, "E-Payment", "08/07/2025", "AOP", "23/06/2025", "PAID"], 15),
];
const stRows = [
  pad(["ACME PVT LTD"], 8), pad(["Return Filing Status Report"], 8), pad(["2025 - 2026"], 8),
  pad(["Month", "ARN", "Return Type", "Filing Status", "Filing Date"], 8),
  pad(["April", "A2", "GSTR3B", "Filed", "26/05/2025"], 8),
];
const blank = () => Array.from({ length: 70 }, () => "");
const g3: string[][] = Array.from({ length: 20 }, blank);
g3[0]![0] = "GSTR-3B Annual Report"; g3[4]![7] = "April";
g3[5]![0] = "Payment of tax (other than RCM)"; g3[6]![1] = "Tax payable"; g3[7]![1] = "Paid through ITC"; g3[8]![1] = "Paid through cash";
g3[10]![0] = "Payment of tax (RCM liability)"; g3[11]![1] = "Tax payable"; g3[12]![1] = "Paid through cash"; g3[12]![7] = "100";
g3[14]![0] = "INTEREST & LATE FEES";
g3[15]![0] = "1)"; g3[15]![1] = "Interest"; g3[15]![8] = "25"; g3[15]![9] = "25";
g3[16]![0] = "2)"; g3[16]![1] = "Late Fees";
const HEAD = ["S.No.", "Month", "Date of Deposit/Debit", "Time of Deposit", "Repoting Date (by bank)", "Reference No.", "Tax Period if Applicable", "Description", "Transaction Type (Debit/Credit)",
  "Amount (Dr/Cr) Integrated Tax", "Amount (Dr/Cr) Central Tax", "Amount (Dr/Cr) State Tax", "Amount (Dr/Cr) Cess", "Total", "Balance Integrated Tax", "Balance Central Tax", "Balance State Tax", "Balance Cess", "Total"];
const cashRows = [
  pad(["ACME"], 19), pad(["GSTIN :: 37AAAAA0000A1Z5"], 19), pad(["CashLedgerDetail"], 19), pad(["2025 - 2026"], 19), pad([], 19), HEAD,
  pad([1, "May", "", "", "", "", "-", "Opening Balance", "", 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 19),
  pad([2, "May", "21/05/2025", "", "", "R1", "-", "Amount deposited", "Credit", 0, 500, 500, 0, 1000, 0, 500, 500, 0, 1000], 19),
  pad([3, "May", "26/05/2025", "", "", "D1", "042025", "Other than reverse charge", "Debit", 100, 25, 25, 0, 150, 0, 0, 0, 0, 0], 19),
  pad([4, "May", "", "", "", "", "-", "Closing Balance", "", 0, 475, 475, 0, 950, 0, 475, 475, 0, 950], 19),
];

describe("cash ledger table, rendered", () => {
  it("shows interest by name from the 3B report and ends at the portal balance", () => {
    render(<GstLedgerLoops defaultView="cash" preload={{ itc_util: utilRows, challans: chRows, filing_status: stRows, gstr3b_annual: g3, cash_ledger: cashRows }} />);
    expect(screen.getByText("Interest (3B)")).toBeTruthy();
    expect(screen.queryByText("Late fee (3B)")).toBeNull();
    expect(screen.getAllByText(/50\.00/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Running balance, return by return/)).toBeTruthy();
    // Balance after the April return (filed 26-05-2025) is the portal ledger on that date: 1,000 in less 150 out.
    expect(screen.getAllByText(/850\.00/).length).toBeGreaterThan(0);
  });
});
