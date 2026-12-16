/**
 * A Tally Day Book export read as vouchers: date, type, number, narration and every ledger leg. The review checks (cash day by day,
 * adjustment entries, ledger mapping, GST ledgers) all read this one shape, so none of them parses the file again.
 *
 * Tally prints a voucher as a header row (date, the first ledger, type, number, its amount) followed by one row per further leg, and the
 * narration as a row with text and no amount. Debits and credits are separate columns; an amount may end Dr or Cr.
 */
const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** A real calendar date as YYYY-MM-DD, or null (31-02-2025 and 45-04-2025 are not dates). */
const ymd = (y: number, m: number, d: number): string | null => {
  if (!(y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};
const day = (s: string): string | null => {
  const t = String(s).trim();
  let m = /^(\d{1,2})[-\s]([A-Za-z]{3})[a-z]*[-\s,]+(\d{2,4})$/.exec(t);
  if (m) {
    const k = MON.indexOf(m[2]!.toLowerCase());
    if (k < 0) return null;
    const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return ymd(y, k + 1, Number(m[1]));
  }
  // 01/04/2025 or 01-04-2025 (day first, as Indian software prints it) and 2025-04-01.
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(t);
  if (m) {
    const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return ymd(y, Number(m[2]), Number(m[1]));
  }
  m = /^(20\d{2})-(\d{2})-(\d{2})/.exec(t);
  return m ? ymd(Number(m[1]), Number(m[2]), Number(m[3])) : null;
};
const amt = (v: unknown): number => {
  const s = String(v ?? "").replace(/[₹,\s]/g, "").replace(/(dr|cr)$/i, "");
  return s && /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : 0;
};

export interface Leg { ledger: string; debit: number; credit: number }
export interface Voucher { date: string; type: string; no: string; narration: string; legs: Leg[]; row: number }

/** Vouchers that are in the file but do not post to the books: Optional, Memorandum and Cancelled. They are set aside, counted and shown. */
export type SetAside = "optional" | "memorandum" | "cancelled";
export interface DayBookRead {
  vouchers: Voucher[];
  /** Voucher rows in the file, and how many of them were read (dated and posting). */
  inFile: number;
  read: number;
  setAside: Record<SetAside, { count: number; amount: number }>;
  /** Vouchers whose date column could not be read, and a sample of what it says ("Educational"). */
  unreadableDate: number;
  dateSample: string | null;
}

const TALLY_MARKER = /^\*\(?\s*(optional|memo(randum)?|cancel(l)?ed)\s*\)?\*|^\(\s*(optional|memo(randum)?|cancel(l)?ed)\s*\)|^(optional|memo(randum)?|cancel(l)?ed)$/i;
const ASIDE: [SetAside, RegExp][] = [["optional", /\boptional\b|\(opt\)/i], ["memorandum", /\bmemo(randum)?\b/i], ["cancelled", /\bcancel(l)?ed\b/i]];

/**
 * Every voucher row in the file is accounted for: read, set aside (Optional, Memorandum, Cancelled: they do not post to the books, so
 * counting them overstates cash and sales) or unreadable (a date that is not a date, as in a Tally Educational export, where the
 * date column says "Educational"). A voucher that is not read never lends its legs to the voucher before it.
 */
export function readDayBook(rows: string[][]): DayBookRead {
  const empty: DayBookRead = { vouchers: [], inFile: 0, read: 0, setAside: { optional: { count: 0, amount: 0 }, memorandum: { count: 0, amount: 0 }, cancelled: { count: 0, amount: 0 } }, unreadableDate: 0, dateSample: null };
  const head = rows.findIndex((r) => r.some((c) => /^particulars$/i.test(String(c).trim())) && r.some((c) => /vch\s*type/i.test(String(c))));
  if (head < 0) return empty;
  const h = rows[head]!.map((c) => String(c).trim().toLowerCase());
  const col = (re: RegExp, d: number) => { const i = h.findIndex((c) => re.test(c)); return i >= 0 ? i : d; };
  const cD = col(/^date$/, 0), cP = col(/^particulars$/, 1), cT = col(/vch\s*type/, 4), cN = col(/vch\s*no/, 5), cDr = col(/^debit( amount)?$/, cN + 1), cCr = col(/^credit( amount)?$/, cN + 2);
  const out = empty;
  let cur: Voucher | null = null;
  let aside: SetAside | null = null;
  rows.slice(head + 1).forEach((r, i) => {
    const name = String(r[cP] ?? "").trim();
    const rawDate = String(r[cD] ?? "").trim();
    const date = day(rawDate);
    const type = String(r[cT] ?? "").trim();
    if (type && (rawDate || name)) {
      out.inFile++;
      if (!date) {
        // A voucher row whose date cannot be read: counted, never merged into the voucher above.
        out.unreadableDate++;
        if (!out.dateSample && rawDate) out.dateSample = rawDate.slice(0, 40);
        cur = null; aside = null;
        return;
      }
      // The marker lives in the voucher type or number. In the party column it counts only in the forms Tally prints
      // ("*(cancelled)* X", "(Optional) X", or the word alone), so a customer called "Memo Enterprises" or
      // "Cancelled Cheque Traders" is never set aside.
      const markerOnly = TALLY_MARKER.test(name);
      const flag = ASIDE.find(([, re]) => re.test(type) || (markerOnly && re.test(name)) || re.test(String(r[cN] ?? "")));
      aside = flag ? flag[0] : null;
      cur = { date, type: aside ? type.replace(/\(?\boptional\b\)?|\(opt\)/gi, "").trim() || type : type, no: String(r[cN] ?? "").trim(), narration: "", legs: [], row: head + 2 + i };
      if (aside) out.setAside[aside].count++;
      else { out.vouchers.push(cur); out.read++; }
    }
    if (!cur || !name) return;
    const dr = amt(r[cDr]), cr = amt(r[cCr]);
    if (dr || cr) {
      cur.legs.push({ ledger: name, debit: dr, credit: cr });
      if (aside) out.setAside[aside].amount += dr;
    } else if (!date) cur.narration = `${cur.narration} ${name}`.trim();
  });
  for (const k of Object.keys(out.setAside) as SetAside[]) out.setAside[k].amount = Math.round(out.setAside[k].amount * 100) / 100;
  return out;
}

/** The posting vouchers of a Day Book (Optional, Memorandum and Cancelled set aside). Use readDayBook when the counts matter. */
export function readDayBookVouchers(rows: string[][]): Voucher[] {
  return readDayBook(rows).vouchers;
}

/** A plain-words problem when too many vouchers could not be read to trust any figure from the file; null when the file is whole. */
export function dayBookProblem(r: DayBookRead, name = "The Day Book"): string | null {
  if (!r.unreadableDate) return null;
  const share = r.unreadableDate / Math.max(1, r.inFile);
  if (share < 0.02) return null;
  const edu = /educational/i.test(r.dateSample ?? "");
  return `${name} has ${r.inFile.toLocaleString("en-IN")} vouchers but only ${r.read.toLocaleString("en-IN")} could be read: ${r.unreadableDate.toLocaleString("en-IN")} have no readable date (the date column says "${r.dateSample ?? "nothing"}").${edu ? " This is how Tally prints a file exported in Educational mode, where most dates are hidden." : ""} Nothing is calculated from it, because cash, sales and GST would all be wrong. Export the Day Book again from a licensed Tally (or with full dates) and upload it.`;
}

/**
 * What a Tally export is: a Day Book (every voucher, with all its legs) or one ledger account's extract (one line per entry, one leg
 * each). They share a layout, so a bank ledger read as a Day Book counts its entries a second time. The title rows say which it is; with
 * no title, an export whose vouchers almost all have a single leg is a ledger.
 */
export function booksExportKind(rows: string[][], vouchers: Voucher[] = readDayBookVouchers(rows)): "day_book" | "ledger" | "unknown" {
  const head = rows.findIndex((r) => r.some((c) => /^particulars$/i.test(String(c).trim())) && r.some((c) => /vch\s*type/i.test(String(c))));
  const title = rows.slice(0, Math.max(0, head)).flat().map((c) => String(c)).join(" ");
  if (/\bday\s?book\b/i.test(title)) return "day_book";
  if (/\bledger\s+account\b/i.test(title)) return "ledger";
  if (!vouchers.length) return "unknown";
  const single = vouchers.filter((v) => v.legs.length <= 1).length;
  return single / vouchers.length >= 0.9 ? "ledger" : "unknown";
}

/** One voucher is one date, type, number and total, however many files carry it. The version with the most legs wins. */
export function voucherIdentity(v: Voucher): string {
  const total = Math.round(v.legs.reduce((n, l) => n + l.debit, 0) * 100);
  return `${v.date}|${v.type.toLowerCase()}|${v.no}|${total}`;
}
