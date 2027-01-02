/**
 * One call that returns everything the v2 practice screens show, already in
 * the shapes the v2 store uses. Figures are never computed here: they come
 * from the agents' stored output.
 */
import { parsePeriod, signedAmount } from "./core";
import { clientMeta, fetchAll, type Db, type FirmContext } from "./db.server";
import { assessIntake, type IntakeFacts } from "./intake/gate";
import { decisionPattern } from "./memory";
import { REASON_LABELS, type ReasonCode } from "./recon/engine";
import { kindOf } from "./exceptionKinds";

const DOC_LIMIT = 300;
/** A server call is cut off after 60 s; anything still "running" after 90 s was cut off. */
const STUCK_MS = 90 * 1000;
export const STUCK_READ_MESSAGE =
  "Reading this file took too long and was stopped. Press Retry to read it again; if it stops again, send the file as CSV or Excel.";
/** Lines kept per document on screen. Reconciliation always uses every line; a file longer than this says so (rowsTruncated). */
const ROWS_PER_DOC = 2000;
const DOCS_PER_BATCH = 10;

type Source = "Manual" | "Gmail" | "WhatsApp" | "Zoho Books" | "Tally";

const channelOf = (
  sourceType: string | null,
  extracted: { source?: string } | null,
): Source => {
  const s = (extracted?.source ?? sourceType ?? "").toLowerCase();
  if (s.includes("gmail") || s === "email") return "Gmail";
  if (s.includes("whatsapp")) return "WhatsApp";
  if (s.includes("zoho")) return "Zoho Books";
  if (s.includes("tally")) return "Tally";
  return "Manual";
};

/** Uploaded → Queued → Processing → Parsed / Needs review / Failed. */
function docStatus(
  extractStatus: string | null,
  reviewState: string,
): "Queued" | "Processing" | "Parsed" | "Needs review" | "Failed" {
  if (extractStatus === "queued") return "Queued";
  if (extractStatus === "processing") return "Processing";
  if (extractStatus === "failed" || reviewState === "failed") return "Failed";
  if (extractStatus === "needs_review") return "Needs review";
  return "Parsed";
}

function chaseStatus(r: {
  status: string;
  escalated_at: string | null;
  chaser_count: number | null;
}): "Open" | "Following Up" | "Escalated" | "Resolved" {
  if (
    r.status === "fulfilled" ||
    r.status === "resolved" ||
    r.status === "cancelled"
  )
    return "Resolved";
  if (r.escalated_at || r.status === "escalated") return "Escalated";
  return (r.chaser_count ?? 0) > 0 ? "Following Up" : "Open";
}

const EXC_COLS = "id, business_id, reason_code, description, detail, amount, status, candidates, txn_id, txn_side, stage_reached, created_at, ca_txns(txn_date, direction, description, counterparty, category)";

const excQuery = (db: Db, firmId: string) => db.from("ca_exceptions").select(EXC_COLS).eq("ca_firm_id", firmId);
type ExcRow = NonNullable<Awaited<ReturnType<ReturnType<typeof excQuery>["limit"]>>["data"]>[number];

/** All open exceptions, paged, and the most recent 500 that are closed; the same shape a single capped query returned. */
async function loadExceptionFeed(db: Db, firmId: string): Promise<{ data: ExcRow[] | null; error: { message: string } | null }> {
  try {
    const open = await fetchAll<ExcRow>((a, b) => excQuery(db, firmId).eq("status", "open").order("created_at", { ascending: false }).order("id").range(a, b) as never, 20_000);
    const closed = await excQuery(db, firmId).neq("status", "open").order("created_at", { ascending: false }).limit(500);
    return { data: [...open, ...((closed.data ?? []) as ExcRow[])], error: closed.error };
  } catch (e) {
    return { data: null, error: { message: (e as Error).message } };
  }
}


/** What the intake gate finds wrong with a file, from the facts kept at arrival and the start of its text. Nothing for a file with no facts (an older upload). */
export function intakeIssuesFor(
  r: { original_filename: string | null; extract_status: string | null; classification?: string | null },
  ex: { intake_facts?: Record<string, unknown> | null; text_preview?: string; statement_period?: { from: string | null; to: string | null } | null; statement_check?: { status?: string; hold?: { reason?: string } | null; headline?: string } | null },
  clientName: string | null,
  clients: { id: string; name: string }[],
  month: string | null,
) {
  if (!ex.intake_facts || r.classification === "reference") return [];
  const sp = ex.statement_period;
  const sc = ex.statement_check;
  const f: IntakeFacts = {
    filename: r.original_filename ?? "this file", bytes: 1, kind: "other", ...(ex.intake_facts as object),
    text: ex.text_preview ?? "",
    stated: sp?.from && sp?.to ? { from: sp.from, to: sp.to } : null,
    check: sc ? { status: sc.status === "fail" ? "fail" : sc.status === "pass" ? "pass" : "na", reason: sc.hold?.reason ?? sc.headline ?? null } : null,
  } as IntakeFacts;
  return assessIntake(f, { month, clientName, otherClients: clients, expectBankStatement: false });
}

export interface RowFilter { start?: string; end?: string; before?: string; after?: string }
export interface LoadedRow { id: string; date: string; particulars: string; amount: number; side: string; matchStatus: string; reconTag?: string | null; counterparty: string | null; reference: string | null }

/**
 * The lines of the given documents, in pages (a response is capped at 1,000 rows), optionally only those inside a date window
 * (start..end) or outside it (before start, after end). The same mapping serves the first screen and the background read of the rest.
 */
export async function loadTxnRows(db: Db, docIds: string[], filter?: RowFilter): Promise<Map<string, LoadedRow[]>> {
  const out = new Map<string, LoadedRow[]>();
  if (!docIds.length) return out;
  const batches = await Promise.all(
    Array.from({ length: Math.ceil(docIds.length / DOCS_PER_BATCH) }, (_, k) => k * DOCS_PER_BATCH).map((i) =>
      fetchAll<{
        id: string; extraction_id: string; txn_date: string; description: string | null; counterparty: string | null; reference: string | null;
        amount: number | string; direction: "in" | "out"; side: string; match_status: string; recon_tag?: string | null; row_index: number | null;
      }>(
        (from, to) => {
          let q = db
            .from("ca_txns")
            .select("id, extraction_id, txn_date, description, counterparty, reference, amount, direction, side, match_status, recon_tag, row_index")
            .in("extraction_id", docIds.slice(i, i + DOCS_PER_BATCH));
          if (filter?.start) q = q.gte("txn_date", filter.start);
          if (filter?.end) q = q.lte("txn_date", filter.end);
          if (filter?.before) q = q.lt("txn_date", filter.before);
          if (filter?.after) q = q.gt("txn_date", filter.after);
          return q.order("extraction_id").order("txn_date").order("row_index").range(from, to);
        },
        ROWS_PER_DOC * DOCS_PER_BATCH,
      ),
    ),
  );
  for (const data of batches) {
    for (const t of data) {
      const list = out.get(t.extraction_id) ?? out.set(t.extraction_id, []).get(t.extraction_id)!;
      if (list.length < ROWS_PER_DOC)
        list.push({
          id: t.id,
          date: t.txn_date,
          // Books show the party first (Ravi Enterprises), then the narration.
          particulars: t.side === "books" && t.counterparty ? `${t.counterparty}${t.description && t.description !== t.counterparty ? ` · ${t.description}` : ""}` : t.description || t.counterparty || "Transaction",
          amount: signedAmount({ amount: Number(t.amount), direction: t.direction }),
          side: t.side,
          matchStatus: t.match_status,
          reconTag: t.recon_tag ?? null,
          counterparty: t.counterparty,
          reference: t.reference,
        });
    }
  }
  return out;
}

/**
 * Money in and out over EVERY line of the given documents, for the panel boxes of a file longer than the lines kept on screen. Read in pages,
 * so a file of 5,000 lines is added up in full and not just its first ROWS_PER_DOC lines (D-069).
 */
export async function loadTxnTotals(db: Db, docIds: string[]): Promise<Map<string, { in: number; out: number; count: number }>> {
  const out = new Map<string, { in: number; out: number; count: number }>();
  for (const id of docIds) {
    const rows = await fetchAll<{ amount: number | string; direction: "in" | "out" }>((from, to) => db.from("ca_txns").select("amount, direction").eq("extraction_id", id).order("id").range(from, to), 100_000);
    const t = { in: 0, out: 0, count: rows.length };
    for (const r of rows) t[r.direction] += Number(r.amount);
    out.set(id, { in: Math.round(t.in * 100) / 100, out: Math.round(t.out * 100) / 100, count: t.count });
  }
  return out;
}

/** The lines of this firm's parsed documents outside a window (or of one document in full), for the background read after the first screen. */
export async function loadRowsOutside(db: Db, ctx: FirmContext, scope: { start?: string; end?: string; docId?: string }): Promise<Record<string, LoadedRow[]>> {
  let q = db.from("ca_document_extractions").select("id, extract_status, txn_count").eq("ca_firm_id", ctx.firmId);
  if (scope.docId) q = q.eq("id", scope.docId);
  const { data } = await q.limit(DOC_LIMIT);
  const ids = ((data ?? []) as { id: string; extract_status: string | null; txn_count: number | null }[]).filter((d) => d.extract_status !== "failed" && d.extract_status !== "queued" && (d.txn_count ?? 1) > 0).map((d) => d.id);
  const filters: (RowFilter | undefined)[] = scope.docId || !scope.start || !scope.end ? [undefined] : [{ before: scope.start }, { after: scope.end }];
  const maps = await Promise.all(filters.map((f) => loadTxnRows(db, ids, f)));
  const merged: Record<string, LoadedRow[]> = {};
  for (const m of maps) for (const [id, rows] of m) merged[id] = (merged[id] ?? []).concat(rows);
  return merged;
}

export async function loadWorkspace(db: Db, ctx: FirmContext, opts: { window?: { start: string; end: string } } = {}) {
  const startedAt = Date.now();
  const f = ctx.firmId;
  const [cRes, xRes, rvRes, eRes, rRes, qRes, evRes, nRes, aRes, runRes, misRes, firmRes, gmailRes, memRes] =
    await Promise.all([
      db
        .from("ca_clients")
        .select(
          "id, business_id, client_name, client_email, client_phone, gstin, notes, do_not_disturb, created_at",
        )
        .eq("ca_firm_id", f)
        // Archived clients keep their history but leave the workspace.
        .neq("client_status", "archived")
        .order("created_at", { ascending: false }),
      db
        .from("ca_document_extractions")
        .select(
          "id, business_id, request_id, original_filename, source_type, classification, extracted, review_state, extract_status, extract_started_at, extract_next_attempt_at, extract_attempts, side, file_kind, error_message, txn_count, review_count, duplicate_count, row_count, created_at, gmail_sender_email, gmail_subject, source_metadata",
        )
        .eq("ca_firm_id", f)
        .order("created_at", { ascending: false })
        .limit(DOC_LIMIT),
      db
        .from("ca_review_items")
        .select(
          "id, business_id, extraction_id, raw_text, proposed, confidence, reason, status, corrected, created_at",
        )
        .eq("ca_firm_id", f)
        .order("created_at", { ascending: false })
        .limit(1000),
      // Every OPEN exception, in pages (a response is capped at 1,000 rows, and a busy firm has more open at once; a screen that showed only
      // the newest 1,000 said "0 open exceptions" for a month whose lines were all marked Exception), plus the latest closed ones for history.
      loadExceptionFeed(db, f),
      db
        .from("ca_reports_log")
        .select(
          "id, business_id, period, period_start, period_end, report_type, content, created_at, signed_off_at, status, input_hash",
        )
        .eq("ca_firm_id", f)
        .order("created_at", { ascending: false })
        .limit(200),
      db
        .from("ca_document_requests")
        .select(
          "id, business_id, title, notes, due_date, status, chaser_count, escalated_at, contact_name, contact_email, contact_phone, next_follow_up_at, period, created_at",
        )
        .eq("ca_firm_id", f)
        .order("created_at", { ascending: false })
        .limit(500),
      db
        .from("ca_chaser_events")
        .select("chaser_id, event_type, note, channel, created_at")
        .eq("ca_firm_id", f)
        .order("created_at", { ascending: true })
        .limit(3000),
      db
        .from("ca_recon_runs")
        .select(
          "business_id, period, matched, unmatched, total_items, run_at, created_at",
        )
        .eq("ca_firm_id", f)
        .order("run_at", { ascending: false })
        .limit(500),
      db
        .from("ca_activity_log")
        .select("id, business_id, action_type, description, created_at")
        .eq("ca_firm_id", f)
        .order("created_at", { ascending: false })
        .limit(200),
      db
        .from("ca_agent_runs")
        .select(
          "id, business_id, agent, trigger, period, subject_id, subject_label, status, attempt, summary, error, detail, started_at, duration_ms",
        )
        .eq("ca_firm_id", f)
        .order("started_at", { ascending: false })
        .limit(200),
      db
        .from("ca_notifications")
        .select("business_id, metadata, created_at")
        .eq("ca_firm_id", f)
        .eq("type", "mis_ready")
        .order("created_at", { ascending: false })
        .limit(200),
      // Firm profile and Gmail status ride along, so the app opens in one round trip.
      db.from("ca_firms").select("firm_name, ca_name, email, city, membership_number, phone, is_test, notification_prefs").eq("id", f).maybeSingle(),
      db.from("ca_gmail_connections").select("id").eq("ca_firm_id", f).eq("is_active", true).limit(1),
      // Decisions the Recon agent learned from the Exception Queue, proposed again for the same lines.
      db
        .from("ca_agent_memory")
        .select("business_id, pattern, lesson, times_taught, updated_at")
        .eq("ca_firm_id", f)
        .eq("kind", "recon_decision")
        .limit(1000),
    ]);

  // An archived client leaves the workspace with everything it owns: its documents, review items and exceptions must not
  // turn up as "Unassigned" on the Documents page. They come back on restore.
  const { data: archivedRows } = await db.from("ca_clients").select("business_id").eq("ca_firm_id", f).eq("client_status", "archived");
  const archived = new Set((archivedRows ?? []).map((r: { business_id: string | null }) => r.business_id).filter((x): x is string => Boolean(x)));
  if (archived.size) {
    const live = <T extends { business_id?: string | null }>(rows: T[] | null) => (rows ?? []).filter((r) => !r.business_id || !archived.has(r.business_id));
    xRes.data = live(xRes.data as never) as never;
    rvRes.data = live(rvRes.data as never) as never;
    eRes.data = live(eRes.data as never) as never;
    rRes.data = live(rRes.data as never) as never;
  }

  const clients = (cRes.data ?? []).map((r) => {
    const meta = clientMeta(r.notes);
    return {
      id: r.business_id ?? r.id,
      name: r.client_name,
      entityType: meta.entityType ?? "Private Limited",
      gstin: r.gstin ?? undefined,
      contactName: meta.contactName || undefined,
      email: r.client_email ?? undefined,
      phone: r.client_phone ?? undefined,
      lastMis: meta.lastMis ?? undefined,
      doNotDisturb: Boolean(r.do_not_disturb),
      statusPageOff: meta.statusPage === false || undefined,
    };
  });

  // Transactions for the listed documents (capped per document for the drawer).
  // Only documents that hold transactions need them read: a held, failed or still-queued file has none, and a large firm's
  // workspace should not wait on pages of rows for files that have nothing to show.
  // At start-up only the month on screen is read (opts.window); the rest follows in the background (see loadRowsOutside).
  const docIds = (xRes.data ?? []).filter((d) => d.extract_status !== "failed" && d.extract_status !== "queued" && ((d.txn_count ?? 1) > 0 || (d.row_count ?? 0) > 0 && !/^(reference|gst_|gstr|tds_|payroll|gateway|tally_masters|loan_statement|invoice_register)/.test(String((d as { classification?: string | null }).classification ?? "")))).map((d) => d.id);
  const txnsByDoc = await loadTxnRows(db, docIds, opts.window ? { start: opts.window.start, end: opts.window.end } : undefined);
  // A file longer than the lines kept on screen gets its money totals over the whole file, so the panel boxes agree with the statement.
  const longDocIds = (xRes.data ?? []).filter((d) => (d.txn_count ?? 0) > ROWS_PER_DOC && docIds.includes(d.id)).map((d) => d.id);
  const totalsByDoc = longDocIds.length ? await loadTxnTotals(db, longDocIds) : new Map<string, { in: number; out: number; count: number }>();

  // Close reads and runs that a timeout cut off, so nothing says "Running" forever.
  const cutoff = Date.now() - STUCK_MS;
  const stuckDocs = (xRes.data ?? []).filter(
    (r) => r.extract_status === "processing" && r.extract_started_at && Date.parse(r.extract_started_at) < cutoff,
  );
  const stuckRuns = (runRes.data ?? []).filter((r) => r.status === "running" && r.started_at && Date.parse(r.started_at) < cutoff);
  if (stuckDocs.length || stuckRuns.length) {
    await Promise.all([
      stuckDocs.length
        ? db
            .from("ca_document_extractions")
            .update({ extract_status: "failed", error_message: STUCK_READ_MESSAGE, extract_next_attempt_at: null })
            .in("id", stuckDocs.map((r) => r.id))
            .eq("extract_status", "processing")
        : null,
      stuckRuns.length
        ? db
            .from("ca_agent_runs")
            .update({ status: "failed", error: "Stopped: the server cut this run off after 60 seconds.", summary: "Timed out", finished_at: new Date().toISOString() })
            .in("id", stuckRuns.map((r) => r.id))
            .eq("status", "running")
        : null,
    ]);
    for (const r of stuckDocs) Object.assign(r, { extract_status: "failed", error_message: STUCK_READ_MESSAGE, extract_next_attempt_at: null });
    for (const r of stuckRuns) Object.assign(r, { status: "failed", error: "Stopped: the server cut this run off after 60 seconds.", summary: "Timed out" });
  }

  // Which documents hold a saved (encrypted) password; only the fact, never the password.
  const withPassword = await (await import("./filePasswords.server")).documentsWithPassword(db, f, (xRes.data ?? []).map((d) => d.id));
  const docName = new Map<string, string>();
  // The month a client was asked for, when a file arrived against a chase or an upload link for it.
  const requestMonth = new Map<string, string>();
  for (const q of qRes.data ?? []) { try { if (q.period) requestMonth.set(q.id, parsePeriod(String(q.period)).start.slice(0, 7)); } catch { /* a period that is not a month */ } }
  const expectedMonth = (requestId: string | null | undefined) => (requestId ? requestMonth.get(requestId) ?? null : null);
  const clientNameOf = new Map((cRes.data ?? []).map((c) => [c.business_id as string, String(c.client_name ?? "")]));
  const clientList = (cRes.data ?? []).map((c) => ({ id: c.business_id as string, name: String(c.client_name ?? "") }));
  const docs = (xRes.data ?? []).map((r) => {
    const ex = (r.extracted ?? {}) as {
      source?: string;
      rows?: { date: string; particulars: string; amount: number }[];
      register?: { kind: string; label: string; entries: number; totals: { label: string; amount: number }[]; groups?: { key: string; amount: number; count: number }[]; note: string };
      sheet_names?: string[];
      sheet_name?: string;
      statement_period?: { from: string | null; to: string | null } | null;
      read_by?: "rules" | "rules_remembered" | "ai" | null;
      duplicate_sources?: { name: string; count: number }[];
      kept_on_reread?: number;
      statement_check?: import("./extract/statementCheck").StatementCheck & { overlap: import("./extract/statementCheck").Overlap | null; hold?: { reason: string; suggested: { id: string; name: string } | null } };
    };
    docName.set(r.id, r.original_filename ?? "Document");
    const rows =
      txnsByDoc.get(r.id) ??
      (r.extract_status ? [] : Array.isArray(ex.rows) ? ex.rows : []);
    return {
      id: r.id,
      name: r.original_filename ?? "Document",
      clientId: r.business_id ?? "",
      source: channelOf(r.source_type, ex),
      status: docStatus(r.extract_status, r.review_state),
      // The day in India, not the UTC day: a file uploaded at 01:40 IST on the 30th arrived on the 30th (D-088).
      date: r.created_at ? new Date(String(r.created_at)).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) : "",
      rows,
      side: r.side ?? undefined,
      kind: r.file_kind ?? undefined,
      error: r.error_message ?? undefined,
      retryAt:
        r.extract_status === "failed" && r.extract_next_attempt_at
          ? String(r.extract_next_attempt_at)
          : undefined,
      attempts: r.extract_attempts ?? 0,
      suggestedClientId:
        (r.source_metadata as { suggested_business_id?: string | null } | null)
          ?.suggested_business_id ?? undefined,
      suggestedBy:
        (r.source_metadata as { suggested_by?: string | null } | null)
          ?.suggested_by ?? undefined,
      txnCount: r.txn_count ?? rows.length,
      // With a window, the rows outside it are simply not loaded yet: that is `rowsPartial`, not a cut-off.
      rowsTruncated: opts.window ? rows.length >= ROWS_PER_DOC : (r.txn_count ?? 0) > rows.length,
      rowsPartial: (r.txn_count ?? 0) > rows.length || undefined,
      moneyTotals: totalsByDoc.get(r.id),
      reviewCount: r.review_count ?? 0,
      duplicateCount: r.duplicate_count ?? 0,
      duplicateSources: ex.duplicate_sources?.length ? ex.duplicate_sources : undefined,
      keptOnReread: ex.kept_on_reread || undefined,
      sender:
        r.gmail_sender_email ??
        (r.source_metadata as { wa_from?: string } | null)?.wa_from ??
        undefined,
      subject: r.gmail_subject ?? undefined,
      register: ex.register ?? undefined,
      statementCheck: ex.statement_check ?? undefined,
      readBy: ex.read_by ?? undefined,
      statementPeriod: ex.statement_period ?? undefined,
      intake: intakeIssuesFor(r, ex, clientNameOf.get(r.business_id ?? "") ?? null, clientList, expectedMonth(r.request_id)),
      passwordSaved: withPassword.has(r.id) || undefined,
      sheetNames: ex.sheet_names,
      sheetChoice: ex.sheet_name,
    };
  });

  const review = (rvRes.data ?? []).map((r) => {
    const p = (r.proposed ?? {}) as {
      date?: string | null;
      amount?: number | null;
      direction?: string | null;
      description?: string;
      counterparty?: string | null;
      reference?: string | null;
    };
    const amount = p.amount
      ? p.direction === "out"
        ? -Math.abs(p.amount)
        : Math.abs(p.amount)
      : 0;
    return {
      id: r.id,
      clientId: r.business_id ?? "",
      docId: r.extraction_id,
      docName: docName.get(r.extraction_id) ?? "Document",
      rawText: r.raw_text ?? "",
      suggestion: {
        // A row whose date could not be read shows no date, never the day it was uploaded: the person must supply it before confirming (D-037).
        date: p.date ?? "",
        particulars: p.description || p.counterparty || "",
        amount,
        counterparty: p.counterparty ?? null,
        reference: p.reference ?? null,
      },
      confidence: Number(r.confidence ?? 0),
      reason: r.reason,
      status: r.status as "open" | "confirmed" | "discarded",
    };
  });

  const learned = new Map<string, { action: string; note: string; times: number; at: string; by: string | null }>();
  const memRows = (memRes.data ?? []) as { business_id: string; pattern: string; lesson: { action: string; note: string; by?: string | null; by_name?: string | null; at?: string }; times_taught: number; updated_at: string }[];
  // Lessons learned before names were stored: look the person up once.
  const missing = [...new Set(memRows.filter((m) => !m.lesson.by_name && m.lesson.by).map((m) => m.lesson.by as string))];
  const names = new Map<string, string>();
  await Promise.all(
    missing.slice(0, 20).map(async (id) => {
      const { data } = await db.auth.admin.getUserById(id).catch(() => ({ data: null }));
      const meta = (data?.user?.user_metadata ?? {}) as { full_name?: string; name?: string };
      const n = meta.full_name || meta.name || data?.user?.email;
      if (n) names.set(id, n);
    }),
  );
  for (const m of memRows)
    learned.set(`${m.business_id}|${m.pattern}`, {
      action: m.lesson.action,
      note: m.lesson.note,
      times: m.times_taught,
      at: m.lesson.at ?? m.updated_at,
      by: m.lesson.by_name ?? (m.lesson.by ? names.get(m.lesson.by) ?? null : null),
    });
  // Lines already approved and sent to Tally: a manual file must not offer them again.
  const exTxnIds = (eRes.data ?? []).map((r) => r.txn_id).filter((x): x is string => Boolean(x));
  const sentTxn = new Set<string>();
  for (let i = 0; i < exTxnIds.length; i += 200) {
    const { data: sent } = await db.from("ca_tally_postings").select("txn_id").in("txn_id", exTxnIds.slice(i, i + 200)).in("status", ["queued", "sent", "posted", "manual"]);
    for (const p of (sent ?? []) as { txn_id: string }[]) sentTxn.add(p.txn_id);
  }
  // Who is handling each exception. Read apart from the main list, so a database that has not had the team-work change yet still loads.
  const workById = new Map<string, { owner_id: string | null; work_status: string | null; due_date: string | null; remark: string | null; review_state: string | null; reviewer_id: string | null; updated_at: string | null }>();
  {
    const w = await Promise.resolve(
      fetchAll<{ id: string; owner_id: string | null; work_status: string | null; due_date: string | null; remark: string | null; review_state: string | null; reviewer_id: string | null; updated_at: string | null }>((a, b) =>
        db.from("ca_exceptions").select("id, owner_id, work_status, due_date, remark, review_state, reviewer_id, updated_at").eq("ca_firm_id", f).order("id").range(a, b) as never,
      ),
    ).then((data) => ({ data, error: null as null })).catch(() => ({ data: null, error: { message: "failed" } }));
    if (!w.error) for (const r of (w.data ?? []) as { id: string; owner_id: string | null; work_status: string | null; due_date: string | null; remark: string | null; review_state: string | null; reviewer_id: string | null; updated_at: string | null }[]) workById.set(r.id, r);
  }
  const exceptions = (eRes.data ?? []).map((r) => {
    const cands = Array.isArray(r.candidates)
      ? (r.candidates as {
          txn_id: string;
          amount: number;
          txn_date: string;
          description: string | null;
          reason: string;
          score: number;
        }[])
      : [];
    let narration = r.description ?? "";
    let legacyCandidates: string[] = [];
    // Rows written by the old browser-side recon stored JSON in description.
    try {
      const parsed = JSON.parse(narration);
      if (parsed && typeof parsed === "object") {
        narration = parsed.n ?? "";
        legacyCandidates = parsed.c ?? [];
      }
    } catch {
      /* plain text */
    }
    const txn = (r as { ca_txns?: { txn_date?: string; direction?: string; description?: string | null; counterparty?: string | null; category?: string | null } | null }).ca_txns;
    const key = txn?.direction && r.txn_side ? decisionPattern({ side: r.txn_side, direction: txn.direction, description: txn.description ?? null, counterparty: txn.counterparty }) : "";
    const precedent = r.status === "open" && key ? learned.get(`${r.business_id}|${key}`) : undefined;
    return {
      id: r.id,
      clientId: r.business_id,
      reason:
        REASON_LABELS[r.reason_code as ReasonCode] ??
        (r.reason_code || "No candidate"),
      reasonCode: r.reason_code,
      amount: Number(r.amount ?? 0),
      date: txn?.txn_date ?? String(r.created_at ?? "").slice(0, 10),
      narration,
      detail: r.detail ?? undefined,
      side: r.txn_side ?? undefined,
      stage: r.stage_reached ?? undefined,
      candidates: cands.length
        ? cands.map(
            (c) =>
              `${c.description ?? "Entry"} · ₹${Number(c.amount).toLocaleString("en-IN")} on ${c.txn_date} (${c.reason})`,
          )
        : legacyCandidates,
      candidateIds: cands.map((c) => c.txn_id),
      candidateAmounts: cands.map((c) => Number(c.amount)),
      txnId: r.txn_id ?? undefined,
      sentToTally: r.txn_id ? sentTxn.has(r.txn_id) : false,
      precedent,
      status: (r.status === "resolved"
        ? "resolved"
        : r.status === "ignored"
          ? "ignored"
          : "open") as "open" | "resolved" | "ignored",
      ...(() => {
        const w = workById.get(r.id);
        const k = kindOf({
          reasonCode: r.reason_code,
          side: (r.txn_side === "books" ? "books" : "bank") as "bank" | "books",
          narration: `${narration} ${txn?.description ?? ""}`.trim(),
          category: txn?.category ?? null,
          amount: Number(r.amount ?? 0),
          candidateAmount: cands.length ? Number(cands[0]!.amount) : null,
        });
        return {
          kind: k.kind,
          kindWhy: k.why,
          ownerId: w?.owner_id ?? null,
          // A line that is no longer open is resolved whatever the team-work record says (its twin may have closed it).
          workStatus: (r.status === "open" ? (w?.work_status ?? "open") : "resolved") as string,
          dueDate: w?.due_date ?? null,
          remark: w?.remark ?? null,
          reviewState: (w?.review_state ?? "none") as string,
          reviewerId: w?.reviewer_id ?? null,
          updatedAt: w?.updated_at ?? null,
        };
      })(),
    };
  });

  const staleIds = await staleReportIds(db, ctx.firmId, (rRes.data ?? []) as ReportRow[]);
  const reports = (rRes.data ?? []).map((r) => {
    const c = (r.content ?? {}) as Record<string, unknown> & {
      signedOffBy?: string;
      correction?: unknown;
    };
    return {
      id: r.id,
      clientId: r.business_id,
      period: r.period ?? "",
      template: r.report_type ?? "Monthly MIS",
      generated: String(r.created_at ?? "").slice(0, 10),
      excluded: (c.excluded as number) ?? 0,
      revenue: (c.revenue as number) ?? 0,
      expenses: (c.expenses as number) ?? 0,
      sources: (c.sources as unknown) ?? { revenue: [], expenses: [] },
      insights: (c.insights as unknown) ?? [],
      variances: (c.variances as unknown) ?? [],
      bankSummary: (c.bankSummary as unknown) ?? [],
      warnings: (c.warnings as string[]) ?? [],
      otherFlows: (c.other_flows as unknown) ?? [],
      gateway: (c.gateway as unknown) ?? null,
      decisions: (c.decisions as unknown) ?? [],
      statutory: (c.statutory as unknown) ?? [],
      signedOffWithOpen: (c.signedOffWithOpen as unknown) ?? null,
      signedOff: r.signed_off_at
        ? {
            by: c.signedOffBy ?? "Partner",
            at: String(r.signed_off_at).slice(0, 10),
          }
        : undefined,
      signoffRequest: (c.signoff_request as { partner_name?: string; partner_user_id?: string; requested_by_name?: string; requested_at?: string; note?: string | null } | null)?.partner_name
        ? {
            partnerName: (c.signoff_request as { partner_name: string }).partner_name,
            partnerUserId: (c.signoff_request as { partner_user_id?: string }).partner_user_id ?? null,
            byName: (c.signoff_request as { requested_by_name?: string }).requested_by_name ?? null,
            at: (c.signoff_request as { requested_at?: string }).requested_at ?? null,
            note: (c.signoff_request as { note?: string | null }).note ?? null,
          }
        : undefined,
      stale: staleIds.has(r.id),
      status: r.status ?? "generated",
      correction: (c.correction as Record<string, string | null> | null)?.note
        ? {
            note: (c.correction as Record<string, string | null>).note,
            at: (c.correction as Record<string, string | null>).at,
            byName: (c.correction as Record<string, string | null>).by_name ?? null,
            resolvedAt: (c.correction as Record<string, string | null>).resolved_at ?? null,
            resolvedByName: (c.correction as Record<string, string | null>).resolved_by_name ?? null,
            resolution: (c.correction as Record<string, string | null>).resolution ?? null,
          }
        : undefined,
    };
  });

  const events = evRes.data ?? [];
  const chases = (qRes.data ?? []).map((r) => {
    let meta: { note?: string; contact?: string; phone?: string; channels?: string } = {};
    try {
      meta = JSON.parse(r.notes ?? "{}");
    } catch {
      meta = { note: r.notes ?? "" };
    }
    return {
      id: r.id,
      clientId: r.business_id,
      type: r.title,
      contact: meta.contact || r.contact_name || r.contact_email || "",
      phone: r.contact_phone || meta.phone || "",
      email: r.contact_email ?? undefined,
      channel: meta.channels === "email" || meta.channels === "whatsapp" || meta.channels === "both" ? meta.channels : undefined,
      due: r.due_date ?? String(r.created_at).slice(0, 10),
      note: meta.note ?? "",
      followUps: r.chaser_count ?? 0,
      status: chaseStatus(r),
      nextFollowUp: r.next_follow_up_at ?? undefined,
      timeline: events
        .filter((e) => e.chaser_id === r.id)
        .map((e) => ({
          at: String(e.created_at).slice(0, 10),
          text: e.note ?? e.event_type,
          agent: "chaser" as const,
        })),
    };
  });

  // Latest recon per client, with counts taken live from the transactions so
  // manual matches and resolved exceptions made after the run are reflected.
  const recon: Record<
    string,
    {
      matched: number;
      exceptions: number;
      bank: number;
      at: string;
      period?: string;
    }
  > = {};
  for (const r of nRes.data ?? []) {
    if (recon[r.business_id]) continue;
    recon[r.business_id] = {
      matched: r.matched ?? 0,
      exceptions: r.unmatched ?? 0,
      bank: r.total_items ?? 0,
      at: String(r.run_at ?? r.created_at ?? "").slice(0, 10),
      period: r.period,
    };
  }
  // Every month's run, newest first per client and month. The close of an EARLIER month must still see that its recon ran, however
  // many later months have been reconciled since.
  const reconByPeriod: Record<string, { matched: number; exceptions: number; bank: number; at: string; period?: string }> = {};
  for (const r of nRes.data ?? []) {
    const k = `${r.business_id}|${r.period}`;
    if (reconByPeriod[k]) continue;
    reconByPeriod[k] = { matched: r.matched ?? 0, exceptions: r.unmatched ?? 0, bank: r.total_items ?? 0, at: String(r.run_at ?? r.created_at ?? "").slice(0, 10), period: r.period };
  }
  await Promise.all(
    Object.entries(recon).map(async ([businessId, summary]) => {
      let p;
      try {
        p = parsePeriod(summary.period ?? "");
      } catch {
        return;
      }
      const bankQ = () =>
        db
          .from("ca_txns")
          .select("id", { count: "exact", head: true })
          .eq("ca_firm_id", f)
          .eq("business_id", businessId)
          .eq("side", "bank")
          .gte("txn_date", p.start)
          .lte("txn_date", p.end);
      const [all, matched, open] = await Promise.all([
        bankQ().neq("match_status", "ignored"),
        bankQ().eq("match_status", "matched"),
        db
          .from("ca_exceptions")
          .select("id", { count: "exact", head: true })
          .eq("ca_firm_id", f)
          .eq("business_id", businessId)
          .eq("status", "open")
          // A decision a person has already explained (accepted as timing) is not one still needed: the same rule as the queue and Close.
          .neq("work_status", "accepted_timing")
          .neq("work_status", "resolved")
          .gte("period_start", p.start)
          .lte("period_end", p.end),
      ]);
      recon[businessId] = {
        ...summary,
        bank: all.count ?? summary.bank,
        matched: matched.count ?? summary.matched,
        exceptions: open.count ?? summary.exceptions,
      };
    }),
  );

  const activity = (aRes.data ?? []).map((r) => ({
    id: r.id,
    clientId: r.business_id ?? "",
    at: String(r.created_at ?? "").slice(0, 10),
    text: r.description ?? r.action_type,
    agent: ["extract", "recon", "narrate", "chaser"].includes(r.action_type)
      ? r.action_type
      : undefined,
  }));

  const agentRuns = (runRes.data ?? []).map((r) => ({
    id: r.id as string,
    clientId: (r.business_id as string | null) ?? "",
    agent: r.agent as string,
    trigger: r.trigger as string,
    period: (r.period as string | null) ?? undefined,
    subjectId: (r.subject_id as string | null) ?? undefined,
    subject: (r.subject_label as string | null) ?? undefined,
    status: r.status as string,
    attempt: (r.attempt as number) ?? 1,
    summary: (r.summary as string | null) ?? "",
    error: (r.error as string | null) ?? undefined,
    retryAt:
      ((r.detail as { retry_at?: string | null } | null)?.retry_at ?? undefined) || undefined,
    memoryReleased:
      (r.detail as { memory_released?: number } | null)?.memory_released ?? 0,
    at: String(r.started_at ?? ""),
    ms: (r.duration_ms as number | null) ?? undefined,
  }));
  const readyForMis = (misRes.data ?? []).map((n) => ({
    clientId: (n.business_id as string | null) ?? "",
    period: String((n.metadata as { period?: string } | null)?.period ?? ""),
  }));

  return {
    firm: {
      id: ctx.firmId,
      name: firmRes.data?.firm_name ?? ctx.firmName,
      role: ctx.role,
      partnerName: (firmRes.data?.ca_name as string | null) ?? null,
      email: (firmRes.data?.email as string | null) ?? null,
      city: (firmRes.data?.city as string | null) ?? "",
      frn: (firmRes.data?.membership_number as string | null) ?? "",
      phone: (firmRes.data?.phone as string | null) ?? "",
      whatsappOk: Boolean(((firmRes.data?.notification_prefs ?? {}) as Record<string, unknown>)["touch_whatsapp_ok"]),
      gmailConnected: Boolean(gmailRes.data?.length),
      isTest: Boolean(firmRes.data?.is_test),
    },
    clients,
    docs,
    review,
    exceptions,
    reports,
    chases,
    recon,
    reconByPeriod,
    activity,
    agentRuns,
    readyForMis,
    dataMonths: await dataMonthsOf(db, ctx.firmId),
    /** Counts and milliseconds only, never data: what the first screen cost, so the gain from reading one month first can be seen. */
    timing: { serverMs: Date.now() - startedAt, docs: docs.length, lines: docs.reduce((n, d) => n + d.rows.length, 0), windowed: Boolean(opts.window) },
  };
}

/**
 * Every month from the firm's first transaction to its last ("2025-03" ... "2026-11"), so any month that has data can be
 * picked in the Period list, however old and however the lines were loaded. At most 120 months.
 */
export async function dataMonthsOf(db: Db, firmId: string): Promise<string[]> {
  const [first, last] = await Promise.all([
    db.from("ca_txns").select("txn_date").eq("ca_firm_id", firmId).order("txn_date", { ascending: true }).limit(1).maybeSingle(),
    db.from("ca_txns").select("txn_date").eq("ca_firm_id", firmId).order("txn_date", { ascending: false }).limit(1).maybeSingle(),
  ]);
  return monthsBetween(first.data?.txn_date as string | undefined, last.data?.txn_date as string | undefined);
}

/** "2025-11-03", "2026-02-10" -> ["2025-11", "2025-12", "2026-01", "2026-02"]. Empty for a missing or reversed range. */
export function monthsBetween(from: string | null | undefined, to: string | null | undefined, max = 120): string[] {
  if (!from || !to || !/^\d{4}-\d{2}/.test(from) || !/^\d{4}-\d{2}/.test(to)) return [];
  let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7));
  const ey = Number(to.slice(0, 4)), em = Number(to.slice(5, 7));
  const out: string[] = [];
  while ((y < ey || (y === ey && m <= em)) && out.length < max) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return out;
}

interface ReportRow {
  id: string;
  business_id: string;
  period_start: string | null;
  period_end: string | null;
  input_hash: string | null;
}

/**
 * Reports whose matched bank lines have changed since they were generated
 * (a revised ledger, a new recon, an unmatch): same fingerprint the report
 * was made from, recomputed from today's data.
 */
async function staleReportIds(db: Db, firmId: string, rows: ReportRow[]): Promise<Set<string>> {
  const out = new Set<string>();
  const checkable = rows.filter((r) => r.input_hash && r.period_start && r.period_end && r.business_id);
  if (!checkable.length) return out;
  const { sha256Hex } = await import("./core");
  const byBiz = new Map<string, ReportRow[]>();
  for (const r of checkable) (byBiz.get(r.business_id) ?? byBiz.set(r.business_id, []).get(r.business_id)!).push(r);
  await Promise.all(
    [...byBiz.entries()].map(async ([biz, list]) => {
      const from = list.reduce((m, r) => (r.period_start! < m ? r.period_start! : m), list[0].period_start!);
      const to = list.reduce((m, r) => (r.period_end! > m ? r.period_end! : m), list[0].period_end!);
      const lines = await fetchAll<{ id: string; amount: number; txn_date: string; direction: string }>((a, b) =>
        db.from("ca_txns").select("id, amount, txn_date, direction").eq("ca_firm_id", firmId).eq("business_id", biz).eq("side", "bank").eq("match_status", "matched").gte("txn_date", from).lte("txn_date", to).order("id").range(a, b) as never,
      );
      for (const r of list) {
        const inPeriod = lines.filter((t) => String(t.txn_date) >= r.period_start! && String(t.txn_date) <= r.period_end!);
        const hash = await sha256Hex(
          new TextEncoder().encode(
            inPeriod
              .map((t) => `${t.id}:${Number(t.amount)}:${t.txn_date}:${t.direction}`)
              .sort()
              .join("|"),
          ),
        );
        if (hash !== r.input_hash) out.add(r.id);
      }
    }),
  );
  return out;
}
