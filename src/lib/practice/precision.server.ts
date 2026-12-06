/**
 * Precision audit, server side. A partner checks a random sample of the matches Recon made on its own and says right or wrong. A wrong one is taken back
 * (the same action as "Unmatch": both lines return to the Exception Queue with the partner's note, and Recon will not pair them again on its own).
 * What is stored is the verdict and the note. The transaction lines are read from their own tables each time; nothing is copied.
 */
import { PracticeError, parsePeriod } from "./core";
import { canSignOff, logActivity, type Db, type FirmContext } from "./db.server";
import { drawSample, precisionOf, SAMPLE_SIZE, type Precision } from "./precision";
import { unmatchFromRecon } from "./recon.server";

const NEEDS_SQL = "The audit table is not created yet. Run supabase/migrations/20261205110000_match_audits.sql once.";
const missing = (e: { message?: string; code?: string } | null) => !!e && (e.code === "42P01" || /does not exist|schema cache|relation/i.test(e.message ?? ""));
const partnerOnly = (ctx: FirmContext) => { if (!canSignOff(ctx)) throw new PracticeError("forbidden", "Only a partner can check a sample of the matches."); };

export interface SideLine { date: string; description: string; counterparty: string | null; reference: string | null; amount: number; direction: string }
export interface SampleItem {
  auditId: string; matchId: string; stage: string; score: number | null; reason: string;
  bank: SideLine | null; books: SideLine[]; verdict: "right" | "wrong" | null; note: string | null;
}
export interface Sample { sampleId: string; businessId: string; periodStart: string; periodEnd: string; items: SampleItem[]; precision: Precision }

/** Starts a sample for a client's month, or returns the unfinished one so a partner can pick up where they stopped. */
export async function startSample(db: Db, ctx: FirmContext, businessId: string, periodInput: string | { start: string; end: string }): Promise<Sample> {
  partnerOnly(ctx);
  const p = parsePeriod(periodInput);
  const open = await db.from("ca_match_audits").select("sample_id, verdict").eq("ca_firm_id", ctx.firmId).eq("business_id", businessId).eq("period_start", p.start).eq("period_end", p.end).limit(5000);
  if (open.error) throw new PracticeError("db_error", missing(open.error) ? NEEDS_SQL : open.error.message);
  const rows = (open.data ?? []) as { sample_id: string; verdict: string | null }[];
  const unfinished = rows.find((r) => !r.verdict);
  if (unfinished) return getSample(db, ctx, unfinished.sample_id);

  const { data } = await db.from("ca_recon_matches").select("id, match_stage, matched_by").eq("ca_firm_id", ctx.firmId).eq("business_id", businessId).neq("status", "reversed").lte("period_start", p.end).gte("period_end", p.start).limit(20000);
  // Only what Recon decided on its own: a person's manual match, or a line they closed outside, is not Recon's to be judged on.
  const auto = ((data ?? []) as { id: string; match_stage: string; matched_by: string | null }[]).filter((m) => ["exact", "fuzzy", "rules"].includes(m.match_stage) && !m.matched_by);
  if (!auto.length) throw new PracticeError("nothing_to_check", `Recon has made no automatic matches in ${p.label} for this client, so there is nothing to check.`);
  const sampleId = crypto.randomUUID();
  const pick = drawSample(auto.map((m) => ({ id: m.id, stage: m.match_stage })), sampleId, SAMPLE_SIZE);
  const { error } = await db.from("ca_match_audits").insert(pick.map((m) => ({ ca_firm_id: ctx.firmId, business_id: businessId, sample_id: sampleId, period_start: p.start, period_end: p.end, match_id: m.id, stage: m.stage, created_by: ctx.userId })));
  if (error) throw new PracticeError("db_error", missing(error) ? NEEDS_SQL : error.message);
  return getSample(db, ctx, sampleId);
}

const line = (t: Record<string, unknown>): SideLine => ({
  date: String(t["txn_date"] ?? "").slice(0, 10), description: String(t["description"] ?? ""), counterparty: (t["counterparty"] as string | null) ?? null,
  reference: (t["reference"] as string | null) ?? null, amount: Number(t["amount"]), direction: String(t["direction"] ?? ""),
});

export async function getSample(db: Db, ctx: FirmContext, sampleId: string): Promise<Sample> {
  partnerOnly(ctx);
  const { data: audits, error } = await db.from("ca_match_audits").select("id, business_id, period_start, period_end, match_id, stage, verdict, note").eq("ca_firm_id", ctx.firmId).eq("sample_id", sampleId);
  if (error) throw new PracticeError("db_error", missing(error) ? NEEDS_SQL : error.message);
  const a = (audits ?? []) as { id: string; business_id: string; period_start: string; period_end: string; match_id: string; stage: string; verdict: "right" | "wrong" | null; note: string | null }[];
  if (!a.length) throw new PracticeError("not_found", "That sample was not found.");
  const { data: ms } = await db.from("ca_recon_matches").select("id, bank_txn_id, book_txn_ids, match_score, explanation").eq("ca_firm_id", ctx.firmId).in("id", a.map((x) => x.match_id));
  const matches = new Map(((ms ?? []) as { id: string; bank_txn_id: string; book_txn_ids: string[] | null; match_score: number | null; explanation: { reason?: string; summary?: string } | null }[]).map((m) => [m.id, m]));
  const ids = [...new Set([...matches.values()].flatMap((m) => [m.bank_txn_id, ...(m.book_txn_ids ?? [])]))];
  const { data: tx } = await db.from("ca_txns").select("id, txn_date, description, counterparty, reference, amount, direction").eq("ca_firm_id", ctx.firmId).in("id", ids);
  const byId = new Map(((tx ?? []) as Record<string, unknown>[]).map((t) => [String(t["id"]), t]));
  const items: SampleItem[] = a.map((x) => {
    const m = matches.get(x.match_id);
    const e = m?.explanation ?? {};
    return {
      auditId: x.id, matchId: x.match_id, stage: x.stage, score: m?.match_score != null ? Number(m.match_score) : null,
      reason: e.reason ?? e.summary ?? `Matched at the ${x.stage} stage.`,
      bank: m && byId.get(m.bank_txn_id) ? line(byId.get(m.bank_txn_id)!) : null,
      books: (m?.book_txn_ids ?? []).map((id) => byId.get(id)).filter(Boolean).map((t) => line(t!)),
      verdict: x.verdict, note: x.note,
    };
  }).sort((p, q) => (p.verdict ? 1 : 0) - (q.verdict ? 1 : 0));
  return { sampleId, businessId: a[0]!.business_id, periodStart: a[0]!.period_start, periodEnd: a[0]!.period_end, items, precision: precisionOf(a.map((x) => ({ stage: x.stage, verdict: x.verdict }))) };
}

/** Right: recorded. Wrong: needs a note, takes the match back, and sends both lines to the Exception Queue. A verdict is final: it is part of the audit trail. */
export async function markAudit(db: Db, ctx: FirmContext, auditId: string, verdict: "right" | "wrong", note?: string): Promise<{ verdict: string; sampleId: string }> {
  partnerOnly(ctx);
  const { data: a } = await db.from("ca_match_audits").select("id, sample_id, match_id, business_id, stage, verdict").eq("id", auditId).eq("ca_firm_id", ctx.firmId).maybeSingle();
  if (!a) throw new PracticeError("not_found", "That check was not found.");
  const row = a as { id: string; sample_id: string; match_id: string; business_id: string; stage: string; verdict: string | null };
  if (row.verdict) throw new PracticeError("already_checked", "This match has already been checked. A verdict is part of the audit record and is not changed.");
  if (verdict === "wrong") {
    if (!note?.trim()) throw new PracticeError("invalid", "Say in a few words why the match is wrong; it is shown with both lines in the Exception Queue.");
    await unmatchFromRecon(db, ctx, row.match_id, `Wrong in the precision check: ${note.trim()}`);
  }
  const { error } = await db.from("ca_match_audits").update({ verdict, note: note?.trim() || null, checked_by: ctx.userId, checked_at: new Date().toISOString() }).eq("id", auditId);
  if (error) throw new PracticeError("db_error", error.message);
  await logActivity(db, ctx.firmId, row.business_id, "recon", `A ${row.stage} match was marked ${verdict} in the precision check.${verdict === "wrong" ? " Both lines are back in the Exception Queue." : ""}`);
  return { verdict, sampleId: row.sample_id };
}

/** The checked matches of a client's month, or the whole firm's, as precision per stage and overall. */
export async function precisionSummary(db: Db, ctx: FirmContext, scope: { businessId?: string | null; period?: string | { start: string; end: string } } = {}): Promise<Precision> {
  let q = db.from("ca_match_audits").select("stage, verdict").eq("ca_firm_id", ctx.firmId);
  if (scope.businessId) q = q.eq("business_id", scope.businessId);
  if (scope.period) { const p = parsePeriod(scope.period); q = q.eq("period_start", p.start).eq("period_end", p.end); }
  const { data, error } = await q.limit(20000);
  if (error) return precisionOf([]);
  return precisionOf(((data ?? []) as { stage: string; verdict: "right" | "wrong" | null }[]).map((r) => ({ stage: r.stage, verdict: r.verdict })));
}
