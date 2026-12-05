/**
 * Suggests which EXISTING Tally ledger a bank line belongs to. Pure and cautious:
 * it only ever returns a ledger that is already in the Tally company, never invents one,
 * and says "uncertain" when two ledgers are close. A person approves every suggestion.
 */
import { nameScore } from "./recon/engine";

export interface LineForSuggest {
  counterparty: string | null;
  description: string | null;
  reference: string | null;
  /** Which way the money moved. Lets the standard bank items (charges, interest, cash) be recognised. */
  direction?: "in" | "out";
}

export type Suggestion =
  | { kind: "suggest"; ledger: string; confidence: number; reason: string }
  | {
      kind: "uncertain";
      candidates: { ledger: string; confidence: number }[];
      reason: string;
    }
  | { kind: "none"; reason: string };

export const MIN_SCORE = 0.78;
export const MIN_GAP = 0.1;

/** Ledgers that are the bank or system accounts and must never be suggested for the other side. */
const NEVER = /^(cash|profit & loss a\/c|profit and loss a\/c|primary)$/i;

/**
 * The items every bank statement has, recognised by the bank's own wording. They are matched only to a ledger that
 * already exists and only when exactly one ledger fits; otherwise the line waits for a person as before.
 */
const BANK_CHARGE =
  /\b(sms\s*chgs?|sms\s*charges?|chgs?\b|charges?\b|service\s*charges?|min(imum)?\s*bal\w*\s*(chg|charge)|processing\s*fee|annual\s*(fee|chg)|debit\s*card\s*(fee|chg)|folio\s*chg|chq\s*(book|issue)|imps\s*chg|neft\s*chg|rtgs\s*chg)/i;
const BANK_CHARGE_LEDGER =
  /^(bank\s*(charges?|fees?)|bank\s*&\s*finance\s*charges?|charges?|bank\s*service\s*charges?)$/i;
const CREDIT_INTEREST =
  /\b(int\.?\s*pd|interest\s*(paid|credit|credited)|int\s*cr|sb\s*int|savings?\s*interest)\b/i;
const CREDIT_INTEREST_LEDGER =
  /interest\s*(received|income|earned)|bank\s*interest|interest\s*on\s*(fd|savings|bank|deposit)/i;
const LOAN_INTEREST =
  /\b(int\.?\s*coll|loan\s*int|interest\s*(debit|debited|charged|on\s*(od|cc|loan)))\b/i;
const LOAN_INTEREST_LEDGER =
  /interest\s*(paid|expense|on\s*(loan|od|cc|overdraft))|bank\s*interest\s*paid/i;
const CASH_MOVE =
  /\b(atm\s*(wdl|withdrawal|cash)|self\s*(wdl|withdrawal)|cash\s*(wdl|withdrawal|deposit|dep)|cdm\b|cash\s*dep)/i;

function bankItem(
  text: string,
  direction: "in" | "out" | undefined,
  names: string[],
  all: string[],
): Suggestion | null {
  if (!direction || !text) return null;
  const one = (re: RegExp) => {
    const hit = names.filter((n) => re.test(n));
    return hit.length === 1 ? hit[0]! : null;
  };
  if (CASH_MOVE.test(text)) {
    const cash = all.find((n) => /^cash(\s+in\s+hand)?$/i.test(n.trim()));
    return {
      kind: "none",
      reason: cash
        ? `This looks like cash ${direction === "out" ? "withdrawn from" : "deposited into"} the bank. Open More options, tick "Transfer between my own bank or cash accounts" and choose "${cash}".`
        : "This looks like a cash withdrawal or deposit, which is a transfer between your own accounts. Open More options and tick the transfer option.",
    };
  }
  if (direction === "out" && BANK_CHARGE.test(text)) {
    const l = one(BANK_CHARGE_LEDGER);
    if (l)
      return {
        kind: "suggest",
        ledger: l,
        confidence: 0.9,
        reason: `Looks like a bank charge. If it includes GST, tick "This amount includes GST" in More options.`,
      };
  }
  if (direction === "in" && CREDIT_INTEREST.test(text)) {
    const l = one(CREDIT_INTEREST_LEDGER);
    if (l)
      return {
        kind: "suggest",
        ledger: l,
        confidence: 0.9,
        reason: "Looks like interest credited by the bank.",
      };
  }
  if (direction === "out" && LOAN_INTEREST.test(text)) {
    const l = one(LOAN_INTEREST_LEDGER);
    if (l)
      return {
        kind: "suggest",
        ledger: l,
        confidence: 0.9,
        reason: "Looks like interest charged by the bank.",
      };
  }
  return null;
}


/**
 * What a bank wrote about WHO was paid, with the bank's own plumbing removed: the branch and city, the routing words (NEFT, TRF,
 * ONLINE B ULULK), the IFSC prefix (SBIN, UTIB, IDIBN520260317342), the "Txn Amt" and "Charges" figures and every long number.
 * What is left is the payee's name as the bank printed it, often cut short ("THUMMALA" for "THUMMALAPUDI SRINIVAS").
 */
export function payeeWords(text: string): string[] {
  let t = ` ${text} `;
  t = t.replace(/branch\s*:[^/]*/gi, " ").replace(/txn\s*amt\.?[\s\S]*?(?=\/|$)/gi, " ").replace(/charges?\.?\s*[\d,]+(\.\d+)?/gi, " ");
  t = t.replace(/\b(transfer\s+to|trsf|transfer|withdrawal|deposit|online\s*b\s*ululk|ulk|bulk|neft|rtgs|imps|upi|trf|ref|chq|cheque|dd|by|to|from|a\/c|ac|no)\b/gi, " ");
  t = t.replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b|\b[A-Z]{4}\d{6,}\b|\b[A-Z]{4}[A-Z]?\d{8,}\w*\b/g, " ").replace(/\b\d[\d,./-]*\b/g, " ");
  const raw = t.toLowerCase().replace(/[^a-z ]+/g, " ").split(/\s+/).filter(Boolean);
  // The bank breaks a name where its field ends ("K ALAGANT"): a lone initial is joined to the word after it.
  const words: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i]!.length === 1 && raw[i + 1] && raw[i + 1]!.length > 1) { words.push(raw[i]! + raw[i + 1]!); i++; } else if (raw[i]!.length > 1) words.push(raw[i]!);
  }
  // A bank code left over (four capital letters, e.g. SBIN, UTIB, IDIB) and the branch name are not payees.
  return words.filter((w) => !BANK_CODES.has(w) && !BRANCH_NOISE.test(w));
}
const BANK_CODES = new Set(["sbin", "utib", "idib", "idibn", "hdfc", "icic", "barb", "yesb", "kkbk", "ubin", "ucba", "pun", "punb", "cnrb", "ibkl", "mahb", "ioba", "citi", "scbl", "sbi", "core", "banking", "data", "centre", "online", "txn", "amt", "charges", "uncoll", "chrg", "jrnl", "dt"]);
const BRANCH_NOISE = /^(visakhapatn|visakhapatnam|am|branch|bank)$/i;

/** A bank word matches a ledger word when equal, or when it is the front of the ledger word (the bank cut it short). */
const wordHit = (bank: string, ledger: string) => bank === ledger || (bank.length >= 4 && ledger.startsWith(bank));

/** How well a ledger's name explains the payee words: the share of payee words found in it, with cut-short words counted. */
function payeeScore(words: string[], ledger: string): number {
  if (!words.length) return 0;
  const lw = ledger.toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[^a-z ]+/g, " ").split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
  if (!lw.length) return 0;
  const hit = words.filter((w) => lw.some((l) => wordHit(w, l))).length;
  if (!hit) return 0;
  // Both sides must be explained: a one-word bank text inside a long ledger name is weak; a ledger whose every word appears is strong.
  const recall = hit / words.length;
  const precision = lw.filter((l) => words.some((w) => wordHit(w, l))).length / lw.length;
  return Math.min(0.97, 0.55 * recall + 0.45 * precision + (hit >= 2 ? 0.08 : 0));
}
const STOP = new Set(["private", "pvt", "ltd", "limited", "llp", "and", "the", "of", "co", "company", "a", "c", "ac"]);

export function suggestLedger(
  line: LineForSuggest,
  ledgers: string[],
  bankLedger?: string,
  /** The company's own name: a transfer to the client itself is never a payee, so a ledger carrying its name is not suggested. */
  own?: string,
): Suggestion {
  const ownWords = own ? payeeWords(own).filter((w) => !STOP.has(w)) : [];
  const isOwn = (l: string) => ownWords.length >= 2 && payeeScore(ownWords, l) >= 0.9;
  const names = [
    ...new Set(ledgers.map((l) => l.trim()).filter(Boolean)),
  ].filter(
    (l) =>
      !NEVER.test(l) &&
      !isOwn(l) &&
      l.toLowerCase() !== (bankLedger ?? "").trim().toLowerCase(),
  );
  if (!names.length)
    return {
      kind: "none",
      reason: "No ledgers have been read from Tally yet.",
    };
  const text = [line.counterparty, line.description]
    .filter(Boolean)
    .join(" ")
    .trim();
  if (!text)
    return {
      kind: "none",
      reason: "The line has no payee or narration to match.",
    };
  // The bank's own "Charges. 2.66" on a transfer is the fee for the transfer, not a payee called "charges".
  const cleanForItem = text.replace(/txn\s*amt\.?[\s\S]*?charges?\.?\s*[\d,]+(\.\d+)?/gi, " ");
  const standard = bankItem(
    cleanForItem,
    line.direction,
    names,
    ledgers.map((l) => l.trim()),
  );
  if (standard) return standard;

  const words = payeeWords(text);
  const scored = names
    .map((ledger) => ({
      ledger,
      // The payee is the strongest signal; fall back to the narration. The payee words, with the bank's plumbing removed and cut-short
      // words allowed, catch what a whole-text comparison misses.
      confidence: Math.max(
        line.counterparty && !BRANCH_NOISE.test(line.counterparty.trim()) ? nameScore(payeeWords(line.counterparty).join(" ") || line.counterparty, ledger) : 0,
        // Compared without the bank's routing words and branch, which otherwise match a ledger such as "Visakha Polymers".
        words.length ? nameScore(words.join(" "), ledger) * 0.92 : 0,
        payeeScore(words, ledger),
      ),
    }))
    .filter((s) => s.confidence > 0)
    .sort(
      (a, b) => b.confidence - a.confidence || a.ledger.localeCompare(b.ledger),
    );

  const [top, second] = scored;
  if (!top || top.confidence < MIN_SCORE)
    return {
      kind: "none",
      reason:
        "No existing ledger is close enough. This may need a new ledger, which a person must approve.",
    };
  if (
    second &&
    top.confidence - second.confidence < MIN_GAP &&
    second.confidence >= MIN_SCORE
  ) {
    return {
      kind: "uncertain",
      candidates: scored
        .slice(0, 3)
        .map((s) => ({ ledger: s.ledger, confidence: round(s.confidence) })),
      reason: "Two or more ledgers look equally likely. Please choose.",
    };
  }
  return {
    kind: "suggest",
    ledger: top.ledger,
    confidence: round(top.confidence),
    reason: `Payee resembles the existing ledger "${top.ledger}".`,
  };
}

const round = (n: number) => Math.round(n * 100) / 100;
