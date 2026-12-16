/**
 * The financial year (April to March) a screen should work in. Audit rule: the year comes from the client's own papers, never from a
 * constant in the code. Order of trust: the year the 26AS names, then the year the Day Book covers, then the year of today's date.
 */

/** "2025-26" for any date from 1 Apr 2025 to 31 Mar 2026. Null when the date is not YYYY-MM-DD. */
export function fyOfDate(iso: string): string | null {
  const m = /^(\d{4})-(\d{2})-\d{2}/.exec(iso);
  if (!m) return null;
  const y = Number(m[1]);
  const start = Number(m[2]) >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** The year most of the vouchers fall in (a Day Book that spills a few days into the next year still reads as its own year). */
export function fyOfVouchers(vouchers: { date: string }[]): string | null {
  const count = new Map<string, number>();
  for (const v of vouchers) {
    const fy = fyOfDate(v.date);
    if (fy) count.set(fy, (count.get(fy) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [fy, n] of count) if (!best || n > count.get(best)!) best = fy;
  return best;
}

export function currentFy(today: Date = new Date()): string {
  return fyOfDate(today.toISOString().slice(0, 10))!;
}

/** The year to work in, and where it came from. */
export function workingFy(opts: { as26Fy?: string | null; vouchers?: { date: string }[] | null; today?: Date }): { fy: string; from: "26AS" | "Day Book" | "today" } {
  if (opts.as26Fy && /^\d{4}-\d{2}$/.test(opts.as26Fy)) return { fy: opts.as26Fy, from: "26AS" };
  const fromBooks = opts.vouchers?.length ? fyOfVouchers(opts.vouchers) : null;
  if (fromBooks) return { fy: fromBooks, from: "Day Book" };
  return { fy: currentFy(opts.today), from: "today" };
}
