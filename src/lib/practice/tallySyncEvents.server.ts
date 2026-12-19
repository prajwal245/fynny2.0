/**
 * The history of every Tally entry and ledger request: what was asked, by whom, what Tally answered. Append-only in the database.
 * Writing an event never blocks the action it describes, and never throws: a history that fails to save must not stop a person
 * from approving, or leave a half-finished write.
 */
import type { Db, FirmContext } from "./db.server";

export type SyncEventName =
  | "approved"
  | "overridden"
  | "claimed"
  | "posted"
  | "held"
  | "requeued"
  | "dead_lettered"
  | "blocked_period"
  | "blocked_connector"
  | "cancelled"
  | "marked_by_hand"
  | "manual_export"
  | "manual_settled"
  | "year_confirmed"
  | "year_read"
  | "agent_notice"
  | "team_alert"
  | "auto_approved"
  | "auto_undone"
  | "balance_checked";

export interface SyncEventInput {
  firmId: string;
  businessId?: string | null;
  companyId?: string | null;
  postingId?: string | null;
  event: SyncEventName;
  actorKind?: "person" | "connector" | "agent" | "system";
  actor?: string | null;
  detail?: string | null;
  requestXml?: string | null;
  replyXml?: string | null;
}

const cap = (s: string | null | undefined, n: number) => (s ? String(s).slice(0, n) : null);

export async function recordSyncEvent(db: Db, e: SyncEventInput): Promise<void> {
  try {
    await db.from("ca_tally_sync_events").insert({
      ca_firm_id: e.firmId,
      business_id: e.businessId ?? null,
      company_id: e.companyId ?? null,
      posting_id: e.postingId ?? null,
      event: e.event,
      actor_kind: e.actorKind ?? "system",
      actor: e.actor ?? null,
      detail: cap(e.detail, 600),
      request_xml: cap(e.requestXml, 8000),
      reply_xml: cap(e.replyXml, 8000),
    });
  } catch {
    // The history is a record, not a gate.
  }
}

export interface SyncHistoryRow {
  id: string;
  event: string;
  actor_kind: string;
  detail: string | null;
  created_at: string;
  reply_xml: string | null;
}

/** The latest events of one entry, newest first, for the screen. The firm is checked here, not left to the caller. */
export async function syncHistory(db: Db, ctx: FirmContext, postingId: string, limit = 40): Promise<SyncHistoryRow[]> {
  const { data } = await db
    .from("ca_tally_sync_events")
    .select("id, event, actor_kind, detail, created_at, reply_xml")
    .eq("ca_firm_id", ctx.firmId)
    .eq("posting_id", postingId)
    .order("created_at", { ascending: false })
    .limit(limit);
  return (data ?? []) as SyncHistoryRow[];
}
