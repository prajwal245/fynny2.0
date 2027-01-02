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
| Task | Status | Files / notes |
| --- | --- | --- |
| 2.1 Organization JSON-LD | done, profiles unopened | Legal name, CIN, founding date and the three `sameAs` profiles in `src/lib/seo.ts` (read from `siteFacts`). **The three profile URLs could not be opened from this environment** (network allow-list); see NEEDS-INPUT.md |
| 2.2 BlogPosting JSON-LD | done | `articleLd`: a byline of "FynHelp Team" or empty is the Organization; a real name is a Person with optional URL and job title; optional `reviewedBy`; `speakable` kept because `data-speakable` is on the article page. Test: `tests/unit/seo-ld.test.ts` |
| 2.3 Broken share images | done in code, data fix pending | `cleanImageUrl` repairs or replaces any image address in og:image, twitter:image and JSON-LD. The two stored values with a tab (both on posts being merged or renamed) are cleared by `blog-structure.up.sql` |
| 2.4 Headings | done | Bold paragraph titles became h2 in 6 posts (rules, run via SQL). Footer column headings and the homepage feature titles no longer skip a level; pricing, accounting-firms and contact pages fixed; a space is added before every line break inside a heading so text no longer runs together ("keeps your") |
| 2.5 FAQ component | done | `src/components/site/Faq.tsx`; agent pages use it with the same list in the FAQPage data. The home, pricing and accounting-firms pages already feed the visible list and the data from one array |
| 2.6 Titles and descriptions | done | `/agents/extract`, `/agents/recon`, `/for/accounting-firms`, `/pricing` descriptions cut to 160 characters or fewer; `seo:check` enforces it |
| 2.7 Sitemap and old URLs | done | Real `lastmod` dates, no `priority` or `changefreq`. `/use-cases` stays out because it 301s to `/pipeline` (the plan said to add it). `src/lib/redirects.ts` redirects the 20 moved posts (301) and returns 410 for three removed pages, in the server entry. `/signup` is a real page and `/waitlist` still opens the demo calendar: left, see NEEDS-INPUT.md. The `?amp=` URL already canonicalises to the clean page (canonical is built from the path only) |
| 2.8 Images and speed | partial | No `<img>` without `alt` in the code or in the server-rendered HTML of 25 pages; the 7 images the audit saw are not in the page source. **Lighthouse was not run** (no browser tooling for it here); log in NEEDS-INPUT.md |

Checked in the server-rendered HTML (task 0.2): `/`, `/pricing`, `/security`, `/agents/recon`, `/blog` return the main text, title, canonical, JSON-LD and one h1 in the first response, before any script runs.

## Phase 3: clean up the blog
| Task | Status | Files / notes |
| --- | --- | --- |
| 3.1 Merge and redirect (12) | done in code and SQL, **not run** | `src/lib/blogRedirects.json` (the list), `src/lib/redirects.ts` (301 in the server entry), `docs/seo/out/blog-structure.up.sql` archives the 12 merged posts (nothing deleted), `.down.sql` restores them. Internal links in posts are rewritten to the new addresses by the post-fix tool. The "Why bank reconciliation takes so long" section is added to the merged guide. Other unique sections in merged posts still need a person (NEEDS-INPUT.md) |
| 3.2 Rename and redirect (8) | done in code and SQL, **not run** | same files; the SQL changes each slug by post id. Slug rule: lowercase words, hyphens, at most 70 characters, checked in `tests/unit/seo-redirects.test.ts`. The blog admin does not yet enforce it |
| 3.3 Posts with impressions | partial | Done: downloadable `.xlsx` for the MIS post and the bank reconciliation statement post (`public/templates/`, built by `scripts/seo/makeTemplates.py`, totals checked in LibreOffice); the 2A-vs-2B table and the cause/see/fix table already existed; correct prices, claims and the Suvit rename on the bank reconciliation software post. **Not done:** rewrite of the Zoho Books post, the competitor price recheck with dates (no access to the vendors' sites), the traced-MIS walkthrough, the copyable checklist |
| 3.4 Post template | partial | Comparison posts show a disclosure line. The page already shows published and updated dates and one h1 and a short answer. **Not done:** author and reviewer names (none supplied), a Sources list on tax posts (needs a CA) |

Before the redirects ship: run `docs/seo/out/post-fixes.up.sql` and `docs/seo/out/blog-structure.up.sql` (in that order or either order: both address posts by id) in the Supabase SQL editor, then deploy. Deploying first would redirect visitors of a renamed post to a page that does not exist yet.

## Phase 4: trust and product pages
| Task | Status | Files / notes |
| --- | --- | --- |
| 4.1 Security: "Is FynHelp safe to use?" | done | `#is-fynhelp-safe` on `/security` (entity, CIN, newness, certifications, first steps) and four FAQs with FAQPage data (`SAFETY_FAQS`) |
| 4.2 About and contact | partial | CIN, Bengaluru and the launch month on About. **The registered office stays on the legal pages only** because a repo rule and test require it; see NEEDS-INPUT.md. The People component was not built (no names supplied) |
| 4.3 Product pages | done | `src/content/agentDetails.ts` and `AgentPage`: what it does, what a person decides, what it does not do, and 3 to 4 buyer questions per module with FAQPage data. **Not done:** `/ca-firms` questions. Verified in code: clients upload without logging in (`/u/$token`); WhatsApp reminders are on every plan in `plans.ts` (the plan's "Firm and above" is not what the code says) |
| 4.4 Positioning | done | The homepage pill now says "Month-end close software for CA and accounting firms in India" in real text above the unchanged h1 |
| 4.5 Case study template | done | `docs/seo/templates/case-study-template.md`, empty |

## Phase 5: new content
| Item | Status | Where |
| --- | --- | --- |
| Posts 1 to 8 as unpublished drafts | partial | `docs/seo/drafts/01` to `08`. Posts 1, 2, 3 have the structure and FynHelp's own column filled from the code, and every competitor cell marked `[VERIFY]` (vendor sites could not be read). Post 4 is drafted, with a downloadable register (`public/templates/closing-entries-register-template.xlsx`, checked in LibreOffice). Post 8 is drafted with `[VERIFY]` marks for TallyPrime menu paths. **Posts 5, 6 and 7 are not written**: only their structure, the facts the plan gives, and the places a CA must fill from the official source, because tax facts cannot be confirmed from this repo |
| Outlines 9 to 25 | done | `docs/seo/outlines.md`; topics 15, 22 and 25 outline the method only |
| How to publish | | Paste each draft into the blog admin as a draft; none is in the database |

## Phase 6: llms.txt and internal links
| Task | Status | Notes |
| --- | --- | --- |
| 6.1 llms.txt | done | Company, data location, what FynHelp does not do, the settled GST wording, and both templates. Kept in line with `siteFacts` by `tests/unit/seo-llms.test.ts`. Written by hand, not generated. No comparison pages exist yet to add |
| 6.2 Internal links | partial | Agent pages now carry module FAQs; the Excel templates are linked from their posts. A full product-page-to-guide link pass was not done |
| 6.3 Footer Compare group | done | Published pages only; add Suvit alternatives when it is published |
| 6.4 IndexNow | not done | The OpenSEO connector has an IndexNow submit tool; it was not run. Submit changed URLs after deployment |

## Phase 7: checks that stop this happening again
`npm run seo:check` (`scripts/seo/check.mjs`) starts the site, reads the sitemap and checks title, description (160), canonical, one h1, unique titles and descriptions, heading order, JSON-LD, FAQ text on the page, image address whitespace, banned claims and old prices, sitemap URLs (200, indexable) and internal links that redirect or break. Run against the site as it stands today it reports only database-content findings (the old blog text and links) that the two SQL files fix. `.github/workflows/seo-check.yml` runs it on pull requests, non-blocking until the SQL has been run. Not covered: a price check against `siteFacts` beyond the old prices, and redirect chains (the unit test covers the 20 redirects).

## Phase 8: measurement
| Task | Status | Notes |
| --- | --- | --- |
| 8.1 AI-search channel | done | New first-touch channel `ai-search` for chatgpt.com, chat.openai.com, perplexity.ai, claude.ai, gemini.google.com, copilot.microsoft.com and `utm_source` values naming them (`src/lib/attribution.ts`, tests). It follows the existing consent behaviour. Reports that list channels in the admin were not changed (none enumerates them) |
| 8.2 Prompt log | done | `docs/seo/prompts.csv`, 25 questions with the 30 Dec ChatGPT results |
