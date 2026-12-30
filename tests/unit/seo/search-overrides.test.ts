import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SEARCH_OVERRIDES } from "@/content/blog/searchOverrides";
import { STATIC_POSTS } from "@/content/blog";
import { RECON_FAQS } from "@/content/faqs";
import { SAME_AS, seo } from "@/lib/seo";
import { compressForWeb } from "@/lib/blogImageUpload";

describe("search overrides for stored posts", () => {
  it("keeps titles and descriptions within what search results show", () => {
    for (const [slug, o] of Object.entries(SEARCH_OVERRIDES)) {
      if (o.title) expect(o.title.length, slug).toBeLessThanOrEqual(60);
      if (o.description) {
        expect(o.description.length, slug).toBeGreaterThanOrEqual(110);
        expect(o.description.length, slug).toBeLessThanOrEqual(158);
      }
    }
  });

  it("points duplicates only at an article that exists and is not itself a duplicate", () => {
    const own = new Set(STATIC_POSTS.map((p) => p.slug));
    for (const [slug, o] of Object.entries(SEARCH_OVERRIDES)) {
      if (!o.mainSlug) continue;
      expect(own.has(o.mainSlug), slug).toBe(true);
      expect(SEARCH_OVERRIDES[o.mainSlug]?.mainSlug).toBeUndefined();
    }
  });

  it("sends the canonical to the main version but leaves other pages on their own", () => {
    const dup = seo({
      title: "x",
      description: "d",
      path: "/blog/a",
      canonicalPath: "/blog/b",
    });
    expect(dup.links).toEqual([
      { rel: "canonical", href: "https://www.fynhelp.com/blog/b" },
    ]);
    expect(
      seo({ title: "x", description: "d", path: "/blog/a" }).links[0].href,
    ).toBe("https://www.fynhelp.com/blog/a");
  });
});

describe("entity and first paint", () => {
  it("lists official profiles as absolute https links", () => {
    expect(SAME_AS.length).toBeGreaterThan(0);
    for (const u of SAME_AS) expect(u).toMatch(/^https:\/\//);
  });

  it("answers the Tally question on the reconciliation page", () => {
    expect(
      RECON_FAQS.some(([q, a]) => /tally/i.test(q) && /^Yes\./.test(a)),
    ).toBe(true);
  });

  it("never blocks first paint on web fonts, or hides the hero until JavaScript runs", () => {
    expect(readFileSync("src/routes/__root.tsx", "utf8")).not.toMatch(
      /rel: "stylesheet", href: CORE_FONTS/,
    );
    expect(readFileSync("src/pages/HomePage.tsx", "utf8")).toMatch(
      /<Reveal shown>/,
    );
    expect(readFileSync("src/components/site/SiteShell.tsx", "utf8")).toMatch(
      /<Reveal shown>/,
    );
  });

  it("uploads vectors and animations unchanged", async () => {
    const svg = new File(["<svg/>"], "a.svg", { type: "image/svg+xml" });
    expect(await compressForWeb(svg)).toBe(svg);
  });
});
