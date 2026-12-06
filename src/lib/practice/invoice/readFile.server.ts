/**
 * Reads one purchase invoice file (PDF or photo) and proves it. Nothing is stored here: the bytes are read in memory and the result goes back to
 * the person who dropped the file. A text PDF is parsed by label with no AI; a scan or photo goes to the AI reader when the firm has it on.
 * Whatever the source, the same proof runs, and an invoice that fails it is sent to a person with the reason.
 */
import { pdfText } from "../files.server";
import { PdfPasswordError, type LlmClient } from "../extract/pipeline";
import { coerceInvoiceRead, hasCore, INVOICE_SYSTEM_PROMPT, parseInvoiceText, proveInvoice, type InvoiceProof, type InvoiceRead } from "./read";

export interface InvoiceFileResult {
  file: string;
  /** proved: every check passed. review: read, but a check failed (the reasons say which). unread: nothing could be read. */
  status: "proved" | "review" | "unread";
  via: "text" | "ai" | null;
  read: InvoiceRead | null;
  proof: InvoiceProof | null;
  message: string;
}

const MB = 1024 * 1024;

export async function readInvoiceFile(bytes: Uint8Array, filename: string, mime: string, deps: { llm?: LlmClient | null; ownGstin?: string | null; today?: string } = {}): Promise<InvoiceFileResult> {
  const unread = (message: string): InvoiceFileResult => ({ file: filename, status: "unread", via: null, read: null, proof: null, message });
  if (bytes.length > 8 * MB) return unread("This file is larger than 8 MB. Send a smaller copy of the invoice.");
  const isPdf = /pdf/i.test(mime) || /\.pdf$/i.test(filename) || (bytes[0] === 0x25 && bytes[1] === 0x50);
  const isImage = /^image\/(png|jpe?g|webp)$/i.test(mime) || /\.(png|jpe?g|webp)$/i.test(filename);
  if (!isPdf && !isImage) return unread("Only a PDF or a photo (JPG or PNG) of an invoice can be read here.");

  let read: InvoiceRead | null = null;
  let via: "text" | "ai" | null = null;
  if (isPdf) {
    try {
      const { text } = await pdfText(bytes);
      if (text.trim().length >= 40) {
        const parsed = parseInvoiceText(text);
        if (hasCore(parsed)) { read = parsed; via = "text"; }
      }
    } catch (e) {
      if (e instanceof PdfPasswordError) return unread("This PDF is locked. Open it with its password and save an unlocked copy.");
      /* an unreadable text layer falls through to the AI reader */
    }
  }
  if (!read) {
    if (!deps.llm) return unread(isPdf ? "This PDF has no readable text (it is a scan). The AI reader is not switched on, so a person must key it in." : "A photo needs the AI reader, which is not switched on. A person must key this invoice in.");
    try {
      const out = await deps.llm.json({ purpose: "invoice_read", system: INVOICE_SYSTEM_PROMPT, user: "Read this invoice.", attachment: { mime: isPdf ? "application/pdf" : (/png/i.test(mime) || /\.png$/i.test(filename) ? "image/png" : "image/jpeg"), base64: Buffer.from(bytes).toString("base64") }, maxTokens: 700 });
      read = coerceInvoiceRead(out.data); via = "ai";
    } catch {
      return unread("The AI reader could not read this file. Try a clearer photo, or key it in.");
    }
  }
  const proof = proveInvoice(read, { ownGstin: deps.ownGstin ?? null, today: deps.today });
  return {
    file: filename, status: proof.ok ? "proved" : "review", via, read, proof,
    message: proof.ok ? `Read and checked: ${proof.checks.length} checks passed.` : `Needs a person: ${proof.reasons[0]}${proof.reasons.length > 1 ? ` (and ${proof.reasons.length - 1} more)` : ""}`,
  };
}
