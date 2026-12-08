// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { readGstFile } from "@/lib/practice/gst/files";

describe("C14: a Day Book dropped as a register is named, not called an unknown table", () => {
  it("says it is a Day Book and where to read it", async () => {
    const ws = XLSX.utils.aoa_to_sheet([["Day Book"], ["Date", "Particulars", "Vch Type", "Vch No.", "Debit", "Credit"], ["05-Apr-2026", "Acme", "Purchase", "1", "", "1,180.00"]]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "Day Book");
    const buf = XLSX.write(wb, { type: "array", bookType: "xlsx" });
    const f = new File([buf], "daybook.xlsx");
    const r = await readGstFile(f);
    expect(r.invoices).toHaveLength(0);
    expect(r.notes.join(" ")).toMatch(/Day Book.*Fill from Day Book/);
  });
});
