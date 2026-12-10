/**
 * Layout memory. A bank prints its statement the same way every month. After the AI has read one statement of a layout AND the result
 * has passed the checks (running balance, the bank's own totals), the column positions are remembered under a fingerprint of the layout.
 * The next statement with that fingerprint is read by rules using those positions, with no AI call.
 *
 * What is stored: a fingerprint (a hash of the heading words and where they sit) and column positions in points. No text from the
 * statement, no amounts, no names, nothing of the client. It is kept per firm.
 *
 * Nothing here is trusted on its own: a remembered layout is used only if the read it gives ties again; if it does not, it is dropped
 * and the statement goes to the AI as before. A layout is stored only if reading the SAME statement with it reproduces the AI's
 * lines exactly.
 */
import { parseDate } from "../core";
import { rowsFromPositioned, type LayoutHint, type PosItem } from "./pdfTable";

const HEADING = /^(date|narration|description|particulars|balance|debit|debits|credit|credits|withdrawals?|deposits?|cheque|chq|ref|value|dt|dr|cr|amt|amount|remarks?|tran|txn|transaction|details|no|number|instrument|branch|code)\.?$/i;
const AMT = /^\(?-?\d{1,3}(?:,\d{2,3})*\.\d{1,2}\)?(?:\s?(?:CR|DR|Cr|Dr))?$|^\(?-?\d+\.\d{2}\)?(?:\s?(?:CR|DR|Cr|Dr))?$/;
const DATE = /^(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}[-\s][A-Za-z]{3}[-\s]\d{2,4}|\d{4}-\d{2}-\d{2})/;

/** Two 32-bit FNV-1a passes: a stable name for a layout, not a security hash. */
function hash16(s: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

interface L { y: number; items: PosItem[] }
function linesOf(items: PosItem[]): L[] {
  const sorted = items.map((i) => ({ ...i, str: i.str.trim() })).filter((i) => i.str).sort((p, q) => q.y - p.y || p.x - q.x);
  const out: L[] = [];
  for (const it of sorted) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.y - it.y) <= 3) last.items.push(it);
    else out.push({ y: it.y, items: [it] });
  }
  for (const l of out) l.items.sort((p, q) => p.x - q.x);
  return out;
}
const num = (s: string) => {
  const m = /^\(?(-?)([\d,]+(?:\.\d+)?)\)?\s?(?:CR|DR|Cr|Dr)?$/.exec(s.trim());
  return m ? Math.round(Number(m[2]!.replace(/,/g, "")) * 100) / 100 : null;
};

/**
 * The fingerprint of a layout: the words of the column heading row and where each sits (to the nearest 10 points), from the first page
 * that has one. Null when no heading row is found, in which case nothing is remembered or looked up.
 */
export function layoutFingerprint(pages: PosItem[][]): string | null {
  for (const page of pages.slice(0, 3)) {
    for (const l of linesOf(page)) {
      if (l.items.some((i) => AMT.test(i.str) || DATE.test(i.str))) continue;
      // A heading item is one whose words are heading words ("Chq./Ref.No.", "Withdrawal Amt.", "Closing Balance").
      const heads = l.items.filter((i) => i.str.split(/[^A-Za-z]+/).some((w) => w && HEADING.test(w)));
      if (heads.length >= 3) return hash16(heads.map((i) => `${i.str.toLowerCase().replace(/[^a-z]/g, "")}@${Math.round(i.x / 10)}`).join("|"));
    }
  }
  return null;
}

export interface LearnRow { date: string | null; amount: number | null; direction: "in" | "out" | null; balance?: number | null }

const median = (a: number[]) => { const s = [...a].sort((p, q) => p - q); return s[Math.floor(s.length / 2)]!; };
const spread = (a: number[]) => (a.length ? Math.max(...a) - Math.min(...a) : Infinity);

/** Column positions from where an AI-read statement's own figures sit on the page. Null when they cannot be located with confidence. */
export function learnLayout(pages: PosItem[][], rows: LearnRow[]): LayoutHint | null {
  const lines = pages.flatMap(linesOf).filter((l) => l.items.some((i) => DATE.test(i.str)));
  const usable = rows.filter((r) => r.amount && r.direction);
  if (usable.length < 4) return null;
  const inL: PosItem[] = [], outL: PosItem[] = [], balL: PosItem[] = [], dateL: PosItem[] = [];
  let located = 0;
  for (const r of usable) {
    // The line is found by its date AND its amount, so the same amount on two different days is not ambiguous.
    const hits = lines.filter((l) => l.items.some((i) => AMT.test(i.str) && num(i.str) === r.amount) && l.items.some((i) => DATE.test(i.str) && parseDate(DATE.exec(i.str)![0]) === r.date));
    // An amount that appears on more than one dated line cannot be pinned to its row: it is left out, not guessed.
    if (hits.length !== 1) continue;
    const line = hits[0]!;
    const amt = line.items.filter((i) => AMT.test(i.str) && num(i.str) === r.amount);
    if (amt.length !== 1) continue;
    const dateItem = line.items.find((i) => DATE.test(i.str) && parseDate(DATE.exec(i.str)![0]) === r.date);
    if (!dateItem) continue;
    located++;
    (r.direction === "in" ? inL : outL).push(amt[0]!);
    dateL.push(dateItem);
    if (r.balance != null) {
      const b = line.items.find((i) => i !== amt[0] && AMT.test(i.str) && num(i.str) === Math.round(Math.abs(r.balance!) * 100) / 100);
      if (b) balL.push(b);
    }
  }
  if (located < Math.max(4, usable.length * 0.5) || !inL.length || !outL.length || balL.length < Math.max(3, located * 0.5)) return null;
  const left = (i: PosItem) => i.x, right = (i: PosItem) => i.x + i.width;
  const tight = (edge: (i: PosItem) => number) => Math.max(spread(inL.map(edge)), spread(outL.map(edge)), spread(balL.map(edge)));
  const edge: "left" | "right" = tight(right) <= tight(left) ? "right" : "left";
  const at = (list: PosItem[]) => median(list.map(edge === "right" ? right : left));
  if (tight(edge === "right" ? right : left) > 8) return null;
  const hint: LayoutHint = { v: 1, dateAt: median(dateL.map(left)), edge, money: ([{ at: at(outL), dir: "out" as const }, { at: at(inL), dir: "in" as const }]).sort((p, q) => p.at - q.at), balanceAt: at(balL) };
  // The three columns must be apart from each other, or they are one column seen three times.
  const xs = [...hint.money.map((m) => m.at), hint.balanceAt].sort((p, q) => p - q);
  if (xs.some((x, k) => k > 0 && x - xs[k - 1]! < 25)) return null;
  return hint;
}

export interface Reproduced { ok: boolean; reason: string }

/** Reading the same statement with the learned layout must give back exactly the lines the AI gave: same dates, amounts and directions. */
export function reproduces(pages: PosItem[][], hint: LayoutHint, rows: LearnRow[]): Reproduced {
  const got = rowsFromPositioned(pages, hint);
  if (!got) return { ok: false, reason: "The rules could not read the page with this layout." };
  const key = (d: string | null, a: number | null, dir: string | null) => `${d}|${a}|${dir}`;
  const want = new Map<string, number>();
  for (const r of rows) if (r.amount && r.direction) want.set(key(r.date, r.amount, r.direction), (want.get(key(r.date, r.amount, r.direction)) ?? 0) + 1);
  const have = new Map<string, number>();
  for (const r of got.rows) have.set(key(r.date ?? null, r.amount ?? null, r.direction ?? null), (have.get(key(r.date ?? null, r.amount ?? null, r.direction ?? null)) ?? 0) + 1);
  const total = [...want.values()].reduce((a, b) => a + b, 0);
  if (total !== got.rows.length) return { ok: false, reason: `The layout gives ${got.rows.length} lines; the AI read ${total}.` };
  for (const [k, n] of want) if ((have.get(k) ?? 0) !== n) return { ok: false, reason: "A line differs between the two readings." };
  return { ok: true, reason: "Same lines as the AI read." };
}

/**
 * A statement read well enough to remember its layout from, or to trust a remembered read of: the running balance carries through every
 * line. A quiet stretch with no lines ("warn") does not change that; a balance that does not follow ("fail") or no balance to check
 * ("unknown") does.
 */
export function balanceCarries(check: { status?: string; checks?: { label: string; ok: boolean | null }[] }): boolean {
  if (check.status === "pass") return true;
  return check.status === "warn" && check.checks?.find((c) => c.label === "Running balance")?.ok === true;
}
