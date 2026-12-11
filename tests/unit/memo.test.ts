import { describe, expect, it } from "vitest";
import { clearMemo, memoAsync } from "@/lib/practice/memo.server";

describe("server memo", () => {
  it("builds once for the same key and again for a new one", async () => {
    clearMemo();
    let n = 0;
    const build = async () => ++n;
    expect(await memoAsync("a", 1000, build)).toBe(1);
    expect(await memoAsync("a", 1000, build)).toBe(1);
    expect(await memoAsync("b", 1000, build)).toBe(2);
  });
  it("does not keep a failed build, and expires", async () => {
    clearMemo();
    await expect(memoAsync("x", 1000, async () => { throw new Error("no"); })).rejects.toThrow();
    expect(await memoAsync("x", 1000, async () => 5)).toBe(5);
    expect(await memoAsync("y", -1, async () => 1)).toBe(1);
    expect(await memoAsync("y", -1, async () => 2)).toBe(2);
  });
});
