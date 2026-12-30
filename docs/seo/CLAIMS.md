# Product claims and the code that proves them

Code is the source of truth. If a page and the code disagree, the page changes. Checked 30 Dec 2026.

| Claim | Where it appears | Evidence in code | Verdict |
| --- | --- | --- | --- |
| FynHelp matches GSTR-2B with the purchase register invoice by invoice | Homepage chip "GST match"; after this branch: posts, `/agents/recon`, llms.txt, JSON-LD | `reconcileGstr2b` in `src/lib/practice/gst/reconcile.ts`; used by `src/v2/pages/GstPage.tsx` (nav "GST reconciliation") and `gst/returns.ts`; no feature flag, no plan gate | **True and live.** Old posts and `/enterprise` said it was not built: corrected |
| What the matching does | siteFacts.gstMatching | Stages: supplier GSTIN and invoice number, then number ignoring case, punctuation and leading zeros, then same supplier with amounts within a rupee and dates within 10 days. Mismatches are listed; ITC at risk is tax on books invoices the portal does not show; `vendorMessage` drafts the supplier follow-up | True. It works on uploaded files, not a live GST portal link |
| Tally: read-only by default; creates one approved Receipt, Payment or Contra voucher at a time when writing is switched on | Terms, Security, llms.txt | `approvePosting`, `claimPostings` in `src/lib/practice/tallyPosting.server.ts`; gated by `tallyPostingEnabled` and the connector setting | True |
| **"Never creates a ledger in Tally"** | Brief, Security page, llms.txt, Terms ("does not create or change ledgers or other masters") | `src/lib/practice/tallyLedgerCreate.ts` and `tallyLedgerRequests.server.ts`: FynHelp creates ONE plain ledger (name under a group such as Sundry Creditors) when a partner or manager asks, read back from Tally; connector 1.5.0 or later; same writing switch. It never alters or deletes a ledger, sets an opening balance, or creates ledgers needing tax or bank settings | **False as written.** Security page, llms.txt, siteFacts and the post rules now say what the code does. **The Terms still say the opposite and must be changed by a person** (NEEDS-INPUT.md) |
| Zoho Books: read-only unless a partner enables approved entries for a client | Terms, Security | `src/lib/practice/zohoPosting.ts`; per-client switch | True (not re-read in full) |
| Matching is rule-based in five passes; no AI decides a match | Homepage, `/agents/recon`, posts | `src/lib/practice/recon/engine.ts` header: stages exact, pair (same day), fuzzy (close), rules, split; "No AI is involved" | True. The five passes are exact, same-day, close, the firm's rules, split payments |
| Prices: Essential ₹1,999, Firm ₹4,499, Scale ₹9,999 plus GST; 10, 30 and 75 active clients; extra client ₹149, ₹119, ₹99 | Homepage, `/pricing`, JSON-LD | `src/lib/practice/billing/plans.ts`; `src/lib/siteFacts.ts` reads it | True. Old prices in 7 posts corrected (rule 1.3) |
| Yearly billing: pay for 10 months, get 12 | Homepage | `annual` is ten times `monthly` (`tests/unit/site-facts.test.ts`) | True. One post said "saves 15%": corrected |
| 14-day trial, no card | Homepage, llms.txt | `TRIAL_DAYS = 14` in plans.ts; trial limited to 5 active clients and 200 documents | True. Whether the 30-day `/launch` offer is still open is **unknown** (NEEDS-INPUT.md) |
| "< 1 sec" for a client-month | Homepage tile | `tests/unit/practice/sample-benchmark.test.ts` asserts every sample client-month stays under 1000 ms | True as "on our sample files, in an automated test". The "under 0.4 s each" part had no test and was changed |
| "72 ms median per client-month" | 3 blog posts | No test or record | **Unsupported.** Replaced by the under-one-second statement (rule 1.6) |
| "100% of MIS figures are computed in code and linked to source lines" | Homepage tile | Not checked in this pass | **Needs a person** to confirm; left as is |
| "Built with practising CAs" | Homepage footer line | None in the repo | **Needs a person** to confirm; left as is |
| "10 news outlets" | Not found on any page in this repo | | Not present; nothing to change |
| Data location: Supabase, AWS Sydney (ap-southeast-2) | Security, Terms | `COMPANY.region` in `src/content/legal/company.ts` | True today. An Indian region is planned but undated |
| Certifications: none yet | Security page | None in repo | True |
