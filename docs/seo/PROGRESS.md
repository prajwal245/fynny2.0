# AEO + GEO progress

Branch `seo/aeo-geo-2027`, started 30 Dec 2026. One commit per phase. Nothing is merged or deployed. No production database write has been made.

Status: done, partial, blocked (see NEEDS-INPUT.md), or not started.

## Phase 0: discover
| Task | Status | Notes |
| --- | --- | --- |
| 0.1 Stack and where things live | done | See "Findings" below |
| 0.2 Raw HTML check | see Findings | |
| 0.3 Export posts | done | `docs/seo/backup/blog_posts.2026-12-30.json` (39 database posts, read-only export). 12 more posts live in `src/content/blog/` and are in git |
| 0.4 Baseline checks | done | type check clean; 2,589 tests pass; eslint reports 42 formatting errors on `seo.ts`, `sitemap.server.ts`, `searchPolicy.ts` before any change |

### Findings
- Framework: TanStack Start (React, file routes under `src/routes`), Nitro server, deployed on Vercel.
- Public pages: `src/routes/_main/*`. Blog pages: `src/routes/_main/blog/$slug.tsx` and `index.tsx`. Blog admin: `src/routes/_blogAdmin`.
- Blog storage: Supabase table `blog_posts` (39 rows, 36 published) plus 12 posts kept in code (`src/content/blog/posts-a.ts`, `-b.ts`, `-c.ts`), read through `src/lib/blog.ts`.
- Sitemap: `src/lib/sitemap.server.ts` (static page list plus published posts), route `src/routes/sitemap[.]xml.ts`. `llms.txt` and `robots.txt` are static files in `public/`.
- Indexing policy: `src/lib/searchPolicy.ts` (private prefixes, host, trailing-slash redirect). Page metadata and JSON-LD helpers: `src/lib/seo.ts`.

## Phase 1: make every claim true and consistent
| Task | Status | Files / notes |
| --- | --- | --- |
| Canonical facts module | done | `src/lib/siteFacts.ts` (prices read from the billing plans), `tests/unit/site-facts.test.ts` |
| 1.1 GSTR-2B matching | done | **The code has it and it is live** (`reconcileGstr2b`, GST reconciliation page, no flag). So the "does not yet match" wording was removed instead of the "GST match" claim. Posts: rules `1.1` in `scripts/seo/postFixRules.mjs`. `/enterprise` text fixed. Evidence: CLAIMS.md |
| 1.2 Ledger-writing claims | done, with one conflict | 15 posts corrected by rule `1.2`. **The brief's "never creates a ledger" is false per the code** (`tallyLedgerCreate.ts`): wording follows the code on Security, llms.txt, siteFacts and the posts. **Terms still say the opposite: needs a person** |
| 1.3 Old prices | done | 7 posts, rule `1.3`; also the plan names and tier sizes (15/40/100 became 10/30/75) |
| 1.4 Compliance calendar | partial | CA-review draft in `docs/seo/drafts/compliance-calendar-fy-2026-27.md`; a one-line notice is added to the live post by rule `1.4`. The rewrite waits for a CA |
| 1.5 Unfinished text | done | 9 posts: worksheet lines and the "Internal Linking Suggestions" and "Fact Check Notes" sections cut. The posts with doubled section numbers are in the merge list (3.1) |
| 1.6 Numbers used as proof | done | `docs/seo/CLAIMS.md`. "72 ms" and "under 0.4 s" replaced by what the sample benchmark test supports. Two claims need a person |

How the database posts are changed: nothing here writes to the database. `node scripts/seo/postFixes.mjs` is a dry run. `--write-sql` writes `docs/seo/out/post-fixes.up.sql` (21 posts) and `post-fixes.down.sql`, which restores each post from the backup. A person reviews and runs them in the Supabase SQL editor; rules are tested in `tests/unit/seo-post-fixes.test.ts`.

## Phase 2: technical fixes and structured data
Not started.

## Phase 3: clean up the blog
Not started.

## Phase 4: trust and product pages
Not started.

## Phase 5: new content
Not started.

## Phase 6: llms.txt and internal links
Not started.

## Phase 7: checks that stop this happening again
Not started.

## Phase 8: measurement
Not started.
