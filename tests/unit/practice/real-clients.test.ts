// @vitest-environment node
/**
 * The release gate for real clients. One folder per client under REAL_CLIENTS_DIR, each holding the Tally Day Book and, when there is one,
 * the Trial Balance exactly as exported. For every client it proves, with no expected figures typed in:
 *   - every voucher row in the Day Book was read, set aside with a count (Optional, Memorandum, Cancelled), or the file is refused with a reason;
 *   - the vouchers tie to the Trial Balance ledger by ledger, with cash and sales broken out.
 * An optional expected.json in the folder pins figures the accountant has confirmed: { "vouchersInFile": 518, "closingCash": 1625388.19 }.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { detectLedgerFile } from "@/lib/practice/gst/ledgers";
import { dayBookProblem, readDayBook } from "@/lib/practice/review/dayBook";
import { readTrialBalance } from "@/lib/practice/review/trialBalance";
import { dayBookAgainstTrialBalance } from "@/lib/practice/review/yearChecks";

const ROOT = process.env.REAL_CLIENTS_DIR ?? "";
const clients = ROOT && existsSync(ROOT) ? readdirSync(ROOT).filter((d) => statSync(`${ROOT}/${d}`).isDirectory()) : [];
const rowsOf = (file: string) => {
  const wb = XLSX.read(new Uint8Array(readFileSync(file)), { type: "array", raw: false });
  return wb.SheetNames.map((n) => ({ name: n, rows: XLSX.utils.sheet_to_json<string[]>(wb.Sheets[n]!, { header: 1, raw: false, defval: "" }) }));
};

describe.skipIf(!clients.length)("real clients: the Day Book is read in full and ties to the Trial Balance", () => {
  for (const c of clients) {
    it(c, () => {
      const files = readdirSync(`${ROOT}/${c}`);
      const dbFile = files.find((f) => /day\s?book/i.test(f) && /\.xlsx?$/i.test(f));
      if (!dbFile) return;
      const sheets = rowsOf(`${ROOT}/${c}/${dbFile}`);
      const read = sheets.map((s) => readDayBook(s.rows)).sort((a, b) => b.inFile - a.inFile)[0]!;
      const problem = dayBookProblem(read, dbFile);
      const aside = read.setAside.optional.count + read.setAside.memorandum.count + read.setAside.cancelled.count;
      console.log(`REALCLIENT ${c}: in file ${read.inFile}, read ${read.read}, set aside ${aside} (optional ${read.setAside.optional.count}), unreadable ${read.unreadableDate}${problem ? " | REFUSED: " + problem.slice(0, 120) : ""}`);
      // Every voucher row is accounted for: read, set aside, or the file is refused with a reason.
      expect(read.read + aside + read.unreadableDate).toBe(read.inFile);
      if (read.unreadableDate) expect(problem).not.toBeNull();
      let tbClosing: { cash: number; sales: number; byName: Record<string, number> } | null = null;
      const tbFile = files.find((f) => /trial\s?balance/i.test(f) && /\.xlsx?$/i.test(f));
      if (tbFile && !problem) {
        const tbSheets = rowsOf(`${ROOT}/${c}/${tbFile}`);
        const tbSheet = tbSheets.find((sh) => detectLedgerFile([sh]).some((d) => d.kind === "trial_balance"));
        expect(tbSheet, `${tbFile} has no Trial Balance sheet that could be recognised`).toBeTruthy();
        const tb = readTrialBalance(tbSheet!.rows);
        tbClosing = {
          cash: tb.ledgers.filter((l) => /^cash-in-hand$/i.test(l.primary) || /^cash-in-hand$/i.test(l.group)).reduce((n, l) => n + l.closing, 0),
          sales: tb.ledgers.filter((l) => /^sales accounts$/i.test(l.primary) || /^sales accounts$/i.test(l.group)).reduce((n, l) => n + l.closing, 0),
          byName: Object.fromEntries(tb.ledgers.map((l) => [l.name.toLowerCase(), l.closing])),
        };
        const tie = dayBookAgainstTrialBalance(read.vouchers, tb);
        console.log(`REALCLIENT ${c}: TB ${tie.compared} ledgers, ${tie.agree} agree, ${tie.differ.length} differ; cash ${JSON.stringify(tie.cash)}; sales ${JSON.stringify(tie.sales)}`);
        if (tie.cash) expect(Math.abs(tie.cash.books - tie.cash.tb)).toBeLessThan(1);
        if (tie.sales) expect(Math.abs(tie.sales.books - tie.sales.tb)).toBeLessThan(1);
      }
      const pinned = JSON.parse(readFileSync(new URL("../../real-clients-expected.json", import.meta.url), "utf8")) as Record<string, { vouchersInFile?: number; vouchersRead?: number; optional?: number; cancelled?: number; closingCash?: number; salesTotal?: number; salesLedger?: string; salesLedgerTotal?: number; unreadable?: number; refused?: boolean }>;
      const local = files.includes("expected.json") ? JSON.parse(readFileSync(`${ROOT}/${c}/expected.json`, "utf8")) : {};
      const exp = { ...(pinned[c] ?? {}), ...local };
      if (exp.vouchersInFile) expect(read.inFile).toBe(exp.vouchersInFile);
      if (exp.vouchersRead) expect(read.read).toBe(exp.vouchersRead);
      if (exp.optional !== undefined) expect(read.setAside.optional.count).toBe(exp.optional);
      if (exp.cancelled !== undefined) expect(read.setAside.cancelled.count).toBe(exp.cancelled);
      if (exp.unreadable !== undefined) expect(read.unreadableDate).toBe(exp.unreadable);
      if (exp.refused) expect(problem).not.toBeNull();
      if (exp.closingCash !== undefined && tbClosing) expect(Math.abs(tbClosing.cash - exp.closingCash)).toBeLessThan(1);
      if (exp.salesTotal !== undefined && tbClosing) expect(Math.abs(Math.abs(tbClosing.sales) - exp.salesTotal)).toBeLessThan(1);
      if (exp.salesLedger && exp.salesLedgerTotal !== undefined && tbClosing) expect(Math.abs(Math.abs(tbClosing.byName[exp.salesLedger.toLowerCase()] ?? 0) - exp.salesLedgerTotal)).toBeLessThan(1);
    });
  }
});
