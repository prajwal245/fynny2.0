/**
 * The Trial Balance as Tally exports it, without any preparation: one Particulars column, amounts whose Dr or Cr exists only in the
 * number format ("1,25,000.00 Dr"), groups and ledgers in one column told apart only by bold and indent. Excel keeps the formatted text
 * of each cell, so the Dr or Cr is read from that text; the bold and indent do not reach us, so a group is recognised by what it IS:
 * a row whose amounts are the sum of the rows that follow it, in every column the file has. Known Tally group names settle the one
 * case that arithmetic cannot (a group with a single ledger in it).
 *
 * Sign convention matches the prepared format: debit positive, credit negative.
 */
import type { TbLedger, TrialBalance } from "./trialBalance";

const cell = (v: unknown) => String(v ?? "").trim();
const lc = (v: unknown) => cell(v).toLowerCase().replace(/\s+/g, " ");
const r2 = (n: number) => Math.round(n * 100) / 100;

/** "1,25,000.00 Dr" is +125000, "1,25,000.00 Cr" is -125000, "(500.00)" and "-500" are -500, and a bare number keeps its own sign. */
export function signedDrCr(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  let s = cell(raw).replace(/[₹,\s]/g, "");
  if (!s || /^[-–—]+$/.test(s)) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  const suffix = /(dr|cr)\.?$/i.exec(s);
  if (suffix) s = s.slice(0, -suffix[0].length);
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  let n = Number(s);
  if (suffix) n = Math.abs(n) * (/cr/i.test(suffix[1]!) ? -1 : 1);
  return r2(neg ? -Math.abs(n) : n);
}

/** Group names Tally ships with, plus the usual ones a firm adds. Used only to settle a group that holds a single ledger. */
export const KNOWN_GROUPS = new Set([
  "capital account", "reserves & surplus", "reserves and surplus", "loans (liability)", "bank accounts", "bank od a/c", "bank occ a/c", "branch / divisions", "current assets", "current liabilities",
  "direct expenses", "direct incomes", "indirect expenses", "indirect incomes", "fixed assets", "investments", "loans & advances (asset)", "misc. expenses (asset)", "provisions",
  "purchase accounts", "sales accounts", "secured loans", "unsecured loans", "stock-in-hand", "sundry creditors", "sundry debtors", "suspense a/c", "cash-in-hand", "deposits (asset)",
  "duties & taxes", "expenses (direct)", "expenses (indirect)", "income (direct)", "income (indirect)", "retained earnings", "profit & loss a/c", "stock in hand",
]);

interface Col { kind: "particulars" | "open" | "openDr" | "openCr" | "mDr" | "mCr" | "close" | "closeDr" | "closeCr"; index: number }

const isNumeric = (v: unknown) => signedDrCr(v) !== null && /\d/.test(cell(v));

/**
 * Finds the header (up to three rows: group titles such as "Opening Balance", "Transactions", "Closing Balance", then "Debit" and "Credit")
 * and what each amount column is. When the headings say nothing usable, the amount columns are told from the numbers under them: one
 * column is a signed closing balance, two are closing debit and credit, four are opening, debit, credit and closing.
 * Null when the sheet is not a Tally Trial Balance.
 */
function readColumns(rows: string[][]): { head: number; first: number; cols: Col[]; inferred?: string } | null {
  for (let h = 0; h < Math.min(rows.length, 25); h++) {
    const r = rows[h]!;
    const p = r.findIndex((c) => /^(particulars|ledger|ledger name|name of ledger|account|account name|name)$/.test(lc(c)));
    if (p < 0) continue;
    // Header rows run until the first row that has an amount under a column other than the name column.
    let last = h;
    while (last + 1 < Math.min(rows.length, h + 4) && !rows[last + 1]!.some((c, i) => i !== p && isNumeric(c) && !/^(debit|credit|dr|cr)$/i.test(cell(c)))) last++;
    const width = Math.max(...rows.slice(h, last + 1).map((x) => x.length));
    const cols: Col[] = [{ kind: "particulars", index: p }];
    const tops: string[] = [];
    for (let c = 0; c < width; c++) {
      if (c === p) continue;
      // Titles over merged cells appear once; carry them across the empty cells to the right until another title.
      const here = rows.slice(h, last + 1).map((x) => lc(x[c])).filter(Boolean);
      const group = here.find((t) => /opening|closing|transaction|movement|period|during/.test(t)) ?? "";
      if (group) tops[c] = group; else tops[c] = tops[c - 1] && !here.length ? tops[c - 1]! : tops[c - 1] && here.every((t) => /^(debit|credit|dr|cr)$/.test(t)) ? tops[c - 1]! : "";
      const label = `${tops[c] ?? ""} ${here.filter((t) => !/opening|closing|transaction|movement|period|during/.test(t)).join(" ")}`.trim();
      if (!label) continue;
      const dr = /\b(debit|dr)\b/.test(label), cr = /\b(credit|cr)\b/.test(label);
      const open = /opening/.test(label), close = /closing/.test(label), mov = /transaction|movement|period|during/.test(label);
      if (open) cols.push({ kind: dr && !cr ? "openDr" : cr && !dr ? "openCr" : "open", index: c });
      else if (mov) { if (dr && !cr) cols.push({ kind: "mDr", index: c }); else if (cr && !dr) cols.push({ kind: "mCr", index: c }); }
      else if (close) cols.push({ kind: dr && !cr ? "closeDr" : cr && !dr ? "closeCr" : "close", index: c });
      else if (dr && !cr) cols.push({ kind: "closeDr", index: c });
      else if (cr && !dr) cols.push({ kind: "closeCr", index: c });
    }
    // The amount columns, told from the numbers under them.
    const data = rows.slice(last + 1, last + 60);
    const numeric: number[] = [];
    for (let c = 0; c < Math.max(...data.map((x) => x.length), 0); c++) {
      if (c === p) continue;
      const cells = data.filter((x) => cell(x[c]));
      if (cells.length >= 2 && cells.filter((x) => isNumeric(x[c])).length >= cells.length * 0.8) numeric.push(c);
    }
    const kinds: Col["kind"][] | null = numeric.length === 1 ? ["close"] : numeric.length === 2 ? ["closeDr", "closeCr"] : numeric.length === 3 ? ["open", "mDr", "mCr"] : numeric.length === 4 ? ["open", "mDr", "mCr", "close"] : null;
    // A heading that names only "Opening Balance" is carried over every unnamed column to its right, so the movement and closing columns
    // are never found and closing would equal opening. When the headings leave out movement and closing but the numbers show more
    // amount columns than the headings account for, the numbers decide.
    const named = cols.filter((c) => c.kind !== "particulars");
    if (named.length && named.every((c) => c.kind === "open") && kinds && numeric.length >= 2) {
      return { head: h, first: last + 1, cols: [cols[0]!, ...kinds.map((kind, k) => ({ kind, index: numeric[k]! }))], inferred: `The heading names only "${named[0]!.kind.startsWith("open") ? "Opening Balance" : "one amount column"}", so the movement and closing columns were taken from the numbers under the unnamed columns (${kinds.join(", ")}).` };
    }
    if (cols.length >= 2) return { head: h, first: last + 1, cols };
    // Nothing usable in the headings.
    if (kinds) return { head: h, first: last + 1, cols: [cols[0]!, ...kinds.map((kind, k) => ({ kind, index: numeric[k]! }))] };
  }
  return null;
}

interface Entry { name: string; open: number; mDr: number; mCr: number; close: number; row: number; group?: boolean; children?: number[] }

/** Reads a Tally Trial Balance export. Empty `ledgers` (with a note) when the sheet is not one. */
export function readTallyTrialBalance(rows: string[][], indent?: number[], bold?: boolean[]): TrialBalance {
  const fail = (note: string): TrialBalance => ({ ledgers: [], statedOpeningDiff: null, closingStated: false, notes: [note] });
  const spec = readColumns(rows);
  if (!spec) return fail("This is not a Tally Trial Balance (no Particulars column with debit, credit or balance columns).");
  const has = (k: Col["kind"]) => spec.cols.some((c) => c.kind === k);
  const at = (r: string[], k: Col["kind"]) => { const c = spec.cols.find((x) => x.kind === k); return c ? signedDrCr(r[c.index]) : null; };
  const pCol = spec.cols[0]!.index;
  const entries: Entry[] = [];
  for (let i = spec.first; i < rows.length; i++) {
    const r = rows[i]!;
    const name = cell(r[pCol]);
    if (!name || /^(grand\s*)?total\b|^difference\b|^note:/i.test(name)) continue;
    const open = has("open") ? (at(r, "open") ?? 0) : r2((at(r, "openDr") ?? 0) - Math.abs(at(r, "openCr") ?? 0));
    const mDr = Math.abs(at(r, "mDr") ?? 0), mCr = Math.abs(at(r, "mCr") ?? 0);
    const closeStated = has("close") ? at(r, "close") : has("closeDr") || has("closeCr") ? r2((at(r, "closeDr") ?? 0) - Math.abs(at(r, "closeCr") ?? 0)) : null;
    const hasAny = [open, mDr, mCr, closeStated ?? 0].some((n) => Math.abs(n) > 0.004);
    if (!hasAny && !spec.cols.some((c) => c.kind !== "particulars" && cell(r[c.index]))) continue;
    entries.push({ name, open, mDr, mCr, close: closeStated ?? r2(open + mDr - mCr), row: i + 1 });
  }
  const n = entries.length;
  // The tree as drawn. Indent alone is not trusted (Tally and later edits leave ledgers one step apart), so a row is a group
  // only when the rows indented under it add up to its own balances; a bold row with rows under it is a group as well.
  const lv = indent ? entries.map((e) => indent[e.row - 1] ?? 0) : null;
  if (lv && new Set(lv).size > 1) {
    const leaf: boolean[] = new Array(n).fill(true);
    const end: number[] = new Array(n).fill(0); // index after the last row inside each group
    const near = (a: number, b: number) => Math.abs(a - b) <= 1;
    for (let i = n - 1; i >= 0; i--) {
      const e = entries[i]!;
      const isBold = !!bold?.[e.row - 1];
      let open = 0, close = 0, found = 0;
      // 1. the rows indented under it
      let j = i + 1;
      while (j < n && lv[j]! > lv[i]!) { if (leaf[j]) { open += entries[j]!.open; close += entries[j]!.close; } j++; }
      if (j > i + 1 && near(open, e.open) && near(close, e.close)) found = j;
      // 2. indents in real files are ragged (ledgers of one group at several depths), so the rows that follow are also tried
      //    one by one until they add up; a group is not allowed to swallow a bold (main) group.
      if (!found && (e.open !== 0 || e.close !== 0) && (isBold || lv[i + 1]! > lv[i]! || KNOWN_GROUPS.has(lc(e.name)))) {
        open = 0; close = 0;
        for (let k = i + 1; k < n && k < i + 4000 && !(bold?.[entries[k]!.row - 1] && lv[k]! <= lv[i]!); k++) {
          if (leaf[k]) { open += entries[k]!.open; close += entries[k]!.close; }
          if (near(open, e.open) && near(close, e.close)) { found = k + 1; while (found < n && entries[found]!.open === 0 && entries[found]!.close === 0 && lv[found]! > lv[i]!) found++; break; }
        }
      }
      if (!found && isBold && lv[i + 1]! > lv[i]!) found = j;
      if (found) { leaf[i] = false; e.group = true; end[i] = found; }
    }
    const ledgers: TbLedger[] = [];
    const stack: { name: string; end: number }[] = [];
    let groups = 0;
    entries.forEach((e, i) => {
      while (stack.length && stack[stack.length - 1]!.end <= i) stack.pop();
      if (!leaf[i]) { groups++; stack.push({ name: e.name, end: end[i]! }); return; }
      ledgers.push({ name: e.name, group: stack[stack.length - 1]?.name ?? e.name, primary: stack[0]?.name ?? e.name, opening: e.open, movement: r2(e.mDr - e.mCr), closing: e.close, movementDr: e.mDr, movementCr: e.mCr, row: e.row });
    });
    const notes = [`${ledgers.length} ledgers in ${groups} groups, read from the Tally Trial Balance as exported (Dr and Cr from the amounts, groups from their indent and totals).`];
    const so = r2(ledgers.reduce((x, l) => x + l.opening, 0)), sc = r2(ledgers.reduce((x, l) => x + l.closing, 0));
    if (Math.abs(so) > 1 || Math.abs(sc) > 1) notes.push(`The ledgers do not net to nil (opening ${so}, closing ${sc}); some group total in this file may have been read as a ledger.`);
    if (spec.inferred) notes.push(spec.inferred);
    return { ledgers, statedOpeningDiff: null, closingStated: has("close") || has("closeDr") || has("closeCr"), notes };
  }
  const sameAs = (e: Entry, acc: { open: number; mDr: number; mCr: number; close: number }) =>
    Math.abs(e.open - acc.open) < 0.02 && Math.abs(e.mDr - acc.mDr) < 0.02 && Math.abs(e.mCr - acc.mCr) < 0.02 && Math.abs(e.close - acc.close) < 0.02;
  const zero = (e: Entry) => [e.open, e.mDr, e.mCr, e.close].every((x) => Math.abs(x) < 0.004);
  // consume(i): the index just after the row and, if it is a group, everything inside it. Memoised so each row is decided once.
  const end = new Map<number, number>();
  const consume = (i: number): number => {
    const known = end.get(i);
    if (known !== undefined) return known;
    const e = entries[i]!;
    let result = i + 1;
    if (!zero(e)) {
      const acc = { open: 0, mDr: 0, mCr: 0, close: 0 };
      const kids: number[] = [];
      let j = i + 1;
      while (j < n && kids.length < 600) {
        if (kids.length && sameAs(e, acc)) break;
        const c = entries[j]!;
        acc.open = r2(acc.open + c.open); acc.mDr = r2(acc.mDr + c.mDr); acc.mCr = r2(acc.mCr + c.mCr); acc.close = r2(acc.close + c.close);
        kids.push(j);
        j = consume(j);
      }
      const matched = kids.length > 0 && sameAs(e, acc);
      // One child with the same amounts is either a group with one ledger or two ledgers of equal value: the name decides.
      const lone = kids.length === 1 && !KNOWN_GROUPS.has(lc(e.name));
      if (matched && !lone) { e.group = true; e.children = kids; result = j; }
    }
    end.set(i, result);
    return result;
  };
  for (let i = 0; i < n;) i = consume(i);

  const ledgers: TbLedger[] = [];
  const walk = (i: number, parent: string, primary: string) => {
    const e = entries[i]!;
    if (e.group) {
      const prim = primary || e.name;
      for (const k of e.children!) walk(k, e.name, prim);
      return;
    }
    ledgers.push({ name: e.name, group: parent || e.name, primary: primary || parent || e.name, opening: e.open, movement: r2(e.mDr - e.mCr), closing: e.close, movementDr: e.mDr, movementCr: e.mCr, row: e.row });
  };
  for (let i = 0; i < n;) { walk(i, "", ""); i = end.get(i)!; }
  const closingStated = has("close") || has("closeDr") || has("closeCr");
  const notes: string[] = [`${ledgers.length} ledgers in ${entries.filter((e) => e.group).length} groups, read from the Tally Trial Balance as exported (Dr and Cr from the amounts, groups from their totals).`];
  if (!ledgers.length) notes.unshift("No ledger rows were found under the Trial Balance heading.");
  if (spec.inferred) notes.push(spec.inferred);
  return { ledgers, statedOpeningDiff: null, closingStated, notes };
}

/** True for a sheet titled Trial Balance with a Particulars column and amount columns (and not a Day Book, which also has Particulars). */
export function looksLikeTallyTrialBalance(rows: string[][]): boolean {
  const top = rows.slice(0, 10).map((r) => r.map(cell).join(" ")).join(" ").toLowerCase();
  if (!/trial balance/.test(top)) return false;
  if (rows.slice(0, 20).some((r) => r.some((c) => /^vch\s*type$/i.test(cell(c))))) return false;
  return readColumns(rows) !== null;
}
