/**
 * Reads an Excel workbook into rows the way a person sees them, and fast.
 *
 * Two facts about real exports drove this:
 *  1. GST-software and Tally workbooks often declare a sheet range such as A1:XFC1725: formatting runs to the last column of the sheet.
 *     Reading that range builds 16,000 cells for each of the rows, which is why a 573 KB GSTR-1 workbook timed out. The range is
 *     tightened to the cells that actually hold something before any row is built.
 *  2. A Tally Trial Balance shows Dr or Cr only in the number format ("97,31,436.07 Cr") and shows groups against ledgers only by bold
 *     and indent. The formatted text is read (not the bare number, which loses the side), and the indent of the first column is returned
 *     beside every row, so the tree is read as it is drawn.
 */
import type * as XlsxNs from "xlsx";

type Xlsx = typeof XlsxNs;
type Ws = XlsxNs.WorkSheet;

export interface SheetData {
  name: string;
  /** Formatted text of each cell, as shown in Excel. */
  rows: string[][];
  /** Indent level of the first column of each row (0 when none or unknown), in the same order as `rows`. */
  indent: number[];
  /** Whether the first column of each row is bold. */
  bold: boolean[];
}

/** The range that holds values, or null for an empty sheet. Sets nothing. */
export function usedRange(X: Xlsx, ws: Ws): { s: { r: number; c: number }; e: { r: number; c: number } } | null {
  let r0 = Infinity, c0 = Infinity, r1 = -1, c1 = -1;
  for (const k of Object.keys(ws)) {
    if (k.charCodeAt(0) === 33) continue; // "!ref", "!merges"
    const cell = (ws as Record<string, { v?: unknown; w?: unknown }>)[k];
    if (!cell || (cell.v === undefined || cell.v === null || cell.v === "") && (cell.w === undefined || cell.w === "")) continue;
    const a = X.utils.decode_cell(k);
    if (a.r < r0) r0 = a.r; if (a.r > r1) r1 = a.r; if (a.c < c0) c0 = a.c; if (a.c > c1) c1 = a.c;
  }
  return r1 < 0 ? null : { s: { r: Math.min(r0, 0), c: 0 }, e: { r: r1, c: c1 } };
}

/** Rows of text for one sheet, over the used range only. `raw` keeps numbers as numbers (for CSV-like sheets); default is the formatted text. */
export function sheetRows(X: Xlsx, ws: Ws, opts: { raw?: boolean } = {}): string[][] {
  const used = usedRange(X, ws);
  if (!used) return [];
  ws["!ref"] = X.utils.encode_range(used);
  return X.utils.sheet_to_json<string[]>(ws, { header: 1, raw: opts.raw ?? false, defval: "" });
}

const text = (c: unknown): string => (typeof c === "string" ? c : c instanceof Uint8Array ? new TextDecoder().decode(c) : c == null ? "" : String(c));

interface Styles { bold: boolean[]; xfIndent: number[]; xfFont: number[] }

function parseStyles(xml: string | null): Styles {
  const fonts = [...(xml?.match(/<fonts[\s\S]*?<\/fonts>/)?.[0].match(/<font>[\s\S]*?<\/font>|<font\/>/g) ?? [])].map((f) => /<b\/>|<b\s|<b>/.test(f));
  const xfs = [...(xml?.match(/<cellXfs[\s\S]*?<\/cellXfs>/)?.[0].match(/<xf [^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g) ?? [])];
  return {
    bold: fonts,
    xfIndent: xfs.map((x) => Number(/indent="(\d+)"/.exec(x)?.[1] ?? 0)),
    xfFont: xfs.map((x) => Number(/fontId="(\d+)"/.exec(x)?.[1] ?? 0)),
  };
}

/** Path of each sheet's XML by sheet name, from the workbook and its relationships. */
function sheetPaths(wbXml: string | null, relXml: string | null): Map<string, string> {
  const out = new Map<string, string>();
  const rels = new Map<string, string>();
  for (const m of relXml?.matchAll(/<Relationship [^>]*>/g) ?? []) {
    const id = /Id="([^"]+)"/.exec(m[0])?.[1], target = /Target="([^"]+)"/.exec(m[0])?.[1];
    if (id && target) rels.set(id, target.replace(/^\//, "").replace(/^(?!xl\/)/, "xl/"));
  }
  for (const m of wbXml?.matchAll(/<sheet [^>]*>/g) ?? []) {
    const name = /name="([^"]*)"/.exec(m[0])?.[1], rid = /r:id="([^"]+)"/.exec(m[0])?.[1];
    if (name && rid && rels.get(rid)) out.set(name.replace(/&amp;/g, "&").replace(/&apos;/g, "'").replace(/&quot;/g, '"'), rels.get(rid)!);
  }
  return out;
}

/** Every sheet of the workbook with its rows (formatted text), and the indent and bold of its first column when the file is .xlsx. */
export async function readWorkbook(bytes: Uint8Array): Promise<SheetData[]> {
  const X = (await import("xlsx")) as unknown as Xlsx;
  const wb = X.read(bytes, { type: "array", raw: false, bookFiles: true });
  const files = (wb as unknown as { files?: Record<string, { content?: unknown }> }).files ?? {};
  const get = (k: string) => (files[k] ? text(files[k]!.content) : null);
  const styles = parseStyles(get("xl/styles.xml"));
  const paths = sheetPaths(get("xl/workbook.xml"), get("xl/_rels/workbook.xml.rels"));
  return wb.SheetNames.map((name) => {
    const rows = sheetRows(X, wb.Sheets[name]!);
    const indent = new Array<number>(rows.length).fill(0);
    const bold = new Array<boolean>(rows.length).fill(false);
    const xml = paths.has(name) ? get(paths.get(name)!) : null;
    if (xml) {
      for (const m of xml.matchAll(/<c r="A(\d+)"([^>]*)>/g)) {
        const row = Number(m[1]) - 1;
        if (row >= rows.length) continue;
        const s = Number(/\ss="(\d+)"/.exec(m[2]!)?.[1] ?? 0);
        indent[row] = styles.xfIndent[s] ?? 0;
        bold[row] = styles.bold[styles.xfFont[s] ?? 0] ?? false;
      }
    }
    return { name, rows, indent, bold };
  });
}
