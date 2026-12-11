import { describe, expect, it } from "vitest";
import { creditFor, creditedTouch, istDay, istWeek, repHandleOf, workingDays, type LeadAttr } from "../credit";

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-15T10:00:00Z");
const known = new Set(["vaibhav", "sanvi", "samiksha", "neil", "tarun"]);
const touch = (content: string, medium = "call-followup", ts = T0 - DAY, campaign = "signups-dec26") => ({ utm_source: "whatsapp", utm_medium: medium, utm_campaign: campaign, utm_content: content, ts });
const base = { signupAt: T0, knownHandles: known };

describe("who gets the credit", () => {
  it("the last tagged click within 30 days", () => {
    const lead: LeadAttr = { first: touch("sanvi", "dm", T0 - 40 * DAY), last: touch("vaibhav") };
    const c = creditFor({ ...base, lead });
    expect(c).toMatchObject({ state: "credited", handle: "vaibhav", via: "last_click", medium: "call-followup", campaign: "signups-dec26" });
  });
  it("falls back to the first click when the last click is older than 30 days", () => {
    const lead: LeadAttr = { first: touch("sanvi", "dm", T0 - 60 * DAY), last: touch("vaibhav", "call-followup", T0 - 31 * DAY) };
    expect(creditFor({ ...base, lead })).toMatchObject({ handle: "sanvi", via: "first_click" });
  });
  it("falls back to the first click when the last click is untagged", () => {
    const lead: LeadAttr = { first: touch("neil", "direct", T0 - 3 * DAY), last: { landing: "/", ts: T0 - 1000 } };
    expect(creditFor({ ...base, lead })).toMatchObject({ handle: "neil", via: "first_click" });
  });
  it("the 30th day counts and the 31st does not", () => {
    expect(creditedTouch({ last: touch("vaibhav", "dm", T0 - 30 * DAY) }, T0).via).toBe("last_click");
    expect(creditedTouch({ last: touch("vaibhav", "dm", T0 - 30 * DAY - 1) }, T0).via).toBe("none");
  });
  it("a click with no time cannot be shown to be inside the window", () => {
    const last = { ...touch("vaibhav"), ts: undefined };
    expect(creditedTouch({ last }, T0).via).toBe("none");
    expect(creditedTouch({ last, first: touch("sanvi", "dm", T0 - 2 * DAY) }, T0)).toMatchObject({ via: "first_click" });
  });
  it("no tags at all is unattributed, never given to anyone", () => {
    expect(creditFor({ ...base, lead: null })).toMatchObject({ state: "unattributed", handle: null, via: "none" });
    expect(creditFor({ ...base, lead: { first: {}, last: {} } })).toMatchObject({ state: "unattributed" });
  });
  it("a group link counts for its owner", () => {
    expect(repHandleOf("vaibhav-group-2")).toBe("vaibhav");
    expect(creditFor({ ...base, lead: { last: touch("sanvi-group-3", "group") } })).toMatchObject({ handle: "sanvi", medium: "group" });
    expect(repHandleOf("Tarun")).toBe("tarun");
  });
  it("a typo on a personal-link medium is an unknown handle, shown raw", () => {
    const c = creditFor({ ...base, lead: { last: touch("vaibav") } });
    expect(c).toMatchObject({ state: "unknown_handle", handle: null, rawHandle: "vaibav" });
  });
  it("a marketing tag with no rep is unattributed, not an unknown handle", () => {
    const c = creditFor({ ...base, lead: { last: { utm_source: "meta", utm_medium: "paid_social", utm_campaign: "fh_trial_leads_nov26", utm_content: "reel_1", ts: T0 - DAY } } });
    expect(c.state).toBe("unattributed");
    expect(c.campaign).toBe("fh_trial_leads_nov26");
  });
  it("a tag with no utm_content is unattributed", () => {
    expect(creditFor({ ...base, lead: { last: { utm_source: "whatsapp", utm_medium: "direct", utm_campaign: "signups-dec26", ts: T0 - DAY } } }).state).toBe("unattributed");
  });
  it("a manager's correction wins and keeps the tags it overrode", () => {
    const lead: LeadAttr = { last: touch("vaibhav") };
    const c = creditFor({ ...base, lead, override: { handle: "Neil", reason: "Clicked on phone, signed up on laptop", by: "Tarun" } });
    expect(c).toMatchObject({ state: "credited", handle: "neil", via: "override", touch: lead.last });
    expect(c.override?.reason).toMatch(/laptop/);
  });
  it("the person's own answer is used only when the tags name nobody", () => {
    expect(creditFor({ ...base, lead: null, helpedBy: "samiksha" })).toMatchObject({ handle: "samiksha", via: "helped_by" });
    expect(creditFor({ ...base, lead: { last: touch("vaibhav") }, helpedBy: "samiksha" })).toMatchObject({ handle: "vaibhav", via: "last_click" });
    expect(creditFor({ ...base, lead: null, helpedBy: "nobody" }).state).toBe("unattributed");
  });
  it("an inactive rep's handle is not known, so it is shown as unknown rather than credited", () => {
    const c = creditFor({ ...base, knownHandles: new Set(["sanvi"]), lead: { last: touch("vaibhav") } });
    expect(c.state).toBe("unknown_handle");
  });
});

describe("dates in India", () => {
  it("a sign-up at 11 pm UTC is the next day in India", () => {
    expect(istDay(Date.parse("2026-12-14T23:00:00Z"))).toBe("2026-12-15");
    expect(istDay(Date.parse("2026-12-14T18:29:00Z"))).toBe("2026-12-14");
  });
  it("working days run Monday to Friday", () => {
    expect(workingDays("2026-12-14", "2026-12-20")).toBe(5);
    expect(workingDays("2026-12-12", "2026-12-31")).toBe(14);
  });
  it("a week is Monday to Sunday", () => {
    expect(istWeek("2026-12-16")).toEqual({ from: "2026-12-14", to: "2026-12-20" });
    expect(istWeek("2026-12-20")).toEqual({ from: "2026-12-14", to: "2026-12-20" });
  });
});
