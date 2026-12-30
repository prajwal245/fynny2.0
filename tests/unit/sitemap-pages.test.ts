import { describe, expect, it } from "vitest";
import { INDEXABLE_PAGES } from "@/lib/sitemap.server";

describe("sitemap pages", () => {
  it("lists each page once, with a real date, and none of the keys Google ignores", () => {
    const paths = INDEXABLE_PAGES.map((p) => p.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const p of INDEXABLE_PAGES) {
      expect(p).not.toHaveProperty("priority");
      expect(p).not.toHaveProperty("changefreq");
      if (p.lastmod !== null) expect(p.lastmod).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
  it("keeps /enterprise out (noindex) and /use-cases out (it redirects to /pipeline)", () => {
    const paths = INDEXABLE_PAGES.map((p) => p.path);
    expect(paths).not.toContain("/enterprise");
    expect(paths).not.toContain("/use-cases");
    expect(paths).toContain("/pipeline");
  });
});
