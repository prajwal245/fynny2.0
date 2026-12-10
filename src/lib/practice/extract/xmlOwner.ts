/**
 * Whose file is this XML? A Tally export names the company it came from; an ISO 20022 bank statement (camt.053) names the account
 * holder. Both are compared with the client the file was uploaded under, so another company's file is held, not filed.
 */
import { parseDate, round2, type ExtractedRow } from "../core";
import { childText, findAll, parseXml, type XmlNode } from "./xml";

export const isCamt053 = (xml: string) => /<(?:\w+:)?BkToCstmrStmt\b/.test(xml.slice(0, 20000));

/** The company a Tally export was made from, or null when the file does not say. */
export function tallyCompanyName(xml: string): string | null {
  const m = /<SVCURRENTCOMPANY>\s*([^<]{2,120}?)\s*<\/SVCURRENTCOMPANY>/i.exec(xml) ?? /<COMPANYNAME>\s*([^<]{2,120}?)\s*<\/COMPANYNAME>/i.exec(xml);
  return m ? m[1]!.replace(/&amp;/g, "&").trim() : null;
}

const deep = (n: XmlNode, path: string[]): XmlNode | null => {
  let cur: XmlNode | null = n;
  for (const p of path) cur = cur?.children.find((c) => c.name.replace(/^\w+:/, "").toUpperCase() === p.toUpperCase()) ?? null;
  return cur;
};
const text = (n: XmlNode | null) => (n?.text ?? "").trim();

export interface Camt053 { holder: string | null; account: string | null; rows: ExtractedRow[]; opening: number | null; closing: number | null }

/** A camt.053 statement: holder, account, opening and closing balance, and every entry with its date, amount and direction. */
export function readCamt053(xml: string): Camt053 {
  const doc = parseXml(xml);
  const stmt = findAll(doc, "Stmt")[0] ?? null;
  const holder = text(deep(stmt ?? doc, ["Acct", "Ownr", "Nm"])) || null;
  const account = text(deep(stmt ?? doc, ["Acct", "Id", "IBAN"])) || text(deep(stmt ?? doc, ["Acct", "Id", "Othr", "Id"])) || null;
  const signedBal = (n: XmlNode) => { const a = Number(text(deep(n, ["Amt"])).replace(/,/g, "")); return Number.isFinite(a) ? (text(deep(n, ["CdtDbtInd"])) === "DBIT" ? -a : a) : null; };
  let opening: number | null = null, closing: number | null = null;
  for (const b of findAll(doc, "Bal")) {
    const code = text(deep(b, ["Tp", "CdOrPrtry", "Cd"]));
    if (code === "OPBD" || code === "PRCD") opening = signedBal(b);
    if (code === "CLBD") closing = signedBal(b);
  }
  const rows: ExtractedRow[] = [];
  let running = opening;
  findAll(doc, "Ntry").forEach((e, i) => {
    const amount = Number(text(deep(e, ["Amt"])).replace(/,/g, ""));
    const dir = text(deep(e, ["CdtDbtInd"])) === "DBIT" ? "out" : "in";
    const date = parseDate(text(deep(e, ["BookgDt", "Dt"])) || text(deep(e, ["BookgDt", "DtTm"])).slice(0, 10) || text(deep(e, ["ValDt", "Dt"])));
    const desc = [childText(e, "AddtlNtryInf"), ...findAll(e, "Ustrd").map((u) => u.text.trim()), ...findAll(e, "Nm").map((u) => u.text.trim())].filter(Boolean).join(" ").slice(0, 300);
    const ref = findAll(e, "EndToEndId")[0]?.text.trim() || findAll(e, "AcctSvcrRef")[0]?.text.trim() || null;
    if (running !== null && Number.isFinite(amount)) running = round2(running + (dir === "in" ? amount : -amount));
    rows.push({ row_index: i + 1, raw_text: desc, date, amount: Number.isFinite(amount) ? amount : null, direction: dir, description: desc || "Bank entry", counterparty: null, reference: ref, category: null, currency: text(deep(e, ["Amt"])) ? (findAll(e, "Amt")[0]?.attrs.Ccy ?? findAll(e, "Amt")[0]?.attrs.CCY ?? "INR") : "INR", balance: running, parse_confidence: 0.98, parse_issues: [] });
  });
  return { holder, account, rows, opening, closing };
}

/** The company a Tally Excel or CSV export names on its first line ("Sree Ayyappa Sai Enterprises" above "Day Book"), or null when the sheet has no such title. */
export function titleCompany(text: string): string | null {
  const lines = text.split(/\r?\n/).map((l) => l.split(",")[0]!.trim()).filter(Boolean).slice(0, 6);
  if (lines.length < 2) return null;
  const first = lines[0]!;
  if (first.length < 3 || first.length > 120 || /^\d|day ?book|ledger|trial balance|date\b|particulars/i.test(first)) return null;
  return lines.slice(1, 5).some((l) => /\bday ?book\b|\bledger\b|trial balance|\bregister\b|journal|vouchers?\b/i.test(l)) ? first : null;
}
