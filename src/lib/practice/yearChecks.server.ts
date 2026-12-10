/**
 * Runs the year-end checks for one client from the files already on it: the Day Book, the Trial Balance and masters, the GSTR-1 report
 * and the AIS read text. Nothing is uploaded again. A check whose file is not on the client comes back blocked, naming the file.
 */
import { fetchAll, type Db, type FirmContext } from "./db.server";
import { BUCKET } from "./documents.server";
import { integrityNotes, loadVouchers } from "./reviewChecks.server";
import { clientGstFiles } from "./gstFiles.server";
import { detectWorkbook, monthsIn, readPortalReport } from "./gst/reports";
import { sumInvoices } from "./gst/returns";
import { readTrialBalance, readLedgerMasters } from "./review/trialBalance";
import { readGstr3bAnnual } from "./gst/reports";
import { booksTds } from "./tax/tds";
import { dayBookAgainstTrialBalance, entityFromName, readAis, runYearChecks, type Ais, type Gstr1Month, type YearCheck } from "./review/yearChecks";

export interface YearChecksResult { checks: YearCheck[]; from: Record<string, string>; vouchers: number; notes: string[] }

/** The GSTR-1 behind the sales check: found by what the sheet holds (not by its file name), the most complete one wins, a file that failed to read is never preferred over one that read, and one that covers fewer than 12 months is called partial. */
async function gstr1Months(db: Db, ctx: FirmContext, businessId: string): Promise<{ months: Gstr1Month[]; name: string; partial: string | null } | null> {
  const docs = await fetchAll<{ original_filename: string | null; storage_path: string | null; extract_status: string | null }>((from, to) =>
    db.from("ca_document_extractions").select("original_filename, storage_path, extract_status").eq("ca_firm_id", ctx.firmId).eq("business_id", businessId).neq("extract_status", "archived").order("created_at", { ascending: false }).range(from, to));
  const files = docs.filter((d) => d.storage_path && /\.xlsx?$/i.test(d.original_filename ?? ""));
  const XLSX = await import("xlsx");
  let best: { months: Gstr1Month[]; name: string; failed: boolean } | null = null;
  for (const d of files) {
    const dl = await db.storage.from(BUCKET).download(d.storage_path!);
    if (dl.error || !dl.data) continue;
    try {
      const bytes = new Uint8Array(await dl.data.arrayBuffer());
      const head = XLSX.read(bytes, { type: "array", raw: false, sheetRows: 12 });
      const peek = detectWorkbook(head.SheetNames.map((name) => ({ name, rows: XLSX.utils.sheet_to_json<string[]>(head.Sheets[name]!, { header: 1, raw: false, defval: "" }) })));
      if (peek.kind !== "gstr1_report") continue;
      const wb = XLSX.read(bytes, { type: "array", raw: false });
      const sheets = wb.SheetNames.map((name) => ({ name, rows: XLSX.utils.sheet_to_json<string[]>(wb.Sheets[name]!, { header: 1, raw: false, defval: "" }) }));
      const w = detectWorkbook(sheets);
      const rows = sheets.find((s) => s.name === w.sheet)!.rows;
      const months = monthsIn(rows).map((month) => { const t = sumInvoices(readPortalReport(rows, { month, kind: "gstr1" }).invoices); return { month, taxable: t.taxable, tax: t.igst + t.cgst + t.sgst + t.cess }; });
      if (!months.length) continue;
      const failed = d.extract_status === "failed";
      const cand = { months, name: d.original_filename ?? "GSTR-1", failed };
      // A read file beats a failed one; then the one covering more months; ties go to the newest (the list is newest first).
      if (!best || (best.failed && !failed) || (best.failed === failed && months.length > best.months.length)) best = cand;
    } catch { /* a file that cannot be read is skipped */ }
  }
  if (!best) return null;
  const partial = best.failed ? `${best.name} did not read cleanly, so the GSTR-1 side is incomplete. Upload the full-year GSTR-1 again.` : best.months.length < 12 ? `${best.name} covers ${best.months.length} of 12 months, so months it does not hold show as unfiled.` : null;
  return { months: best.months, name: best.name, partial };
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
    db.from("ca_clients").select("client_name, entity_type, entity_subtype").eq("ca_firm_id", ctx.firmId).eq("business_id", businessId).maybeSingle(),
  ]);
  const tb = gst.rows.trial_balance ? readTrialBalance(gst.rows.trial_balance) : null;
  const masters = gst.rows.ledger_masters ? readLedgerMasters(gst.rows.ledger_masters) : [];
  const dayNames = [...new Set(vouchers.flatMap((v) => v.legs.map((l) => l.ledger)))];
  const ledgers: { name: string; group?: string | null }[] = tb?.ledgers.length ? tb.ledgers.map((l) => ({ name: l.name, group: l.group })) : masters.length ? masters.map((m) => ({ name: m.name, group: m.group })) : dayNames.map((name) => ({ name }));
  const tdsLedgers = ledgers.filter((l) => /tds.*receivable|receivable.*tds|tcs.*receivable/i.test(l.name) || /tds receivable/i.test(l.group ?? "")).map((l) => l.name);
  const tdsInBooks = vouchers.length && tdsLedgers.length ? booksTds(vouchers, tdsLedgers).total : null;
  const c = client.data as { client_name?: string; entity_type?: string; entity_subtype?: string | null } | null;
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
    entity: entityFromName(c?.client_name, c?.entity_type, c?.entity_subtype),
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
  // A partial GSTR-1 is said to be partial, on the check itself, so a difference caused by missing months is not read as a real one.
  if (g1?.partial) for (const c of checks) if (c.id === "sales_vs_gstr1") { c.summary = `Partial GSTR-1: ${g1.partial} ${c.summary}`; if (c.status === "clear") c.status = "findings"; }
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
    const inr = (n: number) => `₹${Math.abs(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}${n < 0 ? " Cr" : " Dr"}`;
    notes.push(`Day Book against the Trial Balance: ${tie.agree} of ${tie.compared} ledgers agree${tie.differ.length ? `; ${tie.differ.length} differ (largest: ${tie.differ.slice(0, 3).map((d) => `${d.ledger} ${inr(d.diff)}`).join(", ")})` : ""}.`);
    if (tie.cash) notes.push(`Cash-in-hand movement: Day Book ${inr(tie.cash.books)}, Trial Balance ${inr(tie.cash.tb)}${Math.abs(tie.cash.books - tie.cash.tb) < 1 ? ", agree" : ", DIFFERENT"}.`);
    if (tie.sales) notes.push(`Sales: Day Book ${inr(tie.sales.books)}, Trial Balance ${inr(tie.sales.tb)}${Math.abs(tie.sales.books - tie.sales.tb) < 1 ? ", agree" : ", DIFFERENT"}.`);
  }
  return { checks, from, vouchers: vouchers.length, notes };
}
