/**
 * Year-end review checks that need more than one file to answer. Every check says one of three things: "findings" (a list, each row
 * with the reason), "clear" (it ran on its data and found nothing), or "blocked" (a file it needs is missing, and which one). A check
 * that cannot run is never shown as passed. Read-only: nothing here changes the books. A finding is a reason to look; the CA decides.
 */
import type { Voucher } from "./dayBook";
import { suggestLedgerMap, type Family } from "./ledgerMap";
import type { TbLedger, TrialBalance } from "./trialBalance";
import { KNOWN_GROUPS } from "./tallyTrialBalance";

import { rupees as inr } from "@/lib/format";
export type YearCheckStatus = "findings" | "clear" | "blocked";
export interface YearRow { ref: string; detail: string; amount?: number; date?: string; /** Running total of the difference, for month-by-month checks. */ cumulative?: number; /** The books figure and the return figure behind a difference. */ books?: number; other?: number }
export interface YearCheck {
  id: "sales_vs_gstr1" | "rcm" | "ais_vs_books" | "chart_of_accounts" | "opened_closed" | "unchanged_balances" | "closed_by_journal";
  label: string;
  status: YearCheckStatus;
  /** What is missing when blocked. */
  needs: string[];
  summary: string;
  rows: YearRow[];
  /** The files the figures came from, so every number can be traced. */
  sources?: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

const ym = (d: string) => d.slice(0, 7);
const TOL = 1;

const blocked = (id: YearCheck["id"], label: string, needs: string[]): YearCheck => ({ id, label, status: "blocked", needs, summary: `Not checked – waiting for ${needs.join(" and ")}.`, rows: [] });
const done = (id: YearCheck["id"], label: string, rows: YearRow[], clear: string, found: string): YearCheck => ({ id, label, status: rows.length ? "findings" : "clear", needs: [], summary: rows.length ? found : clear, rows });

function familyOf(vouchers: Voucher[], extra: { name: string; group?: string | null }[] = []): Map<string, Family> {
  const names = new Map<string, string | null>();
  for (const e of extra) names.set(e.name, e.group ?? null);
  for (const v of vouchers) for (const l of v.legs) if (!names.has(l.ledger)) names.set(l.ledger, null);
  return new Map(suggestLedgerMap([...names].map(([name, group]) => ({ name, group }))).map((m) => [m.ledger, m.family]));
}

/* ── 1. Sales books against GSTR-1 ─────────────────────── */

export interface Gstr1Month { month: string; taxable: number; tax: number }

/** Sales in the books (credit less debit on sales ledgers) and output tax, month by month, against what GSTR-1 reported. */
/** "2025-10" as "Oct 2025": a return period is a month, never a day. */
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthName = (ym: string): string => { const m = /^(\d{4})-(\d{2})/.exec(ym); return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}` : ym; };
const TAX_HEAD = /\b(c|s|i|u)gst\b/i;
const NOT_TAXABLE = /tcs|tds|round|discount|advance/i;
const isSalesVoucher = (t: string) => /^(sales?|sale)\b/i.test(t.trim()) && !/order|return/i.test(t);

export function salesVsGstr1(vouchers: Voucher[], gstr1: Gstr1Month[] | null, ledgers: { name: string; group?: string | null }[] = []): YearCheck {
  const label = "Sales books against GSTR-1";
  if (!vouchers.length) return blocked("sales_vs_gstr1", label, ["the Day Book"]);
  if (!gstr1?.length) return blocked("sales_vs_gstr1", label, ["the GSTR-1 report (Excel from the GST portal)"]);
  const fam = familyOf(vouchers, ledgers);
  const books = new Map<string, { taxable: number; tax: number; charges: number }>();
  const chargeLedgers = new Set<string>();
  for (const v of vouchers) {
    const sales = isSalesVoucher(v.type);
    for (const l of v.legs) {
      const f = fam.get(l.ledger);
      const m = books.get(ym(v.date)) ?? { taxable: 0, tax: 0, charges: 0 };
      if (f === "sales") m.taxable += l.credit - l.debit;
      else if (f === "output_tax") m.tax += l.credit - l.debit;
      // A tax ledger named only by its head and rate ("CGST @9%") is output tax when it is credited in a sales voucher: the voucher says which way it runs.
      else if (sales && TAX_HEAD.test(l.ledger) && f !== "input_tax" && f !== "input_tax_carry_forward" && f !== "rcm_input" && f !== "rcm_liability" && !NOT_TAXABLE.test(l.ledger)) m.tax += l.credit - l.debit;
      // AUDIT RULE: in a sales voucher every credit that is not tax, TCS/TDS, an advance or round-off is part of the value of the supply and is reported in
      // GSTR-1 (goods, loading, freight, transport, packing, installation, anything else billed on the invoice). The rule is the test; no list of charge names.
      else if (sales && f !== "round_off" && !NOT_TAXABLE.test(l.ledger) && l.credit > l.debit) { m.taxable += l.credit - l.debit; m.charges += l.credit - l.debit; chargeLedgers.add(l.ledger); }
      else continue;
      books.set(ym(v.date), m);
    }
  }
  // Output tax cannot be compared only when no tax ledger was credited in a sales voucher at all.
  const booksTax = [...books.values()].reduce((n, m) => n + m.tax, 0);
  const returnTax = gstr1.reduce((n, g) => n + g.tax, 0);
  const compareTax = returnTax > 0 && booksTax > returnTax * 0.05;
  const months = [...new Set([...books.keys(), ...gstr1.map((g) => g.month)])].sort();
  // A month the books sold in but the GSTR-1 file has no figure for is a month the file does not cover, not a difference.
  const notInFile = months.filter((m) => (books.get(m)?.taxable ?? 0) > TOL && !((gstr1.find((x) => x.month === m)?.taxable ?? 0) > TOL));
  const rows: YearRow[] = [];
  let cum = 0, anyDiff = false, yb = 0, yg = 0;
  for (const m of months) {
    const b = books.get(m) ?? { taxable: 0, tax: 0, charges: 0 };
    const g = gstr1.find((x) => x.month === m) ?? { month: m, taxable: 0, tax: 0 };
    if (notInFile.includes(m)) {
      rows.push({ ref: m, books: r2(b.taxable), other: 0, amount: 0, cumulative: cum, detail: `Books ${inr(b.taxable)}. This GSTR-1 file has no figure for ${m}, so the month is not compared.` });
      continue;
    }
    const dT = r2(b.taxable - g.taxable), dX = compareTax ? r2(b.tax - g.tax) : 0;
    cum = r2(cum + dT); yb += b.taxable; yg += g.taxable;
    if (Math.abs(dT) > TOL || Math.abs(dX) > TOL) anyDiff = true;
    rows.push({ ref: m, books: r2(b.taxable), other: r2(g.taxable), amount: dT, cumulative: cum, detail: `Books ${inr(b.taxable)}${b.charges ? ` (including ${inr(b.charges)} of loading, freight and other charges billed in the sales vouchers)` : ""}, GSTR-1 ${inr(g.taxable)}: ${Math.abs(dT) <= TOL ? "agree" : `${dT > 0 ? "books higher by" : "GSTR-1 higher by"} ${inr(Math.abs(dT))}`}. Running difference ${inr(cum)}.${compareTax && Math.abs(dX) > TOL ? ` Output tax differs by ${inr(dX)}.` : ""}` });
  }
  const compared = months.length - notInFile.length;
  rows.push({ ref: "Year", books: r2(yb), other: r2(yg), amount: r2(yb - yg), cumulative: cum, detail: `Net position for the ${compared} month${compared === 1 ? "" : "s"} compared: books ${inr(yb)}, GSTR-1 ${inr(yg)}, ${Math.abs(yb - yg) <= TOL ? "agree" : `${yb > yg ? "books higher by" : "GSTR-1 higher by"} ${inr(Math.abs(yb - yg))}`}. The CA signs off on this year view.` });
  const charged = [...chargeLedgers];
  const partial = notInFile.length ? ` The GSTR-1 file has figures for only ${months.length - notInFile.length} of ${months.length} months (not in it: ${notInFile.join(", ")}). The file is partial, so those months are not compared and the year is not concluded.` : "";
  const note = (compareTax ? "" : " Output tax is not compared: no tax ledger is credited in the sales vouchers, so the books' output tax could not be read.") + (charged.length ? ` Sales include other credits billed in the sales vouchers (${charged.slice(0, 4).join(", ")}).` : "");
  if (!anyDiff) return { id: "sales_vs_gstr1", label, status: notInFile.length ? "findings" : "clear", needs: [], summary: notInFile.length ? `No difference in the ${compared} months the file covers.${partial}${note}` : `Sales agree with GSTR-1 in all ${months.length} months.${note}`, rows: notInFile.length ? rows : [] };
  const off = rows.slice(0, -1).filter((r) => Math.abs(r.amount ?? 0) > TOL).length;
  return { id: "sales_vs_gstr1", label, status: "findings", needs: [], summary: `${off} of ${compared} compared months differ; those months net to ${inr(Math.abs(yb - yg))} (${yb > yg ? "books higher" : "GSTR-1 higher"}). A difference that reverses in a later month is timing: the running column shows it.${partial}${note}`, rows };
}

/* ── 2. Reverse charge ─────────────────────────────────── */

/** Every voucher on the reverse-charge ledgers, whether the liability was paid, and whether credit was taken before payment. */
/** Reverse-charge tax the client itself reported, month by month (GSTR-3B table 3.1(d)). It does not depend on how the books name their ledgers. */
export interface RcmReturn { month: string; tax: number }

export function rcmReview(vouchers: Voucher[], ledgers: { name: string; group?: string | null }[] = [], returns: RcmReturn[] | null = null): YearCheck {
  const label = "Reverse charge entries";
  if (!vouchers.length) return blocked("rcm", label, ["the Day Book"]);
  const fam = familyOf(vouchers, ledgers);
  const rows: YearRow[] = [];
  let liability = 0, paid = 0, input = 0, entries = 0;
  const liabByMonth = new Map<string, { liab: number; paid: number }>();
  for (const v of vouchers) {
    const liab = v.legs.filter((l) => fam.get(l.ledger) === "rcm_liability");
    const inp = v.legs.filter((l) => fam.get(l.ledger) === "rcm_input");
    if (!liab.length && !inp.length) continue;
    entries++;
    const cr = r2(liab.reduce((n, l) => n + l.credit, 0)), dr = r2(liab.reduce((n, l) => n + l.debit, 0)), taken = r2(inp.reduce((n, l) => n + l.debit, 0));
    liability += cr; paid += dr; input += taken;
    const m = liabByMonth.get(ym(v.date)) ?? { liab: 0, paid: 0 };
    m.liab += cr; m.paid += dr; liabByMonth.set(ym(v.date), m);
    const ref = `${v.type} ${v.no}`;
    if (taken > TOL && cr < TOL && dr < TOL) rows.push({ ref, date: v.date, amount: taken, detail: `Credit of ${inr(taken)} taken on reverse charge with no liability booked in the same voucher. Credit is available only after the tax is paid in cash.` });
    else if (cr > TOL && taken > TOL && Math.abs(cr - taken) > TOL) rows.push({ ref, date: v.date, amount: r2(cr - taken), detail: `Liability ${inr(cr)} and credit ${inr(taken)} differ by ${inr(cr - taken)}.` });
    else if (cr > TOL && taken < TOL) rows.push({ ref, date: v.date, amount: cr, detail: `Reverse-charge liability of ${inr(cr)} booked with no matching credit entry. Right if the supply is not eligible for credit; otherwise the credit is unclaimed.` });
  }
  // The return is the second witness: what the client reported as reverse charge, whatever the books call their ledgers.
  const reported = (returns ?? []).filter((r) => r.tax > TOL);
  if (!entries && !reported.length) return { id: "rcm", label, status: "clear", needs: [], summary: `No entry on a reverse-charge ledger in the Day Book${returns ? " and none reported in GSTR-3B 3.1(d)" : ""}. Which supplies are on reverse charge is for the client to confirm; nothing is assumed.`, rows: [] };
  for (const r of reported) {
    const b = liabByMonth.get(r.month);
    const booked = b ? b.liab : 0;
    if (Math.abs(booked - r.tax) > TOL) rows.push({ ref: monthName(r.month), books: r2(booked), other: r2(r.tax), amount: r2(booked - r.tax), detail: `GSTR-3B 3.1(d) reports reverse-charge tax of ${inr(r.tax)}; the books show ${inr(booked)} on reverse-charge ledgers. ${booked === 0 ? "No entry is booked for it: check how the supplier was booked and whether the tax was paid." : "The difference is for the CA to explain."}` });
  }
  if (!entries) return done("rcm", label, rows, "", `The books have no reverse-charge entry, but GSTR-3B reports reverse-charge tax in ${reported.length} month${reported.length === 1 ? "" : "s"} (${inr(reported.reduce((n, r) => n + r.tax, 0))}). Which supplies these are is for the client to confirm; nothing is assumed.`);
  for (const [m, t] of [...liabByMonth].sort()) if (t.liab - t.paid > TOL && m !== [...liabByMonth.keys()].sort().at(-1)) rows.push({ ref: m, date: `${m}-01`, amount: r2(t.liab - t.paid), detail: `Reverse-charge liability of ${inr(t.liab)} in ${m} with ${inr(t.paid)} paid in the month: ${inr(t.liab - t.paid)} still to be paid or carried to the next month.` });
  const d = done("rcm", label, rows, `${entries} reverse-charge vouchers: liability ${inr(liability)}, paid ${inr(paid)}, credit taken ${inr(input)}. Nothing out of line.`, `${entries} reverse-charge vouchers (liability ${inr(liability)}, paid ${inr(paid)}, credit taken ${inr(input)}). ${rows.length} to look at.`);
  return d;
}

/* ── 3. AIS against books ──────────────────────────────── */

export interface AisLine { category: string; source: string; amount: number }
export interface Ais { fy: string | null; lines: AisLine[]; notes: string[] }

/** Reads the text of an AIS download: each information line is a category, the reporting source and the amount. Tolerant of layout; a scanned PDF has no text and is reported as such. */
export function readAis(text: string): Ais {
  const out: Ais = { fy: /(?:Financial Year|F\.?Y\.?)\s*[:\-]?\s*(20\d{2}\s*-\s*\d{2})/i.exec(text)?.[1]?.replace(/\s/g, "") ?? null, lines: [], notes: [] };
  if (!text.trim()) { out.notes.push("This AIS is a scanned image with no text. Upload the AIS JSON or CSV from the income-tax portal, or let OCR read it."); return out; }
  let cat = "";
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l) continue;
    const head = /^(TDS\/TCS Information|SFT Information|Taxes Paid|Demand and Refund|Other Information|GST (?:turnover|Information)|Information relating to GST)/i.exec(l);
    if (head) { cat = /gst/i.test(head[1]!) ? "GST turnover" : /tds|tcs/i.test(head[1]!) ? "TDS/TCS" : /sft/i.test(head[1]!) ? "SFT" : head[1]!; continue; }
    const m = /^(?:\d+\s+)?(.+?)\s{2,}(-?[\d,]+(?:\.\d+)?)\s*$/.exec(l);
    if (m && cat && !/^(total|sr\.?\s*no)/i.test(m[1]!)) out.lines.push({ category: cat, source: m[1]!.trim(), amount: Number(m[2]!.replace(/,/g, "")) });
  }
  if (!out.lines.length) out.notes.push("No information lines were found in this AIS text.");
  return out;
}

/** AIS turnover and TDS against the books, and every SFT or other item the books should explain. */
export function aisVsBooks(vouchers: Voucher[], ais: Ais | null, tdsInBooks: number | null, ledgers: { name: string; group?: string | null }[] = []): YearCheck {
  const label = "AIS against books";
  if (!ais) return blocked("ais_vs_books", label, ["the AIS (JSON, CSV or text PDF from the income-tax portal)"]);
  if (!ais.lines.length) return { id: "ais_vs_books", label, status: "blocked", needs: ["a readable AIS"], summary: ais.notes[0] ?? "The AIS could not be read.", rows: [] };
  if (!vouchers.length) return blocked("ais_vs_books", label, ["the Day Book"]);
  const fam = familyOf(vouchers, ledgers);
  const sales = r2(vouchers.reduce((n, v) => n + v.legs.reduce((s, l) => s + (fam.get(l.ledger) === "sales" ? l.credit - l.debit : 0), 0), 0));
  const rows: YearRow[] = [];
  const aisTurnover = r2(ais.lines.filter((x) => x.category === "GST turnover").reduce((n, x) => n + x.amount, 0));
  if (aisTurnover > 0 && Math.abs(aisTurnover - sales) > Math.max(TOL, aisTurnover * 0.005)) rows.push({ ref: "Turnover", amount: r2(sales - aisTurnover), detail: `GST turnover in AIS ${inr(aisTurnover)}; sales in the books ${inr(sales)}; difference ${inr(sales - aisTurnover)}.` });
  const aisTds = r2(ais.lines.filter((x) => x.category === "TDS/TCS").reduce((n, x) => n + x.amount, 0));
  if (aisTds > 0 && tdsInBooks != null && Math.abs(aisTds - tdsInBooks) > TOL) rows.push({ ref: "TDS/TCS", amount: r2(tdsInBooks - aisTds), detail: `AIS shows TDS/TCS information of ${inr(aisTds)}; TDS receivable in the books ${inr(tdsInBooks)}. AIS lists the amount paid or credited, so a difference needs the 26AS to settle.` });
  for (const x of ais.lines.filter((x) => x.category === "SFT" || x.category === "Other Information")) rows.push({ ref: x.category, amount: x.amount, detail: `${x.source}: ${inr(x.amount)}. The books should show where this went; the CA asks the client if they do not.` });
  return done("ais_vs_books", label, rows, "AIS turnover and TDS agree with the books.", `${rows.length} item${rows.length === 1 ? "" : "s"} in the AIS to match to the books.`);
}

/* ── 4. Chart of accounts and entity type ──────────────── */

export type Entity = "company" | "llp" | "partnership" | "proprietorship" | "trust" | "unknown";
const ENTITY_WORDS: [Entity, RegExp][] = [
  ["company", /share capital|equity share|securities premium|director'?s? (loan|remuneration)/i],
  ["partnership", /partner'?s?'? (capital|current)|capital.*partner|partner'?s? (salary|interest)|interest to partner/i],
  ["proprietorship", /proprietor|owner'?s? capital|drawings?\b/i],
];

function classifyEntity(t: string): Entity {
  const x = t.toLowerCase();
  if (/\bllp\b|limited liability partnership/.test(x)) return "llp";
  if (/propriet|sole\s*prop|individual/.test(x)) return "proprietorship";
  if (/partnership|\bfirm\b/.test(x)) return "partnership";
  if (/pvt|private limited|\blimited\b|\bltd\b|company|\bopc\b/.test(x)) return "company";
  if (/trust|society|association/.test(x)) return "trust";
  return "unknown";
}

/** The entity type as the practice recorded it (sub-type first, then type); the client's name only when the record says nothing usable. */
export function entityFromName(clientName: string | null | undefined, declared?: string | null, subtype?: string | null): Entity {
  for (const t of [subtype, declared]) {
    const e = classifyEntity(String(t ?? ""));
    if (e !== "unknown") return e;
  }
  const n = String(clientName ?? "");
  if (/& co\b|and co\b/i.test(n) && classifyEntity(n) === "unknown") return "partnership";
  return classifyEntity(n);
}

/** Ledger names against the entity type: capital ledgers that do not belong to it, ones that should exist and do not, duplicates and unmapped ledgers. */
export function chartReview(allLedgers: { name: string; group?: string | null }[], entity: Entity, complete = true): YearCheck {
  const label = "Chart of accounts and entity type";
  // A customer or supplier called "X Pvt Ltd" says nothing about the client's own constitution: judge capital only from ledgers that are not parties.
  const PARTY_GROUP = /sundry|debtor|creditor|customer|supplier|vendor/i;
  const ledgers = allLedgers.filter((l) => !PARTY_GROUP.test(l.group ?? ""));
  if (!allLedgers.length) return blocked("chart_of_accounts", label, ["the Day Book or the Trial Balance"]);
  if (!ledgers.length) return blocked("chart_of_accounts", label, ["the Day Book or the Trial Balance"]);
  const rows: YearRow[] = [];
  const has = (re: RegExp) => ledgers.some((l) => re.test(l.name) || re.test(l.group ?? ""));
  if (entity === "unknown") rows.push({ ref: "Entity type", detail: "The client's constitution is not recorded, so the capital ledgers cannot be judged against it. Set it on the client." });
  else {
    const shown = ENTITY_WORDS.filter(([, re]) => has(re)).map(([e]) => e);
    const wrong = shown.filter((e) => e !== entity && !(entity === "llp" && e === "partnership"));
    for (const w of wrong) rows.push({ ref: "Capital ledgers", detail: `The chart has ${w} ledgers (${ledgers.filter((l) => ENTITY_WORDS.find(([e]) => e === w)![1].test(l.name)).slice(0, 3).map((l) => l.name).join(", ")}) but the client is a ${entity}.` });
    // A ledger list taken from the Day Book holds only accounts that moved this year, so "should exist" cannot be judged from it.
    if (complete && entity === "company" && !has(/share capital|equity share|capital account/i)) rows.push({ ref: "Share capital", detail: "A company, but no share capital ledger. Capital may sit in a loan or director ledger." });
    if (complete && entity === "company" && !has(/reserves?|surplus|profit (and|&) loss/i)) rows.push({ ref: "Reserves", detail: "A company, but no reserves and surplus or profit and loss ledger." });
    if (complete && (entity === "partnership" || entity === "llp") && !has(/partner/i)) rows.push({ ref: "Partners", detail: `A ${entity}, but no partner capital or current account ledger.` });
    if (complete && entity === "proprietorship" && !has(/capital|proprietor|owner/i)) rows.push({ ref: "Capital", detail: "A proprietorship, but no capital account." });
  }
  const dupes = new Map<string, string[]>();
  for (const l of ledgers) { const k = l.name.toLowerCase().replace(/[^a-z0-9]/g, ""); dupes.set(k, [...(dupes.get(k) ?? []), l.name]); }
  for (const [, names] of dupes) if (names.length > 1) rows.push({ ref: names[0]!, detail: `Same ledger spelled ${names.length} ways: ${names.join(" / ")}.` });
  if (has(/suspense|difference in opening/i)) rows.push({ ref: "Suspense", detail: `There is a suspense or opening-difference ledger (${ledgers.filter((l) => /suspense|difference in opening/i.test(l.name)).map((l) => l.name).join(", ")}). It should be nil at year end.` });
  return done("chart_of_accounts", label, rows, `The ${complete ? "chart" : "ledgers that moved this year"} fit a ${entity}.${complete ? "" : " Add the Trial Balance to judge the full chart."}`, `${rows.length} point${rows.length === 1 ? "" : "s"} in the chart of accounts to look at.`);
}

/* ── 5, 6, 7. Trial balance movement checks ────────────── */

interface Touch { first: string; last: string; lastType: string; lastNo: string; count: number }
function touches(vouchers: Voucher[]): Map<string, Touch> {
  const t = new Map<string, Touch>();
  for (const v of vouchers) for (const l of v.legs) {
    const c = t.get(l.ledger);
    if (!c) t.set(l.ledger, { first: v.date, last: v.date, lastType: v.type, lastNo: v.no, count: 1 });
    else { c.count++; if (v.date >= c.last) { c.last = v.date; c.lastType = v.type; c.lastNo = v.no; } if (v.date < c.first) c.first = v.date; }
  }
  return t;
}
const NEED_TB = ["the Trial Balance (Tally Excel)"];

/** Ledgers with no opening balance and a closing one (opened), or the reverse (closed) in the year. */
export function openedClosed(tb: TrialBalance | null, vouchers: Voucher[]): YearCheck {
  const label = "Accounts opened or closed in the year";
  if (!tb?.ledgers.length) return blocked("opened_closed", label, NEED_TB);
  const t = touches(vouchers);
  const rows: YearRow[] = [];
  for (const l of tb.ledgers) {
    if (Math.abs(l.opening) < TOL && Math.abs(l.closing) >= TOL) rows.push({ ref: l.name, amount: l.closing, date: t.get(l.name)?.first, detail: `Opened in the year: nil at the start, ${inr(l.closing)} ${l.closing > 0 ? "Dr" : "Cr"} at the end${t.get(l.name) ? `, first entry ${t.get(l.name)!.first}` : ""} (${l.group}).` });
    else if (Math.abs(l.opening) >= TOL && Math.abs(l.closing) < TOL) rows.push({ ref: l.name, amount: l.opening, date: t.get(l.name)?.last, detail: `Closed in the year: ${inr(l.opening)} ${l.opening > 0 ? "Dr" : "Cr"} at the start, nil at the end${t.get(l.name) ? `, last entry ${t.get(l.name)!.last}` : ""} (${l.group}).` });
  }
  return done("opened_closed", label, rows, "No ledger was opened or closed in the year.", `${rows.filter((r) => /^Opened/.test(r.detail)).length} opened and ${rows.filter((r) => /^Closed/.test(r.detail)).length} closed. Each is a reason to ask what it was for.`);
}

/** Balances that sit at the same figure from the first day to the last, with no entry in the year. */
export function unchangedBalances(tb: TrialBalance | null, vouchers: Voucher[]): YearCheck {
  const label = "Balances carried with no change";
  if (!tb?.ledgers.length) return blocked("unchanged_balances", label, NEED_TB);
  if (!vouchers.length) return blocked("unchanged_balances", label, ["the Day Book"]);
  const t = touches(vouchers);
  const rows = tb.ledgers
    .filter((l) => Math.abs(l.opening) >= TOL && Math.abs(l.closing - l.opening) < TOL && !t.has(l.name) && Math.abs(l.movementDr) < TOL && Math.abs(l.movementCr) < TOL)
    .sort((a, b) => Math.abs(b.closing) - Math.abs(a.closing))
    .map((l) => ({ ref: l.name, amount: l.closing, detail: `${inr(l.closing)} ${l.closing > 0 ? "Dr" : "Cr"} (${l.group}) unchanged all year, no entry. Old debtors, creditors, advances and deposits sit here; the CA asks if each is still due.` }));
  return done("unchanged_balances", label, rows, "Every balance moved in the year.", `${rows.length} balances did not move in the year, ${inr(rows.reduce((n, r) => n + Math.abs(r.amount ?? 0), 0))} in all.`);
}

/** Ledgers that stand at nil with a Journal as their last entry: closed by transfer, not by payment or receipt. */
export function closedByJournal(tb: TrialBalance | null, vouchers: Voucher[]): YearCheck {
  const label = "Accounts closed by journal";
  if (!tb?.ledgers.length) return blocked("closed_by_journal", label, NEED_TB);
  if (!vouchers.length) return blocked("closed_by_journal", label, ["the Day Book"]);
  const t = touches(vouchers);
  const rows: YearRow[] = [];
  for (const l of tb.ledgers) {
    const c = t.get(l.name);
    if (!c || Math.abs(l.closing) >= TOL || Math.abs(l.opening) + l.movementDr + l.movementCr < TOL) continue;
    if (!/journal/i.test(c.lastType)) continue;
    const size = Math.max(Math.abs(l.opening), l.movementDr, l.movementCr);
    rows.push({ ref: l.name, amount: r2(size), date: c.last, detail: `Nil at year end, last entry a Journal (${c.lastNo}) on ${c.last}. Largest figure on the account ${inr(size)} (${l.group}). Check where the balance was moved to and why.` });
  }
  rows.sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0));
  return done("closed_by_journal", label, rows, "No ledger was cleared by a journal.", `${rows.length} ledgers were cleared by a journal entry.`);
}

/* ── all of them ───────────────────────────────────────── */

export interface YearInputs {
  vouchers: Voucher[];
  tb: TrialBalance | null;
  ledgers: { name: string; group?: string | null }[];
  gstr1: Gstr1Month[] | null;
  ais: Ais | null;
  tdsInBooks: number | null;
  entity: Entity;
  /** GSTR-3B 3.1(d) by month, when the 3B annual report is on file. */
  rcmReturns?: RcmReturn[] | null;
}

export function runYearChecks(i: YearInputs): YearCheck[] {
  return [
    salesVsGstr1(i.vouchers, i.gstr1, i.ledgers),
    rcmReview(i.vouchers, i.ledgers, i.rcmReturns ?? null),
    aisVsBooks(i.vouchers, i.ais, i.tdsInBooks, i.ledgers),
    chartReview(i.ledgers, i.entity, i.tb != null),
    openedClosed(i.tb, i.vouchers),
    unchangedBalances(i.tb, i.vouchers),
    closedByJournal(i.tb, i.vouchers),
  ];
}

/* ── The Day Book against the Trial Balance ────────────── */

export interface TieRow { ledger: string; books: number; tb: number; diff: number }
export interface DayBookTie {
  compared: number; agree: number; differ: TieRow[]; cash: { books: number; tb: number } | null; sales: { books: number; tb: number } | null;
  /** Trial Balance lines that are a group or a stock figure, not a ledger of the Day Book: not compared, and named. */
  notLedgers?: string[];
  /** The Trial Balance is group-level: nothing is compared ledger by ledger. */
  groupLevel?: boolean;
}
/** A collapsed group (Plant and Machinery shown as one line) or a stock figure: the Trial Balance's line is a total or a closing adjustment, not a ledger the vouchers move. */
const NOT_A_LEDGER = /^(plant\s*(&|and)\s*machiner(y|ies)|furniture(\s*(&|and)\s*fixtures?)?|computers?|vehicles?|land(\s*(&|and)\s*buildings?)?|buildings?|fixed assets|closing stock|opening stock|stock[- ]in[- ](hand|trade)|stock)$/i;

/**
 * Does the Day Book hold what the Trial Balance says? Per ledger, the year's net movement in the vouchers against the Trial Balance's.
 * This is the proof that every voucher was read and counted once: an Optional voucher counted, a voucher dropped or a file read twice all
 * show up as ledgers that differ, with cash and sales broken out because those are the figures a reviewer checks first.
 */
export function dayBookAgainstTrialBalance(vouchers: Voucher[], tb: TrialBalance): DayBookTie {
  if (tb.groupLevel) return { compared: 0, agree: 0, differ: [], cash: null, sales: null, groupLevel: true };
  const net = new Map<string, number>();
  for (const v of vouchers) for (const l of v.legs) net.set(l.ledger, (net.get(l.ledger) ?? 0) + l.debit - l.credit);
  const differ: TieRow[] = [];
  let agree = 0;
  const key = (n: string) => n.trim().toLowerCase();
  const byName = new Map([...net].map(([k, v]) => [key(k), v]));
  const notLedgers: string[] = [];
  for (const l of tb.ledgers) {
    if (!byName.has(key(l.name)) && (NOT_A_LEDGER.test(l.name.trim()) || KNOWN_GROUPS.has(key(l.name)))) { notLedgers.push(l.name); continue; }
    const books = r2(byName.get(key(l.name)) ?? 0);
    const t = r2(l.movementDr - l.movementCr);
    if (Math.abs(books - t) <= TOL) agree++; else differ.push({ ledger: l.name, books, tb: t, diff: r2(books - t) });
  }
  const sumFor = (re: RegExp, pick: (l: TbLedger) => number, mine: (n: string) => number) => {
    const ls = tb.ledgers.filter((l) => re.test(l.primary) || re.test(l.group));
    return ls.length ? { books: r2(ls.reduce((n, l) => n + mine(l.name), 0)), tb: r2(ls.reduce((n, l) => n + pick(l), 0)) } : null;
  };
  const mine = (n: string) => r2(byName.get(key(n)) ?? 0);
  return {
    compared: tb.ledgers.length - notLedgers.length, agree, notLedgers, differ: differ.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)),
    cash: sumFor(/^cash-in-hand$/i, (l) => l.movementDr - l.movementCr, mine),
    sales: sumFor(/^sales accounts$/i, (l) => l.movementDr - l.movementCr, mine),
  };
}
