/**
 * Extract agent pipeline: file bytes → scored rows ready to be written as
 * transactions (high confidence) or review items (low confidence).
 *
 *   detect type → deterministic parse (CSV / Excel / Tally XML / PDF text)
 *   → AI only where the file has no structure (scanned PDF, photo)
 *   → rules + optional AI classification → confidence → route
 *
 * All I/O is injected so the pipeline is testable and replayable.
 */
import { ocrCostUsd, usageFields } from "../aiPricing";
import { dedupeKey, type ExtractedRow, type Side } from "../core";
import {
  CLASSIFY_SYSTEM_PROMPT,
  CONFIDENCE_THRESHOLD,
  READ_STATEMENT_PROMPT,
  READ_SYSTEM_PROMPT,
  applyHeuristics,
  classifyUserPrompt,
  rowsFromAiRead,
  scoreRow,
  type AiReadRow,
  type AiRowVerdict,
  type ScoredRow,
} from "./classify";
import {
  looksLikeSpreadsheetBinary,
  parseDelimited,
  rowsFromTable,
  unidentifiedTableReason,
  isTallyLedger,
} from "./table";
import { isTallyXml, readTally } from "./tally";
import { isCamt053, readCamt053 } from "./xmlOwner";
import { isAgeingTable } from "./registers";
import { balanceCarries, layoutFingerprint, learnLayout, reproduces } from "./layoutMemory";
import { checkStatement } from "./statementCheck";
import {
  isTallyLedgerXml,
  ledgerTotalsNote,
  readTallyLedgerXml,
  partyLedgerSummary,
} from "./tallyLedger";
import {
  isTallyMastersXml,
  mastersSummary,
  readTallyMasters,
} from "./tallyMasters";
import { TALLY_XML_NO_VOUCHERS, unsupportedReport } from "./unsupported";
import { chooseSheet } from "./sheets";
import { rowsFromPositioned, type PosItem } from "./pdfTable";
import { readBankSummary, tieOut, type BankSummary } from "./bankSummary";
import { looksLikeLoanStatement, summariseLoanStatement } from "./loanStatement";
import { readGstr2bJson } from "../gst/invoices";
import { failureRecords } from "../aiBilled";
import {
  passwordNeededMessage,
  passwordWrongMessage,
  type ProtectedKind,
} from "../passwordFile";
import { identifyWorkbook, summariseWorkbook } from "./identity";
import {
  REGISTER_LABELS,
  detectRegister,
  summariseRegister,
  type RegisterSummary,
} from "./registers";
import { rowsFromSplitCellText, rowsFromStatementText } from "./textStatement";
import { markerDirection } from "./directionMarker";

export type FileKind =
  "csv" | "xlsx" | "tally_xml" | "pdf" | "image" | "json" | "unsupported";

export interface LlmJsonRequest {
  purpose: string;
  system: string;
  user: string;
  /** Base64 file for vision models (scanned PDFs, photos). */
  attachment?: { mime: string; base64: string };
  /** Hard ceiling on the answer, so a runaway generation cannot bill without limit. Providers default to a generous cap. */
  maxTokens?: number;
}

export interface LlmJsonResult {
  data: unknown;
  provider: string;
  model: string;
  latency_ms: number;
  raw: string;
  /** Token counts the provider reported, when it reported them. */
  usage?: { input_tokens: number | null; output_tokens: number | null } | null;
}

export interface LlmClient {
  /** Returns parsed JSON or throws. Implementations handle retries and fallback. */
  json(req: LlmJsonRequest): Promise<LlmJsonResult>;
}

export interface AiCallRecord {
  purpose: string;
  provider: string | null;
  model: string | null;
  input: string;
  output: string | null;
  latency_ms: number | null;
  status: "success" | "error";
  error: string | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  /** Estimated USD for this call (see aiPricing.ts). */
  cost_usd?: number | null;
  /** Billable units that are not tokens, for example OCR calls. */
  units?: number | null;
}

export interface ExtractDeps {
  llm: LlmClient | null;
  /** Most time the row-classification step may take; rules carry on after it. */
  aiBudgetMs?: number;
  /** Text layer of a PDF. Throws `PdfPasswordError` for protected files. */
  pdfText?: (bytes: Uint8Array) => Promise<{ text: string; pages: number }>;
  /** Rows of the first sheet with data in an Excel workbook. */
  sheetRows?: (bytes: Uint8Array) => string[][];
  /** Every sheet with data. When given, the right sheet for this client is chosen instead of always the first. */
  sheetsAll?: (bytes: Uint8Array) => { name: string; rows: string[][] }[];
  /** Every text piece of a PDF with its position on the page (for reading a statement table by its columns). */
  pdfItems?: (bytes: Uint8Array) => Promise<PosItem[][]>;
  /** Text of a scanned PDF or photo (OCR.space). Null when OCR is not configured. */
  ocr?: ((bytes: Uint8Array, mime: string) => Promise<string | { text: string; provider: string; model: string | null; cost_usd: number | null; note?: string }>) | null;
  threshold?: number;
  /** Rows sent to the AI classifier per document; the rest use rules only. */
  maxAiRows?: number;
  /** Most AI calls one document may make in total (reads, parts and retries by us); past it the rules path carries on. Default 48. */
  maxAiCalls?: number;
  /** Layout memory (see layoutMemory.ts): looks up the column positions remembered for a bank layout, for this firm. Absent: no memory. */
  layouts?: { find: (fingerprint: string) => Promise<import("./pdfTable").LayoutHint | null> };
  /** For tests: switches the general rule readers off, so a statement they would read goes to the AI or to a remembered layout. */
  heuristicsOff?: boolean;
}

export interface ExtractInput {
  bytes: Uint8Array;
  filename: string;
  mime: string | null;
  side: Side;
  businessId: string | null;
  /** The client whose books these are: tells the AI which way money moves. */
  clientName?: string | null;
  /** The client's GSTIN: its state code tells the AI whether GST should be IGST or CGST/SGST. */
  clientGstin?: string | null;
  /** The sheet a person chose for an Excel file with several sheets; wins over the automatic choice. */
  sheetName?: string | null;
  /** A person chose the side (bank or books) for this file: the content never overrides it. */
  sideLocked?: boolean;
}

export interface ExtractOutcome {
  kind: FileKind;
  rows: ScoredRow[];
  /** Rows identical to an earlier row in the same file (sent to review). */
  duplicateRows: number;
  sourceText: string;
  aiCalls: AiCallRecord[];
  documentKind: string | null;
  /** Set for GST/TDS/payroll/gateway registers: summarised, never turned into transactions. */
  register?: RegisterSummary | null;
  /** The side the content shows, when it overrides the one asked for (a Tally ledger named "bank…"). */
  side?: Side;
  /** What was left out of the rows and why (non-bank vouchers, cancelled vouchers), for the activity log. */
  note?: string;
  /** The control figures the bank printed on the statement (counts, totals, line numbers, page count), when it printed any. */
  bankSummary?: BankSummary | null;
  /** Set only when the optional fallback reader changed this result or left a job running. See extract/fallback. */
  fallback?: import("./fallback/orchestrate").FallbackOutcome;
  /** Who read the lines: the rules, the rules using a layout remembered from an earlier AI read, or the AI. Shown per document. */
  readBy?: "rules" | "rules_remembered" | "ai";
  /** An AI read whose layout the rules reproduce exactly. Kept only if the statement's own checks pass too (the caller decides). */
  layoutCandidate?: { fingerprint: string; hint: import("./pdfTable").LayoutHint };
  /** A remembered layout was tried on this statement and did not hold, so it was set aside and the statement read as before. */
  layoutMiss?: { fingerprint: string; reason: string };
  error: { code: string; message: string; /** For admins only: the technical reason (never shown to a firm's users). */ adminNote?: string } | null;
}

export class PdfPasswordError extends Error {
  constructor(
    /** "needed": no password was given. "wrong": one was given and did not open the file. */
    public readonly reason: "needed" | "wrong" = "needed",
    public readonly what: ProtectedKind = "PDF",
  ) {
    super(`${what} is password protected`);
    this.name = "PdfPasswordError";
  }
}

const BATCH = 12;
const MAX_TEXT_CHARS = 60_000;

export function detectKind(
  bytes: Uint8Array,
  filename: string,
  mime: string | null,
): FileKind {
  const name = filename.toLowerCase();
  const head = new TextDecoder().decode(bytes.slice(0, 2048)).trimStart();
  if (
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46
  )
    return "pdf"; // %PDF
  if (
    (bytes[0] === 0xff && bytes[1] === 0xd8) ||
    (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e)
  )
    return "image";
  if (/\.(jpe?g|png|webp|heic)$/.test(name) || mime?.startsWith("image/"))
    return "image";
  // Named .pdf (or sent as a PDF) but no PDF signature: damaged or renamed.
  if (/\.pdf$/.test(name) || mime === "application/pdf") return "unsupported";
  // Word, PowerPoint and similar share Excel's zip container: name them before sniffing.
  if (/\.(docx?|pptx?|odt|pages|rtf|zip|rar|7z)$/.test(name))
    return "unsupported";
  if (looksLikeSpreadsheetBinary(bytes)) return "xlsx"; // includes Excel renamed to .csv
  if (
    head.startsWith("<") &&
    isTallyXml(new TextDecoder().decode(bytes.slice(0, 8192)))
  )
    return "tally_xml";
  if (/\.(xml)$/.test(name)) return "tally_xml";
  // The GSTR-2B the portal lets you download is JSON.
  if (/\.json$/.test(name) || mime === "application/json" || (head.startsWith("{") && /"(gstin|b2b|docdata)"/i.test(head))) return "json";
  if (
    /\.(csv|tsv|txt)$/.test(name) ||
    mime?.includes("csv") ||
    mime?.startsWith("text/")
  )
    return "csv";
  return "unsupported";
}

/**
 * Which side of the reconciliation a document belongs to when the uploader
 * did not say: Tally and invoices are books; statements are bank.
 */
export function inferSide(filename: string, kind: FileKind): Side {
  const n = filename.toLowerCase();
  if (kind === "tally_xml") return "books";
  if (
    /(statement|stmt|bank|passbook|account|a\/c|credit card|debit card|hdfc|icici|sbi|axis|kotak|kvb|karur|vysya|union|indian bank|canara|pnb|punjab national|bob\b|baroda|idfc|yes bank|indusind|federal|rbl|bandhan|ubi\b|iob\b|uco\b|south indian|city union|tmb|dbs|hsbc|citi|sc bank|standard chartered)/.test(
      n,
    ) ||
    // An account number in the name ("KVB CA 4850135000000866", "0366", "SB 727702010000394"): 9 to 18 digits, or CA/SB/OD/CC beside digits.
    /\b(?:ca|sb|od|cc)[\s_-]*\d{4,}\b|\b\d{9,18}\b/.test(n)
  )
    return "bank";
  if (
    /(invoice|inv|bill|purchase|sales|ledger|daybook|day book|tally|books|voucher|receipt)/.test(
      n,
    )
  )
    return "books";
  return kind === "csv" || kind === "xlsx" ? "bank" : "books";
}

function decodeText(bytes: Uint8Array): string {
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  // UTF-16 exports (some Tally versions) show up full of NULs.
  if (utf8.split(String.fromCharCode(0)).length - 1 > utf8.length / 4)
    return new TextDecoder("utf-16le").decode(bytes);
  return utf8;
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function aiRead(
  deps: ExtractDeps,
  calls: AiCallRecord[],
  req: LlmJsonRequest,
  compact = false,
): Promise<{ rows: AiReadRow[]; kind: string | null; compact?: unknown[] } | null> {
  if (!deps.llm) return null;
  // Guardrail: one document never makes more than a fixed number of AI calls.
  if (calls.length >= (deps.maxAiCalls ?? 48)) return null;
  const started = Date.now();
  try {
    const res = await deps.llm.json(req);
    const data = (res.data ?? {}) as {
      rows?: AiReadRow[];
      document_kind?: string;
      k?: string;
      r?: unknown[];
    };
    calls.push({
      purpose: req.purpose,
      provider: res.provider,
      model: res.model,
      input: req.user.slice(0, 20_000),
      output: res.raw.slice(0, 20_000),
      latency_ms: res.latency_ms,
      status: "success",
      error: null,
      ...usageFields(res),
    });
    if (compact) return { rows: [], kind: data.k ?? null, compact: Array.isArray(data.r) ? data.r : [] };
    return {
      rows: Array.isArray(data.rows) ? data.rows : [],
      kind: data.document_kind ?? null,
    };
  } catch (e) {
    // An answer that was billed but unusable is logged with its tokens and cost.
    calls.push(...failureRecords(req.purpose, req.user.slice(0, 20_000), started, e));
    return null;
  }
}

/** How much statement text one model call reads. A long statement is read in parts so no answer is cut off by the model's output size. */
const CHUNK_CHARS = 12_000;
const MAX_CHUNKS = 16;
// The compact statement read answers about a tenth as much per line, so it can take smaller parts, which run side by side and finish sooner.
const COMPACT_CHUNK_CHARS = 4_500;
const MAX_COMPACT_CHUNKS = 40;

/** Splits text at line boundaries, preferring the start of a dated line so a transaction's wrapped narration stays with it. */
export function splitForAi(text: string, size = CHUNK_CHARS): string[] {
  if (text.length <= size) return [text];
  const lines = text.split("\n");
  const chunks: string[] = [];
  let cur: string[] = [];
  let len = 0;
  const dated = (l: string) => /^\s*\d{1,2}[-\/. ][A-Za-z0-9]{1,3}[-\/. ]\d{2,4}/.test(l);
  // A date printed over two lines ("16/03" then "/2026"), as some card statements do. A row has two of them (value date, post date),
  // so only the first, which is followed by the second, starts a row.
  const splitDate = (i: number) => /^\s*\d{1,2}\/\d{2}\s*$/.test(lines[i] ?? "") && /^\s*\/\d{4}\s*$/.test(lines[i + 1] ?? "") && /^\s*\d{1,2}\/\d{2}\s*$/.test(lines[i + 2] ?? "");
  for (const [i, l] of lines.entries()) {
    const startsLine = (x: string) => dated(x) || splitDate(i);
    if (len + l.length + 1 > size && cur.length && startsLine(l)) {
      chunks.push(cur.join("\n"));
      cur = [];
      len = 0;
    } else if (len + l.length + 1 > size * 1.4 && cur.length) {
      // No dated line to break at: break anyway rather than send an oversize part.
      chunks.push(cur.join("\n"));
      cur = [];
      len = 0;
    }
    cur.push(l);
    len += l.length + 1;
  }
  if (cur.length) chunks.push(cur.join("\n"));
  return chunks;
}

/** One part of a statement in the compact format, mapped to the rows the rest of the reader understands. Null when the model failed. */
async function aiReadStatementPart(deps: ExtractDeps, calls: AiCallRecord[], purpose: string, user: string): Promise<{ rows: AiReadRow[]; kind: string | null } | null> {
  const res = await aiRead(deps, calls, { purpose, system: READ_STATEMENT_PROMPT, user, maxTokens: 8_000 }, true);
  if (!res) return null;
  const rows: AiReadRow[] = [];
  for (const r of res.compact ?? []) {
    if (!Array.isArray(r) || r.length < 4) continue;
    const [date, amount, direction, narration, balance, reference] = r as [unknown, unknown, unknown, unknown, unknown, unknown];
    rows.push({
      date: String(date ?? ""),
      amount: typeof amount === "number" ? amount : String(amount ?? ""),
      direction: direction === "in" || direction === "out" ? direction : undefined,
      description: String(narration ?? ""),
      reference: reference == null || reference === "null" ? null : String(reference),
      currency: "INR",
      balance: typeof balance === "number" || typeof balance === "string" ? balance : null,
      source_text: String(narration ?? ""),
      confidence: 0.9,
    });
  }
  return { rows, kind: res.kind };
}

/**
 * Reads document text with the model. A long statement is read in parts, four at a time, and the rows joined in order. All or nothing:
 * if any part fails the whole read is declined, because a statement with a part missing would look complete. What comes back is then
 * checked the same way as a statement read in code (the running balance and the bank's own totals), so more AI is more coverage and
 * never less accuracy.
 */
export async function aiReadText(
  deps: ExtractDeps,
  calls: AiCallRecord[],
  purpose: string,
  text: string,
): Promise<{ rows: AiReadRow[]; kind: string | null } | null> {
  const parts = splitForAi(text, COMPACT_CHUNK_CHARS);
  if (parts.length > MAX_COMPACT_CHUNKS) return null;
  // A bank statement is read in the compact format first (about a seventh of the output, so seconds instead of minutes). A document
  // that is not a statement says so, and is read in full below.
  {
    const got: ({ rows: AiReadRow[]; kind: string | null } | null)[] = new Array(parts.length).fill(null);
    let n = 0;
    const work = async () => {
      for (;;) {
        const i = n++;
        if (i >= parts.length) return;
        got[i] = await aiReadStatementPart(deps, calls, purpose, parts.length === 1 ? `Document text:\n${parts[0]}` : `Document text, part ${i + 1} of ${parts.length}. Read only the transactions in this part; the other parts are read separately.\n${parts[i]}`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, parts.length) }, work));
    const notStatement = got.some((g) => g && g.kind && g.kind !== "bank_statement");
    if (!notStatement) {
      // A part that failed declines the whole read: a statement with a part missing would look complete.
      if (got.some((g) => g === null)) return null;
      const rows = got.flatMap((g) => g!.rows);
      if (rows.length) return { rows, kind: "bank_statement" };
    }
  }
  const fullParts = splitForAi(text);
  if (fullParts.length > MAX_CHUNKS) return null;
  if (fullParts.length === 1) return aiRead(deps, calls, { purpose, system: READ_SYSTEM_PROMPT, user: `Document text:\n${text}` });
  const results: ({ rows: AiReadRow[]; kind: string | null } | null)[] = new Array(fullParts.length).fill(null);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= fullParts.length) return;
      results[i] = await aiRead(deps, calls, {
        purpose,
        system: READ_SYSTEM_PROMPT,
        user: `Document text, part ${i + 1} of ${fullParts.length}. Read only the transactions that are in this part; the other parts are read separately.\n${fullParts[i]}`,
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, fullParts.length) }, worker));
  if (results.some((r) => r === null)) return null;
  return { rows: results.flatMap((r) => r!.rows), kind: results.find((r) => r?.kind)?.kind ?? null };
}

async function aiClassify(
  deps: ExtractDeps,
  calls: AiCallRecord[],
  rows: ExtractedRow[],
  side: Side,
): Promise<Map<number, AiRowVerdict>> {
  const verdicts = new Map<number, AiRowVerdict>();
  if (!deps.llm || rows.length === 0) return verdicts;
  const limit = deps.maxAiRows ?? 240;
  // A file with clear columns is already read in code; the AI only adds a
  // second opinion, and never for long: a slow provider must not keep a
  // 20-line statement waiting a minute. Rules carry on when time is up.
  // Only the lines the rules are unsure about are sent: a line that rules already named (a known category) and read cleanly gains
  // little from a second opinion, and the model is billed per line. Same result for the lines that matter, a fraction of the tokens.
  const eligible = rows
    .filter((r) => r.amount && r.date && (!r.category || r.category === "other" || r.category === "payment" || r.category === "receipt" || r.parse_confidence < CONFIDENCE_THRESHOLD || r.parse_issues.length > 0))
    .slice(0, limit);
  const deadline = Date.now() + (deps.aiBudgetMs ?? 15_000);
  for (let i = 0; i < eligible.length; i += BATCH) {
    const left = deadline - Date.now();
    if (left < 1_500) break;
    const batch = eligible.slice(i, i + BATCH);
    const user = classifyUserPrompt(batch, side);
    const started = Date.now();
    try {
      const res = await Promise.race([
        deps.llm.json({
          purpose: "extract_classify",
          system: CLASSIFY_SYSTEM_PROMPT,
          user,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(
            () =>
              reject(new Error("AI classification took too long; rules used")),
            left,
          ),
        ),
      ]);
      const list = ((res.data ?? {}) as { rows?: AiRowVerdict[] }).rows ?? [];
      for (const v of list)
        if (typeof v?.index === "number") verdicts.set(v.index, v);
      calls.push({
        purpose: "extract_classify",
        provider: res.provider,
        model: res.model,
        input: user,
        output: res.raw.slice(0, 20_000),
        latency_ms: res.latency_ms,
        status: "success",
        error: null,
        ...usageFields(res),
      });
    } catch (e) {
      // Rate limited or down: rules-only for this batch, and stop asking.
      calls.push(...failureRecords("extract_classify", user, started, e));
      break;
    }
  }
  return verdicts;
}

function fail(
  kind: FileKind,
  code: string,
  message: string,
  calls: AiCallRecord[] = [],
  adminNote?: string,
): ExtractOutcome {
  return {
    kind,
    rows: [],
    duplicateRows: 0,
    sourceText: "",
    aiCalls: calls,
    documentKind: null,
    error: { code, message, ...(adminNote ? { adminNote } : {}) },
  };
}

/** OCR text must carry at least this much before it is worth reading. */
const MIN_OCR_CHARS = 40;
/** Lines read from a scan never outrank a person's glance unless the balances verify. */
const OCR_CONFIDENCE_CAP = 0.8;

/**
 * Says what actually happened when the AI reader did not give an answer, from the calls made: no key at all, a key the provider
 * rejected, a quota or rate limit, a timeout. Provider text is trimmed and never carries a key.
 */
export function aiWhy(hasClient: boolean, calls: AiCallRecord[]): { text: string; retryable: boolean } {
  if (!hasClient) return { text: "No AI key is set for this deployment, so nothing was sent to the AI reader.", retryable: false };
  const last = [...calls].reverse().find((c) => c.status === "error" && c.error);
  if (!last) return { text: "The AI reader was not asked (its daily safety limit may have been reached).", retryable: true };
  const raw = String(last.error);
  const clean = raw.replace(/(AIza[0-9A-Za-z_-]{10,}|sk-[0-9A-Za-z_-]{10,}|key=[^&\s]+)/g, "[key]").replace(/\s+/g, " ").slice(0, 160);
  if (/\b402\b|prepayment|credits? (are )?depleted|billing|payment required/i.test(raw)) return { text: `The AI provider refused because the project's billing has no credit left (${clean}). The owner needs to top up or link the project to the billing account that holds the credits.`, retryable: false };
  if (/API_KEY_SERVICE_BLOCKED|are blocked|API restrictions?|SERVICE_DISABLED|has not been used in project/i.test(raw)) return { text: `The key is valid but its project does not allow the Generative Language API (${clean}). In Google Cloud, enable that API for the project and add it to the key's API restrictions.`, retryable: false };
  if (/\b(401|403)\b|api key|permission|unauthori[sz]ed|invalid.*key|PERMISSION_DENIED/i.test(raw)) return { text: `The AI provider rejected the key (${clean}). The owner needs to check the key in the deployment settings.`, retryable: false };
  if (/\b404\b|not found|model/i.test(raw) && !/timed? ?out/i.test(raw)) return { text: `The AI model name was not accepted (${clean}).`, retryable: false };
  if (/\b429\b|quota|rate|resource.?exhaust/i.test(raw)) return { text: `The AI provider is limiting requests right now (${clean}). It will be tried again.`, retryable: true };
  if (/timed? ?out|took too long|abort/i.test(raw)) return { text: "The AI reader took too long to answer. It will be tried again.", retryable: true };
  return { text: `The AI reader did not answer (${clean}).`, retryable: true };
}

/** Says why a photo could not be read, from what the OCR and AI calls actually did. */
function photoFailureMessage(calls: AiCallRecord[], ocrOn: boolean): string {
  const ocr = calls.find((c) => c.purpose === "extract_ocr");
  const tail =
    " Upload the document as a PDF, Excel or CSV instead, or send a clearer, closer photo.";
  if (ocr?.status === "error") {
    const why = ocr.error ?? "";
    if (/size|limit|1024|1 ?MB|large/i.test(why))
      return (
        "This photo is too large for the reader (about 1 MB maximum). Send a smaller or compressed copy." +
        tail
      );
    if (/timed out/i.test(why))
      return (
        "Reading this photo took too long. Please try again in a minute." + tail
      );
    return (
      "The photo reader could not read this image: " +
      why.slice(0, 160) +
      "." +
      tail
    );
  }
  if (ocr?.status === "success")
    return (
      "The photo was read, but not enough text could be made out, or turning it into entries needs the AI reader, which is not switched on." +
      tail
    );
  return (
    (ocrOn
      ? "The photo could not be read."
      : "Reading photos isn't switched on yet.") + tail
  );
}

/**
 * Scans and photos: OCR first, then the same grounded text route as a text
 * PDF (statement parser with running-balance checks, then the AI reading the
 * OCR text). Amounts stay tied to the printed text. Returns null when OCR is
 * not configured or read nothing, so the caller can fall back to vision.
 */
async function readViaOcr(
  deps: ExtractDeps,
  calls: AiCallRecord[],
  bytes: Uint8Array,
  mime: string,
): Promise<{
  text: string;
  rows: ExtractedRow[];
  kind: string | null;
  ai: boolean;
} | null> {
  if (!deps.ocr) return null;
  let text = "";
  const started = Date.now();
  try {
    const read = await deps.ocr(bytes, mime);
    // A plain string is the original OCR.space reader; an object says which reader answered (the fallback names itself).
    const who = typeof read === "string" ? { provider: "ocr.space", model: null as string | null, cost_usd: ocrCostUsd(), note: undefined as string | undefined } : { provider: read.provider, model: read.model, cost_usd: read.cost_usd ?? 0, note: read.note };
    text = (typeof read === "string" ? read : read.text).slice(0, MAX_TEXT_CHARS);
    calls.push({
      purpose: "extract_ocr",
      provider: who.provider,
      model: who.model,
      input: who.note ? `${mime} (${who.note})` : mime,
      output: text.slice(0, 2000),
      latency_ms: Date.now() - started,
      status: "success",
      error: null,
      units: 1,
      cost_usd: who.cost_usd,
    });
  } catch (e) {
    calls.push({
      purpose: "extract_ocr",
      provider: "ocr.space",
      model: null,
      input: mime,
      output: null,
      latency_ms: Date.now() - started,
      status: "error",
      error: e instanceof Error ? e.message : String(e),
      units: 1,
      cost_usd: 0,
    });
    return null;
  }
  if (text.replace(/\s/g, "").length < MIN_OCR_CHARS) return null;
  const statement = rowsFromStatementText(text);
  if (statement.rows.length >= 3 && statement.verifiedShare >= 0.7)
    return {
      text,
      rows: statement.rows.map((r) => ({
        ...r,
        parse_confidence: Math.min(r.parse_confidence, OCR_CONFIDENCE_CAP),
      })),
      kind: "bank_statement",
      ai: false,
    };
  const read = await aiRead(deps, calls, {
    purpose: "extract_read_ocr",
    system: READ_SYSTEM_PROMPT,
    user: `Text read by OCR from a scanned document. OCR can confuse similar characters (0/O, 1/l, 5/S); lower confidence where a value is doubtful.\n\n${text}`,
  });
  if (!read) return null;
  return {
    text,
    rows: rowsFromAiRead(read.rows, text),
    kind: read.kind,
    ai: true,
  };
}

const LEGAL = /\b(pvt|private|ltd|limited|llp|llc|inc|co|company|the|and)\b/g;
function partyTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(LEGAL, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1);
}
/** True when two names refer to the same business ("Sundara Textiles" vs "SUNDARA TEXTILES PVT LTD"). */
export function sameParty(a: string, b: string): boolean {
  const x = partyTokens(a);
  const y = partyTokens(b);
  if (!x.length || !y.length) return false;
  const common = x.filter((t) => y.includes(t)).length;
  return common / Math.min(x.length, y.length) >= 0.8;
}

export async function runExtract(
  input: ExtractInput,
  deps: ExtractDeps,
): Promise<ExtractOutcome> {
  const threshold = deps.threshold ?? CONFIDENCE_THRESHOLD;
  const calls: AiCallRecord[] = [];
  // Every AI read knows whose books these are, so "in" and "out" are from the
  // client's side and the client is never its own counterparty.
  const client = input.clientName?.trim();
  if (client && deps.llm) {
    const base = deps.llm;
    const gstin = input.clientGstin?.trim().toUpperCase();
    const who = `These are the books of the client "${client}"${gstin ? ` (GSTIN ${gstin}, state code ${gstin.slice(0, 2)}: supplies within that state carry CGST + SGST, others IGST)` : ""}. Direction is from the client's side: money the client receives is "in"; money the client pays, including bills and invoices addressed to the client, is "out". The counterparty is always the other party, never "${client}".\n\n`;
    deps = {
      ...deps,
      llm: { json: (req) => base.json({ ...req, user: who + req.user }) },
    };
  }
  const kind = detectKind(input.bytes, input.filename, input.mime);
  let parsed: ExtractedRow[] | null = null;
  let sourceText = "";
  let bankSummary: BankSummary | null = null;
  let documentKind: string | null = null;
  let note = "";
  let aiReadUsed = false;
  let layoutFp: string | null = null;
  let rememberedRead: ReturnType<typeof rowsFromPositioned> = null;
  let readBy: "rules" | "rules_remembered" | "ai" | undefined;
  let layoutCandidate: ExtractOutcome["layoutCandidate"];
  let layoutMiss: ExtractOutcome["layoutMiss"];

  if (kind === "json") {
    // A GSTR-2B from the portal is kept as a register for GST reconciliation; any other JSON is not something we read.
    try {
      const read = readGstr2bJson(JSON.parse(decodeText(input.bytes)));
      if (read.invoices.length) {
        const taxable = Math.round(read.invoices.reduce((n, i) => n + i.taxable, 0) * 100) / 100;
        const tax = Math.round(read.invoices.reduce((n, i) => n + i.igst + i.cgst + i.sgst + i.cess, 0) * 100) / 100;
        return {
          kind,
          rows: [],
          duplicateRows: 0,
          sourceText: "",
          aiCalls: calls,
          documentKind: "gstr2b",
          register: { kind: "gstr2b", label: REGISTER_LABELS.gstr2b, entries: read.invoices.length, totals: [{ label: "Taxable value", amount: taxable }, { label: "Tax", amount: tax }], note: `GSTR-2B${read.period ? ` for ${read.period}` : ""} kept for GST reconciliation. Not used in bank reconciliation.` },
          error: null,
        };
      }
    } catch {
      /* not JSON we can read: said below */
    }
    return fail(kind, "unsupported_type", "This JSON file is not a GSTR-2B download. Use the GSTR-2B JSON from the GST portal (Returns, GSTR-2B, Download), or its Excel.");
  }

  if (kind === "unsupported") {
    return fail(
      kind,
      "unsupported_type",
      /\.(docx?|odt|pages|rtf)$/i.test(input.filename)
        ? "Word documents are not read. Upload the bank statement or ledger as PDF, CSV or Excel, or the Tally XML export."
        : /\.pdf$/i.test(input.filename) || input.mime === "application/pdf"
          ? "This file is named .pdf but is not a valid PDF: it may be damaged, incomplete or renamed. Download it again from the bank or ask the client to resend it."
          : /\.(xlsx?|xlsm)$/i.test(input.filename)
            ? "This file is named as Excel but could not be opened as a spreadsheet: it may be damaged or renamed. Save it again from Excel, or export it as CSV."
            : "Only CSV, Excel, Tally XML, PDF and image files can be read.",
    );
  }

  const asRegister = (table: string[][]): ExtractOutcome | null => {
    const reg = detectRegister(table, input.filename);
    if (!reg) return null;
    const register = summariseRegister(reg, table);
    return {
      kind,
      rows: [],
      duplicateRows: 0,
      sourceText: sourceText.slice(0, 200_000),
      aiCalls: calls,
      documentKind: reg,
      register,
      error: null,
    };
  };

  if (kind === "csv") {
    sourceText = decodeText(input.bytes);
    const table = parseDelimited(sourceText);
    const unsupported = unsupportedReport(table);
    if (unsupported) return fail(kind, "unsupported_report", unsupported);
    const reg = asRegister(table);
    if (reg) return reg;
    if (input.side !== "books" && isTallyLedger(table))
      input = { ...input, side: "books" };
    const unknownCsv = unidentifiedTableReason(table);
    if (unknownCsv) return fail(kind, "unknown_file", unknownCsv);
    parsed = rowsFromTable(table, input.side);
    documentKind = input.side === "bank" ? "bank_statement" : "ledger_export";
  } else if (kind === "xlsx") {
    if (!deps.sheetRows)
      return fail(
        kind,
        "unsupported_type",
        "Excel reading is not available on this server.",
      );
    let rows: string[][];
    try {
      // What the file is comes first: a GST portal workbook (many sheets) or a GST report is identified from the whole file, so it can never be
      // joined into a bank statement or read as one. One identity step serves Documents, the year-end checks and the returns check.
      const allSheets = deps.sheetsAll ? deps.sheetsAll(input.bytes) : null;
      const ident = allSheets ? identifyWorkbook(allSheets, input.filename) : null;
      if (ident && allSheets) {
        const { register } = summariseWorkbook(ident, allSheets);
        return {
          kind,
          rows: [],
          duplicateRows: 0,
          sourceText: ident.sheet.rows.slice(0, 2000).map((r) => r.join(", ")).join("\n").slice(0, 200_000),
          aiCalls: calls,
          documentKind: ident.kind,
          register: { ...register, ...(ident.gstin ? { gstin: ident.gstin } : {}) },
          error: null,
        };
      }
      // The workbook was opened once above: reuse it. Opening a large one twice doubles the CPU spent on the file.
      const chosen = allSheets
        ? chooseSheet(allSheets, input.clientName, input.side, input.sheetName)
        : null;
      if (chosen) {
        rows = chosen.sheet.rows;
        if (chosen.note) note = chosen.note;
      } else rows = deps.sheetRows(input.bytes);
    } catch (e) {
      // A locked workbook is opened before this point (see unlockWorkbook); this catches a damaged or unsupported file.
      if (e instanceof PdfPasswordError)
        return fail(
          kind,
          e.reason === "wrong" ? "password_wrong" : "password_protected",
          e.reason === "wrong"
            ? passwordWrongMessage("Excel file")
            : passwordNeededMessage("Excel file"),
        );
      return fail(
        kind,
        "unreadable",
        "The Excel file could not be opened. It may be damaged. Save it again from Excel, or export it as CSV.",
      );
    }
    sourceText = rows
      .slice(0, 2000)
      .map((r) => r.join(", "))
      .join("\n");
    const unsupported = isAgeingTable(rows) ? null : unsupportedReport(rows);
    if (unsupported) return fail(kind, "unsupported_report", unsupported);
    const reg = asRegister(rows);
    if (reg) return reg;
    if (input.side !== "books" && isTallyLedger(rows))
      input = { ...input, side: "books" };
    const unknownXlsx = unidentifiedTableReason(rows);
    if (unknownXlsx) return fail(kind, "unknown_file", unknownXlsx);
    parsed = rowsFromTable(rows, input.side);
    documentKind = input.side === "bank" ? "bank_statement" : "ledger_export";
  } else if (kind === "tally_xml" && isCamt053(decodeText(input.bytes))) {
    // A bank's ISO 20022 statement: read by rules, with its holder and account written at the top so the ownership check can see them.
    const raw = decodeText(input.bytes);
    const c = readCamt053(raw);
    if (!c.rows.length) return fail(kind, "no_rows", "This bank statement (camt.053) has no entries in it.");
    input = { ...input, side: "bank" };
    sourceText = `${c.holder ? `Account Name: ${c.holder}\n` : ""}${c.account ? `Account Number: ${c.account}\n` : ""}${c.opening !== null ? `Opening balance: ${c.opening}\n` : ""}${raw}`;
    parsed = c.rows;
    documentKind = "bank_statement";
  } else if (kind === "tally_xml") {
    sourceText = decodeText(input.bytes);
    try {
      const read = readTally(sourceText);
      if (read.vouchers === 0 && isTallyMastersXml(sourceText)) {
        // Ledger masters (a company's ledgers and opening balances): no transactions, summarised and checked.
        const masters = readTallyMasters(sourceText);
        const sum = mastersSummary(masters);
        return {
          kind,
          rows: [],
          duplicateRows: 0,
          sourceText: sourceText.slice(0, 200_000),
          aiCalls: calls,
          documentKind: "tally_masters",
          register: {
            kind: "tally_masters",
            label: REGISTER_LABELS.tally_masters,
            entries: sum.entries,
            totals: sum.totals,
            groups: sum.groups,
            checks: sum.checks,
            note: sum.note,
          },
          error: null,
        };
      }
      if (read.vouchers === 0) {
        // Tally's Ledger Vouchers report as XML has no <VOUCHER>; it is a flat list of display tags.
        const ledger = isTallyLedgerXml(sourceText)
          ? readTallyLedgerXml(sourceText)
          : null;
        if (!ledger) return fail(kind, "no_vouchers", TALLY_XML_NO_VOUCHERS);
        if (!ledger.rows.length)
          return fail(
            kind,
            "no_vouchers",
            "This Tally ledger export has no entries with an amount in it.",
          );
        if (ledger.party) {
          // A customer or supplier ledger holds invoices as well as settlements: summarised, never used as bank lines.
          const sum = partyLedgerSummary(ledger);
          return {
            kind,
            rows: [],
            duplicateRows: 0,
            sourceText: sourceText.slice(0, 200_000),
            aiCalls: calls,
            documentKind: "tally_party_ledger",
            register: {
              kind: "tally_party_ledger",
              label: REGISTER_LABELS.tally_party_ledger,
              entries: sum.entries,
              totals: sum.totals,
              checks: sum.checks,
              note: sum.note,
            },
            error: null,
          };
        }
        parsed = ledger.rows;
        note = ledgerTotalsNote(ledger);
      } else {
        parsed = read.rows;
        const left = [
          read.skippedNonBank
            ? `${read.skippedNonBank} sales, purchase or journal voucher${read.skippedNonBank === 1 ? "" : "s"} with no bank or cash entry were left out of bank reconciliation`
            : "",
          read.skippedCash
            ? `${read.skippedCash} cash-only voucher${read.skippedCash === 1 ? "" : "s"} (no bank leg) were left out because they never appear on a bank statement`
            : "",
          read.skippedCancelled
            ? `${read.skippedCancelled} cancelled or optional voucher${read.skippedCancelled === 1 ? "" : "s"} were skipped`
            : "",
        ].filter(Boolean);
        if (left.length) note = left.join("; ") + ".";
      }
    } catch (e) {
      return fail(
        kind,
        "unreadable",
        `Tally XML could not be read: ${e instanceof Error ? e.message : e}`,
      );
    }
    documentKind = "tally_export";
  } else if (kind === "pdf") {
    let pdf: { text: string; pages: number } | null = null;
    if (deps.pdfText) {
      try {
        pdf = await deps.pdfText(input.bytes);
      } catch (e) {
        if (e instanceof PdfPasswordError)
          return fail(
            kind,
            e.reason === "wrong" ? "password_wrong" : "password_protected",
            e.reason === "wrong"
              ? passwordWrongMessage("PDF")
              : passwordNeededMessage("PDF"),
          );
        // A real PDF opens even when it is a scan; one that cannot be opened is damaged.
        return fail(
          kind,
          "unreadable",
          "This PDF is damaged or incomplete and cannot be opened. Download it again from the bank or ask the client to resend it.",
        );
      }
    }
    const text = pdf?.text ?? "";
    const textRich = pdf
      ? text.replace(/\s/g, "").length >=
        80 * Math.max(1, Math.min(pdf.pages, 3))
      : false;
    // A loan statement is a loan account, not a bank account: kept with a summary, never reconciled line by line.
    if (pdf && text && looksLikeLoanStatement(text)) {
      const sum = summariseLoanStatement(text);
      return {
        kind,
        rows: [],
        duplicateRows: 0,
        sourceText: text.slice(0, 200_000),
        aiCalls: calls,
        documentKind: "loan_statement",
        register: { kind: "loan_statement", label: REGISTER_LABELS.loan_statement, entries: sum.entries, totals: sum.totals, note: sum.note },
        error: null,
      };
    }
    if (textRich) {
      sourceText = text.slice(0, MAX_TEXT_CHARS);
      // First choice: read the table by where the text sits. It keeps wrapped narrations whole, takes each amount from its own
      // column, and lets the running balance prove the direction of every line.
      let positioned: ReturnType<typeof rowsFromPositioned> = null;
      let pageItems: PosItem[][] | null = null;
      if (deps.pdfItems) {
        try {
          pageItems = await deps.pdfItems(input.bytes);
          positioned = deps.heuristicsOff ? null : rowsFromPositioned(pageItems);
          // What the bank itself prints to tick against: counts, totals, line numbers, page count.
          try {
            bankSummary = readBankSummary(pageItems);
          } catch {
            bankSummary = null;
          }
        } catch {
          positioned = null; // fall back to the text readers below
        }
      }
      // Layout memory first: a bank layout the AI has read before, with column positions remembered, is read by rules with no AI call.
      // It is used only if the result ties (running balance and the bank's own figures); otherwise it is dropped and everything below runs as before.
      if (pageItems && deps.layouts) {
        layoutFp = layoutFingerprint(pageItems);
        const remembered = layoutFp ? await deps.layouts.find(layoutFp).catch(() => null) : null;
        if (remembered && layoutFp) {
          const got = rowsFromPositioned(pageItems, remembered);
          const why = got ? rememberedLayoutProblem(got, bankSummary) : "The remembered layout could not read this page.";
          if (got && !why) rememberedRead = got;
          else layoutMiss = { fingerprint: layoutFp, reason: why ?? "The remembered layout gave no lines." };
        }
      }
      // Two deterministic readers, and the one that recovers more of the statement wins: a column reader that finds a few lines
      // must not beat a text reader that finds the whole statement (a bank that numbers its lines, for example).
      const byText = rowsFromStatementText(sourceText);
      const positionedOk = Boolean(positioned && positioned.rows.length >= 3 && positioned.verifiedShare >= 0.7);
      const textOk = !deps.heuristicsOff && byText.rows.length >= 3 && byText.verifiedShare >= 0.7;
      const preferText = positionedOk && positioned ? textOk && byText.rows.length > positioned.rows.length * 1.3 : true;
      // A third reader, tried only when both found nothing: the split-cell layout of an overdraft or cash-credit statement.
      const bySplit = !positionedOk && !textOk && !deps.heuristicsOff ? rowsFromSplitCellText(sourceText) : null;
      const splitOk = Boolean(
        bySplit && bySplit.rows.length >= 3 && bySplit.verifiedShare >= 0.7,
      );
      const statement =
        splitOk && bySplit
          ? bySplit
          : positionedOk && positioned && !preferText
            ? positioned
            : byText;
      // A statement whose lines follow their own running balance IS a bank statement, whatever the file is called. A person's own choice
      // of side is kept; otherwise the content decides (a PDF named "KVB CA 4850...pdf" must not be filed as books).
      const provedBank = () => {
        if (!input.sideLocked && input.side !== "bank") input = { ...input, side: "bank" };
      };
      if (rememberedRead) {
        provedBank();
        parsed = rememberedRead.rows;
        documentKind = "bank_statement";
        readBy = "rules_remembered";
      } else if (statement === positioned && positioned) {
        parsed = positioned.rows;
        documentKind = "bank_statement";
        provedBank();
        if (positioned.notes.length) note = positioned.notes.join(" ");
      } else if (!deps.heuristicsOff && statement.rows.length >= 3 && statement.verifiedShare >= 0.7) {
        parsed = statement.rows;
        documentKind = "bank_statement";
        provedBank();
      } else {
        // The whole text (not the stored preview) goes to the model, in parts when it is long.
        const read = await aiReadText(deps, calls, "extract_read_text", text);
        if (read) {
          aiReadUsed = true;
          parsed = rowsFromAiRead(read.rows, sourceText);
          documentKind = read.kind;
          // The AI has read this layout. If the rules, given the column positions, give back exactly its lines, the layout is worth remembering.
          if (pageItems && layoutFp && deps.layouts && read.kind === "bank_statement") {
            const hint = learnLayout(pageItems, parsed);
            if (hint && reproduces(pageItems, hint, parsed).ok) layoutCandidate = { fingerprint: layoutFp, hint };
          }
        } else if (!deps.heuristicsOff && statement.rows.length) {
          parsed = statement.rows.map((r) => ({
            ...r,
            parse_confidence: Math.min(r.parse_confidence, 0.6),
          }));
          documentKind = "bank_statement";
        } else {
          return fail(
            kind,
            "needs_ai",
            "This statement's layout could not be read automatically right now. It will be tried again shortly. Uploading the bank's Excel or CSV version also works.",
            calls,
            `Text PDF, no rule layout matched. ${aiWhy(Boolean(deps.llm), calls).text}`,
          );
        }
      }
    } else {
      if (input.bytes.length > 15_000_000)
        return fail(
          kind,
          "too_large",
          "Scanned PDFs larger than 15 MB must be split before upload.",
        );
      const ocr = await readViaOcr(deps, calls, input.bytes, "application/pdf");
      if (ocr) {
        sourceText = ocr.text;
        parsed = ocr.rows;
        documentKind = ocr.kind;
        aiReadUsed = ocr.ai;
      }
      const read = parsed
        ? null
        : await aiRead(deps, calls, {
            purpose: "extract_read_scan",
            system: READ_SYSTEM_PROMPT,
            user: "This is a scanned document. Read it carefully.",
            attachment: {
              mime: "application/pdf",
              base64: toBase64(input.bytes),
            },
          });
      if (!parsed && !read)
        return fail(
          kind,
          "needs_ai",
          // Said to the firm in plain words; Settings → Integrations tells the owner what to switch on.
          "This PDF is a scan and could not be read right now. It will be tried again shortly, or you can upload the statement your bank lets you download (Excel, CSV or PDF).",
          calls,
          `Scanned PDF. ${deps.ocr || deps.llm ? aiWhy(Boolean(deps.llm), calls).text : "Neither the scan reader nor the AI reader is switched on."}`,
        );
      if (read) {
        aiReadUsed = true;
        parsed = rowsFromAiRead(read.rows, "");
        documentKind = read.kind;
      }
    }
  } else if (kind === "image") {
    if (input.bytes.length > 10_000_000)
      return fail(
        kind,
        "too_large",
        "Images larger than 10 MB cannot be read.",
      );
    const imageMime = input.mime?.startsWith("image/")
      ? input.mime
      : "image/jpeg";
    const ocr = await readViaOcr(deps, calls, input.bytes, imageMime);
    if (ocr) {
      sourceText = ocr.text;
      parsed = ocr.rows;
      documentKind = ocr.kind;
      aiReadUsed = ocr.ai;
    }
    const read = parsed
      ? null
      : await aiRead(deps, calls, {
          purpose: "extract_read_image",
          system: READ_SYSTEM_PROMPT,
          user: "This is a photo of a financial document. Read it carefully; photos may be blurred or tilted.",
          attachment: {
            mime: input.mime?.startsWith("image/") ? input.mime : "image/jpeg",
            base64: toBase64(input.bytes),
          },
        });
    if (!parsed && !read)
      return fail(
        kind,
        "needs_ai",
        photoFailureMessage(calls, Boolean(deps.ocr)),
        calls,
      );
    if (read) {
      aiReadUsed = true;
      parsed = rowsFromAiRead(read.rows, "");
      documentKind = read.kind;
    }
  }

  if (parsed === null) {
    // Table without a recognisable header: let the AI read the text, if available.
    const read = sourceText ? await aiReadText(deps, calls, "extract_read_text", sourceText) : null;
    if (!read)
      return fail(
        kind,
        "no_header",
        "No date and amount columns were found in this file.",
        calls,
      );
    aiReadUsed = true;
    parsed = rowsFromAiRead(read.rows, sourceText);
    documentKind = read.kind;
  }

  const withRules = parsed.map((r) => applyHeuristics(r, input.side)).map((r) => {
    // A line the AI read: if its own text ends with its amount and CR or DR, that marker decides the direction.
    if (!aiReadUsed) return r;
    const d = markerDirection(r.raw_text, r.amount);
    if (!d || d === r.direction) return r;
    return { ...r, direction: d, parse_issues: [...(r.parse_issues ?? []), `Direction taken from the ${d === "in" ? "CR" : "DR"} printed after the amount, not from the reader`] };
  });
  // Rows the AI already read carry its confidence; only parser rows get a second AI opinion.
  const verdicts = aiReadUsed
    ? new Map<number, AiRowVerdict>()
    : await aiClassify(deps, calls, withRules, input.side);
  const scored = withRules.map((r) =>
    scoreRow(r, verdicts.get(r.row_index), threshold),
  );

  // Identical rows inside one file: keep the first, send the rest to a person.
  const seen = new Map<string, { index: number; balance: number | null }>();
  let duplicateRows = 0;
  const rows = scored
    .map((r) => {
      if (!r.date || !r.amount || !r.direction) return r;
      const key = dedupeKey({
        business_id: input.businessId,
        side: input.side,
        date: r.date,
        direction: r.direction,
        amount: r.amount,
        reference: r.reference,
        description: r.description,
      });
      const first = seen.get(key);
      if (first === undefined) {
        seen.set(key, { index: r.row_index, balance: r.balance ?? null });
        return r;
      }
      // On a statement with a running balance, a line that looks the same but leaves a different balance is a real second
      // transaction (two identical bank charges, two equal UPI payments), not a repeated import.
      if (first.balance !== null && r.balance != null && Math.round(first.balance * 100) !== Math.round(r.balance * 100)) return r;
      duplicateRows++;
      return {
        ...r,
        route: "review" as const,
        confidence: Math.min(r.confidence, 0.5),
        reason: `Identical to row ${first.index + 1} in the same file. Confirm only if it is a genuine second transaction.`,
      };
    })
    .map((r) => {
      // An AI-read line naming the client as its own counterparty has its direction
      // backwards or is misread. (Statements read in code keep own-account transfers.)
      if (
        !aiReadUsed ||
        !client ||
        !r.counterparty ||
        !sameParty(r.counterparty, client)
      )
        return r;
      return {
        ...r,
        counterparty: null,
        route: "review" as const,
        confidence: Math.min(r.confidence, 0.5),
        reason: [
          r.reason,
          "The reader named the client as the other party, so money in/out may be reversed",
        ]
          .filter(Boolean)
          .join("; "),
      };
    });

  return {
    kind,
    rows,
    duplicateRows,
    sourceText: sourceText.slice(0, 200_000),
    aiCalls: calls,
    documentKind,
    side: input.side,
    ...(note ? { note } : {}),
    ...(bankSummary ? { bankSummary } : {}),
    readBy: readBy ?? (aiReadUsed ? "ai" : "rules"),
    ...(layoutCandidate ? { layoutCandidate } : {}),
    ...(layoutMiss ? { layoutMiss } : {}),
    error: null,
  };
}

/** Why a remembered layout is not good enough for this statement, or null when its read passes every check. */
function rememberedLayoutProblem(got: NonNullable<ReturnType<typeof rowsFromPositioned>>, summary: BankSummary | null): string | null {
  if (got.rows.length < 3) return "Fewer than 3 lines were read with the remembered layout.";
  const usable = got.rows.filter((r) => r.date && r.amount && r.direction);
  if (usable.length !== got.rows.length) return "Some lines had no date, amount or direction.";
  const check = checkStatement(usable.map((r) => ({ index: r.row_index, date: r.date!, amount: r.amount!, direction: r.direction!, balance: r.balance ?? null, flagged: r.parse_issues?.find((i) => /both filled|unsigned amount column/.test(i)) })));
  // A remembered read must be proven, not merely plausible: the running balance has to carry through every line.
  if (!balanceCarries(check)) return `The running balance does not carry through (${check.status}): ${check.headline}`;
  const tie = tieOut(summary, { lines: usable.map((r) => ({ amount: r.amount!, direction: r.direction! })), opening: check.opening, closing: check.closing });
  if (tie.tied === false) return tie.checks.find((c) => c.ok === false)?.detail ?? "The bank's own figures do not match.";
  return null;
}
