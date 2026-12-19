/**
 * Writing approved bank lines into Tally, server side.
 *
 * Safety rules, all enforced here:
 *  - a line is queued only when a partner/manager approves it with an EXISTING ledger;
 *  - a bank line can be queued once (database unique index) and carries a fixed REMOTEID;
 *  - the connector only claims queued lines, one attempt each; a line whose result never came back
 *    is NOT retried automatically (Tally may already have it): it is marked failed for a person to check;
 *  - nothing is created in Tally except vouchers here. A new ledger is a separate, approved request
 *    (tallyLedgerRequests.server.ts) that the connector reads back from Tally before it counts.
 */
import { PracticeError } from "./core";
import { POSTING_OFF_MESSAGE, tallyPostingEnabled } from "./posting";
import { logActivity, type Db, type FirmContext } from "./db.server";
import type { ConnectorRow } from "./tallyConnector.server";
import {
  xmlEscape,
  importProblems,
  importVoucherXml,
  parseImportReply,
  problemsWith,
  type ApprovedLine,
  type Split,
} from "./tallyVoucher";
import { isPartyGroup, versionAtLeast } from "./tallyConnector";
import { pagesForDocument } from "./billing/pageCredits";
import { suggestLedger } from "./tallyLedgerSuggest";
import { adviseLedger, type LedgerAdvice } from "./ledgerAdvice";
import { loadLedgerHistory } from "./ledgerHistory.server";
import { applyLearned, ledgerPattern, learnChoice, type LedgerRule } from "./ledgerLearning";
import { CREATABLE_GROUPS } from "./tallyLedgerCreate";
import { checkPostingDate, fyEndOf, isIsoDate, overrideReasonProblem, YEAR_CONNECTOR_VERSION, type CompanyPeriod } from "./tallyPeriod";
import { decideResult, MAX_AUTO_RETRIES, nextAttemptAt, type Lookup, type Phase } from "./tallyRetry";
import { recordSyncEvent } from "./tallySyncEvents.server";
import { MIN_SCORE } from "./tallyLedgerSuggest";

/** A claimed line not reported back within this time is treated as interrupted. */
export const LEASE_MINUTES = 10;
export const MAX_CLAIM = 10;
const MAX_LEDGERS = 20_000;

/** Bank and cash ledgers of a company, by their Tally group. Used to tell a Contra from a Receipt or Payment. */
const isBankGroup = (parent: string | null | undefined) =>
  /bank|cash/i.test(parent ?? "");

const canApprove = (ctx: FirmContext) =>
  ["owner", "admin", "partner", "manager"].includes(ctx.role);
/** Posting into a month FynHelp has signed off, or confirming a company's year, is a partner's decision. A manager cannot. */
const canOverride = (ctx: FirmContext) => ["owner", "admin", "partner"].includes(ctx.role);

/** The financial year FynHelp knows for a company, from the connector or a partner. Null when it is not known (or the columns are not there yet). */
export async function companyPeriod(db: Db, companyId: string): Promise<CompanyPeriod | null> {
  const { data, error } = await db.from("ca_tally_companies").select("fy_start, fy_end, books_from, period_source").eq("id", companyId).maybeSingle();
  if (error || !data || !data.fy_start) return null;
  return {
    fyStart: data.fy_start as string,
    fyEnd: (data.fy_end as string | null) ?? null,
    booksFrom: (data.books_from as string | null) ?? null,
    source: (data.period_source as "tally" | "person" | null) ?? null,
  };
}

/** The months (YYYY-MM) of this client that a partner has signed off. */
export async function signedOffMonths(db: Db, businessId: string, months: string[]): Promise<Set<string>> {
  if (!months.length) return new Set();
  const { data } = await db.from("ca_close_steps").select("period").eq("business_id", businessId).eq("step_key", "partner_signoff").in("period", months);
  return new Set(((data ?? []) as { period: string }[]).map((r) => String(r.period)));
}

/* ── ledgers read from Tally ──────────────────────────────── */

export async function ingestLedgers(
  db: Db,
  c: ConnectorRow,
  company: string,
  raw: unknown,
) {
  if (!Array.isArray(raw))
    throw new PracticeError("bad_ledgers", "The ledger list is missing.");
  const seen = new Map<string, string | null>();
  for (const r of raw.slice(0, MAX_LEDGERS)) {
    const o = (r ?? {}) as { name?: unknown; parent?: unknown };
    const name =
      typeof o.name === "string" ? o.name.replace(/\s+/g, " ").trim() : "";
    if (!name || name.length > 200) continue;
    seen.set(
      name,
      typeof o.parent === "string"
        ? o.parent.trim().slice(0, 120) || null
        : null,
    );
  }
  if (!seen.size) return { stored: 0 };
  const { data: co } = await db
    .from("ca_tally_companies")
    .select("id")
    .eq("connector_id", c.id)
    .eq("company_name", company)
    .maybeSingle();
  if (!co)
    throw new PracticeError(
      "unknown_company",
      "That Tally company is not known to this connector.",
    );
  const now = new Date().toISOString();
  const rows = [...seen].map(([name, parent]) => ({
    ca_firm_id: c.ca_firm_id,
    company_id: co.id as string,
    name,
    parent,
    synced_at: now,
  }));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db
      .from("ca_tally_ledgers")
      .upsert(rows.slice(i, i + 500), { onConflict: "company_id,name" });
    if (error) throw new PracticeError("db_error", error.message);
  }
  // Ledgers deleted in Tally disappear here too, so a stale name can never be written to.
  await db
    .from("ca_tally_ledgers")
    .delete()
    .eq("company_id", co.id as string)
    .lt("synced_at", now);
  return { stored: rows.length };
}

async function companyFor(db: Db, ctx: FirmContext, businessId: string) {
  // A client can be linked to more than one row (the same company reported by an old and a new connector, or two companies).
  // "Exactly one row" would then fail and the client would wrongly show as not linked, so take the most recently synced one.
  const { data: rows } = await db
    .from("ca_tally_companies")
    .select("id, company_name, last_synced_at, connector_id")
    .eq("ca_firm_id", ctx.firmId)
    .eq("business_id", businessId)
    .order("last_synced_at", { ascending: false, nullsFirst: false })
    .limit(1);
  const data = (rows ?? [])[0] ?? null;
  return data as {
    id: string;
    company_name: string;
    last_synced_at: string | null;
    connector_id: string;
  } | null;
}

/* ── what the team sees ───────────────────────────────────── */

export interface PostingView {
  txn_id: string;
  date: string;
  direction: "in" | "out";
  amount: number;
  counterparty: string | null;
  description: string | null;
  reference: string | null;
  suggestion: ReturnType<typeof suggestLedger>;
  /** Up to three ledgers with the reason for each, and the GST and TDS hints. */
  advice: LedgerAdvice;
  posting: {
    id: string;
    status: string;
    party_ledger: string;
    last_error: string | null;
    attempts: number;
    next_attempt_at: string | null;
    dead_lettered: boolean;
    overridden: boolean;
    basis: string | null;
  } | null;
}

/** Bank lines the posting list shows at once. More than this is said, not hidden. */
export const WORKBENCH_LINES = 500;

export async function workbench(db: Db, ctx: FirmContext, businessId: string, documentId?: string | null) {
  const co = await companyFor(db, ctx, businessId);
  if (!co) return { linked: false as const };
  const { data: lg } = await db
    .from("ca_tally_ledgers")
    .select("name, parent")
    .eq("company_id", co.id)
    .order("name");
  const ledgers = (lg ?? []) as { name: string; parent: string | null }[];
  const { data: con } = await db
    .from("ca_tally_connectors")
    .select("last_seen_at, agent_version, last_error")
    .eq("id", co.connector_id)
    .maybeSingle();
  const { data: txns } = await db
    .from("ca_txns")
    .select(
      "id, txn_date, direction, amount, counterparty, description, reference, match_status",
    )
    .eq("ca_firm_id", ctx.firmId)
    .eq("business_id", businessId)
    .eq("side", "bank")
    .in("match_status", ["unmatched", "exception"])
    // Statement order within a date (file, then line), so the list is the same on every load.
    .order("txn_date")
    .order("extraction_id")
    .order("row_index")
    .limit(WORKBENCH_LINES + 1);
  const moreLines = (txns ?? []).length > WORKBENCH_LINES;
  if (moreLines) txns!.length = WORKBENCH_LINES;
  const ids = (txns ?? []).map((t) => t.id as string);
  const { data: posts } = ids.length
    ? await db
        .from("ca_tally_postings")
        .select("id, txn_id, status, party_ledger, last_error, attempts, next_attempt_at, dead_lettered_at, override_reason, approval_basis")
        .in("txn_id", ids)
        .in("status", ["queued", "sent", "posted", "failed", "manual"])
    : {
        data: [] as {
          id: string;
          txn_id: string;
          status: string;
          party_ledger: string;
          last_error: string | null;
          attempts?: number;
          next_attempt_at?: string | null;
          dead_lettered_at?: string | null;
          override_reason?: string | null;
          approval_basis?: string | null;
        }[],
      };
  const byTxn = new Map((posts ?? []).map((p) => [p.txn_id as string, p]));
  const names = ledgers.map((l) => l.name);
  // What this client's team chose before for the same kind of line.
  const { data: mem } = await db.from("ca_agent_memory").select("pattern, lesson, times_taught").eq("business_id", businessId).eq("kind", "ledger_choice").limit(2000);
  const rules = new Map<string, LedgerRule>(((mem ?? []) as { pattern: string; lesson: { ledger?: string }; times_taught: number }[]).filter((m) => m.lesson?.ledger).map((m) => [m.pattern, { pattern: m.pattern, ledger: String(m.lesson.ledger), taught: m.times_taught }]));
  const bankNames = ledgers
    .filter((l) => /bank|cash/i.test(l.parent ?? ""))
    .map((l) => l.name);
  const history = await loadLedgerHistory(db, ctx, businessId).catch(() => []);
  const lines: PostingView[] = (txns ?? []).map((t) => {
    const p = byTxn.get(t.id as string);
    return {
      txn_id: t.id as string,
      date: t.txn_date as string,
      direction: t.direction as "in" | "out",
      amount: Number(t.amount),
      counterparty: (t.counterparty as string | null) ?? null,
      description: (t.description as string | null) ?? null,
      reference: (t.reference as string | null) ?? null,
      suggestion: applyLearned(
        suggestLedger(
          {
            counterparty: t.counterparty as string | null,
            description: t.description as string | null,
            reference: t.reference as string | null,
            direction: t.direction as "in" | "out",
          },
          names,
          bankNames[0],
          co.company_name,
        ),
        rules.get(ledgerPattern({ direction: t.direction as "in" | "out", counterparty: t.counterparty as string | null, description: t.description as string | null })),
        names,
      ),
      advice: adviseLedger(
        { counterparty: t.counterparty as string | null, description: t.description as string | null, reference: t.reference as string | null, direction: t.direction as "in" | "out", amount: Number(t.amount) },
        names,
        { history, rule: rules.get(ledgerPattern({ direction: t.direction as "in" | "out", counterparty: t.counterparty as string | null, description: t.description as string | null })), bankLedger: bankNames[0], own: co.company_name },
      ),
      posting: p
        ? {
            id: p.id as string,
            status: p.status as string,
            party_ledger: p.party_ledger as string,
            last_error: (p.last_error as string | null) ?? null,
            attempts: Number(p.attempts ?? 0),
            next_attempt_at: (p.next_attempt_at as string | null) ?? null,
            dead_lettered: Boolean(p.dead_lettered_at),
            overridden: Boolean(p.override_reason),
            basis: (p.approval_basis as string | null) ?? null,
          }
        : null,
    };
  });
  return {
    linked: true as const,
    company: co.company_name,
    connectorSeenAt: (con?.last_seen_at as string | null) ?? null,
    // What the connector last said was wrong with Tally itself (company closed, not reachable): shown instead of a silent wait.
    connectorProblem: (con?.last_error as string | null) ?? null,
    lastSyncedAt: co.last_synced_at,
    // The company FynHelp will write to, and the financial year it may write into (read from Tally, or confirmed by a partner).
    period: await companyPeriod(db, co.id),
    companyId: co.id,
    connectorVersion: (con?.agent_version as string | null) ?? null,
    connectorOutdated: !versionAtLeast((con?.agent_version as string | null) ?? null, YEAR_CONNECTOR_VERSION),
    moreLines,
    ledgers,
    bankLedgers: bankNames,
    lines,
    // Creating a ledger in Tally: the groups offered, what is already asked for, and whether the connector can do it.
    groups: CREATABLE_GROUPS,
    ledgerRequests: await (await import("./tallyLedgerRequests.server")).openLedgerRequests(db, ctx, co.id),
    canCreateLedgers: versionAtLeast((con?.agent_version as string | null) ?? null, "1.5.0"),
    // Whether Tally and the statement agree on the bank balance for the dates just posted. Read only.
    balanceChecks: await (await import("./tallyBalance.server")).latestBalanceChecks(db, ctx.firmId, co.id),
    // The reconciliation as a person reads it: statement beside Tally, tagged, with debit and credit apart.
    view: await (async () => {
      const { data: allPosts } = await db.from("ca_tally_postings").select("txn_id, status").eq("ca_firm_id", ctx.firmId).eq("business_id", businessId).in("status", ["queued", "sent", "posted", "manual"]);
      return (await import("./tallyReconView.server")).reconView(db, ctx, businessId, {
        documentId: documentId ?? null,
        bankLedgers: bankNames,
        postedByTxn: new Map(((allPosts ?? []) as { txn_id: string; status: string }[]).map((x) => [x.txn_id, x.status])),
      });
    })(),
  };
}

/* ── approve, cancel, retry ───────────────────────────────── */

export async function approvePosting(
  db: Db,
  ctx: FirmContext,
  input: {
    txnId: string;
    partyLedger: string;
    bankLedger: string;
    kind?: "Contra";
    splits?: Split[] | null;
    /** The person has confirmed the statement belongs to this bank ledger, or that Tally does not already hold this entry. */
    confirmBank?: boolean;
    confirmNotDuplicate?: boolean;
    /** A partner's reason for posting into a month FynHelp has signed off. Kept with the entry. */
    overrideReason?: string;
    /** Set only by the firm's own auto-approve rule (tallyAutoApprove.server.ts). The entry then waits out an undo window before the connector may take it. */
    auto?: { undoMinutes: number; why: string };
  },
) {
  if (!tallyPostingEnabled(ctx.firmId)) throw new PracticeError("posting_off", POSTING_OFF_MESSAGE);
  if (!canApprove(ctx))
    throw new PracticeError(
      "forbidden",
      "Only a partner or manager can approve entries for Tally.",
    );
  const billing = await import("./billing.server");
  if (!(await billing.firmCanWork(db, ctx.firmId)))
    throw new PracticeError(
      "paused",
      "The trial or plan has ended. New work is paused.",
    );
  const { data: t } = await db
    .from("ca_txns")
    .select(
      "id, business_id, extraction_id, side, direction, amount, txn_date, counterparty, description, reference, match_status",
    )
    .eq("id", input.txnId)
    .eq("ca_firm_id", ctx.firmId)
    .maybeSingle();
  if (!t || t.side !== "bank" || !t.business_id)
    throw new PracticeError("not_found", "That bank line was not found.");
  if (!["unmatched", "exception"].includes(t.match_status as string))
    throw new PracticeError(
      "already_matched",
      "This line is already matched to an entry in Tally. Nothing to post.",
    );
  const co = await companyFor(db, ctx, t.business_id as string);
  if (!co)
    throw new PracticeError(
      "no_company",
      "Link this client to a Tally company first.",
    );
  const { data: lg } = await db
    .from("ca_tally_ledgers")
    .select("name, parent")
    .eq("company_id", co.id);
  const existing = (lg ?? []).map((l) => l.name as string);
  const bankLike = (lg ?? [])
    .filter((l) => isBankGroup(l.parent as string | null))
    .map((l) => l.name as string);
  const line: ApprovedLine = {
    id: `fh-${t.id}`,
    company: co.company_name,
    date: t.txn_date as string,
    direction: t.direction as "in" | "out",
    amount: Number(t.amount),
    bankLedger: input.bankLedger,
    partyLedger: input.partyLedger,
    narration: String(t.description ?? t.counterparty ?? "").slice(0, 240),
    reference: (t.reference as string | null) ?? null,
    kind: input.kind === "Contra" ? "Contra" : undefined,
    splits: input.splits?.length ? input.splits : null,
  };
  const problems = problemsWith(line, existing, bankLike);
  if (problems.length) throw new PracticeError("not_allowed", problems[0]);
  // A statement that seems to belong to another account, or an entry Tally seems to hold already, waits for a person's word.
  const hold = await (await import("./tallyReconView.server")).approvalHolds(
    db,
    ctx,
    { business_id: t.business_id as string, extraction_id: (t.extraction_id as string | null) ?? null, direction: line.direction, amount: line.amount, txn_date: line.date },
    input.bankLedger,
    { bank: input.confirmBank, notDuplicate: input.confirmNotDuplicate },
  );
  if (hold) throw new PracticeError(hold.code, hold.message);
  // The period: inside the company's financial year, and not in a month already signed off unless a partner says why.
  const period = await companyPeriod(db, co.id);
  const signed = await signedOffMonths(db, t.business_id as string, [line.date.slice(0, 7)]);
  const verdict = checkPostingDate({ date: line.date, period, signedOffMonths: signed });
  let overridden = false;
  if (!verdict.ok) {
    const stop = async (code: string, message: string) => {
      await recordSyncEvent(db, { firmId: ctx.firmId, businessId: t.business_id as string, companyId: co.id, event: verdict.ok ? "blocked_period" : verdict.code === "period_unknown" ? "blocked_connector" : "blocked_period", actorKind: "person", actor: ctx.userId, detail: message });
      throw new PracticeError(code, message);
    };
    if (verdict.code !== "signed_off") await stop(verdict.code, verdict.message);
    else if (!canOverride(ctx)) await stop("signed_off", `${verdict.message} Only a partner can do that.`);
    else {
      const why = overrideReasonProblem(input.overrideReason);
      if (why) throw new PracticeError("override_reason", `${verdict.message} ${why}`);
      overridden = true;
    }
  }
  // Pages for this document, taken once however many of its lines are approved. Short of pages: nothing is queued.
  let charged = false;
  if (t.extraction_id) {
    const { count } = await db
      .from("ca_txns")
      .select("id", { count: "exact", head: true })
      .eq("extraction_id", t.extraction_id as string);
    const pages = pagesForDocument({ rows: count ?? 0 });
    const spend = await (
      await import("./billing/pageCredits.server")
    ).spendForDocument(db, ctx.firmId, t.extraction_id as string, pages);
    if (!spend.ok)
      throw new PracticeError(
        "no_pages",
        `This document needs ${spend.needed} page${spend.needed === 1 ? "" : "s"} and you have ${spend.balance}. Add pages in Settings, Billing, then approve again.`,
      );
    charged = spend.charged;
  }
  // Use the ledger's exact spelling from Tally, not what was typed.
  const exact = (n: string) =>
    existing.find((e) => e.trim().toLowerCase() === n.trim().toLowerCase()) ??
    n;
  // What this approval rested on, decided here from the line itself: "suggested" only when the ledger is the one FynHelp's own
  // suggestion names with enough confidence. A ledger anyone typed or picked otherwise is "chosen".
  const plain = suggestLedger({ counterparty: t.counterparty as string | null, description: t.description as string | null, reference: t.reference as string | null, direction: line.direction }, existing, bankLike[0], co.company_name);
  const suggested = plain.kind === "suggest" && plain.confidence >= MIN_SCORE && plain.ledger.trim().toLowerCase() === (line.splits?.[0]?.ledger ?? line.partyLedger).trim().toLowerCase();
  const { data, error } = await db
    .from("ca_tally_postings")
    .insert({
      ca_firm_id: ctx.firmId,
      business_id: t.business_id,
      company_id: co.id,
      txn_id: t.id,
      line_key: `fh-${t.id}${await retrySuffix(db, t.id as string)}`,
      direction: line.direction,
      amount: line.amount,
      txn_date: line.date,
      bank_ledger: exact(line.bankLedger),
      party_ledger: exact(line.splits?.[0]?.ledger ?? line.partyLedger),
      confirmed_not_duplicate: Boolean(input.confirmNotDuplicate),
      voucher_kind: line.kind ?? null,
      splits: line.splits
        ? line.splits.map((x) => ({
            ledger: exact(x.ledger),
            amount: x.amount,
          }))
        : null,
      narration: line.narration,
      reference: line.reference,
      approved_by: ctx.userId,
      // Stated here, not left to the column default: an approval is exactly what puts an entry in the queue.
      status: "queued",
      attempts: 0,
      approval_basis: input.auto ? "auto" : suggested ? "suggested" : "chosen",
      confidence: !input.auto && suggested && plain.kind === "suggest" ? plain.confidence : null,
      // An auto-approved entry is not handed to the connector until the undo window has passed.
      ...(input.auto ? { next_attempt_at: new Date(Date.now() + input.auto.undoMinutes * 60_000).toISOString() } : {}),
      override_reason: overridden ? String(input.overrideReason).replace(/\s+/g, " ").trim().slice(0, 300) : null,
      override_by: overridden ? ctx.userId : null,
    })
    .select("id")
    .single();
  if (error) {
    // Not queued, so the pages taken for this document just now go back.
    if (charged && t.extraction_id)
      await (
        await import("./billing/pageCredits.server")
      ).refundDocument(db, ctx.firmId, t.extraction_id as string);
    if (/duplicate key/i.test(error.message))
      throw new PracticeError(
        "conflict",
        "This line has already been approved for Tally.",
      );
    throw new PracticeError("db_error", error.message);
  }
  // Remember the choice for the next line like this. Never blocks the approval.
  // An approval by the rule never teaches: only people's choices count towards the next rule.
  if (!line.kind && !line.splits && !input.auto) await teachLedger(db, ctx, t.business_id as string, { direction: line.direction, counterparty: (t.counterparty as string | null) ?? null, description: (t.description as string | null) ?? null }, exact(line.partyLedger)).catch(() => undefined);
  await logActivity(
    db,
    ctx.firmId,
    t.business_id as string,
    "recon",
    `Approved for Tally: ${line.direction === "in" ? "receipt" : "payment"} of ₹${line.amount.toLocaleString("en-IN")} to "${exact(line.partyLedger)}".`,
  );
  const base = { firmId: ctx.firmId, businessId: t.business_id as string, companyId: co.id, postingId: data.id as string, actorKind: (input.auto ? "agent" : "person") as "agent" | "person", actor: ctx.userId };
  await recordSyncEvent(db, { ...base, event: "approved", detail: `${line.direction === "in" ? "Receipt" : "Payment"} of ₹${line.amount.toLocaleString("en-IN")} dated ${line.date} to "${exact(line.partyLedger)}" in ${co.company_name}. Basis: ${suggested ? "FynHelp's suggestion, accepted by a person" : "ledger chosen by a person"}.` });
  if (input.auto) await recordSyncEvent(db, { ...base, event: "auto_approved", detail: `Approved by the firm's auto-approve rule, not by a person. ${input.auto.why} It waits ${input.auto.undoMinutes} minutes before it can be sent, and a partner can cancel it until then.` });
  if (overridden) await recordSyncEvent(db, { ...base, event: "overridden", detail: `Posting into the signed-off month ${line.date.slice(0, 7)}. Reason: ${String(input.overrideReason).replace(/\s+/g, " ").trim().slice(0, 300)}` });
  return { id: data.id as string, status: "queued" };
}

/** Stores the ledger a person chose for this kind of line. A table that does not yet allow the kind simply learns nothing. */
export async function teachLedger(db: Db, ctx: FirmContext, businessId: string, line: { direction: "in" | "out"; counterparty: string | null; description: string | null }, ledger: string) {
  const pattern = ledgerPattern(line);
  if (!pattern) return;
  const { data: row } = await db.from("ca_agent_memory").select("id, lesson, times_taught").eq("business_id", businessId).eq("kind", "ledger_choice").eq("pattern", pattern).maybeSingle();
  const before = row ? { ledger: String((row.lesson as { ledger?: string }).ledger ?? ""), taught: Number(row.times_taught ?? 1), other: (row.lesson as { other?: { ledger: string; taught: number } }).other } : null;
  const next = learnChoice(before && before.ledger ? before : null, ledger);
  const now = new Date().toISOString();
  if (row) await db.from("ca_agent_memory").update({ lesson: next, times_taught: next.taught, updated_at: now }).eq("id", row.id);
  else await db.from("ca_agent_memory").insert({ ca_firm_id: ctx.firmId, business_id: businessId, kind: "ledger_choice", pattern, lesson: next, example: String(line.description ?? line.counterparty ?? "").slice(0, 300), created_by: ctx.userId });
}

/** A line whose earlier posting was cancelled or failed needs a fresh REMOTEID so Tally cannot confuse the two. */
async function retrySuffix(db: Db, txnId: string): Promise<string> {
  const { count } = await db
    .from("ca_tally_postings")
    .select("id", { count: "exact", head: true })
    .eq("txn_id", txnId);
  return count ? `-r${count}` : "";
}

export async function cancelPosting(db: Db, ctx: FirmContext, id: string) {
  if (!canApprove(ctx))
    throw new PracticeError(
      "forbidden",
      "Only a partner or manager can cancel an entry.",
    );
  const { data, error } = await db
    .from("ca_tally_postings")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("ca_firm_id", ctx.firmId)
    .in("status", ["queued", "failed"])
    .select("id, approval_basis, txn_id, business_id");
  if (error) throw new PracticeError("db_error", error.message);
  if (!data?.length)
    throw new PracticeError(
      "not_cancellable",
      "Only an entry that has not been sent to Tally can be cancelled.",
    );
  await recordSyncEvent(db, { firmId: ctx.firmId, postingId: id, event: "cancelled", actorKind: "person", actor: ctx.userId, detail: "Cancelled before it was sent to Tally." });
  // Undoing an entry the rule approved means the rule was wrong: it must be earned again from people's own approvals.
  if (data[0]!.approval_basis === "auto") {
    const { forgetAutoRule } = await import("./tallyAutoApprove.server");
    await forgetAutoRule(db, ctx, data[0]!.txn_id as string, data[0]!.business_id as string, id);
  }
  return { ok: true };
}

/* ── the connector's side ─────────────────────────────────── */

export const LEASE_EXPIRED_MESSAGE = "Tally did not confirm this entry. It may or may not have been created: check Tally for this voucher before trying again.";

/** An entry handed to the connector that never came back is held for a person, never resent: Tally may already have it. */
export async function expireStaleLeases(db: Db, firmId: string, nowMs: number, companyIds?: string[], leaseIso?: string): Promise<number> {
  const lease = leaseIso ?? new Date(nowMs - LEASE_MINUTES * 60_000).toISOString();
  let q = db
    .from("ca_tally_postings")
    .update({ status: "failed", last_error: LEASE_EXPIRED_MESSAGE, updated_at: new Date(nowMs).toISOString() })
    .eq("ca_firm_id", firmId)
    .eq("status", "sent")
    .lt("claimed_at", lease);
  if (companyIds) q = q.in("company_id", companyIds);
  const { data } = await q.select("id, business_id, company_id");
  for (const r of data ?? [])
    await recordSyncEvent(db, { firmId, businessId: r.business_id as string, companyId: r.company_id as string, postingId: r.id as string, event: "held", actorKind: "system", detail: LEASE_EXPIRED_MESSAGE });
  return (data ?? []).length;
}

/** Queued lines for this connector's companies, each with its ready XML. Interrupted lines are held, not resent. */
export async function claimPostings(db: Db, c: ConnectorRow) {
  if (!tallyPostingEnabled(c.ca_firm_id)) return [];
  const nowMs = Date.now();
  const lease = new Date(nowMs - LEASE_MINUTES * 60_000).toISOString();
  const { data: cos } = await db
    .from("ca_tally_companies")
    .select("id, company_name")
    .eq("connector_id", c.id);
  const byId = new Map(
    (cos ?? []).map((x) => [x.id as string, x.company_name as string]),
  );
  if (!byId.size) return [];
  await expireStaleLeases(db, c.ca_firm_id, nowMs, [...byId.keys()], lease);
  const { data: rows } = await db
    .from("ca_tally_postings")
    .select(
      "id, company_id, business_id, line_key, direction, amount, txn_date, bank_ledger, party_ledger, narration, reference, voucher_kind, splits, confirmed_not_duplicate, attempts, next_attempt_at, override_reason",
    )
    .eq("ca_firm_id", c.ca_firm_id)
    .eq("status", "queued")
    .in("company_id", [...byId.keys()])
    // Oldest transaction first, so Tally's own voucher numbers follow the dates; entries on one date go in the order they were approved.
    .order("txn_date")
    .order("approved_at")
    .limit(MAX_CLAIM * 5);
  const out: { id: string; company: string; xml: string; bankLedger: string; skipCheck: boolean }[] = [];
  // Connectors from 1.4.0 read TallyPrime's own Import Data shape and read every entry back; older ones get the older shape.
  const { data: me } = await db
    .from("ca_tally_connectors")
    .select("agent_version")
    .eq("id", c.id)
    .maybeSingle();
  const format = versionAtLeast(
    (me?.agent_version as string | null) ?? null,
    "1.4.0",
  )
    ? "import-data"
    : "legacy";
  const periods = new Map<string, CompanyPeriod | null>();
  let handed = 0;
  for (const r of rows ?? []) {
    if (handed >= MAX_CLAIM) break;
    // An entry waiting for its automatic retry is not handed out before its time.
    if (r.next_attempt_at && String(r.next_attempt_at) > new Date(nowMs).toISOString()) continue;
    // The period again, now: the year may have been read or corrected since approval, a month signed off, or the date was never inside it.
    // An unknown year leaves the entry queued (it is sent the moment the connector is updated or a partner confirms the year);
    // a date outside the year, or in a month signed off after approval without a partner's reason, stops it for a person.
    const cid = r.company_id as string;
    if (!periods.has(cid)) periods.set(cid, await companyPeriod(db, cid));
    const when = String(r.txn_date);
    const signed = r.override_reason ? new Set<string>() : await signedOffMonths(db, r.business_id as string, [when.slice(0, 7)]);
    const verdict = checkPostingDate({ date: when, period: periods.get(cid), signedOffMonths: signed });
    if (!verdict.ok && verdict.code === "period_unknown") continue;
    if (!verdict.ok) {
      await db.from("ca_tally_postings").update({ status: "failed", last_error: verdict.message.slice(0, 300), dead_lettered_at: new Date(nowMs).toISOString(), updated_at: new Date(nowMs).toISOString() }).eq("id", r.id).eq("status", "queued");
      await recordSyncEvent(db, { firmId: c.ca_firm_id, businessId: r.business_id as string, companyId: cid, postingId: r.id as string, event: "blocked_period", actorKind: "system", detail: verdict.message });
      continue;
    }
    const { data: lg } = await db
      .from("ca_tally_ledgers")
      .select("name, parent")
      .eq("company_id", r.company_id as string);
    const existing = (lg ?? []).map((l) => l.name as string);
    const bankLike = (lg ?? [])
      .filter((l) => isBankGroup(l.parent as string | null))
      .map((l) => l.name as string);
    const line: ApprovedLine = {
      id: r.line_key as string,
      company: byId.get(r.company_id as string)!,
      date: r.txn_date as string,
      direction: r.direction as "in" | "out",
      amount: Number(r.amount),
      bankLedger: r.bank_ledger as string,
      partyLedger: r.party_ledger as string,
      narration: (r.narration as string) ?? "",
      reference: (r.reference as string | null) ?? null,
      kind: r.voucher_kind === "Contra" ? "Contra" : undefined,
      splits: Array.isArray(r.splits) ? (r.splits as Split[]) : null,
      partyLedgerIsParty: (lg ?? []).some(
        (l) =>
          String(l.name).trim().toLowerCase() ===
            String(r.party_ledger).trim().toLowerCase() &&
          isPartyGroup(l.parent as string | null),
      ),
    };
    const problems = problemsWith(line, existing, bankLike);
    // The same soundness check the connector runs: nothing unbalanced or malformed is ever queued for Tally.
    if (!problems.length)
      problems.push(
        ...importProblems(importVoucherXml(line, format), line.company),
      );
    if (problems.length) {
      // The ledger was removed or renamed in Tally since approval: stop, do not write.
      await db
        .from("ca_tally_postings")
        .update({
          status: "failed",
          last_error: problems[0],
          updated_at: new Date().toISOString(),
        })
        .eq("id", r.id)
        .eq("status", "queued");
      continue;
    }
    // Claim exactly once: only the row still queued is moved.
    const { data: won } = await db
      .from("ca_tally_postings")
      .update({
        status: "sent",
        claimed_at: new Date().toISOString(),
        attempts: Number(r.attempts ?? 0) + 1,
        next_attempt_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", r.id)
      .eq("status", "queued")
      .select("id");
    if (won?.length) {
      const xml = importVoucherXml(line, format);
      handed++;
      await recordSyncEvent(db, { firmId: c.ca_firm_id, businessId: r.business_id as string, companyId: cid, postingId: r.id as string, event: "claimed", actorKind: "connector", actor: c.id, detail: `Attempt ${Number(r.attempts ?? 0) + 1}, sent to the connector for ${line.company}.`, requestXml: xml });
      out.push({
        id: r.id as string,
        company: line.company,
        xml,
        bankLedger: line.bankLedger,
        skipCheck: Boolean(r.confirmed_not_duplicate),
      });
    }
  }
  return out;
}

/**
 * The connector reports what Tally answered. Only a clear single creation becomes "posted", and what happens to anything else is
 * decided in one place (tallyRetry.ts): proven absent from Tally means a bounded automatic retry; refused or out of retries means a dead
 * letter for a person; anything unclear means held, never retried.
 */
export async function reportResult(
  db: Db,
  c: ConnectorRow,
  id: string,
  input: {
    reply?: unknown;
    error?: unknown;
    verified?: unknown;
    verifyNote?: unknown;
    /** Where the attempt stopped: refused | not_sent | no_reply | reply. Absent from connectors before 1.7.0. */
    phase?: unknown;
    /** What a read-back of the voucher's id found: present | absent | unknown | duplicate. */
    lookup?: unknown;
  },
) {
  const { data: p } = await db
    .from("ca_tally_postings")
    .select("id, ca_firm_id, company_id, status, business_id, attempts")
    .eq("id", id)
    .maybeSingle();
  if (!p || p.ca_firm_id !== c.ca_firm_id)
    throw new PracticeError("not_found", "Unknown entry.");
  const { data: co } = await db
    .from("ca_tally_companies")
    .select("connector_id")
    .eq("id", p.company_id as string)
    .maybeSingle();
  if (co?.connector_id !== c.id)
    throw new PracticeError("not_found", "Unknown entry.");
  if (p.status === "posted") return { status: "posted" };
  if (p.status !== "sent")
    throw new PracticeError(
      "bad_state",
      "This entry is not waiting for a result.",
    );
  const now = new Date().toISOString();
  const reply = typeof input.reply === "string" ? input.reply.slice(0, 20_000) : "";
  const err = typeof input.error === "string" ? input.error.slice(0, 300) : "";
  const phase = (["refused", "not_sent", "no_reply", "reply"] as const).find((x) => x === input.phase) as Phase | undefined;
  const lookup = (["present", "absent", "unknown", "duplicate"] as const).find((x) => x === input.lookup) as Lookup | undefined;
  const note = typeof input.verifyNote === "string" ? input.verifyNote.replace(/\s+/g, " ").slice(0, 240) : "";
  const decision = decideResult({
    reply,
    error: err,
    phase,
    lookup,
    verified: typeof input.verified === "boolean" ? input.verified : undefined,
    verifyNote: note,
    attempts: Math.max(1, Number(p.attempts ?? 1)),
  });
  const base = { firmId: c.ca_firm_id, businessId: p.business_id as string, companyId: p.company_id as string, postingId: id, actorKind: "connector" as const, actor: c.id, replyXml: reply || null };
  const keep = reply.slice(0, 2000) || null;
  if (decision.kind === "posted") {
    const proof = input.verified === true && note ? `${reply.slice(0, 1700)}\n[verified] ${note}` : reply.slice(0, 2000);
    await db.from("ca_tally_postings").update({ status: "posted", posted_at: now, tally_reply: proof || null, last_error: null, next_attempt_at: null, updated_at: now }).eq("id", id).eq("status", "sent");
    await logActivity(db, c.ca_firm_id, p.business_id as string, "recon", "An approved entry was written to Tally.");
    await recordSyncEvent(db, { ...base, event: "posted", detail: decision.why });
    // Read it back: ask the connector for a fresh Day Book at its next check-in, so Recon sees the new voucher and matches it.
    await db.from("ca_tally_connectors").update({ sync_requested_at: now }).eq("id", c.id);
    // And ask for the bank ledger's balance on that date, to compare with the statement. Read only; never blocks or changes the posting.
    { const { data: done } = await db.from("ca_tally_postings").select("ca_firm_id, business_id, company_id, txn_id, bank_ledger, txn_date").eq("id", id).maybeSingle();
      if (done) await (await import("./tallyBalance.server")).requestBalanceCheck(db, done as never); }
    return { status: "posted" };
  }
  if (decision.kind === "requeue") {
    // Proven not in Tally. Same line_key, so the voucher id is unchanged and a retry that met an existing voucher would be recognised.
    await db.from("ca_tally_postings").update({ status: "queued", claimed_at: null, next_attempt_at: nextAttemptAt(decision.delayMinutes), last_error: decision.why.slice(0, 300), tally_reply: keep, updated_at: now }).eq("id", id).eq("status", "sent");
    await recordSyncEvent(db, { ...base, event: "requeued", detail: decision.why });
    return { status: "queued" };
  }
  const dead = decision.kind === "dead";
  await db.from("ca_tally_postings").update({ status: "failed", last_error: decision.why.slice(0, 300), tally_reply: keep, dead_lettered_at: dead ? now : null, next_attempt_at: null, updated_at: now }).eq("id", id).eq("status", "sent");
  await recordSyncEvent(db, { ...base, event: dead ? "dead_lettered" : "held", detail: decision.why });
  return { status: "failed" };
}

/**
 * A person has checked Tally and the entry is there (for example after an interrupted write), so FynHelp should
 * stop treating it as unsent. Only a held (failed) line can be confirmed, and the note is kept in the history.
 */
export async function markPostedByHand(
  db: Db,
  ctx: FirmContext,
  id: string,
  note: string,
) {
  if (!canApprove(ctx))
    throw new PracticeError(
      "forbidden",
      "Only a partner or manager can confirm an entry.",
    );
  const clean = note.replace(/\s+/g, " ").trim().slice(0, 200);
  if (clean.length < 3)
    throw new PracticeError(
      "note_needed",
      "Write a short note, for example 'Checked in Tally, voucher 245 is there'.",
    );
  const now = new Date().toISOString();
  const { data, error } = await db
    .from("ca_tally_postings")
    .update({
      status: "posted",
      posted_at: now,
      last_error: null,
      resolved_note: clean,
      updated_at: now,
    })
    .eq("id", id)
    .eq("ca_firm_id", ctx.firmId)
    .eq("status", "failed")
    .select("business_id");
  if (error) throw new PracticeError("db_error", error.message);
  if (!data?.length)
    throw new PracticeError(
      "not_held",
      "Only an entry that is waiting for a check can be confirmed.",
    );
  await logActivity(
    db,
    ctx.firmId,
    data[0].business_id as string,
    "recon",
    `An entry was confirmed as already in Tally by hand: ${clean}`,
  );
  await recordSyncEvent(db, { firmId: ctx.firmId, businessId: data[0].business_id as string, postingId: id, event: "marked_by_hand", actorKind: "person", actor: ctx.userId, detail: clean });
  return { ok: true };
}

/* ── the company's year: read by the connector, or confirmed by a partner ───────────── */

/** The year the connector read from Tally for each company it reports (1.7.0 and later). Anything not a clean date is ignored. */
export async function ingestCompanyPeriods(db: Db, c: ConnectorRow, info: unknown) {
  if (!Array.isArray(info)) return 0;
  let n = 0;
  for (const raw of info.slice(0, 50)) {
    const o = (raw ?? {}) as Record<string, unknown>;
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (!name || !isIsoDate(o.fyStart)) continue;
    const fyStart = o.fyStart as string;
    const booksFrom = isIsoDate(o.booksFrom) ? (o.booksFrom as string) : null;
    const { data: row } = await db.from("ca_tally_companies").select("id, business_id, fy_start").eq("connector_id", c.id).eq("company_name", name).maybeSingle();
    if (!row) continue;
    const now = new Date().toISOString();
    const before = (row.fy_start as string | null) ?? null;
    await db.from("ca_tally_companies").update({ fy_start: fyStart, fy_end: fyEndOf(fyStart), books_from: booksFrom, period_source: "tally", period_synced_at: now }).eq("id", row.id);
    n++;
    if (before !== fyStart)
      await recordSyncEvent(db, { firmId: c.ca_firm_id, businessId: (row.business_id as string | null) ?? null, companyId: row.id as string, event: "year_read", actorKind: "connector", actor: c.id, detail: `${name}: financial year starts ${fyStart}${booksFrom ? `, books begin ${booksFrom}` : ""}.` });
  }
  return n;
}

/** A partner states the year when the connector cannot read it. A year the connector read from Tally is not overwritten by hand. */
export async function confirmCompanyYear(db: Db, ctx: FirmContext, businessId: string, fyStart: string) {
  if (!canOverride(ctx)) throw new PracticeError("forbidden", "Only a partner can confirm a company's financial year.");
  if (!isIsoDate(fyStart) || fyStart.slice(8) !== "01") throw new PracticeError("bad_date", "Give the first day of the financial year, for example 01-04-2026.");
  const co = await companyFor(db, ctx, businessId);
  if (!co) throw new PracticeError("no_company", "Link this client to a Tally company first.");
  const { data: cur } = await db.from("ca_tally_companies").select("period_source, fy_start").eq("id", co.id).maybeSingle();
  if (cur?.period_source === "tally") throw new PracticeError("read_from_tally", "The connector already read this company's year from Tally. FynHelp uses that.");
  const now = new Date().toISOString();
  const { error } = await db.from("ca_tally_companies").update({ fy_start: fyStart, fy_end: fyEndOf(fyStart), period_source: "person", period_confirmed_by: ctx.userId, period_synced_at: now }).eq("id", co.id);
  if (error) throw new PracticeError("db_error", error.message);
  await recordSyncEvent(db, { firmId: ctx.firmId, businessId, companyId: co.id, event: "year_confirmed", actorKind: "person", actor: ctx.userId, detail: `Financial year confirmed by a partner: ${fyStart} to ${fyEndOf(fyStart)}.` });
  return { ok: true, fyStart, fyEnd: fyEndOf(fyStart) };
}

/* ── check Tally by id: the safe way to decide what to do with a held entry ───────── */

/** A person asks the connector to look for the entry's id in Tally. Only a held entry can be checked. */
export async function requestRecheck(db: Db, ctx: FirmContext, id: string) {
  if (!canApprove(ctx)) throw new PracticeError("forbidden", "Only a partner or manager can check an entry in Tally.");
  const { data, error } = await db.from("ca_tally_postings").update({ recheck_requested_at: new Date().toISOString() }).eq("id", id).eq("ca_firm_id", ctx.firmId).eq("status", "failed").select("business_id, company_id");
  if (error) throw new PracticeError("db_error", error.message);
  if (!data?.length) throw new PracticeError("not_held", "Only an entry that is waiting for a check can be looked up.");
  await recordSyncEvent(db, { firmId: ctx.firmId, businessId: data[0]!.business_id as string, companyId: data[0]!.company_id as string, postingId: id, event: "agent_notice", actorKind: "person", actor: ctx.userId, detail: "Asked the connector to look for this entry's id in Tally." });
  return { ok: true };
}

/** Held entries a person asked to have looked up, for this connector's companies. Each is handed out once. */
export async function claimLookups(db: Db, c: ConnectorRow) {
  if (!tallyPostingEnabled(c.ca_firm_id)) return [];
  const { data: cos } = await db.from("ca_tally_companies").select("id, company_name").eq("connector_id", c.id);
  const byId = new Map((cos ?? []).map((x) => [x.id as string, x.company_name as string]));
  if (!byId.size) return [];
  const { data: rows } = await db
    .from("ca_tally_postings")
    .select("id, company_id, line_key, direction, amount, txn_date, bank_ledger, party_ledger, narration, reference, voucher_kind, splits, recheck_requested_at")
    .eq("ca_firm_id", c.ca_firm_id)
    .eq("status", "failed")
    .in("company_id", [...byId.keys()])
    .limit(MAX_CLAIM * 2);
  const out: { id: string; company: string; xml: string; bankLedger: string }[] = [];
  for (const r of rows ?? []) {
    if (!r.recheck_requested_at) continue;
    const line: ApprovedLine = {
      id: r.line_key as string,
      company: byId.get(r.company_id as string)!,
      date: r.txn_date as string,
      direction: r.direction as "in" | "out",
      amount: Number(r.amount),
      bankLedger: r.bank_ledger as string,
      partyLedger: r.party_ledger as string,
      narration: (r.narration as string) ?? "",
      reference: (r.reference as string | null) ?? null,
      kind: r.voucher_kind === "Contra" ? "Contra" : undefined,
      splits: Array.isArray(r.splits) ? (r.splits as Split[]) : null,
    };
    const { data: won } = await db.from("ca_tally_postings").update({ recheck_requested_at: null }).eq("id", r.id).eq("status", "failed").select("id");
    if (won?.length) out.push({ id: r.id as string, company: line.company, xml: importVoucherXml(line, "import-data"), bankLedger: line.bankLedger });
  }
  return out;
}

/** What the connector found when it looked for a held entry's id. Present and matching: posted. Absent: queued again, once. Anything else stays held. */
export async function reportLookup(db: Db, c: ConnectorRow, id: string, input: { lookup?: unknown; verified?: unknown; verifyNote?: unknown }) {
  const { data: p } = await db.from("ca_tally_postings").select("id, ca_firm_id, company_id, business_id, status, attempts").eq("id", id).maybeSingle();
  if (!p || p.ca_firm_id !== c.ca_firm_id) throw new PracticeError("not_found", "Unknown entry.");
  const { data: co } = await db.from("ca_tally_companies").select("connector_id").eq("id", p.company_id as string).maybeSingle();
  if (co?.connector_id !== c.id) throw new PracticeError("not_found", "Unknown entry.");
  if (p.status !== "failed") return { status: p.status as string };
  const lookup = (["present", "absent", "unknown", "duplicate"] as const).find((x) => x === input.lookup) ?? "unknown";
  const note = typeof input.verifyNote === "string" ? input.verifyNote.replace(/\s+/g, " ").slice(0, 240) : "";
  const now = new Date().toISOString();
  const base = { firmId: c.ca_firm_id, businessId: p.business_id as string, companyId: p.company_id as string, postingId: id, actorKind: "connector" as const, actor: c.id };
  if (lookup === "present" && input.verified === true) {
    await db.from("ca_tally_postings").update({ status: "posted", posted_at: now, last_error: null, tally_reply: `[found by id] ${note}`.slice(0, 2000), dead_lettered_at: null, updated_at: now }).eq("id", id).eq("status", "failed");
    await recordSyncEvent(db, { ...base, event: "posted", detail: `Checked in Tally by its id: it is there and matches. ${note}`.trim() });
    await db.from("ca_tally_connectors").update({ sync_requested_at: now }).eq("id", c.id);
    // And ask for the bank ledger's balance on that date, to compare with the statement. Read only; never blocks or changes the posting.
    { const { data: done } = await db.from("ca_tally_postings").select("ca_firm_id, business_id, company_id, txn_id, bank_ledger, txn_date").eq("id", id).maybeSingle();
      if (done) await (await import("./tallyBalance.server")).requestBalanceCheck(db, done as never); }
    return { status: "posted" };
  }
  if (lookup === "absent") {
    // Proven not in Tally, and a person asked: one more try, counted from the limit so a further failure is handled as usual.
    await db.from("ca_tally_postings").update({ status: "queued", claimed_at: null, next_attempt_at: now, dead_lettered_at: null, attempts: Math.min(Number(p.attempts ?? 1), MAX_AUTO_RETRIES), last_error: "Checked in Tally by its id: it is not there. Queued to be written again.", updated_at: now }).eq("id", id).eq("status", "failed");
    await recordSyncEvent(db, { ...base, event: "requeued", detail: "Checked in Tally by its id at a person's request: not there, so it is queued to be written again." });
    return { status: "queued" };
  }
  const why = lookup === "duplicate" ? "Tally holds more than one entry with this id. Check Tally for a duplicate." : lookup === "present" ? `Tally has an entry with this id, but it does not match: ${note || "no detail"}. Check Tally.` : "The connector could not tell whether Tally holds this entry. Check Tally.";
  await db.from("ca_tally_postings").update({ last_error: why.slice(0, 300), updated_at: now }).eq("id", id).eq("status", "failed");
  await recordSyncEvent(db, { ...base, event: "held", detail: why });
  return { status: "failed" };
}

/* ── manual fallback: the approved entries as a file a person imports into Tally ───── */

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "company";

/**
 * When the connector cannot be used (Tally closed, no connector yet), the entries waiting to be written can be taken as one Tally import
 * file. They then count as "manual": FynHelp will not also write them, and they close when the Day Book shows them. The same guards
 * apply: nothing outside the company's year, nothing the checks refuse. Only entries still waiting (queued) can be taken, never a held one.
 */
export async function exportManualImport(db: Db, ctx: FirmContext, businessId: string) {
  if (!canApprove(ctx)) throw new PracticeError("forbidden", "Only a partner or manager can export entries for Tally.");
  const co = await companyFor(db, ctx, businessId);
  if (!co) throw new PracticeError("no_company", "Link this client to a Tally company first.");
  const period = await companyPeriod(db, co.id);
  const { data: lg } = await db.from("ca_tally_ledgers").select("name, parent").eq("company_id", co.id);
  const existing = (lg ?? []).map((l) => l.name as string);
  const bankLike = (lg ?? []).filter((l) => isBankGroup(l.parent as string | null)).map((l) => l.name as string);
  const { data: rows } = await db
    .from("ca_tally_postings")
    .select("id, line_key, direction, amount, txn_date, bank_ledger, party_ledger, narration, reference, voucher_kind, splits, override_reason")
    .eq("ca_firm_id", ctx.firmId)
    .eq("company_id", co.id)
    .eq("status", "queued")
    .order("txn_date")
    .order("approved_at");
  const messages: string[] = [];
  const skipped: { id: string; why: string }[] = [];
  let count = 0;
  for (const r of rows ?? []) {
    const date = String(r.txn_date);
    const signed = r.override_reason ? new Set<string>() : await signedOffMonths(db, businessId, [date.slice(0, 7)]);
    const verdict = checkPostingDate({ date, period, signedOffMonths: signed });
    if (!verdict.ok) { skipped.push({ id: r.id as string, why: verdict.message }); continue; }
    const line: ApprovedLine = {
      id: r.line_key as string,
      company: co.company_name,
      date,
      direction: r.direction as "in" | "out",
      amount: Number(r.amount),
      bankLedger: r.bank_ledger as string,
      partyLedger: r.party_ledger as string,
      narration: (r.narration as string) ?? "",
      reference: (r.reference as string | null) ?? null,
      kind: r.voucher_kind === "Contra" ? "Contra" : undefined,
      splits: Array.isArray(r.splits) ? (r.splits as Split[]) : null,
    };
    const problems = problemsWith(line, existing, bankLike);
    const xml = problems.length ? "" : importVoucherXml(line, "import-data");
    const sound = xml ? importProblems(xml, co.company_name) : problems;
    if (sound.length) { skipped.push({ id: r.id as string, why: sound[0]! }); continue; }
    // Take it from the connector first: only an entry still queued can switch, so the connector and the file never both have it.
    const { data: won } = await db.from("ca_tally_postings").update({ status: "manual", next_attempt_at: null, updated_at: new Date().toISOString() }).eq("id", r.id).eq("status", "queued").select("id");
    if (!won?.length) continue;
    messages.push(/<TALLYMESSAGE[\s\S]*<\/TALLYMESSAGE>/i.exec(xml)![0]);
    count++;
    await recordSyncEvent(db, { firmId: ctx.firmId, businessId, companyId: co.id, postingId: r.id as string, event: "manual_export", actorKind: "person", actor: ctx.userId, detail: "Exported to a Tally import file. FynHelp will not also write it.", requestXml: xml });
  }
  const xml = count
    ? `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${xmlEscape(co.company_name)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA>${messages.join("")}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`
    : "";
  return { filename: `fynhelp-tally-import-${slug(co.company_name)}-${new Date().toISOString().slice(0, 10)}.xml`, company: co.company_name, xml, count, skipped };
}

/** Entries exported for a hand import are closed once the Day Book shows them: the bank line is matched to a Tally entry. */
export async function settleManualPostings(db: Db, firmId: string, businessId?: string | null) {
  let q = db.from("ca_tally_postings").select("id, txn_id, business_id, company_id").eq("ca_firm_id", firmId).eq("status", "manual");
  if (businessId) q = q.eq("business_id", businessId);
  const { data: rows } = await q.limit(500);
  let settled = 0;
  for (const r of rows ?? []) {
    const { data: t } = await db.from("ca_txns").select("match_status").eq("id", r.txn_id as string).maybeSingle();
    if (t?.match_status !== "matched") continue;
    const now = new Date().toISOString();
    const { data: won } = await db.from("ca_tally_postings").update({ status: "posted", posted_at: now, last_error: null, tally_reply: "[imported by hand] The Day Book now shows this entry.", updated_at: now }).eq("id", r.id).eq("status", "manual").select("id");
    if (!won?.length) continue;
    settled++;
    await recordSyncEvent(db, { firmId, businessId: r.business_id as string, companyId: r.company_id as string, postingId: r.id as string, event: "manual_settled", actorKind: "system", detail: "The Day Book now shows this entry, so the hand import is complete." });
  }
  return settled;
}
