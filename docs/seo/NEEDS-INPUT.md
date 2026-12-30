# Needs a person

Questions only a person can answer. Tick when answered and say where the answer went.

## From the plan (section 12)
- [ ] Full registered office address (Visakhapatnam, Andhra Pradesh): needed for the About, Terms and security pages and the Organization data
- [ ] Approval of the GSTR-2B and ledger-writing wording (see CLAIMS.md)
- [ ] A practising CA to review tax content, and permission to show their name and membership number
- [ ] Which founder or team members may be named publicly
- [ ] Planned dates for Indian data hosting and any security certification
- [ ] Whether the 30-day offer for the first 100 firms is still open
- [ ] A pilot firm willing to be a case study
- [ ] Correct the 5 conflicting facts listed under "See fixes" in ProofSource
- [ ] Update YourStory, LinkedIn, Peerlist and Turia to match the canonical facts
- [ ] Ask CompareBizTech, Kolossus AI, Startup Originals, Rulee and Software Compare to consider listing FynHelp
- [ ] After deployment: resubmit the sitemap in Search Console and request indexing of the security, pricing and comparison pages

## Found while working
(added as the work goes on)

- [ ] **Legal text conflicts with the product (urgent).** `src/content/legal/terms.ts` (clause on accounting software, line 162) says "The Service does not create or change ledgers or other masters in Tally". The code can create one plain ledger when a partner or manager asks (`tallyLedgerCreate.ts`, connector 1.5.0 or later). The plan also says "Tally... Never creates ledgers". Marketing pages and llms.txt now follow the code. A person (with legal advice) must decide whether to change the Terms or switch the ledger feature off. This branch did not edit the Terms.
- [ ] Confirm or remove two homepage claims that have no evidence in the repo: "100% of MIS figures are computed in code and linked to source lines" and "Built with practising CAs".
- [ ] The three blog posts that quoted "72 ms" now say "under one second on our sample files in an automated test". Confirm that is the claim you want to make.
- [ ] Run `docs/seo/out/post-fixes.up.sql` against the production database after review (see PROGRESS.md for the exact steps). It changes 21 posts. The rollback is `post-fixes.down.sql`.
- [ ] Two draft posts, `5-signs-you-need-ai-cfo` and `how-we-cut-dso-67-to-41-days`, use addresses that now answer 410 (they are old URLs still shown in Search Console). If either is ever published, give it a new slug first. Check `how-we-cut-dso-67-to-41-days` before it is reused: it reads like a customer result and the repo has no customer record behind it.
- [ ] `/waitlist` still shows the homepage with the demo calendar open (shared links rely on it) and is noindex. Say if it should become a plain 301 to `/`. `/signup` is a real sign-up page and is left as it is. `/use-cases` already 301s to `/pipeline`, so it stays out of the sitemap (the plan said to add it).
- [ ] Merged posts: only the "Why bank reconciliation takes so long" section was moved over by hand. A person should read each merged-away post once for other useful sections before the structure SQL archives it (list in `src/lib/blogRedirects.json`).
- [ ] `sameAs` profiles: LinkedIn (`in.linkedin.com/company/fynhelp`) was opened on 30 Dec 2026: it exists and describes FynHelp as month-end close automation for CA firms. **YourStory and Peerlist answered 403 to automated requests (bot check), so they could not be confirmed.** Open both in a browser. If either is wrong, remove it from `SITE_FACTS.sameAs` in `src/lib/siteFacts.ts`.
- [ ] Run Lighthouse (mobile) on `/`, `/pricing` and two posts and send the results; no Lighthouse tooling was available here.
- [ ] **Registered office on public pages.** Plan task 4.2 asks for the registered office to be shown on About, the footer and the Security page. The repo has a deliberate rule, enforced by `tests/unit/trust-claims.test.ts`, that the address (city and state only) appears on the legal pages and not on About, Contact or the footer, because "the firm has no public office". This branch kept the rule: About and Security show the entity, CIN and Bengaluru, and point to the Terms for the registered office. Decide whether to change the rule; the full street address is still missing either way.
