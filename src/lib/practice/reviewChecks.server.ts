/**
 * Review checks on a client's prepared books, read from the Day Books already uploaded (Tally Excel). Read-only: nothing here writes to
 * the books or to the client's records. Each Day Book file is read once; the same voucher appearing in two overlapping files counts once.
 */
import { createHash } from "node:crypto";
import { rupees } from "@/lib/format";
import { sheetRows } from "@/lib/practice/extract/workbook";
import type { Db, FirmContext } from "./db.server";
import { BUCKET } from "./documents.server";
import { booksExportKind, dayBookProblem, readDayBook, voucherIdentity, type DayBookRead, type SetAside, type Voucher } from "./review/dayBook";
import { reviewCash, type CashReview } from "./review/cash";
import { adjustmentRegister, type AdjustmentRow } from "./review/adjustments";
import { nearDuplicates, suggestLedgerMap, type MapSuggestion } from "./review/ledgerMap";

export interface ReviewChecks {
  files: number;
  vouchers: number;
  from: string | null;
  to: string | null;
  cash: CashReview;
  adjustments: AdjustmentRow[];
  adjustmentsTotal: number;
  ledgerMap: MapSuggestion[];
  duplicates: [string, string][];
  notes: string[];
  /** Vouchers in the file against vouchers read, and what was set aside (Optional, Memorandum, Cancelled). */
  integrity: DayBookIntegrity;
}

/** What the Day Books on file held, across every file: vouchers in the file against vouchers read, and what was set aside. */
export interface DayBookIntegrity {
  inFile: number;
  read: number;
  unreadableDate: number;
  setAside: Record<SetAside, { count: number; amount: number }>;
  /** Set when the file cannot be trusted; nothing is calculated from it. */
  problem: string | null;
  /** Files whose content is identical to one already read: read once, not counted again. */
  identicalCopies?: string[];
}

type Loaded = { vouchers: Voucher[]; files: number; names: string[]; integrity: DayBookIntegrity };
/** Reading a year of Day Book vouchers from Excel costs seconds of CPU: the same files give the same vouchers, so a warm server keeps them for ten minutes. */
export async function loadVouchers(db: Db, ctx: FirmContext, businessId: string): Promise<Loaded> {
  const { data: stamp } = await db
    .from("ca_document_extractions")
    .select("id, storage_path, extract_finished_at")
    .eq("ca_firm_id", ctx.firmId)
    .eq("business_id", businessId)
    .eq("side", "books")
    .limit(100);
  const key = `vouchers|${ctx.firmId}|${businessId}|${((stamp ?? []) as { id: string; storage_path: string | null; extract_finished_at: string | null }[]).map((d) => `${d.id}:${d.storage_path}:${d.extract_finished_at}`).sort().join(",")}`;
  const { memoAsync } = await import("./memo.server");
  return memoAsync(key, 10 * 60_000, () => loadVouchersUncached(db, ctx, businessId));
}

async function loadVouchersUncached(db: Db, ctx: FirmContext, businessId: string): Promise<Loaded> {
  const { data } = await db
    .from("ca_document_extractions")
    .select("id, original_filename, storage_path, side")
    .eq("ca_firm_id", ctx.firmId)
    .eq("business_id", businessId)
    .eq("side", "books")
    .limit(100);
  const docs = ((data ?? []) as { original_filename: string | null; storage_path: string | null }[]).filter((d) => d.storage_path && /\.(xlsx|xls)$/i.test(d.original_filename ?? ""));
  const byId = new Map<string, Voucher>();
  const seenFiles = new Map<string, string>();
  const identicalCopies: string[] = [];
  let files = 0;
  const names: string[] = [];
  const integrity: DayBookIntegrity = { inFile: 0, read: 0, unreadableDate: 0, setAside: { optional: { count: 0, amount: 0 }, memorandum: { count: 0, amount: 0 }, cancelled: { count: 0, amount: 0 } }, problem: null };
  for (const d of docs) {
    const dl = await db.storage.from(BUCKET).download(d.storage_path!);
    if (dl.error || !dl.data) continue;
    const XLSX = await import("xlsx");
    const wb = XLSX.read(new Uint8Array(await dl.data.arrayBuffer()), { type: "array", raw: false });
    let read: DayBookRead | null = null;
    let rows: string[][] = [];
    for (const name of wb.SheetNames) {
      rows = sheetRows(XLSX as never, wb.Sheets[name]!);
      read = readDayBook(rows);
      if (read.inFile) break;
    }
    if (!read || !read.inFile) continue;
    const got = read.vouchers;
    // A bank or party ledger extract is not a Day Book: its entries are already in the Day Book, so reading it would count them twice.
    if (got.length && booksExportKind(rows, got) === "ledger") continue;
    // The same Day Book uploaded twice is read once. Its vouchers were already de-duplicated by identity, but its counts
    // (in file, read, Optional) would otherwise be added a second time.
    const fingerprint = createHash("sha1")
      .update(`${read.inFile}|${read.read}|${read.unreadableDate}|${read.setAside.optional.count}|${read.setAside.memorandum.count}|${read.setAside.cancelled.count}|${got.map(voucherIdentity).sort().join("~")}`)
      .digest("hex");
    const original = seenFiles.get(fingerprint);
    if (original) { identicalCopies.push(`${d.original_filename ?? "Day Book"} (same as ${original})`); continue; }
    seenFiles.set(fingerprint, d.original_filename ?? "Day Book");
    files++;
    names.push(d.original_filename ?? "Day Book");
    integrity.inFile += read.inFile; integrity.read += read.read; integrity.unreadableDate += read.unreadableDate;
    for (const k of Object.keys(integrity.setAside) as SetAside[]) { integrity.setAside[k].count += read.setAside[k].count; integrity.setAside[k].amount += read.setAside[k].amount; }
    const problem = dayBookProblem(read, `The Day Book "${d.original_filename ?? "file"}"`);
    if (problem) { integrity.problem = integrity.problem ?? problem; continue; }
    for (const v of got) {
      const k = voucherIdentity(v);
      const have = byId.get(k);
      if (!have || v.legs.length > have.legs.length) byId.set(k, v);
    }
  }
  const vouchers = [...byId.values()].sort((a, b) => a.date.localeCompare(b.date) || a.row - b.row);
  if (identicalCopies.length) integrity.identicalCopies = identicalCopies;
  return { vouchers, files, names, integrity };
}

export async function runReviewChecks(db: Db, ctx: FirmContext, businessId: string, opts: { openingCash?: number | null } = {}): Promise<ReviewChecks> {
  const { vouchers, files, integrity } = await loadVouchers(db, ctx, businessId);
  const dates = vouchers.map((v) => v.date).sort();
  const adj = adjustmentRegister(vouchers);
  const names = [...new Set(vouchers.flatMap((v) => v.legs.map((l) => l.ledger)))].sort();
  return {
    files,
    vouchers: vouchers.length,
    from: dates[0] ?? null,
    to: dates[dates.length - 1] ?? null,
    cash: reviewCash(vouchers, { opening: opts.openingCash ?? null }),
    adjustments: adj.slice(0, 600),
    adjustmentsTotal: adj.length,
    ledgerMap: suggestLedgerMap(names.map((name) => ({ name }))),
    duplicates: nearDuplicates(names),
    notes: [...(files ? [] : ["No Tally Day Book (Excel) is on file for this client. Upload the Day Book to run these checks."]), ...integrityNotes(integrity)],
    integrity,
  };
}

/** The vouchers that touch the GST ledgers (output, input, carry-forward, reverse charge, set-off and payment), for the set-off and reverse charge checks. */
export async function gstLedgerVouchers(db: Db, ctx: FirmContext, businessId: string): Promise<{ vouchers: Voucher[]; files: number }> {
  const { vouchers, files } = await loadVouchers(db, ctx, businessId);
  const names = [...new Set(vouchers.flatMap((v) => v.legs.map((l) => l.ledger)))];
  const gst = new Set(suggestLedgerMap(names.map((name) => ({ name }))).filter((m) => ["input_tax", "input_tax_carry_forward", "output_tax", "rcm_liability", "rcm_input", "gst_payment"].includes(m.family)).map((m) => m.ledger));
  return { vouchers: vouchers.filter((v) => v.legs.some((l) => gst.has(l.ledger))).slice(0, 6000), files };
}

const inrN = rupees;
const ASIDE_WORD = { optional: "Optional", memorandum: "Memorandum", cancelled: "Cancelled" } as const;

/** What to tell the user about the Day Book itself: why nothing was calculated, and what was set aside and not counted. */
export function integrityNotes(i: DayBookIntegrity): string[] {
  const out: string[] = [];
  if (i.problem) out.push(i.problem);
  else if (i.inFile) out.push(`${i.read.toLocaleString("en-IN")} of ${i.inFile.toLocaleString("en-IN")} vouchers in the file were read.`);
  if (i.identicalCopies?.length) out.push(`${i.identicalCopies.length} identical cop${i.identicalCopies.length === 1 ? "y" : "ies"} of a Day Book ${i.identicalCopies.length === 1 ? "was" : "were"} read once and not counted again: ${i.identicalCopies.join("; ")}.`);
  for (const k of Object.keys(ASIDE_WORD) as SetAside[]) if (i.setAside[k].count) { const n = i.setAside[k].count; out.push(`${n.toLocaleString("en-IN")} ${ASIDE_WORD[k]} voucher${n === 1 ? "" : "s"} (${inrN(i.setAside[k].amount)}) ${n === 1 ? "was" : "were"} set aside: ${n === 1 ? "it does" : "they do"} not post to the books, so cash, sales and tax do not include ${n === 1 ? "it" : "them"}.`); }
  return out;
}
