import { describe, expect, it } from "vitest";
import { DEFAULT_SECONDS_PER_LINE, valueFrom } from "@/lib/practice/value";

describe("the value of a month", () => {
  it("on the demo pack: 32 bank lines, 4 set aside, 26 matched, 3 decisions", () => {
    const v = valueFrom({ bankLines: 32, autoMatched: 26, manualMatched: 0, setAside: 4, decisionsLeft: 3 });
    expect(v.workLines).toBe(28);
    expect(v.autoPct).toBe(92.9); // 26 of 28
    expect(v.handledByFynHelp).toBe(30);
    expect(v.hoursSaved).toBe(0.4); // 30 lines x 45 s = 22.5 minutes
    expect(v.sentence).toContain("92.9% of 28 bank lines matched automatically (26)");
    expect(v.sentence).toContain("3 decisions left");
    expect(v.sentence).toContain(`assuming ${DEFAULT_SECONDS_PER_LINE} seconds a line`);
  });
  it("says so when there is nothing to measure instead of inventing a percentage", () => {
    const v = valueFrom({ bankLines: 0, autoMatched: 0, manualMatched: 0, setAside: 0, decisionsLeft: 0 });
    expect(v.autoPct).toBeNull();
    expect(v.hoursSaved).toBe(0);
    expect(v.sentence).toBe("No bank lines in this month yet.");
  });
  it("uses the firm's own seconds per line, and never exceeds 100 percent", () => {
    const v = valueFrom({ bankLines: 100, autoMatched: 100, manualMatched: 0, setAside: 0, decisionsLeft: 0, secondsPerLine: 90 });
    expect(v.autoPct).toBe(100);
    expect(v.hoursSaved).toBe(2.5);
    expect(valueFrom({ bankLines: 10, autoMatched: 12, manualMatched: 0, setAside: 0, decisionsLeft: 0 }).autoPct).toBe(100);
  });
  it("a month where a person did the matching shows a low automatic share, honestly", () => {
    const v = valueFrom({ bankLines: 50, autoMatched: 5, manualMatched: 40, setAside: 0, decisionsLeft: 5 });
    expect(v.autoPct).toBe(10);
    expect(v.manualMatched).toBe(40);
  });
});

import { closeLine, closeTimingFrom } from "@/lib/practice/value";

describe("time from the first upload to Bank and Books Closed", () => {
  it("is the median over closed client-months, counting the open ones separately (a hand count)", () => {
    // 2.5 days and 1 day closed; one still open. Median of 1 and 2.5 is 1.75, shown as 1.8.
    const t = closeTimingFrom([
      { opened: "2026-10-01T09:00:00Z", closed: "2026-10-03T21:00:00Z" },
      { opened: "2026-10-01T09:00:00Z", closed: "2026-10-02T09:00:00Z" },
      { opened: "2026-10-04T09:00:00Z", closed: null },
    ]);
    expect(t).toEqual({ closed: 2, total: 3, days: 1.8 });
  });
  it("ignores a month with no upload and a close that is dated before the open", () => {
    expect(closeTimingFrom([{ opened: null, closed: "2026-10-03T00:00:00Z" }, { opened: "2026-10-05T00:00:00Z", closed: "2026-10-03T00:00:00Z" }])).toEqual({ closed: 0, total: 1, days: null });
  });
  it("says it plainly, and says so when nothing has closed", () => {
    expect(closeLine({ closed: 1, total: 1, days: 2.5 }, "client")).toBe("Bank and Books Closed 2.5 days after the first upload.");
    expect(closeLine({ closed: 2, total: 3, days: 1.8 }, "firm")).toBe("Bank and Books Closed a median 1.8 days after the first upload (2 of 3 client-months closed).");
    expect(closeLine({ closed: 1, total: 1, days: 0.25 }, "client")).toBe("Bank and Books Closed 6 hours after the first upload.");
    expect(closeLine({ closed: 0, total: 2, days: null }, "firm")).toBe("Not closed yet (2 client-months open).");
    expect(closeLine(null, "firm")).toBe("No month to time yet.");
  });
});
