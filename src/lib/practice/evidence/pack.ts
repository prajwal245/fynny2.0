/**
 * Evidence pack: one client-month, written down so someone else can check it without opening the app.
 *
 * Pure code. It takes rows the server already read and returns (1) the model, (2) a CSV with one row per bank line, and (3) the text a
 * PDF prints. Every bank line is given exactly ONE disposition (matched, set aside, decided by a person, still open, or not accounted for).
 * A line that fits none is counted as "not accounted for" and the pack says so; it is never hidden.
 *
 * The hash is SHA-256 over the canonical JSON of the model. The time the pack was made is NOT part of the hash, so the same month with the
 * same decisions always gives the same hash; any later change to a line, a match or a decision gives a different one.
 * Honest limit: the hash proves the pack was not altered after it was made. It does not prove the statements themselves are genuine.
 */

export interface EvStatement {
  id: string;
  filename: string;
  accountTail: string | null;
  lines: number;
  result: "passed" | "failed" | "not_available";
  held: boolean;
  acceptedBy: string | null;
  /** What the bank's own totals check said, as written on screen. */
  checks: { ok: boolean | null; label: string; detail: string }[];
}

export interface EvTxn {
  id: string;
  date: string;
  description: string | null;
  counterparty: string | null;
  reference: string | null;
  direction: string | null;
  amount: number;
  status: string | null;
  tag: string | null;
  extractionId: string | null;
}

export interface EvMatch {
  bankTxnId: string;
  bookTxnIds: string[];
  stage: string;
  score: number | null;
  reason: string;
  by: string;
  at: string | null;
  status: string;
}

export interface EvEvent { type: string; at: string; by: string; from: string | null; to: string | null; note: string | null }
export interface EvException {
  id: string;
  txnId: string | null;
  reason: string;
  description: string | null;
  amount: number | null;
  status: string;
  workStatus: string | null;
  owner: string | null;
  due: string | null;
  remark: string | null;
  resolution: string | null;
  note: string | null;
  resolvedAt: string | null;
  events: EvEvent[];
}
export interface EvStep { key: string; label: string; status: string; detail: string | null; by: string | null; at: string | null }
export interface EvCloseEvent { step: string; action: string; by: string; at: string; note: string | null }
export interface EvAudit { checked: number; right: number; wrong: number; pending: number }

export interface EvidenceInput {
  firm: string;
  client: string;
  period: { start: string; end: string; key: string };
  statements: EvStatement[];
  bank: EvTxn[];
  books: EvTxn[];
  matches: EvMatch[];
  exceptions: EvException[];
  steps: EvStep[];
  closeEvents: EvCloseEvent[];
  precision: EvAudit | null;
  notes: string[];
}

export type Disposition = "matched" | "set_aside" | "decided" | "open" | "not_accounted";

export interface EvLine {
  n: number;
  date: string;
  statement: string;
  description: string;
  direction: string;
  amount: number;
  disposition: Disposition;
  stage: string;
  score: number | null;
  reason: string;
  bookEntries: string;
  exceptionReason: string;
  owner: string;
  decision: string;
}

export interface EvidenceModel {
  schema: 1;
  firm: string;
  client: string;
  period: { start: string; end: string; key: string };
  statements: EvStatement[];
  totals: {
    bankLines: number;
    debits: { count: number; amount: number };
    credits: { count: number; amount: number };
    byDisposition: Record<Disposition, number>;
    /** True only when every bank line has exactly one disposition and none is "not accounted for". */
    allAccountedFor: boolean;
    /** Debit and credit counts and sums, read from the lines, against the figures the statements' own checks quote. */
    statementsPassed: number;
    statementsHeld: number;
    /** What the lines of each statement add up to, to set beside the figures the bank prints (shown in that statement's checks). */
    perStatement: { statement: string; debits: { count: number; amount: number }; credits: { count: number; amount: number } }[];
  };
  lines: EvLine[];
  matches: { bank: string; books: string; stage: string; score: number | null; reason: string; by: string; at: string | null; status: string }[];
  setAsides: { date: string; description: string; amount: number; kind: string }[];
  exceptions: EvException[];
  steps: EvStep[];
  closeEvents: EvCloseEvent[];
  precision: EvAudit | null;
  notes: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const txt = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const isDebit = (d: string | null) => /^(debit|out|dr)$/i.test(d ?? "");

/** What a set-aside tag means in words. */
export function setAsideKind(tag: string | null): string {
  const t = tag ?? "";
  if (t.startsWith("own_account:")) return "Transfer between the client's own accounts";
  if (t.startsWith("reversal:") || t.startsWith("reversed:")) return "Payment and its reversal";
  if (t === "awaiting_statement" || t.startsWith("await")) return "Waiting for the bank statement of that account";
  return "Set aside";
}

export function buildEvidence(inp: EvidenceInput): EvidenceModel {
  const stmtName = new Map(inp.statements.map((s) => [s.id, s.filename]));
  const byBank = new Map<string, EvMatch>();
  for (const m of inp.matches) if (m.status !== "reversed") byBank.set(m.bankTxnId, m);
  const bookById = new Map(inp.books.map((b) => [b.id, b]));
  const exByTxn = new Map<string, EvException>();
  for (const e of inp.exceptions) if (e.txnId) {
    const had = exByTxn.get(e.txnId);
    // An open exception is the one that matters; otherwise the latest.
    if (!had || (had.status !== "open" && e.status === "open")) exByTxn.set(e.txnId, e);
  }
  const bookLabel = (b: EvTxn) => `${b.date} ${txt(b.counterparty) || txt(b.description)} ${b.amount.toFixed(2)}`.trim();

  const bank = [...inp.bank].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const lines: EvLine[] = bank.map((t, i) => {
    const m = byBank.get(t.id);
    const ex = exByTxn.get(t.id);
    let disposition: Disposition = "not_accounted";
    let stage = "", reason = "", decision = "";
    let score: number | null = null;
    if (m && t.status === "matched") {
      disposition = "matched"; stage = m.stage; score = m.score; reason = m.reason;
    } else if (t.status === "ignored") {
      disposition = "set_aside"; reason = setAsideKind(t.tag);
    } else if (ex && ex.status !== "open" && ex.workStatus !== "open") {
      disposition = "decided"; reason = ex.description ?? ex.reason; decision = [ex.workStatus ?? ex.status, ex.note ?? ex.remark].filter(Boolean).join(": ");
    } else if (ex) {
      disposition = "open"; reason = ex.description ?? ex.reason;
    } else if (m) {
      // A live match exists but the line's own status was not updated: still a match, flagged in the notes by the caller if needed.
      disposition = "matched"; stage = m.stage; score = m.score; reason = m.reason;
    }
    const books = m ? m.bookTxnIds.map((id) => bookById.get(id)).filter((b): b is EvTxn => !!b).map(bookLabel).join(" | ") : "";
    return {
      n: i + 1, date: t.date, statement: (t.extractionId && stmtName.get(t.extractionId)) || "",
      description: txt(t.counterparty) ? `${txt(t.counterparty)} — ${txt(t.description)}` : txt(t.description),
      direction: isDebit(t.direction) ? "Debit" : "Credit", amount: r2(t.amount), disposition, stage, score, reason: txt(reason),
      bookEntries: books, exceptionReason: ex ? ex.reason : "", owner: ex?.owner ?? "", decision: txt(decision),
    };
  });

  const byDisposition: Record<Disposition, number> = { matched: 0, set_aside: 0, decided: 0, open: 0, not_accounted: 0 };
  for (const l of lines) byDisposition[l.disposition]++;
  const deb = lines.filter((l) => l.direction === "Debit"), cre = lines.filter((l) => l.direction === "Credit");
  const sum = (a: EvLine[]) => r2(a.reduce((s, l) => s + l.amount, 0));
  const setAsides = bank.filter((t) => t.status === "ignored").map((t) => ({ date: t.date, description: txt(t.description), amount: r2(t.amount), kind: setAsideKind(t.tag) }));
  const matches = inp.matches.map((m) => {
    const b = inp.bank.find((x) => x.id === m.bankTxnId);
    return {
      bank: b ? `${b.date} ${txt(b.description)} ${b.amount.toFixed(2)}` : m.bankTxnId,
      books: m.bookTxnIds.map((id) => bookById.get(id)).filter((x): x is EvTxn => !!x).map(bookLabel).join(" | "),
      stage: m.stage, score: m.score, reason: m.reason, by: m.by, at: m.at, status: m.status,
    };
  });
  return {
    schema: 1, firm: inp.firm, client: inp.client, period: inp.period, statements: inp.statements,
    totals: {
      bankLines: lines.length,
      debits: { count: deb.length, amount: sum(deb) }, credits: { count: cre.length, amount: sum(cre) },
      byDisposition,
      allAccountedFor: lines.length > 0 && byDisposition.not_accounted === 0 && Object.values(byDisposition).reduce((a, b) => a + b, 0) === lines.length,
      statementsPassed: inp.statements.filter((s) => s.result === "passed").length,
      statementsHeld: inp.statements.filter((s) => s.held).length,
      perStatement: inp.statements.map((st) => {
        const own = lines.filter((l) => l.statement === st.filename);
        const d = own.filter((l) => l.direction === "Debit"), c = own.filter((l) => l.direction === "Credit");
        return { statement: st.filename, debits: { count: d.length, amount: sum(d) }, credits: { count: c.length, amount: sum(c) } };
      }),
    },
    lines, matches, setAsides, exceptions: inp.exceptions, steps: inp.steps, closeEvents: inp.closeEvents, precision: inp.precision, notes: inp.notes,
  };
}

/** Same JSON for the same content: keys sorted, no spaces. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}

/** A spreadsheet reads a cell that starts with = + - @ as a formula. Text cells that do are made harmless; amounts are plain numbers. */
const safe = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
const cell = (v: string | number | null) => {
  const s = v === null ? "" : typeof v === "number" ? String(v) : safe(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const row = (a: (string | number | null)[]) => a.map(cell).join(",");

export const DISPOSITION_LABEL: Record<Disposition, string> = {
  matched: "Matched", set_aside: "Set aside", decided: "Decided by a person", open: "Still open", not_accounted: "NOT ACCOUNTED FOR",
};

export function evidenceCsv(m: EvidenceModel, hash: string, generatedAt: string): string {
  const out: string[] = [];
  out.push(row(["FynHelp evidence pack"]));
  out.push(row(["Client", m.client]));
  out.push(row(["Period", `${m.period.start} to ${m.period.end}`]));
  out.push(row(["Prepared for", m.firm]));
  out.push(row(["Content hash (SHA-256)", hash]));
  out.push(row(["Made at", generatedAt]));
  out.push(row(["Bank lines", m.totals.bankLines]));
  out.push(row(["Debits", `${m.totals.debits.count} lines`, m.totals.debits.amount]));
  out.push(row(["Credits", `${m.totals.credits.count} lines`, m.totals.credits.amount]));
  for (const k of Object.keys(m.totals.byDisposition) as Disposition[]) out.push(row([DISPOSITION_LABEL[k], m.totals.byDisposition[k]]));
  out.push(row(["Every bank line accounted for", m.totals.allAccountedFor ? "Yes" : "No"]));
  for (const ps of m.totals.perStatement) out.push(row(["Lines read", ps.statement, `${ps.debits.count} debits`, ps.debits.amount, `${ps.credits.count} credits`, ps.credits.amount]));
  for (const s of m.statements) out.push(row(["Statement", s.filename, `A/c ...${s.accountTail ?? "?"}`, `${s.lines} lines`, s.result, s.held ? "HELD" : s.acceptedBy ? `Accepted by ${s.acceptedBy}` : ""]));
  for (const s of m.statements) for (const c of s.checks) out.push(row(["Statement check", s.filename, c.label, c.ok === true ? "ok" : c.ok === false ? "DIFFERS" : "n/a", c.detail]));
  out.push("");
  out.push(row(["Line", "Date", "Statement", "Description", "Direction", "Amount", "Disposition", "Stage", "Score", "Reason", "Book entries", "Exception", "Owner", "Decision"]));
  for (const l of m.lines) out.push(row([l.n, l.date, l.statement, l.description, l.direction, l.amount, DISPOSITION_LABEL[l.disposition], l.stage, l.score, l.reason, l.bookEntries, l.exceptionReason, l.owner, l.decision]));
  out.push("");
  out.push(row(["Exception history", "Exception", "When", "Who", "What", "From", "To", "Note"]));
  for (const e of m.exceptions) for (const v of e.events) out.push(row(["", e.description ?? e.reason, v.at, v.by, v.type, v.from, v.to, v.note]));
  out.push("");
  out.push(row(["Close step", "Status", "Who", "When", "Detail"]));
  for (const s of m.steps) out.push(row([s.label, s.status, s.by, s.at, s.detail]));
  out.push(row(["Close history", "Step", "Action", "Who", "When", "Note"]));
  for (const e of m.closeEvents) out.push(row(["", e.step, e.action, e.by, e.at, e.note]));
  return out.join("\r\n") + "\r\n";
}
