/**
 * The intake quality gate: what is wrong with a file the moment it arrives, said exactly, with the sentence to send the client.
 * Pure. Every issue names what was found (not "an error occurred"), whether a person must hold the file back, and what to ask the client for.
 *
 * Seven things are caught: a blurry scan, a missing page, the wrong period, the wrong client, a locked file, an empty file, the wrong type of file.
 * A low-resolution image is caught with the blurry ones. When the file does not say enough to judge (a statement that prints no holder name),
 * the answer is "could not check", never a pass.
 */
import { compareOwner, holderName } from "../extract/statementOwner";
import { garbleRatio, printedPages, wordShare } from "./facts";

export type IntakeCode = "empty" | "locked" | "wrong_password" | "low_resolution" | "too_blurry" | "missing_page" | "missing_lines" | "unknown_direction" | "wrong_period" | "wrong_client" | "wrong_type" | "unreadable";

export interface IntakeFacts {
  filename: string;
  bytes: number;
  /** What the file is, from its content: a scan or photo is "image" or a PDF with no text layer ("pdf" with isScan). */
  kind: "pdf" | "image" | "sheet" | "json" | "xml" | "text" | "other";
  /** The pipeline's own error code, when the read failed ("password_protected", "unreadable", "unsupported_type"...). */
  errorCode?: string | null;
  pages?: number | null;
  /** Text read from the file (the text layer, or OCR of a scan). Only the start of it is kept, which is enough to name the holder and the period. */
  text?: string;
  /** The pages the statement prints and how many it says it has, worked out over the whole file at arrival (the kept text is only the start). */
  printed?: { total: number | null; seen: number[] };
  /** Characters of text in the whole file. */
  textChars?: number;
  isScan?: boolean;
  /** The file holds pictures (a scanned page). A PDF with no text and no picture is blank. */
  hasImages?: boolean;
  image?: { w: number; h: number } | null;
  /** Lines read from it as transactions. */
  linesRead?: number;
  documentKind?: string | null;
  /** What the file says it covers, if it says. */
  stated?: { from: string; to: string } | null;
  /** The statement's own tie-out result; a hold carries the line or gap it found. */
  check?: { status: "pass" | "fail" | "na"; reason?: string | null } | null;
}

export interface IntakeExpectation {
  /** The month the client was asked for ("2026-10"), when there is one (an upload link or a chase for it). */
  month?: string | null;
  clientName?: string | null;
  /** The other clients of the firm, so a statement that names one of them can say whose it looks like. */
  otherClients?: { id: string; name: string }[];
  expectBankStatement?: boolean;
}

export interface IntakeIssue {
  code: IntakeCode;
  /** hold: do not use the file until this is settled. warn: usable, but look. */
  severity: "hold" | "warn";
  title: string;
  /** Exactly what was found, for the team. */
  why: string;
  /** What the team does next. */
  fix: string;
  /** Whether asking the client to send it again fixes it. */
  askClient: boolean;
  /** The sentence for the client, in plain words. */
  clientAsk: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthName = (m: string) => { const [y, mo] = m.split("-").map(Number); return `${MONTHS[(mo ?? 1) - 1]} ${y}`; };

const LOW_PX = { long: 1200, short: 800 };

export function assessIntake(f: IntakeFacts, e: IntakeExpectation = {}): IntakeIssue[] {
  const out: IntakeIssue[] = [];
  const name = f.filename;
  const month = e.month ? monthName(e.month) : null;
  const add = (i: IntakeIssue) => out.push(i);

  // 1. Empty: nothing in it to read.
  const blankPdf = f.kind === "pdf" && !f.hasImages && (f.textChars ?? (f.text ?? "").replace(/\s/g, "").length) < 20 && (f.pages ?? 1) >= 1 && !f.errorCode;
  if (f.bytes === 0 || f.errorCode === "empty" || blankPdf || (f.kind === "sheet" && f.linesRead === 0 && !f.errorCode && (f.textChars ?? 0) < 20 && !/ledger|register|gstr|reference|tally_|ageing|loan|trial_balance/.test(f.documentKind ?? ""))) {
    add({ code: "empty", severity: "hold", title: "The file is empty", why: f.bytes === 0 ? `${name} has no content (0 bytes).` : `${name} opens but holds no text, figures or transactions.`, fix: "Open it yourself to be sure, then ask the client to send the real statement.", askClient: true, clientAsk: `The file "${name}" you sent is empty. Please download the statement again and send it.` });
    return out; // nothing else can be judged
  }

  // 2. Locked.
  if (f.errorCode === "password_protected" || f.errorCode === "password_wrong") {
    const wrong = f.errorCode === "password_wrong";
    add({ code: wrong ? "wrong_password" : "locked", severity: "hold", title: wrong ? "The password did not open the file" : "The file is password protected", why: wrong ? `${name} is locked and the saved password did not open it.` : `${name} is locked and no password is saved for it.`, fix: "Enter the password on the file, or ask the client for it.", askClient: true, clientAsk: wrong ? `We could not open "${name}" with the password we have. Please send the correct password, or send the statement again without a password.` : `The file "${name}" is locked with a password. Please send us the password, or send the statement again without one.` });
    return out;
  }
  if (f.errorCode === "unreadable") {
    add({ code: "unreadable", severity: "hold", title: "The file is damaged or incomplete", why: `${name} could not be opened: it is damaged or was cut off while being sent.`, fix: "Ask the client to send it again.", askClient: true, clientAsk: `We could not open "${name}": it looks damaged or was cut off when it was sent. Please download the statement again and send the whole file.` });
    return out;
  }

  // 3. Wrong type of file.
  const wrongKind = f.errorCode === "unsupported_type" || f.errorCode === "unsupported_report" || (e.expectBankStatement && f.documentKind && !["bank_statement", "loan_statement"].includes(f.documentKind) && f.documentKind !== "unknown");
  if (wrongKind) {
    add({ code: "wrong_type", severity: "hold", title: "This is not a bank statement", why: `${name} is ${f.documentKind ? `a ${String(f.documentKind).replace(/_/g, " ")}` : "not a file this step can use"}, not a bank statement.`, fix: "File it under the right section, or ask the client for the bank statement.", askClient: true, clientAsk: `The file "${name}" is not a bank statement. For ${month ?? "this month"} please send the statement of each bank account (PDF or Excel from net banking).` });
    return out;
  }

  // 4. Low resolution or blurry.
  if (f.kind === "image" && f.image) {
    const long = Math.max(f.image.w, f.image.h), short = Math.min(f.image.w, f.image.h);
    if (long < LOW_PX.long || short < LOW_PX.short)
      add({ code: "low_resolution", severity: "hold", title: "The picture is too small to read", why: `${name} is ${f.image.w} by ${f.image.h} pixels. A full page needs about ${LOW_PX.long} by ${LOW_PX.short} or more to read figures reliably.`, fix: "Ask the client for the PDF from net banking, or a clearer photo.", askClient: true, clientAsk: `The picture "${name}" is too small to read the figures. Please send the statement as a PDF from net banking, or take a clear photo of each page, flat and in good light.` });
  }
  if (f.isScan || f.kind === "image") {
    const text = f.text ?? "";
    const pages = Math.max(1, f.pages ?? 1);
    const chars = f.textChars ?? text.replace(/\s/g, "").length;
    const g = garbleRatio(text), w = wordShare(text);
    if (!out.some((i) => i.code === "low_resolution") && (chars < 120 * pages || g > 0.3 || w < 0.45) && (f.linesRead ?? 0) < 3)
      add({ code: "too_blurry", severity: "hold", title: "The scan is too blurry to read", why: `Only ${chars} readable characters came out of ${pages === 1 ? "the page" : `${pages} pages`}${g > 0.3 ? `, and ${Math.round(g * 100)}% of them are stray symbols` : w < 0.45 ? `, and most of the words are broken` : ""}. The figures cannot be trusted from this scan.`, fix: "Ask the client for the PDF from net banking, or a sharper scan.", askClient: true, clientAsk: `The scan "${name}" is too blurry to read the figures. Please send the statement as a PDF from net banking, or scan it again flat at a higher quality.` });
  }

  // 5. Missing page, then missing lines.
  if (f.kind === "pdf" && (f.text || f.printed)) {
    const p = f.printed ?? printedPages(f.text ?? "");
    const have = f.pages ?? p.seen.length;
    if (p.total && (have < p.total || p.seen.some((n, i) => i > 0 && n - p.seen[i - 1]! > 1))) {
      const gaps: number[] = [];
      for (let n = 1; n <= p.total; n++) if (!p.seen.includes(n) && (p.seen.some((s) => s > n) || have < p.total)) gaps.push(n);
      const which = gaps.length ? gaps.slice(0, 5).map((n) => `page ${n}`).join(", ") : `${p.total - have} page${p.total - have === 1 ? "" : "s"}`;
      add({ code: "missing_page", severity: "hold", title: "A page of the statement is missing", why: `The statement says it has ${p.total} pages; ${f.kind === "pdf" ? `this file has ${have}` : "some are missing"}. Missing: ${which}.`, fix: "Ask the client for the complete statement.", askClient: true, clientAsk: `The statement "${name}" is missing ${which} (it says ${p.total} pages in all). Please download the whole statement again and send every page.` });
    }
  }
  if (f.check?.status === "fail" && /Money in or out is not known/.test(f.check.reason ?? ""))
    add({ code: "unknown_direction", severity: "hold", title: "Money in or out is not known on some lines", why: f.check.reason ?? "The statement has one amount column with no sign, so FynHelp cannot tell money in from money out. The lines are all here.", fix: "Confirm the direction of each line in Review, or ask for the statement with separate Debit and Credit columns.", askClient: false, clientAsk: "" });
  else if (f.check?.status === "fail" && !out.some((i) => i.code === "missing_page"))
    add({ code: "missing_lines", severity: "hold", title: "Lines are missing from the statement", why: f.check.reason ?? "The running balance does not tie from one line to the next, so a line or a page is missing.", fix: "Ask the client for the complete statement, or fetch it again from net banking.", askClient: true, clientAsk: `The statement "${name}" has a gap: the balance does not carry on from one line to the next, so a line or a page is missing. Please download it again from net banking and send the whole statement for ${month ?? "the month"}.` });

  // 6. Wrong period.
  if (e.month) {
    const [y, m] = e.month.split("-").map(Number) as [number, number];
    const start = `${e.month}-01`, end = `${e.month}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
    const s = f.stated;
    if (s && (s.to < start || s.from > end))
      add({ code: "wrong_period", severity: "hold", title: `This statement is not for ${month}`, why: `${name} covers ${s.from} to ${s.to}. The month asked for is ${month}.`, fix: `Keep it for the month it covers, and ask the client for ${month}.`, askClient: true, clientAsk: `The statement "${name}" is for ${s.from.slice(0, 7) === s.to.slice(0, 7) ? monthName(s.from.slice(0, 7)) : `${s.from} to ${s.to}`}, but we need ${month}. Please send the statement for ${month}.` });
  }

  // 7. Wrong client.
  // A file that could not be read cannot be asked whose it is. A statement that does not print a holder name is not nagged about: only a name that is there and is someone else's is held.
  if (e.clientName && f.text && !out.some((i) => i.code === "too_blurry" || i.code === "low_resolution")) {
    const holder = holderName(f.text);
    const cmp = compareOwner(holder, e.clientName);
    const head = f.text.slice(0, 2500).toLowerCase();
    const named = (n: string) => { const t = n.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((x) => x.length > 2 && !["private", "limited", "pvt", "ltd", "llp", "and", "the", "company"].includes(x)); return t.length > 0 && t.every((x) => head.includes(x)); };
    const other = (e.otherClients ?? []).find((c) => c.name !== e.clientName && named(c.name));
    const thisNamed = named(e.clientName);
    if (cmp.state === "mismatch" || (other && !thisNamed))
      add({ code: "wrong_client", severity: "hold", title: "This statement may belong to another client", why: other && !thisNamed ? `${name} names ${other.name}, not ${e.clientName}.` : cmp.message, fix: other ? `Move it to ${other.name}, or ask the client to confirm which account it is.` : "Check whose statement it is before it is used.", askClient: !other, clientAsk: `The statement "${name}" does not seem to be for ${e.clientName}. Please send the statement for ${e.clientName}'s own bank account${month ? ` for ${month}` : ""}.` });
  }
  return out;
}

/** The message to send, in one piece, with the greeting. */
export function resendMessage(issues: IntakeIssue[], client: string): string {
  const asks = issues.filter((i) => i.askClient && i.clientAsk);
  if (!asks.length) return "";
  return [`Hello ${client},`, "", ...asks.map((i) => i.clientAsk), "", "Thank you."].join("\n");
}
