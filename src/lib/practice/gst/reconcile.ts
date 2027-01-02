/**
 * GSTR-2B against the purchase books: which invoices the supplier reported and the books have, which only one side has, and which
 * differ in amount. Read-only: nothing is filed or changed, the result is a worklist for the CA.
 *
 * Matching runs in stages, most certain first, and an invoice is used once:
 *   1. same supplier GSTIN and same invoice number
 *   2. same supplier and the same number once case, punctuation and leading zeros are ignored ("INV/0042" = "inv42")
 *   3. same supplier, no number match, but the same amounts within a rupee and dates within 10 days (a number mistyped on one side)
 * A pair that matches on number but differs in amount is reported as a mismatch, never silently accepted.
 * ITC at risk is the tax on books invoices the portal does not show (the supplier has not filed, or filed under another GSTIN).
 */
import { gstinKey, looseInvoiceNo, normInvoiceNo, type GstInvoice } from "./invoices";
import { nameScore } from "../recon/engine";

export type MatchHow = "exact" | "loose" | "amount" | "number";

export interface Pair {
  books: GstInvoice;
  portal: GstInvoice;
  how: MatchHow;
  /** The differences are rounding only (a few rupees on an invoice): the pair counts as agreed, and the amounts are still shown. */
  rounding?: boolean;
  /** Per component, books minus portal, only those that differ beyond the tolerance. */
  diffs: { field: "taxable" | "igst" | "cgst" | "sgst" | "cess"; books: number; portal: number }[];
}

export interface VendorFollowUp {
  gstin: string;
  party: string;
  /** Books invoices the portal does not show. */
  missing: GstInvoice[];
  itcAtRisk: number;
  taxable: number;
}

export interface Gstr2bRecon {
  period: string | null;
  matched: Pair[];
  /** Matched on the number but the amounts differ. */
  mismatched: Pair[];
  /** In the books, not on the portal. */
  missingInPortal: GstInvoice[];
  /** On the portal, not in the books. */
  missingInBooks: GstInvoice[];
  /** On the portal with ITC marked not available. */
  itcBlocked: GstInvoice[];
  vendors: VendorFollowUp[];
  totals: {
    books: Totals;
    portal: Totals;
    /** Tax on invoices both sides agree on. */
    matchedTax: number;
    itcAtRisk: number;
    /** Tax the portal offers that the books have not recorded. */
    unbookedItc: number;
    /** Tax on matched invoices where the amounts differ (books minus portal). */
    mismatchTaxDiff: number;
  };
  notes: string[];
}

interface Totals {
  invoices: number;
  taxable: number;
  tax: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const tax = (i: GstInvoice) => i.igst + i.cgst + i.sgst + i.cess;
const totals = (xs: GstInvoice[]): Totals => ({ invoices: xs.length, taxable: round2(xs.reduce((a, i) => a + i.taxable, 0)), tax: round2(xs.reduce((a, i) => a + tax(i), 0)) });

const TOL = 1;
const DAY = 86_400_000;

/**
 * Books minus portal for one amount. A debit note in the books and the supplier's credit note on the portal are the same document
 * (s.34 CGST) but the portal reader stores credit notes negative and the books reader stores the debit note positive, so notes are
 * compared by size, never by sign.
 */
const delta = (b: GstInvoice, p: GstInvoice, f: "taxable" | "igst" | "cgst" | "sgst" | "cess"): number =>
  b.docType !== "invoice" || p.docType !== "invoice" ? Math.abs(b[f]) - Math.abs(p[f]) : b[f] - p[f];

function diffsOf(b: GstInvoice, p: GstInvoice): Pair["diffs"] {
  const out: Pair["diffs"] = [];
  for (const f of ["taxable", "igst", "cgst", "sgst", "cess"] as const) if (Math.abs(delta(b, p, f)) > TOL) out.push({ field: f, books: b[f], portal: p[f] });
  return out;
}

/** A few rupees of rounding on an invoice are not a mismatch: 0.1% of the amount, at most ₹25. */
const roundingOnly = (b: GstInvoice, p: GstInvoice): boolean =>
  (["taxable", "igst", "cgst", "sgst", "cess"] as const).every((f) => Math.abs(delta(b, p, f)) <= Math.max(TOL, Math.min(25, Math.abs(p[f]) * 0.001)));

/**
 * The tax on the two documents is the same invoice's tax, give or take a small difference (0.5% of the tax, at most ₹1,000, so ₹60 on
 * an invoice of ₹3 lakh tax is close). The taxable value may differ: that is reported as a mismatch, not as an invoice that is missing.
 */
const taxClose = (b: GstInvoice, p: GstInvoice): boolean => {
  const tb = Math.abs(tax(b)), tp = Math.abs(tax(p));
  return tp > 0 && Math.abs(tb - tp) <= Math.max(2, Math.min(1000, tp * 0.005));
};

const gap = (a: string | null, b: string | null) => (a && b ? Math.abs(Date.parse(a) - Date.parse(b)) / DAY : Infinity);

/** A debit note raised by the recipient and a credit note reported by the supplier are the same document under s.34 CGST. */
function sameFamily(a: string, b: string): boolean {
  const note = (d: string) => d === "debit_note" || d === "credit_note";
  return a === b || (note(a) && note(b));
}

export function reconcileGstr2b(booksIn: GstInvoice[], portalIn: GstInvoice[], opts: { period?: string | null } = {}): Gstr2bRecon {
  const notes: string[] = [];
  // A Day Book names the supplier but not its GSTIN. Where the books have none, the portal's own supplier list supplies it: the one portal
  // supplier whose name is the same (a strong, unique match). The count is reported, so nothing is assigned silently.
  const portalParty = new Map<string, { gstin: string; name: string }>();
  for (const p of portalIn) if (p.gstin && p.party) portalParty.set(gstinKey(p.gstin), { gstin: p.gstin, name: p.party });
  let named = 0;
  const books = booksIn.map((b) => {
    if (b.gstin || !b.party) return b;
    const scored = [...portalParty.values()].map((p) => ({ p, s: nameScore(b.party, p.name) })).filter((x) => x.s >= 0.85).sort((a, c) => c.s - a.s);
    if (!scored.length || (scored[1] && scored[0]!.s - scored[1]!.s < 0.05 && scored[1]!.p.gstin !== scored[0]!.p.gstin)) return b;
    named++;
    return { ...b, gstin: scored[0]!.p.gstin };
  });
  if (named) notes.push(`${named} books invoices had no supplier GSTIN; it was taken from the supplier of the same name on GSTR-2B.`);
  const portalLeft = new Set(portalIn.map((_, i) => i));
  const booksLeft = new Set(books.map((_, i) => i));
  const pairs: Pair[] = [];

  const byGstin = new Map<string, number[]>();
  portalIn.forEach((p, i) => {
    const k = gstinKey(p.gstin);
    byGstin.set(k, [...(byGstin.get(k) ?? []), i]);
  });

  const take = (bi: number, pi: number, how: MatchHow) => {
    booksLeft.delete(bi);
    portalLeft.delete(pi);
    const d = diffsOf(books[bi]!, portalIn[pi]!);
    pairs.push({ books: books[bi]!, portal: portalIn[pi]!, how, diffs: d, ...(d.length && roundingOnly(books[bi]!, portalIn[pi]!) ? { rounding: true } : {}) });
  };

  // Stages 1 and 2: by number.
  for (const stage of ["exact", "loose"] as const) {
    for (const bi of [...booksLeft]) {
      const b = books[bi]!;
      if (b.voucherNo) continue; // a Tally voucher number is not the supplier's invoice number
      const cands = (byGstin.get(gstinKey(b.gstin)) ?? []).filter((pi) => portalLeft.has(pi) && sameFamily(portalIn[pi]!.docType, b.docType));
      const same = stage === "exact" ? (x: string, y: string) => normInvoiceNo(x) === normInvoiceNo(y) : (x: string, y: string) => looseInvoiceNo(x) === looseInvoiceNo(y);
      const hits = cands.filter((pi) => normInvoiceNo(b.no) !== "" && same(b.no, portalIn[pi]!.no));
      if (!hits.length) continue;
      // Prefer the candidate whose amounts agree.
      const best = hits.find((pi) => diffsOf(b, portalIn[pi]!).length === 0) ?? hits[0]!;
      take(bi, best, stage);
    }
  }
  // Stage 2b: no GSTIN to go by on the books side. A number that is on the portal once, with the same amounts, is the same invoice.
  for (const bi of [...booksLeft]) {
    const b = books[bi]!;
    if (b.voucherNo || b.gstin || normInvoiceNo(b.no) === "") continue;
    const hits = [...portalLeft].filter((pi) => sameFamily(portalIn[pi]!.docType, b.docType) && looseInvoiceNo(portalIn[pi]!.no) === looseInvoiceNo(b.no));
    const agree = hits.filter((pi) => diffsOf(b, portalIn[pi]!).length === 0);
    const pick = agree.length === 1 ? agree[0]! : hits.length === 1 ? hits[0]! : undefined;
    if (pick !== undefined) take(bi, pick, "number");
  }
  // Stage 3: same supplier, a different (or no) number. The nearest date wins, and the closest kind of agreement is tried first:
  //   tier 1  amounts agree (rounding only), dates within 10 days
  //   tier 2  amounts agree, dates within 45 days: books are often dated the 1st of the month, the supplier's invoice up to six weeks on
  //   tier 3  the tax agrees closely, the taxable value or a few rupees of tax differ, dates within 45 days: reported as a mismatch
  // A pair found here is never "missing": the worst outcome is a line in the mismatch list for a person to look at.
  {
    const cand: { bi: number; pi: number; tier: number; g: number }[] = [];
    for (const bi of booksLeft) {
      const b = books[bi]!;
      for (const pi of byGstin.get(gstinKey(b.gstin)) ?? []) {
        if (!portalLeft.has(pi)) continue;
        const p = portalIn[pi]!;
        if (!sameFamily(p.docType, b.docType)) continue;
        const g = gap(b.date, p.date);
        const exact = roundingOnly(b, p) && Math.abs(b.taxable) > 0;
        const tier = exact && g <= 10 ? 1 : exact && g <= 45 ? 2 : taxClose(b, p) && g <= 45 ? 3 : 0;
        if (tier) cand.push({ bi, pi, tier, g });
      }
    }
    cand.sort((x, y) => x.tier - y.tier || x.g - y.g);
    for (const c of cand) if (booksLeft.has(c.bi) && portalLeft.has(c.pi)) take(c.bi, c.pi, "amount");
  }
  // Stage 4: the Day Book carries Tally voucher numbers, not the supplier's, and often no GSTIN. Same party name, same date and the same
  // amounts is the same invoice. Only when exactly one portal invoice fits; two that fit are left for a person.
  for (const bi of [...booksLeft]) {
    const b = books[bi]!;
    if (!b.party || b.taxable <= 0) continue;
    const fits = [...portalLeft].filter((pi) => {
      const p = portalIn[pi]!;
      return sameFamily(p.docType, b.docType) && nameScore(b.party, p.party) >= 0.8 && gap(b.date, p.date) <= 3 && roundingOnly(b, p);
    });
    if (fits.length === 1) take(bi, fits[0]!, "amount");
  }

  const matched = pairs.filter((p) => p.diffs.length === 0 || p.rounding);
  const mismatched = pairs.filter((p) => p.diffs.length > 0 && !p.rounding);
  const rounded = pairs.filter((p) => p.rounding).length;
  if (rounded) notes.push(`${rounded} invoice${rounded === 1 ? " differs" : "s differ"} from the portal by rounding only (a few rupees) and ${rounded === 1 ? "is" : "are"} counted as agreed.`);
  const missingInPortal = [...booksLeft].map((i) => books[i]!);
  const missingInBooks = [...portalLeft].map((i) => portalIn[i]!);
  const itcBlocked = portalIn.filter((p) => p.itc === "N");

  const byVendor = new Map<string, VendorFollowUp>();
  // A debit note in the books is the supplier's credit note on 2B: it is not credit at risk, so it is listed in a note, not in the follow-up.
  const unmatchedNotes = missingInPortal.filter((i) => i.docType !== "invoice");
  if (unmatchedNotes.length) notes.push(`${unmatchedNotes.length} debit or credit note${unmatchedNotes.length === 1 ? "" : "s"} in the books ${unmatchedNotes.length === 1 ? "is" : "are"} not on the supplier's 2B (${unmatchedNotes.slice(0, 5).map((i) => `${i.party || i.no} ${i.no}`).join("; ")}). Ask the supplier to report ${unmatchedNotes.length === 1 ? "it" : "them"}; the credit you reversed depends on it.`);
  for (const i of missingInPortal.filter((x) => x.docType === "invoice")) {
    if (!i.gstin) continue; // an unregistered seller has no 2B to appear in
    const k = gstinKey(i.gstin);
    const v = byVendor.get(k) ?? { gstin: k, party: i.party, missing: [], itcAtRisk: 0, taxable: 0 };
    v.missing.push(i);
    v.itcAtRisk = round2(v.itcAtRisk + tax(i));
    v.taxable = round2(v.taxable + i.taxable);
    if (!v.party && i.party) v.party = i.party;
    byVendor.set(k, v);
  }
  const vendors = [...byVendor.values()].sort((a, b) => b.itcAtRisk - a.itcAtRisk);

  const noGstin = missingInPortal.filter((i) => !i.gstin).length;
  if (noGstin) notes.push(`${noGstin} books invoice${noGstin === 1 ? " has" : "s have"} no supplier GSTIN and no match by number, so ${noGstin === 1 ? "it is" : "they are"} not in the follow-up list: add the supplier's GSTIN to the ledger or check the invoice.`);
  if (opts.period) notes.push(`Compared for ${opts.period}. A supplier who files late appears on a later month's GSTR-2B, so follow up before treating an invoice as lost.`);

  return {
    period: opts.period ?? null,
    matched,
    mismatched,
    missingInPortal,
    missingInBooks,
    itcBlocked,
    vendors,
    totals: {
      books: totals(booksIn),
      portal: totals(portalIn),
      matchedTax: round2(matched.reduce((a, p) => a + tax(p.portal), 0)),
      itcAtRisk: round2(vendors.reduce((a, v) => a + v.itcAtRisk, 0)),
      // A reverse-charge document is not credit the supplier passes on: it is a liability to pay, so it is not "ITC not booked".
      unbookedItc: round2(missingInBooks.filter((i) => i.itc !== "N" && !i.reverseCharge).reduce((a, i) => a + tax(i), 0)),
      mismatchTaxDiff: round2(mismatched.reduce((a, p) => a + (tax(p.books) - tax(p.portal)), 0)),
    },
    notes,
  };
}

/** The message a CA sends a supplier whose invoices are missing from GSTR-2B. Plain, with the numbers, nothing invented. */
export function vendorMessage(v: VendorFollowUp, period: string | null, firm: string): string {
  const lines = v.missing.slice(0, 15).map((i) => `• ${i.no || "(no number)"}${i.date ? ` dated ${i.date}` : ""}, taxable ₹${i.taxable.toLocaleString("en-IN")}, tax ₹${round2(tax(i)).toLocaleString("en-IN")}`);
  const more = v.missing.length > 15 ? `\n…and ${v.missing.length - 15} more.` : "";
  return `Hello ${v.party || "team"}, we are reconciling GSTR-2B${period ? ` for ${period}` : ""}. These invoices from you are in our books but do not appear in our GSTR-2B:\n${lines.join("\n")}${more}\n\nPlease check that they have been reported in your GSTR-1 (or the IFF) and let us know when they are filed, so we can claim the input tax credit of ₹${v.itcAtRisk.toLocaleString("en-IN")}.\n\nThank you,\n${firm}`;
}
