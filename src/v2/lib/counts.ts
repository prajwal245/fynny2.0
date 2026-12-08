/** One definition of the month's bank-line counts, used by the header, the stat tiles and the notices. */
export interface CountRow { matchStatus?: string | null }

export function bankCounts(bank: CountRow[], openExceptions: number) {
  const matched = bank.filter((r) => r.matchStatus === "matched").length;
  const ignored = bank.filter((r) => r.matchStatus === "ignored").length;
  const unmatched = bank.length - matched - ignored;
  // Open exceptions are a subset of the unmatched lines: the rest are explained or waiting for a statement.
  const toDecide = Math.min(openExceptions, unmatched);
  return { total: bank.length, matched, ignored, unmatched, toDecide, explained: unmatched - toDecide };
}
