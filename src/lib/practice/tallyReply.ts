/**
 * What TallyPrime answered to an Import Data request, read completely.
 *
 * An HTTP 200 only says Tally's server replied. Whether a voucher was made is in the XML: counters for created, altered, combined,
 * ignored, errors and cancelled (and the last id), and one <LINEERROR> for each line Tally refused (TallyHelp, "Import Data" and
 * "XML Request and Response Formats"). A voucher counts as made only when exactly one was created and nothing else happened.
 *
 * Pure and isomorphic. The connector (public/downloads/fynhelp-tally-connector.mjs) holds a mirror of this rule that it applies before it
 * reports; tests/unit/practice/tally-reply.test.ts runs the same replies through both so they cannot drift apart.
 */

export type ReplyOutcome =
  /** Exactly one voucher was created and nothing else happened. The only outcome that can become "In Tally". */
  | "created"
  /** Tally altered, combined or ignored a voucher instead of creating one: it probably already holds this id. Never a success. */
  | "exists"
  /** Tally refused: errors, line errors, exceptions or more than one creation. */
  | "rejected"
  /** The answer was not a Tally import reply at all (empty, a web page, an unknown request). */
  | "unreadable";

export interface TallyReply {
  /** True only for outcome "created". */
  ok: boolean;
  outcome: ReplyOutcome;
  created: number;
  altered: number;
  deleted: number;
  combined: number;
  ignored: number;
  errors: number;
  cancelled: number;
  exceptions: number;
  lastId: string | null;
  /** Every refusal Tally gave, in order, as plain text. */
  messages: string[];
  /** The first of them, or null. */
  message: string | null;
  /** One sentence for the screen: what Tally said, in words a person can act on. */
  detail: string;
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

const counter = (xml: string, tag: string): number | null => {
  const m = new RegExp(`<${tag}>\\s*(-?\\d+)\\s*</${tag}>`, "i").exec(xml);
  return m ? Number(m[1]) : null;
};

export function parseTallyReply(xml: string): TallyReply {
  const text = typeof xml === "string" ? xml : "";
  const tags = {
    created: counter(text, "CREATED"),
    altered: counter(text, "ALTERED"),
    deleted: counter(text, "DELETED"),
    combined: counter(text, "COMBINED"),
    ignored: counter(text, "IGNORED"),
    errors: counter(text, "ERRORS"),
    cancelled: counter(text, "CANCELLED"),
    exceptions: counter(text, "EXCEPTIONS"),
  };
  const messages = [
    ...[...text.matchAll(/<LINEERROR>([\s\S]*?)<\/LINEERROR>/gi)].map((m) => decode(m[1] ?? "")),
    // Tally answers a request it cannot process with a bare sentence inside <RESPONSE>. A <RESPONSE> that holds the counters
    // (the normal reply) has child tags, so only a response made of plain text is read as a refusal.
    ...[...text.matchAll(/<RESPONSE>([^<]+)<\/RESPONSE>/gi)].map((m) => decode(m[1] ?? "")),
  ].filter(Boolean);
  const n = (v: number | null) => v ?? 0;
  const base = {
    created: n(tags.created),
    altered: n(tags.altered),
    deleted: n(tags.deleted),
    combined: n(tags.combined),
    ignored: n(tags.ignored),
    errors: n(tags.errors),
    cancelled: n(tags.cancelled),
    exceptions: n(tags.exceptions),
    lastId: decode(/<LASTVCHID>([\s\S]*?)<\/LASTVCHID>/i.exec(text)?.[1] ?? "") || null,
    messages,
    message: messages[0] ?? null,
  };
  const sawCounters = Object.values(tags).some((v) => v !== null);
  const done = (outcome: ReplyOutcome, detail: string): TallyReply => ({ ...base, ok: outcome === "created", outcome, detail });

  if (!sawCounters && !messages.length) return done("unreadable", text.trim() ? "Tally's answer was not an import reply, so nothing can be assumed." : "Tally sent no answer.");
  if (messages.length || base.errors > 0 || base.exceptions > 0)
    return done("rejected", messages[0] ?? (base.errors ? `Tally refused the entry (${base.errors} error${base.errors === 1 ? "" : "s"}).` : "Tally logged the entry as an import exception."));
  if (base.created === 1 && !base.altered && !base.combined && !base.ignored && !base.cancelled && !base.deleted) return done("created", "Tally created the voucher.");
  if (base.created === 0 && (base.altered > 0 || base.combined > 0 || base.ignored > 0))
    return done("exists", "Tally changed, combined or ignored a voucher instead of creating one. It most likely already has this entry, so nothing new was made.");
  if (base.created > 1) return done("rejected", `Tally created ${base.created} vouchers for one entry. Check Tally for duplicates.`);
  return done("rejected", "Tally did not create the entry.");
}
