import { describe, expect, it } from "vitest";
import { dedupeKey, dedupeKeysInOrder } from "@/lib/practice/core";

const line = (balance: number | null) => ({ date: "2025-07-25", direction: "out" as const, amount: 15430, reference: null, description: "UPI-DR-1234567890-SOME PAYEE", balance });
const ctx = { business_id: "b1", side: "bank" as const };

describe("a genuine repeat line keeps its own key (D-004)", () => {
  it("two equal debits on one day with different balances get two keys; the first keeps the plain key", () => {
    const [a, b] = dedupeKeysInOrder([line(149632.31), line(134202.31)], ctx);
    expect(a).toBe(dedupeKey({ ...ctx, ...line(0), reference: null }));
    expect(b).toBe(`${a}~13420231`);
  });
  it("the second repeat still has its suffix when the first line is not among the lines being stored", () => {
    // A re-read skips the first line (already stored); the keys were worked out over the whole file, so the repeat does not take the plain key.
    const all = dedupeKeysInOrder([line(149632.31), line(134202.31)], ctx);
    const afterSkip = all.slice(1);
    expect(afterSkip[0]).not.toBe(all[0]);
    expect(afterSkip[0]).toContain("~");
  });
  it("lines with no running balance (a Day Book) keep the plain key, as before", () => {
    const [a, b] = dedupeKeysInOrder([line(null), line(null)], ctx);
    expect(a).toBe(b);
  });
  it("three repeats with three balances get three keys", () => {
    const keys = dedupeKeysInOrder([line(300), line(200), line(100)], ctx);
    expect(new Set(keys).size).toBe(3);
  });
});

describe("re-read keeps a second identical-looking line (D-004, real KVB 23-01-2026)", () => {
  it("one stored debit cancels one candidate, the other is new", async () => {
    const { takeStoredLine } = await import("@/lib/practice/core");
    const key = "2026-01-23|out|1543000|22496861";
    const stored = new Map([[key, 1]]);
    expect(takeStoredLine(stored, key)).toBe(true);
    expect(takeStoredLine(stored, key)).toBe(false);
    expect(takeStoredLine(stored, null)).toBe(false);
  });
});
