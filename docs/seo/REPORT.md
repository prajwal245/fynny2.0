# AEO + GEO report, 30 December 2026

Branch `seo/aeo-geo-2027`. Nothing is merged, deployed or written to the database. 2,619 tests pass and the type check is clean.

## What changed
- **Claims made true** (`docs/seo/CLAIMS.md`): GSTR-2B matching is built and live, so the site now says what it does (the plan assumed it was not built). Ledger-writing wording follows the code. Old prices, the "72 ms" figure and worksheet leftovers are removed from 21 database posts.
- **One source of facts**: `src/lib/siteFacts.ts` (prices read from the billing plans). llms.txt, JSON-LD and the tests read or check against it.
- **Structured data**: CIN and profiles on the Organization, a company byline as an Organization, safe image addresses, feature list, FAQs from the same list as the visible text.
- **Pages**: heading levels, run-together heading text, 160-character descriptions, a "Is FynHelp safe to use?" section, per-module "what it does and does not do" with FAQs, the hero pill.
- **Sitemap and redirects**: real `lastmod`, 20 permanent redirects and three 410s in the server entry, `/use-cases` kept out (it already redirects).
- **Blog**: SQL to rename 8 posts and archive 12 merged ones (nothing deleted), links rewritten, a "why reconciliation takes so long" section, two Excel templates plus a closing-entries register with working formulas.
- **Checks and measurement**: `npm run seo:check`, a pull-request workflow, an `ai-search` visit channel, the prompt log.
- **Content**: drafts 1 to 4 and 8, structure only for 5 to 7 (a CA must write them), outlines 9 to 25.

## What needs a person
See `docs/seo/NEEDS-INPUT.md`. Most important: **the Terms still say FynHelp does not create ledgers, and the code can create one plain ledger**; the registered-office rule; YourStory and Peerlist profiles; competitor price rechecks; CA review of every tax item.

## The five riskiest changes to review
1. **Ledger wording** (Security page, llms.txt, 15 posts) now says FynHelp can create one plain ledger. It contradicts the Terms and the brief, because the code does it. Decide which side changes.
2. **`docs/seo/out/post-fixes.up.sql`** rewrites the content of 23 live posts. Read the dry run first: `node scripts/seo/postFixes.mjs`.
3. **`docs/seo/out/blog-structure.up.sql`** changes 8 slugs and archives 12 posts. Run it before the redirects deploy.
4. **`src/lib/redirects.ts`** sits in the server entry and answers before every route. A wrong entry would redirect a live page.
5. **Heading and footer markup** (pricing, accounting-firms, contact, homepage, footer) changed tags and CSS selectors; check them visually. The footer has a sixth column.

## Deploy
1. Read `docs/seo/PROGRESS.md`.
2. Run `docs/seo/out/post-fixes.up.sql` then `docs/seo/out/blog-structure.up.sql` in the Supabase SQL editor (each is one transaction; both address posts by id).
3. Merge and deploy the branch (the redirects need step 2 done first).
4. Run `node scripts/seo/check.mjs --url https://www.fynhelp.com`; remove `continue-on-error` from `.github/workflows/seo-check.yml` once it passes.
5. Resubmit the sitemap in Search Console and request indexing of `/security`, `/pricing` and the agent pages.

## Roll back
Run `docs/seo/out/blog-structure.down.sql` and `post-fixes.down.sql` (they restore from `docs/seo/backup/blog_posts.2026-12-30.json`), then revert the merge.

## Status after deployment (30 Dec 2026)
`post-fixes.up.sql`, `blog-structure.up.sql` and `followup.up.sql` were run in that order against production, then PR 186 was merged and deployed. Live checks: the old addresses answer 301 (and 410 for the three removed pages), the renamed posts answer 200, and `node scripts/seo/check.mjs --url https://www.fynhelp.com --posts 40` passes (55 pages, 62 internal links). The follow-up fixed one old price in a post summary and two posts whose headings started at h3. Rollback files: `post-fixes.down.sql`, `blog-structure.down.sql`, `followup.down.sql`. Still open: Search Console resubmission, IndexNow, and the items in NEEDS-INPUT.md.
