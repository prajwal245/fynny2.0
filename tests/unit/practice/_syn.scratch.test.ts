// @vitest-environment node
import { readFileSync } from "node:fs";
import { it } from "vitest";
import { runExtract } from "@/lib/practice/extract/pipeline";
import { checkStatement } from "@/lib/practice/extract/statementCheck";
import { loadSheetReader, loadSheetsReader, pdfItems, pdfText } from "@/lib/practice/files.server";
it("syn", async () => {
  const f = process.env["SYN_FILE"]!;
  const bytes = new Uint8Array(readFileSync(f));
  const name = f.split("/").pop()!;
  const xlsx = /\.xlsx?$/i.test(name);
  const mime = xlsx ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : /\.pdf$/i.test(name) ? "application/pdf" : "text/csv";
  const o = await runExtract({ bytes, filename: name, mime, side: (process.env["SYN_SIDE"] as any) ?? "bank", businessId: "b", clientName: process.env["SYN_CLIENT"] ?? null, clientGstin: null }, { llm: null, pdfText: (b) => pdfText(b), pdfItems: (b) => pdfItems(b), sheetRows: xlsx ? await loadSheetReader() : undefined, sheetsAll: xlsx ? await loadSheetsReader() : undefined });
  const rows = o.rows as any[];
  const usable = rows.filter((r) => r.date && r.amount && r.direction);
  const chk = checkStatement(usable.map((r) => ({ index: r.row_index, date: r.date, amount: r.amount, direction: r.direction, balance: r.balance ?? null, flagged: false })));
  const rev = rows.filter((r) => r.route === "review");
  const sum = (d: string) => Math.round(usable.filter((r) => r.direction === d).reduce((t, r) => t + r.amount, 0) * 100) / 100;
  console.log("SYN", name, "kind", o.kind, "docKind", o.documentKind, "rows", rows.length, "review", rev.length, "in", sum("in"), "out", sum("out"), "dates", usable[0]?.date, usable.at(-1)?.date, "check", chk.status, "|", chk.headline, "err", o.error ? JSON.stringify(o.error).slice(0, 200) : "");
  for (const r of rev.slice(0, 4)) console.log("SYN rev", r.date, r.amount, r.reason, String(r.raw_text).slice(0, 80));
});
