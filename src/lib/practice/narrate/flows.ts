/**
 * What a bank line means for the MIS. Revenue and expenses are operating
 * flows only: GST/TDS/advance-tax payments, advances, loans, capital and
 * transfers between the client's own accounts move cash but are not income
 * or expense, so they are shown separately instead of inflating either side.
 */
export type MisBucket =
  | "revenue"
  | "other_income"
  | "expense"
  | "tax_payment"
  | "advance_received"
  | "advance_paid"
  | "loan_capital"
  | "transfer"
  | "refund"
  | "returned_cheque"
  | "unidentified";

export const BUCKET_LABELS: Record<MisBucket, string> = {
  revenue: "Receipts (money in)",
  other_income: "Other income (interest)",
  expense: "Expenses",
  tax_payment: "Taxes paid (GST, TDS, advance tax)",
  advance_received: "Advances received",
  advance_paid: "Advances paid",
  loan_capital: "Loans and capital",
  transfer: "Transfers between own accounts",
  refund: "Refunds and reversals",
  returned_cheque: "Returned cheques (deposit and its return)",
  unidentified: "Unidentified receipts (suspense)",
};

interface Line {
  direction: "in" | "out";
  category: string | null;
  description: string | null;
  counterparty: string | null;
}

const TAX = /\b(gst|cgst|sgst|igst|tds|advance tax|adv tax|income tax|self assessment tax|itns ?\d*|oltas|cbdt|tin ?nsdl|gst ?(pmt|payment|challan)|challan)\b/i;
const STATUTORY_EXPENSE = /\b(pf|epf|epfo|esi|esic|professional tax|ptax|labour welfare)\b/i;
// Bank and gateway charges carry GST, but the charge (with its GST) is an expense, not a tax payment.
const CHARGES = /\b(bank charges?|charges|chrgs?|chgs?|chg|sms (charges?|chg)|service charges?|processing fees?|min(imum)? bal|amc|annual fee|card fee|gst on (chg|chgs|charges?)|commission|mdr)\b/i;
const ADVANCE = /\b(advance|adv)\b(?!\s*tax)/i;
const LOAN = /\b(loan|emi|od a\/?c|cc a\/?c|overdraft|capital|director'?s? (contribution|loan)|drawings?|unsecured)\b/i;
const TRANSFER = /\b(self|own a\/?c|own account|sweep|fd (booking|closure|maturity)|fixed deposit|inter ?account|contra|transfer to (my|own)|a\/c transfer)\b/i;
const REFUND = /\b(refund|reversal|reversed|rev\b|chargeback|returned|(rtgs|neft|imps|upi|ach|ecs)[\s-]*(return|rtn))\b/i;
// Interest earned: savings (INT.PD), FD, credit interest, and the interest the department pays on a refund (s.244A).
const INTEREST = /\b(interest|int\.? ?(pd|paid|cr|credit)|int on)\b/i;
const INTEREST_ON_REFUND = /interest on (income tax |it |tax )?refund/i;
const DRAWINGS = /\bdrawings?\b/i;

/** Ledgers a CA parks money in until they know what it is. */
export const SUSPENSE = /\b(suspense|unidentified|unknown receipts?|unknown party|unreconciled receipts?)\b/i;

/** What identifies the client's own accounts: the holder name on its statements and the account numbers it has uploaded. */
export interface OwnAccounts {
  names: string[];
  accounts: string[];
}

const OWN_CUE = /\b(tran ?sfer (from|to)|tr ?sf|tfr|by transfer|deposit by|from occ|to occ|sweep|inter ?account)\b/i;
const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const WEAK = new Set(["PVT", "LTD", "LIMITED", "PRIVATE", "LLP", "AND", "CO", "THE", "OF", "M", "S", "MS"]);

/**
 * A movement between the client's own accounts (a cash-credit account to the current account, a fixed deposit, a sister account in
 * the same name). It is neither revenue nor an expense. It needs two things: wording that says it is a transfer, and either the
 * holder's own name or one of the client's own account numbers.
 */
export function isOwnTransfer(text: string, own?: OwnAccounts | null): boolean {
  if (!own || !OWN_CUE.test(text)) return false;
  const t = norm(text);
  for (const n of own.names) {
    const words = norm(n).split(" ").filter((w) => w.length > 1 && !WEAK.has(w));
    if (words.length >= 1 && norm(n).length >= 6 && words.every((w) => t.includes(w))) return true;
  }
  const digits = text.replace(/\D+/g, " ");
  return own.accounts.some((a) => {
    const d = a.replace(/\D/g, "");
    return d.length >= 6 && digits.includes(d);
  });
}

export function misBucket(t: Line, own?: OwnAccounts | null): MisBucket {
  const text = `${t.description ?? ""} ${t.counterparty ?? ""}`;
  // Booked to Suspense in the books: cash that is not yet anyone's income.
  if (t.direction === "in" && SUSPENSE.test(text)) return "unidentified";
  // Interest comes before transfer and loan words: "FD interest" is income and "loan interest" is a cost.
  if (t.direction === "in" && INTEREST.test(text) && !/\b(loan|emi)\b/i.test(text) && (!REFUND.test(text) || INTEREST_ON_REFUND.test(text))) return "other_income";
  if (t.direction === "out" && INTEREST.test(text) && !TAX.test(text)) return "expense";
  // Charges and fees are costs even when they sit on a loan or a cheque ("EMI CHQ RET CHGS", "LOAN PROCESSING FEE").
  if (t.direction === "out" && CHARGES.test(text) && !/\b(challan|cpin|itns|tds|advance tax)\b/i.test(text)) return "expense";
  // Money moved between the client's own accounts is not income and not a cost.
  if (isOwnTransfer(text, own)) return "transfer";
  // A proprietor's or partner's drawings are capital, never a transfer between the firm's own accounts.
  if (DRAWINGS.test(text)) return "loan_capital";
  if (t.category === "transfer" || TRANSFER.test(text)) return "transfer";
  if (LOAN.test(text)) return "loan_capital";
  if (t.direction === "in") {
    if (REFUND.test(text)) return "refund";
    if (ADVANCE.test(text)) return "advance_received";
    if (t.category === "interest") return "other_income";
    return "revenue";
  }
  if (CHARGES.test(text) && !/\b(challan|cpin|itns|tds|advance tax)\b/i.test(text)) return "expense";
  if (TAX.test(text) && !STATUTORY_EXPENSE.test(text)) return "tax_payment";
  if (t.category === "tax" && !STATUTORY_EXPENSE.test(text)) return "tax_payment";
  if (ADVANCE.test(text)) return "advance_paid";
  return "expense";
}

/**
 * A ledger name that is itself one of the client's own bank, cash-credit, overdraft or fixed-deposit accounts: "Indian Bank CC A/c
 * 6407563276", "HDFC FD A/c", "Fixed Deposit - SBI 1234", "FDR 00123". A loan account ("Indian Bank Term Loan A/c") is a liability
 * owed to the bank, not an account of the client's own, so it is not one.
 */
export function isOwnBankLedgerName(name: string | null | undefined): boolean {
  const n = String(name ?? "");
  if (!n.trim() || /\b(loan|emi|interest|charges?)\b/i.test(n)) return false;
  return (
    /\b(bank|bk)\b.*\b(a\/?c|account|cc|ca|od|fd|fdr|cash credit|current|savings)\b/i.test(n) ||
    /\b(fd|fdr|fixed deposits?|term deposit|cash credit|overdraft)\b.*(\b(a\/?c|account)\b|\d{5,})/i.test(n) ||
    /^\s*(fd|fdr|fixed deposits?)\b/i.test(n)
  );
}

/** Buckets a posting against one of the client's own bank ledgers overrides. Interest, charges, taxes and suspense keep theirs. */
export const OWN_LEDGER_OVERRIDES: ReadonlySet<MisBucket> = new Set<MisBucket>(["revenue", "expense", "refund", "loan_capital", "advance_received", "advance_paid"]);

const GENERIC_PARTY = /^(cash|bank|sundry|suspense|unknown|na|nil)$/i;
const partyKey = (n: string | null | undefined) => norm(String(n ?? "")).split(" ").filter((w) => !WEAK.has(w)).join(" ");

/**
 * Money that comes back from a party we paid an advance to is that advance coming back, not a sale; money paid back to a party that
 * advanced to us is the same. Both net inside the advances lines. Needs the same named party on both sides, and a return never
 * exceeds what was advanced, so a genuine sale to a party we also advanced to stays revenue. Pure; returns the lines it moved.
 */
export function relinkAdvanceReturns(
  lines: { id: string; direction: "in" | "out"; amount: number; counterparty: string | null; txn_date?: string; description?: string | null }[],
  bucketOf: Map<string, MisBucket>,
): string[] {
  const moved: string[] = [];
  // A refund often carries the party only in its narration ("NEFT-RTN-DEEPTI ART") while the payment out names it in the books. A line
  // with no party of its own takes the one party, among those named on other lines, that its narration contains.
  const known = [...new Set(lines.map((l) => partyKey(l.counterparty)).filter((k) => k.length >= 6 && !GENERIC_PARTY.test(k)))];
  const keyOf = (l: { counterparty: string | null; description?: string | null }): string => {
    const own = partyKey(l.counterparty);
    if (own.length >= 4 && !GENERIC_PARTY.test(own)) return own;
    const d = ` ${norm(String(l.description ?? ""))} `;
    const hits = known.filter((k) => d.includes(` ${k} `));
    return hits.length === 1 ? hits[0] : own;
  };
  const pass = (advance: MisBucket, back: "in" | "out") => {
    const pool = new Map<string, number>();
    for (const l of lines) {
      if (bucketOf.get(l.id) !== advance) continue;
      const k = keyOf(l);
      if (k.length >= 4 && !GENERIC_PARTY.test(k)) pool.set(k, (pool.get(k) ?? 0) + l.amount);
    }
    const sorted = [...lines].sort((a, b) => String(a.txn_date ?? "").localeCompare(String(b.txn_date ?? "")));
    for (const l of sorted) {
      const b = bucketOf.get(l.id);
      if (l.direction !== back || (b !== "revenue" && b !== "expense" && b !== "refund")) continue;
      const k = keyOf(l);
      const left = pool.get(k);
      if (left === undefined || l.amount > left + 0.5) continue;
      pool.set(k, left - l.amount);
      bucketOf.set(l.id, advance);
      moved.push(l.id);
    }
  };
  pass("advance_paid", "in");
  pass("advance_received", "out");
  // Money paid to a party and then coming back from the same party is a return of that payment, not a sale. When the payment was an
  // advance the return nets inside Advances; otherwise it is a refund. Guards: the party must have been paid first, no single
  // credit exceeds a single payment, and all that party's credits together do not exceed what was paid, so a regular
  // customer-and-supplier keeps its sales as revenue.
  const paidOut = new Map<string, { total: number; max: number; advance: boolean }>();
  for (const l of lines) {
    const b = bucketOf.get(l.id);
    if (l.direction !== "out" || (b !== "advance_paid" && b !== "expense")) continue;
    const k = keyOf(l);
    if (k.length < 4 || GENERIC_PARTY.test(k)) continue;
    const cur = paidOut.get(k) ?? { total: 0, max: 0, advance: false };
    cur.total += l.amount;
    cur.max = Math.max(cur.max, l.amount);
    cur.advance = cur.advance || b === "advance_paid";
    paidOut.set(k, cur);
  }
  const creditsIn = new Map<string, number>();
  for (const l of lines) {
    const b = bucketOf.get(l.id);
    if (l.direction !== "in" || (b !== "revenue" && b !== "refund")) continue;
    const k = keyOf(l);
    creditsIn.set(k, (creditsIn.get(k) ?? 0) + l.amount);
  }
  for (const l of lines) {
    const b = bucketOf.get(l.id);
    if (l.direction !== "in" || (b !== "revenue" && b !== "refund")) continue;
    const k = keyOf(l);
    const paid = paidOut.get(k);
    if (!paid || l.amount > paid.max + 0.5 || (creditsIn.get(k) ?? 0) > paid.total + 0.5) continue;
    bucketOf.set(l.id, paid.advance ? "advance_paid" : "refund");
    moved.push(l.id);
  }
  return moved;
}

export interface Settlement {
  key: string;
  /** Net amount paid into the bank. */
  amount: number;
  fee?: number;
  tax?: number;
  date?: string | null;
}

/**
 * The settlements a gateway register describes. Per-settlement groups when the
 * report has a settlement id and fee columns; otherwise the whole file as one
 * payout (net = "Net settled" total, or gross − fees − GST).
 */
export function settlementsFromRegister(
  reg: { totals?: { label: string; amount: number }[]; groups?: Settlement[] } | null | undefined,
  key = "settlement",
): Settlement[] {
  if (!reg) return [];
  const groups = (reg.groups ?? []).filter((g) => (g.fee ?? 0) + (g.tax ?? 0) > 0);
  if (groups.length) return groups;
  const total = (label: string) => reg.totals?.find((t) => t.label === label)?.amount;
  const gross = total("Gross collected");
  const fee = total("Gateway fees") ?? 0;
  const tax = total("GST on fees") ?? 0;
  const net = total("Net settled to bank") ?? (gross !== undefined ? Math.round((gross - fee - tax) * 100) / 100 : undefined);
  if (net === undefined || fee + tax <= 0) return [];
  return [{ key, amount: net, fee, tax, date: null }];
}

/**
 * Payment gateways pay the bank net of their fees. When the settlement report
 * is uploaded, each payout that matches a settlement (same net amount, within
 * 5 days) is grossed up: revenue is what customers paid, and the fee and GST
 * on it are an expense. Every match is listed so it can be checked.
 */
export function gatewayGrossUp(
  receipts: { id: string; amount: number; txn_date: string }[],
  settlements: Settlement[],
): { fees: number; tax: number; matches: { txn_id: string; settlement: string; fee: number; tax: number }[] } {
  const used = new Set<string>();
  const matches: { txn_id: string; settlement: string; fee: number; tax: number }[] = [];
  const days = (a: string, b: string) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 864e5;
  for (const r of receipts) {
    const s = settlements.find(
      (x) => !used.has(x.key) && Math.abs(x.amount - r.amount) <= 1 && (!x.date || days(x.date, r.txn_date) <= 5) && (x.fee ?? 0) + (x.tax ?? 0) > 0,
    );
    if (!s) continue;
    used.add(s.key);
    matches.push({ txn_id: r.id, settlement: s.key, fee: s.fee ?? 0, tax: s.tax ?? 0 });
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  return { fees: round(matches.reduce((t, m) => t + m.fee, 0)), tax: round(matches.reduce((t, m) => t + m.tax, 0)), matches };
}

/* ── Returned cheques ─────────────────────────────────────────────── */

const CHQ_RETURN = /\b(chq|cheque|clg|clearing|inward|outward)?\b.*\b(ret|rtn|return(ed)?|dishono?u?r(ed)?|bounced?|insuff(icient)?\s*(funds?|bal))\b/i;
const CHARGE_WORDS = /\b(charges?|chgs?|chg|fee|gst)\b/i;
const CHQ_NO = /\b(\d{6})\b/;

interface ChequeLine {
  id: string;
  direction: "in" | "out";
  amount: number;
  txn_date: string;
  description: string | null;
  counterparty: string | null;
  reference?: string | null;
}

/** The six-digit cheque number in a bank line, if it has one. */
export function chequeNumber(t: { description: string | null; reference?: string | null }): string | null {
  return `${t.reference ?? ""} ${t.description ?? ""}`.match(CHQ_NO)?.[1] ?? null;
}

/** A bank debit that returns a cheque deposited earlier (not the bank's charge for it). */
export function isChequeReturn(t: { direction: "in" | "out"; description: string | null }): boolean {
  const d = t.description ?? "";
  return t.direction === "out" && CHQ_RETURN.test(d) && !CHARGE_WORDS.test(d);
}

/**
 * Pairs each cheque return with the deposit it reverses: same cheque number,
 * same amount, deposited up to 45 days earlier. Both lines of a pair are
 * neither revenue nor expense, whatever the books say yet.
 */
export function returnedChequePairs(lines: ChequeLine[]): { deposit: string; ret: string; cheque: string; amount: number }[] {
  const pairs: { deposit: string; ret: string; cheque: string; amount: number }[] = [];
  const used = new Set<string>();
  const days = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / 864e5;
  for (const r of lines.filter(isChequeReturn)) {
    const no = chequeNumber(r);
    const dep = lines.find(
      (d) =>
        d.direction === "in" &&
        !used.has(d.id) &&
        Math.abs(d.amount - r.amount) < 0.01 &&
        days(d.txn_date, r.txn_date) >= 0 &&
        days(d.txn_date, r.txn_date) <= 45 &&
        (no ? chequeNumber(d) === no : false),
    );
    if (!dep) continue;
    used.add(dep.id);
    pairs.push({ deposit: dep.id, ret: r.id, cheque: no ?? "", amount: r.amount });
  }
  return pairs;
}

/* ── Party names ─────────────────────────────────────────────────── */

const BANK_PREFIX = /^(?:(?:chq|cheque)\s*(?:dep(?:osit)?)?|dep(?:osit)?|clg|neft\s*(?:cr|dr)?|rtgs\s*(?:cr|dr)?|imps\s*(?:cr|dr)?|upi\s*(?:cr|dr)?|by|to|trf|transfer)\b[\s:/\-]*/i;

/** A bank's party text without the channel words and cheque or reference numbers. */
export function cleanParty(raw: string | null): string {
  // Tally's "(as per details)" says the entry touches several ledgers; it is not anyone's name.
  if (/^\(?\s*as per details\s*\)?$/i.test((raw ?? "").trim())) return "Several ledgers";
  let s = (raw ?? "").trim();
  for (let i = 0; i < 4; i++) {
    const next = s.replace(BANK_PREFIX, "").replace(/^\d{5,}\b[\s:/\-]*/, "").trim();
    if (next === s) break;
    s = next;
  }
  return s.replace(/[\s\-/]+\d{6,}$/, "").trim() || (raw ?? "").trim();
}
