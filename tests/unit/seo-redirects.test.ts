// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GONE_PATHS, MERGED_POSTS, POST_REDIRECTS, RENAMED_POSTS, legacyResponse } from "@/lib/redirects";
import { STATIC_POSTS } from "@/content/blog";

const dbPosts = JSON.parse(readFileSync("docs/seo/backup/blog_posts.2026-12-30.json", "utf8")) as { slug: string; status: string }[];
const dbSlugs = dbPosts.map((p) => p.slug);
const live = new Set<string>([
  ...dbSlugs.filter((s) => !(s in MERGED_POSTS) && !(s in RENAMED_POSTS)),
  ...Object.values(RENAMED_POSTS),
  ...STATIC_POSTS.map((p) => p.slug),
]);
const req = (path: string, method = "GET") => new Request(`https://www.fynhelp.com${path}`, { method });

describe("blog redirects", () => {
  it("send every old address once, to a page that exists", () => {
    for (const [from, to] of Object.entries({ ...MERGED_POSTS, ...RENAMED_POSTS })) {
      expect(live.has(to), `${from} -> ${to} must exist after the structure SQL`).toBe(true);
      expect(to in MERGED_POSTS || to in RENAMED_POSTS, `${from} -> ${to} is a chain`).toBe(false);
      expect(from).not.toBe(to);
    }
  });
  it("cover all 12 merges and 8 renames of the plan", () => {
    expect(Object.keys(MERGED_POSTS)).toHaveLength(12);
    expect(Object.keys(RENAMED_POSTS)).toHaveLength(8);
  });
  it("only ever redirect addresses that a post has moved away from", () => {
    for (const from of [...Object.keys(MERGED_POSTS), ...Object.keys(RENAMED_POSTS)]) expect(dbSlugs).toContain(from);
  });
  it("keep new slugs readable: lowercase words, hyphens, at most 70 characters", () => {
    for (const to of Object.values(RENAMED_POSTS)) {
      expect(to).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(to.length).toBeLessThanOrEqual(70);
    }
  });
  it("answers 301 with the new address and keeps the query", () => {
    const r = legacyResponse(req("/blog/5reasonsbankreconciliationtakeslongerthanexpected?utm_source=x"))!;
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toBe("/blog/bank-reconciliation-automation-ca-firms-india?utm_source=x");
    expect(legacyResponse(req("/blog/5reasonsbankreconciliationtakeslongerthanexpected/"))!.status).toBe(301);
    expect(POST_REDIRECTS["/blog/zohobooksstatementreconciliationsoftware"]).toBe("/blog/zoho-books-bank-statement-reconciliation");
  });
  it("answers 410 for pages with no replacement, and leaves everything else alone", () => {
    for (const p of GONE_PATHS) {
      expect(legacyResponse(req(p))!.status).toBe(410);
      // A removed address may still be the slug of an unpublished draft, but never of a post that is, or is about to be, live.
      const post = dbPosts.find((x) => x.slug === p.replace("/blog/", ""));
      expect(post === undefined || post.status === "draft").toBe(true);
    }
    expect(legacyResponse(req("/blog/month-end-close-checklist-ca-firms"))).toBeNull();
    expect(legacyResponse(req("/pricing"))).toBeNull();
    expect(legacyResponse(req("/blog/zohobooksstatementreconciliationsoftware", "POST"))).toBeNull();
  });
});
