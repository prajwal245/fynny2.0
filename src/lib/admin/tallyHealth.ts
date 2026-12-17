/**
 * Tally connector health for the FynHelp team: one row per connector, saying in plain words whether it can do its job.
 * Pure, so every rule is tested. The Admin page and the team alert both read this, so they can never disagree.
 *
 * A connector is "act" when approved entries are stuck because of it, "watch" when something will become a problem,
 * and "ok" otherwise. "Stuck" means approved and waiting longer than the sync agent's own limit.
 */
import { versionAtLeast } from "@/lib/practice/tallyConnector";

/** Same limits the Tally sync agent uses, restated here so this file stays free of server code. */
export const QUIET_MINUTES = 15;
export const STUCK_MINUTES = 30;

export interface HealthConnector {
  id: string;
  ca_firm_id: string;
  name: string | null;
  agent_version: string | null;
  last_seen_at: string | null;
  is_active: boolean;
  last_error?: string | null;
}
export interface HealthCompany {
  id: string;
  ca_firm_id: string;
  connector_id: string | null;
  company_name: string | null;
  business_id: string | null;
  fy_start: string | null;
}
export interface HealthPosting {
  company_id: string;
  status: string;
  approved_at: string | null;
  updated_at: string | null;
}

export type HealthLevel = "ok" | "watch" | "act";

export interface HealthRow {
  connectorId: string;
  firmId: string;
  name: string;
  version: string | null;
  /** Older than the latest offered version, or unknown. */
  outdated: boolean;
  lastSeenAt: string | null;
  quiet: boolean;
  companies: number;
  unlinked: number;
  yearUnknown: number;
  /** Approved, not yet sent, for longer than STUCK_MINUTES. */
  stuck: number;
  /** Failed or held for a person to check against Tally. */
  held: number;
  level: HealthLevel;
  reasons: string[];
  /** True when the team should be told: the connector is quiet and approved entries are waiting on it. */
  alert: boolean;
}

export interface HealthSummary {
  connectors: number;
  act: number;
  watch: number;
  ok: number;
  stuck: number;
  held: number;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function summariseTallyHealth(
  input: { connectors: HealthConnector[]; companies: HealthCompany[]; postings: HealthPosting[] },
  nowMs: number,
  latestVersion?: string | null,
): { rows: HealthRow[]; summary: HealthSummary } {
  const rows: HealthRow[] = [];
  for (const c of input.connectors) {
    if (!c.is_active) continue;
    const cos = input.companies.filter((x) => x.connector_id === c.id);
    const ids = new Set(cos.map((x) => x.id));
    const mine = input.postings.filter((p) => ids.has(p.company_id));
    const seen = c.last_seen_at ? Date.parse(c.last_seen_at) : 0;
    const quiet = !seen || seen < nowMs - QUIET_MINUTES * 60_000;
    const stuck = mine.filter(
      (p) => p.status === "queued" && p.approved_at && Date.parse(p.approved_at) < nowMs - STUCK_MINUTES * 60_000,
    ).length;
    const held = mine.filter((p) => p.status === "failed").length;
    const unlinked = cos.filter((x) => !x.business_id).length;
    const yearUnknown = cos.filter((x) => !x.fy_start).length;
    const outdated = latestVersion ? !versionAtLeast(c.agent_version, latestVersion) : !c.agent_version;

    const reasons: string[] = [];
    let level: HealthLevel = "ok";
    const raise = (l: HealthLevel) => {
      if (l === "act" || (l === "watch" && level === "ok")) level = l;
    };
    if (stuck && quiet) { reasons.push(`${plural(stuck, "approved entry is", "approved entries are")} waiting and the connector has gone quiet`); raise("act"); }
    else if (stuck) { reasons.push(`${plural(stuck, "approved entry has", "approved entries have")} waited more than ${STUCK_MINUTES} minutes`); raise("act"); }
    else if (quiet) { reasons.push(seen ? "Not seen for more than 15 minutes" : "Has never connected"); raise("watch"); }
    if (held) { reasons.push(`${plural(held, "entry is", "entries are")} held for a check against Tally`); raise("act"); }
    if (unlinked) { reasons.push(`${plural(unlinked, "company is", "companies are")} not linked to a client`); raise("watch"); }
    if (yearUnknown) { reasons.push(`Financial year not known for ${plural(yearUnknown, "company", "companies")}`); raise(mine.some((p) => p.status === "queued") ? "act" : "watch"); }
    if (outdated) { reasons.push(c.agent_version ? `Old version ${c.agent_version}` : "Version unknown"); raise("watch"); }
    if (c.last_error) { reasons.push(`Last error: ${String(c.last_error).slice(0, 120)}`); raise("watch"); }

    rows.push({
      connectorId: c.id,
      firmId: c.ca_firm_id,
      name: c.name || "connector",
      version: c.agent_version,
      outdated,
      lastSeenAt: c.last_seen_at,
      quiet,
      companies: cos.length,
      unlinked,
      yearUnknown,
      stuck,
      held,
      level,
      reasons,
      alert: quiet && stuck > 0,
    });
  }
  const order: Record<HealthLevel, number> = { act: 0, watch: 1, ok: 2 };
  rows.sort((a, b) => order[a.level] - order[b.level] || b.stuck - a.stuck);
  return {
    rows,
    summary: {
      connectors: rows.length,
      act: rows.filter((r) => r.level === "act").length,
      watch: rows.filter((r) => r.level === "watch").length,
      ok: rows.filter((r) => r.level === "ok").length,
      stuck: rows.reduce((s, r) => s + r.stuck, 0),
      held: rows.reduce((s, r) => s + r.held, 0),
    },
  };
}
