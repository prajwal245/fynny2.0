// @vitest-environment node
/**
 * Day 6 measurement on real Day Books: for every bank line that the reconciliation paired with a book entry, the ledger the accountant used is the truth.
 * Lines are taken in date order, and the advice may only learn from EARLIER lines. Counts only are printed.
 *   REAL_STATEMENTS=/tmp/real2/all npx vitest run tests/unit/practice/ledger-advice-real.test.ts
 */
import { existsSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { reconCase } from "./real-recon.test";
import { adviseLedger, historyEntry, type HistoryEntry } from "@/lib/practice/ledgerAdvice";

vi.mock("@/lib/practice/orchestrator.server", () => ({ startRun: async () => "r", finishRun: async () => undefined, afterExtraction: async () => ({ pipeline: [] }), afterRecon: async () => false, loadMemories: async () => [], markMemoriesApplied: async () => undefined, teachFromReview: async () => undefined }));
vi.mock("@/lib/practice/llm.server", () => ({ practiceLlm: () => null, withinAiCap: async () => false }));
vi.mock("@/lib/practice/ocr.server", () => ({ practiceOcr: () => null }));

const REAL = process.env["REAL_STATEMENTS"];
type Row = Record<string, unknown>;

async function measure(client: string, banks: string[], books: string[], range: { start: string; end: string }) {
  const r = await reconCase(client, banks, books, range);
  const byId = new Map(r.txns.map((t) => [String(t["id"]), t]));
  const pairs = (r.matches as { bank_txn_id: string; book_txn_ids: string[]; status?: string }[])
    .filter((m) => m.status !== "reversed" && m.book_txn_ids?.length === 1)
    .map((m) => ({ b: byId.get(m.bank_txn_id) as Row | undefined, k: byId.get(m.book_txn_ids[0]!) as Row | undefined }))
    .filter((p): p is { b: Row; k: Row } => Boolean(p.b && p.k))
    .map((p) => ({ b: p.b, truth: String(p.k["counterparty"] ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim() }))
    .filter((p) => p.truth && !/^(bank|cash)\b/i.test(p.truth))
    .sort((x, y) => String(x.b["txn_date"]).localeCompare(String(y.b["txn_date"])));
  // The company's ledgers: the party names the accountant used (the books' own list), since a Tally list is not in the folder.
  const universe = [...new Set(pairs.map((p) => p.truth))];
  const history: HistoryEntry[] = [];
  const dbg: string[] = [];
  const m = { lines: 0, withEarlier: 0, firstRight: 0, offered: 0, offeredRight: 0, top3Right: 0, decide: 0, gst: 0, tds: 0 };
  for (const p of pairs) {
    const dir = p.b["direction"] === "credit" || p.b["direction"] === "in" ? "in" : "out";
    const amount = Number(p.b["amount"]);
    const hasEarlier = history.some((h) => h.ledger === p.truth);
    const a = adviseLedger({ counterparty: (p.b["counterparty"] as string) ?? null, description: (p.b["description"] as string) ?? null, reference: null, direction: dir, amount }, universe, { history, own: client });
    m.lines++;
    if (a.gst) m.gst++;
    if (a.tds) m.tds++;
    if (hasEarlier) {
      // A line "with an earlier similar entry": the same ledger was used for a line from the same payee earlier.
      const w = historyEntry({ direction: dir, ledger: p.truth, amount, counterparty: (p.b["counterparty"] as string) ?? null, description: (p.b["description"] as string) ?? null });
      const similar = history.some((h) => h.ledger === p.truth && h.direction === dir && w.words.some((x) => h.words.some((y) => x === y || (x.length >= 4 && (y.startsWith(x) || x.startsWith(y))))));
      if (similar) {
        m.withEarlier++;
        if (a.options[0]?.ledger === p.truth) m.firstRight++; else if (process.env['ADVICE_DEBUG'] && dbg.length < 400) dbg.push(`${String(p.b['description']).slice(0,70)} | counterparty=${p.b['counterparty']} => ${a.options.map((o) => o.ledger + ':' + o.confidence + ':' + o.source).join(' ; ') || '(none)'} | truth=${p.truth}`);
        if (a.options.some((o) => o.ledger === p.truth)) m.top3Right++;
        if (a.decision === "suggest") { m.offered++; if (a.options[0]?.ledger === p.truth) m.offeredRight++; } else m.decide++;
      }
    }
    history.push(historyEntry({ direction: dir, ledger: p.truth, amount, counterparty: (p.b["counterparty"] as string) ?? null, description: (p.b["description"] as string) ?? null }));
  }
  for (const d of dbg) console.log('ADV-WRONG', d);
  return m;
}

describe.skipIf(!REAL || !existsSync(REAL ?? ""))("ledger advice on real Day Books", { timeout: 900_000 }, () => {
  const f = (n: string) => Boolean(REAL && existsSync(`${REAL}/${n}`));
  it.skipIf(!f("Satkaarika||CA 7856871247.pdf") || !f("Satkaarika||BOOKS||Day Book.xlsx"))("Satkaarika, full year", async () => {
    const m = await measure("Satkaarika Enterprises", ["Satkaarika||CA 7856871247.pdf"], ["Satkaarika||BOOKS||Day Book.xlsx"], { start: "2025-04-01", end: "2026-03-31" });
    console.log("ADVICE Satkaarika", JSON.stringify(m), `first-suggestion right ${(100 * m.firstRight / Math.max(1, m.withEarlier)).toFixed(1)}%`);
    // A small, tidy ledger set: too few repeat lines to judge, so it is reported and not asserted.
    expect(m.lines).toBeGreaterThan(0);
  });
  it.skipIf(!f("SSSL||ICICI_1053_AprJun25.pdf") || !f("SSSL||BOOKS||DayBook.xlsx"))("SSSL, April to June", async () => {
    const m = await measure("Sri Satyanarayana Swamy Logistics", ["SSSL||ICICI_1053_AprJun25.pdf", "SSSL||HDFC_2932.pdf", "SSSL||UBI_1967.pdf", "SSSL||Kotak_3368.pdf"], ["SSSL||BOOKS||DayBook.xlsx"], { start: "2025-04-01", end: "2025-06-30" });
    console.log("ADVICE SSSL", JSON.stringify(m), `first-suggestion right ${(100 * m.firstRight / Math.max(1, m.withEarlier)).toFixed(1)}%`);
    expect(m.withEarlier).toBeGreaterThan(500);
    // What the product commits to ("suggest") is right at least 9 times in 10; the rest is marked "decide". The overall first-option figure is a floor, not a promise.
    expect(m.offeredRight / m.offered).toBeGreaterThanOrEqual(0.9);
    expect(m.firstRight / m.withEarlier).toBeGreaterThanOrEqual(0.8);
  });
});
