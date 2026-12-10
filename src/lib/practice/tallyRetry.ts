/**
 * What to do with an entry once the connector reports back: the one place that decides whether anything is tried again.
 *
 * The rule is narrow on purpose. Writing the same voucher twice is the worst thing this integration can do, so an entry is queued
 * again automatically only when it is PROVEN that Tally does not hold it:
 *   - the connector never delivered the request (Tally was unreachable, or the company was not open), or
 *   - the request went out and no answer came, but a read-back of the voucher's id found nothing in Tally.
 * Even then it is at most MAX_AUTO_RETRIES more times, waiting longer each time, and the id (REMOTEID) never changes, so a retry that
 * somehow reaches a voucher Tally already has is recognised by id and cannot make a second one.
 * Everything else a person looks at: an entry Tally refused, a reply that cannot be read, a voucher that may or may not be there.
 *
 * Pure: no database, no clock except the one passed in.
 */
import { parseTallyReply } from "./tallyReply";

export const MAX_AUTO_RETRIES = 3;
/** Minutes to wait before retry 1, 2 and 3. */
export const RETRY_DELAY_MINUTES = [2, 10, 30] as const;

/** Where the attempt stopped, as the connector saw it. */
export type Phase =
  /** The connector's own checks refused the entry; nothing was sent. */
  | "refused"
  /** The request never reached Tally (not reachable, or the company was not open). */
  | "not_sent"
  /** The request went out but no answer came back (timeout, connection cut). */
  | "no_reply"
  /** Tally answered. */
  | "reply";

/** What a read-back of the voucher's id found in Tally. */
export type Lookup = "present" | "absent" | "unknown" | "duplicate";

export interface ResultInput {
  /** Tally's XML answer, when there was one. */
  reply?: string;
  /** The connector's own error text, when the attempt did not get an answer. */
  error?: string;
  phase?: Phase;
  lookup?: Lookup;
  /** The connector read the voucher back and its money, date, type and ledgers matched. */
  verified?: boolean;
  verifyNote?: string;
  /** How many attempts have now been made, this one included. */
  attempts: number;
}

export type Decision =
  /** In Tally, proven. */
  | { kind: "posted"; why: string }
  /** Not in Tally, proven; try again after the delay. */
  | { kind: "requeue"; why: string; delayMinutes: number; retry: number }
  /** A person must look: it may or may not be in Tally. */
  | { kind: "held"; why: string }
  /** Refused or out of retries. Will not be tried again by itself. */
  | { kind: "dead"; why: string };

/** A sentence that ends in exactly one full stop. */
const stop = (t: string) => (/[.!?]$/.test(t) ? t : `${t}.`);

const retryOrDead = (attempts: number, why: string): Decision => {
  const retry = attempts; // after attempt 1 this is retry 1
  if (retry <= MAX_AUTO_RETRIES)
    return { kind: "requeue", why: `${why} Trying again automatically (retry ${retry} of ${MAX_AUTO_RETRIES}).`, delayMinutes: RETRY_DELAY_MINUTES[retry - 1]!, retry };
  return { kind: "dead", why: `${why} It was tried ${attempts} times and Tally never held it. A person needs to look.` };
};

export function decideResult(i: ResultInput): Decision {
  const note = (i.verifyNote ?? "").replace(/\s+/g, " ").slice(0, 200);
  // 1. The connector refused before sending: a rule failed, not a hiccup. Retrying would fail the same way.
  if (i.phase === "refused") return { kind: "dead", why: i.error?.trim() || "The connector refused this entry." };

  // 2. Never delivered: Tally cannot have it.
  if (i.phase === "not_sent") return retryOrDead(i.attempts, i.error?.trim() || "The request did not reach Tally.");

  const reply = i.reply ? parseTallyReply(i.reply) : null;

  // 3. Tally answered with exactly one creation.
  if (reply?.outcome === "created") {
    if (i.verified === false) return { kind: "held", why: `Tally said it created this entry, but reading it back did not confirm it: ${stop(note || "no detail")} Check Tally before approving it again.` };
    return { kind: "posted", why: i.verified === true && note ? `Created, and read back: ${note}` : "Tally created the entry." };
  }

  // 4. Tally refused it: the problem is in the entry. Never retried.
  if (reply?.outcome === "rejected") return { kind: "dead", why: reply.detail };

  // 5. Tally altered, combined or ignored: it probably already holds this id. Only a read-back that matches settles it.
  if (reply?.outcome === "exists") {
    if (i.lookup === "present" && i.verified === true) return { kind: "posted", why: `Tally already held this entry (found by its id and matching). ${note}`.trim() };
    return { kind: "held", why: `${reply.detail} Check Tally: if the entry is there, mark it as posted.` };
  }

  // 6. No usable answer (a timeout, a cut connection, a web page instead of XML). The request may have been processed.
  //    Only the id read-back can tell, and only "absent" or a matching "present" lets anything happen without a person.
  if (i.lookup === "present" && i.verified === true) return { kind: "posted", why: `No answer came, but Tally holds the entry (found by its id and matching). ${note}`.trim() };
  if (i.lookup === "absent") return retryOrDead(i.attempts, "No answer came from Tally, and Tally does not hold the entry.");
  if (i.lookup === "duplicate") return { kind: "held", why: "Tally holds more than one entry with this id. Check Tally for a duplicate." };
  return {
    kind: "held",
    why: (i.error?.trim() || reply?.detail || "Tally did not confirm this entry.") + " It may or may not have been created: check Tally for this voucher before trying again.",
  };
}

/** When the next automatic attempt may run, from now. */
export const nextAttemptAt = (delayMinutes: number, now: Date = new Date()) => new Date(now.getTime() + delayMinutes * 60_000).toISOString();
