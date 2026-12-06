/**
 * Layout memory, stored per firm (see extract/layoutMemory.ts). Every call degrades quietly: if the table is not there yet, or a call
 * fails, nothing is remembered and every statement is read as before. A failure here never blocks an upload.
 */
import type { Db } from "./db.server";
import type { LayoutHint } from "./extract/pdfTable";
import type { ExtractOutcome } from "./extract/pipeline";

type Row = Record<string, unknown>;
const validHint = (h: unknown): h is LayoutHint => {
  const x = h as LayoutHint | null;
  return !!x && x.v === 1 && Number.isFinite(x.dateAt) && (x.edge === "left" || x.edge === "right") && Number.isFinite(x.balanceAt) && Array.isArray(x.money) && x.money.length === 2 && x.money.every((m) => Number.isFinite(m.at) && (m.dir === "in" || m.dir === "out"));
};

/** The layout remembered for this firm and fingerprint, if it is still in use. */
export async function findLayout(db: Db, firmId: string, fingerprint: string): Promise<LayoutHint | null> {
  try {
    const { data, error } = await db.from("ca_statement_layouts").select("hint").eq("ca_firm_id", firmId).eq("fingerprint", fingerprint).eq("status", "active").limit(1);
    if (error) return null;
    const h = ((data ?? []) as Row[])[0]?.hint;
    return validHint(h) ? h : null;
  } catch {
    return null;
  }
}

/**
 * Called after a bank statement has been read and checked. `passed` is the statement's own verdict (running balance and the bank's printed totals).
 *  - an AI read whose layout the rules reproduce, and which passed: remember the layout;
 *  - a read from memory that passed: count it, clear the miss streak;
 *  - a remembered layout that did not hold: count a miss; two in a row drop it, so the AI reads that layout again.
 */
export async function recordLayoutUse(db: Db, firmId: string, outcome: Pick<ExtractOutcome, "readBy" | "layoutCandidate" | "layoutMiss">, passed: boolean): Promise<void> {
  try {
    const now = new Date().toISOString();
    if (outcome.layoutCandidate && passed) {
      await db.from("ca_statement_layouts").upsert({ ca_firm_id: firmId, fingerprint: outcome.layoutCandidate.fingerprint, hint: outcome.layoutCandidate.hint, status: "active", miss_streak: 0, last_miss_reason: null, last_ok_at: now }, { onConflict: "ca_firm_id,fingerprint" });
      return;
    }
    if (outcome.readBy === "rules_remembered" && passed) {
      // Only reached when a layout was found, so the fingerprint is not in the outcome: counted through the lookup that served it.
      return;
    }
    if (outcome.layoutMiss) {
      const { data } = await db.from("ca_statement_layouts").select("miss_streak").eq("ca_firm_id", firmId).eq("fingerprint", outcome.layoutMiss.fingerprint).limit(1);
      const streak = Number(((data ?? []) as Row[])[0]?.miss_streak ?? 0) + 1;
      await db.from("ca_statement_layouts").update({ miss_streak: streak, last_miss_reason: outcome.layoutMiss.reason.slice(0, 300), ...(streak >= 2 ? { status: "dropped" } : {}) }).eq("ca_firm_id", firmId).eq("fingerprint", outcome.layoutMiss.fingerprint);
    }
  } catch {
    /* remembering is best effort */
  }
}
