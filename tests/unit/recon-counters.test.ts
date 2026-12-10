import { describe, expect, it } from "vitest";
import { reconCounters } from "@/v2/lib/reconCounts";

const rows = (...s: string[]) => s.map((matchStatus) => ({ matchStatus }));

describe("recon counters never contradict each other", () => {
  it("adds up: matched + set aside + left = total, on each side", () => {
    const c = reconCounters(rows("matched", "matched", "ignored", "unmatched", "exception"), rows("matched", "exception", "unmatched"), 2);
    for (const s of [c.bank, c.books]) expect(s.matched + s.setAside + s.left).toBe(s.total);
    expect(c.left).toBe(c.bank.left + c.books.left);
  });
  it("a month whose lines are marked Exception but whose queue is empty says so, not '0 open exceptions'", () => {
    const c = reconCounters(rows(...Array(338).fill("exception")), [], 0);
    expect(c.unlisted).toBe(338);
    expect(c.sentence).toMatch(/338 lines are marked Exception but none is listed/);
    expect(c.sentence).toMatch(/Run recon/);
  });
  it("explains the relation between lines left and queue rows", () => {
    const c = reconCounters(rows(...Array(146).fill("exception")), rows(...Array(109).fill("unmatched")), 146);
    expect(c.sentence).toMatch(/146 bank lines and 109 book entries are not matched yet/);
    expect(c.sentence).toMatch(/146 open exceptions are in the queue/);
    expect(c.unlisted).toBe(0);
  });
  it("says everything is done when it is", () => {
    expect(reconCounters(rows("matched", "ignored"), rows("matched"), 0).sentence).toMatch(/matched or explained/);
  });
});
