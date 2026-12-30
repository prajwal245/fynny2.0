/**
 * The facts every public page, JSON-LD block, llms.txt and blog post must agree on. One place, so a price or a claim can never differ between
 * the homepage, the pricing page, the structured data and an article. Prices and limits are read from the billing plans the product itself
 * charges by; company details from the legal-page module. Nothing here is typed in twice.
 *
 * A value that is not known yet is `null`, and docs/seo/NEEDS-INPUT.md says who has to supply it. Pages must leave such a fact out, not guess it.
 */
import { COMPANY } from "@/content/legal/company";
import { PLANS, PLAN_ORDER, TRIAL_DAYS } from "@/lib/practice/billing/plans";

const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export interface PlanFact {
  name: string;
  monthly: number;
  annual: number;
  clientsIncluded: number;
  extraClient: number;
  /** "₹1,999 a month plus GST for 10 active clients" */
  line: string;
}

export const PLAN_FACTS: PlanFact[] = PLAN_ORDER.map((k) => {
  const p = PLANS[k];
  return {
    name: p.name,
    monthly: p.monthly,
    annual: p.annual,
    clientsIncluded: p.clientsIncluded,
    extraClient: p.extraClient,
    line: `${inr(p.monthly)} a month plus GST for ${p.clientsIncluded} active clients`,
  };
});

/** What a firm with `clients` active clients pays a month before GST on the cheapest plan that covers them with its own extra-client rate. */
export function monthlyFor(planName: string, clients: number): number | null {
  const p = PLAN_FACTS.find((x) => x.name === planName);
  return p ? p.monthly + Math.max(0, clients - p.clientsIncluded) * p.extraClient : null;
}

export const SITE_FACTS = {
  product: "FynHelp",
  description: "Month-end close software for CA and accounting firms in India. It works on top of Tally and Zoho Books.",
  legalEntity: COMPANY.entity,
  cin: COMPANY.cin,
  /** City and state only: the full registered address has not been supplied (NEEDS-INPUT.md). */
  registeredOffice: COMPANY.address,
  registeredOfficeFullAddress: null as string | null,
  workingLocation: { city: "Bengaluru", region: "Karnataka", country: "IN" },
  launched: "2026-10-30",
  dataLocation: COMPANY.region,
  /** Pay for ten months, get twelve: the yearly price is ten times the monthly price. */
  yearlyBilling: "Pay for 10 months, get 12",
  users: "Unlimited on every plan",
  trialDays: TRIAL_DAYS,
  plans: PLAN_FACTS,
  /** Wording to use wherever ledger writing is mentioned. */
  ledgerWriting:
    "FynHelp is read-only by default. If your firm switches writing on, it can create an entry in Tally or Zoho Books only after an authorised person approves it. In Tally it can also create one plain ledger (a name under a group such as Sundry Creditors) when a partner or manager asks; it never changes or deletes a ledger and never creates ledgers that need tax or bank settings.",
  /** Wording to use wherever GST matching is mentioned. The code: reconcileGstr2b (src/lib/practice/gst/reconcile.ts) and the GST reconciliation page. */
  gstMatching:
    "FynHelp matches GSTR-2B with your purchase register invoice by invoice: first by supplier GSTIN and invoice number, then by amount and date when a number was mistyped. It lists invoices missing from GSTR-2B, amount differences and the tax at risk, and drafts a follow-up message for each supplier. It works from files you upload and changes nothing in your books or on the GST portal.",
  certifications: "FynHelp does not hold an independent security certification yet.",
  /** Profiles the team controls. Opened and checked before being added. */
  sameAs: [
    "https://in.linkedin.com/company/fynhelp",
    "https://yourstory.com/companies/fynhelp",
    "https://peerlist.io/adireddytarun/project/fynhelp",
  ],
} as const;

/** Prices a person may legitimately see on a page, as digits, for the SEO check: ours only. */
export const OUR_PRICES: number[] = PLAN_FACTS.flatMap((p) => [p.monthly, p.extraClient]);
