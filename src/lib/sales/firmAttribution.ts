/**
 * The columns written on a new firm for where it came from, built in one place so the two copies cannot disagree:
 *   lead_attribution            first and last click (what the sales dashboard reads)
 *   signup_*                    first touch and channel (what the existing channel report reads)
 *   signup_helped_by            the rep the person named, only when it is an active rep
 * Both copies are tidied the same way. One update writes all of them, so a firm never has one without the other.
 */
import { tidyTag } from "../leadAttribution";

export interface AttributionIn {
  channel: string;
  source?: string;
  medium?: string;
  campaign?: string;
  content?: string;
  term?: string;
  landing?: string;
  referrerHost?: string;
}
export interface LeadIn {
  first?: Record<string, unknown>;
  last?: Record<string, unknown>;
}

const t = (v: string | undefined) => (v ? tidyTag(v) || null : null);

export function firmAttributionColumns(input: { attribution?: AttributionIn; lead?: LeadIn; helpedBy?: string; activeHandles?: ReadonlySet<string>; now?: Date }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const { lead, attribution: a } = input;
  if (lead && (Object.keys(lead.first ?? {}).length || Object.keys(lead.last ?? {}).length)) out["lead_attribution"] = lead;
  if (a) {
    out["signup_channel"] = a.channel;
    out["signup_source"] = t(a.source);
    out["signup_medium"] = t(a.medium);
    out["signup_campaign"] = t(a.campaign);
    out["signup_content"] = t(a.content);
    out["signup_term"] = t(a.term);
    out["signup_landing"] = a.landing ?? null;
    out["signup_referrer_host"] = a.referrerHost ?? null;
    out["signup_attributed_at"] = (input.now ?? new Date()).toISOString();
  }
  const h = input.helpedBy?.trim().toLowerCase();
  if (h && input.activeHandles?.has(h)) out["signup_helped_by"] = h;
  return out;
}
