/**
 * The regression pack: real client files, figures signed by a CA, run before every release.
 *
 * A client folder holds the files exactly as the client sent them, plus `expected.csv` signed off by the CA (never produced by this app):
 *
 *   file,measure,value,period_start,period_end
 *   KVB CA 4850.pdf,lines,1530,,
 *   KVB CA 4850.pdf,debits,10566443.70,,
 *   KVB CA 4850.pdf,credits,10667083.00,,
 *   KVB CA 4850.pdf,side,bank,,
 *   Day Book.xlsx,vouchers,1887,,
 *   ,matched_bank_lines,77,2025-04-01,2025-04-30
 *   ,bank_lines_left,0,2025-04-01,2025-04-30
 *   ,gst_cash_ledger_closing,0,,
 *   ,gst_credit_ledger_closes,yes,,
 *
 * Measures: lines, debits, credits, opening, closing, side (per statement file) · vouchers (per Day Book file) ·
 * matched_bank_lines, bank_lines_left (client, with a period) · gst_cash_ledger_closing, gst_credit_ledger_closes (client).
 *
 * Besides the signed figures, every file is held to rules that need no figure: it leaves a row with a status, a statement that "passed" really tied
 * out, no line was kept with a nil amount, and nothing marked correct while a check failed.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import * as XLSX from "xlsx";

export interface Expect { file: string; measure: string; value: string; start: string; end: string }
export interface FileObservation {
  file: string; side: string; status: string; txns: number; debits: number; credits: number; opening: number | null; closing: number | null;
  verification: string | null; nilAmountLines: number; reviewNoAmount: number; vouchers: number | null; error: string | null;
}
export interface Observations {
  files: FileObservation[];
  recon: Map<string, { matchedBank: number; bankLeft: number }>;
  gst: { cashClosing: number | null; creditCloses: boolean | null };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** A tiny CSV reader: quoted cells, commas inside quotes, one expectation per line. */
export function parseExpected(csv: string): Expect[] {
  const rows = csv.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  const cells = (l: string) => { const out: string[] = []; let cur = "", q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === "," && !q) { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out.map((x) => x.trim()); };
  const head = cells(rows[0] ?? "").map((h) => h.toLowerCase());
  const at = (n: string) => head.indexOf(n);
  return rows.slice(1).map(cells).filter((c) => c.some(Boolean)).map((c) => ({ file: c[at("file")] ?? "", measure: (c[at("measure")] ?? "").toLowerCase(), value: c[at("value")] ?? "", start: c[at("period_start")] ?? "", end: c[at("period_end")] ?? "" }));
}

export function packClients(root: string): string[] {
  if (!root || !existsSync(root)) return [];
  return readdirSync(root).filter((d) => statSync(`${root}/${d}`).isDirectory() && existsSync(`${root}/${d}/expected.csv`));
}

const sheetsOf = (bytes: Uint8Array) => {
  const wb = XLSX.read(bytes, { type: "array", raw: false });
  return wb.SheetNames.map((name) => ({ name, rows: XLSX.utils.sheet_to_json<string[]>(wb.Sheets[name]!, { header: 1, raw: false, defval: "" }) }));
};

/** Reads every file of a client through the same code the product uses, then runs the recon periods the CA signed figures for. */
export async function observe(dir: string, expects: Expect[]): Promise<Observations> {
  const { memoryDb } = await import("../helpers/memoryDb");
  const names = readdirSync(dir).filter((f) => !/^expected\./i.test(f) && statSync(`${dir}/${f}`).isFile());
  const FIRM = "f1", BUS = "b1";
  const sides = new Map(expects.filter((e) => e.measure === "side").map((e) => [e.file, e.value.toLowerCase()]));
  const docs = names.map((f, i) => ({
    id: `d${i + 1}`, ca_firm_id: FIRM, business_id: BUS, original_filename: f, storage_path: `${FIRM}/${BUS}/${i}-${f}`,
    side: sides.get(f) === "bank" ? "bank" : sides.get(f) === "books" ? "books" : /\.pdf$/i.test(f) ? "bank" : "books",
    extract_status: "queued", extract_attempts: 0, file_kind: /\.pdf$/i.test(f) ? "pdf" : /\.csv$/i.test(f) ? "csv" : /\.xml$/i.test(f) ? "xml" : "excel",
    source_type: "upload", classification: "document", created_at: new Date(Date.now() + i).toISOString(),
  }));
  const blobs = Object.fromEntries(docs.map((d) => [d.storage_path, new Uint8Array(readFileSync(`${dir}/${d.original_filename}`))]));
  const { db, tables } = memoryDb({ ca_document_extractions: docs, ca_clients: [{ id: "row1", business_id: BUS, ca_firm_id: FIRM, client_name: "Client" }] }, blobs);
  const { processExtraction } = await import("@/lib/practice/documents.server");
  const errors = new Map<string, string>();
  for (const d of docs) { try { await processExtraction(db, d.id, { trigger: "user", userId: "u1" }); } catch (e) { errors.set(d.id, e instanceof Error ? e.message : String(e)); } }
  const txns = (tables["ca_txns"] ?? []) as Record<string, unknown>[];
  const review = (tables["ca_review_items"] ?? []) as Record<string, unknown>[];
  const dayBook = await import("@/lib/practice/review/dayBook");
  const files: FileObservation[] = (tables["ca_document_extractions"] as Record<string, unknown>[]).map((d) => {
    const mine = txns.filter((t) => t["extraction_id"] === d["id"]);
    const ex = (d["extracted"] ?? {}) as { statement_check?: { status?: string; opening?: number | null; closing?: number | null; headline?: string } };
    const sc = ex.statement_check;
    const name = String(d["original_filename"]);
    let vouchers: number | null = null;
    if (/\.xlsx?$/i.test(name)) { try { vouchers = Math.max(0, ...sheetsOf(blobs[String(d["storage_path"])]!).map((s) => dayBook.readDayBook(s.rows).read)) || null; } catch { vouchers = null; } }
    return {
      file: name, side: String(d["side"]), status: String(d["extract_status"]), txns: mine.length,
      debits: r2(mine.filter((t) => t["direction"] === "out").reduce((n, t) => n + Number(t["amount"]), 0)),
      credits: r2(mine.filter((t) => t["direction"] === "in").reduce((n, t) => n + Number(t["amount"]), 0)),
      opening: sc?.opening ?? null, closing: sc?.closing ?? null, verification: sc?.status ?? null,
      nilAmountLines: mine.filter((t) => !Number(t["amount"])).length,
      reviewNoAmount: review.filter((x) => x["extraction_id"] === d["id"] && /no amount/i.test(String(x["reason"] ?? x["description"] ?? ""))).length,
      vouchers, error: errors.get(String(d["id"])) ?? (d["error_message"] ? String(d["error_message"]) : null),
    };
  });
  // Recon for each period a figure was signed for.
  const recon = new Map<string, { matchedBank: number; bankLeft: number }>();
  const periods = [...new Set(expects.filter((e) => e.start && e.end && /^(matched_bank_lines|bank_lines_left)$/.test(e.measure)).map((e) => `${e.start}|${e.end}`))];
  if (periods.length) {
    const { runRecon } = await import("@/lib/practice/recon.server");
    const ctx = { firmId: FIRM, firmName: "Firm", firmEmail: null, userId: "u1", role: "owner" as const };
    for (const p of periods) {
      const [start, end] = p.split("|") as [string, string];
      await runRecon(db, ctx, BUS, { start, end });
      const bank = txns.filter((t) => t["side"] === "bank" && String(t["txn_date"]).slice(0, 10) >= start && String(t["txn_date"]).slice(0, 10) <= end);
      recon.set(p, { matchedBank: bank.filter((t) => t["match_status"] === "matched").length, bankLeft: bank.filter((t) => t["match_status"] !== "matched" && t["match_status"] !== "ignored").length });
    }
  }
  return { files, recon, gst: await gstObservations(dir, names) };
}

async function gstObservations(dir: string, names: string[]): Promise<Observations["gst"]> {
  const led = await import("@/lib/practice/gst/ledgers");
  const { readTrialBalance } = await import("@/lib/practice/review/trialBalance");
  const { readGstr3bPayment } = await import("@/lib/practice/gst/reports");
  const rows: Partial<Record<string, string[][]>> = {};
  for (const f of names.filter((n) => /\.xlsx?$/i.test(n))) {
    try { const sh = sheetsOf(new Uint8Array(readFileSync(`${dir}/${f}`))); for (const d of led.detectLedgerFile(sh)) rows[d.kind] ??= sh.find((s) => s.name === d.sheet)!.rows; } catch { /* unreadable: not a GST file */ }
  }
  const util = rows["itc_util"] ? led.readItcUtil(rows["itc_util"]) : null;
  const tb = rows["trial_balance"] ? readTrialBalance(rows["trial_balance"]) : null;
  const portalCredit = rows["credit_ledger"] ? led.readPortalLedger(rows["credit_ledger"]) : null;
  const portalCash = rows["cash_ledger"] ? led.readPortalLedger(rows["cash_ledger"]) : null;
  const credit = util && tb ? led.creditLedgerLoop(util, led.inputCreditLedgers(tb.ledgers).map((l) => ({ name: l.name, head: l.head, opening: l.opening, closing: l.closing })), 1, portalCredit) : null;
  const ch = rows["challans"] ? led.readChallans(rows["challans"]) : null;
  const filings = rows["filing_status"] ? led.readFilingStatus(rows["filing_status"]) : [];
  const cash = ch && rows["gstr3b_annual"] && util ? led.cashLedgerLoop(ch.challans, filings, util.months.map((x) => readGstr3bPayment(rows["gstr3b_annual"]!, x.month)), 0, portalCash) : null;
  return { cashClosing: cash ? cash.derivedBalance : null, creditCloses: credit ? credit.ok : null };
}

const num = (s: string) => Number(s.replace(/[,₹\s]/g, ""));
const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

/** Every difference between the CA's signed figures and what the product produced. Empty means the client passes. */
export function compare(expects: Expect[], obs: Observations): string[] {
  const out: string[] = [];
  for (const e of expects) {
    if (e.measure === "side") continue;
    const f = obs.files.find((x) => x.file === e.file);
    const need = (name: string, got: number | null, want: number) => { if (got === null || !near(got, want)) out.push(`${e.file}: ${name} is ${got === null ? "not read" : got}, the CA signed ${want}`); };
    switch (e.measure) {
      case "lines": if (!f) out.push(`${e.file}: no row at all`); else need("lines", f.txns, num(e.value)); break;
      case "debits": if (!f) out.push(`${e.file}: no row at all`); else need("debits", f.debits, num(e.value)); break;
      case "credits": if (!f) out.push(`${e.file}: no row at all`); else need("credits", f.credits, num(e.value)); break;
      case "opening": if (!f) out.push(`${e.file}: no row at all`); else need("opening balance", f.opening, num(e.value)); break;
      case "closing": if (!f) out.push(`${e.file}: no row at all`); else need("closing balance", f.closing, num(e.value)); break;
      case "vouchers": if (!f) out.push(`${e.file}: no row at all`); else need("vouchers", f.vouchers, num(e.value)); break;
      case "matched_bank_lines": { const r = obs.recon.get(`${e.start}|${e.end}`); need(`bank lines matched ${e.start} to ${e.end}`, r ? r.matchedBank : null, num(e.value)); break; }
      case "bank_lines_left": { const r = obs.recon.get(`${e.start}|${e.end}`); need(`bank lines left ${e.start} to ${e.end}`, r ? r.bankLeft : null, num(e.value)); break; }
      case "gst_cash_ledger_closing": need("GST cash ledger closing", obs.gst.cashClosing, num(e.value)); break;
      case "gst_credit_ledger_closes": { const want = /^y/i.test(e.value); if (obs.gst.creditCloses === null) out.push("GST credit ledger: not computed (a file is missing or not recognised)"); else if (obs.gst.creditCloses !== want) out.push(`GST credit ledger ${obs.gst.creditCloses ? "closes" : "does not close"}, the CA signed ${want ? "closes" : "does not close"}`); break; }
      default: out.push(`${e.file || "(client)"}: unknown measure "${e.measure}"`);
    }
  }
  return out;
}

/** Rules that need no signed figure: a wrong result must never look right, and no file may vanish. */
export function invariants(expects: Expect[], obs: Observations): string[] {
  const out: string[] = [];
  const sides = new Map(expects.filter((e) => e.measure === "side").map((e) => [e.file, e.value.toLowerCase()]));
  for (const f of obs.files) {
    if (!f.status) out.push(`${f.file}: left no status`);
    if (f.error && f.status !== "failed") out.push(`${f.file}: an error was raised but the file is not marked failed (${f.error})`);
    if (f.nilAmountLines) out.push(`${f.file}: ${f.nilAmountLines} line(s) were kept with a nil amount`);
    if (f.reviewNoAmount) out.push(`${f.file}: ${f.reviewNoAmount} line(s) went to review as "No amount"`);
    if (f.verification === "pass" && f.opening !== null && f.closing !== null && f.txns > 0) {
      const implied = r2(f.opening + f.credits - f.debits);
      if (!near(implied, f.closing)) out.push(`${f.file}: marked passed, but opening ${f.opening} + credits ${f.credits} − debits ${f.debits} = ${implied}, not the closing ${f.closing}`);
    }
    const want = sides.get(f.file);
    if (want && want !== f.side) out.push(`${f.file}: filed on the ${f.side} side, the CA signed ${want}`);
  }
  return out;
}
