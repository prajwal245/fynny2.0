#!/usr/bin/env node
/**
 * FynHelp Connector for TallyPrime (version 1.8.0)
 *
 * Runs on the PC where TallyPrime is open. It asks Tally (on this PC) for each linked company's
 * Day Book and sends it to FynHelp over HTTPS. It only makes outbound connections, never opens a
 * port to the internet. It reads from Tally. It writes into Tally ONLY lines your team approved in FynHelp,
 * and only if you set "allowWrite": true in fynhelp-connector.json (off by default).
 *
 * SET UP (about 5 minutes)
 *  1. TallyPrime: F1 (Help) -> Settings -> Connectivity -> Client/Server configuration.
 *     Set "TallyPrime acts as" to Both, port 9000. Keep the company you want open in Tally.
 *  2. Install Node.js 18 or later (https://nodejs.org), then save this file in a folder, for example
 *     C:\FynHelp\fynhelp-tally-connector.mjs
 *  3. In FynHelp: Settings -> TallyPrime -> Add connector. Copy the token it shows.
 *  4. In the same folder create fynhelp-connector.json:
 *       { "token": "fyn_tc_..." }
 *     Optional keys: "server" (default https://www.fynhelp.com), "tallyUrl" (default
 *     http://localhost:9000), "checkMinutes" (default 2), "allowWrite" (default false).
 *     Easier on Windows: run fynhelp-connector-setup.cmd, paste the token, and it does steps 2 to 5 for you.
 *  5. Test:   node fynhelp-tally-connector.mjs --check
 *     Run it: node fynhelp-tally-connector.mjs
 *  6. In FynHelp, link each Tally company to a client (Settings -> TallyPrime). Months of books
 *     then arrive by themselves. To keep it running after a restart, add it to Windows Task
 *     Scheduler ("At log on", action: node with this file) or install it as a service with NSSM.
 *
 * PAIRING (no token to copy): in FynHelp, Settings -> TallyPrime -> Get a pairing code, then run
 *        node fynhelp-tally-connector.mjs --pair 7K2QM-X9HTD
 *      The connector exchanges the code for its token once and saves fynhelp-connector.json by itself. Run with no
 *      config at a terminal and it asks for the code.
 *
 * Flags: --check (test Tally and FynHelp, then exit)   --once (one round, then exit)
 *        --pair <code> (connect this PC with a pairing code)
 *        --config <file> (use another config file)
 */
import { readFileSync, existsSync, appendFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { hostname } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

export const VERSION = "1.8.0";
// 1.8.0: after FynHelp confirms a batch, reads the bank ledger's closing balance from Tally for that date so FynHelp can compare it with the
// statement. Read only: it never writes. Tally's balance sign is not trusted; only the amount is compared.
// 1.7.1: a month of Day Book above 1 MB is sent compressed (a busy month was refused as too big by the web host), and every month that failed to send
// is reported to FynHelp at the next check-in, so the Tally card shows it instead of "Waiting for the first sync".
// 1.7.0: reads each company's financial year and refuses an entry dated outside it; says where a failed write stopped (never sent, or sent
// with no answer) and looks the entry up by its id before FynHelp decides anything; reads Tally's whole reply, not only CREATED.

/* ── Tally XML helpers (pure; tested) ───────────────────────── */

/** Tally answers in UTF-8 or UTF-16 (with a BOM). */
export function decodeTally(buf) {
  const b = Buffer.from(buf);
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString("utf16le");
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.subarray(3).toString("utf8");
  return b.toString("utf8");
}

/** Tally can write characters XML forbids (for example &#4;). Remove them so FynHelp can read the file. */
export function sanitizeTallyXml(text) {
  return String(text)
    .replace(/&#(?:0*(?:[0-8]|11|12|1[4-9]|2[0-9]|30|31)|x0*(?:[0-8]|b|c|e|f|1[0-9a-f]));/gi, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unesc = (s) =>
  String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&");

export function companyListRequest() {
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>FynHelpCompanies</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT></STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="FynHelpCompanies" ISMODIFY="No"><TYPE>Company</TYPE><NATIVEMETHOD>Name</NATIVEMETHOD></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

/** First and last day of "YYYY-MM" as Tally dates (YYYYMMDD). */
export function monthRange(month) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) throw new Error(`Bad month ${month}`);
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return { from: `${m[1]}${m[2]}01`, to: `${m[1]}${m[2]}${String(last).padStart(2, "0")}` };
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "20261101" as Tally prints a date ("1-Nov-2026"), or unchanged ("ymd"). */
export function tallyDate(ymd, style = "dmy") {
  if (style === "ymd") return ymd;
  return `${Number(ymd.slice(6, 8))}-${MON[Number(ymd.slice(4, 6)) - 1]}-${ymd.slice(0, 4)}`;
}

/** Every day of a month as YYYYMMDD. */
export function daysOfMonth(month) {
  const { from, to } = monthRange(month);
  const out = [];
  for (let d = Number(from.slice(6)); d <= Number(to.slice(6)); d++) out.push(`${from.slice(0, 6)}${String(d).padStart(2, "0")}`);
  return out;
}

/** The distinct voucher dates (YYYYMMDD) in a Day Book reply. */
export function voucherDates(xml) {
  const out = new Set();
  for (const m of xml.matchAll(/<VOUCHER\b[\s\S]*?<DATE>\s*(\d{8})\s*<\/DATE>/gi)) out.add(m[1]);
  return [...out].sort();
}

/** The <VOUCHER> blocks of a reply, as written. */
export function voucherBlocks(xml) {
  return xml.match(/<VOUCHER\b[\s\S]*?<\/VOUCHER>/gi) ?? [];
}

/** One Day Book envelope from several replies, without the same voucher twice. */
export function mergeDayBooks(replies) {
  const seen = new Set();
  const blocks = [];
  for (const r of replies) for (const b of voucherBlocks(r)) if (!seen.has(b)) { seen.add(b); blocks.push(b); }
  return `<ENVELOPE><BODY><DATA><TALLYMESSAGE>${blocks.join("")}</TALLYMESSAGE></DATA></BODY></ENVELOPE>`;
}

/**
 * The ways of asking Tally for a month of vouchers, in the order tried. TallyPrime 7.2 was seen to IGNORE the period in a
 * Day Book request (it answered with the same few vouchers, all dated Tally's current date), while its Voucher Register honours it.
 */
export const PERIOD_ATTEMPTS = [
  { id: "Voucher Register", style: "dmy", typed: true },
  { id: "Voucher Register", style: "ymd", typed: false },
  { id: "Day Book", style: "dmy", typed: true },
  { id: "Day Book", style: "ymd", typed: false },
];

/** The voucher dates in a reply that fall outside the month (YYYYMMDD), or an empty list. */
export function datesOutsideMonth(xml, month) {
  const { from, to } = monthRange(month);
  return voucherDates(xml).filter((d) => d < from || d > to);
}

/**
 * A month of vouchers that is checked: every voucher date must fall inside the month, or the reply is refused and the next
 * way of asking is tried. If nothing works, this throws and NOTHING is sent for the month (a wrong month must never be filed).
 * A month in which every way of asking returns no vouchers at all is genuinely empty and is returned as such.
 */
export async function fetchDayBook(ask, company, month, onAttempt = () => {}) {
  const { from, to } = monthRange(month);
  const problems = [];
  let empty = null;
  let undated = null;
  let sawWrongDates = false;
  for (const a of PERIOD_ATTEMPTS) {
    const reply = await ask(dayBookRequest(company, month, a.style, undefined, a));
    const err = tallyError(reply);
    if (err) {
      problems.push(`${a.id}: Tally said "${err}"`);
      continue;
    }
    const dates = voucherDates(reply);
    if (!dates.length) {
      // Vouchers with no readable date cannot be checked against the month; no vouchers at all is an empty month.
      if (voucherBlocks(reply).length) undated ??= reply;
      else empty ??= reply;
      problems.push(`${a.id}: no dated vouchers`);
      continue;
    }
    if (dates.every((d) => d >= from && d <= to)) {
      onAttempt(a);
      return reply;
    }
    sawWrongDates = true;
    problems.push(`${a.id}: vouchers dated ${dates[0]} to ${dates[dates.length - 1]}, outside the month`);
  }
  if (!sawWrongDates && undated) return undated;
  if (!sawWrongDates && empty) return empty;
  throw new Error(`TallyPrime did not return the vouchers of ${month}. ${problems.join("; ")}. Nothing was sent for this month.`);
}

export function dayBookRequest(company, month, style = "dmy", onlyDay, how = { id: "Day Book", typed: false }) {
  const range = monthRange(month);
  const from = onlyDay ?? range.from;
  const to = onlyDay ?? range.to;
  const attr = how.typed ? ' TYPE="Date"' : "";
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Data</TYPE><ID>${how.id}</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT><SVCURRENTCOMPANY>${esc(company)}</SVCURRENTCOMPANY><SVFROMDATE${attr}>${tallyDate(from, style)}</SVFROMDATE><SVTODATE${attr}>${tallyDate(to, style)}</SVTODATE><EXPLODEFLAG>Yes</EXPLODEFLAG></STATICVARIABLES></DESC></BODY></ENVELOPE>`;
}

/**
 * Safety for writing. Before anything is sent to Tally, the entry FynHelp provided must be exactly ONE new voucher
 * (Receipt, Payment or Contra) for a company that is open and linked: never a ledger or other master, never a change or
 * a deletion, never several vouchers. Returns null when it is fine, otherwise why it is refused.
 */
export function refuseImport(xml, company, linked, period = null) {
  const x = String(xml);
  if (!linked.includes(company)) return `"${company}" is not a linked, open company.`;
  // Two shapes of the same request: TallyPrime's own "Import Data" form (1.4.0 and later) and the older "Import / Data / Vouchers" form.
  const modern = /<TALLYREQUEST>\s*Import Data\s*<\/TALLYREQUEST>/i.test(x) && /<REPORTNAME>\s*Vouchers\s*<\/REPORTNAME>/i.test(x);
  const legacy = /<TALLYREQUEST>\s*Import\s*<\/TALLYREQUEST>/i.test(x) && /<ID>\s*Vouchers\s*<\/ID>/i.test(x);
  if (!modern && !legacy) return "This is not a voucher import.";
  if (!new RegExp(`<SVCURRENTCOMPANY>${esc(company)}</SVCURRENTCOMPANY>`).test(x)) return "The entry names a different company.";
  const vouchers = x.match(/<VOUCHER[\s>]/gi) ?? [];
  if (vouchers.length !== 1) return `Expected exactly one voucher, found ${vouchers.length}.`;
  if (!/<VOUCHER\b[^>]*\bACTION="Create"/i.test(x)) return "A voucher may only be created, never changed.";
  if (/\bACTION="(Alter|Delete|Cancel|Remove)"/i.test(x) || /<(DELETE|CANCEL)\b/i.test(x)) return "Changing or deleting entries is not allowed.";
  if (/<(LEDGER|GROUP|STOCKITEM|STOCKGROUP|COSTCENTRE|COSTCATEGORY|VOUCHERTYPE|UNIT|GODOWN|CURRENCY|COMPANY|EMPLOYEE|PAYHEAD)[\s>]/i.test(x)) return "Creating ledgers or other masters is not allowed.";
  const type = /<VOUCHER\b[^>]*\bVCHTYPE="([^"]*)"/i.exec(x)?.[1] ?? "";
  if (!/^(Receipt|Payment|Contra)$/.test(type)) return `Voucher type "${type}" is not allowed.`;
  if (!/<VOUCHER\b[^>]*\bREMOTEID="[^"]+"/i.test(x)) return "The voucher has no id, so a resend could create a second one.";
  const unsound = voucherProblems(voucherBlocks(x)[0] ?? "");
  if (unsound.length) return `The voucher is not sound: ${unsound[0]}`;
  return outsidePeriod(x, period);
}

/**
 * Safety for creating a ledger. The request must be exactly ONE ledger, created and never altered or deleted, with a name and a
 * group, no opening balance, for a company that is open and linked, and nothing else in it. Returns null when it is fine.
 * Mirrors src/lib/practice/tallyLedgerCreate.ts.
 */
export function refuseLedgerImport(xml, company, linked) {
  const x = String(xml);
  if (!linked.includes(company)) return `"${company}" is not a linked, open company.`;
  if (!/<TALLYREQUEST>\s*Import Data\s*<\/TALLYREQUEST>/i.test(x) || !/<REPORTNAME>\s*All Masters\s*<\/REPORTNAME>/i.test(x)) return "This is not a masters import.";
  if (!new RegExp(`<SVCURRENTCOMPANY>${esc(company)}</SVCURRENTCOMPANY>`).test(x)) return "The request names a different company.";
  const ledgers = x.match(/<LEDGER[\s>]/gi) ?? [];
  if (ledgers.length !== 1) return `Expected exactly one ledger, found ${ledgers.length}.`;
  if (!/<LEDGER\b[^>]*\bACTION="Create"/i.test(x)) return "A ledger may only be created, never changed.";
  if (/\bACTION="(Alter|Delete|Cancel|Remove)"/i.test(x) || /<(DELETE|CANCEL)\b/i.test(x)) return "Changing or deleting is not allowed.";
  if (/<(VOUCHER|GROUP|STOCKITEM|STOCKGROUP|COSTCENTRE|VOUCHERTYPE|UNIT|GODOWN|CURRENCY|COMPANY|EMPLOYEE|PAYHEAD)[\s>]/i.test(x)) return "Only a ledger may be created.";
  if (/<OPENINGBALANCE\b/i.test(x)) return "An opening balance may not be set from FynHelp.";
  const attr = /<LEDGER\b[^>]*\bNAME="([^"]*)"/i.exec(x)?.[1] ?? "";
  const inner = /<NAME\.LIST>\s*<NAME>([^<]*)<\/NAME>/i.exec(x)?.[1] ?? "";
  if (!attr.trim()) return "The ledger has no name.";
  if (attr !== inner) return "The ledger name is not the same in both places.";
  if (!/<PARENT>\s*[^<\s][^<]*<\/PARENT>/i.test(x)) return "The ledger has no group.";
  // Never under a group that needs tax, bank or stock settings.
  const parent = unesc(/<PARENT>([^<]*)<\/PARENT>/i.exec(x)?.[1] ?? "").trim();
  if (/bank|cash|duties|tax|gst|tds|capital|stock|reserve|primary|branch|suspense|profit/i.test(parent)) return `Ledgers under "${parent}" must be created in Tally.`;
  return null;
}

/** The ledger name and group a creation request asks for. */
export function requestedLedger(xml) {
  const x = String(xml);
  return { name: unesc(/<LEDGER\b[^>]*\bNAME="([^"]*)"/i.exec(x)?.[1] ?? "").trim(), parent: unesc(/<PARENT>([^<]*)<\/PARENT>/i.exec(x)?.[1] ?? "").trim() };
}

/** Did Tally really keep the ledger? Reads the company's ledgers back and looks for this name under this group. */
export async function verifyLedgerCreated(ask, company, xml) {
  const want = requestedLedger(xml);
  let reply;
  try {
    reply = await ask(ledgerListRequest(company));
  } catch (e) {
    return { verified: false, note: `Could not read the ledgers back: ${e.message}` };
  }
  const err = tallyError(reply);
  if (err) return { verified: false, note: `Tally said "${err}" when asked to read the ledgers back.` };
  const found = parseLedgers(reply).find((l) => l.name.trim().toLowerCase() === want.name.toLowerCase());
  if (!found) return { verified: false, note: `"${want.name}" is not in the company's ledgers.` };
  if ((found.parent ?? "").trim().toLowerCase() !== want.parent.toLowerCase()) return { verified: false, note: `"${found.name}" is in Tally but under "${found.parent ?? "no group"}", not "${want.parent}".` };
  return { verified: true, note: `"${found.name}" is in Tally under ${found.parent}.` };
}

/* ── is a voucher sound, and did Tally really keep it? (pure; tested against real Tally exports) ── */

const tagText = (block, tag) => {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(block);
  return m ? unesc(m[1]).trim() : "";
};

const entryBlocks = (block) => [...block.matchAll(/<(ALLLEDGERENTRIES|LEDGERENTRIES)\.LIST\b[^>]*>([\s\S]*?)<\/\1\.LIST>/gi)].map((m) => m[2]);

/**
 * Problems in a voucher: a valid date, at least two entries, each with a ledger and a non-zero amount of at most two decimals whose
 * sign agrees with ISDEEMEDPOSITIVE (Yes = debit = negative), a debit and a credit, and debits equal to credits to the paisa.
 * Mirrors src/lib/practice/tallyVoucher.ts and is held to a real 123 voucher Day Book and 104 voucher import file.
 */
export function voucherProblems(block) {
  const out = [];
  const date = tagText(block, "DATE");
  if (!/^\d{8}$/.test(date) || Number.isNaN(Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`))) out.push("The voucher date is not a valid date.");
  const entries = entryBlocks(block);
  if (entries.length < 2) out.push("A voucher needs at least two ledger entries.");
  let sum = 0;
  let debits = 0;
  let credits = 0;
  for (const e of entries) {
    const name = tagText(e, "LEDGERNAME");
    const amountText = tagText(e, "AMOUNT");
    const deemed = tagText(e, "ISDEEMEDPOSITIVE");
    if (!name) out.push("An entry has no ledger name.");
    if (!/^-?\d+(\.\d{1,2})?$/.test(amountText)) {
      out.push(`The amount "${amountText}" is not a number with at most two decimals.`);
      continue;
    }
    const p = Math.round(Number(amountText) * 100);
    if (p === 0) out.push(`The entry for "${name}" has no amount.`);
    if (deemed !== "Yes" && deemed !== "No") out.push(`The entry for "${name}" does not say whether it is a debit.`);
    else if ((deemed === "Yes") !== p < 0) out.push(`The entry for "${name}" has a sign that does not match its debit or credit.`);
    if (p < 0) debits += -p;
    else credits += p;
    sum += p;
  }
  if (entries.length >= 2 && (debits === 0 || credits === 0)) out.push("A voucher needs a debit and a credit.");
  if (sum !== 0) out.push(`Debits and credits differ by ₹${(Math.abs(sum) / 100).toFixed(2)}.`);
  return out;
}

/** What the entry we sent should look like in Tally: id, type, date and the signed paise per ledger. */
export function expectedVoucher(xml) {
  const block = voucherBlocks(String(xml))[0] ?? "";
  const head = /<VOUCHER\b([^>]*)>/i.exec(block)?.[1] ?? "";
  const attr = (n) => new RegExp(`\\b${n}="([^"]*)"`, "i").exec(head)?.[1] ?? "";
  return { remoteId: unesc(attr("REMOTEID")), type: attr("VCHTYPE"), date: tagText(block, "DATE"), ledgers: ledgerPaise(block) };
}

/** Signed paise per ledger (lower case name), so the same ledger twice in one voucher adds up. */
function ledgerPaise(block) {
  const m = new Map();
  for (const e of entryBlocks(block)) {
    const k = tagText(e, "LEDGERNAME").toLowerCase();
    m.set(k, (m.get(k) ?? 0) + Math.round(Number(tagText(e, "AMOUNT") || "0") * 100));
  }
  return m;
}

const sameLedgers = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

const describe = (m) => [...m].map(([k, v]) => `${k} ${(v / 100).toFixed(2)}`).join(", ");

/**
 * Looks for the voucher we wrote in a reply from Tally. It is found by its id when Tally exports it, and otherwise by its
 * type, date and entries. Found once with the same money on the same ledgers is "verified"; anything else is not:
 * missing, found with different money, or found more than once (a possible duplicate).
 */
export function findWritten(reply, expected) {
  const all = voucherBlocks(String(reply)).map((b) => ({
    id: unesc(/<VOUCHER\b[^>]*\bREMOTEID="([^"]*)"/i.exec(b)?.[1] ?? ""),
    type: (tagText(b, "VOUCHERTYPENAME") || /<VOUCHER\b[^>]*\bVCHTYPE="([^"]*)"/i.exec(b)?.[1] || ""),
    date: tagText(b, "DATE"),
    ledgers: ledgerPaise(b),
  }));
  const byId = expected.remoteId ? all.filter((v) => v.id === expected.remoteId) : [];
  if (byId.length) {
    // Tally's own exports can give two different vouchers the same id (Receipt 15 and Purchase 15 on one day), so an id is narrowed by content.
    const exact = byId.filter((v) => v.type === expected.type && v.date === expected.date && sameLedgers(v.ledgers, expected.ledgers));
    if (exact.length === 1) return { verified: true, note: "Read back from Tally by its id: same type, date, ledgers and amounts." };
    if (exact.length > 1) return { verified: false, note: `Tally has ${exact.length} identical entries with this id: a possible duplicate. Check Tally.` };
    if (byId.length === 1) {
      const v = byId[0];
      if (v.type !== expected.type || v.date !== expected.date) return { verified: false, note: `Tally kept it as ${v.type} dated ${v.date}, not ${expected.type} dated ${expected.date}.` };
      return { verified: false, note: `Tally kept different money: ${describe(v.ledgers)} instead of ${describe(expected.ledgers)}.` };
    }
    return { verified: false, note: `Tally has ${byId.length} entries with this id and none holds the money we sent.` };
  }
  const same = all.filter((v) => v.type === expected.type && v.date === expected.date && sameLedgers(v.ledgers, expected.ledgers));
  if (same.length > 1) return { verified: false, note: `Tally has ${same.length} identical entries on that date. Check Tally for a duplicate.` };
  if (same.length === 1) return { verified: true, note: "Read back from Tally by its type, date and amounts (Tally did not export the id)." };
  return { verified: false, note: "Tally said it created the entry, but it could not be found when read back." };
}

/**
 * Asks Tally for the day of the entry, the same careful ways the sync does, and checks what came back.
 * Anything that cannot be read back is reported as not verified, never as fine.
 */
export async function verifyWritten(ask, company, xml) {
  const expected = expectedVoucher(xml);
  if (!/^\d{8}$/.test(expected.date)) return { verified: false, note: "The entry has no valid date to read back." };
  const month = `${expected.date.slice(0, 4)}-${expected.date.slice(4, 6)}`;
  let last = { verified: false, note: "Tally could not be asked to read the entry back." };
  for (const a of PERIOD_ATTEMPTS) {
    let reply;
    try {
      reply = await ask(dayBookRequest(company, month, a.style, expected.date, a));
    } catch (e) {
      last = { verified: false, note: `Could not read the entry back: ${e.message}` };
      continue;
    }
    if (tallyError(reply)) {
      last = { verified: false, note: `Tally said "${tallyError(reply)}" when asked to read the entry back.` };
      continue;
    }
    const r = findWritten(reply, expected);
    if (r.verified || /not be found/.test(r.note) === false) return r;
    last = r;
  }
  return last;
}

/**
 * Is there already an entry in Tally for this very payment or receipt? Looks, in a Day Book reply, for another voucher (not the one
 * FynHelp is about to write) within a few days that moves exactly the same amount on the same bank ledger. Entries typed in Tally
 * but not yet synced to FynHelp are caught here, so approving the same bank line never writes a second voucher.
 */
export function findExistingEntry(reply, expected, bankLedger, windowDays = 3) {
  const want = Math.abs(expected.ledgers.get(String(bankLedger).toLowerCase()) ?? 0);
  const sign = Math.sign(expected.ledgers.get(String(bankLedger).toLowerCase()) ?? 0);
  if (!want || !/^\d{8}$/.test(expected.date)) return null;
  const day = (d) => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)) / 86_400_000;
  for (const block of voucherBlocks(reply)) {
    const head = /<VOUCHER\b([^>]*)>/i.exec(block)?.[1] ?? "";
    const rid = unesc(/\bREMOTEID="([^"]*)"/i.exec(head)?.[1] ?? "");
    if (rid && rid === expected.remoteId) continue;
    const date = tagText(block, "DATE");
    if (!/^\d{8}$/.test(date) || Math.abs(day(date) - day(expected.date)) > windowDays) continue;
    const paise = ledgerPaise(block).get(String(bankLedger).toLowerCase());
    if (paise !== undefined && Math.abs(paise) === want && Math.sign(paise) === sign) {
      return { date, type: (/\bVCHTYPE="([^"]*)"/i.exec(head)?.[1] ?? tagText(block, "VOUCHERTYPENAME")) || "voucher", number: tagText(block, "VOUCHERNUMBER") || null, narration: tagText(block, "NARRATION").slice(0, 60), amount: want / 100 };
    }
  }
  return null;
}

/** Asks Tally for the days around the entry and looks for one that already holds it. Null when none, or when Tally cannot be asked. */
export async function checkTallyHasIt(ask, company, xml, bankLedger, windowDays = 3) {
  const expected = expectedVoucher(xml);
  if (!/^\d{8}$/.test(expected.date)) return null;
  const toIso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const base = Date.UTC(+expected.date.slice(0, 4), +expected.date.slice(4, 6) - 1, +expected.date.slice(6, 8));
  const months = [...new Set([toIso(base - windowDays * 86_400_000), toIso(base + windowDays * 86_400_000)].map((d) => d.slice(0, 7)))];
  for (const month of months) {
    let reply;
    try {
      reply = await fetchDayBook(ask, company, month);
    } catch {
      continue;
    }
    const hit = findExistingEntry(reply, expected, bankLedger, windowDays);
    if (hit) return hit;
  }
  return null;
}

/* ── what Tally answered, and where an attempt stopped ──────────
 * readReply mirrors src/lib/practice/tallyReply.ts and failurePhase the phases in tallyRetry.ts; tests run the same replies through both. */

/** Reads Tally's answer to an import. Exactly one voucher created and nothing else is the only "created". */
export function readReply(xml) {
  const text = typeof xml === "string" ? xml : "";
  const count = (tag) => {
    const m = new RegExp(`<${tag}>\\s*(-?\\d+)\\s*</${tag}>`, "i").exec(text);
    return m ? Number(m[1]) : null;
  };
  const t = { created: count("CREATED"), altered: count("ALTERED"), deleted: count("DELETED"), combined: count("COMBINED"), ignored: count("IGNORED"), errors: count("ERRORS"), cancelled: count("CANCELLED"), exceptions: count("EXCEPTIONS") };
  const messages = [
    ...[...text.matchAll(/<LINEERROR>([\s\S]*?)<\/LINEERROR>/gi)].map((m) => unesc(m[1]).replace(/\s+/g, " ").trim()),
    ...[...text.matchAll(/<RESPONSE>([^<]+)<\/RESPONSE>/gi)].map((m) => unesc(m[1]).replace(/\s+/g, " ").trim()),
  ].filter(Boolean);
  const v = (x) => x ?? 0;
  if (!Object.values(t).some((x) => x !== null) && !messages.length) return { outcome: "unreadable", message: text.trim() ? "Tally's answer was not an import reply." : "Tally sent no answer." };
  if (messages.length || v(t.errors) > 0 || v(t.exceptions) > 0) return { outcome: "rejected", message: messages[0] ?? "Tally refused the entry." };
  if (v(t.created) === 1 && !v(t.altered) && !v(t.combined) && !v(t.ignored) && !v(t.cancelled) && !v(t.deleted)) return { outcome: "created", message: null };
  if (v(t.created) === 0 && (v(t.altered) > 0 || v(t.combined) > 0 || v(t.ignored) > 0)) return { outcome: "exists", message: "Tally changed, combined or ignored a voucher instead of creating one." };
  return { outcome: "rejected", message: "Tally did not create the entry." };
}

/**
 * Where a failed attempt stopped. "not_sent": the request cannot have arrived (Tally not running or not reachable), so FynHelp may try again.
 * "no_reply": it may have arrived (a timeout, a connection cut after sending, an HTTP error), so only a look-up by id can say.
 */
export function failurePhase(e) {
  const code = String((e && e.cause && e.cause.code) || (e && e.code) || "");
  return /^(ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN)$/.test(code) ? "not_sent" : "no_reply";
}

/* ── the company's financial year ────────────────────────────── */

/**
 * Asks Tally for each company's financial-year start and the day its books begin. The collection fields (StartingFrom, BooksFrom) are
 * Tally's company properties as far as TallyHelp's TDL reference tells; they have not been proven on a live company yet. When Tally
 * returns nothing for them the year stays unknown and FynHelp asks a partner to confirm it. Nothing is ever guessed here.
 */
export function companyYearRequest() {
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>FynHelpCompanyYears</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT></STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="FynHelpCompanyYears" ISMODIFY="No"><TYPE>Company</TYPE><NATIVEMETHOD>Name</NATIVEMETHOD><NATIVEMETHOD>StartingFrom</NATIVEMETHOD><NATIVEMETHOD>BooksFrom</NATIVEMETHOD></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

const MONTHS3 = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const validIso = (y, m, d) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return y >= 1990 && y <= 2100 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
};
/** A Tally date (20260401, 1-Apr-2026, 01-04-2026) as 2026-04-01, or null when it is not a clean date. */
export function tallyDateToIso(raw) {
  const s = String(raw ?? "").trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return validIso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/ ]([A-Za-z]{3})[a-z]*[-/ ](\d{2}|\d{4})$/.exec(s);
  if (m) {
    const mo = MONTHS3.indexOf(m[2].toLowerCase()) + 1;
    return mo ? validIso(m[3].length === 2 ? 2000 + +m[3] : +m[3], mo, +m[1]) : null;
  }
  m = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(s);
  return m ? validIso(+m[3], +m[2], +m[1]) : null;
}

/** Twelve months from the start: the day before its anniversary. */
export function fyEndIso(start) {
  const [y, m, d] = start.split("-").map(Number);
  return new Date(Date.UTC(y + 1, m - 1, d - 1)).toISOString().slice(0, 10);
}

/** [{ name, fyStart, booksFrom }] for the companies whose year Tally gave as a clean first-of-month date. The rest are left out. */
export function parseCompanyYears(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<COMPANY\b([^>]*)>([\s\S]*?)<\/COMPANY>/gi)) {
    const name = unesc(/\bNAME="([^"]+)"/i.exec(m[1])?.[1] ?? tagText(m[2], "NAME")).trim();
    const fyStart = tallyDateToIso(tagText(m[2], "STARTINGFROM"));
    const booksFrom = tallyDateToIso(tagText(m[2], "BOOKSFROM"));
    if (name && fyStart && fyStart.endsWith("-01")) out.push({ name, fyStart, booksFrom });
  }
  return out;
}

/** The request for one ledger's closing balance as on a date. Read only. `from` is the company's year start, so the opening is included. */
export function balanceRequest(company, ledger, fromIso, asOnIso) {
  const d = (iso) => String(iso).replace(/-/g, "");
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Object</TYPE><SUBTYPE>Ledger</SUBTYPE><ID TYPE="Name">${esc(ledger)}</ID></HEADER><BODY><DESC><STATICVARIABLES><SVCURRENTCOMPANY>${esc(company)}</SVCURRENTCOMPANY><SVFROMDATE>${d(fromIso)}</SVFROMDATE><SVTODATE>${d(asOnIso)}</SVTODATE><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT></STATICVARIABLES><FETCHLIST><FETCH>Name</FETCH><FETCH>ClosingBalance</FETCH></FETCHLIST></DESC></BODY></ENVELOPE>`;
}

/**
 * The closing balance in Tally's answer, as an amount (never negative) and which side Tally marked if it did. Null when the answer does not
 * hold a readable balance, so FynHelp says "could not read" instead of guessing. A ledger with no balance at all reads as 0.
 */
export function readLedgerBalance(reply) {
  const text = String(reply ?? "");
  if (tallyError(text)) return null;
  const m = /<CLOSINGBALANCE\b[^>]*>([\s\S]*?)<\/CLOSINGBALANCE>/i.exec(text);
  if (!m) return /<LEDGER\b/i.test(text) ? { amount: 0, side: null } : null;
  const raw = unesc(m[1]).trim();
  if (!raw) return { amount: 0, side: null };
  const n = /^(-?)\s*([\d,]+(?:\.\d+)?)\s*(Dr|Cr)?$/i.exec(raw);
  if (!n) return null;
  const amount = Math.round(Number(n[2].replace(/,/g, "")) * 100) / 100;
  if (!Number.isFinite(amount)) return null;
  return { amount, side: n[3] ? n[3].toLowerCase() : n[1] ? "dr" : null };
}

/** Null when the voucher's date is inside the company's year (or the year is not known here: FynHelp checks it too), otherwise why not. */
export function outsidePeriod(xml, period) {
  if (!period || !period.fyStart) return null;
  const iso = tallyDateToIso(tagText(voucherBlocks(String(xml))[0] ?? "", "DATE"));
  if (!iso) return "The voucher has no usable date.";
  const end = period.fyEnd || fyEndIso(period.fyStart);
  if (period.booksFrom && iso < period.booksFrom) return `The entry is dated ${iso}, before the company's books begin on ${period.booksFrom}.`;
  return iso < period.fyStart || iso > end ? `The entry is dated ${iso}, outside the company's financial year ${period.fyStart} to ${end}.` : null;
}

/**
 * Looks for the entry's id in Tally's Day Book for its month. "present" (and verified when type, date, ledgers and amounts match),
 * "absent" (the Day Book was read, exports ids, and nothing holds this id or the same money), "duplicate" (more than one has the id),
 * or "unknown" (it could not be read, or the answer does not settle it). Only "absent" lets FynHelp write the entry again.
 */
export async function lookupWritten(ask, company, xml) {
  const expected = expectedVoucher(xml);
  if (!expected.remoteId || !/^\d{8}$/.test(expected.date)) return { lookup: "unknown", verified: false, note: "The entry has no id or valid date to look for." };
  const month = `${expected.date.slice(0, 4)}-${expected.date.slice(4, 6)}`;
  let reply;
  try {
    reply = await fetchDayBook(ask, company, month);
  } catch (e) {
    return { lookup: "unknown", verified: false, note: `Could not read Tally's Day Book to look for it: ${e.message}` };
  }
  const err = tallyError(reply);
  if (err) return { lookup: "unknown", verified: false, note: `Tally said "${err}" when asked for the Day Book.` };
  const blocks = voucherBlocks(reply);
  const ids = blocks.map((b) => unesc(/\bREMOTEID="([^"]*)"/i.exec(b)?.[1] ?? ""));
  const mine = ids.filter((i) => i === expected.remoteId).length;
  if (mine > 1) return { lookup: "duplicate", verified: false, note: `Tally has ${mine} entries with this id. Check Tally for a duplicate.` };
  if (mine === 1) {
    const r = findWritten(reply, expected);
    return { lookup: "present", verified: r.verified, note: r.note };
  }
  // Not found by id. That proves absence only when Tally exports ids at all and nothing else holds the same money under another id.
  if (blocks.length && !ids.some(Boolean)) return { lookup: "unknown", verified: false, note: "Tally's Day Book did not include voucher ids, so the entry cannot be looked up by its id." };
  const similar = findWritten(reply, { ...expected, remoteId: "" });
  if (similar.verified || /identical entries/.test(similar.note)) return { lookup: "unknown", verified: false, note: "No entry has this id, but a similar one exists under another id. Check Tally." };
  return { lookup: "absent", verified: false, note: "No entry with this id in Tally's Day Book for that month." };
}

export function ledgerListRequest(company) {
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>FynHelpLedgers</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT><SVCURRENTCOMPANY>${esc(company)}</SVCURRENTCOMPANY></STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="FynHelpLedgers" ISMODIFY="No"><TYPE>Ledger</TYPE><NATIVEMETHOD>Name</NATIVEMETHOD><NATIVEMETHOD>Parent</NATIVEMETHOD></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

/** Ledger names and groups from Tally's Ledger collection reply. */
export function parseLedgers(xml) {
  const out = new Map();
  for (const m of xml.matchAll(/<LEDGER\b([^>]*)>([\s\S]*?)<\/LEDGER>/gi)) {
    const attr = /\bNAME="([^"]+)"/i.exec(m[1]);
    const tag = /<NAME[^>]*>([^<]+)<\/NAME>/i.exec(m[2]);
    const name = unesc((attr?.[1] ?? tag?.[1] ?? "")).trim();
    const parent = /<PARENT[^>]*>([^<]+)<\/PARENT>/i.exec(m[2]);
    if (name) out.set(name, parent ? unesc(parent[1]).trim() : null);
  }
  return [...out].map(([name, parent]) => ({ name, parent }));
}

/** Company names from Tally's Company collection reply. */
export function parseCompanies(xml) {
  const names = new Set();
  for (const m of xml.matchAll(/<COMPANY\b[^>]*\bNAME="([^"]+)"/gi)) names.add(unesc(m[1]).trim());
  if (!names.size) {
    for (const m of xml.matchAll(/<COMPANY\b[^>]*>([\s\S]*?)<\/COMPANY>/gi)) {
      const n = /<NAME[^>]*>([^<]+)<\/NAME>/i.exec(m[1]);
      if (n) names.add(unesc(n[1]).trim());
    }
  }
  return [...names].filter(Boolean);
}

/** Tally reports problems inside a normal reply. Returns the message, or null when the reply looks fine. */
export function tallyError(xml) {
  const line = /<LINEERROR>([^<]*)<\/LINEERROR>/i.exec(xml);
  if (line) return unesc(line[1]).trim();
  const resp = /<RESPONSE>([^<]*)<\/RESPONSE>/i.exec(xml);
  if (resp && /unknown request|cannot be processed|could not|not found|error/i.test(resp[1])) return unesc(resp[1]).trim();
  return null;
}

/* ── talking to Tally and FynHelp ───────────────────────────── */

async function askTally(tallyUrl, body, timeoutMs) {
  const res = await fetch(tallyUrl, {
    method: "POST",
    headers: { "Content-Type": "text/xml; charset=utf-8" },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Tally answered ${res.status}`);
  return sanitizeTallyXml(decodeTally(await res.arrayBuffer()));
}

/** A body above 1 MB is sent gzip-compressed: Tally XML shrinks about ten times, which keeps it under the web host's request-size limit. */
export function packBody(body, headers = {}) {
  const raw = typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(body);
  if (raw.length <= 1024 * 1024) return { body: raw, headers };
  return { body: gzipSync(raw), headers: { ...headers, "Content-Encoding": "gzip" } };
}

const FYNHELP_HOSTS = new Set(["fynhelp.com", "www.fynhelp.com"]);

async function fynhelp(cfg, path, init) {
  let url = `${cfg.server}${path}`;
  let res;
  // A redirect between FynHelp's own two addresses is followed with the same method, body and token. Any other redirect is
  // refused, so the token can never be sent to another site.
  for (let hop = 0; ; hop++) {
    res = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${cfg.token}`, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(10 * 60_000),
      redirect: "manual",
    });
    if (!(res.status >= 300 && res.status < 400)) break;
    const next = new URL(res.headers.get("location") ?? "", url);
    if (hop >= 2 || next.protocol !== "https:" || !FYNHELP_HOSTS.has(next.hostname))
      throw new Error(`FynHelp redirected this request to ${next.href}. Set "server" in fynhelp-connector.json to https://www.fynhelp.com`);
    url = next.href;
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  if (!res.ok) throw new Error(json?.error ?? `FynHelp answered ${res.status}`);
  return json;
}

/**
 * The log is written by the connector itself, as UTF-8, to the file named with --log. Redirecting the output from Windows
 * PowerShell writes UTF-16, which Notepad shows as garbled symbols for a tick or an arrow.
 */
let logFile = null;
export function setLogFile(path) {
  logFile = path || null;
}
const log = (...a) => {
  const line = [new Date().toISOString().replace("T", " ").slice(0, 19), ...a].join(" ");
  console.log(line);
  if (logFile) {
    try {
      appendFileSync(logFile, line + "\n", "utf8");
    } catch {
      /* a log that cannot be written must never stop the connector */
    }
  }
};

/** "https://fynhelp.com" works too: it is changed to the www address, which is the real one. */
export function normaliseServer(value) {
  const v = String(value ?? "https://www.fynhelp.com").trim().replace(/\/+$/, "");
  try {
    const u = new URL(v);
    if (u.hostname === "fynhelp.com") u.hostname = "www.fynhelp.com";
    return u.origin + (u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, ""));
  } catch {
    return v;
  }
}

/** The folder this file is in. When packaged as a program there is no such address, so fall back to the program's folder. */
function thisFolder() {
  try {
    return dirname(fileURLToPath(import.meta.url));
  } catch {
    return dirname(process.execPath);
  }
}

/** Exchanges a pairing code for this connector's token. Nothing is saved here; the caller writes the config. */
export async function pairWithCode(server, code, fetchImpl = fetch, host = hostname()) {
  const clean = String(code ?? "").toUpperCase().replace(/[\s-]/g, "");
  if (clean.length !== 10) throw new Error("A pairing code has 10 letters and numbers, like 7K2QM-X9HTD.");
  let res;
  try {
    res = await fetchImpl(`${normaliseServer(server)}/api/public/tally-pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: clean, host_name: host, agent_version: VERSION }),
    });
  } catch (e) {
    throw new Error(`Could not reach FynHelp (${e.message}). Check this PC's internet connection and try again.`);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !/^fyn_tc_[A-Za-z0-9_-]{40,60}$/.test(body.token ?? "")) throw new Error(body.error || `FynHelp did not accept the code (status ${res.status}).`);
  return { token: body.token, name: body.name };
}


/* ── Updates and the status file (pure or file-only; tested without Windows) ───────────────── */

/** 1.10.0 is newer than 1.9.2. Anything that is not x.y.z compares as 0.0.0, so a bad value never triggers an update. */
export function compareVersions(a, b) {
  const p = (v) => (/^\d+\.\d+\.\d+$/.test(String(v ?? "").trim()) ? String(v).trim().split(".").map(Number) : [0, 0, 0]);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/**
 * What the check-in reply says about versions. "required": this build is older than the lowest FynHelp still accepts for writing into Tally.
 * "available": a newer build exists. Both need a complete offer (https address, a 64-letter SHA-256); a half-filled one is ignored.
 */
export function updateDecision(version, reply) {
  const latest = reply?.latest_version, min = reply?.min_version;
  const offer = typeof reply?.download_url === "string" && /^[a-f0-9]{64}$/i.test(String(reply?.sha256 ?? "")) ? { version: String(latest), url: reply.download_url, sha256: String(reply.sha256).toLowerCase() } : null;
  if (min && compareVersions(version, min) < 0) return { state: "required", latest: latest ?? null, min, offer };
  if (latest && compareVersions(version, latest) < 0) return { state: "available", latest, min: min ?? null, offer };
  return { state: "up_to_date", latest: latest ?? version, min: min ?? null, offer: null };
}

/** The address must be https and on FynHelp's own host (or the server this connector was set to). A download from anywhere else is refused. */
export function downloadAllowed(url, server) {
  try {
    const u = new URL(url);
    const home = new URL(normaliseServer(server)).hostname;
    const loopback = (h) => h === "localhost" || h === "127.0.0.1" || h === "[::1]";
    // Plain http is accepted only when the whole setup is on this PC (a developer or a test), never over a network.
    const secure = u.protocol === "https:" || (u.protocol === "http:" && loopback(u.hostname) && loopback(home));
    return secure && (u.hostname === home || u.hostname === "fynhelp.com" || u.hostname.endsWith(".fynhelp.com"));
  } catch {
    return false;
  }
}

const MAX_UPDATE_BYTES = 250 * 1024 * 1024;

/**
 * Downloads the new build NEXT TO the running one, checks its SHA-256 against the check-in reply, and only then keeps it as "staged".
 * It never replaces the running program: the installer does that, and checks the Authenticode signature, which only Windows can.
 */
export async function stageUpdate(offer, dir, server, fetchImpl = fetch) {
  if (!downloadAllowed(offer.url, server)) return { ok: false, reason: "address_refused", message: "The update address is not on FynHelp's own site, so it was not downloaded." };
  const folder = join(dir, "update");
  mkdirSync(folder, { recursive: true });
  const part = join(folder, `fynhelp-connector-${offer.version}.part`);
  const done = join(folder, `fynhelp-connector-${offer.version}.staged`);
  try {
    const res = await fetchImpl(offer.url, { redirect: "error" });
    if (!res.ok) return { ok: false, reason: "download_failed", message: `The update could not be downloaded (status ${res.status}).` };
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_UPDATE_BYTES) return { ok: false, reason: "size", message: "The update file has an impossible size, so it was not kept." };
    const got = createHash("sha256").update(bytes).digest("hex");
    if (got !== offer.sha256) return { ok: false, reason: "hash_mismatch", message: "The downloaded file does not match the checksum FynHelp published, so it was thrown away." };
    writeFileSync(part, bytes);
    renameSync(part, done);
    writeFileSync(join(folder, "staged.json"), JSON.stringify({ version: offer.version, file: done, sha256: got, stagedAt: new Date().toISOString(), signatureChecked: false, note: "The installer checks the Authenticode signature before it replaces the running program." }, null, 2));
    return { ok: true, file: done, sha256: got };
  } catch (e) {
    try { rmSync(part, { force: true }); } catch { /* nothing to clean */ }
    return { ok: false, reason: "download_failed", message: `The update could not be downloaded (${e.message}).` };
  }
}

/**
 * What the tray icon and the status panel show, as one JSON file the installer's UI reads. Never holds the token, a password or any accounting data:
 * only versions, whether Tally and the internet answer, the companies' names and counts, and the update state.
 */
export function buildStatus(p) {
  const tally = Boolean(p.tallyReachable && !p.tallyProblem);
  const colour = tally && p.internetReachable ? "green" : p.internetReachable || tally ? "amber" : "red";
  return {
    schema: 1,
    version: p.version,
    tray: colour,
    summary: colour === "green" ? "Connected: Tally and FynHelp both answer." : !p.internetReachable ? "Cannot reach FynHelp. Check this PC's internet connection." : p.tallyProblem ?? "Cannot reach Tally.",
    tally: { reachable: tally, companies: p.companies ?? [], problem: p.tallyProblem ?? null, url: p.tallyUrl },
    internet: { reachable: Boolean(p.internetReachable), server: p.server },
    writingIntoTally: Boolean(p.allowWrite) && p.update?.state !== "required",
    lastCheckIn: p.lastCheckIn ?? null,
    lastSync: p.lastSync ?? null,
    update: p.update ?? { state: "up_to_date", latest: p.version, min: null },
    updatedAt: new Date().toISOString(),
  };
}

/** Written in one move so a reader never sees half a file. A status that cannot be written must never stop the connector. */
export function writeStatus(file, status) {
  if (!file) return;
  try {
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(status, null, 2));
    renameSync(tmp, file);
  } catch {
    /* ignore */
  }
}

/** Keeps what the person already set (server, port, writing) and adds the new token. */
export function mergeConfig(existingText, token, server) {
  let base = {};
  try {
    base = existingText ? JSON.parse(String(existingText).replace(/^\uFEFF/, "")) : {};
  } catch {
    base = {};
  }
  const out = { ...base, token };
  if (server && normaliseServer(server) !== "https://www.fynhelp.com") out.server = normaliseServer(server);
  return JSON.stringify(out, null, 2);
}

async function askLine(question) {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** --pair <code>, or a prompt when there is no config and a person is at the terminal. Returns true when a config was written. */
export async function pairIfAsked(argv, cwd = process.cwd(), here = thisFolder()) {
  const pi = argv.indexOf("--pair");
  const ci = argv.indexOf("--config");
  const file = ci >= 0 && argv[ci + 1] ? resolve(argv[ci + 1]) : [join(cwd, "fynhelp-connector.json"), join(here, "fynhelp-connector.json")].find((f) => existsSync(f)) ?? join(cwd, "fynhelp-connector.json");
  const si = argv.indexOf("--server");
  const server = si >= 0 ? argv[si + 1] : undefined;
  let code = pi >= 0 ? argv[pi + 1] : null;
  if (!code) {
    if (existsSync(file) || !process.stdin.isTTY) return false;
    console.log("This PC is not connected to FynHelp yet. In FynHelp open Settings, TallyPrime, Get a pairing code.");
    code = await askLine("Pairing code: ");
  }
  const { token, name } = await pairWithCode(server, code);
  writeFileSync(file, mergeConfig(existsSync(file) ? readFileSync(file, "utf8") : "", token, server));
  console.log(`Paired${name ? ` as "${name}"` : ""}. Saved ${file}.`);
  return true;
}

export function loadConfig(argv, cwd = process.cwd(), here = thisFolder()) {
  const i = argv.indexOf("--config");
  const candidates = i >= 0 && argv[i + 1] ? [resolve(argv[i + 1])] : [join(cwd, "fynhelp-connector.json"), join(here, "fynhelp-connector.json")];
  const file = candidates.find((f) => existsSync(f));
  if (!file) throw new Error(`Create fynhelp-connector.json with your token. Looked in: ${candidates.join(", ")}`);
  // Windows tools may save the file with a byte-order mark; JSON.parse refuses it.
  const raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (!/^fyn_tc_[A-Za-z0-9_-]{40,60}$/.test(raw.token ?? "")) throw new Error("The token in the config file is missing or wrong. Copy it again from FynHelp, Settings, TallyPrime.");
  return {
    token: raw.token,
    server: normaliseServer(raw.server),
    tallyUrl: String(raw.tallyUrl ?? "http://localhost:9000"),
    checkMinutes: Math.max(1, Number(raw.checkMinutes) || 2),
    // Writing into Tally is OFF unless the person at this PC turns it on with "allowWrite": true.
    allowWrite: raw.allowWrite === true,
    // Where the tray and status panel read their state from. Never holds the token.
    statusFile: raw.statusFile ? resolve(String(raw.statusFile)) : join(dirname(file), "fynhelp-connector-status.json"),
    folder: dirname(file),
  };
}

async function readCompanies(cfg) {
  const xml = await askTally(cfg.tallyUrl, companyListRequest(), 30_000);
  const err = tallyError(xml);
  if (err) throw new Error(`Tally said: ${err}`);
  return parseCompanies(xml);
}

/** Each company's financial year, as Tally gives it. Empty when Tally does not: FynHelp then asks a partner to confirm the year. */
async function readYears(cfg) {
  try {
    return parseCompanyYears(await askTally(cfg.tallyUrl, companyYearRequest(), 30_000));
  } catch (e) {
    log(`  could not read the companies' financial years (${e.message})`);
    return [];
  }
}

/** Sends each company's ledger names so FynHelp can only ever point at a ledger that exists. */
async function sendLedgers(cfg, name) {
  const xml = await askTally(cfg.tallyUrl, ledgerListRequest(name), 60_000);
  const err = tallyError(xml);
  if (err) throw new Error(`Tally said: ${err}`);
  const ledgers = parseLedgers(xml);
  if (!ledgers.length) return;
  await fynhelp(cfg, "/api/public/tally-ledgers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ company: name, ledgers }) });
  log(`✓ ${name}: ${ledgers.length} ledgers sent`);
}

/** Writes lines a person approved in FynHelp. One at a time; every answer is reported back. Off unless allowWrite is true. */
async function writeApproved(cfg, companies, linked, periods = new Map()) {
  if (!cfg.allowWrite) return;
  const { postings, ledgers, lookups, balances } = await fynhelp(cfg, "/api/public/tally-outbox", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const report = (body) => fynhelp(cfg, "/api/public/tally-result", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  // Ledgers first, so an entry waiting on a new ledger finds it in the same round.
  for (const p of ledgers ?? []) {
    if (!companies.includes(p.company)) {
      await report({ kind: "ledger", id: p.id, error: `Company "${p.company}" is not open in Tally.` });
      continue;
    }
    const refused = refuseLedgerImport(p.xml, p.company, linked);
    if (refused) {
      log(`✗ refused to create ledger ${p.id.slice(0, 8)}: ${refused}`);
      await report({ kind: "ledger", id: p.id, error: `The connector refused this ledger: ${refused}` });
      continue;
    }
    let body;
    try {
      const reply = await askTally(cfg.tallyUrl, p.xml, 60_000);
      body = { kind: "ledger", id: p.id, reply };
      log(`→ asked Tally to create the ledger "${requestedLedger(p.xml).name}" in ${p.company}`);
      if (/<CREATED>\s*1\s*<\/CREATED>/i.test(reply) && !tallyError(reply)) {
        const check = await verifyLedgerCreated((b) => askTally(cfg.tallyUrl, b, 60_000), p.company, p.xml);
        body.verified = check.verified;
        body.verifyNote = check.note;
        log(check.verified ? `  ✓ read back from Tally: ${check.note}` : `  ✗ NOT verified: ${check.note}`);
      }
    } catch (e) {
      body = { kind: "ledger", id: p.id, error: e.message };
      log(`✗ could not create ledger ${p.id.slice(0, 8)}: ${e.message}`);
    }
    await report(body);
    try {
      await sendLedgers(cfg, p.company);
    } catch (e) {
      log(`✗ ${p.company} ledgers: ${e.message}`);
    }
  }
  const ask = (b) => askTally(cfg.tallyUrl, b, 60_000);
  const result = (body) => fynhelp(cfg, "/api/public/tally-result", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  for (const p of postings ?? []) {
    // The request has not gone to Tally in any of the next three cases, and each says so ("phase"), so FynHelp knows what is safe.
    if (!companies.includes(p.company)) {
      await result({ id: p.id, error: `Company "${p.company}" is not open in Tally.`, phase: "not_sent" });
      continue;
    }
    const refused = refuseImport(p.xml, p.company, linked, periods.get(p.company) ?? null);
    if (refused) {
      log(`✗ refused to write ${p.id.slice(0, 8)}: ${refused}`);
      await result({ id: p.id, error: `The connector refused this entry: ${refused}`, phase: "refused" });
      continue;
    }
    // Before writing, look in Tally for the same payment or receipt on the same bank ledger within three days: a person may have
    // typed it in Tally already. A person who has checked that it is a different transaction says so in FynHelp and this is skipped.
    if (!p.skipCheck && p.bankLedger) {
      let hit = null;
      try {
        hit = await checkTallyHasIt((b) => askTally(cfg.tallyUrl, b, 10 * 60_000), p.company, p.xml, p.bankLedger);
      } catch (e) {
        log(`  could not look for an existing entry (${e.message}); writing anyway`);
      }
      if (hit) {
        const msg = `Tally already has a ${hit.type} of ₹${hit.amount.toFixed(2)} on ${hit.date.slice(6)}-${hit.date.slice(4, 6)}-${hit.date.slice(0, 4)} on ${p.bankLedger}${hit.number ? ` (voucher ${hit.number})` : ""}. If this is a different transaction, approve it again in FynHelp and confirm that.`;
        log(`✗ not written ${p.id.slice(0, 8)}: ${msg}`);
        await result({ id: p.id, error: msg, phase: "refused" });
        continue;
      }
    }
    let body;
    try {
      const reply = await askTally(cfg.tallyUrl, p.xml, 60_000);
      body = { id: p.id, reply, phase: "reply" };
      log(`→ wrote approved entry ${p.id.slice(0, 8)} to ${p.company}`);
      const r = readReply(reply);
      if (r.outcome === "created" && !tallyError(reply)) {
        // Tally says created: read the voucher back and check it holds the same money on the same ledgers before it counts as done.
        const check = await verifyWritten(ask, p.company, p.xml);
        body.verified = check.verified;
        body.verifyNote = check.note;
        log(check.verified ? `  ✓ read back from Tally: ${check.note}` : `  ✗ NOT verified: ${check.note}`);
      } else if (r.outcome === "exists" || r.outcome === "unreadable") {
        // Altered, combined, ignored, or not a Tally answer: it may already be there. Look it up by its id and report what was found.
        const l = await lookupWritten(ask, p.company, p.xml);
        Object.assign(body, { lookup: l.lookup, verified: l.verified, verifyNote: l.note });
        log(`  looked for it in Tally by id: ${l.lookup}. ${l.note}`);
      }
    } catch (e) {
      body = { id: p.id, error: e.message, phase: failurePhase(e) };
      log(`✗ could not write ${p.id.slice(0, 8)}: ${e.message}`);
      if (body.phase === "no_reply") {
        // It may have reached Tally. Look for its id: only "absent" lets FynHelp send it again.
        try {
          const l = await lookupWritten(ask, p.company, p.xml);
          Object.assign(body, { lookup: l.lookup, verified: l.verified, verifyNote: l.note });
          log(`  looked for it in Tally by id: ${l.lookup}. ${l.note}`);
        } catch {
          /* unknown: FynHelp holds it for a person */
        }
      }
    }
    await result(body);
  }
  // Balance checks FynHelp asked for after a confirmed batch: read the bank ledger's closing balance, change nothing.
  for (const b of balances ?? []) {
    let body;
    if (!companies.includes(b.company)) body = { kind: "balance", id: b.id, error: `Company "${b.company}" is not open in Tally.` };
    else {
      try {
        const reply = await ask(balanceRequest(b.company, b.ledger, b.from, b.asOn));
        const read = readLedgerBalance(reply);
        body = read ? { kind: "balance", id: b.id, balance: read.amount, side: read.side } : { kind: "balance", id: b.id, error: tallyError(reply) ? `Tally said "${tallyError(reply)}"` : "Tally's answer did not hold a readable closing balance." };
        log(`  read ${b.ledger} balance as on ${b.asOn}: ${read ? read.amount.toFixed(2) : "not readable"}`);
      } catch (e) {
        body = { kind: "balance", id: b.id, error: `Could not ask Tally for the balance: ${e.message}` };
      }
    }
    try { await report(body); } catch { /* the check simply stays unread; FynHelp marks it unknown */ }
  }
  // Held entries a person asked to have looked up: report what Tally holds, change nothing.
  for (const p of lookups ?? []) {
    let body;
    if (!companies.includes(p.company)) body = { kind: "lookup", id: p.id, lookup: "unknown", verified: false, verifyNote: `Company "${p.company}" is not open in Tally.` };
    else {
      const l = await lookupWritten(ask, p.company, p.xml);
      body = { kind: "lookup", id: p.id, lookup: l.lookup, verified: l.verified, verifyNote: l.note };
      log(`  looked for ${p.id.slice(0, 8)} in Tally by id: ${l.lookup}. ${l.note}`);
    }
    await result(body);
  }
}

/** One check-in, and a full sync when it is due or a person asked for one. */
async function round(cfg, state, forceSync) {
  let companies = [];
  let tallyProblem = null;
  try {
    companies = await readCompanies(cfg);
    if (!companies.length) tallyProblem = "TallyPrime answered but listed no companies. In Tally, check that Client/Server is set to Both on port 9000, and that a company is loaded (Alt+F3 to select one). Then run the connector again.";
  } catch (e) {
    tallyProblem = `Cannot reach TallyPrime at ${cfg.tallyUrl}. Is it open, with Client/Server set to Both on port 9000? (${e.message})`;
  }
  const years = tallyProblem ? [] : await readYears(cfg);
  const status = (extra) => writeStatus(cfg.statusFile, buildStatus({ version: VERSION, tallyReachable: !tallyProblem, tallyProblem, companies, tallyUrl: cfg.tallyUrl, server: cfg.server, allowWrite: cfg.allowWrite, lastSync: state.lastFull ? new Date(state.lastFull).toISOString() : null, ...extra }));
  let reply;
  try {
    reply = await fynhelp(cfg, "/api/public/tally-hello", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: VERSION, host: hostname(), companies, companyInfo: years, error: tallyProblem, syncErrors: state.syncErrors ?? [] }),
    });
  } catch (e) {
    status({ internetReachable: false, update: state.update });
    throw e;
  }
  state.syncErrors = []; // delivered with this check-in
  // Updates: a newer build is downloaded and checked beside this one; a build below the lowest accepted one stops writing into Tally until it is replaced.
  const decision = updateDecision(VERSION, reply);
  if (decision.state === "available" && decision.offer && state.stagedVersion !== decision.offer.version) {
    const r = await stageUpdate(decision.offer, cfg.folder ?? thisFolder(), cfg.server);
    if (r.ok) { state.stagedVersion = decision.offer.version; log(`Update ${decision.offer.version} downloaded and checked. It is installed the next time the installer runs.`); }
    else log(`! Update ${decision.offer.version} not kept: ${r.message}`);
    state.update = { state: r.ok ? "staged" : "failed", latest: decision.latest, min: decision.min, message: r.ok ? null : r.message };
  } else if (decision.state === "required") {
    state.update = { state: "required", latest: decision.latest, min: decision.min, message: `This version (${VERSION}) is older than the lowest FynHelp accepts (${decision.min}). Writing into Tally is paused until the connector is updated.` };
    log("!", state.update.message);
  } else if (decision.state === "up_to_date") state.update = { state: "up_to_date", latest: decision.latest, min: decision.min };
  status({ internetReachable: true, lastCheckIn: new Date().toISOString(), update: state.update });
  if (tallyProblem) {
    log("!", tallyProblem);
    return;
  }
  try {
    if (state.update?.state === "required") throw new Error("writing is paused: this connector must be updated first");
    const periods = new Map(years.map((y) => [y.name, { fyStart: y.fyStart, fyEnd: fyEndIso(y.fyStart), booksFrom: y.booksFrom }]));
    await writeApproved(cfg, companies, reply.companies.filter((c) => c.mapped).map((c) => c.name).filter((n) => companies.includes(n)), periods);
  } catch (e) {
    log(`✗ writing approved entries: ${e.message}`);
  }
  const due = !state.lastFull || Date.now() - state.lastFull >= (reply.intervalMinutes ?? 60) * 60_000;
  if (!(forceSync || reply.syncNow || due)) return;

  let sent = 0;
  for (const co of reply.companies) {
    if (!co.mapped) {
      log(`- ${co.name}: not linked to a client in FynHelp yet, skipped`);
      continue;
    }
    if (!companies.includes(co.name)) continue;
    try {
      await sendLedgers(cfg, co.name);
    } catch (e) {
      log(`✗ ${co.name} ledgers: ${e.message}`);
    }
    for (const month of co.months) {
      try {
        const xml = await fetchDayBook((body) => askTally(cfg.tallyUrl, body, 10 * 60_000), co.name, month, (a) => log(`  ${co.name} ${month}: period honoured by Tally via "${a.id}" (${a.style})`));
        const err = tallyError(xml);
        if (err) throw new Error(`Tally said: ${err}`);
        const packed = packBody(xml, { "Content-Type": "application/xml" });
        const r = await fynhelp(cfg, `/api/public/tally-ledger?company=${encodeURIComponent(co.name)}&month=${month}${(co.force ?? []).includes(month) ? "&force=1" : ""}`, {
          method: "POST",
          headers: packed.headers,
          body: packed.body,
        });
        log(`✓ ${co.name} ${month}: ${r.note}`);
        sent++;
      } catch (e) {
        log(`✗ ${co.name} ${month}: ${e.message}`);
        (state.syncErrors ??= []).push({ company: co.name, month, message: String(e.message).slice(0, 200) });
      }
    }
  }
  state.lastFull = Date.now();
  log(`Sync finished: ${sent} month${sent === 1 ? "" : "s"} sent.`);
}

export async function main() {
  const argv = process.argv.slice(2);
  const li = argv.indexOf("--log");
  if (li >= 0 && argv[li + 1]) setLogFile(resolve(argv[li + 1]));
  if (argv.includes("--version")) {
    console.log(VERSION);
    return;
  }
  try {
    await pairIfAsked(argv);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
    return;
  }
  let cfg;
  try {
    cfg = loadConfig(argv);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
    return;
  }
  log(`FynHelp Connector ${VERSION} · Tally ${cfg.tallyUrl} · FynHelp ${cfg.server}`);

  if (argv.includes("--check")) {
    try {
      const names = await readCompanies(cfg);
      log(`✓ TallyPrime reachable. Companies open: ${names.length ? names.join(", ") : "none"}`);
      const years = await readYears(cfg);
      log(years.length === names.length && names.length ? `✓ Financial year read for every company: ${years.map((y) => `${y.name} from ${y.fyStart}`).join("; ")}` : `! Financial year read for ${years.length} of ${names.length} companies. For the others a partner confirms the year in FynHelp before anything is written.`);
    } catch (e) {
      log(`✗ TallyPrime: ${e.message}`);
    }
    try {
      const r = await fynhelp(cfg, "/api/public/tally-hello", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: VERSION, host: hostname(), companies: [] }) });
      log(`✓ FynHelp accepted the token. Linked companies: ${r.companies.filter((c) => c.mapped).length}`);
    } catch (e) {
      log(`✗ FynHelp: ${e.message}`);
      // Let the process end by itself: calling exit while requests are still closing makes Node print a scary message on Windows.
      process.exitCode = 1;
      return;
    }
    return;
  }

  const state = { lastFull: 0 };
  let first = true;
  const tick = async () => {
    try {
      await round(cfg, state, first && argv.includes("--once"));
    } catch (e) {
      log(`✗ ${e.message}`);
    }
    first = false;
  };
  await tick();
  if (argv.includes("--once")) return;
  log(`Running. Checking in every ${cfg.checkMinutes} minutes. Press Ctrl+C to stop.`);
  setInterval(tick, cfg.checkMinutes * 60_000);
}

// Run when started directly (node fynhelp-tally-connector.mjs). The packaged program calls main() from its own entry file.
let startedDirectly = false;
try {
  startedDirectly = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
} catch {
  startedDirectly = false;
}
if (startedDirectly) void main();
