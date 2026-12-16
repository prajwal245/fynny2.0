// ─── src/lib/intakeParse.ts ─────────────────────────────────────────────────
// Strict cell readers for statement and register imports.
//
// Audit rule: a cell that cannot be read is an error to show, never a value to
// invent. A date that is unreadable is not "today", an amount that is
// unreadable is not 0, and a comma inside quotes is not a column break.

import { parseDate } from "@/lib/practice/core";
import { parseMoneyCell } from "@/lib/bankAmount";

/** Split one delimited line, honouring double quotes and "" escapes. */
export function splitDelimited(line: string, sep: string): string[] {
  const out: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cell += '"'; i++; } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === sep) { out.push(cell); cell = ""; }
    else cell += ch;
  }
  out.push(cell);
  return out;
}

/** Day-first, validated date as YYYY-MM-DD, or null when it cannot be read. */
export function readDate(v: unknown): string | null {
  return parseDate(v);
}

/** A money cell: ok=false when text is present but is not an amount. */
export function readMoney(v: unknown): { ok: boolean; value: number } {
  const raw = v == null ? "" : String(v).trim();
  if (raw === "" || raw === "-") return { ok: true, value: 0 };
  const p = parseMoneyCell(v);
  if (p.value === 0 && /[1-9]/.test(raw)) return { ok: false, value: 0 };
  return { ok: true, value: p.value * (p.sign === -1 ? -1 : 1) };
}

export interface RowProblem { row: number; field: "date" | "amount"; value: string }

/** Check the date and amount of every row before anything is posted. */
export function findUnreadableCells(rows: Array<Record<string, unknown>>): RowProblem[] {
  const problems: RowProblem[] = [];
  rows.forEach((r, i) => {
    if (readDate(r["date"]) === null) problems.push({ row: i + 1, field: "date", value: String(r["date"] ?? "") });
    if (!readMoney(r["amount"]).ok) problems.push({ row: i + 1, field: "amount", value: String(r["amount"] ?? "") });
  });
  return problems;
}
