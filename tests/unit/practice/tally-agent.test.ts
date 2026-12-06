import { describe, expect, it } from "vitest";
import { memoryDb } from "../../helpers/memoryDb";
import { HELD_HOURS, OFFLINE_MINUTES, TALLY_AGENT_LABEL, tallyTick, WAITING_MINUTES } from "@/lib/practice/tallyAgent.server";

const NOW = new Date("2026-12-05T10:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
type Rows = Record<string, Record<string, unknown>[]>;

const post = (o: Record<string, unknown> = {}) => ({ id: "p1", ca_firm_id: "f1", business_id: "b1", company_id: "co1", txn_id: "t1", line_key: "fh-t1", status: "queued", approved_at: ago(120), updated_at: ago(120), direction: "out", amount: 100, txn_date: "2026-11-10", bank_ledger: "HDFC Bank", party_ledger: "Rent", ...o });
function world(o: { version?: string | null; seen?: string | null; fy?: string | null; posts?: Record<string, unknown>[]; extra?: Rows } = {}) {
  return memoryDb({
    ca_tally_connectors: [{ id: "cn1", ca_firm_id: "f1", name: "Office PC", agent_version: o.version === undefined ? "1.7.0" : o.version, last_seen_at: o.seen === undefined ? ago(1) : o.seen, is_active: true }],
    ca_tally_companies: [{ id: "co1", ca_firm_id: "f1", connector_id: "cn1", company_name: "Acme Traders Pvt Ltd", business_id: "b1", fy_start: o.fy === undefined ? "2026-04-01" : o.fy }],
    ca_tally_postings: o.posts ?? [post()],
    ca_txns: [{ id: "t1", ca_firm_id: "f1", business_id: "b1", match_status: "unmatched" }],
    ...(o.extra ?? {}),
  });
}
const types = (t: Rows) => (t["ca_notifications"] ?? []).map((n) => n.type as string);

describe("the Tally sync agent tells the firm what is stuck, once a day", () => {
  it("an old connector that cannot read the year, with approved entries waiting: says to update it, and that nothing is sent", async () => {
    const { db, tables } = world({ version: "1.6.0", fy: null });
    const r = await tallyTick(db as never, { now: NOW });
    expect(r.notices).toBe(1);
    const n = tables["ca_notifications"]![0]!;
    expect(n).toMatchObject({ type: "tally_year_unknown", ca_firm_id: "f1", severity: "warning" });
    expect(String(n.message)).toMatch(/Update the FynHelp connector to 1\.7\.0/);
    expect(String(n.message)).toMatch(/Nothing is sent until then/);
    expect(String(n.message)).toContain("Acme Traders Pvt Ltd");
  });

  it("a current connector that still could not read the year: asks for a partner's confirmation instead", async () => {
    const { db, tables } = world({ version: "1.7.0", fy: null });
    await tallyTick(db as never, { now: NOW });
    const msg = String(tables["ca_notifications"]![0]!.message);
    expect(msg).toMatch(/Ask a partner to confirm the year/);
    expect(msg).not.toMatch(/Update the FynHelp connector/);
  });

  it("says nothing when the year is known, and nothing when no entry is waiting", async () => {
    const a = world();
    expect((await tallyTick(a.db as never, { now: NOW })).notices).toBe(0);
    const b = world({ version: "1.6.0", fy: null, posts: [] });
    expect((await tallyTick(b.db as never, { now: NOW })).notices).toBe(0);
  });

  it("does not repeat a notice the same day, and says it again the next day", async () => {
    const { db, tables } = world({ version: "1.6.0", fy: null });
    await tallyTick(db as never, { now: NOW });
    await tallyTick(db as never, { now: new Date(NOW.getTime() + 3_600_000) });
    expect(types(tables)).toEqual(["tally_year_unknown"]);
    await tallyTick(db as never, { now: new Date(NOW.getTime() + 24 * 3_600_000) });
    expect(types(tables)).toEqual(["tally_year_unknown", "tally_year_unknown"]);
  });

  it("an offline connector with entries that have waited: tells the firm and offers the hand import", async () => {
    const { db, tables } = world({ seen: ago(OFFLINE_MINUTES + 30) });
    await tallyTick(db as never, { now: NOW });
    expect(types(tables)).toEqual(["tally_connector_offline"]);
    expect(String(tables["ca_notifications"]![0]!.message)).toMatch(/Office PC.*Tally import file/s);
  });

  it("is quiet for a connector that is online, or whose entries were only just approved", async () => {
    expect((await tallyTick(world({ seen: ago(2) }).db as never, { now: NOW })).notices).toBe(0);
    const fresh = world({ seen: ago(60), posts: [post({ approved_at: ago(WAITING_MINUTES - 5) })] });
    expect((await tallyTick(fresh.db as never, { now: NOW })).notices).toBe(0);
    expect((await tallyTick(world({ seen: null, posts: [post({ approved_at: ago(WAITING_MINUTES - 5) })] }).db as never, { now: NOW })).notices).toBe(0);
  });

  it("reminds the firm of an entry held for a day, not before", async () => {
    const old = world({ posts: [post({ status: "failed", updated_at: ago(HELD_HOURS * 60 + 5) })] });
    await tallyTick(old.db as never, { now: NOW });
    expect(types(old.tables)).toEqual(["tally_held"]);
    const recent = world({ posts: [post({ status: "failed", updated_at: ago(60) })] });
    expect((await tallyTick(recent.db as never, { now: NOW })).notices).toBe(0);
  });

  it("each firm hears only about its own entries, and a revoked connector is ignored", async () => {
    const { db, tables } = world({ version: "1.6.0", fy: null, extra: { ca_tally_connectors: [
      { id: "cn1", ca_firm_id: "f1", name: "Office PC", agent_version: "1.6.0", last_seen_at: ago(1), is_active: true },
      { id: "cn2", ca_firm_id: "f2", name: "Other PC", agent_version: "1.6.0", last_seen_at: ago(1), is_active: false },
    ] } });
    await tallyTick(db as never, { now: NOW });
    expect((tables["ca_notifications"] ?? []).every((n) => n.ca_firm_id === "f1")).toBe(true);
  });
});

describe("the agent keeps the books honest without touching them", () => {
  it("holds an entry the connector took and never reported on, for a person", async () => {
    const { db, tables } = world({ posts: [post({ status: "sent", claimed_at: ago(60) })] });
    const r = await tallyTick(db as never, { now: NOW });
    expect(r.expired).toBe(1);
    expect(tables["ca_tally_postings"]![0]).toMatchObject({ status: "failed" });
    expect(String(tables["ca_tally_postings"]![0]!.last_error)).toMatch(/may or may not have been created/);
    expect(tables["ca_tally_sync_events"]!.map((e) => e.event)).toContain("held");
  });

  it("leaves a write that is still within its lease alone", async () => {
    const { db, tables } = world({ posts: [post({ status: "sent", claimed_at: ago(2) })] });
    expect((await tallyTick(db as never, { now: NOW })).expired).toBe(0);
    expect(tables["ca_tally_postings"]![0]!.status).toBe("sent");
  });

  it("closes a hand import once the Day Book shows the entry", async () => {
    const { db, tables } = world({ posts: [post({ status: "manual" })] });
    expect((await tallyTick(db as never, { now: NOW })).settled).toBe(0);
    tables["ca_txns"]![0]!.match_status = "matched";
    expect((await tallyTick(db as never, { now: NOW })).settled).toBe(1);
    expect(tables["ca_tally_postings"]![0]!.status).toBe("posted");
  });

  it("never approves, queues, changes or sends an entry: the queue is exactly as it was", async () => {
    const queued = post({ id: "q", txn_id: "t1", status: "queued", attempts: 0 });
    const held = post({ id: "h", txn_id: "t2", line_key: "fh-t2", status: "failed", updated_at: ago(60 * 48), last_error: "no answer" });
    const done = post({ id: "d", txn_id: "t3", line_key: "fh-t3", status: "posted" });
    const { db, tables } = world({ version: "1.6.0", fy: null, posts: [queued, held, done] });
    const before = JSON.stringify(tables["ca_tally_postings"]);
    await tallyTick(db as never, { now: NOW });
    await tallyTick(db as never, { now: new Date(NOW.getTime() + 86_400_000) });
    expect(JSON.stringify(tables["ca_tally_postings"])).toBe(before);
    expect(tables["ca_tally_postings"]).toHaveLength(3);
    expect(tables["ca_tally_postings"]!.find((p) => p.id === "q")).toMatchObject({ status: "queued", attempts: 0 });
    // and the bank line is still unmatched: it never touched the transactions either
    expect(tables["ca_txns"]![0]!.match_status).toBe("unmatched");
  });

  it("records what it did in the run log, and logs nothing on a quiet pass", async () => {
    const busy = world({ version: "1.6.0", fy: null });
    await tallyTick(busy.db as never, { now: NOW });
    const run = busy.tables["ca_agent_runs"]![0]!;
    expect(run).toMatchObject({ agent: "orchestrator", trigger: "schedule", subject_label: TALLY_AGENT_LABEL, status: "succeeded", ca_firm_id: "f1" });
    expect(String(run.summary)).toMatch(/told the firm that Acme Traders Pvt Ltd needs its financial year/);
    const quiet = world();
    await tallyTick(quiet.db as never, { now: NOW });
    expect(quiet.tables["ca_agent_runs"] ?? []).toHaveLength(0);
  });

  it("a failure in one firm does not stop the next", async () => {
    const { db } = world();
    const real = db.from.bind(db);
    let first = true;
    (db as { from: unknown }).from = (t: string) => {
      if (t === "ca_tally_postings" && first) { first = false; throw new Error("boom"); }
      return real(t);
    };
    await expect(tallyTick(db as never, { now: NOW })).resolves.toMatchObject({ firms: 1 });
  });
});
