/**
 * The day-balance read-back, server side. Read only: it asks the connector what Tally's bank ledger balance is and records the comparison.
 * It never changes an entry, a ledger or the books, and a failure here never touches the posting that triggered it.
 */
import type { Db } from "./db.server";
import type { ConnectorRow } from "./tallyConnector.server";
import { versionAtLeast } from "./tallyConnector";
import { tallyPostingEnabled } from "./posting";
import { PracticeError } from "./core";
import { recordSyncEvent } from "./tallySyncEvents.server";
import { BALANCE_CONNECTOR_VERSION, BALANCE_STALE_MINUTES, compareBalances, expectedClosingOn } from "./tallyBalance";

const MAX_CLAIM = 10;

/** Called once an entry is confirmed posted. Asks for one check per company, bank ledger and date. Never throws. */
export async function requestBalanceCheck(db: Db, posting: { ca_firm_id: string; business_id: string; company_id: string; txn_id: string; bank_ledger: string; txn_date: string }): Promise<boolean> {
  try {
    const { data: co } = await db.from("ca_tally_companies").select("id, connector_id, fy_start").eq("id", posting.company_id).maybeSingle();
    if (!co?.fy_start || !co.connector_id) return false;
    const { data: con } = await db.from("ca_tally_connectors").select("agent_version").eq("id", co.connector_id as string).maybeSingle();
    if (!versionAtLeast((con?.agent_version as string | null) ?? null, BALANCE_CONNECTOR_VERSION)) return false;
    const { data: t } = await db.from("ca_txns").select("extraction_id").eq("id", posting.txn_id).maybeSingle();
    if (!t?.extraction_id) return false;
    const { data: lines } = await db.from("ca_txns").select("txn_date, row_index, balance").eq("extraction_id", t.extraction_id as string).eq("txn_date", posting.txn_date).limit(2000);
    const expected = expectedClosingOn((lines ?? []) as never, posting.txn_date);
    if (expected === null) return false;
    const row = { ca_firm_id: posting.ca_firm_id, business_id: posting.business_id, company_id: posting.company_id, bank_ledger: posting.bank_ledger, from_date: co.fy_start as string, as_on: posting.txn_date, expected, status: "requested", tally_balance: null, diff: null, note: null, claimed_at: null, read_at: null };
    const { data: had } = await db.from("ca_tally_balance_checks").select("id").eq("company_id", posting.company_id).eq("bank_ledger", posting.bank_ledger).eq("as_on", posting.txn_date).maybeSingle();
    if (had) await db.from("ca_tally_balance_checks").update(row).eq("id", had.id as string);
    else await db.from("ca_tally_balance_checks").insert(row);
    return true;
  } catch {
    return false;
  }
}

/** Closes requests the connector never answered, then hands out the open ones for this connector's companies, each once. */
export async function claimBalances(db: Db, c: ConnectorRow) {
  if (!tallyPostingEnabled(c.ca_firm_id)) return [];
  const { data: cos } = await db.from("ca_tally_companies").select("id, company_name").eq("connector_id", c.id);
  const byId = new Map((cos ?? []).map((x) => [x.id as string, x.company_name as string]));
  if (!byId.size) return [];
  const now = new Date();
  const stale = new Date(now.getTime() - BALANCE_STALE_MINUTES * 60_000).toISOString();
  await db.from("ca_tally_balance_checks").update({ status: "unknown", note: "The connector did not report a balance for this date.", read_at: now.toISOString() }).eq("ca_firm_id", c.ca_firm_id).eq("status", "sent").lt("claimed_at", stale).in("company_id", [...byId.keys()]);
  const { data: rows } = await db.from("ca_tally_balance_checks").select("id, company_id, bank_ledger, from_date, as_on").eq("ca_firm_id", c.ca_firm_id).eq("status", "requested").in("company_id", [...byId.keys()]).order("as_on").limit(MAX_CLAIM);
  const out: { id: string; company: string; ledger: string; from: string; asOn: string }[] = [];
  for (const r of rows ?? []) {
    const { data: won } = await db.from("ca_tally_balance_checks").update({ status: "sent", claimed_at: now.toISOString() }).eq("id", r.id as string).eq("status", "requested").select("id");
    if (won?.length) out.push({ id: r.id as string, company: byId.get(r.company_id as string)!, ledger: r.bank_ledger as string, from: String(r.from_date), asOn: String(r.as_on) });
  }
  return out;
}

export async function reportBalance(db: Db, c: ConnectorRow, id: string, input: { balance?: unknown; error?: unknown }) {
  const { data: b } = await db.from("ca_tally_balance_checks").select("id, ca_firm_id, business_id, company_id, bank_ledger, as_on, expected, status").eq("id", id).maybeSingle();
  if (!b || b.ca_firm_id !== c.ca_firm_id) throw new PracticeError("not_found", "Unknown balance check.");
  const { data: co } = await db.from("ca_tally_companies").select("connector_id").eq("id", b.company_id as string).maybeSingle();
  if (co?.connector_id !== c.id) throw new PracticeError("not_found", "Unknown balance check.");
  if (b.status !== "sent") return { status: b.status as string };
  const now = new Date().toISOString();
  const bal = typeof input.balance === "number" && Number.isFinite(input.balance) ? input.balance : null;
  const base = { firmId: c.ca_firm_id, businessId: b.business_id as string, companyId: b.company_id as string, actorKind: "connector" as const, actor: c.id };
  if (bal === null) {
    const note = String(input.error ?? "The connector sent no balance.").slice(0, 300);
    await db.from("ca_tally_balance_checks").update({ status: "unknown", note, read_at: now }).eq("id", id).eq("status", "sent");
    await recordSyncEvent(db, { ...base, event: "balance_checked", detail: `Could not read ${b.bank_ledger} balance as on ${b.as_on}: ${note}` });
    return { status: "unknown" };
  }
  const v = compareBalances(Number(b.expected), bal, String(b.as_on), String(b.bank_ledger));
  await db.from("ca_tally_balance_checks").update({ status: v.state, tally_balance: Math.abs(bal), diff: v.diff, note: v.note, read_at: now }).eq("id", id).eq("status", "sent");
  await recordSyncEvent(db, { ...base, event: "balance_checked", detail: v.note });
  return { status: v.state };
}

export interface BalanceCheckView { as_on: string; bank_ledger: string; status: string; expected: number; tally_balance: number | null; diff: number | null; note: string | null }

/** The latest checks for a client's company, newest date first, for the posting screen. */
export async function latestBalanceChecks(db: Db, firmId: string, companyId: string, limit = 5): Promise<BalanceCheckView[]> {
  const { data } = await db.from("ca_tally_balance_checks").select("as_on, bank_ledger, status, expected, tally_balance, diff, note").eq("ca_firm_id", firmId).eq("company_id", companyId).order("as_on", { ascending: false }).limit(limit);
  return (data ?? []).map((r) => ({ as_on: String(r.as_on), bank_ledger: String(r.bank_ledger), status: String(r.status), expected: Number(r.expected), tally_balance: r.tally_balance === null ? null : Number(r.tally_balance), diff: r.diff === null ? null : Number(r.diff), note: (r.note as string | null) ?? null }));
}
