// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";

const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { error: (...a: unknown[]) => toastError(...a), success: vi.fn(), info: vi.fn() } }));
vi.mock("../store", () => ({ useV2: () => ({ clients: [{ id: "c1", name: "Kalinga Steel Traders" }] }) }));
vi.mock("@/lib/practice/practice.functions", () => ({ getGstLedgerVouchers: vi.fn(async () => ({ vouchers: [], files: 0 })), getTallyGstBooks: vi.fn(async () => ({ sales: { invoices: [] }, purchases: { invoices: [] }, files: 0 })) }));

import GstReturnsCheck from "../components/GstReturnsCheck";

const book = (rows: unknown[][], name = "Sheet1") => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name); return XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer; };
const file = (bytes: ArrayBuffer, name: string) => { const f = new File([bytes], name, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }); if (!f.arrayBuffer) Object.defineProperty(f, "arrayBuffer", { value: async () => bytes }); return f; };
afterEach(() => { cleanup(); toastError.mockClear(); });

describe("GST returns check: dropping files", () => {
  it("always says something: a recognised file shows a chip, an unrecognised one shows a message", async () => {
    render(<GstReturnsCheck />);
    const zone = screen.getByText(/Drop all the month's files here/).closest("div")!.parentElement!;
    const unknown = file(book([["Hello"], ["world"]]), "random.xlsx");
    await act(async () => { fireEvent.drop(zone, { dataTransfer: { files: [unknown] } }); await new Promise((r) => setTimeout(r, 300)); });
    expect(toastError).toHaveBeenCalled();
  });
  it("the Fill from Day Book button says what it needs instead of silently doing nothing", () => {
    render(<GstReturnsCheck />);
    const btn = screen.getByRole("button", { name: /Fill from Day Book/ });
    // With no client and no month the button is disabled; the reason must be on screen.
    expect(btn.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/Choose a client and a month/i)).toBeTruthy();
  });
});

describe("GST returns check: a portal GSTR-2B workbook", () => {
  it("is recognised and shown as a chip", async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Goods and Services Tax - GSTR-2B"], ["GSTIN", "29ABCDE1234F1Z5"], ["Return period", "April 2024"]]), "Read me");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ["Goods and Services Tax - GSTR-2B"], ["Taxable inward supplies received from registered persons"], [],
      ["GSTIN of supplier", "Trade/Legal name", "Invoice details", "", "", "", "Place of supply", "Supply Attract Reverse Charge", "Taxable Value (₹)", "Tax Amount", "", "", "", "GSTR-1/IFF/GSTR-5 Period", "ITC Availability"],
      ["", "", "Invoice number", "Invoice type", "Invoice Date", "Invoice Value(₹)", "", "", "", "Integrated Tax(₹)", "Central Tax(₹)", "State/UT Tax(₹)", "Cess(₹)", "", ""],
      ["29ABCDE1234F1Z5", "ABC Ltd", "INV-1", "Regular", "05-04-2024", "11800", "Karnataka", "No", "10000", "0", "900", "900", "0", "042024", "Yes"],
    ]), "B2B");
    const bytes = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    render(<GstReturnsCheck />);
    const zone = screen.getByText(/Drop all the month's files here/).closest("div")!.parentElement!;
    await act(async () => { fireEvent.drop(zone, { dataTransfer: { files: [file(bytes, "GSTR2B_042024.xlsx")] } }); await new Promise((r) => setTimeout(r, 500)); });
    console.log("toast:", JSON.stringify(toastError.mock.calls), "chips:", document.body.textContent?.includes("GSTR-2B"));
    expect(screen.getAllByText(/GSTR-2B/).length).toBeGreaterThan(0);
  });
});
