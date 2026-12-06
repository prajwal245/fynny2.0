/**
 * Reads the facts the intake gate needs from a file's bytes: what it is, how many pages, whether it is a scan, its picture size, the pages it prints,
 * the period it states. Only counts and the start of the text are kept (the text start is already stored for the Documents screen).
 */
import { pdfText } from "../files.server";
import { PdfPasswordError } from "../extract/pipeline";
import { statedPeriod } from "../extract/statementPeriod";
import { imageSize, printedPages } from "./facts";
import type { IntakeFacts } from "./gate";

const startsWith = (b: Uint8Array, ...sig: number[]) => sig.every((x, i) => b[i] === x);

export function kindOfBytes(bytes: Uint8Array, filename: string): IntakeFacts["kind"] {
  if (startsWith(bytes, 0x25, 0x50, 0x44, 0x46)) return "pdf";
  if (startsWith(bytes, 0x89, 0x50, 0x4e, 0x47) || startsWith(bytes, 0xff, 0xd8)) return "image";
  if (startsWith(bytes, 0x50, 0x4b)) return "sheet";
  const head = new TextDecoder().decode(bytes.slice(0, 200)).trimStart();
  if (head.startsWith("{") || head.startsWith("[")) return "json";
  if (head.startsWith("<")) return "xml";
  return /\.(csv|txt)$/i.test(filename) ? "text" : "other";
}

export async function readIntakeFacts(bytes: Uint8Array, filename: string, opts: { password?: string; ocrText?: string | null; linesRead?: number; check?: IntakeFacts["check"]; errorCode?: string | null } = {}): Promise<IntakeFacts> {
  const kind = kindOfBytes(bytes, filename);
  const f: IntakeFacts = { filename, bytes: bytes.length, kind, linesRead: opts.linesRead, check: opts.check ?? null, errorCode: opts.errorCode ?? null };
  if (bytes.length === 0) return f;
  if (kind === "pdf") {
    try {
      const { text, pages } = await pdfText(bytes, opts.password);
      f.pages = pages;
      f.textChars = text.replace(/\s/g, "").length;
      // A page with almost no text layer is a scan: its words come from OCR, if any was run.
      f.hasImages = /\/Subtype\s*\/Image/.test(new TextDecoder("latin1").decode(bytes));
      f.isScan = f.hasImages && f.textChars < 80 * Math.max(1, Math.min(pages, 3));
      f.text = (f.isScan && opts.ocrText ? opts.ocrText : text).slice(0, 20_000);
      if (f.hasImages && f.textChars < 20 && !opts.ocrText) f.text = "";
      if (f.isScan && opts.ocrText) f.textChars = opts.ocrText.replace(/\s/g, "").length;
      f.printed = printedPages(text);
      f.stated = statedPeriod(text);
      if (/statement of account|account no|closing balance|withdrawal|deposit/i.test(text)) f.documentKind = "bank_statement";
    } catch (e) {
      if (e instanceof PdfPasswordError) f.errorCode = e.reason === "wrong" ? "password_wrong" : "password_protected";
      else f.errorCode = "unreadable";
    }
  } else if (kind === "image") {
    f.image = imageSize(bytes);
    f.isScan = true;
    f.hasImages = true;
    f.pages = 1;
    f.text = (opts.ocrText ?? "").slice(0, 20_000);
    f.textChars = (opts.ocrText ?? "").replace(/\s/g, "").length;
    f.stated = f.text ? statedPeriod(f.text) : null;
    if (/statement of account|account no|closing balance|withdrawal|deposit/i.test(f.text)) f.documentKind = "bank_statement";
  } else if (kind === "json") {
    const head = new TextDecoder().decode(bytes.slice(0, 4000));
    if (/"gstin"|"docdata"|"b2b"|"itcsumm"/i.test(head)) f.documentKind = "gstr2b";
    else f.documentKind = "unknown";
  }
  return f;
}

/** What is kept with a document: counts and codes only. The start of the text is already stored with it for the Documents screen. */
export type StoredIntakeFacts = Pick<IntakeFacts, "kind" | "bytes" | "pages" | "textChars" | "isScan" | "hasImages" | "image" | "errorCode" | "documentKind" | "printed" | "linesRead">;

/**
 * The same facts for a file already read by the pipeline, without opening it again for its text: the pipeline's own text and line count are used,
 * and only the page count is asked of the PDF (cheap: no text extraction).
 */
export async function factsFromRead(bytes: Uint8Array | null | undefined, filename: string, r: { text?: string; linesRead?: number; errorCode?: string | null; documentKind?: string | null }): Promise<StoredIntakeFacts> {
  const b = bytes ?? new Uint8Array(0);
  const kind = kindOfBytes(b, filename);
  const text = r.text ?? "";
  const out: StoredIntakeFacts = { kind, bytes: b.length, errorCode: r.errorCode ?? null, linesRead: r.linesRead, documentKind: r.documentKind ?? null, textChars: text.replace(/\s/g, "").length };
  if (kind === "pdf") {
    out.hasImages = /\/Subtype\s*\/Image/.test(new TextDecoder("latin1").decode(b));
    try {
      const { getDocumentProxy } = await import("unpdf");
      out.pages = (await getDocumentProxy(new Uint8Array(b))).numPages;
    } catch { /* a locked or damaged file: the pipeline's error code says which */ }
    out.isScan = out.hasImages && (out.textChars ?? 0) < 80 * Math.max(1, Math.min(out.pages ?? 1, 3));
    out.printed = printedPages(text);
  } else if (kind === "image") {
    out.image = imageSize(b);
    out.isScan = true;
    out.hasImages = true;
    out.pages = 1;
  }
  return out;
}
