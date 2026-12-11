import { describe, expect, it } from "vitest";
import { firmAttributionColumns } from "@/lib/sales/firmAttribution";
import { creditFor } from "@/lib/sales/credit";

describe("a firm created from a tagged visit", () => {
  const lead = { first: { utm_source: "whatsapp", utm_medium: "call-followup", utm_campaign: "signups-dec26", utm_content: "vaibhav", landing: "/samples", ts: 1_000 }, last: { utm_source: "whatsapp", utm_medium: "call-followup", utm_campaign: "signups-dec26", utm_content: "vaibhav", landing: "/samples", ts: 2_000 } };
  const attribution = { channel: "referral", source: "WhatsApp", medium: "Call-Followup", campaign: "Signups-Dec26", content: "Vaibhav ", landing: "/samples" };
  it("writes both copies, in one update, and they name the same person", () => {
    const cols = firmAttributionColumns({ attribution, lead });
    expect(cols["lead_attribution"]).toEqual(lead);
    expect(cols).toMatchObject({ signup_channel: "referral", signup_source: "whatsapp", signup_medium: "call-followup", signup_campaign: "signups-dec26", signup_content: "vaibhav" });
    const credit = creditFor({ signupAt: 3_000, lead: cols["lead_attribution"] as never, knownHandles: new Set(["vaibhav"]) });
    expect(credit.handle).toBe(cols["signup_content"]);
  });
  it("an untagged visit writes the channel copy only, and nothing is credited", () => {
    const cols = firmAttributionColumns({ attribution: { channel: "direct" }, lead: { first: {}, last: {} } });
    expect(cols).not.toHaveProperty("lead_attribution");
    expect(cols["signup_channel"]).toBe("direct");
  });
  it("the helped-by answer is kept only for an active rep", () => {
    expect(firmAttributionColumns({ helpedBy: "Sanvi", activeHandles: new Set(["sanvi"]) })["signup_helped_by"]).toBe("sanvi");
    expect(firmAttributionColumns({ helpedBy: "someone", activeHandles: new Set(["sanvi"]) })).not.toHaveProperty("signup_helped_by");
    expect(firmAttributionColumns({ helpedBy: "sanvi" })).not.toHaveProperty("signup_helped_by");
  });
});
