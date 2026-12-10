/**
 * Evidence pack, server side. Reads one client-month, builds the model, hashes it and notes in the activity log THAT a pack was made
 * (the hash and the line counts only: never a line of the client's data). Read-only: nothing here changes a transaction.
 */
import { createHash } from "node:crypto";
import { PracticeError, parsePeriod } from "../core";
import { type Db, type FirmContext, logActivity } from "../db.server";
import { clientClose, closeHistory } from "../close/close.server";
import { assignableMembers } from "../exceptionWork.server";
import { buildEvidence, canonical, evidenceCsv, type EvAudit, type EvEvent, type EvException, type EvMatch, type EvStatement, type EvTxn } from "./pack";

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? null : String(v));
const num = (v: unknown) => (v == null || v === "" ? 0 : Number(v));

export interface EvidencePack {
  model: ReturnType<typeof buildEvidence>;
  hash: string;
  madeAt: string;
  csv: string;
  filenameBase: string;
}

export async function makeEvidencePack(db: Db, ctx: FirmContext, businessId: string, periodInput: string, now: Date = new Date()): Promise<EvidencePack> {
  const p = parsePeriod(periodInput);
  const f = ctx.firmId;
  const client = await db.from("ca_clients").select("client_name").eq("ca_firm_id", f).eq("business_id", businessId).limit(1);
  const clientName = str((client.data as Row[] | null)?.[0]?.client_name);
  if (!clientName) throw new PracticeError("not_found", "This client was not found in your firm.");

  const notes: string[] = [];
  const close = await clientClose(db, ctx, businessId, p.key);
  const members = await assignableMembers(db, ctx).catch(() => []);
  const nameOf = (id: unknown) => members.find((m) => m.userId === id)?.name ?? (id ? "A team member" : null);

  // Statements that reach into the month, with the bank's own totals check as it was stored.
  const ids = (close?.statements ?? []).map((s) => s.id);
  const sc = ids.length ? await db.from("ca_document_extractions").select("id, sc:extracted->statement_check").in("id", ids) : { data: [] as Row[] };
  const checksOf = new Map(((sc.data ?? []) as Row[]).map((r) => [String(r.id), (r.sc as { lines?: number; checks?: EvStatement["checks"] } | null) ?? null]));
  const statements: EvStatement[] = (close?.statements ?? []).map((s) => ({
    id: s.id, filename: s.filename, accountTail: s.accountTail, lines: checksOf.get(s.id)?.lines ?? 0,
    result: s.verification.result, held: s.verification.held, acceptedBy: s.verification.acceptedBy,
    checks: (checksOf.get(s.id)?.checks ?? []).map((c) => ({ ok: c.ok, label: c.label, detail: c.detail })),
  }));
  if (!statements.length) notes.push("No bank statement for this month was found.");

  const t = await db.from("ca_txns").select("id, side, direction, amount, txn_date, counterparty, reference, description, match_status, recon_tag, extraction_id").eq("ca_firm_id", f).eq("business_id", businessId).gte("txn_date", p.start).lte("txn_date", p.end).limit(20000);
  if (t.error) throw new PracticeError("db_error", "The month's lines could not be read just now.");
  const toTxn = (r: Row): EvTxn => ({ id: String(r.id), date: String(r.txn_date), description: str(r.description), counterparty: str(r.counterparty), reference: str(r.reference), direction: str(r.direction), amount: num(r.amount), status: str(r.match_status), tag: str(r.recon_tag), extractionId: str(r.extraction_id) });
  const all = ((t.data ?? []) as Row[]);
  const bank = all.filter((r) => r.side === "bank").map(toTxn);
  const books = all.filter((r) => r.side === "books").map(toTxn);

  const mq = await db.from("ca_recon_matches").select("bank_txn_id, book_txn_ids, match_stage, match_score, explanation, matched_by, matched_at, status").eq("ca_firm_id", f).eq("business_id", businessId).lte("period_start", p.end).gte("period_end", p.start).limit(20000);
  const matches: EvMatch[] = ((mq.data ?? []) as Row[]).map((m) => {
    const e = (m.explanation ?? {}) as { reason?: string; summary?: string; note?: string };
    return {
      bankTxnId: String(m.bank_txn_id), bookTxnIds: ((m.book_txn_ids ?? []) as string[]).map(String), stage: String(m.match_stage),
      score: m.match_score == null ? null : Number(m.match_score), reason: e.reason ?? e.summary ?? e.note ?? `Matched at the ${m.match_stage} stage.`,
      by: m.matched_by ? (nameOf(m.matched_by) ?? "A team member") : "FynHelp (rules)", at: str(m.matched_at), status: String(m.status ?? "active"),
    };
  });

  const eq = await db.from("ca_exceptions").select("id, txn_id, reason_code, description, amount, status, work_status, owner_id, due_date, remark, resolution_action, resolution_note, resolved_at").eq("ca_firm_id", f).eq("business_id", businessId).gte("period_start", p.start).lte("period_end", p.end).limit(5000);
  let exRows = (eq.data ?? []) as Row[];
  if (eq.error) {
    // The team-work columns may not exist yet: read what is there and say so.
    const basic = await db.from("ca_exceptions").select("id, txn_id, reason_code, description, amount, status, resolution_action, resolution_note, resolved_at").eq("ca_firm_id", f).eq("business_id", businessId).gte("period_start", p.start).lte("period_end", p.end).limit(5000);
    exRows = (basic.data ?? []) as Row[];
    notes.push("Exception owners and history are not available until the close-workflow migration is applied.");
  }
  const evq = exRows.length ? await db.from("ca_exception_events").select("exception_id, event_type, created_at, actor_name, from_value, to_value, note").eq("ca_firm_id", f).in("exception_id", exRows.map((r) => String(r.id))).order("created_at", { ascending: true }).limit(20000) : { data: [] as Row[] };
  const eventsBy = new Map<string, EvEvent[]>();
  for (const v of (evq.data ?? []) as Row[]) {
    const k = String(v.exception_id);
    eventsBy.set(k, [...(eventsBy.get(k) ?? []), { type: String(v.event_type), at: String(v.created_at), by: str(v.actor_name) ?? "FynHelp", from: str(v.from_value), to: str(v.to_value), note: str(v.note) }]);
  }
  const exceptions: EvException[] = exRows.map((e) => ({
    id: String(e.id), txnId: str(e.txn_id), reason: String(e.reason_code), description: str(e.description), amount: e.amount == null ? null : Number(e.amount),
    status: String(e.status), workStatus: str(e.work_status), owner: nameOf(e.owner_id), due: str(e.due_date), remark: str(e.remark),
    resolution: str(e.resolution_action), note: str(e.resolution_note), resolvedAt: str(e.resolved_at), events: eventsBy.get(String(e.id)) ?? [],
  }));

  const closeEvents = await closeHistory(db, ctx, businessId, p.key).catch(() => []);
  const steps = (close?.steps ?? []).map((s) => ({ key: s.key, label: s.label, status: s.status, detail: s.detail ?? null, by: (s as { by?: string | null }).by ?? null, at: (s as { at?: string | null }).at ?? null }));

  // The partner's sample check, when one exists: counts only.
  let precision: EvAudit | null = null;
  const au = await db.from("ca_match_audits").select("verdict").eq("ca_firm_id", f).eq("business_id", businessId).eq("period_start", p.start).eq("period_end", p.end).limit(5000);
  if (!au.error && (au.data ?? []).length) {
    const v = (au.data as { verdict: string | null }[]);
    precision = { checked: v.filter((x) => x.verdict).length, right: v.filter((x) => x.verdict === "right").length, wrong: v.filter((x) => x.verdict === "wrong").length, pending: v.filter((x) => !x.verdict).length };
  }

  const model = buildEvidence({ firm: ctx.firmName, client: clientName, period: { start: p.start, end: p.end, key: p.key }, statements, bank, books, matches, exceptions, steps, closeEvents, precision, notes });
  const hash = createHash("sha256").update(canonical(model)).digest("hex");
  const madeAt = now.toISOString();
  const csv = evidenceCsv(model, hash, madeAt);
  // Counts and the hash only. Nothing the client's bank wrote goes into the log.
  await logActivity(db, f, businessId, "evidence", `Evidence pack made for ${p.key}: ${model.totals.bankLines} bank lines, hash ${hash.slice(0, 16)}…`);
  const safeName = clientName.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "client";
  return { model, hash, madeAt, csv, filenameBase: `FynHelp_evidence_${safeName}_${p.key}` };
}
