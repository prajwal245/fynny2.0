/**
 * The firm's auto-approve rule for repeat Tally entries: settings, the pass that applies it, and the undo.
 *
 * Why this is safe to leave running:
 *   - it is OFF until a partner turns it on, and only a partner, admin or owner can;
 *   - it approves only what tallyAutoApprove.ts allows (the same ledger chosen by people 3+ times, within the cap, never a Contra or split);
 *   - it goes through approvePosting, so the period guard, signed-off months, duplicate and wrong-bank holds and page credits all still apply,
 *     and any hold means it simply leaves the line for a person;
 *   - the bank ledger is taken only from a statement a person has already approved a line on, so a person has already confirmed the bank;
 *   - an approved entry is marked "auto", recorded as the rule's act (never a person's), and cannot be sent for the undo window;
 *   - cancelling one demotes the rule: it must be earned again from people's own approvals;
 *   - it never teaches, so the rule cannot reinforce itself;
 *   - at most AUTO_MAX_PER_PASS per run.
 * It runs as its own step, apart from the Tally sync agent, which can never approve.
 */
import type { Db, FirmContext } from "./db.server";
import { ledgerPattern } from "./ledgerLearning";
import { startRun, finishRun } from "./orchestrator.server";
import { tallyPostingEnabled } from "./posting";
import {
  AUTO_MAX_PER_PASS,
  AUTO_MAX_CAP_INR,
  AUTO_MAX_UNDO_MINUTES,
  AUTO_MIN_UNDO_MINUTES,
  autoApproveVerdict,
  normaliseAutoSettings,
  type AutoRule,
  type AutoSettings,
} from "./tallyAutoApprove";
import { recordSyncEvent } from "./tallySyncEvents.server";
import { PracticeError } from "./core";

export const AUTO_AGENT_LABEL = "Tally auto-approve";
const MANAGES = ["owner", "admin", "partner"];

export async function getAutoSettings(db: Db, firmId: string): Promise<AutoSettings & { enabledBy: string | null }> {
  const { data } = await db.from("ca_tally_auto_settings").select("enabled, cap_inr, undo_minutes, enabled_by").eq("ca_firm_id", firmId).maybeSingle();
  return { ...normaliseAutoSettings(data), enabledBy: (data?.enabled_by as string | null) ?? null };
}

export async function setAutoSettings(db: Db, ctx: FirmContext, input: { on: boolean; capInr: number; undoMinutes: number }) {
  if (!MANAGES.includes(ctx.role)) throw new PracticeError("forbidden", "Only a partner can change auto-approve.");
  const s = normaliseAutoSettings({ enabled: input.on, cap_inr: input.capInr, undo_minutes: input.undoMinutes });
  const now = new Date().toISOString();
  const { error } = await db.from("ca_tally_auto_settings").upsert({ ca_firm_id: ctx.firmId, enabled: s.on, cap_inr: s.capInr, undo_minutes: s.undoMinutes, enabled_by: ctx.userId, updated_at: now }, { onConflict: "ca_firm_id" });
  if (error) throw new PracticeError("db_error", error.message);
  await recordSyncEvent(db, {
    firmId: ctx.firmId,
    event: "agent_notice",
    actorKind: "person",
    actor: ctx.userId,
    detail: s.on
      ? `A partner turned auto-approve ON: repeat entries up to ₹${s.capInr.toLocaleString("en-IN")}, ${s.undoMinutes} minutes to undo.`
      : "A partner turned auto-approve OFF.",
  });
  return { ...s, min: { undoMinutes: AUTO_MIN_UNDO_MINUTES }, max: { capInr: AUTO_MAX_CAP_INR, undoMinutes: AUTO_MAX_UNDO_MINUTES } };
}

/** An entry the rule approved was cancelled: the rule for that kind of line starts again from nothing. */
export async function forgetAutoRule(db: Db, ctx: FirmContext, txnId: string, businessId: string, postingId: string) {
  try {
    const { data: t } = await db.from("ca_txns").select("direction, counterparty, description").eq("id", txnId).maybeSingle();
    const pattern = t ? ledgerPattern({ direction: t.direction as "in" | "out", counterparty: (t.counterparty as string | null) ?? null, description: (t.description as string | null) ?? null }) : "";
    if (pattern) {
      const { data: row } = await db.from("ca_agent_memory").select("id, lesson").eq("business_id", businessId).eq("kind", "ledger_choice").eq("pattern", pattern).maybeSingle();
      if (row) await db.from("ca_agent_memory").update({ lesson: { ...(row.lesson as object), taught: 0, other: undefined }, times_taught: 0, updated_at: new Date().toISOString() }).eq("id", row.id);
    }
    await recordSyncEvent(db, { firmId: ctx.firmId, businessId, postingId, event: "auto_undone", actorKind: "person", actor: ctx.userId, detail: "A person cancelled an entry the auto-approve rule had approved. The rule for this kind of line starts again and needs people's approvals before it acts." });
  } catch {
    /* never blocks the cancel */
  }
}

export interface AutoPassResult { firms: number; approved: number; skipped: number }

export async function autoApproveTick(db: Db, opts: { now?: Date; maxFirms?: number } = {}): Promise<AutoPassResult> {
  const total: AutoPassResult = { firms: 0, approved: 0, skipped: 0 };
  const { data: on } = await db.from("ca_tally_auto_settings").select("ca_firm_id").eq("enabled", true).limit(opts.maxFirms ?? 100);
  for (const f of on ?? []) {
    const firmId = f.ca_firm_id as string;
    if (!tallyPostingEnabled(firmId)) continue;
    const started = Date.now();
    total.firms++;
    try {
      const r = await autoApproveFirm(db, firmId);
      total.approved += r.approved;
      total.skipped += r.skipped;
      if (r.approved) {
        const runId = await startRun(db, { firmId, agent: "orchestrator", trigger: "schedule", subjectLabel: AUTO_AGENT_LABEL });
        await finishRun(db, runId, started, { summary: `approved ${r.approved} repeat ${r.approved === 1 ? "entry" : "entries"} by the firm's rule; each can be cancelled before it is sent`, detail: { ...r } });
      }
    } catch {
      /* one firm failing never stops the others */
    }
  }
  return total;
}

export async function autoApproveFirm(db: Db, firmId: string): Promise<{ approved: number; skipped: number }> {
  const settings = await getAutoSettings(db, firmId);
  if (!settings.on || !settings.enabledBy) return { approved: 0, skipped: 0 };
  const ctx: FirmContext = { firmId, firmName: "", firmEmail: null, userId: settings.enabledBy, role: "partner" };
  const { data: txns } = await db
    .from("ca_txns")
    .select("id, business_id, extraction_id, direction, amount, txn_date, counterparty, description")
    .eq("ca_firm_id", firmId)
    .eq("side", "bank")
    .in("match_status", ["unmatched", "exception"])
    .not("business_id", "is", null)
    .order("txn_date")
    .limit(300);
  const list = txns ?? [];
  if (!list.length) return { approved: 0, skipped: 0 };
  // Lines that already have an entry in the queue are not candidates.
  const posted = new Set<string>();
  for (let i = 0; i < list.length; i += 150) {
    const { data } = await db.from("ca_tally_postings").select("txn_id").in("txn_id", list.slice(i, i + 150).map((t) => t.id as string));
    for (const p of data ?? []) posted.add(p.txn_id as string);
  }
  const memoryBy = new Map<string, Map<string, AutoRule>>();
  const ledgersBy = new Map<string, string[]>();
  const bankBy = new Map<string, string | null>();
  const { approvePosting } = await import("./tallyPosting.server");
  let approved = 0;
  let skipped = 0;
  for (const t of list) {
    if (approved >= AUTO_MAX_PER_PASS) break;
    if (posted.has(t.id as string)) continue;
    const biz = t.business_id as string;
    const pattern = ledgerPattern({ direction: t.direction as "in" | "out", counterparty: (t.counterparty as string | null) ?? null, description: (t.description as string | null) ?? null });
    if (!pattern) continue;
    if (!memoryBy.has(biz)) {
      const { data: mem } = await db.from("ca_agent_memory").select("pattern, lesson, times_taught").eq("business_id", biz).eq("kind", "ledger_choice").limit(500);
      memoryBy.set(biz, new Map((mem ?? []).map((m) => {
        const l = m.lesson as { ledger?: string; other?: { ledger: string; taught: number } };
        return [m.pattern as string, { ledger: String(l.ledger ?? ""), taught: Number(m.times_taught ?? 0), other: l.other ?? null }] as [string, AutoRule];
      })));
    }
    const rule = memoryBy.get(biz)!.get(pattern);
    if (!rule) continue;
    if (!ledgersBy.has(biz)) {
      const { data: cos } = await db.from("ca_tally_companies").select("id").eq("ca_firm_id", firmId).eq("business_id", biz).order("last_synced_at", { ascending: false, nullsFirst: false }).limit(1);
      const cid = cos?.[0]?.id as string | undefined;
      const { data: lg } = cid ? await db.from("ca_tally_ledgers").select("name, parent").eq("company_id", cid) : { data: [] as { name: string; parent: string | null }[] };
      ledgersBy.set(biz, (lg ?? []).map((l) => l.name as string));
    }
    const verdict = autoApproveVerdict({ settings, line: { direction: t.direction as "in" | "out", amount: Number(t.amount) }, rule, tallyLedgers: ledgersBy.get(biz) ?? [] });
    if (!verdict.ok) continue;
    const ex = t.extraction_id as string | null;
    if (!ex) continue;
    if (!bankBy.has(ex)) bankBy.set(ex, await personChosenBank(db, ex));
    const bank = bankBy.get(ex);
    if (!bank) continue;
    try {
      await approvePosting(db, ctx, { txnId: t.id as string, partyLedger: verdict.ledger, bankLedger: bank, auto: { undoMinutes: settings.undoMinutes, why: verdict.why } });
      approved++;
    } catch {
      skipped++;
    }
  }
  return { approved, skipped };
}

/** The bank ledger a person already chose on this statement. None means nobody has approved a line on it yet, so nothing is automatic. */
async function personChosenBank(db: Db, extractionId: string): Promise<string | null> {
  const { data: ids } = await db.from("ca_txns").select("id").eq("extraction_id", extractionId).limit(3000);
  const all = (ids ?? []).map((x) => x.id as string);
  for (let i = 0; i < all.length; i += 150) {
    const { data } = await db
      .from("ca_tally_postings")
      .select("bank_ledger")
      .in("txn_id", all.slice(i, i + 150))
      .in("approval_basis", ["suggested", "chosen"])
      .in("status", ["queued", "sent", "posted", "manual"])
      .order("approved_at", { ascending: false })
      .limit(1);
    if (data?.[0]?.bank_ledger) return String(data[0].bank_ledger);
  }
  return null;
}
