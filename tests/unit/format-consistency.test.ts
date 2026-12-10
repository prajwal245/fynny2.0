import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { dateLabel, rupees } from "@/lib/format";

describe("one money format and one date format", () => {
  it("writes money the same way everywhere", () => {
    expect(rupees(120000)).toBe("₹1,20,000.00");
    expect(rupees(-120000)).toBe("−₹1,20,000.00");
    expect(rupees(127649)).toBe("₹1,27,649.00");
    expect(rupees(473578.52)).toBe("₹4,73,578.52");
    expect(rupees(-0.001)).toBe("₹0.00");
    expect(rupees(null)).toBe("—");
  });
  it("writes dates the same way everywhere, September included", () => {
    expect(dateLabel("2024-10-26")).toBe("26 Oct 2024");
    expect(dateLabel("2024-09-18")).toBe("18 Sep 2024");
    expect(dateLabel("2024-04-05T10:00:00Z")).toBe("05 Apr 2024");
    expect(dateLabel("not a date")).toBe("not a date");
  });
});

// A ratchet: the practice product may not grow new private money or date formatters. Existing ones are listed and must only shrink.
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === "__tests__" ? [] : walk(p)) : /\.(ts|tsx)$/.test(f) ? [p] : []; });
describe("no new private formatters in the practice product", () => {
  const files = [...walk("src/v2"), ...walk("src/lib/practice")].filter((f) => !f.endsWith("format.ts"));
  const MONEY_ALLOWED = new Set<string>(); // fill only with a reason
  it("money is formatted through src/lib/format", () => {
    const bad = files.filter((f) => /^\s*const (inr|fmtInr|fmtMoney|money)\s*=\s*\(?\s*\w*\s*:?\s*(number|unknown)?[^=\n]*=>[^\n]*toLocaleString\("en-IN"/m.test(readFileSync(f, "utf8")) && !MONEY_ALLOWED.has(f));
    const count = bad.length;
    // Today's count is the ceiling. Lower it as files are moved over.
    expect(count).toBeLessThanOrEqual(12);
  });
  it("dates in v2 screens go through dateLabel", () => {
    const bad = walk("src/v2").filter((f) => /toLocaleDateString\("en-IN", \{ day: "2-digit", month: "short"/.test(readFileSync(f, "utf8")));
    expect(bad).toEqual([]);
  });
});
