import { describe, expect, it } from "vitest";
import { decideResult, MAX_AUTO_RETRIES, nextAttemptAt, RETRY_DELAY_MINUTES } from "@/lib/practice/tallyRetry";

const R = (o: Record<string, number> = {}, extra = "") => {
  const c = { CREATED: 0, ALTERED: 0, COMBINED: 0, IGNORED: 0, ERRORS: 0, CANCELLED: 0, ...o };
  return `<RESPONSE>${Object.entries(c).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}${extra}</RESPONSE>`;
};

describe("when an entry may be tried again", () => {
  it("a clean creation that reads back is posted", () => {
    expect(decideResult({ reply: R({ CREATED: 1 }), phase: "reply", verified: true, verifyNote: "Receipt 1,000.00", attempts: 1 })).toMatchObject({ kind: "posted" });
  });

  it("a creation whose read-back does not match is held for a person, never posted and never retried", () => {
    const d = decideResult({ reply: R({ CREATED: 1 }), phase: "reply", verified: false, verifyNote: "amount differs", attempts: 1 });
    expect(d.kind).toBe("held");
    if (d.kind === "held") expect(d.why).toMatch(/did not confirm it: amount differs/);
  });

  it("Tally answering 200 with a line error is a refusal that is never retried", () => {
    const d = decideResult({ reply: R({ ERRORS: 1 }, "<LINEERROR>Ledger does not exist</LINEERROR>"), phase: "reply", attempts: 1 });
    expect(d).toEqual({ kind: "dead", why: "Ledger does not exist" });
  });

  it("an entry the connector refused before sending is never retried", () => {
    expect(decideResult({ phase: "refused", error: "The entry names a different company.", attempts: 1 })).toEqual({ kind: "dead", why: "The entry names a different company." });
  });

  it("a request that never reached Tally is retried with growing waits, and then given up on", () => {
    const seen = [1, 2, 3, 4].map((attempts) => decideResult({ phase: "not_sent", error: "Tally is not reachable.", attempts }));
    expect(seen.slice(0, 3).map((d) => d.kind)).toEqual(["requeue", "requeue", "requeue"]);
    expect(seen.slice(0, 3).map((d) => (d.kind === "requeue" ? d.delayMinutes : 0))).toEqual([...RETRY_DELAY_MINUTES]);
    expect(seen[3]!.kind).toBe("dead");
    expect(MAX_AUTO_RETRIES).toBe(3);
    const last = seen[3]!;
    if (last.kind === "dead") expect(last.why).toMatch(/tried 4 times/);
  });

  it("no answer plus a read-back that finds nothing in Tally is retried, because Tally is proven not to hold it", () => {
    const d = decideResult({ phase: "no_reply", error: "timeout", lookup: "absent", attempts: 1 });
    expect(d).toMatchObject({ kind: "requeue", retry: 1, delayMinutes: 2 });
  });

  it("no answer plus nothing known about the voucher is held: it may be in Tally, so it is never retried", () => {
    for (const lookup of [undefined, "unknown" as const]) {
      const d = decideResult({ phase: "no_reply", error: "timeout", lookup, attempts: 1 });
      expect(d.kind).toBe("held");
      if (d.kind === "held") expect(d.why).toMatch(/may or may not have been created/);
    }
  });

  it("no answer but the voucher is found and matches: posted by its id, without a second write", () => {
    expect(decideResult({ phase: "no_reply", error: "timeout", lookup: "present", verified: true, verifyNote: "found by id", attempts: 2 })).toMatchObject({ kind: "posted" });
    // found but not matching is not enough
    expect(decideResult({ phase: "no_reply", error: "timeout", lookup: "present", verified: false, attempts: 2 }).kind).toBe("held");
  });

  it("two vouchers with the same id are a possible duplicate and wait for a person", () => {
    expect(decideResult({ phase: "no_reply", lookup: "duplicate", attempts: 1 }).kind).toBe("held");
  });

  it("an answer that says altered, combined or ignored is posted only if the voucher is found by id and matches", () => {
    const altered = R({ ALTERED: 1 });
    expect(decideResult({ reply: altered, phase: "reply", lookup: "present", verified: true, attempts: 1 }).kind).toBe("posted");
    const held = decideResult({ reply: altered, phase: "reply", attempts: 1 });
    expect(held.kind).toBe("held");
    if (held.kind === "held") expect(held.why).toMatch(/Check Tally/);
    expect(decideResult({ reply: R({ IGNORED: 1 }), phase: "reply", lookup: "absent", attempts: 1 }).kind).toBe("held");
  });

  it("an answer that is not a Tally reply is treated like no answer", () => {
    expect(decideResult({ reply: "<html>502</html>", phase: "reply", lookup: "absent", attempts: 1 }).kind).toBe("requeue");
    expect(decideResult({ reply: "<html>502</html>", phase: "reply", attempts: 1 }).kind).toBe("held");
  });

  it("an older connector that sends no phase and no lookup is never retried", () => {
    expect(decideResult({ error: "connect ECONNREFUSED", attempts: 1 }).kind).toBe("held");
    expect(decideResult({ reply: "", attempts: 1 }).kind).toBe("held");
  });

  it("works out when the next attempt may run", () => {
    expect(nextAttemptAt(10, new Date("2026-12-05T10:00:00.000Z"))).toBe("2026-12-05T10:10:00.000Z");
  });
});
