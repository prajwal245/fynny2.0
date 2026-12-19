import { describe, expect, it } from "vitest";
import { summariseTallyHealth, type HealthCompany, type HealthConnector, type HealthPosting } from "@/lib/admin/tallyHealth";

const NOW = Date.parse("2026-12-17T10:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const con = (o: Partial<HealthConnector> = {}): HealthConnector => ({ id: "c1", ca_firm_id: "f1", name: "Office PC", agent_version: "1.7.1", last_seen_at: ago(1), is_active: true, ...o });
const co = (o: Partial<HealthCompany> = {}): HealthCompany => ({ id: "k1", ca_firm_id: "f1", connector_id: "c1", company_name: "A Ltd", business_id: "b1", fy_start: "2026-04-01", ...o });
const post = (o: Partial<HealthPosting> = {}): HealthPosting => ({ company_id: "k1", status: "queued", approved_at: ago(5), updated_at: ago(5), ...o });
const one = (c: Partial<HealthConnector>, cos: HealthCompany[], ps: HealthPosting[], latest = "1.7.1") =>
  summariseTallyHealth({ connectors: [con(c)], companies: cos, postings: ps }, NOW, latest);

describe("Tally health", () => {
  it("is ok for a recent, current, linked connector with nothing waiting", () => {
    const { rows, summary } = one({}, [co()], []);
    expect(rows[0]!.level).toBe("ok");
    expect(summary.ok).toBe(1);
  });
  it("alerts when the connector is quiet while approved entries have waited", () => {
    const r = one({ last_seen_at: ago(40) }, [co()], [post({ approved_at: ago(45) })]).rows[0]!;
    expect(r.level).toBe("act");
    expect(r.alert).toBe(true);
    expect(r.stuck).toBe(1);
  });
  it("does not alert for a quiet connector with nothing waiting, but watches it", () => {
    const r = one({ last_seen_at: ago(60) }, [co()], []).rows[0]!;
    expect(r.alert).toBe(false);
    expect(r.level).toBe("watch");
  });
  it("does not count an entry approved a moment ago as stuck", () => {
    const r = one({ last_seen_at: ago(40) }, [co()], [post({ approved_at: ago(3) })]).rows[0]!;
    expect(r.stuck).toBe(0);
    expect(r.alert).toBe(false);
  });
  it("a connector that has never connected is quiet", () => {
    expect(one({ last_seen_at: null }, [], []).rows[0]!.reasons[0]).toMatch(/never connected/i);
  });
  it("flags an old version, an unlinked company and an unknown year", () => {
    const r = one({ agent_version: "1.3.0" }, [co({ business_id: null, fy_start: null })], []).rows[0]!;
    expect(r.outdated).toBe(true);
    expect(r.unlinked).toBe(1);
    expect(r.yearUnknown).toBe(1);
    expect(r.level).toBe("watch");
  });
  it("an unknown year with approved entries queued is act, not watch", () => {
    expect(one({}, [co({ fy_start: null })], [post()]).rows[0]!.level).toBe("act");
  });
  it("held entries need action", () => {
    const r = one({}, [co()], [post({ status: "failed" })]).rows[0]!;
    expect(r.held).toBe(1);
    expect(r.level).toBe("act");
  });
  it("counts only this connector's companies and skips inactive connectors", () => {
    const res = summariseTallyHealth(
      { connectors: [con(), con({ id: "c2", is_active: false })], companies: [co(), co({ id: "k2", connector_id: "c2" })], postings: [post({ company_id: "k2", approved_at: ago(90) })] },
      NOW, "1.7.1",
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]!.stuck).toBe(0);
  });
  it("sorts the worst first", () => {
    const res = summariseTallyHealth(
      { connectors: [con({ id: "a" }), con({ id: "b", last_seen_at: ago(90) })], companies: [co({ id: "ka", connector_id: "a" }), co({ id: "kb", connector_id: "b" })], postings: [post({ company_id: "kb", approved_at: ago(80) })] },
      NOW, "1.7.1",
    );
    expect(res.rows.map((r) => r.connectorId)).toEqual(["b", "a"]);
  });
});
