/**
 * What is this workbook? Decided once, from the whole file (every sheet name, the title lines and the headings) before any sheet is
 * chosen or read as a bank statement. The same answer is used by Documents, the year-end checks and the GST returns check, so a
 * file cannot be a GSTR-3B report on one screen and a failed read on another.
 *
 * A GST portal download is a family of sheets (B2B, B2BA, CDNR, ITC Summary, a Read me): it must never be treated as a bank statement
 * whose pieces are joined, and a party name inside it says nothing about whose file it is. Its owner is the GSTIN at the top.
 */
import { detectLedgerFile } from "../gst/ledgers";
import { detectWorkbook } from "../gst/reports";
import { looksLikeGstr1Software, readGstr1Software } from "../gst/gstr1Software";
import { readInvoicesFromSheets } from "../gst/files";
import type { ReadInvoices } from "../gst/invoices";
import { detectRegister, REGISTER_LABELS, summariseRegister, type RegisterKind, type RegisterSummary } from "./registers";
import { round2 } from "../core";

export interface Sheet { name: string; rows: string[][] }

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const GSTIN = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/;
const TWOB_SHEETS = /^(b2b|b2ba|b2b cdnr|cdnr|cdnra|isd|isda|impg|impgsez|itc summary|itc available|itc not available|itc reversal|itc rejected|read me|readme)$/;
const ONEB_SHEETS = /^(b2b|b2cl|b2cs|cdnr|cdnur|exp|at|atadj|exemp|hsn|docs|nil|supeco|b2ba|b2cla|b2csa|cdnra|cdnura|expa|ata|atadja)$/;
const GSTR1_ONLY = /^(b2cl|b2cs|cdnur|exp|at|atadj|exemp|hsn|docs|nil|supeco|b2cla|b2csa|cdnura|expa)$/;

const topText = (s: Sheet, n = 12) => s.rows.slice(0, n).map((r) => r.join(" ")).join(" ").toLowerCase().replace(/\s+/g, " ");

export interface WorkbookIdentity {
  kind: RegisterKind;
  /** The sheet to read the figures from. */
  sheet: Sheet;
  /** In plain words, what told us. */
  why: string;
  /** The GSTIN printed at the top of the file, when there is one. */
  gstin: string | null;
}

/** The taxpayer GSTIN printed in the heading lines (not one inside the invoice table, which belongs to a supplier or a customer). */
export function headerGstin(sheets: Sheet[]): string | null {
  for (const s of sheets) {
    for (const r of s.rows.slice(0, 8)) {
      const line = r.join(" ");
      // A heading line says "GSTIN of the recipient / GSTIN : ...". Skip lines that are table rows (more than a few filled cells).
      if (r.filter((c) => String(c ?? "").trim()).length > 4) continue;
      const m = GSTIN.exec(line.toUpperCase());
      if (m) return m[0];
    }
  }
  return null;
}

export function identifyWorkbook(sheets: Sheet[], filename: string): WorkbookIdentity | null {
  if (!sheets.length) return null;
  const names = sheets.map((s) => key(s.name));
  const gstin = headerGstin(sheets);
  const fname = filename.toLowerCase();
  const byName = (re: RegExp) => sheets.filter((s) => re.test(key(s.name)));
  const pick = (re: RegExp) => sheets.find((s) => re.test(key(s.name)));
  const titleHas = (re: RegExp) => sheets.some((s) => re.test(topText(s)));
  const threeBvs2B = /3b[\s_-]*(vs\.?|v\/s|and|&)?[\s_-]*2b/.test(fname);

  // GSTR-1 as billing software exports it: one sheet per table, the month spelled out. Read by its own adapter, never as a bank statement.
  if (looksLikeGstr1Software(sheets)) return { kind: "gst_sales_register", sheet: sheets.find((x) => /b2b/i.test(x.name)) ?? sheets[0]!, why: "it is a GSTR-1 export with one sheet per table", gstin };

  // The GST portal's own workbooks: sheets named by section.
  const twoB = names.filter((n) => TWOB_SHEETS.test(n)).length;
  const oneB = names.filter((n) => ONEB_SHEETS.test(n)).length;
  const oneOnly = names.filter((n) => GSTR1_ONLY.test(n)).length;
  const has2bWords = titleHas(/gstr[\s-]?2b|auto[\s-]?drafted itc|itc statement/) || /gstr[\s_-]?2b/.test(fname);
  const has1Words = titleHas(/gstr[\s-]?1\b|outward supplies/) || /gstr[\s_-]?1\b/.test(fname);
  if (!threeBvs2B) {
    if (oneOnly >= 2 || (oneB >= 3 && has1Words && !has2bWords))
      return { kind: "gst_sales_register", sheet: pick(/^b2b$/) ?? sheets.find((s) => ONEB_SHEETS.test(key(s.name))) ?? sheets[0]!, why: "its sheets are the GSTR-1 tables (B2B, B2CS, CDNR, HSN …)", gstin };
    if (twoB >= 2 && (has2bWords || names.includes("b2b")))
      return { kind: "gstr2b", sheet: pick(/^b2b$/) ?? sheets.find((s) => TWOB_SHEETS.test(key(s.name)) && !/read ?me/.test(key(s.name))) ?? sheets[0]!, why: "its sheets are the GSTR-2B sections (B2B, CDNR, ITC Summary …)", gstin };
    if (has2bWords && byName(/^b2b/).length) return { kind: "gstr2b", sheet: byName(/^b2b/)[0]!, why: "it is titled GSTR-2B and has a B2B sheet", gstin };
  }

  // The reports the GST side already reads (3B annual, challans, filing status, credit and liability statement, ITC reports).
  const led = detectLedgerFile(sheets);
  const gst3b = led.find((l) => l.kind === "gstr3b_annual");
  if (gst3b) return { kind: "gstr3b", sheet: sheets.find((s) => s.name === gst3b.sheet)!, why: "it is a GSTR-3B annual report", gstin };
  const portal = detectWorkbook(sheets);
  if (portal.kind === "gstr1_report") return { kind: "gst_sales_register", sheet: sheets.find((s) => s.name === portal.sheet)!, why: "its heading row is the GSTR-1 report layout", gstin };
  if (portal.kind === "gstr2b_report") return { kind: "gstr2b", sheet: sheets.find((s) => s.name === portal.sheet)!, why: "its heading row is the GSTR-2B report layout", gstin };

  // One sheet each: the register detector, on every sheet, so the choice does not depend on which sheet comes first.
  for (const s of sheets) {
    const k = detectRegister(s.rows, sheets.length === 1 ? filename : s.name);
    if (k && /^(gstr2b|gstr3b|gst_cash_ledger|gst_credit_ledger|gst_liability_ledger|gst_sales_register|gst_purchase_register|invoice_register)$/.test(k)) return { kind: k, sheet: s, why: `the sheet "${s.name}" reads as ${REGISTER_LABELS[k]}`, gstin };
  }
  return null;
}

/** The register summary for an identified workbook. The register reader keeps its GST checks; a multi-sheet portal workbook adds every invoice sheet. */
export function summariseWorkbook(id: WorkbookIdentity, sheets: Sheet[]): { register: RegisterSummary; read: ReadInvoices | null } {
  const invoiceKinds: RegisterKind[] = ["gstr2b", "gst_sales_register", "gst_purchase_register", "invoice_register"];
  let base: RegisterSummary;
  try { base = summariseRegister(id.kind, id.sheet.rows); } catch { base = { kind: id.kind, label: REGISTER_LABELS[id.kind], entries: 0, totals: [], note: "" }; }
  if (id.kind === "gst_sales_register" && looksLikeGstr1Software(sheets)) {
    const sw = readGstr1Software(sheets);
    if (sw?.months.length) {
      const taxable = round2(sw.months.reduce((n, m) => n + m.taxable, 0)), tax = round2(sw.months.reduce((n, m) => n + m.tax, 0));
      return { read: null, register: { kind: id.kind, label: REGISTER_LABELS[id.kind], entries: sw.tables.reduce((n, t) => n + t.rows, 0), totals: [{ label: "Taxable value", amount: taxable }, { label: "Tax", amount: tax }], note: `GSTR-1 export read table by table (${sw.tables.map((t) => `${t.sheet}: ${t.rows} rows`).join(", ")}); ${sw.months.length} month${sw.months.length === 1 ? "" : "s"} with figures. ${sw.notes.join(" ")}`.trim() } };
    }
  }
  if (!invoiceKinds.includes(id.kind)) return { register: base, read: null };
  // The invoice reader follows two-row headings and every invoice sheet; the generic register reader reads one heading row of one sheet.
  const read = readInvoicesFromSheets(sheets);
  if (!read.invoices.length) return { register: base, read: null };
  const agree = read.invoices.length === base.entries && sheets.length < 2;
  const sum = (f: (i: ReadInvoices["invoices"][number]) => number) => round2(read.invoices.reduce((n, i) => n + f(i), 0));
  return {
    read,
    register: {
      ...base,
      // Checks made on a reading that disagrees with the invoice reader are not shown: their figures could be wrong.
      checks: agree ? base.checks : undefined,
      ...(read.period ? { period: read.period } : {}),
      entries: read.invoices.length,
      totals: [{ label: "Taxable value", amount: sum((i) => i.taxable) }, { label: "Tax", amount: sum((i) => i.igst + i.cgst + i.sgst + i.cess) }],
      note: `${base.note} Read with the invoice reader (${id.why}).${read.period ? ` Period: ${read.period}.` : ""} ${read.notes.join(" ")}`.trim(),
    },
  };
}
