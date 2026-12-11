import { afterEach, describe, expect, it } from "vitest";
import { tallyPostingEnabled } from "@/lib/practice/posting";

describe("posting to Tally is off by default", () => {
  afterEach(() => { delete process.env["PRACTICE_TALLY_POSTING"]; });
  it("is off unless a deployment turns it on", () => {
    expect(tallyPostingEnabled()).toBe(false);
    process.env["PRACTICE_TALLY_POSTING"] = "1";
    expect(tallyPostingEnabled()).toBe(false);
    process.env["PRACTICE_TALLY_POSTING"] = "on";
    expect(tallyPostingEnabled()).toBe(true);
  });
  it("refuses an approval and hands the connector nothing while off", async () => {
    const { approvePosting, claimPostings } = await import("@/lib/practice/tallyPosting.server");
    await expect(approvePosting({} as never, { firmId: "f", role: "owner", userId: "u" } as never, { txnId: "t", partyLedger: "p", bankLedger: "b" })).rejects.toThrow(/switched off/);
    expect(await claimPostings({} as never, { id: "c" } as never)).toEqual([]);
  });
});

describe("posting can be turned on for one firm", () => {
  afterEach(() => { delete process.env["PRACTICE_TALLY_POSTING"]; delete process.env["PRACTICE_TALLY_POSTING_FIRMS"]; });
  it("allows only the firms listed, and stays off for a call that names no firm", () => {
    process.env["PRACTICE_TALLY_POSTING_FIRMS"] = " 11111111-1111-1111-1111-111111111111 ,22222222-2222-2222-2222-222222222222";
    expect(tallyPostingEnabled("11111111-1111-1111-1111-111111111111")).toBe(true);
    expect(tallyPostingEnabled("22222222-2222-2222-2222-222222222222")).toBe(true);
    expect(tallyPostingEnabled("33333333-3333-3333-3333-333333333333")).toBe(false);
    expect(tallyPostingEnabled()).toBe(false);
    expect(tallyPostingEnabled(null)).toBe(false);
  });
  it("the global switch still turns it on for everyone", () => {
    process.env["PRACTICE_TALLY_POSTING"] = "on";
    expect(tallyPostingEnabled("any-firm")).toBe(true);
    expect(tallyPostingEnabled()).toBe(true);
  });
});
