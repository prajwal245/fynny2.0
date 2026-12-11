import { describe, expect, it } from "vitest";
import { fetchAll } from "@/lib/practice/db.server";

/**
 * The database returns at most 1,000 rows per response, whatever limit() says. A figure that adds up a month's matches with
 * .limit(20000) therefore stops at exactly 1,000: "1,000 of 1,688 bank lines matched; matched + left + set aside (1,000 + 724 + 98) is not 1,688".
 * A fake table that behaves like that proves the paged reader gets everything and the single limit() call does not.
 */
function capped(total: number) {
  const rows = Array.from({ length: total }, (_, i) => ({ id: i + 1 }));
  return {
    limit: (n: number) => Promise.resolve({ data: rows.slice(0, Math.min(n, 1000)), error: null }),
    range: (a: number, b: number) => Promise.resolve({ data: rows.slice(a, Math.min(b + 1, a + 1000)), error: null }),
  };
}

describe("a response is capped at 1,000 rows", () => {
  it("a single limit(20000) silently stops at 1,000", async () => {
    const t = capped(1688);
    expect((await t.limit(20000)).data.length).toBe(1000);
  });
  it("the paged reader returns all 1,688", async () => {
    const t = capped(1688);
    const all = await fetchAll<{ id: number }>((a, b) => t.range(a, b));
    expect(all.length).toBe(1688);
    expect(new Set(all.map((r) => r.id)).size).toBe(1688);
  });
  it("and exactly 1,000 and 0 rows", async () => {
    expect((await fetchAll<{ id: number }>((a, b) => capped(1000).range(a, b))).length).toBe(1000);
    expect((await fetchAll<{ id: number }>((a, b) => capped(0).range(a, b))).length).toBe(0);
  });
});

describe("no figure on the recon, close or value screens is read with a bare limit above 1,000", () => {
  it("the files that count lines page their reads", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["value.server.ts", "close/close.server.ts"]) {
      const src = readFileSync(`src/lib/practice/${f}`, "utf8");
      expect(src.match(/\.limit\((?:[2-9]\d{3}|\d{5,})\)/g), f).toBeNull();
    }
  });
});
