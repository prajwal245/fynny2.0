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
