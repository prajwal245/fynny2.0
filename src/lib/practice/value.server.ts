/** Reads the counts behind the month's value card. Firm-wide, or for one client. Counts only; every number comes from the database. */
import { parsePeriod } from "./core";
import { fetchAll, type Db, type FirmContext } from "./db.server";
import { isExplained } from "./exceptionKinds";
import { closeTimingFrom, DEFAULT_SECONDS_PER_LINE, valueFrom, type CloseTiming, type ValueSummary } from "./value";

/** The firm's own assumption (seconds a person takes per line by hand), or the default. Works before the column exists. */
export async function handSecondsPerLine(db: Db, firmId: string): Promise<number> {
  const { data, error } = await db.from("ca_firms").select("hand_seconds_per_line").eq("id", firmId).maybeSingle();
  const n = error ? null : (data as { hand_seconds_per_line?: number | null } | null)?.hand_seconds_per_line;
  return n && n > 0 ? n : DEFAULT_SECONDS_PER_LINE;
}

/**
 * Time from the first file uploaded for a month to Bank and Books Closed, per client, then the median across clients. A month counts as closed when
 * it has lines, Recon has run for it, and no unexplained decision is left; it closed at the later of the last Recon run and the last change to one of its exceptions.
 * Timestamps only; nothing about a client's money.
 */
export async function closeTiming(db: Db, ctx: FirmContext, periodInput: string | { start: string; end: string }, businessId?: string | null): Promise<CloseTiming> {
  const p = parsePeriod(periodInput);
  let tq = db.from("ca_txns").select("extraction_id, business_id").eq("ca_firm_id", ctx.firmId).gte("txn_date", p.start).lte("txn_date", p.end);
  if (businessId) tq = tq.eq("business_id", businessId);
  const txns = await fetchAll<{ extraction_id: string; business_id: string | null }>((a, b) => tq.order("id").range(a, b));
  const docsOf = new Map<string, Set<string>>();
  for (const t of (txns ?? []) as { extraction_id: string; business_id: string | null }[]) {
    if (!t.business_id) continue;
    (docsOf.get(t.business_id) ?? docsOf.set(t.business_id, new Set()).get(t.business_id)!).add(t.extraction_id);
  }
  const businesses = [...docsOf.keys()];
  if (!businesses.length) return { closed: 0, total: 0, days: null };
  const allDocIds = [...new Set([...docsOf.values()].flatMap((s) => [...s]))];
  const [{ data: docs }, { data: runs }, exc] = await Promise.all([
    db.from("ca_document_extractions").select("id, created_at").eq("ca_firm_id", ctx.firmId).in("id", allDocIds),
    db.from("ca_agent_runs").select("business_id, finished_at").eq("ca_firm_id", ctx.firmId).eq("agent", "recon").eq("status", "succeeded").in("business_id", businesses),
    fetchAll<{ business_id: string | null; status: string; work_status: string | null; updated_at: string }>((a, b) => db.from("ca_exceptions").select("business_id, status, work_status, updated_at").eq("ca_firm_id", ctx.firmId).gte("period_start", p.start).lte("period_end", p.end).in("business_id", businesses).order("id").range(a, b)),
  ]);
  const created = new Map(((docs ?? []) as { id: string; created_at: string }[]).map((d) => [d.id, d.created_at]));
  const months = businesses.map((b) => {
    const opened = [...(docsOf.get(b) ?? [])].map((id) => created.get(id)).filter(Boolean).sort()[0] ?? null;
    const myExc = ((exc ?? []) as { business_id: string; status: string; work_status: string | null; updated_at: string | null }[]).filter((e) => e.business_id === b);
    const undecided = myExc.some((e) => e.status === "open" && !isExplained(e.work_status));
    const lastRun = ((runs ?? []) as { business_id: string; finished_at: string | null }[]).filter((r) => r.business_id === b && r.finished_at).map((r) => r.finished_at!).sort().at(-1) ?? null;
    if (undecided || !lastRun) return { opened, closed: null };
    const lastChange = myExc.map((e) => e.updated_at).filter(Boolean).sort().at(-1) as string | undefined;
    return { opened, closed: lastChange && lastChange > lastRun ? lastChange : lastRun };
  });
  return closeTimingFrom(months);
}

export async function periodValue(db: Db, ctx: FirmContext, periodInput: string | { start: string; end: string }, businessId?: string | null, secondsPerLine?: number): Promise<ValueSummary> {
  const p = parsePeriod(periodInput);
  secondsPerLine = secondsPerLine ?? (await handSecondsPerLine(db, ctx.firmId));
  // Bank lines of the month, all of them, those set aside as an own-account transfer, and those set aside as a reversed payment.
  const bank = (tag?: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let q: any = db.from("ca_txns").select("id", { count: "exact", head: true }).eq("ca_firm_id", ctx.firmId).eq("side", "bank").gte("txn_date", p.start).lte("txn_date", p.end);
    if (businessId) q = q.eq("business_id", businessId);
    return tag ? q.like("recon_tag", tag) : q;
  };
  const [all, own, rev] = await Promise.all([bank(), bank("own_account:%"), bank("reversal:%")]);
  // A response is capped at 1,000 rows however high the limit: a month with more matches than that must be read in pages, or every figure here stops at 1,000.
  const matches = await fetchAll<{ match_stage: string }>((from, to) => {
    let mq = db.from("ca_recon_matches").select("match_stage").eq("ca_firm_id", ctx.firmId).lte("period_start", p.end).gte("period_end", p.start);
    if (businessId) mq = mq.eq("business_id", businessId);
    return mq.order("id").range(from, to);
  });
  const stages = matches.map((m) => m.match_stage);
  const manualMatched = stages.filter((s) => s === "manual").length;
  const autoMatched = stages.length - manualMatched;

  type E = { txn_id: string; txn_side: string; candidates: { txn_id?: string }[] | null; work_status: string | null };
  const open = await fetchAll<E>((from, to) => {
    let eq = db.from("ca_exceptions").select("txn_id, txn_side, candidates, work_status").eq("ca_firm_id", ctx.firmId).eq("status", "open").gte("period_start", p.start).lte("period_end", p.end);
    if (businessId) eq = eq.eq("business_id", businessId);
    return eq.order("id").range(from, to) as never;
  });
  // The same rule as the queue and the close: a bank line and its book entry are one decision, and an explained one is not counted.
  const bankFirst = new Map(open.filter((e) => e.txn_side !== "books").map((e) => [String(e.txn_id), e.candidates?.[0]?.txn_id]));
  const decisions = open.filter((e) => !(e.txn_side === "books" && e.candidates?.[0]?.txn_id && bankFirst.get(String(e.candidates[0].txn_id)) === String(e.txn_id)));
  const decisionsLeft = decisions.filter((e) => !isExplained(e.work_status)).length;

  return { ...valueFrom({ bankLines: all.count ?? 0, autoMatched, manualMatched, setAside: (own.count ?? 0) + (rev.count ?? 0), decisionsLeft, secondsPerLine }), timing: await closeTiming(db, ctx, periodInput, businessId) };
}
