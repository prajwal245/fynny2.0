/**
 * Ledger advice for one bank line: the best one to three ledgers, each with a confidence and the reason in plain words, plus a GST and a TDS hint.
 *
 * It layers three signals over the cautious name matcher in tallyLedgerSuggest.ts:
 *   1. party history: earlier lines with the same payee that went to a ledger ("12 earlier payments like this went to Office Expenses");
 *   2. amount range: whether this amount sits inside what that ledger has taken from this payee before;
 *   3. what the team taught (ledgerLearning), which still wins when it exists.
 *
 * Rules that do not bend: only a ledger that exists in Tally is ever offered; a line under the confidence threshold is marked "decide"
 * (a person chooses, the first option is only a starting point); the GST and TDS lines are hints read from the narration, never a posting.
 * Pure code. No data leaves it.
 */
import { applyLearned, type LedgerRule } from "./ledgerLearning";
import { payeeWords, suggestLedger, type LineForSuggest } from "./tallyLedgerSuggest";

/** At or above this a ledger is offered as the answer; below it the line is marked "decide". */
export const ADVICE_THRESHOLD = 0.8;
/** Two options closer than this need a person's choice. */
export const ADVICE_GAP = 0.08;

export interface HistoryEntry {
  direction: "in" | "out";
  ledger: string;
  amount: number;
  /** Words that identify the payee on that earlier line (bank plumbing removed). */
  words: string[];
}

/** Turns an earlier approved or matched line into history. `text` is the bank's wording for it (payee and narration). */
export function historyEntry(e: { direction: "in" | "out"; ledger: string; amount: number; counterparty?: string | null; description?: string | null }): HistoryEntry {
  return { direction: e.direction, ledger: e.ledger, amount: Math.abs(e.amount), words: identifying(payeeWords([e.counterparty, e.description].filter(Boolean).join(" "))) };
}

const GENERIC = new Set(["payment", "paid", "pay", "transfer", "account", "bank", "cash", "money", "amount", "fund", "funds", "upi", "mobile", "banking", "internet", "salary", "charges", "inward", "outward", "remittance", "settlement", "credit", "debit", "self", "towards", "against", "invoice", "bill", "ref", "dated", "date", "upiar", "upipay", "mmt", "imps", "neft", "rtgs"]);
/** The words that say WHO: long enough, and not a word every line carries. */
const identifying = (w: string[]) => [...new Set(w.filter((x) => x.length >= 4 && !GENERIC.has(x)))];

const near = (a: string, b: string) => a === b || (a.length >= 4 && b.startsWith(a)) || (b.length >= 4 && a.startsWith(b));

/** Two lines are about the same payee when most of the smaller word set is found in the other. */
function samePayee(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  const hit = s.filter((x) => l.some((y) => near(x, y))).length;
  return hit >= 1 && hit / s.length >= 0.6;
}

export type GstTreatment = "taxable" | "exempt" | "reverse_charge" | "outside_gst" | "check";
export interface GstHint { treatment: GstTreatment; text: string }
export interface TdsHint { section: string; rate: string; text: string }

export interface AdviceOption {
  ledger: string;
  confidence: number;
  /** One sentence a person can verify: "12 earlier payments to this payee went to Office Expenses". */
  reason: string;
  source: "history" | "name" | "taught" | "bank_item";
}
export interface LedgerAdvice {
  options: AdviceOption[];
  /** "suggest": the first option clears the threshold and stands apart. "decide": a person chooses. */
  decision: "suggest" | "decide";
  /** Why it is "decide", when it is. */
  why?: string;
  gst: GstHint | null;
  tds: TdsHint | null;
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function adviseLedger(
  line: LineForSuggest & { amount: number },
  ledgers: string[],
  opts: { history?: HistoryEntry[]; rule?: LedgerRule; bankLedger?: string; own?: string } = {},
): LedgerAdvice {
  const exact = new Map(ledgers.map((l) => [l.trim().toLowerCase(), l.trim()]));
  const dir = line.direction ?? "out";
  const amount = Math.abs(line.amount);

  // The cautious name matcher, with what the team taught on top (as before).
  const base = applyLearned(suggestLedger(line, ledgers, opts.bankLedger, opts.own), opts.rule, ledgers);
  const found = new Map<string, AdviceOption>();
  const put = (o: AdviceOption) => {
    const key = o.ledger.toLowerCase();
    const have = found.get(key);
    if (!have) { found.set(key, o); return; }
    // The same ledger from two signals: the stronger one leads, and agreement adds a little.
    const [hi, lo] = have.confidence >= o.confidence ? [have, o] : [o, have];
    found.set(key, { ...hi, confidence: Math.min(0.98, hi.confidence + (lo.source !== hi.source ? 0.02 : 0)) });
  };
  let noneWhy: string | undefined;
  const isBankItem = base.kind === "suggest" && /bank charge|interest|GST/i.test(base.reason) && !/resembles/i.test(base.reason);
  if (base.kind === "suggest") {
    const taught = opts.rule && base.reason.includes("before");
    put({ ledger: base.ledger, confidence: base.confidence, reason: base.reason, source: taught ? "taught" : isBankItem ? "bank_item" : "name" });
  } else if (base.kind === "uncertain") {
    for (const c of base.candidates) put({ ledger: c.ledger, confidence: Math.min(c.confidence, ADVICE_THRESHOLD - 0.01), reason: `The payee resembles the ledger "${c.ledger}", about as much as the others.`, source: "name" });
  } else noneWhy = base.reason;

  // A number in the narration that is also in exactly one ledger's name (a loan or finance account): "Vehicle Loan XX87016" and "Icici Bank Loan-87016".
  const nums = [...new Set(((line.description ?? "") + " " + (line.counterparty ?? "")).match(/\d{4,8}/g) ?? [])];
  for (const n of nums) {
    const hit = [...exact.values()].filter((l) => new RegExp(`(^|\\D)${n}(\\D|$)`).test(l));
    if (hit.length === 1) put({ ledger: hit[0]!, confidence: 0.9, source: "name", reason: `The narration carries ${n}, which is in the ledger's name.` });
  }

  // Party history and the amount range.
  const words = identifying(payeeWords([line.counterparty, line.description].filter(Boolean).join(" ")));
  const similar = (opts.history ?? []).filter((h) => h.direction === dir && samePayee(words, h.words));
  if (similar.length) {
    const byLedger = new Map<string, HistoryEntry[]>();
    for (const h of similar) {
      const name = exact.get(h.ledger.trim().toLowerCase());
      if (!name) continue; // a ledger no longer in Tally is never offered
      byLedger.set(name, [...(byLedger.get(name) ?? []), h]);
    }
    const total = [...byLedger.values()].reduce((a, v) => a + v.length, 0);
    for (const [ledger, hs] of byLedger) {
      const n = hs.length;
      // The most recent similar line is the accountant's latest practice: it leads a split.
      const latest = similar.length > 1 && exact.get(similar[similar.length - 1]!.ledger.trim().toLowerCase()) === ledger ? 1.1 : 1;
      let conf = latest * (n / total) * Math.min(0.97, 0.72 + 0.05 * Math.min(n, 5));
      const amts = hs.map((h) => h.amount).filter((x) => x > 0);
      let amountNote = "";
      if (amts.length >= 3 && amount > 0) {
        const lo = Math.min(...amts), hi = Math.max(...amts);
        if (amount > hi * 1.5 || amount < lo / 1.5) { conf *= amount > hi * 5 || amount < lo / 5 ? 0.85 : 0.93; amountNote = ` This amount (${inr(amount)}) is outside what it usually takes (${inr(lo)} to ${inr(hi)}).`; }
        else { if (total > n) conf = Math.min(0.97, conf * 1.12); amountNote = ` The amount is in the usual range (${inr(lo)} to ${inr(hi)}).`; }
      }
      const what = dir === "out" ? "payment" : "receipt";
      const elsewhere = total - n;
      put({
        ledger, confidence: Math.round(conf * 100) / 100, source: "history",
        reason: `${plural(n, `earlier ${what} to this payee went`, `earlier ${what}s to this payee went`)} to ${ledger}${elsewhere ? ` (${elsewhere} went to another ledger)` : ""}.${amountNote}`,
      });
    }
  }

  // What the accountant did again and again for this payee outranks a ledger that merely has a similar name ("Maintenance" against "Repairs and Maintenance").
  const strong = [...found.values()].filter((o) => o.source === "history" && o.confidence >= ADVICE_THRESHOLD).sort((a, b) => b.confidence - a.confidence)[0];
  if (strong) for (const o of found.values()) if (o.ledger !== strong.ledger && (o.source === "name")) found.set(o.ledger.toLowerCase(), { ...o, confidence: Math.min(o.confidence, strong.confidence - 0.05) });
  const options = [...found.values()].sort((a, b) => b.confidence - a.confidence || a.ledger.localeCompare(b.ledger)).slice(0, 3).map((o) => ({ ...o, confidence: Math.round(o.confidence * 100) / 100 }));
  const [first, second] = options;
  let decision: LedgerAdvice["decision"] = "decide";
  let why: string | undefined;
  if (!first) why = noneWhy ?? "Nothing earlier looks like this line and no ledger in Tally is close. Choose one, or add the ledger in Tally first.";
  else if (first.confidence < ADVICE_THRESHOLD) why = `Not sure enough (${Math.round(first.confidence * 100)}%). The first option is only a starting point.`;
  else if (second && first.confidence - second.confidence < ADVICE_GAP) why = `${first.ledger} and ${second.ledger} are about equally likely. Choose.`;
  else decision = "suggest";

  const text = [line.counterparty, line.description].filter(Boolean).join(" ");
  const top = decision === "suggest" || first ? first?.ledger ?? "" : "";
  return { options, decision, ...(why ? { why } : {}), gst: gstHint(text, top, dir), tds: tdsHint(text, top, dir, amount) };
}

/* ── GST and TDS hints ─────────────────────────────────── */

const has = (t: string, re: RegExp) => re.test(t);

/**
 * A one-line GST treatment read from the ledger and narration. It is a hint for the person choosing, with the reason, and it always says to
 * confirm on the invoice. It never decides a rate.
 */
export function gstHint(text: string, ledger: string, dir: "in" | "out"): GstHint | null {
  const t = `${text} ${ledger}`.toLowerCase();
  if (has(t, /\b(gst|igst|cgst|sgst|tds|tcs|income\s*tax|advance\s*tax|epf|pf\b|esi|provident)\b/) && has(ledger.toLowerCase(), /\b(gst|tds|tcs|tax|pf|esi|provident)\b/)) return { treatment: "outside_gst", text: "A tax or statutory payment: not a purchase, so no GST on it." };
  if (has(t, /\b(salary|salaries|wages|payroll|bonus|stipend)\b/)) return { treatment: "outside_gst", text: "Salary and wages are outside GST." };
  if (has(t, /\b(emi|loan\s*(repay|installment|instalment)|principal|loan\s*a\/c)\b/) && !has(t, /interest|processing/)) return { treatment: "outside_gst", text: "Repayment of a loan's principal is not a supply: no GST. The interest part is exempt." };
  if (has(t, /\b(interest)\b/) && !has(t, /\b(late|delay)\b/)) return { treatment: "exempt", text: dir === "in" ? "Interest on a deposit or loan is exempt from GST." : "Interest on a loan or overdraft is exempt from GST (a processing fee on it is not)." };
  if (dir === "out" && has(t, /\b(bank\s*charges?|sms\s*chgs?|service\s*charges?|processing\s*fee|annual\s*fee|chq\s*(book|issue)|imps\s*chg|neft\s*chg|rtgs\s*chg|locker)\b/)) return { treatment: "taxable", text: "Bank charges carry 18% GST. If the amount already includes it, tick \"This amount includes GST\"." };
  if (dir === "out" && has(t, /\b(freight|transport|transportation|lorry|truck|goods\s*transport|carriage|cartage|gta)\b/)) return { treatment: "reverse_charge", text: "Goods transport by a transporter: reverse charge (5%) can apply when the transporter does not charge GST. Check the consignment note." };
  if (dir === "out" && has(t, /\b(advocate|legal\s*(fee|fees|charges)|lawyer|attorney)\b/)) return { treatment: "reverse_charge", text: "Legal services by an advocate are under reverse charge (18%): the business pays the GST." };
  if (dir === "out" && has(t, /\b(rent|rental|lease)\b/)) return { treatment: "check", text: "Rent: 18% GST applies on commercial property. If the landlord is not registered, reverse charge may apply. Residential rent for the owner's own use is exempt." };
  if (dir === "out" && has(t, /\b(insurance|premium)\b/)) return { treatment: "taxable", text: "General insurance premium carries 18% GST. Life insurance premium is taxed on its risk part. Check the policy." };
  if (dir === "out" && has(t, /\b(security\s*(service|charges)|manpower|housekeeping)\b/)) return { treatment: "check", text: "Security services from an unregistered or non-company supplier can be under reverse charge. Check the invoice." };
  if (dir === "out" && has(t, /\b(donation|gift|insurance claim|dividend|capital|drawing|drawings|partner)\b/)) return { treatment: "outside_gst", text: "Not a purchase of goods or services: no GST." };
  if (dir === "out" && has(t, /\b(purchase|purchases|material|goods|stock|supplies|expenses?|repairs?|maintenance|consult|professional|fees?)\b/)) return { treatment: "taxable", text: "A purchase or expense: taxable at the rate on the invoice. Check the invoice for the rate and the supplier's GSTIN." };
  return null;
}

/**
 * A TDS section hint for money going out, from the narration and the ledger. It says which section may apply, the rate, and the limit,
 * and whether this single payment is under the limit (the yearly total to the same payee may still cross it). A hint, never a decision.
 *
 * Sections and limits are those of the Income-tax Act, 1961 for payments up to 31 March 2026. For later payments the same provision sits under
 * section 393 of the Income-tax Act, 2025: the team checks the section number there.
 */
export function tdsHint(text: string, ledger: string, dir: "in" | "out", amount: number): TdsHint | null {
  if (dir !== "out") return null;
  const t = `${text} ${ledger}`.toLowerCase();
  if (has(t, /\b(salary|salaries|wages|bonus|stipend|payroll)\b/)) return { section: "192", rate: "slab rates", text: "Salary: TDS under section 192 at the employee's slab rate." };
  const under = (limit: number, what: string) => amount > 0 && amount < limit ? ` This payment is below ${inr(limit)}; the ${what} to the same payee may still cross it.` : "";
  if (has(t, /\b(professional|consultan\w*|advocate|legal|audit(or)?|chartered|architect|doctor|technical\s*(fee|service)s?|retainer|software\s*(dev|fee))\b/)) return { section: "194J", rate: "10% (2% for technical services)", text: `Fees for professional or technical services: section 194J, 10% (2% for technical services), limit ₹50,000 a year per payee.${under(50000, "year's total")}` };
  if (has(t, /\b(rent|rental|lease)\b/)) return { section: "194I", rate: "10% on land and building, 2% on machinery", text: `Rent: section 194I, 10% on land, building or furniture (2% on machinery), limit ₹6,00,000 a year per payee.${under(600000, "year's total")}` };
  if (has(t, /\b(freight|transport|transportation|lorry|truck|carriage|cartage|contract(or)?|labou?r\s*charges?|job\s*work|civil\s*work|packing|advertis\w*|catering)\b/)) return { section: "194C", rate: "1% (individual or HUF), 2% (others)", text: `Payment to a contractor or transporter: section 194C, 1% for an individual or HUF, 2% for others, limit ₹30,000 for one payment or ₹1,00,000 in the year. A transporter who gives a PAN and a declaration is exempt.${under(30000, "year's total")}` };
  if (has(t, /\b(commission|brokerage|incentive)\b/)) return { section: "194H", rate: "2%", text: `Commission or brokerage: section 194H, 2%, limit ₹20,000 a year per payee.${under(20000, "year's total")}` };
  if (has(t, /\b(interest)\b/) && has(t, /\b(loan|unsecured|deposit|partner|director)\b/) && !has(t, /\b(bank|nbfc|od|cc)\b/)) return { section: "194A", rate: "10%", text: "Interest paid to someone other than a bank: section 194A, 10%. A yearly limit per payee applies: check it for this payee." };
  return null;
}
