import { describe, expect, it } from "vitest";
import { bankReconState } from "@/v2/lib/release";

describe("bank reconciliation release state", () => {
  it("is a preview unless a release says otherwise", () => {
    expect(bankReconState(undefined)).toBe("preview");
    expect(bankReconState("")).toBe("preview");
    expect(bankReconState("maybe")).toBe("preview");
  });
  it("can be released or hidden", () => {
    expect(bankReconState("on")).toBe("on");
    expect(bankReconState("OFF")).toBe("off");
  });
});
