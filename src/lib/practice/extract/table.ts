/**
 * Deterministic reader for tabular statements: bank CSV/TSV exports, Excel
 * sheets converted to rows, and ledger/day-book exports.
 *
 * Handles the things real Indian bank files do: preamble lines above the
 * header, different column names per bank, separate debit/credit columns,
 * DR/CR suffixes, multi-line narrations and totals rows at the bottom.
 */
import { isBankLedgerName } from "./tally";
import {
  detectAmountPattern,
  findHeaderIndex,
  isAmountHeader,
  isCreditHeader,
  isDebitHeader,
  normaliseAmount,
  parseMoneyCell,
} from "@/lib/bankAmount";
import { detectSlashDateOrder, parseDateIn, round2, type ExtractedRow } from "../core";

/* ── delimited text ─────────────────────────────────────── */

function detectDelimiter(sample: string): string {
  const lines = sample
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(0, 30);
  let best = ",";
  let bestScore = -1;
  for (const d of [",", "\t", ";", "|"]) {
    const counts = lines.map((l) => splitDelimited(l, d).length);
    const common = counts.filter((c) => c > 1);
    // Prefer the delimiter that gives many columns consistently.
    const score = common.length ? common.length * Math.min(...common) : 0;
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

function splitDelimited(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

/** Splits CSV/TSV text into rows of cells, honouring quoted newlines. */
export function parseDelimited(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const delim = detectDelimiter(clean);
  const rows: string[][] = [];
  let buf = "";
  let quotes = 0;
  for (const line of clean.split(/\r?\n/)) {
    buf = buf ? `${buf}\n${line}` : line;
    quotes += (line.match(/"/g) ?? []).length;
    if (quotes % 2 === 0) {
      rows.push(splitDelimited(buf, delim));
      buf = "";
      quotes = 0;
    }
  }
  if (buf) rows.push(splitDelimited(buf, delim));
  return rows.filter((r) => r.some((c) => c !== ""));
}

/* ── column mapping ─────────────────────────────────────── */

const norm = (h: string) =>
  h
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const has = (h: string, words: string[]) =>
  words.some((w) => norm(h) === w || norm(h).includes(w));

const DATE_WORDS = [
  "txn date",
  "transaction date",
  "tran date",
  "posting date",
  "date",
];
const VALUE_DATE_WORDS = ["value date", "value dt"];
const DESC_WORDS = [
  "narration",
  "naration", // IOB prints its heading with one t
  "narrations",
  "description",
  "particulars",
  "transaction remarks",
  "remarks",
  "details",
  "transaction details",
];
const REF_WORDS = [
  "chq ref no",
  "ref no cheque no",
  "cheque no",
  "chq no",
  "ref no",
  "reference",
  "utr",
  "instrument no",
  "transaction id",
  "voucher no",
  "vch no",
];
const PARTY_WORDS = [
  "party",
  "counterparty",
  "beneficiary",
  "payee",
  "ledger",
  "account name",
  "customer",
  "vendor",
  "supplier",
];
// "BAL" is Axis's own heading; "available balance" and "balance (inr)" are common too.
const BALANCE_WORDS = ["balance", "closing balance", "running balance", "bal", "closing bal", "running bal", "balance amount", "available balance"];
const VCH_TYPE_WORDS = ["vch type", "voucher type", "vchtype", "voucher type name", "vch typ"];
const CURRENCY_WORDS = ["currency", "ccy"];

export interface ColumnMap {
  headerRow: number;
  date: number;
  valueDate: number;
  description: number;
  reference: number;
  counterparty: number;
  balance: number;
  currency: number;
  debit: number;
  credit: number;
  amount: number;
  type: number;
  /** Tally voucher type (Receipt, Payment, Sales, Purchase…), when the export has it. */
  vchType: number;
}

function findBy(
  headers: string[],
  words: string[],
  exclude: number[] = [],
): number {
  // Exact matches first so "date" does not grab "value date" when both exist.
  for (const w of words) {
    const i = headers.findIndex(
      (h, idx) => !exclude.includes(idx) && norm(h) === w,
    );
    if (i !== -1) return i;
  }
  return headers.findIndex((h, idx) => !exclude.includes(idx) && has(h, words));
}

/** Finds the header row and maps its columns. Returns null if none looks like a statement. */
export function mapColumns(rows: string[][]): ColumnMap | null {
  for (let r = 0; r < Math.min(rows.length, 40); r++) {
    const headers = rows[r].map((c) => String(c ?? ""));
    const lower = headers.map(norm);
    const hasDate = lower.some((h) => h.includes("date"));
    const hasMoney = headers.some(
      (h) => isDebitHeader(h) || isCreditHeader(h) || isAmountHeader(h),
    );
    if (!hasDate || !hasMoney) continue;
    const detected = detectAmountPattern(headers, rows.slice(r + 1, r + 21));
    const valueDate = findBy(headers, VALUE_DATE_WORDS);
    let date = findBy(headers, DATE_WORDS, valueDate === -1 ? [] : [valueDate]);
    if (date === -1) date = valueDate;
    const balance = findBy(headers, BALANCE_WORDS);
    return {
      headerRow: r,
      date,
      valueDate,
      description: findBy(headers, DESC_WORDS),
      reference: findBy(headers, REF_WORDS),
      counterparty: findBy(headers, PARTY_WORDS),
      balance,
      currency: findBy(headers, CURRENCY_WORDS),
      debit: detected.debitIdx,
      credit: detected.creditIdx,
      // A "balance" column must never be read as the amount.
      amount:
        detected.amountIdx === balance
          ? findHeaderIndex(
              headers.map((h, i) => (i === balance ? "" : h)),
              isAmountHeader,
            )
          : detected.amountIdx,
      type: detected.typeIdx,
      vchType: findBy(headers, VCH_TYPE_WORDS),
    };
  }
  return null;
}

/**
 * A table with a date and an amount column but nothing else that a bank statement or a ledger always has (a narration, a reference, a
 * balance, a party, a voucher type) cannot be told from any other report. It is not guessed into reconciliation: it is held and the
 * person is asked what it is. Returns the message, or null when the table has enough to be identified.
 */
export function unidentifiedTableReason(rows: string[][]): string | null {
  const m = mapColumns(rows);
  if (!m) return null;
  if (m.description >= 0 || m.balance >= 0 || m.reference >= 0 || m.counterparty >= 0 || m.vchType >= 0) return null;
  const heads = rows[m.headerRow]!.map((h) => String(h ?? "").trim()).filter(Boolean).slice(0, 8).join(" | ");
  return `We could not tell what this file is. It has a date and an amount, but none of the other columns a bank statement or a ledger has (narration, reference, balance or party). Its headings are: ${heads}. Nothing was added to reconciliation. Upload the bank statement or the books ledger itself, or tell us what this file is.`;
}

const FOREIGN_CCY = /\b(USD|EUR|GBP|AED|SGD|JPY|AUD|CAD)\b|[$€£¥]/i;
const SUMMARY_LINE =
  /\b(total|totals|opening balance|closing balance|opening bal|closing bal|balance b\/?f|balance c\/?f|carried forward|brought forward|statement summary|grand total|sub ?total)\b/i;

/**
 * Turns a table into extracted rows. `rows` includes the preamble and header.
 * Returns `null` when no header could be recognised, so the caller can fall
 * back to the AI reader instead of guessing.
 */
/**
 * Direction from a Tally voucher type. Tally's Debit/Credit columns are from
 * the books' point of view (a Receipt debits the bank), the opposite of a bank
 * statement, so the voucher type is the reliable signal when present.
 */
export function directionFromVoucherType(vch: string): "in" | "out" | null {
  const v = vch.trim().toLowerCase();
  if (/^(receipt|sales|sale|debit note)\b/.test(v)) return "in";
  if (/^(payment|purchase|credit note)\b/.test(v)) return "out";
  return null;
}

/**
 * A ledger exported from Tally (Date, Particulars, Vch Type, Vch No., Debit,
 * Credit) is the books, whatever the file is called: a bank statement never
 * carries voucher columns.
 */
export function isTallyLedger(rows: string[][]): boolean {
  const map = mapColumns(rows);
  if (!map) return false;
  const headers = rows[map.headerRow].map((h) => norm(String(h ?? "")));
  const vchNo = headers.some((h) => /^(vch|voucher) ?no\b|^(vch|voucher) ?number/.test(h));
  return (map.vchType >= 0 || vchNo) && (map.debit >= 0 || map.credit >= 0);
}

export function rowsFromTable(rows: string[][], side?: "bank" | "books"): ExtractedRow[] | null {
  const map = mapColumns(rows);
  if (!map) return null;
  // Tally's Debit/Credit are the books' view of the bank ledger: Debit = money in.
  const booksDebitIn = side === "books" && (map.debit >= 0 || map.credit >= 0) && isTallyLedger(rows);
  const header = rows[map.headerRow];
  const cell = (r: string[], i: number) =>
    i >= 0 ? String(r[i] ?? "").trim() : "";
  const unsignedSingleColumn =
    map.debit === -1 && map.credit === -1 && map.type === -1;

  const tallyLayout = isTallyLedger(rows);
  // Tally's Excel ledger writes "By" or "To" under "Particulars" and the party's name in the NEXT column, which has no heading.
  // Reading only the headed column gave every line the description "By" or "To" (and the opening balance a normal-looking line).
  let nameCol = -1;
  if (tallyLayout && map.description >= 0 && !String(header[map.description + 1] ?? "").trim()) {
    const first = rows
      .slice(map.headerRow + 1, map.headerRow + 60)
      .map((r) => String(r[map.description] ?? "").trim())
      .filter(Boolean);
    const sideWords = first.filter((v) => /^(by|to|dr|cr)\.?$/i.test(v)).length;
    if (first.length && sideWords / first.length >= 0.6) nameCol = map.description + 1;
  }
  // A Day Book lists every voucher. Sales, purchases and journals move no money through the bank, so they are not bank
  // reconciliation lines. (A bank LEDGER, by contrast, only ever lists bank movements, so nothing is dropped from it.)
  const dayBook = tallyLayout && rows.slice(0, map.headerRow).some((r) => /\bday ?book\b/i.test(r.join(" ")));
  /** Tally's own marker for a voucher that does not post: "(Optional)", "*(Memorandum)*", "Cancelled" at the start of the voucher number or type. */
  const SET_ASIDE_MARK = /^\s*\*?\(?\s*(optional|memo(randum)?|cancel(l)?ed)\s*\)?\*?(\s|$)/i;
  const NON_BANK_VCH = /^(sales|sale|purchase|journal|credit note|debit note|memorandum|stock journal|rejections? (in|out))\b/i;
  const out: ExtractedRow[] = [];
  let openingBalance: number | null = null;
  // A Day Book lists each voucher's ledger legs on the lines under its date: the party, any charges, and the bank account. The
  // book entry that must match the bank statement is the BANK leg, whose amount includes the charges (a payment of ₹47,32,488 plus
  // ₹29.21 charges leaves the bank as ₹47,32,517.21). The legs are collected here and the voucher's line is corrected when it ends.
  type Leg = { ledger: string; debit: number; credit: number };
  let voucher: { row: ExtractedRow; legs: Leg[] } | null = null;
  const cashOnly = new Set<ExtractedRow>();
  const num = (s: string) => {
    const n = Number(String(s).replace(/[,₹\s]/g, ""));
    return Number.isFinite(n) ? n : 0;
  };
  const flush = () => {
    const v = voucher;
    voucher = null;
    if (!v) return;
    const banks = v.legs.filter((l) => isBankLedgerName(l.ledger) && !/^(petty\s+)?cash\b/i.test(l.ledger.trim()) && (l.debit > 0 || l.credit > 0));
    // A voucher paid or received in cash never appears on a bank statement: it is not a bank reconciliation line.
    if (!banks.length) {
      if (v.legs.some((l) => /^(petty\s+)?cash\b/i.test(l.ledger.trim()) && (l.debit > 0 || l.credit > 0))) cashOnly.add(v.row);
      return;
    }
    const party = v.legs.find((l) => !isBankLedgerName(l.ledger) && l.ledger && !/\b(charges?|interest|commission|gst|tds)\b/i.test(l.ledger))?.ledger ?? null;
    const baseDescription = v.row.description;
    banks.forEach((b, n) => {
      const row = n === 0 ? v.row : { ...v.row, row_index: v.row.row_index + n * 500_000, parse_issues: [...v.row.parse_issues] };
      // A transfer between two bank accounts names the OTHER account as the party, so each line reads "Indian Bank CC (Indian bank CA)".
      const other = banks.filter((o) => o !== b).map((o) => o.ledger).join(" / ");
      row.amount = round2(Math.max(b.debit, b.credit));
      // A debit to the bank ledger is money in; a credit is money out.
      row.direction = b.debit > 0 ? "in" : "out";
      row.counterparty = party ?? (other || row.counterparty);
      row.description = `${party ?? (other || baseDescription)} (${b.ledger})`.trim();
      if (banks.length > 1) row.parse_issues.push(`This voucher moves money between ${banks.length} bank accounts; one line per account`);
      if (n > 0) out.push(row);
    });
  };
  // A month-first file (4/25/2025) must not be read day first: 5/25/2025 is then no date and 4/1/2025 is read as 4 January.
  const dateOrder = detectSlashDateOrder(rows.slice(map.headerRow + 1).map((rw) => cell(rw, map.date) || cell(rw, map.valueDate)), rows.slice(0, map.headerRow).map((rw) => rw.join(" ")));
  let skippingVoucher = false;
  for (let r = map.headerRow + 1; r < rows.length; r++) {
    const row = rows[r];
    const rawText = header
      .map((h, i) => `${h || `col${i + 1}`}: ${cell(row, i)}`)
      .filter((s) => !s.endsWith(": "))
      .join(" | ");
    const dateCell = cell(row, map.date) || cell(row, map.valueDate);
    const date = parseDateIn(dateCell, dateOrder);
    const vchTypeCell = cell(row, map.vchType);
    const vchNoCell = header.findIndex((h) => /^(vch|voucher) ?no\b|^(vch|voucher) ?number/.test(norm(String(h ?? ""))));
    const rawDescription = nameCol >= 0 ? cell(row, nameCol) : cell(row, map.description);
    // A line with no party name still says what it is: its voucher type and number.
    const description =
      /^(by|to|dr|cr)\.?$/i.test(rawDescription) || !rawDescription
        ? [vchTypeCell, vchNoCell >= 0 ? cell(row, vchNoCell) : ""].filter(Boolean).join(" ") || rawDescription
        : rawDescription;
    // Opening and closing balances and totals have no voucher type: they are checks, never transactions.
    if (tallyLayout && !vchTypeCell && SUMMARY_LINE.test(row.join(" "))) continue;
    if (dayBook && date) flush();
    if (dayBook && !date && voucher) {
      const d = num(cell(row, map.debit));
      const c = num(cell(row, map.credit));
      if (d > 0 || c > 0) voucher.legs.push({ ledger: rawDescription, debit: d, credit: c });
    }
    // N3: lines under a voucher that is not a bank movement (a sale, a journal) belong to that voucher, not to the bank line above it.
    // A voucher Tally marks Optional, Memorandum or Cancelled ("(Optional) 4" in the Vch No. column) is not posted to any ledger: it is never a
    // book entry for reconciliation, whatever its amount (D-066). Its lines are skipped with it.
    const setAside = dayBook && (SET_ASIDE_MARK.test(vchNoCell >= 0 ? cell(row, vchNoCell) : "") || SET_ASIDE_MARK.test(vchTypeCell));
    if (dayBook && (date || vchTypeCell)) skippingVoucher = NON_BANK_VCH.test(vchTypeCell) || setAside;
    if (dayBook && (NON_BANK_VCH.test(vchTypeCell) || setAside)) continue;
    let signed = round2(
      normaliseAmount(
        cell(row, map.amount),
        cell(row, map.type),
        cell(row, map.debit),
        cell(row, map.credit),
      ),
    );

    if (booksDebitIn) signed = -signed;
    // In a bank account's own ledger, Debit and Credit are that account's own movements. A line whose other side is another bank account
    // is a transfer, and its voucher type (often "Receipt" for a move between a CA and a CC account) says nothing about the direction.
    const otherIsBank = tallyLayout && !dayBook && isBankLedgerName(rawDescription.replace(/^\s*(by|to|dr|cr)\.?\s+/i, ""));
    const vchDir = side === "books" && !otherIsBank ? directionFromVoucherType(cell(row, map.vchType)) : null;
    if (vchDir && signed !== 0) signed = vchDir === "in" ? Math.abs(signed) : -Math.abs(signed);

    // In a Tally ledger every real entry carries a date. An undated line WITH an amount is a breakdown of the
    // entry above it (GST, bill-wise detail) or a column total, never a transaction of its own: keep it out of the
    // review queue, where "Confirm all" could add wrong entries (or a crore-rupee total) to the books.
    if (tallyLayout && !date && signed !== 0) continue;

    if (!date && signed === 0) {
      // Continuation of a multi-line narration: keep the text, attach it upward.
      const text = row.filter(Boolean).join(" ").trim();
      if (dayBook && skippingVoucher) continue;
      const prev = out[out.length - 1];
      // C2: a line with no date that carries a balance figure is a line of its own with the date missing, not a wrapped narration.
      if (prev && text && cell(row, map.balance) && parseMoneyCell(cell(row, map.balance)).value > 0 && !SUMMARY_LINE.test(text)) {
        prev.parse_issues.push(`The next line has no date and carries a balance (${text.slice(0, 80)}); it was not merged`);
        prev.parse_confidence = Math.min(prev.parse_confidence ?? 1, 0.5);
        continue;
      }
      if (prev && text && !SUMMARY_LINE.test(text)) {
        prev.description = `${prev.description} ${text}`.trim();
        prev.raw_text = `${prev.raw_text} | ${text}`;
      }
      continue;
    }
    // A dated line whose amount cell holds words ("abc", "n/a") is a line the reader could not price: it goes to review with that reason,
    // never silently dropped, and the statement is never called complete without it (D-039, D-041). A blank, a dash or a zero is a real nil.
    if (signed === 0 && date && !dayBook) {
      const unreadable = [cell(row, map.amount), cell(row, map.debit), cell(row, map.credit)]
        .map((c) => c.trim())
        .find((c) => c && !/\d/.test(c) && !/^[-–—.\s]*$/.test(c));
      if (unreadable) {
        out.push({
          row_index: r,
          raw_text: rawText,
          date,
          amount: null,
          direction: null,
          description,
          counterparty: null,
          reference: cell(row, map.reference) || null,
          category: null,
          currency: "INR",
          balance: null,
          parse_confidence: 0.2,
          parse_issues: [`Amount "${unreadable.slice(0, 40)}" could not be read`],
        });
        continue;
      }
    }
    // A balance-only line ("Opening balance") gives the balance the first transaction moves from.
    if (signed === 0) { const b = cell(row, map.balance); if (b && openingBalance === null && !out.length && /\d/.test(b)) openingBalance = round2(normaliseAmount(b)); continue; } // balance-only or blank amount line
    if (
      SUMMARY_LINE.test(description) ||
      (!date && SUMMARY_LINE.test(row.join(" ")))
    )
      continue;

    const issues: string[] = [];
    let confidence = 0.97;
    if (!date) {
      issues.push(`Date "${dateCell}" could not be read`);
      confidence = 0.3;
    }
    // C5: Debit and Credit both filled is not a negative amount. Say so; do not guess.
    if (parseMoneyCell(cell(row, map.debit)).value > 0 && parseMoneyCell(cell(row, map.credit)).value > 0) {
      issues.push("Debit and Credit are both filled on this line; check which is right");
      confidence = Math.min(confidence, 0.3);
    }
    // C4: "85,000 Cr" and "(500)" declare their own direction; only a bare number is an assumption.
    if (
      unsignedSingleColumn &&
      !/\b(dr|cr|debit|credit)\b|^\(.*\)$|^-|-$/i.test(cell(row, map.amount).trim())
    ) {
      issues.push(
        "Statement has one unsigned amount column; money in/out was assumed",
      );
      confidence = Math.min(confidence, 0.6);
    }
    if (!description) {
      issues.push("No narration on this line");
      confidence = Math.min(confidence, 0.7);
    }

    const ccyCell = cell(row, map.currency);
    const rawMoney = `${cell(row, map.amount)} ${cell(row, map.debit)} ${cell(row, map.credit)}`;
    const foreign =
      (ccyCell && !/^(inr|rs|₹)$/i.test(ccyCell)) || FOREIGN_CCY.test(rawMoney);
    const currency = foreign
      ? (ccyCell || rawMoney.match(FOREIGN_CCY)?.[0] || "FOREIGN").toUpperCase()
      : "INR";
    if (foreign) {
      issues.push(
        `Amount is in ${currency}; multi-currency lines are reviewed by a person`,
      );
      confidence = Math.min(confidence, 0.5);
    }

    const balanceCell = cell(row, map.balance);
    const balance = balanceCell ? normaliseAmount(balanceCell) : null;

    out.push({
      row_index: r,
      raw_text: rawText,
      date,
      amount: Math.abs(signed),
      direction: signed < 0 ? "out" : "in",
      description,
      counterparty: cell(row, map.counterparty) || (nameCol >= 0 && rawDescription && !/^(by|to|dr|cr)\.?$/i.test(rawDescription) ? rawDescription : null),
      reference: cell(row, map.reference) || null,
      category: null,
      currency,
      balance: balanceCell ? round2(balance ?? 0) : null,
      parse_confidence: confidence,
      parse_issues: issues,
    });
    if (dayBook && date) {
      const first: Leg = { ledger: rawDescription, debit: num(cell(row, map.debit)), credit: num(cell(row, map.credit)) };
      voucher = { row: out[out.length - 1]!, legs: [first] };
    }
  }
  flush();
  // One unsigned amount column and a running balance: the balance says which way each line went. A line whose amount equals the change
  // in the balance is in (the balance went up) or out (it went down) with no assumption; a line that does not tie keeps the flag (D-068).
  if (unsignedSingleColumn && map.balance >= 0) {
    let prev = openingBalance;
    for (const r of out) {
      if (r.balance == null) { prev = null; continue; }
      if (prev !== null && r.amount && r.parse_issues.some((i) => /one unsigned amount column/.test(i))) {
        const delta = round2(r.balance - prev);
        if (delta !== 0 && Math.abs(Math.abs(delta) - r.amount) < 0.01) {
          r.direction = delta > 0 ? "in" : "out";
          r.parse_issues = r.parse_issues.filter((i) => !/one unsigned amount column/.test(i));
          r.parse_issues.push("Direction taken from the change in the running balance");
          if (r.parse_issues.length === 1) r.parse_confidence = 0.97;
        }
      }
      prev = r.balance;
    }
  }
  if (cashOnly.size) {
    const keep = out.filter((r) => !cashOnly.has(r));
    out.length = 0;
    out.push(...keep);
  }
  // Safety net: if almost every amount is just the day of the month in that row's own date, the amount column was
  // misread (a Kotak CSV once gave Rs 25 and Rs 9 for 25 and 9 December). Do not hand a person 500 wrong lines to confirm.
  if (amountsAreDayNumbers(out)) return null;
  return out;
}

/** True when nearly every row's amount equals the day of its own date: a sign the amount column is really a date part. */
export function amountsAreDayNumbers(rows: ExtractedRow[]): boolean {
  const dated = rows.filter((r) => r.date && r.amount);
  if (dated.length < 8) return false;
  const same = dated.filter((r) => Number.isInteger(r.amount!) && r.amount === Number(String(r.date).slice(8, 10))).length;
  return same / dated.length >= 0.8;
}

/** Excel files that were renamed to .csv start with the zip or OLE signature. */
export function looksLikeSpreadsheetBinary(bytes: Uint8Array): boolean {
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const ole =
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0;
  return zip || ole;
}
