/**
 * The Tally sync agent: the part of the Tally integration that works without anyone asking, on every scheduled tick.
 *
 * What it does on its own:
 *   - closes entries a person imported by hand once the Day Book shows them;
 *   - holds, for a person, any entry the connector took and never reported on (Tally may already have it);
 *   - tells the firm, once a day, in plain words, what is stuck and what to do: the connector is too old to read the company's year,
 *     the connector is offline while approved entries wait, held entries are waiting for a look;
 *   - records each run in the agent run log (as the orchestrator, labelled "Tally sync agent") so the team can see what it did.
 *
 * What it can never do, by construction: approve an entry, queue one, change a ledger or an amount, send anything to Tally, or retry a
 * write. Approval stays with a partner or manager (tallyPosting.server.ts approvePosting). Automatic retries after a proven absence are the
 * result handler's decision (tallyRetry.ts), made when the connector reports. This module only reads the queue and writes notices.
 */
import { alertTeamConnectorQuiet } from "./tallyTeamAlert.server";
import type { Db } from "./db.server";
import { startRun, finishRun } from "./orchestrator.server";
import { versionAtLeast } from "./tallyConnector";
import { YEAR_CONNECTOR_VERSION } from "./tallyPeriod";
import { expireStaleLeases, settleManualPostings } from "./tallyPosting.server";
import { recordSyncEvent } from "./tallySyncEvents.server";

export const TALLY_AGENT_LABEL = "Tally sync agent";
/** A connector that has not checked in for this long is offline (it normally checks in every two minutes). */
export const OFFLINE_MINUTES = 15;
/** Approved entries must have waited this long before the firm is told. */
export const WAITING_MINUTES = 30;
/** A held entry is mentioned once it has waited this long. */
export const HELD_HOURS = 24;

export interface TallyTickResult {
  firms: number;
  settled: number;
  expired: number;
  notices: number;
}

type NoticeKind = "tally_year_unknown" | "tally_connector_offline" | "tally_held";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

async function notifyOnce(db: Db, firmId: string, businessId: string | null, kind: NoticeKind, title: string, message: string, now: Date, extra: Record<string, unknown> = {}): Promise<boolean> {
  const dayStart = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
  const { data: seen } = await db.from("ca_notifications").select("id").eq("ca_firm_id", firmId).eq("type", kind).gte("created_at", dayStart).limit(1);
  if (seen?.length) return false;
  const { error } = await db.from("ca_notifications").insert({ ca_firm_id: firmId, business_id: businessId, type: kind, severity: "warning", title, message, is_read: false, created_at: now.toISOString(), metadata: extra });
  if (error) return false;
  await recordSyncEvent(db, { firmId, businessId, event: "agent_notice", actorKind: "agent", detail: `${title}. ${message}`.slice(0, 600) });
  return true;
}

/** One pass over every firm that has a Tally connector. Safe to run often: each notice is sent at most once a day. */
export async function tallyTick(db: Db, opts: { now?: Date; maxFirms?: number } = {}): Promise<TallyTickResult> {
  const now = opts.now ?? new Date();
  const total: TallyTickResult = { firms: 0, settled: 0, expired: 0, notices: 0 };
  const { data: cons } = await db.from("ca_tally_connectors").select("id, ca_firm_id, name, agent_version, last_seen_at").eq("is_active", true).limit(500);
  const byFirm = new Map<string, { id: string; name: string; agent_version: string | null; last_seen_at: string | null }[]>();
  for (const c of cons ?? []) {
    const list = byFirm.get(c.ca_firm_id as string) ?? [];
    list.push({ id: c.id as string, name: String(c.name ?? "connector"), agent_version: (c.agent_version as string | null) ?? null, last_seen_at: (c.last_seen_at as string | null) ?? null });
    byFirm.set(c.ca_firm_id as string, list);
  }
  for (const [firmId, connectors] of [...byFirm].slice(0, opts.maxFirms ?? 100)) {
    const started = Date.now();
    total.firms++;
    const did = { settled: 0, expired: 0, notices: 0 };
    const lines: string[] = [];
    try {
      did.expired = await expireStaleLeases(db, firmId, now.getTime());
      did.settled = await settleManualPostings(db, firmId);

      const { data: posts } = await db.from("ca_tally_postings").select("id, company_id, business_id, status, approved_at, updated_at").eq("ca_firm_id", firmId).in("status", ["queued", "failed"]).limit(2000);
      const { data: cos } = await db.from("ca_tally_companies").select("id, connector_id, company_name, fy_start").eq("ca_firm_id", firmId);
      const queued = (posts ?? []).filter((p) => p.status === "queued");
      const held = (posts ?? []).filter((p) => p.status === "failed");

      // 1. The connector cannot read the company's year, so nothing can be sent for it.
      for (const co of cos ?? []) {
        if (co.fy_start) continue;
        const mine = queued.filter((p) => p.company_id === co.id);
        if (!mine.length) continue;
        const con = connectors.find((c) => c.id === co.connector_id);
        const tooOld = !con || !versionAtLeast(con.agent_version, YEAR_CONNECTOR_VERSION);
        const msg = tooOld
          ? `${plural(mine.length, "approved entry", "approved entries")} for ${co.company_name} cannot be sent to Tally yet: FynHelp does not know the company's financial year. Update the FynHelp connector to ${YEAR_CONNECTOR_VERSION} on the Tally PC so it can read it, or ask a partner to confirm the year on the client's Tally screen. Nothing is sent until then.`
          : `${plural(mine.length, "approved entry", "approved entries")} for ${co.company_name} cannot be sent to Tally yet: the connector could not read the company's financial year from Tally. Ask a partner to confirm the year on the client's Tally screen. Nothing is sent until then.`;
        if (await notifyOnce(db, firmId, (mine[0]!.business_id as string | null) ?? null, "tally_year_unknown", "Approved entries are waiting for the company's financial year", msg, now, { company: co.company_name, version: con?.agent_version ?? null })) {
          did.notices++;
          lines.push(`told the firm that ${co.company_name} needs its financial year (${tooOld ? "connector update" : "partner confirmation"})`);
        }
      }

      // 2. The connector is offline while approved entries wait.
      const waitedLongEnough = queued.filter((p) => p.approved_at && Date.parse(String(p.approved_at)) < now.getTime() - WAITING_MINUTES * 60_000);
      for (const con of connectors) {
        const companyIds = new Set((cos ?? []).filter((c) => c.connector_id === con.id && c.fy_start).map((c) => c.id as string));
        const stuck = waitedLongEnough.filter((p) => companyIds.has(p.company_id as string));
        const seen = con.last_seen_at ? Date.parse(con.last_seen_at) : 0;
        if (!stuck.length || seen > now.getTime() - OFFLINE_MINUTES * 60_000) continue;
        const when = seen ? new Date(seen).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "ever";
        if (await notifyOnce(db, firmId, (stuck[0]!.business_id as string | null) ?? null, "tally_connector_offline", "The Tally connector is offline", `${plural(stuck.length, "approved entry is", "approved entries are")} waiting, and the connector "${con.name}" has not checked in since ${when}. Start Tally and the connector on that PC, or export the entries as a Tally import file from the client's Tally screen.`, now, { connector: con.id })) {
          did.notices++;
          lines.push(`told the firm the connector "${con.name}" is offline with entries waiting`);
        }
        // The FynHelp team hears too, once a day per connector, so we can call before the firm has to.
        const { data: fm } = await db.from("ca_firms").select("firm_name").eq("id", firmId).maybeSingle();
        if (await alertTeamConnectorQuiet(db, { firmId, firmName: String(fm?.firm_name ?? "A firm"), connectorId: con.id, connectorName: con.name, version: con.agent_version, stuck: stuck.length, lastSeenAt: con.last_seen_at }, now)) lines.push(`told the FynHelp team that "${con.name}" is quiet with entries waiting`);
      }

      // 3. Held entries nobody has looked at.
      const longHeld = held.filter((p) => p.updated_at && Date.parse(String(p.updated_at)) < now.getTime() - HELD_HOURS * 3_600_000);
      if (longHeld.length && (await notifyOnce(db, firmId, (longHeld[0]!.business_id as string | null) ?? null, "tally_held", "Entries are waiting for a check against Tally", `${plural(longHeld.length, "entry has", "entries have")} been held for more than a day. Tally may or may not hold ${longHeld.length === 1 ? "it" : "them"}. Open the client's Tally screen and use "Check in Tally" to settle each one.`, now, { count: longHeld.length }))) {
        did.notices++;
        lines.push(`reminded the firm about ${plural(longHeld.length, "held entry", "held entries")}`);
      }
    } catch (e) {
      lines.push(`stopped early: ${(e as Error).message}`);
    }
    if (did.expired) lines.unshift(`held ${plural(did.expired, "entry", "entries")} the connector never reported on`);
    if (did.settled) lines.unshift(`closed ${plural(did.settled, "hand import", "hand imports")} that the Day Book now shows`);
    total.settled += did.settled;
    total.expired += did.expired;
    total.notices += did.notices;
    if (lines.length) {
      // Only a pass that did something is logged, so the run log reads as a record of what the agent actually did.
      const runId = await startRun(db, { firmId, agent: "orchestrator", trigger: "schedule", subjectLabel: TALLY_AGENT_LABEL });
      await finishRun(db, runId, started, { summary: lines.join("; "), detail: { ...did } });
    }
  }
  return total;
}
