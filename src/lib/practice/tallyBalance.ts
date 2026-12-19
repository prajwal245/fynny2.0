/**
 * The day-balance read-back: after a batch is confirmed posted, Tally's closing balance on that date is compared with the statement's own
 * running balance for the same date. Pure, so every rule is tested.
 *
 * What it can and cannot say. The two agree only when Tally holds everything the statement does up to that date and opened at the same
 * figure, so "agree" is strong proof. A difference is not an error in what was posted: it is the money still missing from Tally, or an opening
 * that differs. It is shown as a figure to explain, never as a failure. Only the amounts are compared, not Dr or Cr, because the sign Tally
 * prints for a bank balance has not been checked against a real TallyPrime.
 */
import { rupees as inr } from "@/lib/format";

export const BALANCE_CONNECTOR_VERSION = "1.8.0";
/** A request nobody answered in this long is closed as unread, so a connector that went away does not leave it open. */
export const BALANCE_STALE_MINUTES = 15;

export interface StatementLine {
  txn_date: string;
  row_index: number | null;
  balance: number | string | null;
}

/** The statement's balance after its last line on `asOn` (by row order), or null when that line has no printed balance. */
export function expectedClosingOn(lines: StatementLine[], asOn: string): number | null {
  const day = lines.filter((l) => l.txn_date === asOn);
  if (!day.length) return null;
  const last = [...day].sort((a, b) => (a.row_index ?? 0) - (b.row_index ?? 0))[day.length - 1]!;
  if (last.balance === null || last.balance === undefined || last.balance === "") return null;
  const n = Number(last.balance);
  return Number.isFinite(n) ? Math.round(Math.abs(n) * 100) / 100 : null;
}

export type BalanceVerdict = { state: "agree" | "differs"; diff: number; note: string };


export function compareBalances(expected: number, tally: number, asOn: string, ledger: string): BalanceVerdict {
  const diff = Math.round((Math.abs(tally) - Math.abs(expected)) * 100) / 100;
  if (Math.abs(diff) < 0.005)
    return { state: "agree", diff: 0, note: `${ledger} in Tally and the statement agree on ${asOn}: ${inr(Math.abs(tally))}.` };
  return {
    state: "differs",
    diff,
    note: `${ledger} on ${asOn}: Tally ${inr(Math.abs(tally))}, statement ${inr(Math.abs(expected))}, difference ${inr(Math.abs(diff))}. This is money not yet in Tally, or an opening balance that differs.`,
  };
}
