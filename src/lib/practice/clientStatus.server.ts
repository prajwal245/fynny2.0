/**
 * Where a client's month stands, for the client themselves: on the upload link page, no login.
 *
 * What it shows: the month, how much of the bank's lines are matched to the books, and what is still missing (statements and the documents your firm asked for).
 * What it never shows: an amount, a line, another client, a note or a name from inside the firm. A partner can turn it off per client.
 * It reads the same Close data the firm sees, so the two cannot disagree.
 */
import { clientMeta, canSignOff, type Db, type FirmContext } from "./db.server";
import { PracticeError, parsePeriod } from "./core";
import { clientClose } from "./close/close.server";

export interface ClientStatus {
  monthLabel: string;
  monthKey: string;
  /** Bank lines read for the month, and how many of them are matched. Null when no statement has been read yet. */
  bankLines: number;
  reconciledLines: number;
  reconciledPct: number | null;
  /** In words, what is still missing: "Bank statement for the account ending 1234", or the request's own title. */
  missing: string[];
  received: number;
}

type Row = Record<string, unknown>;

/** The month the link is about: its own request's month, else the oldest open request's, else last month. */
async function monthFor(db: Db, firmId: string, businessId: string, requestId: string | null, now: Date): Promise<string> {
  const tryKey = (period: unknown) => { try { return period ? parsePeriod(String(period)).key.slice(0, 7) : null; } catch { return null; } };
  if (requestId) {
    const { data } = await db.from("ca_document_requests").select("period").eq("id", requestId).maybeSingle();
    const k = tryKey((data as Row | null)?.["period"]);
    if (k && /^\d{4}-\d{2}$/.test(k)) return k;
  }
  const { data: open } = await db.from("ca_document_requests").select("period").eq("ca_firm_id", firmId).eq("business_id", businessId).eq("status", "open").limit(10);
  const keys = ((open ?? []) as Row[]).map((r) => tryKey(r["period"])).filter((k): k is string => Boolean(k && /^\d{4}-\d{2}$/.test(k))).sort();
  if (keys[0]) return keys[0];
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return prev.toISOString().slice(0, 7);
}

export async function clientStatus(db: Db, firmId: string, businessId: string, requestId: string | null = null, now: Date = new Date()): Promise<ClientStatus | null> {
  const { data: c } = await db.from("ca_clients").select("notes, client_status").eq("ca_firm_id", firmId).eq("business_id", businessId).maybeSingle();
  if (!c || (c as Row)["client_status"] === "archived") return null;
  if (clientMeta((c as Row)["notes"] as string | null).statusPage === false) return null;
  const monthKey = await monthFor(db, firmId, businessId, requestId, now);
  const ctx: FirmContext = { firmId, firmName: "", firmEmail: null, userId: "", role: "member" } as FirmContext;
  const close = await clientClose(db, ctx, businessId, monthKey);
  if (!close) return null;
  const p = parsePeriod(monthKey);

  // Reconciled = matched, over the bank lines that needed matching: the lines the firm set aside (bank charges it chose not to match, for example) are not counted, the same as the Close step.
  const { data: txns } = await db.from("ca_txns").select("match_status, txn_date").eq("business_id", businessId).eq("side", "bank").gte("txn_date", p.start).lte("txn_date", p.end).limit(20000);
  const bank = ((txns ?? []) as Row[]).filter((t) => t["match_status"] !== "ignored");
  const reconciled = bank.filter((t) => t["match_status"] === "matched").length;

  // Missing statements: an expected account with no statement for it; then the documents the firm asked for and has not received.
  const have = new Set(close.statements.map((s) => s.accountTail).filter(Boolean));
  const missing: string[] = [];
  let unnamed = Math.max(0, close.requirements.filter((r) => !r.accountTail).length - close.statements.filter((s) => !s.accountTail || !close.requirements.some((r) => r.accountTail === s.accountTail)).length);
  for (const r of close.requirements) if (r.accountTail && !have.has(r.accountTail)) missing.push(`Bank statement for the account ending ${r.accountTail}`);
  while (unnamed-- > 0) missing.push("A bank statement");
  const { data: reqs } = await db.from("ca_document_requests").select("title, period").eq("ca_firm_id", firmId).eq("business_id", businessId).eq("status", "open").limit(20);
  for (const r of (reqs ?? []) as Row[]) missing.push(`${String(r["title"])}${r["period"] ? ` (${String(r["period"])})` : ""}`);

  const monthLabel = new Date(`${monthKey}-01T00:00:00Z`).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  return {
    monthLabel, monthKey, bankLines: bank.length, reconciledLines: reconciled,
    reconciledPct: bank.length ? Math.round((reconciled / bank.length) * 100) : null,
    missing: [...new Set(missing)].slice(0, 10), received: close.statements.length,
  };
}

/** Partner-only switch. Off hides the status block from this client's upload page; nothing else changes. */
export async function setClientStatusPage(db: Db, ctx: FirmContext, businessId: string, on: boolean) {
  if (!canSignOff(ctx)) throw new PracticeError("forbidden", "Only a partner can change what a client sees.");
  const { data: c } = await db.from("ca_clients").select("id, notes").eq("ca_firm_id", ctx.firmId).eq("business_id", businessId).maybeSingle();
  if (!c) throw new PracticeError("not_found", "That client was not found.");
  const meta = { ...clientMeta((c as Row)["notes"] as string | null) } as Record<string, unknown>;
  if (on) delete meta["statusPage"]; else meta["statusPage"] = false;
  const { error } = await db.from("ca_clients").update({ notes: Object.keys(meta).length ? JSON.stringify(meta) : null }).eq("id", (c as Row)["id"] as string);
  if (error) throw new PracticeError("db_error", error.message);
  return { on };
}
