/**
 * Runs the year-end checks for one client from the files already on it: the Day Book, the Trial Balance and masters, the GSTR-1 report
 * and the AIS read text. Nothing is uploaded again. A check whose file is not on the client comes back blocked, naming the file.
 */
import { sheetRows } from "@/lib/practice/extract/workbook";
import { clientMeta, type Db, type FirmContext } from "./db.server";
import { BUCKET } from "./documents.server";
import { integrityNotes, loadVouchers } from "./reviewChecks.server";
import { looksLikeGstr1Software, readGstr1Software } from "./gst/gstr1Software";
import { clientGstFiles } from "./gstFiles.server";
import { detectWorkbook, monthsIn, readPortalReport } from "./gst/reports";
import { sumInvoices } from "./gst/returns";
import { readTrialBalance, readLedgerMasters } from "./review/trialBalance";
import { readGstr3bAnnual } from "./gst/reports";
import { booksTds } from "./tax/tds";
import { dayBookAgainstTrialBalance, entityFromName, readAis, runYearChecks, type Ais, type Gstr1Month, type YearCheck } from "./review/yearChecks";

export interface YearChecksResult { checks: YearCheck[]; from: Record<string, string>; vouchers: number; notes: string[] }

type G1 = { months: Gstr1Month[]; name: string; read?: string } | null;
async function gstr1Months(db: Db, ctx: FirmContext, businessId: string): Promise<G1> {
  const { data: stamp } = await db.from("ca_document_extractions").select("id, extract_finished_at").eq("ca_firm_id", ctx.firmId).eq("business_id", businessId).not("extract_status", "in", "(archived,failed)").limit(200);
  const key = `gstr1|${ctx.firmId}|${businessId}|${((stamp ?? []) as { id: string; extract_finished_at: string | null }[]).map((d) => `${d.id}:${d.extract_finished_at}`).sort().join(",")}`;
  const { memoAsync } = await import("./memo.server");
  return memoAsync(key, 10 * 60_000, () => gstr1MonthsUncached(db, ctx, businessId));
}

async function gstr1MonthsUncached(db: Db, ctx: FirmContext, businessId: string): Promise<G1> {
  const { data } = await db.from("ca_document_extractions").select("original_filename, storage_path").eq("ca_firm_id", ctx.firmId).eq("business_id", businessId).not("extract_status", "in", "(archived,failed)").order("created_at", { ascending: false }).limit(200);
  const docs = ((data ?? []) as { original_filename: string | null; storage_path: string | null }[]).filter((d) => d.storage_path && /gstr[\s_-]?1|sales|party|invoice|outward/i.test(d.original_filename ?? "") && /\.xlsx?$/i.test(d.original_filename ?? ""));
  const XLSX = await import("xlsx");
  for (const d of docs) {
    const dl = await db.storage.from(BUCKET).download(d.storage_path!);
    if (dl.error || !dl.data) continue;
    try {
      const wb = XLSX.read(new Uint8Array(await dl.data.arrayBuffer()), { type: "array", raw: false });
      const sheets = wb.SheetNames.map((name) => ({ name, rows: sheetRows(XLSX as never, wb.Sheets[name]!) }));
      if (looksLikeGstr1Software(sheets)) {
        const sw = readGstr1Software(sheets);
        if (sw?.months.length) return { months: sw.months, name: d.original_filename ?? "GSTR-1", read: sw.tables.map((t) => `${t.sheet}: ${t.rows} rows`).join(", ") };
      }
      const w = detectWorkbook(sheets);
      if (w.kind !== "gstr1_report") continue;
      const rows = sheets.find((s) => s.name === w.sheet)!.rows;
      const months = monthsIn(rows).map((month) => { const t = sumInvoices(readPortalReport(rows, { month, kind: "gstr1" }).invoices); return { month, taxable: t.taxable, tax: t.igst + t.cgst + t.sgst + t.cess }; });
      if (months.length) return { months, name: d.original_filename ?? "GSTR-1" };
    } catch { /* a file that cannot be read is skipped */ }
  }
  return null;
}

async function aisOf(db: Db, ctx: FirmContext, businessId: string): Promise<{ ais: Ais; name: string } | null> {
  const { data } = await db.from("ca_document_extractions").select("original_filename, preview:extracted->>text_preview, kind:extracted->>reference_kind").eq("ca_firm_id", ctx.firmId).eq("business_id", businessId).neq("extract_status", "archived").limit(200);
  const hit = ((data ?? []) as { original_filename: string | null; preview: string | null; kind: string | null }[]).find((d) => d.kind === "ais" || /\bais\b/i.test(d.original_filename ?? ""));
  if (!hit) return null;
  return { ais: readAis(hit.preview ?? ""), name: hit.original_filename ?? "AIS" };
}

export async function clientYearChecks(db: Db, ctx: FirmContext, businessId: string): Promise<YearChecksResult> {
  const [{ vouchers, names: bookNames, integrity }, gst, g1, ais, client] = await Promise.all([
    loadVouchers(db, ctx, businessId),
    clientGstFiles(db, ctx, businessId, ["trial_balance", "ledger_masters", "gstr3b_annual"]),
    gstr1Months(db, ctx, businessId),
    aisOf(db, ctx, businessId),
    db.from("ca_clients").select("client_name, entity_type, entity_subtype, notes").eq("ca_firm_id", ctx.firmId).eq("business_id", businessId).maybeSingle(),
  ]);
  const tb = gst.rows.trial_balance ? readTrialBalance(gst.rows.trial_balance, gst.layout.trial_balance?.indent, gst.layout.trial_balance?.bold) : null;
  const masters = gst.rows.ledger_masters ? readLedgerMasters(gst.rows.ledger_masters) : [];
  const dayNames = [...new Set(vouchers.flatMap((v) => v.legs.map((l) => l.ledger)))];
  const ledgers: { name: string; group?: string | null }[] = tb?.ledgers.length ? tb.ledgers.map((l) => ({ name: l.name, group: l.group })) : masters.length ? masters.map((m) => ({ name: m.name, group: m.group })) : dayNames.map((name) => ({ name }));
  const tdsLedgers = ledgers.filter((l) => /tds.*receivable|receivable.*tds|tcs.*receivable/i.test(l.name) || /tds receivable/i.test(l.group ?? "")).map((l) => l.name);
  const tdsInBooks = vouchers.length && tdsLedgers.length ? booksTds(vouchers, tdsLedgers).total : null;
  const c = client.data as { client_name?: string; entity_type?: string; entity_subtype?: string | null; notes?: string | null } | null;
  // The app records the entity type in the client's notes; the column kept its default ("Private Limited") for every client saved before it was kept in step.
  const chosen = (clientMeta(c?.notes ?? null) as { entityType?: string }).entityType;
  // GSTR-3B 3.1(d) for each month of the year the Day Book covers, from the annual 3B report when it is on file.
  const dayDates = vouchers.map((v) => v.date).sort();
  const fyYear = dayDates.length ? (Number(dayDates[0]!.slice(5, 7)) >= 4 ? Number(dayDates[0]!.slice(0, 4)) : Number(dayDates[0]!.slice(0, 4)) - 1) : null;
  const rcmReturns = gst.rows.gstr3b_annual && fyYear
    ? Array.from({ length: 12 }, (_, i) => { const m = (3 + i) % 12 + 1; const y = m >= 4 ? fyYear : fyYear + 1; return `${y}-${String(m).padStart(2, "0")}`; })
        .map((month) => { const r = readGstr3bAnnual(gst.rows.gstr3b_annual!, month).rcm; return { month, tax: r.igst + r.cgst + r.sgst + r.cess }; })
    : null;
  const checks = runYearChecks({
    rcmReturns,
    vouchers, tb: tb?.ledgers.length ? tb : null, ledgers, gstr1: g1?.months ?? null, ais: ais?.ais ?? null, tdsInBooks,
    entity: entityFromName(c?.client_name, chosen || c?.entity_type, chosen ? null : c?.entity_subtype),
  });
  const dayBook = bookNames.length ? `Day Book: ${bookNames.join("; ")}` : null;
  const src = (...x: (string | null | undefined)[]) => x.filter((v): v is string => !!v);
  const tbName = gst.from.trial_balance ? `Trial Balance: ${gst.from.trial_balance.name}` : null;
  const sources: Record<string, string[]> = {
    sales_vs_gstr1: src(dayBook, g1 && `GSTR-1: ${g1.name}`, tbName && "Sales ledgers taken from the Trial Balance groups"),
    rcm: src(dayBook, gst.from.gstr3b_annual && `GSTR-3B annual report: ${gst.from.gstr3b_annual.name}`),
    ais_vs_books: src(dayBook, ais && `AIS: ${ais.name}`),
    chart_of_accounts: src(tbName ?? dayBook),
    opened_closed: src(tbName, dayBook),
    unchanged_balances: src(tbName, dayBook),
    closed_by_journal: src(tbName, dayBook),
  };
  for (const c of checks) c.sources = sources[c.id] ?? [];
  // A Day Book that could not be read in full gives no figure: the checks that rest on it say why instead of showing a wrong one.
  if (integrity.problem) {
    for (const c of checks) {
      if (c.status === "blocked" && !vouchers.length) { c.needs = ["a Day Book that can be read in full"]; c.summary = `Not checked. ${integrity.problem}`; }
    }
  }
  const from: Record<string, string> = {};
  if (gst.from.trial_balance) from["Trial Balance"] = gst.from.trial_balance.name;
  if (g1) from["GSTR-1"] = g1.name;
  if (ais) from["AIS"] = ais.name;
  // The proof that every voucher was read once: the Day Book against the Trial Balance, ledger by ledger, with cash and sales named.
  const notes = integrityNotes(integrity);
  if (tb?.ledgers.length && vouchers.length) {
    const tie = dayBookAgainstTrialBalance(vouchers, tb);
    for (const n of tb.notes.filter((x) => /Trial Balances one below|group-level/.test(x))) notes.push(n);
    if (tie.groupLevel) return { checks, from, vouchers: vouchers.length, notes };
    const inr = (n: number) => `₹${Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${n < 0 ? " Cr" : " Dr"}`;
    notes.push(`Day Book against the Trial Balance: ${tie.agree} of ${tie.compared} ledgers agree${tie.notLedgers?.length ? `; ${tie.notLedgers.length} line${tie.notLedgers.length === 1 ? " is" : "s are"} a group or stock figure, not a ledger, and not compared (${tie.notLedgers.slice(0, 4).join(", ")})` : ""}${tie.differ.length ? `; ${tie.differ.length} differ (largest: ${tie.differ.slice(0, 3).map((d) => `${d.ledger} ${inr(d.diff)}`).join(", ")})` : ""}.`);
    if (tie.cash) notes.push(`Cash-in-hand movement: Day Book ${inr(tie.cash.books)}, Trial Balance ${inr(tie.cash.tb)}${Math.abs(tie.cash.books - tie.cash.tb) < 1 ? ", agree" : ", DIFFERENT"}.`);
    if (tie.sales) notes.push(`Sales: Day Book ${inr(tie.sales.books)}, Trial Balance ${inr(tie.sales.tb)}${Math.abs(tie.sales.books - tie.sales.tb) < 1 ? ", agree" : ", DIFFERENT"}.`);
  }
  return { checks, from, vouchers: vouchers.length, notes };
}
