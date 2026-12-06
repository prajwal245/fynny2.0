/**
 * GSTR-1 as GST billing software exports it: one sheet per table (B2B Invoices, B2C Large, B2C Small, CDN, CDNUR, Export, Nil-Exempt),
 * each with the month spelled out ("April") and the financial year in a heading line ("Year:: 2025 - 2026"). The portal's own download has
 * a different layout and is read elsewhere. This adapter returns the month-wise taxable value and tax, with a report of what was read from
 * each table, so the figure can be traced to a sheet.
 */
export interface Gstr1SoftwareRead {
  months: { month: string; taxable: number; tax: number }[];
  tables: { sheet: string; rows: number; taxable: number; tax: number }[];
  notes: string[];
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const n = (v: string | undefined) => { const x = Number(String(v ?? "").replace(/[,₹\s]/g, "")); return Number.isFinite(x) ? x : 0; };
const lc = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

export function looksLikeGstr1Software(sheets: { name: string; rows: string[][] }[]): boolean {
  const title = (r: string[]) => r.some((c) => /^gstr-?1\b/i.test(String(c ?? "").trim()) || /credit note \/ debit note issued/i.test(String(c ?? "")));
  return sheets.some((s) => s.rows.slice(0, 8).some(title)) && sheets.some((s) => s.rows.slice(0, 8).some((r) => lc(r[0]) === "month"));
}

export function readGstr1Software(sheets: { name: string; rows: string[][] }[]): Gstr1SoftwareRead | null {
  const by = new Map<string, { taxable: number; tax: number }>();
  const tables: Gstr1SoftwareRead["tables"] = [];
  const notes: string[] = [];
  for (const s of sheets) {
    // HSN, document and advance tables repeat or sit outside the invoice tables: counting them would double the sales.
    if (/hsn|docu?m|summary|adv|e-?com/i.test(s.name)) continue;
    const hi = s.rows.findIndex((r, i) => i < 12 && lc(r[0]) === "month");
    if (hi < 0) continue;
    const head = s.rows[hi]!.map(lc);
    const col = (...names: string[]) => head.findIndex((h) => names.some((x) => h === x));
    const cTax = col("taxable value"), cI = col("igst"), cC = col("cgst"), cS = col("sgst"), cCess = col("cess");
    if (cTax < 0) continue;
    const cType = head.findIndex((h) => h.startsWith("type of note"));
    const yearText = s.rows.slice(0, hi).flat().find((c) => /^\s*\d{4}\s*-\s*\d{2,4}\s*$/.test(String(c ?? "")));
    const fy = /(\d{4})\s*-\s*(\d{2,4})/.exec(String(yearText ?? ""));
    const startYear = fy ? Number(fy[1]) : null;
    let rows = 0, taxable = 0, tax = 0;
    for (const r of s.rows.slice(hi + 1)) {
      const mi = MONTHS.indexOf(lc(r[0]));
      if (mi < 0) continue;
      if (startYear == null) { notes.push(`${s.name}: no financial year in the heading, so its months could not be placed.`); break; }
      const year = mi >= 3 ? startYear : startYear + 1;
      const sign = cType >= 0 && /credit/i.test(String(r[cType] ?? "")) ? -1 : 1;
      const t = sign * n(r[cTax]);
      const x = sign * (n(r[cI]) + n(r[cC]) + n(r[cS]) + (cCess >= 0 ? n(r[cCess]) : 0));
      const key = `${year}-${String(mi + 1).padStart(2, "0")}`;
      const cur = by.get(key) ?? { taxable: 0, tax: 0 };
      cur.taxable += t; cur.tax += x; by.set(key, cur);
      rows++; taxable += t; tax += x;
    }
    if (rows) tables.push({ sheet: s.name, rows, taxable: Math.round(taxable * 100) / 100, tax: Math.round(tax * 100) / 100 });
  }
  if (!by.size) return null;
  const months = [...by].sort(([a], [b]) => a.localeCompare(b)).map(([month, v]) => ({ month, taxable: Math.round(v.taxable * 100) / 100, tax: Math.round(v.tax * 100) / 100 }));
  return { months, tables, notes };
}
