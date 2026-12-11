/**
 * Who gets the credit for a sign-up. One rule, written once, used by the dashboard, the CSV and the backfill.
 *
 *  1. A manager's correction wins (it is stored apart from the captured tags, never over them).
 *  2. Otherwise the LAST tagged click within 30 days before the sign-up.
 *  3. If the last click is untagged or older than that, the FIRST click.
 *  4. If the tag carries no known rep, an SDR-medium tag is shown as "unknown handle" (a typo such as "vaibav" is visible,
 *     never dropped and never guessed). Anything else is "unattributed".
 *  5. Only when there is no rep from the tags, the person's own answer ("someone from FynHelp helped me") may name one.
 *
 * Pure: no clock, no database. The caller passes the sign-up time.
 */

export const CREDIT_WINDOW_DAYS = 30;
const DAY = 86_400_000;

/** Mediums the sales team uses for personal links. Anything else is marketing and never credited to a person by default. */
export const SDR_MEDIA = ["call-followup", "direct", "dm", "group", "referral", "qr", "organic-social"] as const;

export interface Touch {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  landing?: string;
  /** Milliseconds since 1970. */
  ts?: number;
}
export interface LeadAttr {
  first?: Touch | null;
  last?: Touch | null;
}
export interface Override {
  handle: string | null;
  reason?: string | null;
  by?: string | null;
  at?: string | null;
}
export interface CreditInput {
  /** Milliseconds since 1970. */
  signupAt: number;
  lead: LeadAttr | null | undefined;
  /** Handles of active reps, lower case. */
  knownHandles: ReadonlySet<string>;
  override?: Override | null;
  /** The handle the person picked on the sign-up form. */
  helpedBy?: string | null;
}

export type CreditState = "credited" | "unknown_handle" | "unattributed";
export type CreditVia = "override" | "last_click" | "first_click" | "helped_by" | "none";
export interface Credit {
  state: CreditState;
  /** The rep credited (state "credited"). */
  handle: string | null;
  /** What the link said when it named nobody we know (state "unknown_handle"). */
  rawHandle: string | null;
  via: CreditVia;
  /** The tags the credit came from. */
  touch: Touch | null;
  medium: string | null;
  campaign: string | null;
  term: string | null;
  override: Override | null;
}

const tagged = (t: Touch | null | undefined): t is Touch => Boolean(t && (t.utm_source || t.utm_medium || t.utm_campaign || t.utm_content));

/** "vaibhav-group-2" is Vaibhav's second group link. */
export function repHandleOf(content: string | null | undefined): string | null {
  const c = String(content ?? "").trim().toLowerCase();
  if (!c) return null;
  return c.replace(/-group-\d+$/, "") || null;
}

export function isSdrMedium(m: string | null | undefined): boolean {
  return (SDR_MEDIA as readonly string[]).includes(String(m ?? "").toLowerCase());
}

/** The touch the credit looks at: the last tagged click inside the window, else the first click. */
export function creditedTouch(lead: LeadAttr | null | undefined, signupAt: number): { touch: Touch | null; via: CreditVia } {
  const last = lead?.last;
  if (tagged(last)) {
    const age = signupAt - (last.ts ?? NaN);
    // A click time that is missing or in the future (clock drift) cannot be shown to be inside the window.
    if (Number.isFinite(age) && age >= -5 * 60_000 && age <= CREDIT_WINDOW_DAYS * DAY) return { touch: last, via: "last_click" };
  }
  const first = lead?.first;
  if (tagged(first)) return { touch: first, via: "first_click" };
  return { touch: null, via: "none" };
}

export function creditFor(input: CreditInput): Credit {
  const { touch, via } = creditedTouch(input.lead, input.signupAt);
  const base = {
    touch,
    medium: touch?.utm_medium ?? null,
    campaign: touch?.utm_campaign ?? null,
    term: touch?.utm_term ?? null,
  };
  const ov = input.override && input.override.handle ? input.override : null;
  if (ov) {
    return { ...base, state: "credited", handle: ov.handle!.toLowerCase(), rawHandle: null, via: "override", override: ov };
  }
  const raw = repHandleOf(touch?.utm_content);
  if (touch && raw && input.knownHandles.has(raw)) {
    return { ...base, state: "credited", handle: raw, rawHandle: null, via, override: null };
  }
  const helped = input.helpedBy ? input.helpedBy.trim().toLowerCase() : "";
  if (helped && input.knownHandles.has(helped)) {
    return { ...base, state: "credited", handle: helped, rawHandle: null, via: "helped_by", override: null };
  }
  if (touch && raw && isSdrMedium(touch.utm_medium)) {
    return { ...base, state: "unknown_handle", handle: null, rawHandle: touch.utm_content ?? raw, via, override: null };
  }
  return { ...base, state: "unattributed", handle: null, rawHandle: null, via: touch ? via : "none", override: null };
}

/* ── dates in India ─────────────────────────────────────── */

const IST = 5.5 * 3_600_000;
/** The calendar day (YYYY-MM-DD) of an instant, in India. */
export function istDay(ms: number): string {
  return new Date(ms + IST).toISOString().slice(0, 10);
}
/** The instant a given India calendar day starts. */
export function istDayStart(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) - IST;
}
/** Monday to Friday between two India days, both included. */
export function workingDays(from: string, to: string): number {
  let n = 0;
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY) {
    const dow = new Date(t).getUTCDay();
    if (dow !== 0 && dow !== 6) n++;
  }
  return n;
}
/** Monday to Sunday of the week a given India day falls in. */
export function istWeek(day: string): { from: string; to: string } {
  const t = Date.parse(`${day}T00:00:00Z`);
  const dow = (new Date(t).getUTCDay() + 6) % 7; // Monday = 0
  const iso = (x: number) => new Date(x).toISOString().slice(0, 10);
  return { from: iso(t - dow * DAY), to: iso(t - dow * DAY + 6 * DAY) };
}
