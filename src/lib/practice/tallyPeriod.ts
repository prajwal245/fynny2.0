/**
 * Which period an entry may be written into.
 *
 * An entry may be sent to Tally only when its date lies inside the financial year of the company it is meant for, on or after the day
 * the company's books begin, and (unless a partner says otherwise, with a reason) in a month FynHelp has not yet signed off.
 * The year comes from the Tally connector (1.7.0 and later) or from a partner who confirmed it in FynHelp. With neither, the answer
 * is "unknown" and nothing is sent: a wrong period is worse than a delay.
 *
 * Pure. Dates are ISO strings (YYYY-MM-DD), compared as text.
 */

/** The first connector version that reads each company's financial year from Tally. */
export const YEAR_CONNECTOR_VERSION = "1.7.0";

export type PeriodSource = "tally" | "person";

export interface CompanyPeriod {
  /** First day of the financial year, "2026-04-01". */
  fyStart: string | null;
  /** Last day of the financial year; derived from the start (twelve months) when not given. */
  fyEnd?: string | null;
  /** First day of the company's books, when Tally says. Nothing earlier may be written. */
  booksFrom?: string | null;
  source?: PeriodSource | null;
}

export type PeriodCode = "period_unknown" | "before_books" | "outside_year" | "signed_off";

export type PeriodVerdict =
  | { ok: true; fyStart: string; fyEnd: string; month: string }
  | { ok: false; code: PeriodCode; message: string; /** Only a signed-off month can be overridden, and only with a reason. */ overridable: boolean };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDate = (s: unknown): s is string => typeof s === "string" && ISO.test(s) && !Number.isNaN(Date.parse(s));

/** The twelve-month year that starts on `start` ends the day before its anniversary. */
export function fyEndOf(start: string): string {
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y + 1, m - 1, d - 1)).toISOString().slice(0, 10);
}

/** The Indian financial year (April to March) a date falls in, as its first day. */
export function indianFyStart(date: string): string {
  const y = Number(date.slice(0, 4));
  return `${Number(date.slice(5, 7)) >= 4 ? y : y - 1}-04-01`;
}

const dmy = (iso: string) => `${iso.slice(8)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;

export function checkPostingDate(args: { date: string; period: CompanyPeriod | null | undefined; signedOffMonths?: Iterable<string> }): PeriodVerdict {
  const { date, period } = args;
  if (!isIsoDate(date)) return { ok: false, code: "outside_year", message: "The entry has no usable date.", overridable: false };
  if (!period || !isIsoDate(period.fyStart))
    return {
      ok: false,
      code: "period_unknown",
      overridable: false,
      message: "FynHelp does not know this company's financial year yet. Update the FynHelp connector to 1.7.0, which reads it from Tally, or have a partner confirm the year in FynHelp. Nothing is sent until then.",
    };
  const fyStart = period.fyStart;
  const fyEnd = isIsoDate(period.fyEnd) ? period.fyEnd : fyEndOf(fyStart);
  if (isIsoDate(period.booksFrom) && date < period.booksFrom)
    return { ok: false, code: "before_books", overridable: false, message: `This entry is dated ${dmy(date)}, before the company's books begin on ${dmy(period.booksFrom)}.` };
  if (date < fyStart || date > fyEnd)
    return { ok: false, code: "outside_year", overridable: false, message: `This entry is dated ${dmy(date)}, outside the company's financial year ${dmy(fyStart)} to ${dmy(fyEnd)}. It belongs in the company for its own year.` };
  const month = date.slice(0, 7);
  if (args.signedOffMonths && new Set(args.signedOffMonths).has(month))
    return { ok: false, code: "signed_off", overridable: true, message: `${month} is already signed off in FynHelp. A partner can post into it only with a reason, which is recorded.` };
  return { ok: true, fyStart, fyEnd, month };
}

/** The same company, compared the way Tally names are: case and spacing do not make two companies. */
export const sameCompany = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

/** An override needs a real reason: at least ten characters of words, not filler. */
export function overrideReasonProblem(reason: unknown): string | null {
  const r = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : "";
  if (r.length < 10) return "Give a reason of at least ten characters. It is kept with the entry.";
  if (/^(.)\1+$/.test(r) || !/[a-z]{3}/i.test(r)) return "Give a reason in words. It is kept with the entry.";
  return null;
}
