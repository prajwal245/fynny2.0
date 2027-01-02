/**
 * Reads an uploaded GST file in the browser: a GSTR-2B JSON from the portal, or an Excel/CSV register or GSTR-2B download.
 * The file never leaves the machine; the page works on what this returns.
 */
import { sheetRows } from "@/lib/practice/extract/workbook";
import { readGstr2bJson, readInvoiceRows, type ReadInvoices } from "./invoices";

function readAs<T>(file: Blob, how: "text" | "buffer"): Promise<T> {
  // Blob.text()/arrayBuffer() are missing in some older browsers; FileReader works everywhere.
  if (how === "text" && typeof file.text === "function") return file.text() as Promise<T>;
  if (how === "buffer" && typeof file.arrayBuffer === "function") return file.arrayBuffer() as Promise<T>;
  return new Promise<T>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as T);
    r.onerror = () => reject(r.error ?? new Error("read failed"));
    if (how === "text") r.readAsText(file);
    else r.readAsArrayBuffer(file);
  });
}

/** The invoice sheets of a workbook: the portal's B2B then credit notes (one sheet each), else the first sheet that reads as an invoice table. */
export function readInvoicesFromSheets(sheets: { name: string; rows: string[][] }[]): ReadInvoices {
  const order = [...sheets].sort((a, b) => rank(a.name) - rank(b.name));
  const all: ReadInvoices = { invoices: [], period: null, ownGstin: null, notes: [] };
  const unread: string[] = [];
  for (const sh of order) {
    // Once the invoice sheets have been read, a summary or read-me sheet adds nothing: reading it would add its lines as invoices.
    if (all.invoices.length && !/b2b|cdn/i.test(sh.name)) break;
    const r = readInvoiceRows(sh.rows, { sheet: sheets.length > 1 ? sh.name : undefined });
    if (!r.invoices.length) { unread.push(...r.notes); continue; }
    all.invoices.push(...r.invoices);
    all.period = all.period ?? r.period;
    all.ownGstin = all.ownGstin ?? r.ownGstin;
    all.notes.push(...r.notes);
    // A plain register has one table. The portal workbook has B2B and credit notes: keep reading those two, not the summary or exempt sheets.
    if (!/b2b|cdn/i.test(sh.name)) break;
  }
  // Nothing read: say why, instead of returning an empty answer with no note.
  if (!all.invoices.length && unread.length) all.notes.push(...[...new Set(unread)]);
  return all;
}

const empty = (note: string): ReadInvoices => ({ invoices: [], period: null, ownGstin: null, notes: [note] });

export async function readGstFile(file: File): Promise<ReadInvoices> {
  const name = file.name.toLowerCase();
  if (file.size > 25 * 1024 * 1024) return empty("This file is larger than 25 MB. Split it by month and try again.");
  try {
    if (name.endsWith(".json")) return readGstr2bJson(await readAs<string>(file, "text"));
    const XLSX = await import("xlsx");
    const wb = XLSX.read(await readAs<ArrayBuffer>(file, "buffer"), { type: "array", cellDates: true, raw: false });
    // The portal's GSTR-2B workbook has one sheet per section: take the invoice sheets (B2B, then credit notes), else the first sheet that reads.
    const sheets = wb.SheetNames.map((n) => ({ name: n, rows: sheetRows(XLSX as never, wb.Sheets[n]!) }));
    const all = readInvoicesFromSheets(sheets);
    if (!all.invoices.length) {
      // C14: a Day Book lists vouchers, not invoices. Say so and say where it is read, instead of "no invoice table".
      const top = wb.SheetNames.flatMap((n) => sheetRows(XLSX as never, wb.Sheets[n]!).slice(0, 12).map((r) => r.join(" "))).join(" ");
      if (/\bday ?book\b/i.test(top) || (/particulars/i.test(top) && /vch\s*type|voucher type/i.test(top)))
        return empty("This is a Tally Day Book: it lists vouchers, not invoices. Upload it on Documents, then choose the client and month above and use Fill from Day Book, which reads sales and purchase vouchers by voucher type.");
    }
    if (!all.invoices.length) return empty("No invoice table found in this file. It needs a heading row with the invoice number and the taxable value or tax columns.");
    return all;
  } catch (e) {
    return empty(`This file could not be read (${(e as Error).message}). Save it as .xlsx, .csv or the GSTR-2B .json and try again.`);
  }
}

function rank(sheet: string): number {
  const s = sheet.toLowerCase();
  if (/^b2b$|b2b\b(?!a)/.test(s) && !/b2ba/.test(s)) return 0;
  if (/cdnr?\b(?!a)/.test(s) && !/cdnra/.test(s)) return 1;
  if (/read|summary|help|itc/.test(s)) return 9;
  return 5;
}

/** CSV of a worklist, safe to open in Excel (formula characters are neutralised). */
export function toCsv(head: string[], rows: (string | number | null)[][]): string {
  const cell = (v: string | number | null) => {
    let s = v === null ? "" : String(v);
    if (/^[=+\-@]/.test(s) && typeof v === "string") s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
}
