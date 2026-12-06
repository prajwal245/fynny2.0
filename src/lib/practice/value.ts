/**
 * The value a month shows: how much of the bank statement FynHelp handled by itself and how much is left for a person.
 * Pure, so every figure can be checked by hand. Nothing here is invented: when a count is missing the field is null and the screen
 * says so. The hours figure is an ESTIMATE with its assumption in plain sight (seconds a person takes per line by hand).
 */
export const DEFAULT_SECONDS_PER_LINE = 45;

export interface ValueInput {
  /** Bank lines dated in the month, all of them (including those set aside). */
  bankLines: number;
  /** Matched by FynHelp's own stages. */
  autoMatched: number;
  /** Matched by a person. */
  manualMatched: number;
  /** Own-account transfers and reversed payments paired and set aside by FynHelp. */
  setAside: number;
  /** Decisions a person still has to make (a bank line and its book entry count once; explained ones are not counted). */
  decisionsLeft: number;
  secondsPerLine?: number;
}

export interface ValueSummary {
  bankLines: number;
  /** Lines that were real work: all lines less those set aside as transfers or reversals. */
  workLines: number;
  autoMatched: number;
  manualMatched: number;
  setAside: number;
  decisionsLeft: number;
  /** Share of the work lines FynHelp matched without a person, 0 to 100. Null when there are no work lines. */
  autoPct: number | null;
  /** Lines FynHelp handled alone (matched or set aside). */
  handledByFynHelp: number;
  secondsPerLine: number;
  /** Estimated hours of manual ticking saved: handled lines times seconds per line. */
  hoursSaved: number;
  /** One plain sentence, with the assumption stated. */
  sentence: string;
  /** Time from the first upload to Bank and Books Closed, when the server has worked it out. */
  timing?: CloseTiming;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function valueFrom(i: ValueInput): ValueSummary {
  const secondsPerLine = i.secondsPerLine && i.secondsPerLine > 0 ? i.secondsPerLine : DEFAULT_SECONDS_PER_LINE;
  const setAside = Math.max(0, i.setAside);
  const workLines = Math.max(0, i.bankLines - setAside);
  const auto = Math.max(0, i.autoMatched);
  const handled = auto + setAside;
  const autoPct = workLines > 0 ? round1(Math.min(100, (auto / workLines) * 100)) : null;
  const hoursSaved = round1((handled * secondsPerLine) / 3600);
  const sentence =
    autoPct === null
      ? "No bank lines in this month yet."
      : `${autoPct}% of ${workLines} bank line${workLines === 1 ? "" : "s"} matched automatically (${auto}); ${setAside ? `${setAside} more set aside as transfers or reversals; ` : ""}${i.decisionsLeft} decision${i.decisionsLeft === 1 ? "" : "s"} left for a person. About ${hoursSaved} hour${hoursSaved === 1 ? "" : "s"} of manual ticking saved, assuming ${secondsPerLine} seconds a line by hand.`;
  return { bankLines: i.bankLines, workLines, autoMatched: auto, manualMatched: Math.max(0, i.manualMatched), setAside, decisionsLeft: i.decisionsLeft, autoPct, handledByFynHelp: handled, secondsPerLine, hoursSaved, sentence };
}

/* ── time from the first upload to Bank and Books Closed ── */

export interface CloseTiming {
  /** Client-months in the figure: how many reached Bank and Books Closed. */
  closed: number;
  /** Client-months with lines in the month, closed or not. */
  total: number;
  /** For one client: that month's days. Firm-wide: the median of the closed ones. Null when none has closed. */
  days: number | null;
}

/**
 * One plain line. "Closed" here means: statements and books are in, Recon has run, and no decision is left for a person. The clock runs from the first
 * file uploaded for the month to the last change that cleared the last decision (or the last Recon run, if later). Nothing is guessed: with no closed month it says so.
 */
export function closeLine(t: CloseTiming | null | undefined, scope: "client" | "firm"): string {
  if (!t || t.total === 0) return "No month to time yet.";
  if (t.closed === 0 || t.days === null) return `Not closed yet${t.total > 1 ? ` (${t.total} client-months open)` : ""}.`;
  const d = t.days < 1 ? `${Math.max(0, Math.round(t.days * 24))} hours` : `${t.days} day${t.days === 1 ? "" : "s"}`;
  return scope === "client" ? `Bank and Books Closed ${d} after the first upload.` : `Bank and Books Closed a median ${d} after the first upload (${t.closed} of ${t.total} client-months closed).`;
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length ? (s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2) : null; };

/** Per client-month timestamps in, the figure out. Pure, so a hand count can be checked against it. */
export function closeTimingFrom(months: { opened: string | null; closed: string | null }[]): CloseTiming {
  const withLines = months.filter((m) => m.opened);
  const days = withLines.filter((m) => m.closed).map((m) => (Date.parse(m.closed!) - Date.parse(m.opened!)) / 86_400_000).filter((d) => d >= 0);
  const med = median(days);
  return { closed: days.length, total: withLines.length, days: med === null ? null : Math.round(med * 10) / 10 };
}
