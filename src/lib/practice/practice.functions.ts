/**
 * Practice backend API — TanStack server functions called by the v2 screens.
 *
 * Every function requires a signed-in user, resolves the user's firm on the
 * server and scopes all reads and writes to it. Server modules are imported
 * inside handlers so nothing server-only reaches the browser bundle.
 */
import { leadSchema } from "@/lib/leadSchema";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Db, FirmContext } from "./db.server";

async function withFirm<T>(
  userId: string,
  fn: (db: Db, ctx: FirmContext) => Promise<T>,
): Promise<T> {
  const { adminDb, firmContext } = await import("./db.server");
  const db = await adminDb();
  try {
    const ctx = await firmContext(db, userId);
    return await fn(db, ctx);
  } catch (e) {
    // Surface the human message; codes stay in server logs.
    const err = e as { code?: string; message?: string };
    if (err.code) console.error(`[practice] ${err.code}: ${err.message}`);
    throw new Error(typeof err.message === "string" && err.message ? err.message : "Something went wrong. Please try again.");
  }
}

const uuid = z.string().uuid();
const period = z.string().min(4).max(40);
const side = z.enum(["bank", "books"]);

/* ── workspace ─────────────────────────────────────────── */

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The workspace. With a window (the month on screen), only that month's lines come with it: the rest is read by getPracticeRows. */
export const getPracticeWorkspace = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ start: dateStr, end: dateStr }).partial().optional().parse(d))
  .handler(async ({ context, data }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./workspace.server")).loadWorkspace(db, ctx, data?.start && data?.end ? { window: { start: data.start, end: data.end } } : {}),
    ),
  );

/** Lines outside a window (the rest of the year, read in the background), or one document in full when the drawer opens it. */
export const getPracticeRows = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ start: dateStr.optional(), end: dateStr.optional(), docId: z.string().uuid().optional() }).parse(d))
  .handler(async ({ context, data }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./workspace.server")).loadRowsOutside(db, ctx, data)),
  );

/** Like withFirm, for actions that start new work: paused once the trial or plan has ended. */
async function withWork<T>(userId: string, fn: (db: Db, ctx: FirmContext) => Promise<T>, opts: { newClient?: boolean } = {}): Promise<T> {
  return withFirm(userId, async (db, ctx) => {
    const billing = await import("./billing.server");
    if (opts.newClient) await billing.assertClientRoom(db, ctx.firmId);
    else await billing.assertCanWork(db, ctx.firmId);
    return fn(db, ctx);
  });
}

/* ── clients ───────────────────────────────────────────── */

const clientInput = z.object({
  name: z.string().min(1).max(200),
  entityType: z.string().max(60).optional(),
  gstin: z.string().max(20).optional(),
  contactName: z.string().max(120).optional(),
  email: z.string().max(200).optional(),
  phone: z.string().max(30).optional(),
  doNotDisturb: z.boolean().optional(),
});

export const createPracticeClient = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => clientInput.extend({ id: uuid.optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) =>
      (await import("./clients.server")).createPracticeClient(db, ctx, data),
    { newClient: true }),
  );

export const updatePracticeClient = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        id: uuid,
        patch: clientInput
          .partial()
          .extend({ lastMis: z.string().max(20).optional() }),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./clients.server")).updatePracticeClient(
        db,
        ctx,
        data.id,
        data.patch,
      ),
    ),
  );

export const archivePracticeClient = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid, reason: z.string().max(300).default("") }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./clients.server")).archivePracticeClient(db, ctx, data.id, data.reason)),
  );

/* ── documents / Extract ───────────────────────────────── */

export const registerPracticeUpload = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        storage_path: z.string().min(3).max(500),
        filename: z.string().min(1).max(250),
        mime: z.string().max(120).nullable().optional(),
        business_id: uuid.nullable(),
        source: z.enum(["Manual", "Gmail", "WhatsApp"]).default("Manual"),
        side: side.optional(),
        chase_id: uuid.optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      if (data.business_id) await assertClient(db, ctx, data.business_id);
      const docs = await import("./documents.server");
      const res = await docs.registerDocument(
        db,
        { firmId: ctx.firmId, userId: ctx.userId },
        {
          storage_path: data.storage_path,
          filename: data.filename,
          mime: data.mime ?? null,
          business_id: data.business_id,
          side: data.side ?? null,
          channel: data.source,
          request_id: data.chase_id ?? null,
        },
      );
      const { data: row } = await db
        .from("ca_document_extractions")
        .select(
          "extract_status, txn_count, review_count, duplicate_count, error_message, classification, extracted, business_id, original_filename, created_at",
        )
        .eq("id", res.extraction_id)
        .maybeSingle();
      // The same file already in the firm: say where, so it can be opened or moved here.
      let existing: { id: string; clientId: string | null; clientName: string | null; filename: string; at: string; sameClient: boolean } | null = null;
      if (res.duplicate && row) {
        const bid = (row.business_id as string | null) ?? null;
        const { data: cl } = bid ? await db.from("ca_clients").select("client_name").eq("ca_firm_id", ctx.firmId).eq("business_id", bid).maybeSingle() : { data: null };
        existing = {
          id: res.extraction_id,
          clientId: bid,
          clientName: (cl?.client_name as string | undefined) ?? null,
          filename: String(row.original_filename ?? ""),
          at: String(row.created_at ?? "").slice(0, 10),
          sameClient: bid === (data.business_id ?? null),
        };
      }
      // Which months the file's lines fall in, so the app can say when none is the month on screen.
      const dated = await (await import("./db.server")).fetchAll<{ txn_date: string }>((a, b) => db.from("ca_txns").select("txn_date").eq("extraction_id", res.extraction_id).order("id").range(a, b) as never, 20_000);
      const months: Record<string, number> = {};
      for (const t of dated ?? []) {
        const m = String(t.txn_date ?? "").slice(0, 7);
        if (m) months[m] = (months[m] ?? 0) + 1;
      }
      const register = (row?.extracted as { register?: { label?: string; entries?: number } } | null)?.register ?? null;
      return {
        ...res,
        extract_status: row?.extract_status ?? null,
        txn_count: row?.txn_count ?? null,
        review_count: row?.review_count ?? null,
        duplicate_count: row?.duplicate_count ?? null,
        error_message: row?.error_message ?? null,
        classification: row?.classification ?? null,
        months,
        register: register ? { label: register.label ?? "Register", entries: register.entries ?? 0 } : null,
        existing,
      };
    }),
  );

export const reprocessPracticeDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      const { data: doc } = await db
        .from("ca_document_extractions")
        .select("id")
        .eq("id", data.id)
        .eq("ca_firm_id", ctx.firmId)
        .maybeSingle();
      if (!doc) throw new Error("Document not found.");
      await db
        .from("ca_document_extractions")
        .update({ extract_status: "queued", extract_attempts: 0, extract_next_attempt_at: null })
        .eq("id", data.id);
      return (await import("./documents.server")).processExtraction(
        db,
        data.id,
        { trigger: "user", userId: ctx.userId },
      );
    }),
  );

/** Records a GST reconciliation result in the client's Activity. The files themselves are kept as the client's documents. */
/**
 * Reads a signed audited Balance Sheet or Profit and Loss PDF (text layer) into figures. Code only: no AI is used, and the result is
 * proved by the caller (the statements must add up) before it is compared with anything.
 */
export const readAuditedPdf = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ base64: z.string().min(100).max(12_000_000) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async () => {
      const { pdfText } = await import("./files.server");
      const { readStatement } = await import("./audited");
      const bytes = Uint8Array.from(Buffer.from(data.base64, "base64"));
      const { text } = await pdfText(bytes);
      if (text.replace(/\s/g, "").length < 200) return { ok: false as const, reason: "This PDF has no text layer (a scan). Upload the PDF the auditor signed digitally, or send the figures in Excel." };
      const kind = /profit\s+and\s+loss/i.test(text) && !/balance\s+sheet\s+as\s+(on|at)/i.test(text.slice(0, 1500)) ? "profit_and_loss" : /balance\s+sheet/i.test(text) ? "balance_sheet" : /profit\s+and\s+loss/i.test(text) ? "profit_and_loss" : null;
      if (!kind) return { ok: false as const, reason: "This does not look like a Balance Sheet or a Profit and Loss statement." };
      return { ok: true as const, statement: readStatement(text, kind) };
    }),
  );

/** Form 26AS / Annual Tax Statement PDF read by code: each deductor's lines are re-added against its own total before anything is compared. */
export const read26asPdf = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ base64: z.string().min(100).max(12_000_000) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async () => {
      const { pdfText } = await import("./files.server");
      const { read26as, prove26as } = await import("./tax/tds");
      const { text } = await pdfText(Uint8Array.from(Buffer.from(data.base64, "base64")));
      if (text.replace(/\s/g, "").length < 200) return { ok: false as const, reason: "This PDF has no text layer. Download the Annual Tax Statement PDF from the income tax portal (TRACES) rather than scanning it." };
      const a = read26as(text);
      if (!a.deductors.length) return { ok: false as const, reason: a.notes[0] ?? "No deductor found in Part I." };
      return { ok: true as const, as26: a, checks: prove26as(a) };
    }),
  );

/** Sales and purchase registers read from a client's Tally Day Books, for the GST returns check. */
export const getTallyGstBooks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, month: z.string().regex(/^\d{4}-\d{2}$/) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./gstTally.server")).tallyGstBooks(db, ctx, data.business_id, data.month);
    }),
  );

/** Review checks on a client's prepared books (cash day by day, adjustment entries, ledger map). Read-only. */
export const runPracticeReviewChecks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, opening_cash: z.number().finite().nullable().optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./reviewChecks.server")).runReviewChecks(db, ctx, data.business_id, { openingCash: data.opening_cash ?? null });
    }),
  );

/** Year-end checks (sales against GSTR-1, reverse charge, AIS, chart of accounts, accounts opened, unchanged and closed by journal) from the client's own files. Read-only. */
export const getPracticeYearChecks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./yearChecks.server")).clientYearChecks(db, ctx, data.business_id);
    }),
  );

/** The client's purchase register built from the Day Book purchase vouchers, for the GSTR-2B check when no register was uploaded. Read-only. */
export const getPracticeDayBookPurchases = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./gstFiles.server")).clientDayBookPurchases(db, ctx, data.business_id);
    }),
  );

/** The vouchers that touch the GST ledgers, for checking the set-off entry and reverse charge against the returns. Read-only. */
export const getGstLedgerVouchers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./reviewChecks.server")).gstLedgerVouchers(db, ctx, data.business_id);
    }),
  );

/** The ledger map for a client: suggestions, with a partner's confirmed choice replacing a suggestion. */
export const getPracticeLedgerMap = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      const q = await import("./qcStore.server");
      await q.logAccess(db, ctx, "read", "ledger map", data.business_id);
      return q.getLedgerMap(db, ctx, data.business_id);
    }),
  );

export const confirmPracticeLedgerMap = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, items: z.array(z.object({ ledger: z.string().min(1).max(300), family: z.string().min(1).max(40), gst_head: z.string().max(10).nullable().optional(), rate: z.number().nullable().optional(), rcm_category: z.string().max(60).nullable().optional(), tds_section: z.string().max(20).nullable().optional(), itc_eligibility: z.string().max(40).nullable().optional() })).min(1).max(2000) }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./qcStore.server")).confirmLedgers(db, ctx, data.business_id, data.items);
    }),
  );

export const savePracticePartyMaster = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, parties: z.array(z.object({ party: z.string().min(1).max(300), aliases: z.array(z.string().max(300)).max(20), gstin: z.string().max(15).nullable(), pan: z.string().max(10).nullable() })).min(1).max(5000) }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./qcStore.server")).savePartyMaster(db, ctx, data.business_id, data.parties);
    }),
  );

export const getPracticeReadiness = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, month: z.string().regex(/^\d{4}-\d{2}$/), fy: z.string().regex(/^\d{4}-\d{2}$/) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./qcStore.server")).getInputStates(db, ctx, data.business_id, data.month, data.fy);
    }),
  );

/** The GST reports a client already has on file, for the GST page to preload. */
export const getPracticeGstFiles = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./gstFiles.server")).clientGstFiles(db, ctx, data.business_id);
    }),
  );

export const getPracticeBooksConnection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, month: z.string().regex(/^\d{4}-\d{2}$/) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./booksConnection.server")).booksConnection(db, ctx, data.business_id, data.month);
    }),
  );

export const syncPracticeBooks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, month: z.string().regex(/^\d{4}-\d{2}$/) }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./booksConnection.server")).syncBooksNow(db, ctx, data.business_id, data.month);
    }),
  );

export const markPracticeInput = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, key: z.string().min(1).max(60), month: z.string().regex(/^\d{4}-\d{2}$/), fy: z.string().regex(/^\d{4}-\d{2}$/), status: z.enum(["received", "not_applicable", "missing"]), note: z.string().max(300).nullable().optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./qcStore.server")).markInput(db, ctx, data.business_id, data.key, data.month, data.fy, data.status, data.note);
    }),
  );

/** Records an export or download made in the browser (a working paper), so the audit log covers more than creates. */
export const logPracticeAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid.nullable().optional(), action: z.enum(["read", "download", "export"]), subject: z.string().min(1).max(300) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      await (await import("./qcStore.server")).logAccess(db, ctx, data.action, data.subject, data.business_id ?? null);
      return { ok: true };
    }),
  );

export const lockPracticePeriod = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, period: z.string().regex(/^\d{4}-\d{2}$/) }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./qcStore.server")).lockPeriod(db, ctx, data.business_id, data.period);
    }),
  );

export const getPracticePeriodStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, period: z.string().regex(/^\d{4}-\d{2}$/) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./qcStore.server")).periodStatus(db, ctx, data.business_id, data.period);
    }),
  );

/** Whether writing to Tally is allowed on this deployment. It is off for the QC offering; the screens that write are hidden when it is. */
export const getPostingMode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withWork(context.userId, async (_db, ctx) => ({ tally: (await import("./posting")).tallyPostingEnabled(ctx.firmId) })),
  );

export const saveGstResult = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, summary: z.string().min(3).max(900) }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      const { assertClient, logActivity } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      await logActivity(db, ctx.firmId, data.business_id, "gst", data.summary);
      return { ok: true };
    }),
  );

/**
 * Reads again the documents of this firm whose automatic retry time has passed. The retry never depends on an outside scheduler:
 * an open workspace asks for it. A few at a time, so one call stays well inside the server's time limit.
 */
export const retryDuePracticeDocuments = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withWork(context.userId, async (db, ctx) => {
      const { MAX_EXTRACT_ATTEMPTS } = await import("./orchestrate");
      const now = new Date().toISOString();
      const { data } = await db
        .from("ca_document_extractions")
        .select("id")
        .eq("ca_firm_id", ctx.firmId)
        .eq("extract_status", "failed")
        .lte("extract_next_attempt_at", now)
        .lt("extract_attempts", MAX_EXTRACT_ATTEMPTS)
        .order("extract_next_attempt_at", { ascending: true })
        .limit(1);
      const { processExtraction } = await import("./documents.server");
      let done = 0;
      for (const row of data ?? []) {
        await processExtraction(db, row.id, { trigger: "retry", userId: ctx.userId });
        done++;
      }
      // Documents an older reader left failed or in review are read once by the current reader. The version is written afterwards
      // whatever the outcome, so a file that still cannot be read is not tried again on every visit.
      if (!done) {
        const { READER_VERSION } = await import("./orchestrate");
        const { data: stale } = await db
          .from("ca_document_extractions")
          .select("id, extracted, txn_count, row_count")
          .eq("ca_firm_id", ctx.firmId)
          .in("extract_status", ["failed", "needs_review"])
          .limit(30);
        // Audit rule: a read that worked is never repeated by itself. A file that already filed lines (even with some rows waiting for a person) was
        // read; only a file that yielded nothing is offered to the newer reader. A person can still ask for "Read again" on any file.
        const todo = ((stale ?? []) as { id: string; extracted: { reader_version?: number } | null; txn_count?: number | null; row_count?: number | null }[])
          .filter((r) => (r.extracted?.reader_version ?? 0) < READER_VERSION)
          .filter((r) => !(Number(r.txn_count ?? 0) > 0 || Number(r.row_count ?? 0) > 0))
          .slice(0, 2);
        for (const row of todo) {
          await db.from("ca_document_extractions").update({ extract_status: "queued", extract_attempts: 0, extract_next_attempt_at: null }).eq("id", row.id);
          await processExtraction(db, row.id, { trigger: "retry", userId: ctx.userId });
          const { data: after } = await db.from("ca_document_extractions").select("extracted").eq("id", row.id).maybeSingle();
          await db.from("ca_document_extractions").update({ extracted: { ...((after?.extracted as Record<string, unknown> | null) ?? {}), reader_version: READER_VERSION } }).eq("id", row.id);
          done++;
        }
      }
      return { retried: done };
    }),
  );

/** One tap on a held file: the exact reason, in plain words, as a chase to the client. */
export const askPracticeClientToResend = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ document_id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => (await import("./intake/resend.server")).askClientToResend(db, ctx, data.document_id)),
  );

/** Partner only: show or hide the client's view of their month on their upload link. */
export const setPracticeClientStatusPage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, on: z.boolean() }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => (await import("./clientStatus.server")).setClientStatusPage(db, ctx, data.business_id, data.on)),
  );

/** Purchase invoices as PDF or photo: read, then proved by code. Nothing is stored; the bytes are read in memory and the result comes back. */
export const readPracticeInvoices = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({
      business_id: uuid.optional(),
      files: z.array(z.object({ name: z.string().min(1).max(200), mime: z.string().max(100), base64: z.string().max(11_500_000) })).min(1).max(12),
    }).refine((v) => v.files.reduce((n, f) => n + f.base64.length, 0) <= 24_000_000, "Send fewer or smaller files at a time.").parse(d),
  )
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      const { readInvoiceFile } = await import("./invoice/readFile.server");
      const { practiceLlm, withinAiCap } = await import("./llm.server");
      let ownGstin: string | null = null;
      if (data.business_id) {
        const { data: c } = await db.from("ca_clients").select("gstin").eq("ca_firm_id", ctx.firmId).eq("business_id", data.business_id).maybeSingle();
        ownGstin = (c as { gstin?: string | null } | null)?.gstin ?? null;
      }
      const llm = (await withinAiCap(db, ctx.firmId)) ? practiceLlm({ timeoutMs: 40_000, budgetMs: 50_000 }) : null;
      const results = [];
      for (const f of data.files) results.push(await readInvoiceFile(new Uint8Array(Buffer.from(f.base64, "base64")), f.name, f.mime, { llm, ownGstin }));
      return { results };
    }),
  );

/* ── Precision audit: a partner checks a sample of what Recon matched on its own ── */

export const startPracticePrecisionSample = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, period }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./precision.server")).startSample(db, ctx, data.business_id, data.period);
    }),
  );

export const markPracticePrecisionAudit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ audit_id: uuid, verdict: z.enum(["right", "wrong"]), note: z.string().max(500).optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => (await import("./precision.server")).markAudit(db, ctx, data.audit_id, data.verdict, data.note)),
  );

export const getPracticePrecisionSample = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ sample_id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./precision.server")).getSample(db, ctx, data.sample_id)),
  );

export const getPracticePrecision = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid.optional(), period: period.optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./precision.server")).precisionSummary(db, ctx, { businessId: data.business_id ?? null, period: data.period })),
  );

/** What FynHelp handled in a month: percent matched automatically, decisions left, estimated hours saved. Firm-wide or one client. */
export const getPracticeValue = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ period, business_id: uuid.optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./value.server")).periodValue(db, ctx, data.period, data.business_id ?? null)),
  );

/** A partner or manager reads the saved password of a locked file the client sent. Every reading is logged with who did it. */
export const revealFilePassword = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      if (!["owner", "admin", "partner", "manager"].includes(ctx.role)) throw new Error("Only a partner or manager can see a client's file password.");
      const { data: doc } = await db.from("ca_document_extractions").select("id, business_id, original_filename").eq("id", data.id).eq("ca_firm_id", ctx.firmId).maybeSingle();
      if (!doc) throw new Error("Document not found.");
      const { getFilePassword } = await import("./filePasswords.server");
      const password = await getFilePassword(db, data.id);
      if (!password) throw new Error("No password is saved for this file.");
      const { logActivity } = await import("./db.server");
      const { actorName } = await import("./close/close.server");
      const who = await actorName(db, ctx.userId);
      await logActivity(db, ctx.firmId, doc.business_id as string | null, "team", `${who} viewed the password of ${doc.original_filename ?? "a locked file"}.`);
      return { password };
    }),
  );

/**
 * A statement was held because it looks like another client's. A partner or manager says it does belong to this client: the
 * statement is read again and filed.
 */
export const confirmStatementOwner = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      if (!["owner", "admin", "partner", "manager"].includes(ctx.role)) throw new Error("Only a partner or manager can confirm a statement belongs to this client.");
      const { data: doc } = await db.from("ca_document_extractions").select("id, extracted").eq("id", data.id).eq("ca_firm_id", ctx.firmId).maybeSingle();
      if (!doc) throw new Error("Document not found.");
      await db
        .from("ca_document_extractions")
        .update({ extracted: { ...((doc.extracted as Record<string, unknown> | null) ?? {}), owner_confirmed: true }, extract_status: "queued", extract_attempts: 0, extract_next_attempt_at: null })
        .eq("id", data.id);
      return (await import("./documents.server")).processExtraction(db, data.id, { trigger: "user", userId: ctx.userId });
    }),
  );

/** A person picks which sheet of an Excel file with several sheets to read (empty = let FynHelp choose). The file is read again. */
export const chooseDocumentSheet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid, sheet: z.string().max(200).nullable() }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      const { data: doc } = await db.from("ca_document_extractions").select("id, extracted").eq("id", data.id).eq("ca_firm_id", ctx.firmId).maybeSingle();
      if (!doc) throw new Error("Document not found.");
      const ex = { ...((doc.extracted as Record<string, unknown> | null) ?? {}) };
      if (data.sheet) ex.sheet_name = data.sheet;
      else delete ex.sheet_name;
      await db.from("ca_document_extractions").update({ extracted: ex, extract_status: "queued", extract_attempts: 0, extract_next_attempt_at: null }).eq("id", data.id);
      return (await import("./documents.server")).processExtraction(db, data.id, { trigger: "user", userId: ctx.userId });
    }),
  );

/**
 * Opens a password-protected PDF or Excel file with the password the person typed, and reads it. The password is used for this
 * one read in memory: it is not saved, not logged, and not sent to the AI. Tries are limited per document.
 */
export const unlockPracticeDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid, password: z.string().min(1).max(128) }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      const { data: doc } = await db
        .from("ca_document_extractions")
        .select("id")
        .eq("id", data.id)
        .eq("ca_firm_id", ctx.firmId)
        .maybeSingle();
      if (!doc) throw new Error("Document not found.");
      const { enforceRateLimit, POLICIES } = await import("@/lib/rateLimit.server");
      await enforceRateLimit(POLICIES.passwordTry, `${ctx.firmId}:${data.id}`, "Too many password tries for this file. Wait a while, or ask the sender for an unlocked copy.");
      await db
        .from("ca_document_extractions")
        .update({ extract_status: "queued", extract_attempts: 0, extract_next_attempt_at: null })
        .eq("id", data.id);
      return (await import("./documents.server")).processExtraction(db, data.id, { trigger: "user", userId: ctx.userId, password: data.password });
    }),
  );

/** Discards all open review lines of a document in one server action. */
export const discardPracticeReviewForDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./documents.server")).discardOpenReviewForDocument(db, ctx, data.id)),
  );

export const assignPracticeDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ id: uuid, business_id: uuid, side: side.optional() }).parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./documents.server")).assignDocument(
        db,
        ctx,
        data.id,
        data.business_id,
        data.side,
      );
    }),
  );

export const getPracticeDocumentUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./documents.server")).documentUrl(db, ctx, data.id),
    ),
  );

/* ── Review Queue ──────────────────────────────────────── */

export const resolvePracticeReview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        id: uuid,
        action: z.enum(["confirm", "discard"]),
        patch: z
          .object({
            date: z.string().min(6).max(20),
            amount: z
              .number()
              .finite()
              .refine((n) => n !== 0, "Amount cannot be zero"),
            particulars: z.string().max(500),
            counterparty: z.string().max(200).nullable().optional(),
            reference: z.string().max(100).nullable().optional(),
          })
          .optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const result = await (await import("./documents.server")).resolveReviewItem(
        db,
        ctx,
        data.id,
        data.action,
        data.patch,
      );
      // A confirmed line can complete its month: let Recon pick it up now.
      const txnId = (result as { txn_id?: string | null }).txn_id;
      if (data.action === "confirm" && txnId) {
        const orch = await import("./orchestrator.server");
        await orch.afterReviewConfirmed(db, ctx.firmId, txnId).catch(() => null);
      }
      return result;
    }),
  );

/* ── Recon + Exception Queue ───────────────────────────── */

export const runPracticeRecon = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, period, fresh: z.boolean().optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      const orch = await import("./orchestrator.server");
      if (data.fresh) {
        if (!["owner", "admin", "partner", "manager"].includes(ctx.role)) throw new Error("Only a partner or manager can start a period over.");
        await (await import("./recon.server")).resetAutoMatches(db, ctx, data.business_id, data.period);
      }
      const { parsePeriod } = await import("./core");
      const label = parsePeriod(data.period).label;
      const summary = await orch.withRun(
        db,
        { firmId: ctx.firmId, businessId: data.business_id, agent: "recon", trigger: "user", period: label, userId: ctx.userId },
        async () => (await import("./recon.server")).runRecon(db, ctx, data.business_id, data.period),
        (s) => ({ summary: s.message, detail: { run_id: s.run_id, matched_by_stage: s.matched_by_stage, exceptions: s.exceptions_by_reason } }),
      );
      await orch.afterRecon(db, ctx.firmId, data.business_id, label).catch(() => false);
      return summary;
    }),
  );

export const reopenPracticeException = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const recon = await import("./recon.server");
      const res = await recon.reopenException(db, ctx, data.id);
      await (await import("./exceptionWork.server")).followResolution(db, ctx, data.id, "reopened");
      const { data: ex } = await db.from("ca_exceptions").select("business_id, period_start, period_end").eq("id", data.id).maybeSingle();
      if (ex?.business_id) await recon.refreshOpenReasons(db, ctx, ex.business_id, ex.period_start ? String(ex.period_start) : null, ex.period_end ? String(ex.period_end) : null).catch(() => undefined);
      return res;
    }),
  );

export const resolvePracticeException = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        id: uuid,
        action: z.enum(["match", "reconciled_external", "ignore"]),
        counterpart_ids: z.array(uuid).max(20).optional(),
        note: z.string().max(500).optional(),
        allow_difference: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) =>
    {
      const result = await (await import("./recon.server")).resolveException(
        db,
        ctx,
        data.id,
        data.action,
        data.counterpart_ids,
        data.note,
        { allowDifference: data.allow_difference },
      );
      await (await import("./exceptionWork.server")).followResolution(db, ctx, data.id, data.action === "ignore" ? "ignored" : "resolved", data.note);
      // Clearing the last exception can make the month ready for its MIS.
      const { data: ex } = await db
        .from("ca_exceptions")
        .select("business_id, period_start, period_end")
        .eq("id", data.id)
        .maybeSingle();
      if (ex?.business_id && ex.period_start && ex.period_end) {
        // The other open lines may have pointed at the entry just used: explain them again.
        await (await import("./recon.server"))
          .refreshOpenReasons(db, ctx, ex.business_id, String(ex.period_start), String(ex.period_end))
          .catch(() => undefined);
        const { parsePeriod } = await import("./core");
        const orch = await import("./orchestrator.server");
        await orch
          .afterRecon(db, ctx.firmId, ex.business_id, parsePeriod(String(ex.period_start).slice(0, 7)).label)
          .catch(() => false);
      }
      return result;
    }),
  );

export const reversePracticeMatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ id: uuid, note: z.string().max(500).optional() }).parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./recon.server")).reverseMatch(
        db,
        ctx,
        data.id,
        data.note,
      ),
    ),
  );

export const unmatchPracticeMatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid, note: z.string().min(1).max(500) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./recon.server")).unmatchFromRecon(db, ctx, data.id, data.note)),
  );

export const getPracticeTransactionHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./recon.server")).transactionHistory(db, ctx, data.id),
    ),
  );

/* ── Narrate / MIS ─────────────────────────────────────── */

const template = z.enum([
  "Monthly MIS",
  "Bank Reconciliation Summary",
  "Key Variances",
  "Working Paper",
  "Exception and Review Summary",
]);

export const generatePracticeReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ business_id: uuid, period, template }).parse(d),
  )
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) =>
      (await import("./orchestrator.server")).withRun(
        db,
        {
          firmId: ctx.firmId,
          businessId: data.business_id,
          agent: "narrate",
          trigger: "user",
          period: data.period,
          subjectLabel: data.template,
          userId: ctx.userId,
        },
        async () =>
          (await import("./narrate.server")).generateReport(
            db,
            ctx,
            data.business_id,
            data.period,
            data.template,
          ),
        (r) => ({
          summary: `${r.template} generated for ${r.period}`,
          detail: { report_id: r.id },
        }),
      ),
    ),
  );

export const getPracticeNumberSources = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        report_id: uuid,
        key: z.string().min(1).max(120),
        page: z.number().int().min(0).max(1000).default(0),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./narrate.server")).numberSources(
        db,
        ctx,
        data.report_id,
        data.key,
        data.page,
      ),
    ),
  );

export const requestPracticeSignoff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid, partnerMemberId: uuid, note: z.string().max(500).optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./narrate.server")).requestSignoff(db, ctx, data.id, data.partnerMemberId, data.note ?? "")),
  );

export const signOffPracticeReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        id: uuid,
        by: z.string().min(1).max(120),
        note: z.string().max(1000).optional(),
        acknowledge_open: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./narrate.server")).signOffReport(
        db,
        ctx,
        data.id,
        data.by,
        data.note,
        { acknowledgeOpen: data.acknowledge_open },
      ),
    ),
  );

export const markPracticeReportCorrected = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid, what: z.string().max(500).optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./narrate.server")).markCorrected(db, ctx, data.id, data.what)),
  );

export const requestPracticeReportCorrection = createServerFn({
  method: "POST",
})
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ id: uuid, note: z.string().min(1).max(1000) }).parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./narrate.server")).requestCorrection(
        db,
        ctx,
        data.id,
        data.note,
      ),
    ),
  );

/* ── Chaser ────────────────────────────────────────────── */

export const createPracticeChase = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        business_id: uuid,
        type: z.string().min(1).max(200),
        contact: z.string().min(1).max(200),
        email: z.string().email().max(254).optional(),
        phone: z.string().max(30).optional(),
        due: z.string().max(20).nullable().optional(),
        note: z.string().max(1000).optional(),
        period: z.string().max(40).nullable().optional(),
        channels: z.enum(["email", "whatsapp", "both"]).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) =>
      (await import("./chaser.server")).createChase(db, ctx, data, { sendNow: true }),
    ),
  );

export const sendPracticeFollowUp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ id: uuid, channel: z.enum(["Email", "WhatsApp"]) }).parse(d),
  )
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) =>
      (await import("./chaser.server")).sendFollowUp(
        db,
        ctx,
        data.id,
        data.channel,
      ),
    ),
  );

export const setPracticeChaseStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        id: uuid,
        status: z.enum(["Resolved", "Open", "Escalated"]),
        note: z.string().max(500).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./chaser.server")).setChaseStatus(
        db,
        ctx,
        data.id,
        data.status,
        data.note,
      ),
    ),
  );

/** The client promised the document by a date: pause follow-ups until the day after. */
export const snoozePracticeChase = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid, promised_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./chaser.server")).snoozeChase(db, ctx, data.id, data.promised_on),
    ),
  );

/** Runs this firm's due follow-ups now (the scheduler does this every 15 minutes anyway). */
export const runPracticeFollowUpsNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withWork(context.userId, async (_db, ctx) =>
      (await import("./chaser.server")).runDueFollowups(new Date(), ctx.firmId),
    ),
  );

/* ── WhatsApp intake settings ──────────────────────────── */

export const getPracticeWhatsappStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./whatsapp.server")).whatsappStatus(db, ctx),
    ),
  );

/** Checks token, number, webhook settings and the chase template, and says which fails. */
export const checkPracticeWhatsapp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./whatsapp.server")).whatsappHealth(db, ctx),
    ),
  );

/** What each stage of a chase will send (template name, status at Meta, buttons), for Settings. */
export const getPracticeWhatsappTemplates = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { resolveSender } = await import("./whatsappSend.server");
      const r = await resolveSender(db, ctx.firmId);
      const { stagesView } = await import("./whatsappTemplates.server");
      return { test: r.test, shared: r.sender?.shared ?? false, stages: r.sender ? await stagesView(r.sender) : await stagesView(null) };
    }),
  );

export const connectPracticeWhatsapp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        phone_number_id: z.string().min(6).max(30),
        display_phone: z.string().max(30).optional(),
        /** Only for a number on the firm's own Meta business account. Stored encrypted. */
        access_token: z.string().min(20).max(1000).optional(),
        waba_id: z.string().max(30).optional(),
        /** The firm's own Meta app secret, so Meta's webhooks for that number can be verified. */
        app_secret: z.string().min(10).max(200).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { canSignOff } = await import("./db.server");
      if (!canSignOff(ctx)) throw new Error("Only a partner can connect the firm's WhatsApp number.");
      return (await import("./whatsapp.server")).connectWhatsappNumber(
        db,
        ctx,
        data.phone_number_id,
        data.display_phone,
        { accessToken: data.access_token, wabaId: data.waba_id, appSecret: data.app_secret },
      );
    }),
  );

/* ── practice (firm) ───────────────────────────────────── */

/**
 * Creates the signed-in user's practice on first run, or updates it. Runs on
 * the server so onboarding does not depend on browser-side insert policies.
 */
export const savePracticeFirm = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        name: z.string().max(200).optional(),
        city: z.string().max(100).optional(),
        frn: z.string().max(40).optional(),
        email: z.string().max(200).optional(),
        partnerName: z.string().max(120).optional(),
        /** The partner's mobile number, and whether they agreed to WhatsApp help and trial updates. */
        phone: z.string().max(24).optional(),
        whatsappOk: z.boolean().optional(),
        /** Sent by the Settings page: an edit, not joining during onboarding. */
        settings: z.boolean().optional(),
        /** First and last click campaign tags. Used only when the firm is created. */
        lead: leadSchema.optional(),
        /** Optional: the handle of the FynHelp person who helped (the sign-up form's last, optional question). */
        helpedBy: z.string().max(40).optional(),
        /** First-touch source from the browser. Used only when the firm is created. */
        attribution: z
          .object({
            channel: z.enum(["paid-search", "paid-social", "organic-search", "organic-social", "ai-search", "email", "referral", "direct", "other"]),
            source: z.string().max(100).optional(),
            medium: z.string().max(100).optional(),
            campaign: z.string().max(100).optional(),
            content: z.string().max(100).optional(),
            term: z.string().max(100).optional(),
            landing: z.string().max(200).optional(),
            referrerHost: z.string().max(100).optional(),
          })
          .optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { adminDb, firmContext } = await import("./db.server");
    const db = await adminDb();
    const payload: Record<string, unknown> = {};
    if (data.name !== undefined)
      payload.firm_name = data.name.trim() || "My practice";
    if (data.city !== undefined) payload.city = data.city.trim();
    if (data.frn !== undefined) payload.membership_number = data.frn.trim();
    if (data.email !== undefined) payload.email = data.email.trim();
    if (data.partnerName !== undefined)
      payload.ca_name = data.partnerName.trim();
    if (data.phone !== undefined) {
      const { parseMobile } = await import("./mobile");
      const m = parseMobile(data.phone);
      if (data.phone.trim() && !m) throw new Error("Enter a valid mobile number, for example 98200 11223.");
      payload.phone = m?.digits ?? "";
    }

    let existing: Awaited<ReturnType<typeof firmContext>> | null = null;
    try {
      existing = await firmContext(db, context.userId);
    } catch {
      existing = null;
    }
    const firmId = existing?.firmId ?? null;
    const mayEdit = existing && ["owner", "admin", "partner"].includes(existing.role);
    if (existing && !mayEdit && data.settings)
      throw new Error("Only a partner can change the firm's details.");
    if (existing && !mayEdit) {
      // An invited colleague joined an existing practice; its details are not theirs to change.
      return {
        id: existing.firmId,
        created: false,
        joined: true,
        firmName: existing.firmName,
      };
    }
    if (data.whatsappOk !== undefined) {
      let prefs: Record<string, unknown> = {};
      if (firmId) {
        const { data: cur } = await db.from("ca_firms").select("notification_prefs").eq("id", firmId).maybeSingle();
        prefs = (cur?.notification_prefs ?? {}) as Record<string, unknown>;
      }
      payload.notification_prefs = { ...prefs, touch_whatsapp_ok: data.whatsappOk };
    }
    if (firmId) {
      if (Object.keys(payload).length) {
        const { error } = await db
          .from("ca_firms")
          .update(payload)
          .eq("id", firmId);
        if (error)
          throw new Error(`Could not save the practice: ${error.message}`);
      }
      return { id: firmId, created: false };
    }
    // The ICAI number given at sign-up travels in the login's metadata; keep it on the firm for the admin to check.
    const meta = ((context.claims as { user_metadata?: Record<string, unknown> } | undefined)?.user_metadata ?? {}) as Record<string, unknown>;
    const icai = typeof meta["icai_membership_number"] === "string" ? (meta["icai_membership_number"] as string) : null;
    const { data: firm, error } = await db
      .from("ca_firms")
      .insert({
        user_id: context.userId,
        firm_name: "My practice",
        ...(icai ? { icai_membership_number: icai } : {}),
        verification_status: "approved",
        is_verified: true,
        ...payload,
      })
      .select("id")
      .single();
    if (error)
      throw new Error(`Could not create the practice: ${error.message}`);
    // The owner is the firm's first partner (the role check allows partner,
    // manager, senior, junior and staff). File storage policies rely on this row.
    const { error: memberErr } = await db.from("ca_firm_members").insert({
      ca_firm_id: firm.id,
      user_id: context.userId,
      invited_email: data.email ?? "",
      role: "partner",
      status: "active",
      is_active: true,
    });
    if (memberErr) {
      await db.from("ca_firms").delete().eq("id", firm.id);
      throw new Error(`Could not create the practice: ${memberErr.message}`);
    }
    // Where the firm came from, written in one update so the first/last click and the first-touch copies never disagree.
    // Best effort: a failure here (for example before the database change is applied) must never stop a sign-up.
    try {
      const { firmAttributionColumns } = await import("@/lib/sales/firmAttribution");
      let handles: Set<string> | undefined;
      if (data.helpedBy) {
        const { data: reps } = await db.from("sales_reps").select("handle").eq("active", true).limit(200);
        handles = new Set(((reps ?? []) as { handle: string }[]).map((r) => r.handle));
      }
      const cols = firmAttributionColumns({ attribution: data.attribution, lead: data.lead as never, helpedBy: data.helpedBy, activeHandles: handles });
      if (Object.keys(cols).length) await db.from("ca_firms").update(cols as never).eq("id", firm.id);
    } catch (e) {
      console.error(`[attribution] not saved on the firm: ${(e as Error).message}`);
    }
    return { id: firm.id as string, created: true };
  });

/* ── team and integrations (Settings) ──────────────────── */

export const listPracticeTeam = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./team.server")).listTeam(db, ctx),
    ),
  );

export const invitePracticeMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        email: z.string().min(3).max(200),
        role: z.enum(["partner", "manager", "senior", "junior", "staff"]),
        origin: z.string().max(200).nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./team.server")).inviteMember(
        db,
        ctx,
        data.email,
        data.role,
        data.origin ?? null,
      ),
    ),
  );

export const revokePracticeMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./team.server")).revokeMember(db, ctx, data.id),
    ),
  );

export const getPracticeIntegrations = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./team.server")).integrationStatus(db, ctx),
    ),
  );

// ── Orchestration: agent memory and automation settings ─────────────────────

export const getPracticeMemory = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./orchestrator.server")).listMemory(db, ctx),
    ),
  );

export const forgetPracticeMemory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ kind: z.enum(["lesson", "alias"]), id: uuid }).parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { canSignOff } = await import("./db.server");
      if (!canSignOff(ctx))
        throw new Error("Only a partner can change what the agents remember.");
      return (await import("./orchestrator.server")).forgetMemory(
        db,
        ctx,
        data.kind,
        data.id,
      );
    }),
  );

export const getPracticePipelineSettings = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./orchestrator.server")).getPipelineSettings(db, ctx),
    ),
  );

export const updatePracticePipelineSettings = createServerFn({
  method: "POST",
})
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        auto_recon: z.boolean().optional(),
        auto_chase_day: z.number().int().min(1).max(28).nullable().optional(),
        hand_seconds_per_line: z.number().int().min(5).max(600).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { canSignOff } = await import("./db.server");
      if (!canSignOff(ctx))
        throw new Error("Only a partner can change the firm's automation.");
      return (await import("./orchestrator.server")).updatePipelineSettings(
        db,
        ctx,
        data,
      );
    }),
  );

/* ── billing ──────────────────────────────────────────── */

/** Partners switch the lifecycle emails (trial reminders, tips, usage summaries) on or off. */
export const setPracticeLifecycleEmails = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ on: z.boolean() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { PracticeError } = await import("./core");
      const { canSignOff } = await import("./db.server");
      if (!canSignOff(ctx)) throw new PracticeError("forbidden", "Only a partner can change the firm's email settings.");
      await (await import("./lifecycle/optout.server")).setLifecycleEmails(db, ctx.firmId, data.on);
      return { on: data.on };
    }),
  );

export const getPracticeBilling = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./billing.server")).billingView(db, ctx)),
  );

export const startPracticeCheckout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        plan: z.enum(["starter", "professional", "scale"]),
        cycle: z.enum(["monthly", "annual"]),
        billingName: z.string().max(120).optional().nullable(),
        gstin: z.string().max(20).optional().nullable(),
        coupon: z.string().max(32).optional().nullable(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./billing.server")).startCheckout(db, ctx, data.plan, data.cycle, { billingName: data.billingName, gstin: data.gstin, coupon: data.coupon }),
    ),
  );

export const previewPracticeCoupon = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ code: z.string().min(3).max(32), plan: z.enum(["starter", "professional", "scale"]).optional(), cycle: z.enum(["monthly", "annual"]).optional() }).parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./billing.server")).previewCoupon(db, ctx, data.code, data.plan, data.cycle)),
  );

export const redeemPracticeTrialCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ code: z.string().min(3).max(32) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./billing.server")).redeemTrialCoupon(db, ctx, data.code)),
  );

export const cancelPracticePlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ reason: z.string().max(500).default("") }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./billing.server")).cancelSubscription(db, ctx, data.reason)),
  );

export const changePracticePlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ plan: z.enum(["starter", "professional", "scale"]), cycle: z.enum(["monthly", "annual"]) }).parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./billing.server")).changePlan(db, ctx, data.plan, data.cycle)),
  );

export const getPracticePayments = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./billing.server")).paymentHistory(db, ctx)),
  );

export const confirmPracticeCheckout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        razorpay_payment_id: z.string().min(4).max(64),
        razorpay_subscription_id: z.string().min(4).max(64),
        razorpay_signature: z.string().min(16).max(256),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./billing.server")).confirmCheckout(db, ctx, data)),
  );

/* ── WhatsApp credits ──────────────────────────────────── */

export const getPracticeCredits = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./billing/credits.server")).creditsView(db, ctx)),
  );

export const startPracticeCreditTopUp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ pack: z.enum(["c500", "c2000", "c5000"]) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./billing/credits.server")).createTopUpOrder(db, ctx, data.pack)),
  );

export const confirmPracticeCreditTopUp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ razorpay_order_id: z.string().min(4).max(64), razorpay_payment_id: z.string().min(4).max(64), razorpay_signature: z.string().min(16).max(256) }).parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./billing/credits.server")).confirmTopUp(db, ctx, data)),
  );

export const savePracticeCreditSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ autoTopup: z.boolean(), autoPack: z.enum(["c500", "c2000", "c5000"]), autoMaxPerMonth: z.number().int().min(1).max(10) }).parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./billing/credits.server")).saveSettings(db, ctx, data)),
  );

/* ── Zoho Books (read-only) ────────────────────────────── */

async function asPartner(ctx: FirmContext, what: string) {
  const { canSignOff } = await import("./db.server");
  if (!canSignOff(ctx)) throw new Error(`Only a partner can ${what}.`);
}

export const zohoBooksStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => withFirm(context.userId, async (db, ctx) => (await import("./zoho.server")).status(db, ctx)));

/** Starts Zoho consent. A cookie ties the callback to this browser. */
export const zohoBooksConnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ write: z.boolean().optional() }).parse(d ?? {}))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (_db, ctx) => {
      await asPartner(ctx, "connect Zoho Books");
      const zoho = await import("./zoho.server");
      if (!zoho.zohoConfigured()) throw new Error("Zoho Books isn't switched on for FynHelp yet.");
      const blocked = zoho.connectProblem();
      if (blocked) throw new Error(blocked);
      if (data?.write && !zoho.postingAvailable(ctx.firmId)) throw new Error("Posting to Zoho Books isn't switched on for your firm.");
      const nonce = zoho.newNonce();
      const { setCookie } = await import("@tanstack/react-start/server");
      setCookie(zoho.NONCE_COOKIE, nonce, { httpOnly: true, secure: process.env["NODE_ENV"] === "production", sameSite: "lax", path: "/api/integrations/zoho", maxAge: 900 });
      return { url: await zoho.consentUrl(ctx.firmId, ctx.userId, nonce, !!data?.write) };
    }),
  );

export const zohoBooksOrganizations = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => withFirm(context.userId, async (db, ctx) => (await import("./zoho.server")).organizations(db, ctx)));

export const zohoBooksBankAccounts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ organizationId: z.string().regex(/^\d{1,30}$/) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./zoho.server")).bankAccounts(db, ctx, data.organizationId)),
  );

export const zohoBooksLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        businessId: uuid,
        organizationId: z.string().regex(/^\d{1,30}$/),
        organizationName: z.string().min(1).max(200),
        accountId: z.string().regex(/^\d{1,30}$/),
        accountName: z.string().min(1).max(200),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      await asPartner(ctx, "link a client to Zoho Books");
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.businessId);
      return (await import("./zoho.server")).link(db, ctx, data);
    }),
  );

export const zohoBooksUnlink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ linkId: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      await asPartner(ctx, "unlink a Zoho Books account");
      return (await import("./zoho.server")).unlink(db, ctx, data.linkId);
    }),
  );

export const zohoBooksDisconnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) => {
      await asPartner(ctx, "disconnect Zoho Books");
      return (await import("./zoho.server")).disconnect(db, ctx);
    }),
  );

export const zohoBooksOpenInvoices = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ linkId: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./zoho.server")).openInvoices(db, ctx, data.linkId)),
  );

export const zohoBooksSetPosting = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ linkId: uuid, enabled: z.boolean() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      await asPartner(ctx, "switch posting to Zoho Books on or off");
      return (await import("./zoho.server")).setPosting(db, ctx, data.linkId, data.enabled);
    }),
  );

const zohoExpenseChoice = z.object({ accountId: z.string().min(1).max(64), taxId: z.string().min(1).max(64).optional() }).optional();

export const zohoBooksPreviewPost = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ linkId: uuid, txnId: uuid, expense: zohoExpenseChoice }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      await asPartner(ctx, "post to Zoho Books");
      return (await import("./zoho.server")).previewPost(db, ctx, data.linkId, data.txnId, data.expense);
    }),
  );

export const zohoBooksPost = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ linkId: uuid, txnId: uuid, expense: zohoExpenseChoice }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => {
      await asPartner(ctx, "post to Zoho Books");
      return (await import("./zoho.server")).post(db, ctx, data.linkId, data.txnId, data.expense);
    }),
  );

/** The expense accounts and taxes a partner can choose from when booking a payment. Reads only. */
export const zohoBooksExpenseChoices = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ linkId: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      await asPartner(ctx, "post to Zoho Books");
      return (await import("./zoho.server")).expenseChoices(db, ctx, data.linkId);
    }),
  );

export const zohoBooksUndoPost = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ postingId: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      await asPartner(ctx, "undo a Zoho Books entry");
      return (await import("./zoho.server")).undoPost(db, ctx, data.postingId);
    }),
  );

export const zohoBooksPostings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => withFirm(context.userId, async (db, ctx) => (await import("./zoho.server")).listPostings(db, ctx)));

export const zohoBooksOpenBills = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ linkId: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./zoho.server")).openBills(db, ctx, data.linkId)),
  );

/** Reads Zoho to see whether entries FynHelp created are unchanged, changed or deleted there. Changes nothing. */
export const zohoBooksCheckPostings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withWork(context.userId, async (db, ctx) => (await import("./zoho.server")).checkPostings(db, ctx)),
  );

export const zohoBooksSync = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ linkId: uuid, month: z.string().regex(/^\d{4}-\d{2}$/) }).parse(d))
  .handler(async ({ data, context }) =>
    withWork(context.userId, async (db, ctx) => (await import("./zoho.server")).sync(db, ctx, data.linkId, data.month)),
  );

/* ── Tally connector ──────────────────────────────────── */

export const tallyConnectors = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./tallyConnector.server")).listConnectors(db, ctx)),
  );

/** Creates a connector and returns its secret token once. */
export const tallyConnectorCreate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ name: z.string().min(1).max(60) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      await asPartner(ctx, "connect Tally");
      return (await import("./tallyConnector.server")).createConnector(db, ctx, data.name);
    }),
  );

/** A short one-time pairing code for the connector, shown to the person at the PC. */
export const tallyConnectorPair = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ name: z.string().max(60).optional() }).parse(d ?? {}))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      await asPartner(ctx, "connect Tally");
      return (await import("./tallyConnector.server")).createPairing(db, ctx, data.name ?? "");
    }),
  );

export const tallyConnectorRevoke = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      await asPartner(ctx, "remove a Tally connector");
      return (await import("./tallyConnector.server")).revokeConnector(db, ctx, data.id);
    }),
  );

export const tallyCompanyMap = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ company_id: uuid, business_id: uuid.nullable() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      await asPartner(ctx, "link a Tally company to a client");
      return (await import("./tallyConnector.server")).mapCompany(db, ctx, data.company_id, data.business_id);
    }),
  );

export const tallySyncNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid, months: z.array(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)).max(12).optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./tallyConnector.server")).requestSync(db, ctx, data.id, data.months)),
  );

/* ── Referrals ────────────────────────────────────────── */

export const referralOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./referrals.server")).referralView(db, ctx)),
  );

/** A new firm uses someone's code. Only the owner of the firm can do this; nothing is rewarded until its first client. */
export const referralApply = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ code: z.string().min(1).max(30) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      await asPartner(ctx, "add a referral code");
      return (await import("./referrals.server")).applyReferral(db, ctx, data.code);
    }),
  );


/* ── Tally posting: approve what goes into Tally ───────── */

export const tallyWorkbench = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ business_id: uuid, document_id: uuid.optional() }).parse(d))
  .handler(async ({ context, data }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./tallyPosting.server")).workbench(db, ctx, data.business_id, data.document_id);
    }),
  );

export const tallyApprove = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ txn_id: uuid, party_ledger: z.string().min(1).max(200), bank_ledger: z.string().min(1).max(200), kind: z.literal("Contra").optional(), splits: z.array(z.object({ ledger: z.string().min(1).max(200), amount: z.number().positive().max(1e10) })).min(2).max(10).optional(), confirm_bank: z.boolean().optional(), confirm_not_duplicate: z.boolean().optional(), override_reason: z.string().max(300).optional() }).parse(d))
  .handler(async ({ context, data }) =>
    withFirm(context.userId, async (db, ctx) =>
      (await import("./tallyPosting.server")).approvePosting(db, ctx, { txnId: data.txn_id, partyLedger: data.party_ledger, bankLedger: data.bank_ledger, kind: data.kind, splits: data.splits, confirmBank: data.confirm_bank, confirmNotDuplicate: data.confirm_not_duplicate, overrideReason: data.override_reason }),
    ),
  );

export const tallyCreateLedger = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ business_id: uuid, name: z.string().min(1).max(200), parent: z.string().min(1).max(120), allow_similar: z.boolean().optional() }).parse(d))
  .handler(async ({ context, data }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./tallyLedgerRequests.server")).requestLedger(db, ctx, { businessId: data.business_id, name: data.name, parent: data.parent, allowSimilar: data.allow_similar });
    }),
  );

export const tallyCancelLedger = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: uuid }).parse(d))
  .handler(async ({ context, data }) => withFirm(context.userId, async (db, ctx) => (await import("./tallyLedgerRequests.server")).cancelLedgerRequest(db, ctx, data.id)));

export const tallyCancel = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: uuid }).parse(d))
  .handler(async ({ context, data }) => withFirm(context.userId, async (db, ctx) => (await import("./tallyPosting.server")).cancelPosting(db, ctx, data.id)));

export const tallyMarkPosted = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: uuid, note: z.string().min(3).max(200) }).parse(d))
  .handler(async ({ context, data }) => withFirm(context.userId, async (db, ctx) => (await import("./tallyPosting.server")).markPostedByHand(db, ctx, data.id, data.note)));

export const tallyConfirmYear = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ business_id: uuid, fy_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(d))
  .handler(async ({ context, data }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./tallyPosting.server")).confirmCompanyYear(db, ctx, data.business_id, data.fy_start);
    }),
  );

export const tallyRecheck = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: uuid }).parse(d))
  .handler(async ({ context, data }) => withFirm(context.userId, async (db, ctx) => (await import("./tallyPosting.server")).requestRecheck(db, ctx, data.id)));

export const tallyManualExport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ business_id: uuid }).parse(d))
  .handler(async ({ context, data }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { assertClient } = await import("./db.server");
      await assertClient(db, ctx, data.business_id);
      return (await import("./tallyPosting.server")).exportManualImport(db, ctx, data.business_id);
    }),
  );

export const tallySyncHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: uuid }).parse(d))
  .handler(async ({ context, data }) => withFirm(context.userId, async (db, ctx) => (await import("./tallySyncEvents.server")).syncHistory(db, ctx, data.id)));

/* ── Tally posting pages (a second credit type, next to WhatsApp credits) ── */

export const getPracticePages = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => withFirm(context.userId, async (db, ctx) => (await import("./billing/pageCredits.server")).pagesView(db, ctx)));

export const startPracticePageTopUp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ pack: z.enum(["regular-200", "regular-400", "regular-600", "pro-3000"]) }).parse(d))
  .handler(async ({ context, data }) => withFirm(context.userId, async (db, ctx) => (await import("./billing/pageCredits.server")).createPageOrder(db, ctx, data.pack)));

export const confirmPracticePageTopUp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ razorpay_order_id: z.string().min(5).max(80), razorpay_payment_id: z.string().min(5).max(80), razorpay_signature: z.string().min(10).max(200) }).parse(d))
  .handler(async ({ context, data }) => withFirm(context.userId, async (db, ctx) => (await import("./billing/pageCredits.server")).confirmPageTopUp(db, ctx, data)));

/* ── Help: report a problem ───────────────────────────── */

/** Anyone in the firm may report a problem; the report carries the page, the file and a little about the browser. */
export const submitPracticeProblemReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        category: z.string().max(40),
        summary: z.string().max(400),
        whatHappened: z.string().max(5000).nullable().optional(),
        expected: z.string().max(5000).nullable().optional(),
        documentId: z.string().uuid().nullable().optional(),
        documentName: z.string().max(300).nullable().optional(),
        page: z.string().max(300).nullable().optional(),
        context: z.record(z.string().max(60), z.union([z.string().max(300), z.number(), z.boolean(), z.null()])).default({}),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const email = ((context.claims as { email?: string } | undefined)?.email as string | undefined) ?? null;
      const { context: extra, ...input } = data;
      return (await import("./reports.server")).submitReport(db, ctx, input, email, extra);
    }),
  );

export const getPracticeProblemReports = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => withFirm(context.userId, async (db, ctx) => (await import("./reports.server")).myReports(db, ctx)));

/* ── team work on exceptions: owners, status, remarks, review, history ─────────────── */

const workStatus = z.enum(["open", "query_sent", "answered", "resolved", "accepted_timing"]);

export const getPracticeTeamMembers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./exceptionWork.server")).assignableMembers(db, ctx)),
  );

export const assignPracticeExceptions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ ids: z.array(uuid).min(1).max(200), owner_id: uuid.nullable(), note: z.string().max(300).optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./exceptionWork.server")).assignExceptions(db, ctx, data.ids, data.owner_id, data.note)),
  );

export const setPracticeExceptionStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid, status: workStatus, note: z.string().max(500).optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./exceptionWork.server")).setWorkStatus(db, ctx, data.id, data.status, data.note)),
  );

export const setPracticeExceptionRemark = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid, remark: z.string().max(1000).optional(), due_date: z.string().max(10).nullable().optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./exceptionWork.server")).setRemarkAndDue(db, ctx, data.id, { remark: data.remark, dueDate: data.due_date })),
  );

export const reviewPracticeException = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid, action: z.enum(["send", "return", "approve"]), reviewer_id: uuid.optional(), note: z.string().max(500).optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./exceptionWork.server")).reviewAction(db, ctx, data.id, data.action, { reviewerId: data.reviewer_id, note: data.note })),
  );

export const getPracticeExceptionTimeline = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./exceptionWork.server")).exceptionTimeline(db, ctx, data.id)),
  );

/* ── month-end close ─────────────────────────────────────── */

const closePeriod = z.string().regex(/^\d{4}-\d{2}$/);

export const getPracticePortfolioClose = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ period: closePeriod }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./close/close.server")).portfolioClose(db, ctx, data.period)),
  );

export const getPracticeClientClose = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, period: closePeriod }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const close = await import("./close/close.server");
      const [summary, history] = await Promise.all([close.clientClose(db, ctx, data.business_id, data.period), close.closeHistory(db, ctx, data.business_id, data.period)]);
      return { summary, history, role: ctx.role };
    }),
  );

/** One client-month as an audit pack: a PDF and a CSV with the same content hash. Read-only; the log records the hash and counts only. */
export const exportPracticeEvidencePack = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, period: closePeriod }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { makeEvidencePack } = await import("./evidence/evidence.server");
      const { evidencePdf } = await import("./evidence/pdf");
      const pack = await makeEvidencePack(db, ctx, data.business_id, data.period);
      const pdf = Buffer.from(evidencePdf(pack.model, pack.hash, pack.madeAt)).toString("base64");
      const t = pack.model.totals;
      return { pdfBase64: pdf, csv: pack.csv, hash: pack.hash, madeAt: pack.madeAt, filenameBase: pack.filenameBase, bankLines: t.bankLines, allAccountedFor: t.allAccountedFor, notAccounted: t.byDisposition.not_accounted, open: t.byDisposition.open };
    }),
  );

export const confirmPracticeCloseStep = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, period: closePeriod, step: z.string().max(40), confirm: z.boolean(), note: z.string().max(500).optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./close/close.server")).confirmStep(db, ctx, data.business_id, data.period, data.step, data.confirm, data.note)),
  );

export const addPracticeExpectedStatement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid, label: z.string().min(1).max(80), account_tail: z.string().max(20).nullable().optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./close/close.server")).addRequirement(db, ctx, data.business_id, data.label, data.account_tail)),
  );

export const removePracticeExpectedStatement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./close/close.server")).removeRequirement(db, ctx, data.id)),
  );

export const acceptPracticeStatement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid, note: z.string().min(1).max(500) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./close/close.server")).acceptStatement(db, ctx, data.id, data.note)),
  );

export const getPracticeOwnTransfers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid.optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./recon.server")).listOwnTransfers(db, ctx, data.business_id)),
  );

export const unpairPracticeOwnTransfer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ txn_id: uuid, note: z.string().max(300).optional() }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./recon.server")).unpairOwnTransfer(db, ctx, data.txn_id, data.note)),
  );

/* ── archived clients, restore, and the upload room check ───────────── */

export const listPracticeArchivedClients = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => withFirm(context.userId, async (db, ctx) => (await import("./clients.server")).listArchivedClients(db, ctx)));

export const unarchivePracticeClient = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) => withFirm(context.userId, async (db, ctx) => (await import("./clients.server")).unarchivePracticeClient(db, ctx, data.id)));

/** Asks, before any file is sent, whether the firm's plan has room for this client and this many files. Never throws for a limit: it says so. */
export const checkPracticeUploadRoom = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ business_id: uuid.nullable(), files: z.number().int().min(1).max(500).default(1) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const billing = await import("./billing.server");
      try {
        await billing.assertWorkRoom(db, ctx.firmId, { businessId: data.business_id, newDocument: true });
        return { ok: true as const, message: null as string | null };
      } catch (e) {
        const err = e as { code?: string; message?: string };
        if (err.code === "usage_limit" || err.code === "billing_paused") return { ok: false as const, message: err.message ?? "Your plan does not cover this." };
        throw e;
      }
    }),
  );

/** Removes an uploaded file and what was read from it (matches reversed, nothing left pointing at it). */
export const removePracticeDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./documents.server")).removeDocument(db, ctx, data.id)),
  );

/** What each sheet of a stored Excel file contains, to choose which one to read. */
export const previewPracticeDocumentSheets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => (await import("./documents.server")).previewDocumentSheets(db, ctx, data.id)),
  );

/* ── contextual assistant: a follow-up question about the screen ───────────── */

/**
 * Answers a question about the screen the person is on, from that screen's own written guide only. No client data is sent to the
 * model, the question has identifiers masked, and the answer is a short explanation: it never tells anyone to change a figure.
 * Any failure returns null and the screen shows its fixed steps instead.
 */
export const askAssistant = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ screen: z.string().min(1).max(60), question: z.string().min(2).max(300) }).parse(d))
  .handler(async ({ data, context }) =>
    withFirm(context.userId, async (db, ctx) => {
      const { guideFor } = await import("@/v2/assist/guides");
      const guide = guideFor(data.screen);
      if (!guide) return { answer: null as string | null };
      const { practiceLlm, withinAiCap } = await import("./llm.server");
      if (!(await withinAiCap(db, ctx.firmId))) return { answer: null as string | null };
      const { guardedJson, redact, wrapUntrusted, UNTRUSTED_NOTE } = await import("./agents/ai");
      const res = await guardedJson(
        practiceLlm({ timeoutMs: 9_000 }),
        {
          purpose: "assistant.ask",
          system: `You help an accountant use one screen of FynHelp. ${UNTRUSTED_NOTE} Answer in at most three short sentences, using ONLY the screen description and steps below. If they do not cover the question, say you cannot answer it here and suggest contacting support. Never tell the person to change a figure, post, file or sign off on your say-so; say what the screen lets them decide. Answer JSON only: {"answer":"..."}.\nScreen: ${guide.about}\nSteps: ${guide.steps.map((s) => `${s.title}: ${s.text}`).join(" ")}`,
          user: wrapUntrusted(redact(data.question)),
          maxTokens: 700,
        },
        z.object({ answer: z.string().min(1).max(700) }),
        { timeoutMs: 10_000 },
      );
      return { answer: res.ok ? res.data.answer : (null as string | null) };
    }),
  );

export const tallyAutoGet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => withFirm(context.userId, async (db, ctx) => {
    const { getAutoSettings } = await import("./tallyAutoApprove.server");
    const { enabledBy: _by, ...s } = await getAutoSettings(db, ctx.firmId);
    return s;
  }));

export const tallyAutoSet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ on: z.boolean(), capInr: z.number().min(1).max(100000), undoMinutes: z.number().int().min(10).max(240) }).parse(d))
  .handler(async ({ context, data }) => withFirm(context.userId, async (db, ctx) => (await import("./tallyAutoApprove.server")).setAutoSettings(db, ctx, data)));
