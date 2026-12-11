/**
 * Which books ledger is which bank statement, decided by what both contain.
 *
 * A Tally bank ledger is named by whoever set it up ("SBI-9269"); the statement carries the bank's own masked account number
 * ("XXXXXXX5153"). The last four digits of the two need not agree, and when they do not, matching by digits leaves the statement with
 * no books to match and the ledger "waiting for its statement" even though the statement is in the file. Real clients are like this.
 *
 * The content settles it: if most of a statement's lines (same day, same direction, same amount) are also lines of one ledger, that
 * ledger is that account. Pure and cautious: a link needs a real overlap, never a guess, and never overrides a ledger that already
 * has a statement of its own number.
 */

export interface LinkBankLine {
  /** The statement's own account tail (last four digits), or null when it prints none. */
  tail: string | null;
  date: string;
  direction: "in" | "out";
  amount: number;
}
export interface LinkBookLine {
  /** The tail of the bank ledger this entry names ("SBI-9269" gives "9269"), or null. */
  ledgerTail: string | null;
  date: string;
  direction: "in" | "out";
  amount: number;
}
export interface AccountLink {
  ledgerTail: string;
  statementTail: string;
  /** Statement lines that have a same-day, same-direction, same-amount entry in that ledger. */
  matched: number;
  /** Lines the statement has in the period. */
  of: number;
}

const DAY = 86_400_000;
const cents = (n: number) => Math.round(n * 100);
const dayNo = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / DAY);

/** A link needs at least this many shared lines, and at least this share of the statement's lines. */
export const MIN_SHARED_LINES = 5;
export const MIN_SHARE = 0.6;

export function linkAccountsByContent(bank: LinkBankLine[], books: LinkBookLine[]): AccountLink[] {
  const stmtTails = new Set(bank.map((b) => b.tail).filter((t): t is string => Boolean(t)));
  const ledgerTails = new Set(books.map((b) => b.ledgerTail).filter((t): t is string => Boolean(t)));
  const candidates: AccountLink[] = [];
  for (const s of stmtTails) {
    const lines = bank.filter((b) => b.tail === s);
    if (lines.length < MIN_SHARED_LINES) continue;
    for (const l of ledgerTails) {
      // A ledger whose own digits are a statement's digits is that statement's ledger already.
      if (l === s || stmtTails.has(l)) continue;
      const pool = books.filter((b) => b.ledgerTail === l);
      if (pool.length < MIN_SHARED_LINES) continue;
      const taken = new Set<number>();
      let matched = 0;
      for (const b of lines) {
        const at = pool.findIndex((p, i) => !taken.has(i) && p.direction === b.direction && cents(p.amount) === cents(b.amount) && Math.abs(dayNo(p.date) - dayNo(b.date)) <= 1);
        if (at >= 0) {
          taken.add(at);
          matched++;
        }
      }
      if (matched >= MIN_SHARED_LINES && matched / lines.length >= MIN_SHARE) candidates.push({ ledgerTail: l, statementTail: s, matched, of: lines.length });
    }
  }
  // Best overlap first; one ledger belongs to one statement and one statement to one ledger.
  candidates.sort((a, b) => b.matched / b.of - a.matched / a.of || b.matched - a.matched);
  const usedLedger = new Set<string>();
  const usedStatement = new Set<string>();
  const out: AccountLink[] = [];
  for (const c of candidates) {
    if (usedLedger.has(c.ledgerTail) || usedStatement.has(c.statementTail)) continue;
    usedLedger.add(c.ledgerTail);
    usedStatement.add(c.statementTail);
    out.push(c);
  }
  return out;
}
