import { describe, expect, it, vi } from "vitest";
import { alertTeamConnectorQuiet, teamAlertMessage, type TeamAlertFacts } from "@/lib/practice/tallyTeamAlert.server";

const facts: TeamAlertFacts = { firmId: "f1", firmName: "Rao & Co", connectorId: "c1", connectorName: "Office PC", version: "1.7.1", stuck: 3, lastSeenAt: "2026-12-17T04:00:00Z" };

/** A tiny stand-in for the database: remembers the events inserted, answers the "already alerted" lookup from them. */
function fakeDb() {
  const events: Record<string, unknown>[] = [];
  const db = {
    from: (_t: string) => {
      const q: Record<string, unknown> = {};
      const chain = () => q;
      Object.assign(q, {
        select: chain, eq: chain, gte: chain, like: chain,
        limit: () => Promise.resolve({ data: events.filter((e) => String(e["detail"]).includes("[connector:c1]")).slice(0, 1) }),
        insert: (row: Record<string, unknown>) => { events.push(row); return Promise.resolve({ error: null }); },
      });
      return q;
    },
  };
  return { db: db as never, events };
}

describe("team alert for a quiet connector", () => {
  it("says who, how many and what to do, with no amounts", () => {
    const m = teamAlertMessage(facts);
    expect(m.subject).toContain("Rao & Co");
    expect(m.text).toContain("3 approved entries are waiting");
    expect(m.text).not.toMatch(/₹|Rs\./);
  });
  it("uses the singular for one entry", () => {
    expect(teamAlertMessage({ ...facts, stuck: 1 }).text).toContain("1 approved entry is waiting");
  });
  it("escapes the firm name in the html body", () => {
    expect(teamAlertMessage({ ...facts, firmName: "A <b>&</b> Co" }).html).not.toContain("<b>");
  });
  it("alerts once, then stays quiet for the same connector within the day", async () => {
    const { db, events } = fakeDb();
    const now = new Date("2026-12-17T10:00:00Z");
    expect(await alertTeamConnectorQuiet(db, facts, now)).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]!["event"]).toBe("team_alert");
    expect(await alertTeamConnectorQuiet(db, facts, now)).toBe(false);
    expect(events).toHaveLength(1);
  });
  it("never throws when the database fails", async () => {
    const bad = { from: () => { throw new Error("down"); } } as never;
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await alertTeamConnectorQuiet(bad, facts, new Date())).toBe(false);
  });
});
