/**
 * What this client's books already did with lines like the one in front of the team: matched bank lines and the Tally ledger of the book
 * entry they were paired with, and lines the team approved for Tally. Read per client, never across clients; counts and ledger names only
 * reach the screen. Oldest first, so the newest practice leads a split.
 */
import { historyEntry, type HistoryEntry } from "./ledgerAdvice";
import type { Db, FirmContext } from "./db.server";

type Row = Record<string, unknown>;

export async function loadLedgerHistory(db: Db, ctx: FirmContext, businessId: string, opts: { limit?: number } = {}): Promise<HistoryEntry[]> {
  const limit = opts.limit ?? 4000;
  const dated: { date: string; e: HistoryEntry }[] = [];

  // 1. Matched pairs: the bank line's wording, and the ledger of the book entry it was paired with.
  const { data: ms } = await db.from("ca_recon_matches").select("bank_txn_id, book_txn_ids").eq("ca_firm_id", ctx.firmId).eq("business_id", businessId).eq("status", "active").limit(limit);
  const pairs = ((ms ?? []) as Row[]).filter((m) => Array.isArray(m["book_txn_ids"]) && (m["book_txn_ids"] as string[]).length === 1);
  const ids = [...new Set(pairs.flatMap((m) => [String(m["bank_txn_id"]), String((m["book_txn_ids"] as string[])[0])]))];
  const txn = new Map<string, Row>();
  for (let i = 0; i < ids.length; i += 500) {
    const { data } = await db.from("ca_txns").select("id, txn_date, direction, amount, counterparty, description").in("id", ids.slice(i, i + 500));
    for (const t of (data ?? []) as Row[]) txn.set(String(t["id"]), t);
  }
  for (const m of pairs) {
    const b = txn.get(String(m["bank_txn_id"])), k = txn.get(String((m["book_txn_ids"] as string[])[0]));
    if (!b || !k) continue;
    const ledger = String(k["counterparty"] ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim();
    if (!ledger || /^(bank|cash)\b/i.test(ledger)) continue;
    dated.push({ date: String(b["txn_date"]), e: historyEntry({ direction: b["direction"] === "in" || b["direction"] === "credit" ? "in" : "out", ledger, amount: Number(b["amount"]), counterparty: (b["counterparty"] as string) ?? null, description: (b["description"] as string) ?? null }) });
  }

  // 2. Lines the team approved for Tally: the ledger they chose.
  const { data: ps } = await db.from("ca_tally_postings").select("txn_id, party_ledger, status").eq("business_id", businessId).in("status", ["queued", "sent", "posted"]).limit(limit);
  const pids = ((ps ?? []) as Row[]).map((p) => String(p["txn_id"])).filter((id) => !txn.has(id));
  for (let i = 0; i < pids.length; i += 500) {
    const { data } = await db.from("ca_txns").select("id, txn_date, direction, amount, counterparty, description").in("id", pids.slice(i, i + 500));
    for (const t of (data ?? []) as Row[]) txn.set(String(t["id"]), t);
  }
  for (const p of (ps ?? []) as Row[]) {
    const t = txn.get(String(p["txn_id"]));
    if (!t || !p["party_ledger"]) continue;
    dated.push({ date: String(t["txn_date"]), e: historyEntry({ direction: t["direction"] === "in" || t["direction"] === "credit" ? "in" : "out", ledger: String(p["party_ledger"]), amount: Number(t["amount"]), counterparty: (t["counterparty"] as string) ?? null, description: (t["description"] as string) ?? null }) });
  }
  return dated.sort((a, b) => a.date.localeCompare(b.date)).map((d) => d.e);
}
