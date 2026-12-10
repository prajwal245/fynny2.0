/**
 * The counters of the Recon tab, worked out once from the same lines so no two of them can disagree.
 * "Bank lines left" and "Book entries left" are lines with no match yet (open or marked Exception); "open exceptions" is the queue a
 * person works through. A line can be marked Exception with no open row in the queue (the queue is read separately); that gap is
 * counted and shown, never hidden behind a bare "0 open exceptions".
 */
export interface LineLike {
  matchStatus?: string;
}

const left = (r: LineLike) => r.matchStatus !== "matched" && r.matchStatus !== "ignored";

export interface ReconCounters {
  bank: { total: number; matched: number; setAside: number; left: number; markedException: number };
  books: { total: number; matched: number; setAside: number; left: number; markedException: number };
  left: number;
  openExceptions: number;
  /** Lines marked Exception that have no open row in the queue. */
  unlisted: number;
  sentence: string;
}

const side = (rows: LineLike[]) => ({
  total: rows.length,
  matched: rows.filter((r) => r.matchStatus === "matched").length,
  setAside: rows.filter((r) => r.matchStatus === "ignored").length,
  left: rows.filter(left).length,
  markedException: rows.filter((r) => r.matchStatus === "exception").length,
});

const n = (c: number, one: string, many: string) => `${c.toLocaleString("en-IN")} ${c === 1 ? one : many}`;

export function reconCounters(bank: LineLike[], books: LineLike[], openExceptions: number): ReconCounters {
  const b = side(bank);
  const k = side(books);
  const marked = b.markedException + k.markedException;
  // A bank line and its book entry are one decision, so the queue can hold fewer rows than there are lines marked Exception.
  const unlisted = openExceptions === 0 ? marked : 0;
  const total = b.left + k.left;
  const sentence = total
    ? `${n(b.left, "bank line", "bank lines")} and ${n(k.left, "book entry", "book entries")} are not matched yet. ${
        openExceptions
          ? `${n(openExceptions, "open exception", "open exceptions")} ${openExceptions === 1 ? "is" : "are"} in the queue; a bank line and its book entry count as one decision there.`
          : marked
            ? `${n(marked, "line is", "lines are")} marked Exception but none is listed in the queue yet. Press Run recon to list them.`
            : "None has been looked at yet. Press Run recon."
      }`
    : "Every line in this month is matched or explained.";
  return { bank: b, books: k, left: total, openExceptions, unlisted, sentence };
}
