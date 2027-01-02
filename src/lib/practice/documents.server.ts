/**
 * Extract agent — server side: registering documents from any channel,
 * running the pipeline, writing transactions / review items, and the review
 * queue decisions. Every document, whatever its channel, goes through
 * `processExtraction`.
 */
import { balanceCarries } from "./extract/layoutMemory";
import { compareOwner, gstinOwnership, judgeOwnership, statementAccount } from "./extract/statementOwner";
import { periodOutsideBooks } from "./extract/registers";
import { tallyCompanyName, titleCompany } from "./extract/xmlOwner";
import { tieOut } from "./extract/bankSummary";
import { checkStatement, printedOpeningFromText, bankCutOffFromText, findOverlap, overlapSentence, type Overlap, type StatementCheck } from "./extract/statementCheck";
import {
  PracticeError,
  dedupeKey,
  dedupeKeysInOrder,
  takeStoredLine,
  parseDate,
  round2,
  sha256Hex,
  type Side,
} from "./core";
import {
  adminDb,
  chaserEvent,
  fetchAll,
  logActivity,
  type Db,
  type FirmContext,
} from "./db.server";
import {
  detectKind,
  inferSide,
  runExtract,
  type AiCallRecord,
} from "./extract/pipeline";
import { loadSheetReader, loadSheetsReader, pdfItems, pdfText, unlockWorkbook } from "./files.server";
import { PdfPasswordError } from "./extract/pipeline";
import { reconStatusFor } from "./reconScope";
import { passwordNeededMessage, passwordWrongMessage } from "./passwordFile";
import { practiceLlm, withinAiCap } from "./llm.server";
import { practiceOcr } from "./ocr.server";
import { applyMemory } from "./memory";
import {
  isRetryable,
  MAX_EXTRACT_ATTEMPTS,
  nextAttemptAt,
  periodsOf,
} from "./orchestrate";
import {
  afterExtraction,
  finishRun,
  loadMemories,
  markMemoriesApplied,
  startRun,
  teachFromReview,
  type RunTrigger,
} from "./orchestrator.server";

export const BUCKET = "ca-client-documents";
const MAX_BYTES = 25 * 1024 * 1024;

/** The last four digits of an account number, which is what masked statements still show. Null when there are not four. */
export const accountTail = (accountNo: string | null | undefined): string | null => {
  const d = String(accountNo ?? "").replace(/\D/g, "");
  return d.length >= 4 ? d.slice(-4) : null;
};
const STALE_PROCESSING_MS = 10 * 60 * 1000;

export type Channel = "Manual" | "Gmail" | "WhatsApp" | "Upload link" | "Zoho Books" | "Tally";

interface ExtractionRow {
  id: string;
  ca_firm_id: string;
  business_id: string | null;
  original_filename: string | null;
  storage_path: string | null;
  side: Side | null;
  extract_status: string | null;
  extract_started_at: string | null;
  request_id: string | null;
  source_type: string;
  extracted: Record<string, unknown> | null;
  uploaded_by: string | null;
}

async function download(db: Db, path: string): Promise<Uint8Array> {
  const { data, error } = await db.storage.from(BUCKET).download(path);
  if (error || !data)
    throw new PracticeError(
      "storage",
      `Could not read the stored file: ${error?.message ?? "missing"}`,
    );
  return new Uint8Array(await data.arrayBuffer());
}

/**
 * Registers a file that is already in storage (browser upload, Gmail
 * attachment, WhatsApp media) and extracts it. Idempotent by content hash: the
 * same file arriving twice returns the first document.
 */
export async function registerDocument(
  db: Db,
  ctx: { firmId: string; userId: string | null },
  input: {
    storage_path: string;
    filename: string;
    mime: string | null;
    business_id: string | null;
    side?: Side | null;
    channel: Channel;
    request_id?: string | null;
    source_metadata?: Record<string, unknown>;
    wa_message_id?: string | null;
    process?: boolean;
  },
): Promise<{ extraction_id: string; duplicate: boolean }> {
  if (!input.storage_path.startsWith(`${ctx.firmId}/`))
    throw new PracticeError(
      "forbidden",
      "File is outside your practice folder.",
    );
  const bytes = await download(db, input.storage_path);
  if (bytes.length === 0)
    throw new PracticeError("empty", "The file is empty.");
  if (bytes.length > MAX_BYTES)
    throw new PracticeError(
      "too_large",
      "Files larger than 25 MB cannot be processed.",
    );
  const hash = await sha256Hex(bytes);

  const { data: existing } = await db
    .from("ca_document_extractions")
    .select("id, storage_path, extract_status, business_id")
    .eq("ca_firm_id", ctx.firmId)
    .eq("content_hash", hash)
    .maybeSingle();
  if (existing) {
    if (existing.storage_path !== input.storage_path)
      await db.storage.from(BUCKET).remove([input.storage_path]);
    // The same file uploaded again by a person after it failed is a retry: read it again instead of handing back the old failed record.
    if (existing.extract_status === "failed" && input.channel === "Manual" && input.process !== false && existing.business_id === input.business_id) {
      await processExtraction(db, existing.id, { trigger: "user", userId: ctx.userId });
      return { extraction_id: existing.id, duplicate: false };
    }
    return { extraction_id: existing.id, duplicate: true };
  }

  // Uploads and Zoho pulls check the trial / plan limits first; documents that
  // arrive on their own (Gmail, WhatsApp) are always taken in.
  const billing = await import("./billing.server");
  if (input.channel === "Manual" || input.channel === "Zoho Books" || input.channel === "Tally")
    await billing.assertWorkRoom(db, ctx.firmId, { businessId: input.business_id, newDocument: true });
  const kind = detectKind(bytes, input.filename, input.mime);
  const side = input.side ?? inferSide(input.filename, kind);
  const { data, error } = await db
    .from("ca_document_extractions")
    .insert({
      ca_firm_id: ctx.firmId,
      business_id: input.business_id,
      original_filename: input.filename.slice(0, 250),
      storage_path: input.storage_path,
      classification: side === "bank" ? "bank_statement" : "document",
      confidence: 0,
      extracted: { source: input.channel, ...(input.side ? { side_by: "person" } : {}) },
      review_state: "pending",
      source_type:
        input.channel === "Manual" ? "upload" : input.channel.toLowerCase(),
      uploaded_by: ctx.userId,
      request_id: input.request_id ?? null,
      side,
      file_kind: kind,
      content_hash: hash,
      extract_status: "queued",
      source_metadata: input.source_metadata ?? {},
      wa_message_id: input.wa_message_id ?? null,
    })
    .select("id")
    .single();
  if (error) {
    // A concurrent arrival of the same file won the race.
    if (/duplicate key/i.test(error.message)) {
      const { data: again } = await db
        .from("ca_document_extractions")
        .select("id")
        .eq("ca_firm_id", ctx.firmId)
        .eq("content_hash", hash)
        .maybeSingle();
      if (again) return { extraction_id: again.id, duplicate: true };
    }
    throw new PracticeError("db_error", error.message);
  }
  await billing.startTrialClock(db, ctx.firmId).catch((e) => console.error(`[billing] trial clock: ${(e as Error).message}`));
  if (input.process !== false)
    await processExtraction(db, data.id, {
      trigger: input.channel === "Manual" ? "user" : "channel",
      userId: ctx.userId,
    });
  return { extraction_id: data.id, duplicate: false };
}

async function logAiCalls(
  db: Db,
  firmId: string,
  extractionId: string,
  calls: AiCallRecord[],
) {
  if (!calls.length) return;
  const rows = calls.map((c) => ({ ...c, ca_firm_id: firmId, extraction_id: extractionId }));
  let { error } = await db.from("ca_ai_calls").insert(rows);
  if (error && /input_tokens|output_tokens|cost_usd|units/.test(error.message)) {
    // The cost columns arrive with a database migration; until it is applied, keep the log without them.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    ({ error } = await db.from("ca_ai_calls").insert(rows.map(({ input_tokens, output_tokens, cost_usd, units, ...rest }) => rest)));
  }
  if (error) console.error(`[practice] ai call log failed: ${error.message}`);
}

/**
 * Runs the Extract pipeline for one document. Safe to re-run: unmatched
 * transactions and open review items from the previous run are replaced,
 * matched transactions are kept, and dedupe keys stop double entries.
 */
/**
 * A Day Book line that names no bank ledger and whose voucher type is not Receipt, Payment or Contra is an accrual entry (a bill, a
 * sales invoice, a journal): no money moved through a bank, so it can never match a bank line. It is kept out of reconciliation like an invoice.
 */
export function isAccrualVoucher(description: string | null | undefined, rawText: string | null | undefined): boolean {
  const type = /Vch Type:\s*([^|]+)/i.exec(rawText ?? "")?.[1]?.trim();
  if (!type) return false;
  if (/\([^()]*\d{4}[^()]*\)/.test(description ?? "")) return false;
  return !/\b(receipts?|payments?|contra)\b|\bbank\b/i.test(type);
}

import { TAX_REFERENCE_FILE, looksLikeBankStatement } from "./extract/taxReference";
import { referenceInputKey } from "./readiness/documents";
import { detectLedgerFile } from "./gst/ledgers";
import { readLedgerMasters, readTrialBalance } from "./review/trialBalance";
import { statedPeriod } from "./extract/statementPeriod";
import { booksExportKind } from "./review/dayBook";
import { withUnsiloedFallback, type StoredResult } from "./extract/fallback/orchestrate";
import { dbLedger } from "./extract/fallback/ledger";
export { TAX_REFERENCE_FILE };

/** The first and last date among the lines read, or nulls when none has one. */
function dateRangeOf(rows: { date: string | null }[]): { first: string | null; last: string | null } {
  const d = rows.map((r) => r.date).filter((x): x is string => Boolean(x)).sort();
  return { first: d[0] ?? null, last: d.at(-1) ?? null };
}

/** Wraps the sheet reader so the rows it returns can be looked at again, without reading the file twice. */
function capturingSheetReader(read: (b: Uint8Array) => string[][], keep: (rows: string[][]) => void) {
  return (b: Uint8Array) => {
    const rows = read(b);
    keep(rows);
    return rows;
  };
}

export async function processExtraction(
  db: Db,
  extractionId: string,
  opts: { trigger?: RunTrigger; userId?: string | null; /** Opens a locked PDF or Excel file for this one read. Never stored or logged. */ password?: string } = {},
): ReturnType<typeof processExtractionCore> {
  const result = await processExtractionCore(db, extractionId, opts);
  // A file that came in on WhatsApp: tell the sender when it has been read, whatever the outcome. Never changes the result.
  await (await import("./whatsappDone.server")).notifyFileProcessed(db, extractionId).catch((e) => console.error(`[fyn:whatsapp] done message: ${(e as Error).message}`));
  return result;
}

async function processExtractionCore(
  db: Db,
  extractionId: string,
  opts: { trigger?: RunTrigger; userId?: string | null; password?: string } = {},
): Promise<{
  status: string;
  txns: number;
  review: number;
  duplicates: number;
  error?: string;
  retry_at?: string | null;
  pipeline?: { period: string; status: string }[];
}> {
  const COLS =
    "id, ca_firm_id, business_id, original_filename, storage_path, side, extract_status, extract_started_at, request_id, source_type, extracted, uploaded_by, extract_attempts";
  const { data: current } = await db
    .from("ca_document_extractions")
    .select(COLS)
    .eq("id", extractionId)
    .maybeSingle();
  if (!current) throw new PracticeError("not_found", "Document not found.");
  const busy =
    current.extract_status === "processing" &&
    current.extract_started_at &&
    Date.parse(current.extract_started_at) > Date.now() - STALE_PROCESSING_MS;
  if (busy) return { status: "processing", txns: 0, review: 0, duplicates: 0 };
  // Claim the row so two workers never process the same document: the update
  // only lands if nobody changed the status since we read it.
  const startedAt = new Date().toISOString();
  let claim = db
    .from("ca_document_extractions")
    .update({
      extract_status: "processing",
      extract_started_at: startedAt,
      extract_attempts: (current.extract_attempts ?? 0) + 1,
    })
    .eq("id", extractionId);
  claim =
    current.extract_status === null
      ? claim.is("extract_status", null)
      : claim.eq("extract_status", current.extract_status);
  if (current.extract_started_at)
    claim = claim.eq("extract_started_at", current.extract_started_at);
  const { data: claimed, error: claimErr } = await claim.select("id");
  if (claimErr) throw new PracticeError("db_error", claimErr.message);
  if (!claimed?.length)
    return { status: "processing", txns: 0, review: 0, duplicates: 0 };
  const doc = current as ExtractionRow & { extract_attempts: number };
  const filename = doc.original_filename ?? "document";
  const attempt = (current.extract_attempts ?? 0) + 1;
  const runStarted = Date.now();
  const runId = await startRun(db, {
    firmId: doc.ca_firm_id,
    businessId: doc.business_id,
    agent: "extract",
    trigger: opts.trigger ?? (attempt > 1 ? "retry" : "user"),
    subjectId: doc.id,
    subjectLabel: filename,
    attempt,
    userId: opts.userId ?? null,
  });

  // A temporary failure (AI provider down, storage hiccup) is retried with
  // backoff by the schedule; a permanent one (password, unsupported file) is not.
  // The file's bytes once downloaded, so a failure can record what was wrong with the file (counts and codes only).
  let intakeBytes: Uint8Array | null = null;
  const failWith = async (message: string, code?: string, adminNote?: string) => {
    const retryAt = isRetryable({ code, message })
      ? nextAttemptAt(attempt)
      : null;
    await db
      .from("ca_document_extractions")
      .update({
        extract_status: "failed",
        review_state: "failed",
        error_message: message,
        extract_finished_at: new Date().toISOString(),
        extract_next_attempt_at: retryAt?.toISOString() ?? null,
        extracted: { ...(doc.extracted ?? {}), intake_facts: await (await import("./intake/readFacts.server")).factsFromRead(intakeBytes, filename, { errorCode: code ?? null }).catch(() => null) },
      })
      .eq("id", doc.id);
    await logActivity(
      db,
      doc.ca_firm_id,
      doc.business_id,
      "extract",
      `${filename} could not be read: ${message}${retryAt ? ` Trying again automatically (attempt ${attempt + 1} of ${MAX_EXTRACT_ATTEMPTS}).` : ""}`,
    );
    await finishRun(db, runId, runStarted, {
      status: "failed",
      summary: `Could not read ${filename}`,
      error: message,
      detail: { code: code ?? null, retry_at: retryAt?.toISOString() ?? null, ...(adminNote ? { admin_note: adminNote } : {}) },
    });
    return {
      status: "failed",
      txns: 0,
      review: 0,
      duplicates: 0,
      error: message,
      retry_at: retryAt?.toISOString() ?? null,
    };
  };

  if (!doc.storage_path) return failWith("No stored file for this document.");
  let bytes: Uint8Array;
  try {
    bytes = await download(db, doc.storage_path);
    intakeBytes = bytes;
  } catch (e) {
    return failWith((e as Error).message);
  }

  // Gmail / WhatsApp arrivals are hashed here: the same file through two channels is one document.
  const { data: hashRow } = await db
    .from("ca_document_extractions")
    .select("content_hash")
    .eq("id", doc.id)
    .maybeSingle();
  if (!hashRow?.content_hash) {
    const hash = await sha256Hex(bytes);
    const { error: hashErr } = await db
      .from("ca_document_extractions")
      .update({ content_hash: hash })
      .eq("id", doc.id);
    if (hashErr && /duplicate key/i.test(hashErr.message)) {
      const { data: first } = await db
        .from("ca_document_extractions")
        .select("original_filename, source_type")
        .eq("ca_firm_id", doc.ca_firm_id)
        .eq("content_hash", hash)
        .maybeSingle();
      return failWith(
        `Duplicate: the same file already arrived as "${first?.original_filename ?? "another document"}" (${first?.source_type ?? "upload"}). Nothing was added twice.`,
      );
    }
  }

  const kind = detectKind(bytes, filename, null);
  let side: Side = doc.side ?? inferSide(filename, kind);
  const { data: clientRow } = doc.business_id
    ? await db
        .from("ca_clients")
        .select("client_name, gstin")
        .eq("ca_firm_id", doc.ca_firm_id)
        .eq("business_id", doc.business_id)
        .limit(1)
        .maybeSingle()
    : { data: null };
  // The password typed for this read, or the one saved (encrypted) when the client sent the file through the upload link.
  const password = opts.password ?? (await (await import("./filePasswords.server")).getFilePassword(db, doc.id)) ?? undefined;
  // A locked workbook is opened here (the spreadsheet reader cannot decrypt); a locked PDF is opened by pdfText below.
  let readBytes = bytes;
  if (kind === "xlsx") {
    try {
      readBytes = await unlockWorkbook(bytes, password);
    } catch (e) {
      if (e instanceof PdfPasswordError)
        return failWith(e.reason === "wrong" ? passwordWrongMessage(e.what) : passwordNeededMessage(e.what), e.reason === "wrong" ? "password_wrong" : "password_protected");
      throw e;
    }
  }
  // An Excel file with several sheets: remember their names so a person can pick another one, and honour an earlier pick.
  let sheetNames: string[] | undefined;
  let allSheets: { name: string; rows: string[][] }[] | null = null;
  if (kind === "xlsx") {
    try {
      const all = (await loadSheetsReader())(readBytes);
      allSheets = all;
      if (all.length > 1) sheetNames = all.map((x) => x.name);
    } catch {
      /* the read below reports an unreadable file */
    }
  }
  // A Trial Balance or ledger masters workbook is not a bank statement or a Day Book. It is read as one (in whatever layout Tally exported it),
  // kept with its ledger count, and every screen that needs the Trial Balance finds it here.
  if (allSheets) {
    const found = detectLedgerFile(allSheets);
    // A file named as a Trial Balance is tried sheet by sheet even when its heading rows look unusual.
    if (!found.some((f) => f.kind === "trial_balance") && /trial[\s_-]*balance/i.test(filename)) {
      const hit = allSheets.find((sh) => readTrialBalance(sh.rows).ledgers.length > 0) ?? null;
      if (hit) found.push({ kind: "trial_balance", sheet: hit.name });
    }
    const tbSheet = found.find((f) => f.kind === "trial_balance");
    const mastersSheet = found.find((f) => f.kind === "ledger_masters");
    if ((tbSheet || mastersSheet) && !found.some((f) => f.kind === "day_book")) {
      // Dr and Cr and the group tree are in the formatted text and the indent, not in the bare numbers, so the file is read again as shown.
      const { readWorkbook } = await import("./extract/workbook");
      const shown = await readWorkbook(readBytes);
      const sheetOf = (n: string) => shown.find((x) => x.name === n) ?? allSheets!.find((x) => x.name === n)!;
      const rowsOf = (n: string) => sheetOf(n).rows;
      const tbData = tbSheet ? (sheetOf(tbSheet.sheet) as { rows: string[][]; indent?: number[]; bold?: boolean[] }) : null;
      const tb = tbData ? readTrialBalance(tbData.rows, tbData.indent, tbData.bold) : null;
      const masters = mastersSheet ? readLedgerMasters(rowsOf(mastersSheet.sheet)) : [];
      const ledgers = tb?.ledgers.length ?? 0;
      const rowCount = ledgers + masters.length;
      if (rowCount > 0) {
        const note = [tb && ledgers ? `${ledgers} ledgers in the Trial Balance` : null, masters.length ? `${masters.length} ledger masters` : null].filter(Boolean).join(", ");
        await db.from("ca_txns").delete().eq("extraction_id", doc.id).neq("match_status", "matched");
        await db.from("ca_review_items").delete().eq("extraction_id", doc.id).eq("status", "open");
        await db.from("ca_document_extractions").update({
          extract_status: "parsed", review_state: "auto_accepted", classification: "reference", file_kind: "xlsx", confidence: 1,
          row_count: rowCount, txn_count: 0, review_count: 0, duplicate_count: 0, error_message: null,
          extracted: { ...(doc.extracted ?? {}), kind: "xlsx", reference: true, reference_kind: "tb_opening", trial_balance: { ledgers, masters: masters.length, notes: tb?.notes ?? [] }, text_preview: note,
            ...(tb && ledgers ? { register: tbRegister(tb) } : {}), ...(sheetNames ? { sheet_names: sheetNames } : {}) },
          extract_finished_at: new Date().toISOString(),
        }).eq("id", doc.id);
        await logActivity(db, doc.ca_firm_id, doc.business_id, "extract", `${filename} read as a Tally Trial Balance: ${note}. It is kept for the opening-balance and year-end checks, not reconciled.`);
        await finishRun(db, runId, runStarted, { summary: `${filename}: ${note}`, detail: { trial_balance: ledgers, masters: masters.length } });
        return { status: "parsed", txns: 0, review: 0, duplicates: 0, pipeline: [] as { period: string; status: string }[] };
      }
    }
  }
  const sheetInfo = sheetNames ? { sheet_names: sheetNames } : {};
  // The rows of the sheet that was read, kept to say what kind of books export this is (a Day Book, or one ledger's extract).
  let firstSheetRows: string[][] | null = null;
  const primaryOutcome = await runExtract(
    {
      bytes: readBytes,
      filename,
      mime: null,
      sheetName: (doc.extracted as { sheet_name?: string } | null)?.sheet_name ?? null,
      side,
      businessId: doc.business_id,
      clientName: clientRow?.client_name ?? null,
      clientGstin: (clientRow as { gstin?: string | null } | null)?.gstin ?? null,
      sideLocked: (doc.extracted as { side_by?: string } | null)?.side_by === "person",
    },
    {
      // Returns, challans, registers and tax records hold no bank lines: they are never worth a 50-second AI read that can run into the server limit.
      llm: (await withinAiCap(db, doc.ca_firm_id)) && !TAX_REFERENCE_FILE.test(filename) ? practiceLlm({ timeoutMs: 50_000, budgetMs: 52_000 }) : null,
      ocr: practiceOcr(),
      pdfText: (b) => pdfText(b, password),
      pdfItems: (b) => pdfItems(b, password),
      layouts: { find: async (fp) => (await import("./layoutStore.server")).findLayout(db, doc.ca_firm_id, fp) },
      sheetRows: kind === "xlsx" ? await capturingSheetReader(await loadSheetReader(), (r) => (firstSheetRows = r)) : undefined,
      sheetsAll: kind === "xlsx" ? await loadSheetsReader() : undefined,
    },
  );
  // Optional fallback reader: a no-op unless UNSILOED_FALLBACK_ENABLED=true and a key is set. It never replaces a result that already ties.
  const outcome = await withUnsiloedFallback(primaryOutcome, {
    bytes: readBytes,
    filename,
    side,
    stored: (doc.extracted as { parser_fallback_result?: StoredResult | null } | null)?.parser_fallback_result ?? null,
    pendingJob: (doc.extracted as { parser_fallback_pending?: { job_id: string; tier: "fast" | "lite" } | null } | null)?.parser_fallback_pending ?? null,
    ledger: () => dbLedger(db, doc.ca_firm_id),
  });
  if (outcome.fallback?.pending) {
    // Remember the running job so its webhook can find this document, and keep it on the in-memory copy so later saves do not drop it.
    const extra = { ...(doc.extracted ?? {}), parser_fallback_pending: outcome.fallback.pending };
    (doc as { extracted: unknown }).extracted = extra;
    await db.from("ca_document_extractions").update({ extracted: extra }).eq("id", doc.id);
  }
  await logAiCalls(db, doc.ca_firm_id, doc.id, outcome.aiCalls);
  const keepAsReference = async () => {
    // A GST return or challan, ITC statement, 26AS, AIS, ITR, Form 3CD or a sales/purchase register has no bank lines by nature, even when
    // its columns read as some (a day of the month as an amount). It is kept as a reference, whatever rows were read from it.
    await db.from("ca_txns").delete().eq("extraction_id", doc.id).neq("match_status", "matched");
    await db.from("ca_review_items").delete().eq("extraction_id", doc.id).eq("status", "open");
    // Every file is either read with a row count or says plainly that nothing was read. "Parsed" with 0 rows is neither.
    const linesRead = Math.max(outcome.rows.length, (firstSheetRows ?? []).filter((r) => r.some((c) => String(c ?? "").trim())).length, (outcome.sourceText ?? "").split(/\r?\n/).filter((l) => l.trim()).length);
    const nothingRead = linesRead === 0;
    await db
      .from("ca_document_extractions")
      .update({
        extract_status: nothingRead ? "needs_review" : "parsed",
        review_state: "auto_accepted",
        side: null,
        classification: "reference",
        file_kind: outcome.kind,
        confidence: 1,
        row_count: linesRead,
        txn_count: 0,
        review_count: 0,
        duplicate_count: 0,
        error_message: nothingRead ? "Kept as a reference, but nothing could be read from it: it looks like a scanned image or an empty sheet. Upload the Excel, CSV or JSON version, or a PDF with selectable text." : null,
        extracted: { ...(doc.extracted ?? {}), kind: outcome.kind, reference: true, reference_kind: referenceInputKey(filename), lines_read: linesRead, text_preview: (outcome.sourceText ?? "").slice(0, 20_000) },
        extract_finished_at: new Date().toISOString(),
      })
      .eq("id", doc.id);
    await logActivity(db, doc.ca_firm_id, doc.business_id, "extract", `${filename} is a tax or return document. It has no bank transactions, so it is kept as a reference and not reconciled.`);
    await finishRun(db, runId, runStarted, { summary: `${filename}: kept as a reference document`, detail: { reference: true } });
    return { status: "parsed", txns: 0, review: 0, duplicates: 0, pipeline: [] as { period: string; status: string }[] };
    };
  // Tax and return files that cannot be read (a scan, an odd layout) are references too, not failures. Passwords still ask for the password.
  if (outcome.error && TAX_REFERENCE_FILE.test(filename) && !/^password/.test(outcome.error.code) && outcome.error.code !== "unsupported_type") return keepAsReference();
  if (outcome.error) return failWith(outcome.error.message, outcome.error.code, outcome.error.adminNote);
  if (outcome.side && outcome.side !== side) {
    // The content decides: a Tally ledger is the books even when its name says "bank".
    side = outcome.side;
    await db.from("ca_document_extractions").update({ side, classification: "document" }).eq("id", doc.id);
    await logActivity(
      db,
      doc.ca_firm_id,
      doc.business_id,
      "extract",
      side === "bank"
        ? `${filename} is a bank statement (its running balance follows line by line), so it was filed as Bank.`
        : `${filename} has Tally voucher columns, so it was filed as Books.`,
    );
  }
  if (outcome.register) {
    // A register is summarised, not reconciled: no transactions, nothing to review.
    const reg = outcome.register;
    // A GST file belongs to the GSTIN printed at its top. One for another taxpayer is held: it must not feed this client's GST checks.
    if (reg.gstin && !(doc.extracted as { owner_confirmed?: boolean } | null)?.owner_confirmed) {
      const { data: all } = await db.from("ca_clients").select("client_name, gstin, business_id").eq("ca_firm_id", doc.ca_firm_id).limit(2000);
      const mineGstin = (clientRow as { gstin?: string | null } | null)?.gstin ?? null;
      const g = gstinOwnership(reg.gstin, mineGstin, String((clientRow as { client_name?: string } | null)?.client_name ?? "this client"), ((all ?? []) as { client_name: string; gstin: string | null; business_id: string | null }[]).filter((c) => c.business_id !== doc.business_id).map((c) => ({ name: c.client_name, gstin: c.gstin })));
      if (g.state === "mismatch") {
        await db.from("ca_txns").delete().eq("extraction_id", doc.id).neq("match_status", "matched");
        await db.from("ca_document_extractions").update({
          extract_status: "needs_review", review_state: "needs_review", side: null, classification: reg.kind, file_kind: outcome.kind,
          row_count: reg.entries, txn_count: 0, review_count: 0, duplicate_count: 0,
          error_message: `${g.message} It is held and not used for any GST check until you move it to the right client or confirm it belongs here.`,
          extracted: { ...(doc.extracted ?? {}), source: (doc.extracted as { source?: string } | null)?.source ?? "Manual", kind: outcome.kind, register: reg, company_hold: g.message, text_preview: outcome.sourceText.slice(0, 20_000), ...sheetInfo },
          extract_finished_at: new Date().toISOString(),
        }).eq("id", doc.id);
        await logActivity(db, doc.ca_firm_id, doc.business_id, "extract", `${filename} was held: ${g.message}`.slice(0, 1900));
        await finishRun(db, runId, runStarted, { summary: `${filename}: held, GSTIN is another taxpayer's.`, detail: { held: true } });
        return { status: "needs_review", txns: 0, review: 0, duplicates: 0, pipeline: [] as { period: string; status: string }[] };
      }
    }
    // A GST file for a month outside the years this client's books cover is compared with the wrong months: say so on the file.
    if (reg.period && doc.business_id) {
      const [lo, hi] = await Promise.all([
        db.from("ca_txns").select("txn_date").eq("business_id", doc.business_id).order("txn_date", { ascending: true }).limit(1),
        db.from("ca_txns").select("txn_date").eq("business_id", doc.business_id).order("txn_date", { ascending: false }).limit(1),
      ]);
      const out = periodOutsideBooks(reg.period, (lo.data as { txn_date: string }[] | null)?.[0]?.txn_date ?? null, (hi.data as { txn_date: string }[] | null)?.[0]?.txn_date ?? null);
      if (out) reg.checks = [...(reg.checks ?? []), { ok: false, label: "Period", detail: out }];
    }
    const money = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
    const headline = `${reg.label}: ${reg.entries} entr${reg.entries === 1 ? "y" : "ies"}${reg.totals.length ? `, ${reg.totals.map((t) => `${t.label.toLowerCase()} ${money(t.amount)}`).join(", ")}` : ""}.`;
    await db.from("ca_txns").delete().eq("extraction_id", doc.id).neq("match_status", "matched");
    await db.from("ca_review_items").delete().eq("extraction_id", doc.id).eq("status", "open");
    await db
      .from("ca_document_extractions")
      .update({
        extract_status: "parsed",
        review_state: "auto_accepted",
        // A register is neither bank nor books: it must not be filed on either side, whatever its file name suggested.
        side: null,
        classification: reg.kind,
        file_kind: outcome.kind,
        confidence: 1,
        row_count: reg.entries,
        txn_count: 0,
        review_count: 0,
        duplicate_count: 0,
        error_message: null,
        extracted: {
          ...(doc.extracted ?? {}),
          source: (doc.extracted as { source?: string } | null)?.source ?? "Manual",
          kind: outcome.kind,
          register: reg,
          text_preview: outcome.sourceText.slice(0, 20_000),
          ...sheetInfo,
        },
        extract_finished_at: new Date().toISOString(),
      })
      .eq("id", doc.id);
    const failed = (reg.checks ?? []).filter((c) => !c.ok);
    const checksLine = reg.checks?.length
      ? failed.length
        ? ` Checks under GST/TDS/payroll rules: ${failed.map((c) => `${c.label}: ${c.detail}`).join(" ")}`
        : ` Checks under GST/TDS/payroll rules passed (${reg.checks.map((c) => c.label).join(", ")}).`
      : "";
    await logActivity(db, doc.ca_firm_id, doc.business_id, "extract", `${filename} read as ${headline} ${reg.note}${checksLine}`.slice(0, 1900));
    await finishRun(db, runId, runStarted, { summary: `${filename}: ${headline}`, detail: { register: reg.kind, entries: reg.entries } });
    return { status: "parsed", txns: 0, review: 0, duplicates: 0, pipeline: [] as { period: string; status: string }[] };
  }
  if (TAX_REFERENCE_FILE.test(filename) && !looksLikeBankStatement(outcome.rows)) return keepAsReference();
  if (outcome.rows.length === 0)
    return failWith(
      (() => {
        // Say what was seen, so the person knows whether the file is empty or simply not a statement.
        const seen = Math.max(((firstSheetRows as string[][] | null) ?? []).filter((r) => r.some((c) => String(c ?? "").trim())).length, (outcome.sourceText ?? "").split(/\r?\n/).filter((l) => l.trim()).length);
        return seen > 0
          ? `This file has ${seen} non-blank line${seen === 1 ? "" : "s"}, but none could be read as a transaction with a date and an amount. It is probably not the statement or ledger itself (a summary, a cover page, or a report from the GST portal or Tally).${outcome.note ? ` ${outcome.note}` : ""}`
          : "This file has no content to read. Open it to be sure, then upload the real statement.";
      })(),
      "empty",
    );

  // What people taught this client's Extract agent in earlier months.
  const memories = await loadMemories(db, doc.business_id);
  const remembered = applyMemory(outcome.rows, memories);
  const rows = remembered.rows;

  // A Tally or Zoho sync is the books as they stand in that system today. An entry deleted or changed there must disappear here too,
  // matched or not, so the next Recon sees what the books really hold.
  const syncSource = /tally/i.test(String((doc.extracted as { source?: string } | null)?.source ?? "")) ? "Tally" : /zoho/i.test(String((doc.extracted as { source?: string } | null)?.source ?? "")) ? "Zoho Books" : null;
  if (side === "books" && syncSource) await dropSyncedBooks(db, doc.id, syncSource);

  // Is the statement correct and complete? Checked from its own running balance, and against earlier statements of the account.
  let statementReport: (StatementCheck & { overlap: Overlap | null; bankTie?: { tied: boolean | null; source: string }; hold?: { reason: string; suggested: { id: string; name: string } | null } }) | null = null;
  // A ledger, Day Book or GST file is not a bank statement: its party names say nothing about whose it is.
  if (side === "bank" && outcome.documentKind !== "invoice" && outcome.documentKind !== "loan_statement" && !/ledger|tally|register|gstr|day_?book|trial|reference/i.test(outcome.documentKind ?? "") && rows.length) {
    const usable = rows.filter((r) => r.date && r.amount && r.direction);
    const check = checkStatement(
      usable.map((r) => ({ index: r.row_index, date: r.date!, amount: r.amount!, direction: r.direction!, balance: r.balance ?? null, flagged: r.parse_issues?.find((i) => /both filled|unsigned amount column/.test(i)) })),
      { printedOpening: printedOpeningFromText(outcome.sourceText) },
    );
    // The bank itself says the download stops at N entries: reading and balances can tie and the statement is still cut off.
    const cutOff = bankCutOffFromText(outcome.sourceText);
    if (cutOff) {
      check.status = check.status === "fail" ? "fail" : "warn";
      check.headline = `The bank says this statement is cut off: it prints only ${cutOff.toLocaleString("en-IN")} entries of the period. ${check.lines.toLocaleString("en-IN")} lines were read${check.last ? `, up to ${check.last}` : ""}. Download the rest of the period from the bank and upload it as well.`;
    }
    let overlap: Overlap | null = null;
    if (check.first && check.last) {
      const earlier = await fetchAll<{ txn_date: string; amount: number | string; direction: "in" | "out"; balance: number | string | null }>((a, b) =>
        db
          .from("ca_txns")
          .select("txn_date, amount, direction, balance")
          .eq("ca_firm_id", doc.ca_firm_id)
          .eq("business_id", doc.business_id)
          .eq("side", "bank")
          .neq("extraction_id", doc.id)
          .gte("txn_date", check.first!)
          .lte("txn_date", check.last!)
          .order("id")
          .range(a, b) as never,
      );
      overlap = findOverlap(
        usable.map((r) => ({ date: r.date!, amount: r.amount!, direction: r.direction!, balance: r.balance ?? null })),
        ((earlier ?? []) as { txn_date: string; amount: number | string; direction: "in" | "out"; balance: number | string | null }[]).map((e) => ({
          date: String(e.txn_date),
          amount: Number(e.amount),
          direction: e.direction,
          balance: e.balance === null || e.balance === undefined ? null : Number(e.balance),
        })),
      );
    }
    statementReport = { ...check, overlap };

    // What the bank itself prints (counts, totals, line numbers, pages) against what was read. A difference is evidence for a person,
    // never a reason to change a line. A bank that prints nothing to compare adds nothing.
    const tie = tieOut(outcome.bankSummary ?? null, {
      lines: usable.map((r) => ({ amount: r.amount!, direction: r.direction! })),
      opening: check.opening,
      closing: check.closing,
    });
    if (tie.checks.length) {
      statementReport.checks.push(...tie.checks);
      statementReport.bankTie = { tied: tie.tied, source: outcome.bankSummary?.source ?? "" };
      if (tie.tied === false) {
        const first = tie.checks.find((c) => c.ok === false)!;
        statementReport.status = "fail";
        statementReport.headline = `The bank's own figures do not match what was read. ${first.detail}`;
      } else if (tie.tied === true && (statementReport.status === "pass" || statementReport.status === "warn")) {
        statementReport.headline = `${statementReport.headline} Ties to the bank's own printed figures.`;
      }
    }

    // Does the statement belong to this client? The name printed on it is looked for among the firm's clients, and its account number
    // is compared with the client's Tally bank ledgers. A statement for another client is held, not filed.
    try {
      const text = outcome.sourceText ?? "";
      // A document carries the client's business id, which is not the id of the ca_clients row: compare on the same key.
      const { data: cl } = await db.from("ca_clients").select("id, business_id, client_name, client_status").eq("ca_firm_id", doc.ca_firm_id).limit(2000);
      // An archived client is never offered as the place a statement belongs.
      const clients = ((cl ?? []) as { id: string; business_id: string | null; client_name: string; client_status?: string | null }[]).filter((c) => c.client_status !== "archived" || c.business_id === doc.business_id).map((c) => ({ id: c.business_id ?? c.id, name: c.client_name }));
      const mine = clients.find((c) => c.id === doc.business_id);
      const { data: co } = await db.from("ca_tally_companies").select("id").eq("ca_firm_id", doc.ca_firm_id).eq("business_id", doc.business_id).limit(1);
      let banks: string[] | null = null;
      if ((co ?? [])[0]) {
        const { data: lg } = await db.from("ca_tally_ledgers").select("name, parent").eq("company_id", (co as { id: string }[])[0]!.id);
        banks = ((lg ?? []) as { name: string; parent: string | null }[]).filter((l) => /bank/i.test(l.parent ?? "")).map((l) => l.name);
      }
      const j = judgeOwnership({ text, filename, clientId: doc.business_id ?? "", clientName: mine?.name ?? "", clients, bankLedgers: banks });
      const extra = [
        { ok: j.owner.state === "match" ? true : j.owner.state === "mismatch" ? false : null, label: "Account holder", detail: j.owner.message },
        ...(j.account ? [{ ok: j.account.state === "match" ? true : j.account.state === "mismatch" ? false : null, label: "Account number", detail: j.account.message }] : []),
      ];
      statementReport.checks.push(...extra);
      const confirmed = Boolean((doc.extracted as { owner_confirmed?: boolean } | null)?.owner_confirmed);
      if (extra.some((c) => c.ok === false)) {
        statementReport.status = "fail";
        statementReport.headline = `This statement may belong to another client or account. ${extra.find((c) => c.ok === false)!.detail}`;
      }
      if (j.hold && !confirmed) {
        statementReport.hold = { reason: j.owner.message, suggested: j.suggested };
      }
    } catch (e) {
      console.error(`[practice] owner check for ${doc.id} failed: ${(e as Error).message}`);
    }
  }


  // Layout memory: a layout the AI read that passed the statement's own checks is remembered; one that stops tying is counted and, after
  // two in a row, dropped. Counts and column positions only. A statement held for another client's name is not evidence about a layout.
  if (side === "bank" && statementReport && (outcome.layoutCandidate || outcome.layoutMiss)) {
    const passed = balanceCarries(statementReport) && statementReport.bankTie?.tied !== false && !statementReport.hold;
    await (await import("./layoutStore.server")).recordLayoutUse(db, doc.ca_firm_id, outcome, passed);
    if (outcome.layoutMiss) await logActivity(db, doc.ca_firm_id, doc.business_id, "extract", `A remembered statement layout did not hold for ${filename}; it was read by the AI instead.`);
  }

  // Another client's statement: nothing is filed. A person moves it to the right client or says it is right. Until then no line of it
  // can reach this client's reconciliation or an approval.
  // The same for a Tally export: it names the company it came from. Another company's books must not be filed under this client.
  let companyHold: string | null = null;
  const tallyExcel = (outcome.kind === "xlsx" || outcome.kind === "csv") && /ledger_export|tally/.test(outcome.documentKind ?? "");
  if (side === "books" && (outcome.kind === "tally_xml" || tallyExcel) && !(doc.extracted as { owner_confirmed?: boolean } | null)?.owner_confirmed && !syncSource) {
    const company = outcome.kind === "tally_xml" ? tallyCompanyName(outcome.sourceText ?? "") : titleCompany(outcome.sourceText ?? "");
    if (company) {
      const { data: me } = await db.from("ca_clients").select("client_name").eq("ca_firm_id", doc.ca_firm_id).eq("business_id", doc.business_id).limit(1);
      const clientName = String((me ?? [])[0]?.client_name ?? "");
      const c = clientName ? compareOwner(company, clientName) : null;
      if (c?.state === "mismatch") companyHold = `This Tally file is for "${company}", not ${clientName}.`;
    }
  }
  if (statementReport?.hold || companyHold) {
    const holdReason = companyHold ?? statementReport!.hold!.reason;
    await db.from("ca_txns").delete().eq("extraction_id", doc.id).eq("match_status", "unmatched").eq("created_via", "extract");
    await db.from("ca_review_items").delete().eq("extraction_id", doc.id).eq("status", "open");
    await db
      .from("ca_document_extractions")
      .update({
        extract_status: "needs_review",
        review_state: "needs_review",
        classification: outcome.documentKind ?? "bank_statement",
        file_kind: outcome.kind,
        side,
        row_count: rows.length,
        txn_count: 0,
        review_count: 0,
        duplicate_count: 0,
        error_message: companyHold ? `${companyHold} Its entries are held.` : "This statement looks like it belongs to another client. Its lines are held.",
        extracted: { ...(doc.extracted ?? {}), source: (doc.extracted as { source?: string } | null)?.source ?? "Manual", kind: outcome.kind, read_by: outcome.readBy ?? null, text_preview: outcome.sourceText.slice(0, 20_000), ...(statementReport ? { statement_check: statementReport } : { company_hold: companyHold }), ...(outcome.fallback?.record ? { parser_fallback: outcome.fallback.record, parser_fallback_pending: undefined, parser_fallback_result: undefined } : {}), ...sheetInfo },
        extract_finished_at: new Date().toISOString(),
      })
      .eq("id", doc.id);
    await logActivity(db, doc.ca_firm_id, doc.business_id, "extract", `${filename} was held: ${holdReason} Nothing was filed. Move it to the right client or confirm it belongs here.`.slice(0, 1900));
    await finishRun(db, runId, runStarted, { summary: `${filename}: held, may belong to another client.`, detail: { held: true } });
    return { status: "needs_review", txns: 0, review: 0, duplicates: 0, pipeline: [] as { period: string; status: string }[] };
  }

  // Replace the previous run's unconfirmed output.
  await db
    .from("ca_txns")
    .delete()
    .eq("extraction_id", doc.id)
    // Unmatched lines, lines reconciliation left as exceptions (it set that status, not a person), and the invoice lines kept out of
    // reconciliation: a re-read replaces them. A matched line, and a line a person ignored, stay. Leaving the exceptions behind made
    // every corrected line look like a duplicate of its old, wrong self, so "Read again" kept the old reading (D-004).
    .or("match_status.in.(unmatched,exception),recon_tag.eq.invoice")
    .eq("created_via", "extract");
  await db
    .from("ca_review_items")
    .delete()
    .eq("extraction_id", doc.id)
    .eq("status", "open");

  // A re-read of the same file must not add a line the first read already stored. Matched lines are kept across a re-read, and
  // the narration can come out a little differently (a different reader, a wrapped line), which changes the narration-based key.
  // The running balance does not change, so a stored line with the same date, direction, amount and balance is the same line.
  const sameLine = (r: { txn_date?: string | null; date?: string | null; direction: string | null; amount: number | null; balance: number | null }) =>
    r.balance == null || r.amount == null ? null : `${String(r.txn_date ?? r.date ?? "").slice(0, 10)}|${r.direction}|${Math.round(Number(r.amount) * 100)}|${Math.round(Number(r.balance) * 100)}`;
  // A count, not a set: two real lines can share date, direction, amount and balance (a debit that is reversed a few seconds later leaves the same
  // balance behind), and if only one of them is still stored the other is a new line, not a duplicate (D-004).
  const alreadyStored = new Map<string, number>();
  let reReadSkipped = 0;
  {
    const kept = await fetchAll<{ txn_date: string; direction: string; amount: number; balance: number | null }>((a, b) => db.from("ca_txns").select("txn_date, direction, amount, balance").eq("extraction_id", doc.id).order("id").range(a, b) as never, 50_000);
    for (const k of kept as { txn_date: string; direction: string; amount: number; balance: number | null }[]) {
      const key = sameLine(k);
      if (key) alreadyStored.set(key, (alreadyStored.get(key) ?? 0) + 1);
    }
  }

  let otherAccountKept = 0;
  // Two lines of one file with the same date, direction, amount and narration but different running balances are two real
  // transactions: the second gets a key of its own (the first keeps the plain key, so existing data is unaffected).
  // The key of every candidate line is worked out BEFORE any line is skipped, in file order. If a re-read first dropped the lines the
  // file already holds, a genuine repeat (two debits of the same amount on one day) would lose its "second occurrence" suffix and take
  // the plain key of the first line that is still stored, and be thrown away as a duplicate (D-004: one 15,430 debit went missing).
  const candidates = rows.filter((r) => r.route === "transaction" && r.date && r.amount && r.direction);
  const candidateKeys = dedupeKeysInOrder(
    candidates.map((r) => ({ date: r.date!, direction: r.direction!, amount: r.amount!, reference: r.reference, description: r.description, balance: r.balance ?? null })),
    { business_id: doc.business_id, side },
  );
  const txnRows = candidates
    .map((r, i) => ({ r, key: candidateKeys[i]! }))
    .filter(({ r }) => {
      const key = sameLine({ date: r.date, direction: r.direction, amount: r.amount, balance: r.balance });
      if (takeStoredLine(alreadyStored, key)) {
        reReadSkipped += 1;
        return false;
      }
      return true;
    })
    .map(({ r, key }) => ({
      ca_firm_id: doc.ca_firm_id,
      business_id: doc.business_id,
      extraction_id: doc.id,
      side,
      direction: r.direction!,
      amount: r.amount!,
      currency: r.currency,
      txn_date: r.date!,
      counterparty: r.counterparty,
      reference: r.reference,
      description: r.description || null,
      category: r.category,
      balance: r.balance,
      confidence: r.confidence,
      raw_text: r.raw_text.slice(0, 4000),
      row_index: r.row_index,
      dedupe_key: key,
      created_via: "extract",
      created_by: doc.uploaded_by,
      ...reconStatusFor(outcome.documentKind),
      // A sales invoice or a purchase bill is not a bank movement: its receipt or payment is a separate voucher. Keeping the invoice
      // out of bank reconciliation stops a bank receipt being "matched" to the invoice it settles.
      ...(side === "books" && (r.category === "sales_invoice" || r.category === "purchase_invoice" || isAccrualVoucher(r.description, r.raw_text)) ? { match_status: "ignored" as const, recon_tag: "invoice" as const } : {}),
    }));

  let inserted = 0;
  const landed = new Set<string>();
  const keptOriginal = new Set<string>();   // lines kept as another account's, under a key of their own
  for (let i = 0; i < txnRows.length; i += 500) {
    const chunk = txnRows.slice(i, i + 500);
    const { data, error } = await db
      .from("ca_txns")
      .upsert(chunk, {
        onConflict: "ca_firm_id,dedupe_key",
        ignoreDuplicates: true,
      })
      .select("id, dedupe_key");
    if (error) return failWith(`Saving transactions failed: ${error.message}`);
    inserted += data?.length ?? 0;
    for (const r of (data ?? []) as { dedupe_key?: string }[]) if (r.dedupe_key) landed.add(r.dedupe_key);
  }
  // A line that was not saved matched one already filed. That is a repeat only when both come from the same bank account
  // (two statements that overlap). The same reference on a statement of ANOTHER account of the client is the other half of a
  // transfer between the client's own accounts, or a coincidence: it is a real line of this account and is kept.
  if (side === "bank" && inserted < txnRows.length) {
    try {
      const mine = accountTail(statementAccount(outcome.sourceText ?? "", filename).accountNo);
      const skipped = txnRows.filter((r) => !landed.has(r.dedupe_key));
      if (mine && skipped.length && skipped.length <= 2000) {
        const holders = new Map<string, string>();
        for (let i = 0; i < skipped.length; i += 25) {
          const { data: hit } = await db
            .from("ca_txns")
            .select("dedupe_key, extraction_id")
            .eq("ca_firm_id", doc.ca_firm_id)
            .in("dedupe_key", skipped.slice(i, i + 25).map((r) => r.dedupe_key));
          for (const h of (hit ?? []) as { dedupe_key: string; extraction_id: string | null }[]) if (h.extraction_id && h.extraction_id !== doc.id) holders.set(h.dedupe_key, h.extraction_id);
        }
        const otherIds = [...new Set(holders.values())];
        const tails = new Map<string, string | null>();
        for (let i = 0; i < otherIds.length; i += 50) {
          const { data: docs } = await db.from("ca_document_extractions").select("id, original_filename, extracted").in("id", otherIds.slice(i, i + 50));
          for (const d of (docs ?? []) as { id: string; original_filename: string | null; extracted: { account_no?: string | null; text_preview?: string } | null }[])
            tails.set(d.id, accountTail(d.extracted?.account_no ?? statementAccount(d.extracted?.text_preview ?? "", d.original_filename ?? "").accountNo));
        }
        const keep = skipped
          .filter((r) => {
            const other = tails.get(holders.get(r.dedupe_key) ?? "");
            const kept = Boolean(other) && other !== mine;
            if (kept) keptOriginal.add(r.dedupe_key);
            return kept;
          })
          .map((r) => ({ ...r, dedupe_key: `${r.dedupe_key}@${mine}` }));
        for (let i = 0; i < keep.length; i += 500) {
          const { data, error } = await db.from("ca_txns").upsert(keep.slice(i, i + 500), { onConflict: "ca_firm_id,dedupe_key", ignoreDuplicates: true }).select("id");
          if (error) return failWith(`Saving transactions failed: ${error.message}`);
          inserted += data?.length ?? 0;
          otherAccountKept += keep.slice(i, i + 500).length;
        }
      }
    } catch (e) {
      console.error(`[practice] other-account check for ${doc.id} failed: ${(e as Error).message}`);
    }
  }
  const crossDocDuplicates = Math.max(0, txnRows.length - inserted);
  // Which earlier file already holds the lines that were skipped, so "291 duplicates skipped" can say where they are.
  const duplicateSources: { name: string; count: number }[] = [];
  if (crossDocDuplicates > 0) {
    try {
      const skippedKeys = txnRows.filter((r) => !landed.has(r.dedupe_key) && !keptOriginal.has(r.dedupe_key)).map((r) => r.dedupe_key).slice(0, 5000);
      const holderOf = new Map<string, string>();
      for (let i = 0; i < skippedKeys.length; i += 100) {
        const { data: hit } = await db.from("ca_txns").select("dedupe_key, extraction_id").eq("ca_firm_id", doc.ca_firm_id).in("dedupe_key", skippedKeys.slice(i, i + 100));
        for (const h of (hit ?? []) as { dedupe_key: string; extraction_id: string | null }[]) if (h.extraction_id && h.extraction_id !== doc.id) holderOf.set(h.dedupe_key, h.extraction_id);
      }
      const perDoc = new Map<string, number>();
      for (const id of holderOf.values()) perDoc.set(id, (perDoc.get(id) ?? 0) + 1);
      const ids = [...perDoc.keys()];
      if (ids.length) {
        const { data: names } = await db.from("ca_document_extractions").select("id, original_filename").in("id", ids.slice(0, 50));
        for (const n of (names ?? []) as { id: string; original_filename: string | null }[]) duplicateSources.push({ name: n.original_filename ?? "an earlier file", count: perDoc.get(n.id) ?? 0 });
        duplicateSources.sort((a, b) => b.count - a.count);
      }
    } catch (e) {
      console.error(`[practice] duplicate sources for ${doc.id} failed: ${(e as Error).message}`);
    }
  }

  // Audit rule: a re-read never turns a line the file already holds into a question. A line sent to review that has the same date, direction and
  // amount as a line this file already stored is the same line read a second way ("(as per details)" over a bill and its taxes), so it is not
  // asked again. Applies only to a re-read: on a first read nothing is stored yet.
  const heldAlready = new Set<string>();
  if (alreadyStored.size || reReadSkipped) {
    const held = await fetchAll<{ txn_date: string; direction: string; amount: number }>((a, b) => db.from("ca_txns").select("txn_date, direction, amount").eq("extraction_id", doc.id).order("id").range(a, b) as never, 50_000);
    for (const k of held) heldAlready.add(`${String(k.txn_date).slice(0, 10)}|${k.direction}|${Math.round(Number(k.amount) * 100)}`);
  }
  const reviewRows = rows
    .filter((r) => r.route === "review")
    .filter((r) => !(r.date && r.direction && r.amount && heldAlready.has(`${String(r.date).slice(0, 10)}|${r.direction}|${Math.round(Number(r.amount) * 100)}`)))
    .map((r) => ({
      ca_firm_id: doc.ca_firm_id,
      business_id: doc.business_id,
      extraction_id: doc.id,
      row_index: r.row_index,
      side,
      raw_text: r.raw_text.slice(0, 4000),
      proposed: {
        date: r.date,
        amount: r.amount,
        direction: r.direction,
        description: r.description,
        counterparty: r.counterparty,
        reference: r.reference,
        category: r.category,
        currency: r.currency,
        balance: r.balance,
      },
      confidence: r.confidence,
      reason: (r.reason ?? "Low confidence").slice(0, 1000),
    }));
  if (reviewRows.length) {
    const { error } = await db.from("ca_review_items").upsert(reviewRows, {
      onConflict: "extraction_id,row_index",
      ignoreDuplicates: true,
    });
    if (error) return failWith(`Saving review items failed: ${error.message}`);
  }
  const { count: openReview } = await db
    .from("ca_review_items")
    .select("id", { count: "exact", head: true })
    .eq("extraction_id", doc.id)
    .eq("status", "open");

  // The lines this file holds NOW, not just the ones this read added: a re-read that finds everything already stored inserts nothing, and
  // recording 0 would hide every stored line of the file from Recon and the MIS.
  const { count: storedTxns } = await db.from("ca_txns").select("id", { count: "exact", head: true }).eq("extraction_id", doc.id);

  const confidences = rows.map((r) => r.confidence);
  const avg = confidences.length
    ? round2(confidences.reduce((s, c) => s + c, 0) / confidences.length)
    : 0;
  // A statement whose own checks failed is held for a person, not called processed. Its lines stay exactly as read; a partner or
  // manager accepts it (with a reason) or the file is corrected and uploaded again.
  const verificationFailed = statementReport?.status === "fail" && !statementReport?.hold;
  const status = (openReview ?? 0) > 0 || verificationFailed ? "needs_review" : "parsed";
  await db
    .from("ca_document_extractions")
    .update({
      extract_status: status,
      review_state: status === "parsed" ? "auto_accepted" : "needs_review",
      classification:
        outcome.documentKind ??
        (side === "bank" ? "bank_statement" : "document"),
      file_kind: outcome.kind,
      side,
      confidence: avg,
      row_count: rows.length,
      txn_count: Math.max(inserted, storedTxns ?? 0),
      review_count: openReview ?? 0,
      // Lines this file already held from its earlier read are not duplicates: they are kept, and counted on their own (kept_on_reread).
      duplicate_count: outcome.duplicateRows + crossDocDuplicates,
      error_message:
        rows.length === 0
          ? "No transactions were found in this file."
          : verificationFailed
            ? `Held: verification failed. ${statementReport?.headline ?? ""}`.trim().slice(0, 500)
            : null,
      extracted: {
        ...(doc.extracted ?? {}),
        source:
          (doc.extracted as { source?: string } | null)?.source ?? "Manual",
        kind: outcome.kind,
        // Who read the lines: the rules, the rules using a remembered layout, or the AI. Shown on the document.
        read_by: outcome.readBy ?? null,
        text_preview: outcome.sourceText.slice(0, 20_000),
        // Where the lines that were skipped as already held are: the earlier file and how many lines of this one it holds.
        duplicate_sources: duplicateSources.slice(0, 5),
        kept_on_reread: reReadSkipped,
        // The account this statement is for, so a later statement of another account is never taken for a repeat of this one.
        ...(side === "bank" ? { account_no: statementAccount(outcome.sourceText ?? "", filename).accountNo } : {}),
        ...(statementReport ? { statement_check: statementReport } : {}),
        // What the intake gate needs to judge the file later (counts and codes only; see intake/gate.ts).
        intake_facts: await (await import("./intake/readFacts.server")).factsFromRead(bytes, filename, { text: outcome.sourceText ?? "", linesRead: rows.length, documentKind: outcome.documentKind ?? null }).catch(() => null),
        // What the file covers (the dates of its own lines) and, for a Tally export, whether it is a Day Book or one ledger's extract.
        // Every screen that asks "has the client sent it?" reads these, not the upload date.
        date_range: dateRangeOf(rows),
        ...(side === "bank" && outcome.documentKind !== "loan_statement" ? (() => { const sp = statedPeriod(outcome.sourceText ?? ""); return sp ? { statement_period: sp } : {}; })() : {}),
        ...(side === "books" && firstSheetRows ? { books_kind: booksExportKind(firstSheetRows) } : {}),
        // Which reader produced these lines, and the credits it used. Present only when the optional fallback was used.
        ...(outcome.fallback?.record ? { parser_fallback: outcome.fallback.record, parser_fallback_pending: undefined, parser_fallback_result: undefined } : {}),
        ...sheetInfo,
      },
      extract_finished_at: new Date().toISOString(),
    })
    .eq("id", doc.id);

  const parts = [
    `${filename} read: ${inserted} transaction${inserted === 1 ? "" : "s"} extracted`,
  ];
  const prefilledByMemory = remembered.applied.length;
  if (prefilledByMemory)
    parts.push(
      `${prefilledByMemory} pre-filled from your earlier corrections, for you to confirm`,
    );
  if (openReview) parts.push(`${openReview} sent to review`);
  if (otherAccountKept)
    parts.push(`${otherAccountKept} kept that also appear${otherAccountKept === 1 ? "s" : ""} on a statement of another account of this client (transfers between the client's own accounts)`);
  if (outcome.duplicateRows + crossDocDuplicates)
    parts.push(
      `${outcome.duplicateRows + crossDocDuplicates} duplicate${outcome.duplicateRows + crossDocDuplicates === 1 ? "" : "s"} skipped or flagged`,
    );
  const overlapLine = statementReport?.overlap ? overlapSentence(statementReport.overlap, rows.length) : null;
  await logActivity(
    db,
    doc.ca_firm_id,
    doc.business_id,
    "extract",
    `${parts.join(", ")}.${outcome.note ? ` ${outcome.note}` : ""}${statementReport ? ` Statement check: ${statementReport.headline}` : ""}${overlapLine ? ` ${overlapLine}` : ""}`.slice(0, 1900),
  );

  if (doc.business_id) await autoResolveChases(db, { ...doc, side }, filename);
  if (remembered.applied.length)
    await markMemoriesApplied(
      db,
      remembered.applied.map((a) => a.memoryId),
    );
  const released = remembered.applied.filter((a) => a.released).length;
  await finishRun(db, runId, runStarted, {
    summary: `${parts.join(", ")}.`,
    detail: {
      txns: inserted,
      review: openReview ?? 0,
      duplicates: outcome.duplicateRows + crossDocDuplicates,
      memory_applied: remembered.applied.length,
      memory_released: released,
    },
  });

  // Chain: once both sides of a month are in, Recon runs by itself.
  let pipeline: { period: string; status: string }[] = [];
  try {
    pipeline = await afterExtraction(db, doc);
  } catch (e) {
    console.error(`[practice] pipeline after ${doc.id} failed: ${(e as Error).message}`);
  }
  return {
    status,
    txns: inserted,
    review: openReview ?? 0,
    duplicates: outcome.duplicateRows + crossDocDuplicates,
    pipeline,
  };
}

/**
 * Removes every line a Tally sync filed for one document, including lines already matched. A bank line that was matched
 * to one of them is un-matched again (the match is kept in the history as reversed), and the exceptions of the removed
 * lines go with them, so a deleted voucher leaves no stale book line and no false exception behind.
 */
export async function dropSyncedBooks(db: Db, extractionId: string, system = "Tally"): Promise<{ removed: number; reopened: number }> {
  const lines = await fetchAll<{ id: string }>((a, b) => db.from("ca_txns").select("id").eq("extraction_id", extractionId).eq("side", "books").order("id").range(a, b) as never, 50_000);
  const ids = lines.map((l) => l.id);
  if (!ids.length) return { removed: 0, reopened: 0 };
  const banks = new Set<string>();
  const now = new Date().toISOString();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const { data: ms } = await db.from("ca_recon_matches").select("id, bank_txn_id").eq("status", "active").overlaps("book_txn_ids", chunk);
    for (const m of (ms ?? []) as { id: string; bank_txn_id: string }[]) {
      banks.add(m.bank_txn_id);
      await db.from("ca_recon_matches").update({ status: "reversed", reversed_at: now, notes: `The book entry is no longer in ${system}.` }).eq("id", m.id).eq("status", "active");
    }
  }
  const bankIds = [...banks];
  for (let i = 0; i < bankIds.length; i += 200) await db.from("ca_txns").update({ match_status: "unmatched" }).in("id", bankIds.slice(i, i + 200)).eq("match_status", "matched");
  for (let i = 0; i < ids.length; i += 200) await db.from("ca_txns").delete().in("id", ids.slice(i, i + 200));
  return { removed: ids.length, reopened: bankIds.length };
}

/**
 * Removes an uploaded file and what was read from it: its lines, its open review items and its exceptions. Any match that used one of
 * its lines is reversed (kept in the history as reversed) and the line on the other side becomes unmatched again, so nothing is left
 * pointing at a file that is gone. The stored original is kept. A bank statement is removed only by a partner, because verification
 * and the MIS rest on it.
 */
export async function removeDocument(db: Db, ctx: FirmContext, extractionId: string): Promise<{ filename: string; lines: number; matchesReversed: number }> {
  const { data: doc } = await db.from("ca_document_extractions").select("id, business_id, original_filename, side").eq("id", extractionId).eq("ca_firm_id", ctx.firmId).maybeSingle();
  if (!doc) throw new PracticeError("not_found", "File not found.");
  const filename = String(doc.original_filename ?? "this file");
  if (doc.side === "bank" && !(await import("./db.server")).canSignOff(ctx)) throw new PracticeError("forbidden", "Only a partner can remove a bank statement. A books file can be removed by anyone on the team.");
  const lines = await fetchAll<{ id: string; side: string }>((a, b) => db.from("ca_txns").select("id, side").eq("extraction_id", extractionId).order("id").range(a, b) as never, 50_000);
  const ids = lines.map((l) => l.id);
  const now = new Date().toISOString();
  let reversed = 0;
  const reopenBank = new Set<string>();
  const reopenBooks = new Set<string>();
  // A match is reversed when either side was in this file. Read the matches in parallel batches, then reverse them in batches by id:
  // one request per match made removing a file of a few thousand lines take minutes.
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
  const found = new Map<string, { id: string; bank_txn_id: string; book_txn_ids: string[] }>();
  for (let i = 0; i < chunks.length; i += 6) {
    const batch = await Promise.all(chunks.slice(i, i + 6).map(async (chunk) => {
      const [byBank, byBook] = await Promise.all([
        db.from("ca_recon_matches").select("id, bank_txn_id, book_txn_ids").eq("status", "active").in("bank_txn_id", chunk),
        db.from("ca_recon_matches").select("id, bank_txn_id, book_txn_ids").eq("status", "active").overlaps("book_txn_ids", chunk),
      ]);
      return [...(byBank.data ?? []), ...(byBook.data ?? [])] as { id: string; bank_txn_id: string; book_txn_ids: string[] }[];
    }));
    for (const m of batch.flat()) found.set(m.id, m);
  }
  const matchIds = [...found.keys()];
  for (let i = 0; i < matchIds.length; i += 200) {
    const done = await db.from("ca_recon_matches").update({ status: "reversed", reversed_at: now, reversed_by: ctx.userId, notes: `The file ${filename} was removed.` }).in("id", matchIds.slice(i, i + 200)).eq("status", "active").select("id");
    for (const row of (done.data ?? []) as { id: string }[]) {
      const m = found.get(row.id)!;
      reversed++;
      reopenBank.add(m.bank_txn_id);
      for (const b of m.book_txn_ids ?? []) reopenBooks.add(b);
    }
  }
  const gone = new Set(ids);
  const reopen = [...reopenBank, ...reopenBooks].filter((x) => !gone.has(x));
  for (let i = 0; i < reopen.length; i += 200) await db.from("ca_txns").update({ match_status: "unmatched" }).in("id", reopen.slice(i, i + 200)).eq("match_status", "matched");
  // One statement removes the file and, by the database's own cascade, every line, review item and exception that hangs from it: the removal
  // either completes or changes nothing. Deleting the lines in many requests first left a file half removed when the request was cut off
  // (D-070: 1,200 of 1,624 lines left, and the file still listed as complete). The match reversal above is repeatable, so a retry finishes the job.
  const del = await db.from("ca_document_extractions").delete().eq("id", extractionId).eq("ca_firm_id", ctx.firmId).select("id");
  if (del.error) throw new PracticeError("db_error", `The file could not be removed: ${del.error.message}. Nothing was removed; try again.`);
  if (!(del.data ?? []).length) throw new PracticeError("not_found", "The file was already removed.");
  await logActivity(db, ctx.firmId, doc.business_id as string | null, "extract", `${filename} was removed${lines.length ? `: ${lines.length} line${lines.length === 1 ? "" : "s"} taken out` : ""}${reversed ? `, ${reversed} match${reversed === 1 ? "" : "es"} reversed and the other side is open again` : ""}. The original file is kept.`.slice(0, 1900));
  return { filename, lines: lines.length, matchesReversed: reversed };
}

/** What is in each sheet of a stored Excel file, so a person can choose which one to read. */
export async function previewDocumentSheets(db: Db, ctx: FirmContext, extractionId: string) {
  const { data: doc } = await db.from("ca_document_extractions").select("id, business_id, storage_path, side, original_filename, extracted").eq("id", extractionId).eq("ca_firm_id", ctx.firmId).maybeSingle();
  if (!doc || !doc.storage_path) throw new PracticeError("not_found", "File not found.");
  const bytes = await download(db, String(doc.storage_path));
  const sheets = (await loadSheetsReader())(bytes);
  const { data: client } = doc.business_id ? await db.from("ca_clients").select("client_name").eq("ca_firm_id", ctx.firmId).eq("business_id", doc.business_id).maybeSingle() : { data: null };
  const { describeSheets } = await import("./extract/sheets");
  const { REGISTER_LABELS } = await import("./extract/registers");
  const side = doc.side === "bank" || doc.side === "books" ? (doc.side as "bank" | "books") : undefined;
  const chosen = ((doc.extracted ?? {}) as { sheet_name?: string }).sheet_name ?? null;
  return { sheets: describeSheets(sheets, (client?.client_name as string | undefined) ?? null, side, (k) => (REGISTER_LABELS as Record<string, string>)[k] ?? k), chosen };
}

const CHASE_HINTS: { re: RegExp; side: Side | null }[] = [
  { re: /bank/i, side: "bank" },
  { re: /invoice|bill|tally|ledger|books|purchase|sales/i, side: "books" },
];

/** A document arriving for a client closes the chase that was waiting for it. */
async function autoResolveChases(
  db: Db,
  doc: ExtractionRow & { side: Side },
  filename: string,
) {
  const { data: openAll } = await db
    .from("ca_document_requests")
    .select("id, title, doc_types, business_id, period")
    .eq("ca_firm_id", doc.ca_firm_id)
    .eq("business_id", doc.business_id)
    .eq("status", "open")
    .order("created_at", { ascending: true });
  if (!openAll?.length) return;
  // A chase for a named month closes only when this document covers that month.
  const dates = await fetchAll<{ txn_date: string }>((a, b) => db.from("ca_txns").select("txn_date").eq("extraction_id", doc.id).order("id").range(a, b) as never, 20_000);
  const covered = new Set(periodsOf(dates.map((d) => d.txn_date)));
  const open = openAll.filter((r) => {
    if (r.id === doc.request_id) return true;
    if (!r.period) return true;
    return covered.has(r.period);
  });
  if (!open.length) return;
  const linked = doc.request_id
    ? open.find((r) => r.id === doc.request_id)
    : undefined;
  const byType = open.find((r) => {
    const text = `${r.title} ${(r.doc_types ?? []).join(" ")}`;
    return CHASE_HINTS.some((h) => h.re.test(text) && h.side === doc.side);
  });
  const target = linked ?? byType ?? (open.length === 1 ? open[0] : undefined);
  if (!target) return;
  const now = new Date().toISOString();
  const { data: done } = await db
    .from("ca_document_requests")
    .update({
      status: "fulfilled",
      fulfilled_at: now,
      linked_extraction_id: doc.id,
      resolved_reason: "document_received",
      next_follow_up_at: null,
    })
    .eq("id", target.id)
    .eq("status", "open")
    .select("id")
    .maybeSingle();
  if (!done) return;
  const note = `Document received (${filename}). Chase closed automatically.`;
  await chaserEvent(db, {
    chaser_id: target.id,
    ca_firm_id: doc.ca_firm_id,
    business_id: doc.business_id,
    event_type: "auto_resolved",
    note,
    metadata: { extraction_id: doc.id },
  });
  await logActivity(
    db,
    doc.ca_firm_id,
    doc.business_id,
    "chaser",
    `Chase "${target.title}" closed automatically because ${filename} arrived.`,
  );
}

/** Processes documents waiting in the queue (Gmail / WhatsApp arrivals, retries). */
export async function processQueue(
  limit = 5,
): Promise<{ processed: number; results: { id: string; status: string }[] }> {
  const db = await adminDb();
  const now = new Date().toISOString();
  const staleBefore = new Date(Date.now() - STALE_PROCESSING_MS).toISOString();
  const { data } = await db
    .from("ca_document_extractions")
    .select("id, extract_status, source_type")
    .or(
      `extract_status.eq.queued,and(extract_status.eq.processing,extract_started_at.lt.${staleBefore}),and(extract_status.eq.failed,extract_next_attempt_at.lte.${now})`,
    )
    .lt("extract_attempts", MAX_EXTRACT_ATTEMPTS)
    .order("created_at", { ascending: true })
    .limit(limit);
  const results: { id: string; status: string }[] = [];
  for (const row of data ?? []) {
    try {
      const r = await processExtraction(db, row.id, {
        trigger:
          row.extract_status === "queued" && row.source_type !== "upload"
            ? "channel"
            : "retry",
      });
      results.push({ id: row.id, status: r.status });
    } catch (e) {
      console.error(
        `[practice] queue item ${row.id} failed: ${(e as Error).message}`,
      );
      const { data: after } = await db
        .from("ca_document_extractions")
        .select("extract_attempts")
        .eq("id", row.id)
        .maybeSingle();
      // An unexpected error is treated as temporary: retried with backoff.
      const retryAt = nextAttemptAt(after?.extract_attempts ?? MAX_EXTRACT_ATTEMPTS);
      await db
        .from("ca_document_extractions")
        .update({
          extract_status: "failed",
          error_message: (e as Error).message.slice(0, 500),
          extract_next_attempt_at: retryAt?.toISOString() ?? null,
        })
        .eq("id", row.id);
      results.push({ id: row.id, status: "failed" });
    }
  }
  return { processed: results.length, results };
}

/** Assign (or re-assign) a document to a client and re-extract it under that client. */
export async function assignDocument(
  db: Db,
  ctx: FirmContext,
  extractionId: string,
  businessId: string,
  side?: Side,
) {
  const { data: doc } = await db
    .from("ca_document_extractions")
    .select("id, business_id, side, extracted, source_type, gmail_sender_email, gmail_match_method, row_count")
    .eq("id", extractionId)
    .eq("ca_firm_id", ctx.firmId)
    .maybeSingle();
  if (!doc) throw new PracticeError("not_found", "Document not found.");
  const clientChanged = doc.business_id !== businessId;
  const sideChanged = Boolean(side) && side !== doc.side;
  const { count: matched } = await db
    .from("ca_txns")
    .select("id", { count: "exact", head: true })
    .eq("extraction_id", extractionId)
    .neq("match_status", "unmatched");
  if (matched && (clientChanged || sideChanged))
    throw new PracticeError(
      "conflict",
      `This document already has reconciled transactions. Reverse those matches before moving it ${clientChanged ? "to another client" : "to the other side"}.`,
    );
  // Rows read under the old client or the old side belong to neither any more. They are removed so the re-read starts clean: left in
  // place they are counted as "duplicates skipped" against themselves, and the file would stay exactly where it was.
  if (clientChanged || sideChanged) {
    await db.from("ca_txns").delete().eq("extraction_id", extractionId);
    await db.from("ca_review_items").delete().eq("extraction_id", extractionId);
  }
  const extracted = { ...((doc.extracted as Record<string, unknown> | null) ?? {}), ...(side ? { side_by: "person" } : {}) };
  await db
    .from("ca_document_extractions")
    .update({
      business_id: businessId,
      ...(side ? { side, classification: side === "bank" ? "bank_statement" : "document", extracted } : {}),
      extract_status: "queued",
      extract_attempts: 0,
      extract_next_attempt_at: null,
      error_message: null,
    })
    .eq("id", extractionId);
  if (doc.source_type === "gmail" && doc.gmail_sender_email) await learnSender(db, ctx, String(doc.gmail_sender_email), businessId, String(doc.gmail_match_method ?? ""));
  // A big file (a half-year Day Book, a year of bank lines) read again inside this one request can outlast the server's time limit and be left "Failed"
  // although every check ran. It is queued instead: the background reader takes it, with retries, and the screen shows it as being read.
  if (Number(doc.row_count ?? 0) > LARGE_REREAD_ROWS)
    return { status: "processing" as const, txns: 0, review: 0, duplicates: 0 };
  return processExtraction(db, extractionId, { trigger: "user", userId: ctx.userId });
}

const LARGE_REREAD_ROWS = 600;

/**
 * A person filed a Gmail document under a client: the next email from that
 * address files itself. If the same address is later filed under a
 * different client (a shared accountant, say), it stops filing automatically
 * and always asks.
 */
async function learnSender(db: Db, ctx: FirmContext, senderEmail: string, businessId: string, method: string) {
  const email = senderEmail.toLowerCase();
  // Forwards by the firm's own staff and addresses on several clients are never learned.
  if (method === "internal" || method === "ambiguous" || method.endsWith("_forwarded")) return;
  const { data: existing } = await db
    .from("ca_email_sender_mappings")
    .select("id, business_id, confirmed_at, match_method")
    .eq("ca_firm_id", ctx.firmId)
    .eq("sender_email", email)
    .maybeSingle();
  if (existing?.confirmed_at && existing.business_id !== businessId) {
    await db.from("ca_email_sender_mappings").update({ confirmed_at: null, match_method: "conflict" }).eq("id", existing.id);
    return;
  }
  if (existing?.match_method === "conflict") return;
  await db.from("ca_email_sender_mappings").upsert(
    {
      ca_firm_id: ctx.firmId,
      business_id: businessId,
      sender_email: email,
      sender_domain: email.split("@")[1] ?? null,
      match_method: "manual",
      confidence: 0.95,
      confirmed_by_user_id: ctx.userId,
      confirmed_at: new Date().toISOString(),
    },
    { onConflict: "ca_firm_id,sender_email" },
  );
}

export async function documentUrl(
  db: Db,
  ctx: FirmContext,
  extractionId: string,
): Promise<{ url: string; filename: string }> {
  const { data: doc } = await db
    .from("ca_document_extractions")
    .select("storage_path, original_filename")
    .eq("id", extractionId)
    .eq("ca_firm_id", ctx.firmId)
    .maybeSingle();
  if (!doc?.storage_path)
    throw new PracticeError("not_found", "No stored file for this document.");
  const { data, error } = await db.storage
    .from(BUCKET)
    .createSignedUrl(doc.storage_path, 300, {
      download: doc.original_filename ?? true,
    });
  if (error || !data)
    throw new PracticeError(
      "storage",
      error?.message ?? "Could not create link",
    );
  // Opening or downloading a client file is recorded: who, which file, when.
  await (await import("./qcStore.server")).logAccess(db, ctx, "download", `document: ${doc.original_filename ?? extractionId}`, null, { document_id: extractionId });
  return { url: data.signedUrl, filename: doc.original_filename ?? "document" };
}

/* ── review queue ───────────────────────────────────────── */

export interface ReviewPatch {
  date: string;
  amount: number; // signed: + in, − out
  particulars: string;
  counterparty?: string | null;
  reference?: string | null;
}

export async function resolveReviewItem(
  db: Db,
  ctx: FirmContext,
  itemId: string,
  action: "confirm" | "discard",
  patch?: ReviewPatch,
) {
  const { data: item } = await db
    .from("ca_review_items")
    .select("*")
    .eq("id", itemId)
    .eq("ca_firm_id", ctx.firmId)
    .maybeSingle();
  if (!item) throw new PracticeError("not_found", "Review item not found.");
  if (item.status !== "open")
    return { status: item.status, txn_id: item.txn_id };
  const now = new Date().toISOString();
  let txnId: string | null = null;

  if (action === "confirm") {
    const p = item.proposed as {
      date: string | null;
      amount: number | null;
      direction: "in" | "out" | null;
      description: string;
      counterparty: string | null;
      reference: string | null;
      category: string | null;
      currency?: string;
      balance?: number | null;
    };
    const date = patch ? parseDate(patch.date) : p.date;
    const amount = patch ? Math.abs(Number(patch.amount)) : p.amount;
    const direction = patch
      ? Number(patch.amount) < 0
        ? "out"
        : "in"
      : p.direction;
    const description = patch ? patch.particulars : p.description;
    if (!date || !amount || !direction)
      throw new PracticeError(
        "invalid",
        "A date, a non-zero amount and a direction are needed to confirm this row.",
      );
    const counterparty =
      patch?.counterparty !== undefined ? patch.counterparty : p.counterparty;
    const reference =
      patch?.reference !== undefined ? patch.reference : p.reference;
    let key = dedupeKey({
      business_id: item.business_id,
      side: item.side,
      date,
      direction,
      amount,
      reference,
      description,
    });
    const { data: clash } = await db
      .from("ca_txns")
      .select("id")
      .eq("ca_firm_id", ctx.firmId)
      .eq("dedupe_key", key)
      .maybeSingle();
    // A person confirmed it as a separate transaction: keep both, traceably.
    if (clash) key = `${key}#review:${item.id}`;
    const { data: txn, error } = await db
      .from("ca_txns")
      .insert({
        ca_firm_id: ctx.firmId,
        business_id: item.business_id,
        extraction_id: item.extraction_id,
        review_item_id: item.id,
        side: item.side,
        direction,
        amount: round2(amount),
        currency: p.currency ?? "INR",
        txn_date: date,
        counterparty,
        reference,
        description,
        category: p.category,
        // The printed running balance stays with the line unless the amount was corrected.
        balance:
          patch && Math.abs(Number(patch.amount)) !== p.amount
            ? null
            : (p.balance ?? null),
        confidence: 1,
        raw_text: item.raw_text,
        row_index: item.row_index,
        dedupe_key: key,
        created_via: "review",
        created_by: ctx.userId,
      })
      .select("id")
      .single();
    if (error) throw new PracticeError("db_error", error.message);
    txnId = txn.id;
    // Remember how this line was settled, so next month's copy goes straight through.
    try {
      await teachFromReview(
        db,
        ctx,
        {
          business_id: item.business_id,
          raw_text: item.raw_text,
          proposed: p,
        },
        { direction, counterparty: counterparty ?? null, description },
      );
    } catch (e) {
      console.error(`[practice] memory teach failed: ${(e as Error).message}`);
    }
  }

  const corrected = patch
    ? {
        date: patch.date,
        amount: patch.amount,
        particulars: patch.particulars,
        counterparty: patch.counterparty ?? null,
        reference: patch.reference ?? null,
      }
    : null;
  await db
    .from("ca_review_items")
    .update({
      status: action === "confirm" ? "confirmed" : "discarded",
      corrected,
      was_corrected: Boolean(patch),
      txn_id: txnId,
      resolved_by: ctx.userId,
      resolved_at: now,
    })
    .eq("id", item.id);

  const { count } = await db
    .from("ca_review_items")
    .select("id", { count: "exact", head: true })
    .eq("extraction_id", item.extraction_id)
    .eq("status", "open");
  const { data: doc } = await db
    .from("ca_document_extractions")
    .select("original_filename, txn_count")
    .eq("id", item.extraction_id)
    .maybeSingle();
  await db
    .from("ca_document_extractions")
    .update({
      review_count: count ?? 0,
      ...(txnId ? { txn_count: (doc?.txn_count ?? 0) + 1 } : {}),
      ...(count === 0
        ? {
            extract_status: "parsed",
            review_state: "posted",
            reviewed_at: now,
            reviewed_by: ctx.userId,
            was_corrected: Boolean(patch),
          }
        : {}),
    })
    .eq("id", item.extraction_id);

  await logActivity(
    db,
    ctx.firmId,
    item.business_id,
    "extract",
    `Review item from ${doc?.original_filename ?? "a document"} ${action === "confirm" ? (patch ? "corrected and confirmed" : "confirmed") : "discarded"}.`,
  );
  return {
    status: action === "confirm" ? "confirmed" : "discarded",
    txn_id: txnId,
  };
}

/** Every confirmed correction, for the fine-tuning dataset export. */
export async function correctionLog(db: Db, ctx: FirmContext) {
  return fetchAll(
    (from, to) =>
      db
        .from("ca_review_items")
        .select(
          "id, raw_text, proposed, corrected, confidence, reason, status, resolved_at",
        )
        .eq("ca_firm_id", ctx.firmId)
        .neq("status", "open")
        .order("resolved_at", { ascending: false })
        .range(from, to),
    5000,
  );
}

/**
 * Discards every open review line of one document in a single step. One call and one update, so discarding 500 lines
 * is as quick as discarding one, and the count returned is what was really discarded (never "done" for a partial result).
 */
export async function discardOpenReviewForDocument(db: Db, ctx: FirmContext, extractionId: string) {
  const { data: doc } = await db
    .from("ca_document_extractions")
    .select("id, business_id, original_filename")
    .eq("id", extractionId)
    .eq("ca_firm_id", ctx.firmId)
    .maybeSingle();
  if (!doc) throw new PracticeError("not_found", "Document not found.");
  const now = new Date().toISOString();
  const { data: done, error } = await db
    .from("ca_review_items")
    .update({ status: "discarded", resolved_by: ctx.userId, resolved_at: now })
    .eq("extraction_id", extractionId)
    .eq("ca_firm_id", ctx.firmId)
    .eq("status", "open")
    .select("id");
  if (error) throw new PracticeError("db_error", error.message);
  const { count } = await db.from("ca_review_items").select("id", { count: "exact", head: true }).eq("extraction_id", extractionId).eq("status", "open");
  const left = count ?? 0;
  await db
    .from("ca_document_extractions")
    .update({ review_count: left, ...(left === 0 ? { extract_status: "parsed", review_state: "posted", reviewed_at: now, reviewed_by: ctx.userId } : {}) })
    .eq("id", extractionId);
  await logActivity(db, ctx.firmId, doc.business_id as string | null, "extract", `${done?.length ?? 0} review line${done?.length === 1 ? "" : "s"} from ${doc.original_filename ?? "a document"} discarded.`);
  return { discarded: done?.length ?? 0, remaining: left };
}


/** What a stored Trial Balance shows in Documents: the ledgers read, and the totals they add up to. */
function tbRegister(tb: { ledgers: { closing: number; group: string; primary: string }[]; notes: string[] }) {
  const dr = tb.ledgers.filter((l) => l.closing > 0).reduce((n, l) => n + l.closing, 0);
  const cr = -tb.ledgers.filter((l) => l.closing < 0).reduce((n, l) => n + l.closing, 0);
  const groups = new Map<string, { amount: number; count: number }>();
  for (const l of tb.ledgers) { const g = groups.get(l.primary) ?? { amount: 0, count: 0 }; g.amount += l.closing; g.count++; groups.set(l.primary, g); }
  return {
    kind: "trial_balance", label: "Tally Trial Balance", entries: tb.ledgers.length,
    totals: [{ label: "Closing debit balances", amount: Math.round(dr * 100) / 100 }, { label: "Closing credit balances", amount: Math.round(cr * 100) / 100 }],
    groups: [...groups].map(([key, g]) => ({ key, amount: Math.round(g.amount * 100) / 100, count: g.count })).slice(0, 30),
    note: tb.notes.join(" "),
  };
}
