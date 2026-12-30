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
Not started.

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
