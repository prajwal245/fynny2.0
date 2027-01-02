/**
 * The one way money and dates are written in FynHelp. Every screen, message and export uses these, so the same figure never appears as
 * "₹-1,20,000.00" in one place and "−₹1,20,000" in another, and the same date never appears as 2024-10-26, 05 Apr 2024 and 18 Sept 2024.
 *
 *  - Money: rupees with paise always shown (an accounting figure is exact), Indian grouping (₹1,20,000.00), a true minus sign in front
 *    of the symbol for negatives (−₹1,20,000.00).
 *  - Dates: DD Mon YYYY with a three-letter month ("05 Apr 2024"), the same in every locale (no ICU "Sept").
 */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function rupees(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const paise = Math.round(Math.abs(n) * 100);
  const body = (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${paise > 0 && n < 0 ? "−" : ""}₹${body}`;
}

/** "2024-10-26", "2024-10-26T10:00:00Z" or a Date → "26 Oct 2024". Anything that is not a date is returned as it came. */
export function dateLabel(v: string | Date | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  // A moment in time (with a zone) is shown as the day it was in India: 01:40 IST on the 30th is the 29th in UTC, and the person saw the 30th (D-088).
  const moment = v instanceof Date || /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/.test(String(v));
  const asDate = v instanceof Date ? v : moment ? new Date(String(v)) : null;
  const s = asDate && !Number.isNaN(asDate.getTime()) ? asDate.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) : v instanceof Date ? "" : String(v);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return s;
  const mon = Number(m[2]);
  if (mon < 1 || mon > 12) return s;
  return `${m[3]} ${MONTHS[mon - 1]} ${m[1]}`;
}
