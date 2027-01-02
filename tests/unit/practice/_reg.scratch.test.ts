// @vitest-environment node
import { readFileSync } from "node:fs";
import { it } from "vitest";
import * as XLSX from "xlsx";
import { readInvoicesFromSheets } from "@/lib/practice/gst/files";
it("reg", () => {
  const D = "/tmp/claude-0/s/222582383797/scratchpad/syn/3. Coastal Agro Foods Private Limited/";
  for (const f of ["Purchase Register Apr to Jun 2025 (Tally headings, no title rows).xlsx", "Purchase Register Apr to Jun 2025.xlsx", "Purchase Register Apr to Jun 2025 (plain headings, no title rows).xlsx"]) {
    const wb = XLSX.read(new Uint8Array(readFileSync(D + f)), { type: "array", raw: false });
    const r = readInvoicesFromSheets(wb.SheetNames.map((name) => ({ name, rows: XLSX.utils.sheet_to_json<string[]>(wb.Sheets[name]!, { header: 1, raw: false, defval: "" }) })));
    console.log("REG", f.slice(-42), "invoices", r.invoices.length, JSON.stringify(r.notes).slice(0, 200));
  }
});
