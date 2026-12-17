import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PeriodBanner, handoffFor, retryLine } from "@/v2/components/TallyPostingStatus";

const base = { id: "p1", status: "queued", last_error: null as string | null };

describe("Tally status narration", () => {
  it("says when the agent will try again, and that the id cannot make a second voucher", () => {
    const now = Date.parse("2026-12-06T10:00:00Z");
    const l = retryLine({ ...base, attempts: 1, next_attempt_at: "2026-12-06T10:10:00Z" }, now)!;
    expect(l).toMatch(/try again at/i);
    expect(l).toMatch(/cannot be made twice/i);
  });
  it("has a one-line status for each in-flight state and none for finished ones", () => {
    expect(retryLine({ ...base, status: "sent" })).toMatch(/reading it back/i);
    expect(retryLine({ ...base, status: "manual" })).toMatch(/Day Book/);
    expect(retryLine({ ...base, status: "posted" })).toBeNull();
  });
  it("hands a dead-lettered entry to a person and says what was done", () => {
    const h = handoffFor({ ...base, status: "failed", dead_lettered: true, attempts: 4, last_error: "Tally refused it." });
    expect(h.did).toMatch(/4 times/);
    expect(h.why).toBe("Tally refused it.");
    expect(h.now).toMatch(/You have it/);
  });
  it("holds an unconfirmed entry for a check rather than calling it failed", () => {
    expect(handoffFor({ ...base, status: "failed" }).title).toMatch(/check against Tally/i);
  });
});

describe("period banner", () => {
  const html = (period: { fyStart: string | null; source?: string }, outdated = false) =>
    renderToStaticMarkup(<PeriodBanner clientId="c" company="Acme Pvt Ltd" period={period} connectorOutdated={outdated} reload={async () => {}} />);
  it("names the company and year when known", () => {
    const h = html({ fyStart: "2026-04-01", source: "tally" });
    expect(h).toContain("Acme Pvt Ltd");
    expect(h).toContain("read from Tally");
  });
  it("blocks and asks for an update or a partner's confirmation when the year is unknown", () => {
    const h = html({ fyStart: null }, true);
    expect(h).toContain("nothing is sent");
    expect(h).toContain("1.7.0");
    expect(h).toContain("Confirm year");
  });
  it("an entry the rule approved, still in its undo window, is not described as a retry", () => {
    const l = retryLine({ ...base, basis: "auto", attempts: 0, next_attempt_at: "2026-12-06T10:10:00Z" }, new Date("2026-12-06T10:00:00Z").getTime());
    expect(l).toMatch(/approved by your rule/i);
    expect(l).toMatch(/cancelled until/i);
    expect(l).not.toMatch(/did not have it/i);
  });
  it("after the undo window passes it is simply waiting for the connector", () => {
    expect(retryLine({ ...base, basis: "auto", attempts: 0, next_attempt_at: "2026-12-06T10:10:00Z" }, new Date("2026-12-06T10:30:00Z").getTime())).toMatch(/waiting for the connector/i);
  });
});
