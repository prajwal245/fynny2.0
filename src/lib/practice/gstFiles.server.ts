/**
 * The GST reports a client already has on file, read from the same stored documents every other screen uses, so the GST page shows
 * what was uploaded anywhere (Documents, Data needed, the Close tab) instead of asking for the files again.
 */
import { sheetRows } from "@/lib/practice/extract/workbook";
import type { Db, FirmContext } from "./db.server";
import { BUCKET } from "./documents.server";
import { detectLedgerFile, type LedgerFileKind } from "./gst/ledgers";

export interface ClientGstFiles {
  rows: Partial<Record<LedgerFileKind, string[][]>>;
  /** Which stored file supplied each report, for the "from the client's files" line. */
  from: Partial<Record<LedgerFileKind, { id: string; name: string }>>;
  /** Indent and bold of the first column of a stored Trial Balance: Tally draws the group tree with them. */
  layout: { trial_balance?: { indent: number[]; bold: boolean[] } };
}

/** Large sheets (a full-year Day Book) are not sent whole to the browser; the challan match then waits for the file to be dropped. */
const MAX_ROWS = 40_000;

/** The same stored files give the same reports: a warm server keeps them for ten minutes, keyed by the files and when they were read. */
export async function clientGstFiles(db: Db, ctx: FirmContext, businessId: string, only?: LedgerFileKind[]): Promise<ClientGstFiles> {
  const { data: stamp } = await db
    .from("ca_document_extractions")
    .select("id, extract_status, extract_finished_at")
    .eq("ca_firm_id", ctx.firmId)
    .eq("business_id", businessId)
    .not("extract_status", "in", "(archived,failed)")
    .limit(200);
  const key = `gstfiles|${ctx.firmId}|${businessId}|${(only ?? ["*"]).join("+")}|${((stamp ?? []) as { id: string; extract_finished_at: string | null }[]).map((d) => `${d.id}:${d.extract_finished_at}`).sort().join(",")}`;
  const { memoAsync } = await import("./memo.server");
  return memoAsync(key, 10 * 60_000, () => clientGstFilesUncached(db, ctx, businessId, only));
}

async function clientGstFilesUncached(db: Db, ctx: FirmContext, businessId: string, only?: LedgerFileKind[]): Promise<ClientGstFiles> {
  const { data } = await db
    .from("ca_document_extractions")
    .select("id, original_filename, storage_path, extract_status, created_at")
    .eq("ca_firm_id", ctx.firmId)
    .eq("business_id", businessId)
    .not("extract_status", "in", "(archived,failed)")
    .order("created_at", { ascending: false })
    .limit(200);
  const docs = ((data ?? []) as { id: string; original_filename: string | null; storage_path: string | null }[]).filter((d) => d.storage_path && /\.(xlsx|xls)$/i.test(d.original_filename ?? ""));
  const out: ClientGstFiles = { rows: {}, from: {}, layout: {} };
  const XLSX = await import("xlsx");
  for (const d of docs) {
    // Cheap names first: a Day Book or a ledger extract is not a GST report, and reading it whole would only cost time.
    const dl = await db.storage.from(BUCKET).download(d.storage_path!);
    if (dl.error || !dl.data) continue;
    try {
      const bytes = new Uint8Array(await dl.data.arrayBuffer());
      // Decide what the file is from its first rows only: a year of Day Book vouchers is not parsed to learn that it is one.
      const head = XLSX.read(bytes, { type: "array", raw: false, sheetRows: 16 });
      const peek = detectLedgerFile(head.SheetNames.map((name) => ({ name, rows: sheetRows(XLSX as never, head.Sheets[name]!) })));
      const wanted = peek.filter((f) => !out.rows[f.kind] && (!only || only.includes(f.kind)));
      if (!wanted.length) continue;
      const { readWorkbook } = await import("./extract/workbook");
      const sheets = await readWorkbook(bytes);
      for (const f of detectLedgerFile(sheets)) {
        if (out.rows[f.kind] || (only && !only.includes(f.kind))) continue; // the newest file for each report wins
        const rows = sheets.find((s) => s.name === f.sheet)!.rows;
        if (rows.length > MAX_ROWS) continue;
        out.rows[f.kind] = rows;
        if (f.kind === "trial_balance") { const sh = sheets.find((x) => x.name === f.sheet)!; out.layout.trial_balance = { indent: sh.indent, bold: sh.bold }; }
        out.from[f.kind] = { id: d.id, name: d.original_filename ?? "file" };
      }
    } catch {
      /* a file that cannot be read is skipped, not fatal */
    }
  }
  return out;
}

/** Purchase invoices from the client's Day Book, with GSTINs from the ledger masters when the Trial Balance and masters file is on the client. */
export async function clientDayBookPurchases(db: Db, ctx: FirmContext, businessId: string) {
  const { loadVouchers } = await import("./reviewChecks.server");
  const { purchaseInvoicesFromVouchers } = await import("./gst/dayBookPurchases");
  const { readLedgerMasters } = await import("./review/trialBalance");
  const [{ vouchers, names, integrity }, files] = await Promise.all([loadVouchers(db, ctx, businessId), clientGstFiles(db, ctx, businessId, ["ledger_masters"])]);
  const masters = files.rows.ledger_masters ? readLedgerMasters(files.rows.ledger_masters) : [];
  const gstin = new Map(masters.filter((m) => m.gstin).map((m) => [m.name.toLowerCase(), m.gstin!]));
  const read = purchaseInvoicesFromVouchers(vouchers, (party) => gstin.get(party.toLowerCase()) ?? "");
  return { read, from: names, problem: integrity.problem };
}
