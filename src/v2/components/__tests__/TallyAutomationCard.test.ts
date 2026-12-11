import { describe, expect, it } from "vitest";
import { tallyCardState } from "../TallyAutomationCard";

describe("Tally automation card state", () => {
  it("loads, then follows where the firm stands", () => {
    expect(tallyCardState(null)).toBe("loading");
    expect(tallyCardState({ connected: false, postingOn: true, wrote: false })).toBe("connect");
    expect(tallyCardState({ connected: true, postingOn: true, wrote: false })).toBe("enable");
    expect(tallyCardState({ connected: true, postingOn: true, wrote: true })).toBe("live");
  });
  it("never invites a firm to set up posting that the server has switched off", () => {
    expect(tallyCardState({ connected: true, postingOn: false, wrote: true })).toBe("unavailable");
  });
});
