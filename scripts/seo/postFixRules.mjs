/** Exact-text corrections for database blog posts. Each `find` is copied from the export in docs/seo/backup/. See postFixes.mjs. */
const S_WRITE = "FynHelp is read-only by default; if your firm switches writing on, it creates an entry only after an authorised person approves it.";
const GST_MATCH =
  "FynHelp matches GSTR-2B with your purchase register invoice by invoice: first by supplier GSTIN and invoice number, then by amount and date when a number was mistyped. It lists invoices missing from GSTR-2B, amount differences and the tax at risk, and drafts a follow-up message for each supplier. It works from files you upload and changes nothing in your books or on the GST portal.";

export const RULES = [
  /* 1.1 GSTR-2B matching: the code has it (reconcileGstr2b, the GST reconciliation page), so the posts must say what it does */
  { task: "1.1", find: "AI Accountant describes invoice-level GSTR-2B matching. FynHelp reads GSTR-2B and validates GSTINs but does not yet match 2B invoice by invoice.", replace: `AI Accountant describes invoice-level GSTR-2B matching, and so does FynHelp. ${GST_MATCH}` },
  { task: "1.1", find: "Being specific about FynHelp: it reads GSTR-2B Excel files and purchase and sales registers, validates every GSTIN, and keeps the 2B summary with the client's month. It does not yet match GSTR-2B invoice by invoice against the purchase register; for that step, the passes above in a spreadsheet, or a dedicated GST reconciliation tool, are the way today. FynHelp's reconciliation is bank-to-books (see <a href=\"/agents/recon\">Recon</a>), which is a different job: it proves the payments and receipts, not the tax credit.", replace: `Being specific about FynHelp: it reads GSTR-2B files from the GST portal and your purchase and sales registers, and validates every GSTIN. ${GST_MATCH} The decision to claim, defer or reverse credit stays with the CA. Its bank reconciliation (see <a href="/agents/recon">Recon</a>) is a different job: it proves the payments and receipts.` },

  /* 1.2 ledger writing */
  { task: "1.2", find: "it does not post vouchers into Tally (by design), and it does not yet match GSTR-2B invoice by invoice.", replace: "it is read-only by default (writing to Tally is off unless the firm switches it on, and each entry then needs a person's approval), and it works from files you upload, not from a live connection to the GST portal." },
  { task: "1.2", find: "never writes to Tally;", replace: "read-only by default, writing to Tally only if the firm switches writing on and a person approves each entry;" },
  { task: "1.2", find: "and never writes into the ledger.", replace: "and is read-only by default; if your firm switches writing on, it creates an entry only after an authorised person approves it." },
  { task: "1.2", find: "FynHelp reads Tally and Zoho exports and never writes vouchers back. Your team makes corrections in the ledger, and the next export picks them up.", replace: "Only if your firm switches it on. FynHelp is read-only by default. With writing on, it can create one approved Receipt, Payment or Contra voucher at a time in Tally, or an approved entry in Zoho Books, after an authorised person approves it, and it creates a ledger in Tally only when a partner or manager asks, and only a plain one without tax or bank settings. Otherwise your team makes corrections in the ledger and the next export picks them up." },
  { task: "1.2", find: "and does not write anything back into Tally.", replace: "and is read-only by default: if your firm switches writing on, it creates an entry only after an authorised person approves it, and it creates a ledger only when a partner or manager asks, and only a plain one without tax or bank settings." },
  { task: "1.2", find: "FynHelp reads Tally exports and never writes vouchers back.", replace: "FynHelp reads Tally exports and is read-only by default; if your firm switches writing on, it can create one approved Receipt, Payment or Contra voucher at a time, and it creates a ledger only when a partner or manager asks, and only a plain one without tax or bank settings." },
  { task: "1.2", find: "FynHelp reads exports and never writes vouchers back.", replace: "FynHelp reads exports and is read-only by default; if your firm switches writing on, it can create one approved Receipt, Payment or Contra voucher at a time, and it creates a ledger only when a partner or manager asks, and only a plain one without tax or bank settings." },
  { task: "1.2", find: "The statement that FynHelp does not write to the ledger.", replace: "The statement that FynHelp is read-only by default." },
  { task: "1.2", find: "FynHelp works alongside existing accounting systems and does not write to the ledger.", replace: `FynHelp works alongside existing accounting systems. ${S_WRITE}` },
  { task: "1.2", find: "FynHelp is read-only and does not write to the ledger.", replace: S_WRITE },
  { task: "1.2", find: "FynHelp does not write to the ledger.", replace: S_WRITE },
  { task: "1.2", find: "and FynHelp does not write to the ledger.", replace: "and FynHelp is read-only by default." },
  { task: "1.2", find: "The platform works alongside Tally and Zoho Books and does not post entries to the ledger.", replace: "The platform works alongside Tally and Zoho Books and is read-only by default; if the firm switches writing on, an entry is created only after an authorised person approves it." },
  { task: "1.2", find: "it is read-only and does not write entries into Tally or Zoho Books.", replace: "it is read-only by default, and if the firm switches writing on it creates an entry only after an authorised person approves it." },
  { task: "1.2", find: "and it does not write to the ledger.", replace: "and it is read-only by default: if your firm switches writing on, it creates an entry only after an authorised person approves it." },
  { task: "1.2", find: "A read-only reconciliation layer can support Tally without replacing it or writing to it.", replace: "A reconciliation layer that is read-only by default can support Tally without replacing it." },
  { task: "1.2", find: "FynHelp is not a Tally replacement and does not write entries into the ledger.", replace: "FynHelp is not a Tally replacement. It is read-only by default; if the firm switches writing on, it creates an entry only after an authorised person approves it." },
  { task: "1.2", find: "A read-only reconciliation layer can support the workflow without replacing the ledger or changing how the firm posts entries.", replace: "A reconciliation layer that is read-only by default can support the workflow without replacing the ledger or changing how the firm posts entries." },
  { task: "1.2", find: "It does not write entries into Tally.", replace: "It does not write to Tally unless the firm switches writing on, and then only after a person approves each entry." },
  { task: "1.2", find: "FynHelp is read-only and does not post or create ledger entries.", replace: S_WRITE },

  /* 1.3 prices: Essential 1,999 / Firm 4,499 / Scale 9,999 plus GST; 10 / 30 / 75 active clients; pay for 10 months on yearly billing */
  { task: "1.3", find: "from ₹2,999 a month for 15 clients.", replace: "from ₹1,999 a month plus GST for 10 active clients." },
  { task: "1.3", find: "₹2,999 / ₹5,999 / ₹12,999 a month for 15 / 40 / 100 clients, GST included, unlimited users", replace: "₹1,999 / ₹4,499 / ₹9,999 a month plus GST for 10 / 30 / 75 active clients, unlimited users" },
  { task: "1.3", find: "₹5,999 a month for up to 40 clients, GST included", replace: "₹5,689 a month plus GST for 40 clients (Firm ₹4,499 plus ₹119 for each of the 10 extra clients)" },
  { task: "1.3", find: "priced per client in rupees with GST included.", replace: "priced per active client in rupees, plus GST." },
  { task: "1.3", find: "For 40 clients, FynHelp Professional is ₹5,999 a month with GST included;", replace: "For 40 clients, FynHelp Firm costs ₹4,499 plus ₹119 for each of the 10 extra clients, ₹5,689 a month plus GST;" },
  { task: "1.3", find: "Yes: ₹2,999 / ₹5,999 / ₹12,999 a month, GST included", replace: "Yes: ₹1,999 / ₹4,499 / ₹9,999 a month plus GST" },
  { task: "1.3", find: "FynHelp's Professional plan is ₹5,999 a month for 40 clients, GST included.", replace: "For 40 clients, FynHelp's Firm plan costs ₹4,499 plus ₹119 for each of the 10 extra clients: ₹5,689 a month plus GST." },
  { task: "1.3", find: "FynHelp Professional covers 40 client entities for ₹5,999 a month, GST included, with unlimited users, about ₹71,988 a year, or ₹61,190 billed yearly.", replace: "For 40 client entities FynHelp's Firm plan costs ₹5,689 a month plus GST (₹4,499 plus ₹119 for each of the 10 extra clients), with unlimited users: about ₹68,268 a year billed monthly, or ₹56,890 billed yearly (pay for 10 months, get 12)." },
  { task: "1.3", find: "FynHelp starts at ₹2,999 a month for 15 clients, GST included, with unlimited users,", replace: "FynHelp starts at ₹1,999 a month plus GST for 10 active clients, with unlimited users," },
  { task: "1.3", find: "₹2,999 / ₹5,999 / ₹12,999 a month for 15 / 40 / 100 clients, GST included", replace: "₹1,999 / ₹4,499 / ₹9,999 a month plus GST for 10 / 30 / 75 active clients" },
  { task: "1.3", find: "₹2,999 / ₹5,999 / ₹12,999 a month, GST included, unlimited users", replace: "₹1,999 / ₹4,499 / ₹9,999 a month plus GST, unlimited users" },
  { task: "1.3", find: "per client entity, unlimited users, GST included.", replace: "per active client, unlimited users, plus GST." },
  { task: "1.3", find: "FynHelp starts at ₹2,999 a month for 15 clients, GST included.", replace: "FynHelp starts at ₹1,999 a month plus GST for 10 active clients." },
  { task: "1.3", find: "₹2,999 a month for 15 clients, ₹5,999 for 40 and ₹12,999 for 100, GST included, with a 14-day free trial and no card.", replace: "₹1,999 a month for 10 clients (Essential), ₹4,499 for 30 (Firm) and ₹9,999 for 75 (Scale), all plus GST, with a 14-day free trial and no card." },
  { task: "1.3", find: "On FynHelp's Professional plan, ₹5,999 a month covers 40 active client entities with unlimited users, GST included. Yearly billing saves 15%.", replace: "For 40 active client entities, FynHelp's Firm plan costs ₹5,689 a month plus GST (₹4,499 plus ₹119 for each of the 10 extra clients), with unlimited users. Yearly billing means paying for 10 months and getting 12." },
  { task: "1.3", find: "Plans start at ₹2,999 a month for 15 clients, GST included", replace: "Plans start at ₹1,999 a month plus GST for 10 active clients" },
  /* 1.3 leftovers: plan names and tier sizes */
  { task: "1.3", slugs: ["fynhelp-vs-xenett"], find: "FynHelp Professional", replace: "FynHelp Firm" },
  { task: "1.3", find: "your firm closes 15 to 100+ clients a month", replace: "your firm closes 10 to 75+ clients a month" },

  /* 1.4 compliance calendar: a notice on the live page until the CA-reviewed rewrite replaces it (docs/seo/drafts/compliance-calendar-fy-2026-27.md) */
  { task: "1.4", slugs: ["compliance-calendar-fy-2026-27"], find: "Indian SMEs face over 20 mandatory filings per financial year", replace: "Notice, 30 December 2026: form numbers and some dates on this page are being updated for the Income-tax Act, 2025 and the 2026-27 changes, and a practising CA is checking them. Check gst.gov.in and incometax.gov.in before you file.\n\nIndian SMEs face over 20 mandatory filings per financial year" },
  /* 1.6 numbers used as proof: the only timing the repo supports is "under one second on the sample files" (tests/unit/practice/sample-benchmark.test.ts) */
  { task: "1.6", find: "Measured recon time: a median of 72 ms per client-month in our tests.", replace: "Reconciling and drafting the MIS for a client-month took under one second on our sample files in an automated test." },
  { task: "1.6", find: "Automated, this takes milliseconds per client; FynHelp's median is 72 ms per client-month in our tests.", replace: "Automated, this takes seconds per client, not hours; FynHelp reconciled and drafted the MIS for a client-month in under one second on our sample files in an automated test." },
  { task: "1.6", find: "the median run is 72 ms per client-month in our tests.", replace: "reconciling and drafting the MIS for a client-month took under one second on our sample files in an automated test." },
  /* 3.1 the merged bank reconciliation guide gets the "why it takes so long" section its merged posts were found for */
  { task: "3.1", slugs: ["bank-reconciliation-automation-ca-firms-india"], find: '<h2>What "automated" should mean (and what it should not)</h2>', replace: `<h2>Why bank reconciliation takes so long</h2>

<p>Volume is only part of it. Five problems cost most of the hours, and each is a reason the work is slow even when the number of lines is modest.</p>
<ol>
<li><strong>Incomplete or inconsistent data.</strong> Abbreviated bank narrations, missing ledger narrations, different date formats, duplicated rows and inconsistent columns all have to be fixed before anything can be compared.</li>
<li><strong>Timing differences.</strong> A payment booked on 31 December that the bank debits on 2 January looks unmatched in December. Cheques not yet presented and deposits booked before the bank credits them are the same thing, and have to be told apart from real errors.</li>
<li><strong>Split and combined payments.</strong> A customer who owes ₹60,000 may pay ₹35,000 and ₹25,000 on different days (an illustrative case). The books hold one invoice and the bank shows two credits, so no one-to-one rule matches them.</li>
<li><strong>Weak references.</strong> Real narrations are abbreviated, generic or missing the invoice number, so a line has to be identified from the amount, the date and the party instead.</li>
<li><strong>Exceptions with no owner.</strong> With 470 of 500 lines matched (an illustrative case), the 30 left over still take most of the time if nobody is responsible for them and each one is investigated more than once.</li>
</ol>
<p>The sections below show how each of these is handled.</p>

<h2>What "automated" should mean (and what it should not)</h2>` },
  /* 3.3 the Suvit rename the plan asks the comparison to state; the vendors' own prices and dates are rechecked by a person (NEEDS-INPUT.md) */
  { task: "3.3", slugs: ["best-bank-reconciliation-software-ca-firms-india"], find: "<h2>2. Suvit</h2>", replace: "<h2>2. Suvit (now Vyapar TaxOne)</h2>" },
];
