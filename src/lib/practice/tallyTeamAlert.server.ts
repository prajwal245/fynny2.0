/**
 * Tells the FynHelp team when a customer's Tally connector has gone quiet while approved entries wait on it.
 * The firm is told separately by the sync agent; this is for us, so we can reach out before the firm has to ask.
 * One alert per connector per day. Carries counts and names only: never amounts, narrations or ledger names.
 */
import type { Db } from "./db.server";
import { recordSyncEvent } from "./tallySyncEvents.server";
import { sendEmail } from "./email.server";

export const TEAM_ALERT_HOURS = 24;

export interface TeamAlertFacts {
  firmId: string;
  firmName: string;
  connectorId: string;
  connectorName: string;
  version: string | null;
  stuck: number;
  lastSeenAt: string | null;
}

export function teamAlertMessage(f: TeamAlertFacts): { subject: string; text: string; html: string } {
  const seen = f.lastSeenAt ? new Date(f.lastSeenAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) + " IST" : "never";
  const lines = [
    `${f.firmName}: the Tally connector "${f.connectorName}" has gone quiet.`,
    `${f.stuck} approved ${f.stuck === 1 ? "entry is" : "entries are"} waiting to be sent to Tally.`,
    `Last seen: ${seen}. Version: ${f.version ?? "unknown"}.`,
    "Usual causes: the PC is off or asleep, TallyPrime is closed, or the connector window was closed. Call the firm before they have to ask.",
    "Admin, Tally health shows the full list.",
  ];
  return {
    subject: `Tally connector quiet with entries waiting: ${f.firmName}`,
    text: lines.join("\n"),
    html: lines.map((l) => `<p>${l.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>`).join(""),
  };
}

/** Returns true when an alert was recorded now, false when one was already sent in the last day. Never throws. */
export async function alertTeamConnectorQuiet(db: Db, f: TeamAlertFacts, now: Date): Promise<boolean> {
  try {
    const tag = `[connector:${f.connectorId}]`;
    const since = new Date(now.getTime() - TEAM_ALERT_HOURS * 3_600_000).toISOString();
    const { data: recent } = await db
      .from("ca_tally_sync_events")
      .select("id")
      .eq("ca_firm_id", f.firmId)
      .eq("event", "team_alert")
      .gte("created_at", since)
      .like("detail", `%${tag}%`)
      .limit(1);
    if (recent?.length) return false;
    const m = teamAlertMessage(f);
    const to = process.env["TALLY_ALERT_EMAIL"] || "support@fynhelp.com";
    const sent = await sendEmail({ to, subject: m.subject, text: m.text, html: m.html });
    await recordSyncEvent(db, {
      firmId: f.firmId,
      event: "team_alert",
      actorKind: "agent",
      detail: `${tag} Told the FynHelp team (${sent.sent ? "email sent" : sent.simulated ? "email not configured, recorded only" : "email failed"}): ${f.stuck} waiting, last seen ${f.lastSeenAt ?? "never"}.`,
    });
    return true;
  } catch {
    return false;
  }
}
