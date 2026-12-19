/**
 * Recon agent — deterministic bank vs books matching.
 *
 *   Stage 1  exact  amount = amount, date = date, reference equal (or both empty)
 *   Stage 1b pair   same amount within 2 days and the only such pair either
 *                   way (a bank UTR never equals a Tally voucher number)
 *   Stage 2  fuzzy  weighted score (amount 40%, date 25%, counterparty 25%,
 *                   reference 10%) inside a tolerance and a date window
 *   Stage 3  rules  counterparty alias table + narration rules (bank charges,
 *                   interest …) with their own windows
 *   Stage 4  split  one book entry paid in 2–3 bank lines, or one bank line
 *                   covering 2–3 book entries: exact sum, same party
 *
 * No AI is involved: the same input always produces the same matches, and
 * every match and exception carries the numbers that explain it.
 */
import { returnedChequePairs } from "../narrate/flows";
import {
  daysBetween,
  parseDate,
  formatRupees,
  normaliseRef,
  normaliseText,
  toPaise,
  type Direction,
  type Side,
} from "../core";

export interface ReconTxn {
  id: string;
  side: Side;
  direction: Direction;
  amount: number;
  txn_date: string;
  counterparty: string | null;
  reference: string | null;
  description: string | null;
  category: string | null;
}

export interface ReconConfig {
  amountToleranceAbs: number; // rupees
  amountTolerancePct: number; // fraction of amount
  dateWindowDays: number;
  fuzzyThreshold: number;
  /** A best candidate must beat the runner-up by this much to auto-match. */
  ambiguityMargin: number;
  aliasDateWindowDays: number;
}

export const DEFAULT_RECON_CONFIG: ReconConfig = {
  amountToleranceAbs: 1,
  amountTolerancePct: 0.001,
  dateWindowDays: 3,
  fuzzyThreshold: 0.82,
  ambiguityMargin: 0.03,
  aliasDateWindowDays: 7,
};

export interface ReconRule {
  id: string;
  name: string;
  /** Any of these (case-insensitive) in the bank narration triggers the rule. */
  narration_any: string[];
  direction?: Direction | null;
  /** Tag written on the transaction, e.g. "bank_charge". */
  tag: string;
  /** Book entries count as the counterpart if their narration/category contains any of these. */
  book_narration_any?: string[];
  date_window_days?: number;
  /** A line above this amount is never read as this rule (a bank charge is small). */
  max_amount?: number;
}

export interface CounterpartyAlias {
  alias: string;
  canonical: string;
}

export const DEFAULT_RULES: ReconRule[] = [
  {
    id: "default:bank_charges",
    name: "Bank charges",
    narration_any: [
      "bank charges",
      "chrg",
      "chgs",
      "sms charges",
      "sms chg",
      "sms chgs",
      "chq ret chgs",
      "chq return charges",
      "cheque return charges",
      "amc",
      "service charge",
      "min bal",
      "non-maint",
      "non maint",
      "debit card fee",
      "card fee",
      "imps chg",
      "neft chg",
      "rtgs chg",
      "gst on chg",
      "gst on charges",
    ],
    direction: "out",
    tag: "bank_charge",
    book_narration_any: ["bank charge", "bank charges", "charges"],
    date_window_days: 31,
    max_amount: 100_000,
  },
  {
    id: "default:interest",
    name: "Bank interest",
    narration_any: [
      "int pd",
      "int.pd",
      "interest",
      "int cr",
      "int.coll",
      "sb int",
    ],
    direction: "in",
    tag: "interest",
    book_narration_any: ["interest"],
    date_window_days: 31,
  },
  {
    id: "default:tax",
    name: "Tax payments",
    narration_any: [
      "gst pmt",
      "gst challan",
      "cbdt",
      "tds",
      "advance tax",
      "itns",
    ],
    direction: "out",
    tag: "tax",
    book_narration_any: ["gst", "tds", "tax"],
    date_window_days: 10,
  },
];

export type ReasonCode =
  | "amount_mismatch"
  | "date_gap"
  | "missing_counterparty"
  | "duplicate_suspect"
  | "no_candidate"
  | "partial_payment_suspect"
  | "reference_mismatch";

export type MatchStage = "exact" | "fuzzy" | "rules";

export interface MatchExplanation {
  amount_diff: number;
  date_gap_days: number;
  /** Set when a date could not be read, so the gap above is a stand-in and the date scored zero. */
  date_unreadable?: boolean;
  counterparty_score: number;
  reference_score: number;
  rule?: string;
  alias?: string;
  /** Lines matched together as one part payment share a group id. */
  group?: string;
  note?: string;
}

export interface MatchDecision {
  bank_txn_id: string;
  book_txn_ids: string[];
  stage: MatchStage;
  score: number;
  explanation: MatchExplanation;
}

export interface Candidate {
  txn_id: string;
  score: number;
  reason: string;
  amount: number;
  txn_date: string;
  description: string | null;
}

export interface ExceptionDecision {
  txn_id: string;
  side: Side;
  reason_code: ReasonCode;
  stage_reached: MatchStage;
  candidates: Candidate[];
  tag: string | null;
  detail: string;
}

export interface ReconOutcome {
  matches: MatchDecision[];
  exceptions: ExceptionDecision[];
  tags: Record<string, string>;
  stats: {
    bank_count: number;
    book_count: number;
    matched: number;
    matched_by_stage: Record<MatchStage, number>;
    matched_value: number;
    exceptions: number;
    exceptions_by_reason: Partial<Record<ReasonCode, number>>;
    at_risk_value: number;
  };
}

/* ── scoring helpers ────────────────────────────────────── */

export function tolerance(amount: number, cfg: ReconConfig): number {
  return Math.max(cfg.amountToleranceAbs, amount * cfg.amountTolerancePct);
}

function bigrams(s: string): string[] {
  const t = s.replace(/\s+/g, "");
  const out: string[] = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}

const STOP = new Set([
  "pvt",
  "ltd",
  "private",
  "limited",
  "llp",
  "india",
  "the",
  "and",
  "co",
  "company",
  "inc",
  "corp",
  "enterprises",
  "traders",
  "services",
]);

interface PreparedName {
  n: string;
  tokens: string[];
  grams: string[];
}
const PREPARED = new Map<string, PreparedName>();

/** A name's normal form, tokens and bigrams, computed once per distinct string. */
function prepared(raw: string): PreparedName {
  let p = PREPARED.get(raw);
  if (p) return p;
  const n = normaliseText(raw);
  const tokens = n.split(" ").filter((t) => t.length > 1 && !STOP.has(t));
  p = { n, tokens, grams: bigrams(tokens.join(" ") || n) };
  if (PREPARED.size > 100_000) PREPARED.clear();
  PREPARED.set(raw, p);
  return p;
}

/** Similarity of two names in [0, 1]: best of token overlap and bigram Dice. */
export function nameScore(a: string, b: string): number {
  const pa = prepared(a);
  const pb = prepared(b);
  const na = pa.n;
  const nb = pb.n;
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = pa.tokens;
  const tb = pb.tokens;
  let overlap = 0;
  if (ta.length && tb.length) {
    const hits = ta.filter((t) =>
      tb.some(
        (x) =>
          x === t ||
          (t.length > 3 && x.startsWith(t)) ||
          (x.length > 3 && t.startsWith(x)),
      ),
    ).length;
    overlap = hits / Math.min(ta.length, tb.length);
  }
  const ga = pa.grams;
  const gb = pb.grams;
  let dice = 0;
  if (ga.length && gb.length) {
    const pool = new Map<string, number>();
    for (const g of gb) pool.set(g, (pool.get(g) ?? 0) + 1);
    let inter = 0;
    for (const g of ga) {
      const c = pool.get(g);
      if (c) {
        inter++;
        pool.set(g, c - 1);
      }
    }
    dice = (2 * inter) / (ga.length + gb.length);
  }
  return Math.min(1, Math.max(overlap, dice));
}

export class AliasBook {
  private map = new Map<string, string>();
  constructor(aliases: CounterpartyAlias[]) {
    for (const a of aliases) {
      const k = normaliseText(a.alias);
      if (k) this.map.set(k, normaliseText(a.canonical));
    }
  }
  private memo = new Map<string, string | null>();
  /** Canonical name for a counterparty or narration, if the alias table knows it. */
  resolve(text: string | null | undefined): string | null {
    const n = normaliseText(text);
    if (!n) return null;
    if (!this.map.size) return null;
    const hit = this.memo.get(n);
    if (hit !== undefined) return hit;
    const found = this.lookup(n);
    this.memo.set(n, found);
    return found;
  }
  private lookup(n: string): string | null {
    if (this.map.has(n)) return this.map.get(n)!;
    for (const [alias, canonical] of this.map) {
      if (alias.length >= 4 && ` ${n} `.includes(` ${alias} `))
        return canonical;
    }
    for (const canonical of new Set(this.map.values())) {
      if (canonical === n) return canonical;
    }
    return null;
  }
}

const partyText = (t: ReconTxn) => t.counterparty || t.description || "";

export function counterpartyScore(
  a: ReconTxn,
  b: ReconTxn,
  aliases: AliasBook,
): number {
  const ca = aliases.resolve(a.counterparty) ?? aliases.resolve(a.description);
  const cb = aliases.resolve(b.counterparty) ?? aliases.resolve(b.description);
  if (ca && cb) return ca === cb ? 1 : 0;
  const pa = partyText(a);
  const pb = partyText(b);
  if (!pa || !pb) return 0.5; // nothing to compare: neutral
  // Narrations are long: compare each counterparty against the other's full text too.
  return Math.max(
    nameScore(pa, pb),
    a.counterparty ? nameScore(a.counterparty, b.description ?? "") * 0.95 : 0,
    b.counterparty ? nameScore(b.counterparty, a.description ?? "") * 0.95 : 0,
  );
}


/**
 * Payment reference numbers found in a line: the UPI / IMPS reference (12 digits), a NEFT / RTGS UTR (bank code and digits),
 * or a long reference column. They sit in the narration on both sides, so one that appears on a bank line and on a book entry
 * says they are the same payment even when many receipts have the same amount on the same day.
 */
export function paymentRefs(t: ReconTxn): string[] {
  const text = `${t.reference ?? ""} ${t.description ?? ""} ${t.counterparty ?? ""}`.toUpperCase();
  const out = new Set<string>();
  for (const m of text.match(/(?<![0-9])\d{12}(?![0-9])/g) ?? []) out.add(m);
  for (const m of text.match(/\b[A-Z]{4}[A-Z0-9]\d{10,18}\b/g) ?? []) out.add(m);
  const own = normaliseRef(t.reference);
  if (own.length >= 8) out.add(own);
  return [...out];
}

export function referenceScore(a: ReconTxn, b: ReconTxn): number {
  const pa = paymentRefs(a);
  const pb = paymentRefs(b);
  if (pa.some((r) => pb.includes(r))) return 1;
  // Both lines carry a UPI / UTR number and they differ: these are different payments.
  if (pa.some((r) => r.length >= 12) && pb.some((r) => r.length >= 12)) return 0;
  const ra = normaliseRef(a.reference);
  const rb = normaliseRef(b.reference);
  if (!ra && !rb) return 0.5;
  if (!ra || !rb) {
    // A reference often sits inside the other side's narration.
    const other = normaliseRef(ra ? b.description : a.description);
    const ref = ra || rb;
    return ref.length >= 6 && other.includes(ref) ? 0.9 : 0.3;
  }
  if (ra === rb) return 1;
  if (ra.length >= 6 && rb.length >= 6 && (ra.includes(rb) || rb.includes(ra)))
    return 0.8;
  return 0;
}

export function fuzzyScore(
  bank: ReconTxn,
  book: ReconTxn,
  cfg: ReconConfig,
  aliases: AliasBook,
) {
  const diff = Math.abs(toPaise(bank.amount) - toPaise(book.amount)) / 100;
  const tol = tolerance(bank.amount, cfg);
  // A date that is not a calendar date gives no gap: it scores zero for date, never NaN, which would poison the whole score.
  const dateOk = Boolean(parseDate(bank.txn_date) && parseDate(book.txn_date));
  const gap = dateOk ? daysBetween(parseDate(bank.txn_date)!, parseDate(book.txn_date)!) : cfg.dateWindowDays + 1;
  const amountSim = diff === 0 ? 1 : Math.max(0, 1 - diff / (tol * 2));
  const dateSim = Math.max(0, 1 - gap / (cfg.dateWindowDays + 1));
  const cp = counterpartyScore(bank, book, aliases);
  const ref = referenceScore(bank, book);
  const score = 0.4 * amountSim + 0.25 * dateSim + 0.25 * cp + 0.1 * ref;
  return {
    score: Math.round(score * 1000) / 1000,
    explanation: {
      amount_diff: diff,
      date_gap_days: gap,
      ...(dateOk ? {} : { date_unreadable: true }),
      counterparty_score: Math.round(cp * 100) / 100,
      reference_score: ref,
    },
  };
}

const byDateThenId = (a: ReconTxn, b: ReconTxn) =>
  a.txn_date === b.txn_date
    ? a.id < b.id
      ? -1
      : 1
    : a.txn_date < b.txn_date
      ? -1
      : 1;

const includesAny = (text: string, words: string[] | undefined) => {
  if (!words?.length) return false;
  const n = ` ${normaliseText(text)} `;
  return words.some(
    (w) => n.includes(` ${normaliseText(w)} `) || n.includes(normaliseText(w)),
  );
};

/* ── the engine ─────────────────────────────────────────── */

export function reconcile(
  bankIn: ReconTxn[],
  booksIn: ReconTxn[],
  opts: {
    config?: Partial<ReconConfig>;
    rules?: ReconRule[];
    aliases?: CounterpartyAlias[];
    /** Bank lines outside the run (already matched, or the prior weeks), so a
     *  returned cheque can still be paired with its deposit. */
    pairContext?: ReconTxn[];
  } = {},
): ReconOutcome {
  const cfg: ReconConfig = { ...DEFAULT_RECON_CONFIG, ...(opts.config ?? {}) };
  const rules = opts.rules ?? DEFAULT_RULES;
  const aliases = new AliasBook(opts.aliases ?? []);
  const bank = [...bankIn].sort(byDateThenId);
  const books = [...booksIn].sort(byDateThenId);

  // Lookups by direction and exact amount, in the sorted order of each side, so a stage never
  // scans every line to find the few that could possibly pair.
  const keyOf = (t: ReconTxn) => `${t.direction}|${toPaise(t.amount)}`;
  const indexBy = (list: ReconTxn[]) => {
    const m = new Map<string, ReconTxn[]>();
    for (const t of list) (m.get(keyOf(t)) ?? m.set(keyOf(t), []).get(keyOf(t))!).push(t);
    return m;
  };
  const bankByAmount = indexBy(bank);
  const booksByAmount = indexBy(books);
  const orderOf = new Map<string, number>(books.map((b, i) => [b.id, i]));
  // Books of one direction sorted by amount, for "within tolerance" lookups.
  const sortedBooks = { in: [] as ReconTxn[], out: [] as ReconTxn[] };
  // A book entry with no readable direction (neither in nor out) cannot be matched by direction: leave it unmatched instead of failing the run.
  for (const b of books) if (b.direction === "in" || b.direction === "out") sortedBooks[b.direction].push(b);
  sortedBooks.in.sort((a, b) => a.amount - b.amount);
  sortedBooks.out.sort((a, b) => a.amount - b.amount);
  /** Books of the same direction whose amount is within `tol` of `amount`, in the sorted order of `books`. */
  const booksNear = (direction: Direction, amount: number, tol: number) => {
    const arr = sortedBooks[direction];
    const lo = amount - tol - 0.005;
    let a = 0;
    let z = arr.length;
    while (a < z) {
      const mid = (a + z) >> 1;
      if (arr[mid]!.amount < lo) a = mid + 1;
      else z = mid;
    }
    const out: ReconTxn[] = [];
    for (let i = a; i < arr.length && arr[i]!.amount <= amount + tol + 0.005; i++) out.push(arr[i]!);
    return out.sort((x, y) => orderOf.get(x.id)! - orderOf.get(y.id)!);
  };

  const usedBank = new Set<string>();
  const usedBook = new Set<string>();
  const matches: MatchDecision[] = [];
  const tags: Record<string, string> = {};
  const ambiguous = new Set<string>();

  // Stage 0 — the same UPI / UTR reference on both sides. Shops and restaurants book hundreds of receipts of the same amount;
  // the reference is what tells them apart. A reference is used only when it points to one entry on each side.
  const REF_WINDOW = 10;
  const bookRefs = new Map<string, ReconTxn[]>();
  for (const b of books) for (const r of paymentRefs(b)) (bookRefs.get(r) ?? bookRefs.set(r, []).get(r)!).push(b);
  const bankRefs = new Map<string, ReconTxn[]>();
  for (const t of bank) for (const r of paymentRefs(t)) (bankRefs.get(r) ?? bankRefs.set(r, []).get(r)!).push(t);
  for (const t of bank) {
    if (usedBank.has(t.id)) continue;
    const cands = new Map<string, ReconTxn>();
    for (const r of paymentRefs(t))
      for (const b of bookRefs.get(r) ?? [])
        if (
          !usedBook.has(b.id) &&
          b.direction === t.direction &&
          toPaise(b.amount) === toPaise(t.amount) &&
          daysBetween(t.txn_date, b.txn_date) <= REF_WINDOW
        )
          cands.set(b.id, b);
    if (cands.size !== 1) continue;
    const b = [...cands.values()][0]!;
    const rivals = new Set<string>();
    for (const r of paymentRefs(b))
      for (const o of bankRefs.get(r) ?? [])
        if (!usedBank.has(o.id) && o.direction === b.direction && toPaise(o.amount) === toPaise(b.amount)) rivals.add(o.id);
    if (rivals.size !== 1) continue;
    usedBank.add(t.id);
    usedBook.add(b.id);
    const s = fuzzyScore(t, b, cfg, aliases);
    matches.push({
      bank_txn_id: t.id,
      book_txn_ids: [b.id],
      stage: "exact",
      score: 1,
      explanation: { ...s.explanation, reference_score: 1, note: "Same UPI / UTR reference number on the bank line and the book entry" },
    });
  }

  // Stage 1 — exact.
  const bucket = new Map<string, ReconTxn[]>();
  for (const b of books) {
    const k = `${b.direction}|${toPaise(b.amount)}|${b.txn_date}`;
    (bucket.get(k) ?? bucket.set(k, []).get(k)!).push(b);
  }
  for (const t of bank) {
    const list = bucket.get(
      `${t.direction}|${toPaise(t.amount)}|${t.txn_date}`,
    );
    if (!list) continue;
    const ref = normaliseRef(t.reference);
    const pick =
      list.find(
        (b) =>
          !usedBook.has(b.id) &&
          ref !== "" &&
          normaliseRef(b.reference) === ref,
      ) ??
      (() => {
        const free = list.filter((b) => !usedBook.has(b.id) && ref === "" && normaliseRef(b.reference) === "");
        // Several entries with this amount and date: take the one whose party agrees, not simply the first, so two receipts of the
        // same amount from different customers are not swapped.
        if (free.length < 2) return free[0];
        return free.reduce((best, b) => (fuzzyScore(t, b, cfg, aliases).score > fuzzyScore(t, best, cfg, aliases).score ? b : best), free[0]!);
      })();
    if (!pick) continue;
    usedBank.add(t.id);
    usedBook.add(pick.id);
    matches.push({
      bank_txn_id: t.id,
      book_txn_ids: [pick.id],
      stage: "exact",
      score: 1,
      explanation: {
        amount_diff: 0,
        date_gap_days: 0,
        counterparty_score:
          Math.round(counterpartyScore(t, pick, aliases) * 100) / 100,
        reference_score: ref ? 1 : 0.5,
      },
    });
  }

  // Stage 1b — same amount within 2 days, and the only such pair either way.
  // References are ignored: a bank UTR or cheque number never equals a Tally
  // voucher number. Uniqueness is what makes this safe.
  const PAIR_WINDOW = 2;
  const samePair = (a: ReconTxn, b: ReconTxn) =>
    a.direction === b.direction &&
    toPaise(a.amount) === toPaise(b.amount) &&
    daysBetween(a.txn_date, b.txn_date) <= PAIR_WINDOW;
  for (const t of bank) {
    if (usedBank.has(t.id)) continue;
    const cands = (booksByAmount.get(keyOf(t)) ?? []).filter((b) => !usedBook.has(b.id) && samePair(t, b));
    if (cands.length !== 1) continue;
    const b = cands[0];
    if ((bankByAmount.get(keyOf(b)) ?? []).some((o) => o.id !== t.id && !usedBank.has(o.id) && samePair(o, b))) continue;
    usedBank.add(t.id);
    usedBook.add(b.id);
    const gap = daysBetween(t.txn_date, b.txn_date);
    const s = fuzzyScore(t, b, cfg, aliases);
    matches.push({
      bank_txn_id: t.id,
      book_txn_ids: [b.id],
      stage: gap === 0 ? "exact" : "fuzzy",
      score: gap === 0 ? 1 : Math.max(0.9, s.score),
      explanation: { ...s.explanation, note: "Only entry with this amount within 2 days" },
    });
  }

  // Stage 1b+ — identical amounts. When the same amount appears more than once (EMIs, salaries, daily receipts, two FDR credits), no
  // line has a *unique* partner, so the stages above skip all of them. Money-wise any one-to-one pairing of identical amounts is right,
  // so they are paired here: the bank lines and book entries of one direction and amount, within two days of one another, are taken
  // as a group. With equal numbers on each side every line is paired; with unequal numbers only lines of the same date are, and the
  // surplus stays an exception that says so. Within a group the pairing follows the party (so two receipts of ₹50,000 from different
  // customers are not swapped), then the date.
  {
    const GROUP_WINDOW = 2;
    /** Pairs the lines of one cluster, best party agreement first, then nearest date. */
    const pairCluster = (cb: ReconTxn[], ck: ReconTxn[]) => {
      const equal = cb.length === ck.length;
      // A same-date group is "uniform" when it really is a group (two or more on a side) and each side looks alike: the bank lines
      // share one kind of narration, the entries share one ledger. Then no line is distinguishable, so pairing is safe.
      const norm = (x: ReconTxn) => String(x.counterparty ?? "").toLowerCase().replace(/[^a-z]/g, "");
      const uniformOnDate = (d: string) => {
        const bs = cb.filter((x) => x.txn_date === d);
        const ks = ck.filter((x) => x.txn_date === d);
        if (bs.length < 2 && ks.length < 2) return false;
        return new Set(bs.map(norm)).size <= 1 && new Set(ks.map(norm)).size <= 1;
      };
      const cand: { t: ReconTxn; b: ReconTxn; score: number; gap: number }[] = [];
      for (const t of cb)
        for (const b of ck) {
          if (usedBank.has(t.id) || usedBook.has(b.id)) continue;
          const gap = daysBetween(t.txn_date, b.txn_date);
          // Unequal numbers: which line the entry belongs to is a guess unless the party agrees, so a pair needs the same date AND the party.
          // On one date with identical amounts, which of the lines is the extra one is unknowable from the narrations (a UPI line never
          // carries the ledger's name), but the total is not: as many pairs as there are entries are made, and the surplus stays open.
          if (!equal && !(gap === 0 && uniformOnDate(t.txn_date))) continue;
          cand.push({ t, b, score: fuzzyScore(t, b, cfg, aliases).score, gap });
        }
      cand.sort((x, y) => y.score - x.score || x.gap - y.gap || (x.t.id < y.t.id ? -1 : x.t.id > y.t.id ? 1 : x.b.id < y.b.id ? -1 : 1));
      for (const c of cand) {
        if (usedBank.has(c.t.id) || usedBook.has(c.b.id)) continue;
        usedBank.add(c.t.id);
        usedBook.add(c.b.id);
        const s = fuzzyScore(c.t, c.b, cfg, aliases);
        matches.push({
          bank_txn_id: c.t.id,
          book_txn_ids: [c.b.id],
          stage: c.gap === 0 ? "exact" : "fuzzy",
          score: c.gap === 0 ? 1 : Math.max(0.9, s.score),
          explanation: {
            ...s.explanation,
            note: equal
              ? `One of ${cb.length} identical entries (same amount and direction within two days). Paired by party, then by date: any pairing gives the same total.`
              : `${cb.length} bank lines and ${ck.length} book entries have this amount on this date; ${Math.min(cb.length, ck.length)} are paired and the ${Math.abs(cb.length - ck.length)} left over stay open. The total is right; which line is the extra one is a guess.`,
          },
        });
      }
    };
    for (const [key, allBank] of bankByAmount) {
      const booksOfKey = booksByAmount.get(key) ?? [];
      // First, one day at a time: the same number of bank lines and book entries on one date (three UPI payments of ₹1,000 on the
      // 6th, three entries of ₹1,000 on the 6th) pair with each other whatever the narrations say. Chains of such days must not
      // merge into one cluster with unequal numbers, where only a party agreement could pair them.
      const dates = new Set(allBank.filter((t) => !usedBank.has(t.id)).map((t) => String(t.txn_date)));
      for (const d of [...dates].sort()) {
        const cb = allBank.filter((t) => !usedBank.has(t.id) && String(t.txn_date) === d);
        const ck = booksOfKey.filter((b) => !usedBook.has(b.id) && String(b.txn_date) === d);
        if (cb.length >= 2 && cb.length === ck.length) pairCluster(cb, ck);
      }
      const freeBank = allBank.filter((t) => !usedBank.has(t.id));
      const freeBooks = booksOfKey.filter((b) => !usedBook.has(b.id));
      if (!freeBank.length || !freeBooks.length || freeBank.length + freeBooks.length < 3) continue;
      // Clusters of lines close in time, both sides together.
      const items = [
        ...freeBank.map((t) => ({ t, side: "bank" as const })),
        ...freeBooks.map((t) => ({ t, side: "books" as const })),
      ].sort((x, y) => (x.t.txn_date < y.t.txn_date ? -1 : x.t.txn_date > y.t.txn_date ? 1 : x.t.id < y.t.id ? -1 : 1));
      const clusters: (typeof items)[] = [];
      for (const it of items) {
        const cur = clusters[clusters.length - 1];
        if (cur && daysBetween(cur[cur.length - 1]!.t.txn_date, it.t.txn_date) <= GROUP_WINDOW) cur.push(it);
        else clusters.push([it]);
      }
      for (const cl of clusters) {
        const cb = cl.filter((x) => x.side === "bank").map((x) => x.t);
        const ck = cl.filter((x) => x.side === "books").map((x) => x.t);
        if (!cb.length || !ck.length) continue;
        pairCluster(cb, ck);
      }
    }
  }

  // Stage 1c — booked a few days late. Books are often written up days after the bank
  // moved, so the same exact amount is accepted up to LATE_BOOKING_DAYS apart, but only
  // when the party or a reference agrees and the pair is unique either way.
  const LATE_BOOKING_DAYS = 5;
  // A tax payment is booked to an account ("Tax Payable"), not a party, so two tax lines agree on kind.
  const TAX_WORDS = /\b(gst|cpin|challan|tds|tax|cbdt|epf|esi)\b/i;
  const taxText = (x: ReconTxn) => `${x.counterparty ?? ""} ${x.description ?? ""} ${x.reference ?? ""}`;
  const lateIdentity = (a: ReconTxn, b: ReconTxn) =>
    referenceScore(a, b) >= 0.8 ||
    counterpartyScore(a, b, aliases) >= 0.9 ||
    (TAX_WORDS.test(taxText(a)) && TAX_WORDS.test(taxText(b)));
  const latePair = (a: ReconTxn, b: ReconTxn) =>
    a.direction === b.direction &&
    toPaise(a.amount) === toPaise(b.amount) &&
    daysBetween(a.txn_date, b.txn_date) <= LATE_BOOKING_DAYS &&
    lateIdentity(a, b);
  for (const t of bank) {
    if (usedBank.has(t.id)) continue;
    const cands = (booksByAmount.get(keyOf(t)) ?? []).filter((b) => !usedBook.has(b.id) && latePair(t, b));
    if (cands.length !== 1) continue;
    const b = cands[0]!;
    if ((bankByAmount.get(keyOf(b)) ?? []).some((o) => o.id !== t.id && !usedBank.has(o.id) && latePair(o, b))) continue;
    usedBank.add(t.id);
    usedBook.add(b.id);
    const gap = daysBetween(t.txn_date, b.txn_date);
    const s = fuzzyScore(t, b, cfg, aliases);
    matches.push({
      bank_txn_id: t.id,
      book_txn_ids: [b.id],
      stage: "fuzzy",
      score: Math.max(0.88, s.score),
      explanation: { ...s.explanation, note: `Booked ${gap} day${gap === 1 ? "" : "s"} ${new Date(b.txn_date) > new Date(t.txn_date) ? "after" : "before"} the bank date; same amount and the ${referenceScore(t, b) >= 0.8 ? "reference" : counterpartyScore(t, b, aliases) >= 0.9 ? "party" : "tax payment"} agree` },
    });
  }

  // Stage 2 — fuzzy, globally greedy on score with an ambiguity guard.
  type Pair = {
    bank: ReconTxn;
    book: ReconTxn;
    score: number;
    explanation: MatchExplanation;
  };
  const pairs: Pair[] = [];
  for (const t of bank) {
    if (usedBank.has(t.id)) continue;
    const tol = tolerance(t.amount, cfg);
    for (const b of booksNear(t.direction, t.amount, tol)) {
      if (usedBook.has(b.id)) continue;
      if (Math.abs(b.amount - t.amount) > tol) continue;
      if (daysBetween(t.txn_date, b.txn_date) > cfg.dateWindowDays) continue;
      const s = fuzzyScore(t, b, cfg, aliases);
      pairs.push({
        bank: t,
        book: b,
        score: s.score,
        explanation: s.explanation,
      });
    }
  }
  pairs.sort(
    (a, b) =>
      b.score - a.score ||
      (a.bank.id < b.bank.id ? -1 : 1) ||
      (a.book.id < b.book.id ? -1 : 1),
  );
  const byBank = new Map<string, Pair[]>();
  const byBook = new Map<string, Pair[]>();
  for (const p of pairs) {
    (byBank.get(p.bank.id) ?? byBank.set(p.bank.id, []).get(p.bank.id)!).push(
      p,
    );
    (byBook.get(p.book.id) ?? byBook.set(p.book.id, []).get(p.book.id)!).push(
      p,
    );
  }
  const isRival = (p: Pair) => (q: Pair) =>
    q !== p &&
    q.score >= p.score - cfg.ambiguityMargin &&
    !usedBank.has(q.bank.id) &&
    !usedBook.has(q.book.id);
  for (const p of pairs) {
    if (p.score < cfg.fuzzyThreshold) break;
    if (usedBank.has(p.bank.id) || usedBook.has(p.book.id)) continue;
    const rival =
      byBank.get(p.bank.id)!.find(isRival(p)) ??
      byBook.get(p.book.id)!.find(isRival(p));
    if (rival) {
      ambiguous.add(p.bank.id);
      ambiguous.add(p.book.id);
      continue;
    }
    usedBank.add(p.bank.id);
    usedBook.add(p.book.id);
    matches.push({
      bank_txn_id: p.bank.id,
      book_txn_ids: [p.book.id],
      stage: "fuzzy",
      score: p.score,
      explanation: p.explanation,
    });
  }

  // Stage 3 — rules: alias table, then narration rules.
  for (const t of bank) {
    if (usedBank.has(t.id)) continue;
    const canonical =
      aliases.resolve(t.counterparty) ?? aliases.resolve(t.description);
    if (canonical) {
      const tol = tolerance(t.amount, cfg);
      const cands = booksNear(t.direction, t.amount, tol).filter(
        (b) =>
          !usedBook.has(b.id) &&
          b.direction === t.direction &&
          Math.abs(b.amount - t.amount) <= tol &&
          daysBetween(t.txn_date, b.txn_date) <= cfg.aliasDateWindowDays &&
          (aliases.resolve(b.counterparty) ??
            aliases.resolve(b.description)) === canonical,
      );
      if (cands.length === 1) {
        const b = cands[0];
        usedBank.add(t.id);
        usedBook.add(b.id);
        const s = fuzzyScore(t, b, cfg, aliases);
        matches.push({
          bank_txn_id: t.id,
          book_txn_ids: [b.id],
          stage: "rules",
          score: Math.max(0.8, s.score),
          explanation: { ...s.explanation, alias: canonical },
        });
        continue;
      }
    }
    const rule = rules.find(
      (r) =>
        (!r.direction || r.direction === t.direction) &&
        (r.max_amount === undefined || t.amount <= r.max_amount) &&
        (includesAny(`${t.description ?? ""} ${t.counterparty ?? ""}`, r.narration_any) ||
          // Extract already read it as a bank charge (or interest, tax): trust that.
          (!!t.category && t.category === r.tag)),
    );
    if (!rule) continue;
    tags[t.id] = rule.tag;
    const window = rule.date_window_days ?? 31;
    const tol = tolerance(t.amount, cfg);
    const cands = booksNear(t.direction, t.amount, tol)
      .filter(
        (b) =>
          !usedBook.has(b.id) &&
          b.direction === t.direction &&
          Math.abs(b.amount - t.amount) <= tol &&
          daysBetween(t.txn_date, b.txn_date) <= window &&
          (b.category === rule.tag ||
            includesAny(
              `${b.description ?? ""} ${b.counterparty ?? ""}`,
              rule.book_narration_any,
            )),
      )
      .sort(
        (a, b) =>
          daysBetween(t.txn_date, a.txn_date) -
            daysBetween(t.txn_date, b.txn_date) || (a.id < b.id ? -1 : 1),
      );
    if (cands.length === 0) continue;
    if (
      cands.length > 1 &&
      daysBetween(t.txn_date, cands[0].txn_date) ===
        daysBetween(t.txn_date, cands[1].txn_date)
    ) {
      ambiguous.add(t.id);
      continue;
    }
    const b = cands[0];
    usedBank.add(t.id);
    usedBook.add(b.id);
    const s = fuzzyScore(t, b, cfg, aliases);
    matches.push({
      bank_txn_id: t.id,
      book_txn_ids: [b.id],
      stage: "rules",
      score: Math.max(0.75, s.score),
      explanation: { ...s.explanation, rule: rule.name },
    });
  }

  // Stage 4 — part payments: an exact sum of 2–3 lines from the same party.
  const SPLIT_WINDOW = 31;
  const partyOk = (a: ReconTxn, b: ReconTxn) => {
    const [bk, bo] = a.side === "bank" ? [a, b] : [b, a];
    return counterpartyScore(bk, bo, aliases) >= 0.6;
  };
  const findSplit = (target: ReconTxn, pool: ReconTxn[]): ReconTxn[] | null => {
    const goal = toPaise(target.amount);
    // The pool is already in date order, so the first twelve that pass are the twelve earliest.
    const c: ReconTxn[] = [];
    for (const o of pool) {
      if (
        o.direction === target.direction &&
        toPaise(o.amount) < goal &&
        daysBetween(o.txn_date, target.txn_date) <= SPLIT_WINDOW &&
        partyOk(target, o)
      ) {
        c.push(o);
        if (c.length === 12) break;
      }
    }
    const found: ReconTxn[][] = [];
    for (let i = 0; i < c.length; i++)
      for (let j = i + 1; j < c.length; j++) {
        const two = toPaise(c[i].amount) + toPaise(c[j].amount);
        if (two === goal) found.push([c[i], c[j]]);
        for (let k = j + 1; k < c.length && two < goal; k++)
          if (two + toPaise(c[k].amount) === goal) found.push([c[i], c[j], c[k]]);
      }
    // Only an unambiguous split is safe to make on its own.
    return found.length === 1 ? found[0] : null;
  };
  for (const b of books) {
    if (usedBook.has(b.id)) continue;
    const parts = findSplit(b, bank.filter((t) => !usedBank.has(t.id)));
    if (!parts) continue;
    const group = `split:${b.id}`;
    parts.forEach((t, i) => {
      usedBank.add(t.id);
      const s = fuzzyScore(t, b, cfg, aliases);
      matches.push({
        bank_txn_id: t.id,
        book_txn_ids: [b.id],
        stage: "rules",
        score: 0.85,
        explanation: { ...s.explanation, amount_diff: 0, group, note: `Part ${i + 1} of ${parts.length} of one book entry` },
      });
    });
    usedBook.add(b.id);
  }
  for (const t of bank) {
    if (usedBank.has(t.id)) continue;
    const parts = findSplit(t, books.filter((b) => !usedBook.has(b.id)));
    if (!parts) continue;
    usedBank.add(t.id);
    for (const b of parts) usedBook.add(b.id);
    const s = fuzzyScore(t, parts[0], cfg, aliases);
    matches.push({
      bank_txn_id: t.id,
      book_txn_ids: parts.map((b) => b.id),
      stage: "rules",
      score: 0.85,
      explanation: { ...s.explanation, amount_diff: 0, note: `One bank line covering ${parts.length} book entries` },
    });
  }

  // Stage 4b — several deposits that together are one book entry. Cash and cardless deposits carry no payee, so Stage 4 (same party) cannot
  // join them; they are joined on the same day, same direction and an exact total, and only when exactly one such set exists.
  const CASH_LINE = /\b(cash|cdm|cardless|deposit|dep|self|chq|cheque)\b/i;
  for (const b of books) {
    if (usedBook.has(b.id)) continue;
    const goal = toPaise(b.amount);
    const pool = bank
      .filter((t) => !usedBank.has(t.id) && t.direction === b.direction && t.txn_date === b.txn_date && toPaise(t.amount) < goal && (!t.counterparty || CASH_LINE.test(`${t.counterparty ?? ""} ${t.description ?? ""}`)))
      .slice(0, 14);
    if (pool.length < 2) continue;
    const found: ReconTxn[][] = [];
    const walk = (i: number, left: number, picked: ReconTxn[]) => {
      if (found.length > 1) return;
      if (left === 0 && picked.length >= 2) { found.push([...picked]); return; }
      if (left <= 0 || i >= pool.length || picked.length >= 8) return;
      walk(i + 1, left - toPaise(pool[i]!.amount), [...picked, pool[i]!]);
      walk(i + 1, left, picked);
    };
    walk(0, goal, []);
    if (found.length !== 1) continue;
    const parts = found[0]!;
    const group = `deposits:${b.id}`;
    parts.forEach((t, i) => {
      usedBank.add(t.id);
      const sc = fuzzyScore(t, b, cfg, aliases);
      matches.push({ bank_txn_id: t.id, book_txn_ids: [b.id], stage: "rules", score: 0.85, explanation: { ...sc.explanation, amount_diff: 0, group, note: `Deposit ${i + 1} of ${parts.length} on ${b.txn_date} that together make one book entry` } });
    });
    usedBook.add(b.id);
  }

  const bankById0 = new Map(bank.map((t) => [t.id, t]));
  // Everything left becomes an exception with a specific reason.
  const exceptions: ExceptionDecision[] = [];
  const leftBank = bank.filter((t) => !usedBank.has(t.id));
  const leftBooks = books.filter((b) => !usedBook.has(b.id));
  for (const t of leftBank)
    exceptions.push(
      explain(
        t,
        bank,
        leftBooks,
        cfg,
        aliases,
        tags[t.id] ?? null,
        ambiguous.has(t.id),
      ),
    );
  for (const b of leftBooks)
    exceptions.push(
      explain(b, books, leftBank, cfg, aliases, null, ambiguous.has(b.id)),
    );

  // A returned cheque: the bank took back a deposit whose receipt is still in
  // the books. Say so plainly instead of "no candidate".
  const pairPool = [...bank, ...(opts.pairContext ?? []).filter((t) => t.side === "bank" && !bankById0.has(t.id))];
  const poolById = new Map(pairPool.map((t) => [t.id, t]));
  for (const p of returnedChequePairs(pairPool)) {
    const e = exceptions.find((x) => x.txn_id === p.ret);
    if (!e) continue;
    const dep = poolById.get(p.deposit);
    e.reason_code = "no_candidate";
    e.candidates = [];
    e.detail = `Cheque ${p.cheque ? `${p.cheque} ` : ""}returned${dep ? ` (deposited ${dep.txn_date}${dep.counterparty ? ` from ${dep.counterparty}` : ""})` : ""}. The receipt is still in the books: reverse it there, then mark this reconciled. The deposit is left out of revenue.`;
  }

  const byStage: Record<MatchStage, number> = { exact: 0, fuzzy: 0, rules: 0 };
  let matchedPaise = 0;
  const bankById = new Map(bank.map((t) => [t.id, t]));
  for (const m of matches) {
    byStage[m.stage]++;
    matchedPaise += toPaise(bankById.get(m.bank_txn_id)?.amount ?? 0);
  }
  const byReason: Partial<Record<ReasonCode, number>> = {};
  let riskPaise = 0;
  for (const e of exceptions) {
    byReason[e.reason_code] = (byReason[e.reason_code] ?? 0) + 1;
    if (e.side === "bank")
      riskPaise += toPaise(bankById.get(e.txn_id)?.amount ?? 0);
  }

  return {
    matches,
    exceptions,
    tags,
    stats: {
      bank_count: bank.length,
      book_count: books.length,
      matched: matches.length,
      matched_by_stage: byStage,
      matched_value: matchedPaise / 100,
      exceptions: exceptions.length,
      exceptions_by_reason: byReason,
      at_risk_value: riskPaise / 100,
    },
  };
}

const fmt = formatRupees;

/** Works out why a transaction could not be matched and who the nearest candidates were. */
const DAY_AMOUNT = new WeakMap<ReconTxn[], Map<string, ReconTxn[]>>();
/** Lines on one side with the same direction, amount and date as `t`, in list order (built once per list). */
function sameDayAmount(list: ReconTxn[], t: ReconTxn): ReconTxn[] {
  let m = DAY_AMOUNT.get(list);
  if (!m) {
    m = new Map();
    for (const o of list) {
      const k = `${o.direction}|${toPaise(o.amount)}|${o.txn_date}`;
      (m.get(k) ?? m.set(k, []).get(k)!).push(o);
    }
    DAY_AMOUNT.set(list, m);
  }
  return m.get(`${t.direction}|${toPaise(t.amount)}|${t.txn_date}`) ?? [];
}

function explain(
  t: ReconTxn,
  sameSide: ReconTxn[],
  otherSide: ReconTxn[],
  cfg: ReconConfig,
  aliases: AliasBook,
  tag: string | null,
  ambiguous: boolean,
): ExceptionDecision {
  const tol = tolerance(t.amount, cfg);
  const dup = sameDayAmount(sameSide, t).find(
    (o) =>
      o.id !== t.id &&
      o.direction === t.direction &&
      toPaise(o.amount) === toPaise(t.amount) &&
      o.txn_date === t.txn_date &&
      normaliseRef(o.reference) === normaliseRef(t.reference) &&
      (normaliseRef(t.reference) !== "" ||
        normaliseText(o.description) === normaliseText(t.description)),
  );

  const scored = otherSide
    .filter(
      (o) =>
        o.direction === t.direction &&
        daysBetween(o.txn_date, t.txn_date) <= 45 &&
        o.amount >= t.amount * 0.1 &&
        o.amount <= t.amount * 10,
    )
    .map((o) => {
      const [bankSide, bookSide] = t.side === "bank" ? [t, o] : [o, t];
      const s = fuzzyScore(bankSide, bookSide, cfg, aliases);
      return { o, ...s };
    })
    .sort((a, b) => b.score - a.score || (a.o.id < b.o.id ? -1 : 1));

  const candidates: Candidate[] = scored
    .slice(0, 3)
    .map(({ o, score, explanation }) => ({
      txn_id: o.id,
      score,
      amount: o.amount,
      txn_date: o.txn_date,
      description: o.description,
      reason: [
        explanation.amount_diff === 0
          ? "same amount"
          : `amount differs by ${fmt(explanation.amount_diff)}`,
        explanation.date_gap_days === 0
          ? "same date"
          : `${explanation.date_gap_days} day${explanation.date_gap_days === 1 ? "" : "s"} apart`,
        explanation.counterparty_score >= 0.7
          ? "party matches"
          : explanation.counterparty_score <= 0.3
            ? "party differs"
            : "",
      ]
        .filter(Boolean)
        .join(", "),
    }));

  const withinTol = (o: ReconTxn) => Math.abs(o.amount - t.amount) <= tol;
  const fuzzyCandidateExisted = scored.some(
    ({ o }) =>
      withinTol(o) && daysBetween(o.txn_date, t.txn_date) <= cfg.dateWindowDays,
  );
  const stage_reached: MatchStage = tag
    ? "rules"
    : fuzzyCandidateExisted
      ? "fuzzy"
      : "exact";
  const base = { txn_id: t.id, side: t.side, stage_reached, candidates, tag };

  if (dup) {
    return {
      ...base,
      reason_code: "duplicate_suspect",
      detail: `Same amount, date and reference as another ${t.side} line. It may have been imported twice.`,
    };
  }
  if (!scored.length) {
    const what = tag
      ? `${tag.replace(/_/g, " ")} with no matching entry in the ${t.side === "bank" ? "books" : "bank"}`
      : `No ${t.side === "bank" ? "book entry" : "bank line"} within 45 days has a comparable amount.`;
    return {
      ...base,
      reason_code: "no_candidate",
      detail: tag ? `Tagged as ${what}. Book it or mark it reconciled.` : what,
    };
  }
  const nearTie =
    scored.length > 1 &&
    scored[0].score - scored[1].score < cfg.ambiguityMargin &&
    [scored[0], scored[1]].every(
      ({ o }) =>
        withinTol(o) &&
        daysBetween(o.txn_date, t.txn_date) <= cfg.dateWindowDays,
    );
  if (ambiguous || nearTie) {
    return {
      ...base,
      reason_code: "duplicate_suspect",
      detail:
        "Several entries match equally well. Pick the right one manually.",
    };
  }
  const best = scored[0];
  const sameAmount = withinTol(best.o);
  const gap = best.explanation.date_gap_days;
  const refsDiffer =
    normaliseRef(t.reference) !== "" &&
    normaliseRef(best.o.reference) !== "" &&
    best.explanation.reference_score === 0;
  const partyMissing =
    !(t.counterparty || t.description) ||
    !(best.o.counterparty || best.o.description);

  // A cheque issued in the books that the bank has not paid yet is a normal month-end item,
  // not a mismatch against some other payment to the same party.
  const chequeWords = /\b(chq|cheque|check)\b/i;
  const text = (x: ReconTxn) => `${x.description ?? ""} ${x.reference ?? ""}`;
  if (t.side === "books" && !sameAmount && chequeWords.test(text(t)) && !chequeWords.test(text(best.o))) {
    return {
      ...base,
      candidates: [],
      reason_code: "no_candidate",
      detail: "Cheque issued in the books and not yet paid by the bank. Normal at month end: it matches when the bank debits it. Leave it open, or mark it reconciled if it is outstanding.",
    };
  }
  if (sameAmount && gap <= cfg.dateWindowDays && refsDiffer) {
    return {
      ...base,
      reason_code: "reference_mismatch",
      detail: `Amount and date agree with a candidate but the references differ (${t.reference} vs ${best.o.reference}).`,
    };
  }
  if (sameAmount && gap <= cfg.dateWindowDays) {
    return {
      ...base,
      reason_code: "missing_counterparty",
      detail: partyMissing
        ? "Amount and date agree but the party is missing on one side."
        : "Amount and date agree but the party names do not.",
    };
  }
  if (sameAmount) {
    return {
      ...base,
      reason_code: "date_gap",
      detail: `Same amount found ${gap} days away, outside the ${cfg.dateWindowDays}-day window.`,
    };
  }
  const ratio =
    Math.min(t.amount, best.o.amount) / Math.max(t.amount, best.o.amount);
  const sameParty = best.explanation.counterparty_score >= 0.6;
  // A bank charge, interest or tax line is not an "amount mismatch" against an
  // unrelated party's bill: it simply has no entry in the books yet.
  // Another party at a different amount is never a suggestion, however close the date.
  if (!sameParty && (tag || ratio < 0.5 || !sameAmount)) {
    return {
      ...base,
      // An entry for another party at a very different amount is not a suggestion.
      candidates: [],
      reason_code: "no_candidate",
      detail: tag
        ? `Tagged as ${tag.replace(/_/g, " ")} with no matching entry in the ${t.side === "bank" ? "books" : "bank"}. Book it or mark it reconciled.`
        : `No ${t.side === "bank" ? "book entry" : "bank line"} has a comparable amount; the nearest is ${fmt(best.o.amount)} for another party.`,
    };
  }
  const bankAmount = t.side === "bank" ? t.amount : best.o.amount;
  const bookAmount = t.side === "bank" ? best.o.amount : t.amount;
  if (sameParty && ratio < 0.97 && bankAmount < bookAmount) {
    return {
      ...base,
      reason_code: "partial_payment_suspect",
      detail: `Same party, but ${fmt(bankAmount)} in the bank against ${fmt(bookAmount)} in the books. Possibly a part payment.`,
    };
  }
  if (sameParty && bankAmount > bookAmount) {
    return {
      ...base,
      reason_code: "amount_mismatch",
      detail: `Same party, but the bank shows ${fmt(bankAmount - bookAmount)} more than the books (${fmt(bankAmount)} against ${fmt(bookAmount)}). An overpayment, or a payment covering more than one bill.`,
    };
  }
  return {
    ...base,
    reason_code: "amount_mismatch",
    detail: `Nearest candidate is ${fmt(best.o.amount)} (difference ${fmt(Math.abs(best.o.amount - t.amount))}).`,
  };
}

/**
 * Reconciles each bank account against the books of THAT account.
 *
 * A client with several statements (ICICI, HDFC, Union Bank ...) has one Day Book with a line for every account. Matching all the bank
 * lines against all the book lines at once lets an ICICI payment match an HDFC entry of the same amount and date: the amounts agree
 * and the account is wrong. Here each statement's lines are matched only against book entries that name its account, plus entries
 * that name no account (a ledger called just "Bank"), each book entry being used once. `accountOf` gives an entry's account (the last
 * 4 digits), or null when it does not say. When no bank line names an account this is exactly `reconcile`.
 */
export function reconcileByAccount(
  bank: ReconTxn[],
  books: ReconTxn[],
  accountOf: (t: ReconTxn) => string | null,
  opts: Parameters<typeof reconcile>[2] = {},
): ReconOutcome {
  const groups = new Map<string, ReconTxn[]>();
  for (const t of bank) {
    const k = accountOf(t) ?? "";
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(t);
  }
  const named = [...groups.keys()].filter((k) => k !== "");
  if (named.length < 1) return reconcile(bank, books, opts);

  // Accounts with the most lines first; lines of unknown account last, so they only take what the others left.
  const order = [...groups.keys()].sort((a, b) => Number(a === "") - Number(b === "") || groups.get(b)!.length - groups.get(a)!.length);
  const usedBooks = new Set<string>();
  const merged: ReconOutcome = {
    matches: [],
    exceptions: [],
    tags: {},
    stats: { bank_count: 0, book_count: books.length, matched: 0, matched_by_stage: { exact: 0, fuzzy: 0, rules: 0 }, matched_value: 0, exceptions: 0, exceptions_by_reason: {}, at_risk_value: 0 },
  };
  const bookExceptionSeen = new Set<string>();
  const lateExceptions: ExceptionDecision[] = [];
  for (const k of order) {
    const bankG = groups.get(k)!;
    const booksG = books.filter((b) => !usedBooks.has(b.id) && (k === "" || accountOf(b) === k || accountOf(b) === null));
    const out = reconcile(bankG, booksG, opts);
    for (const m of out.matches) for (const id of m.book_txn_ids) usedBooks.add(id);
    merged.matches.push(...out.matches);
    Object.assign(merged.tags, out.tags);
    for (const e of out.exceptions) {
      if (e.side === "bank") merged.exceptions.push(e);
      else if (!bookExceptionSeen.has(e.txn_id)) {
        bookExceptionSeen.add(e.txn_id);
        lateExceptions.push(e);
      }
    }
    merged.stats.bank_count += out.stats.bank_count;
    merged.stats.matched += out.stats.matched;
    merged.stats.matched_value += out.stats.matched_value;
    merged.stats.at_risk_value += out.stats.at_risk_value;
    for (const st of ["exact", "fuzzy", "rules"] as const) merged.stats.matched_by_stage[st] += out.stats.matched_by_stage[st];
  }
  // A book entry left open by one account's pass may have been taken by another's: only the ones nobody used remain exceptions.
  merged.exceptions.push(...lateExceptions.filter((e) => !usedBooks.has(e.txn_id)));
  merged.stats.exceptions = merged.exceptions.length;
  for (const e of merged.exceptions) merged.stats.exceptions_by_reason[e.reason_code] = (merged.stats.exceptions_by_reason[e.reason_code] ?? 0) + 1;
  return merged;
}

export const REASON_LABELS: Record<ReasonCode, string> = {
  amount_mismatch: "Amount mismatch",
  date_gap: "Date gap",
  missing_counterparty: "Missing counterparty",
  duplicate_suspect: "Duplicate suspect",
  no_candidate: "No candidate",
  partial_payment_suspect: "Partial payment suspect",
  reference_mismatch: "Reference mismatch",
};

/**
 * How many decisions a set of exceptions needs: a bank line and its book
 * entry that point at each other are one decision. The Exception Queue, the
 * sidebar badge and the Recon log all count this way.
 */
export function decisionCount(exceptions: { txn_id: string; side: string; candidates: { txn_id: string }[] }[]): number {
  const bankFirst = new Map(exceptions.filter((e) => e.side !== "books").map((e) => [e.txn_id, e.candidates[0]?.txn_id]));
  return exceptions.filter((e) => !(e.side === "books" && e.candidates[0] && bankFirst.get(e.candidates[0].txn_id) === e.txn_id)).length;
}

/**
 * Pairs a partner unmatched stay apart: any match the engine proposes again
 * for such a pair is dropped and both sides become exceptions that say why,
 * with the other side offered as a candidate in case it was right after all.
 */
export function withoutUnmatchedPairs(
  outcome: ReconOutcome,
  blocked: Map<string, { at: string; note: string | null; by: string | null }>,
  lines: ReconTxn[],
): ReconOutcome {
  if (!blocked.size) return outcome;
  const byId = new Map(lines.map((t) => [t.id, t]));
  const keep: MatchDecision[] = [];
  const extra: ExceptionDecision[] = [];
  for (const m of outcome.matches) {
    const hit = m.book_txn_ids.map((b) => blocked.get(`${m.bank_txn_id}|${b}`)).find(Boolean);
    if (!hit) {
      keep.push(m);
      continue;
    }
    const why = `Unmatched by ${hit.by ?? "a partner"} on ${hit.at.slice(0, 10)}${hit.note ? `: ${hit.note}` : ""}. Match it by hand if the pair is right after all.`;
    const asCandidate = (id: string): Candidate | null => {
      const t = byId.get(id);
      return t ? { txn_id: t.id, score: m.score, reason: "Unmatched earlier", amount: t.amount, txn_date: t.txn_date, description: t.description } : null;
    };
    const bankCands = m.book_txn_ids.map(asCandidate).filter(Boolean) as Candidate[];
    extra.push({ txn_id: m.bank_txn_id, side: "bank", reason_code: "no_candidate", stage_reached: m.stage, candidates: bankCands, tag: null, detail: why });
    for (const b of m.book_txn_ids) {
      const c = asCandidate(m.bank_txn_id);
      extra.push({ txn_id: b, side: "books", reason_code: "no_candidate", stage_reached: m.stage, candidates: c ? [c] : [], tag: null, detail: why });
    }
  }
  const dropped = new Set(extra.map((e) => e.txn_id));
  return {
    ...outcome,
    matches: keep,
    exceptions: [...outcome.exceptions.filter((e) => !dropped.has(e.txn_id)), ...extra],
  };
}
