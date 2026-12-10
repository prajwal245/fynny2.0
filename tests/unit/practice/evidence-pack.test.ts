/**
 * Evidence pack: the demo month (2 bank statements + Day Book) is exported and checked against a hand count.
 * 32 bank lines; 26 matched, 4 set aside, 2 open decisions on the bank side. Every line has exactly one disposition.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { memoryDb } from "../../helpers/memoryDb";
import { buildEvidence, canonical, evidenceCsv, type EvidenceInput } from "@/lib/practice/evidence/pack";

vi.mock("@/lib/practice/orchestrator.server", () => ({
  startRun: async () => "run1", finishRun: async () => undefined, afterExtraction: async () => ({ pipeline: [] }),
  afterRecon: async () => false, loadMemories: async () => [], markMemoriesApplied: async () => undefined, teachFromReview: async () => undefined,
}));
vi.mock("@/lib/practice/llm.server", () => ({ practiceLlm: () => null, withinAiCap: async () => false }));
vi.mock("@/lib/practice/ocr.server", () => ({ practiceOcr: () => null }));

const DIR = "demo/sample-pack";
const present = existsSync(`${DIR}/01_HDFC_Current_Sep2026.pdf`);
type Row = Record<string, unknown>;

describe("evidence pack: pure parts", () => {
  const base: EvidenceInput = {
    firm: "F", client: "C", period: { start: "2026-09-01", end: "2026-09-30", key: "2026-09" }, statements: [], books: [], matches: [], exceptions: [], steps: [], closeEvents: [], precision: null, notes: [],
    bank: [
      { id: "a", date: "2026-09-02", description: "=HYPERLINK(\"x\")", counterparty: null, reference: null, direction: "debit", amount: 100, status: "unmatched", tag: null, extractionId: null },
    ],
  };
  it("a line with no match, set-aside or exception is NOT hidden: it is counted as not accounted for", () => {
    const m = buildEvidence(base);
    expect(m.totals.byDisposition.not_accounted).toBe(1);
    expect(m.totals.allAccountedFor).toBe(false);
  });
  it("the same content always gives the same canonical text, whatever the key order", () => {
    expect(canonical({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonical({ a: [2, { c: 2, d: 1 }], b: 1 }));
  });
  it("a cell that starts like a formula is made harmless in the CSV", () => {
    const csv = evidenceCsv(buildEvidence(base), "h", "t");
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).not.toMatch(/,=HYPERLINK/);
  });
});

describe.skipIf(!present)("evidence pack: the demo month", () => {
  it("accounts for all 32 bank lines and the totals agree with the statements", async () => {
    const files = [{ f: "01_HDFC_Current_Sep2026.pdf", side: "bank" }, { f: "02_ICICI_Current_Sep2026.pdf", side: "bank" }, { f: "04_Tally_DayBook_Sep2026.xlsx", side: "books" }];
    const docs = files.map((x, i) => ({ id: `d${i + 1}`, ca_firm_id: "f1", business_id: "b1", original_filename: x.f, storage_path: `f1/b1/${i}-${x.f}`, side: x.side, extract_status: null, extract_attempts: 0, extracted: { source: x.side === "books" ? "Tally" : "Manual" }, uploaded_by: "u1" }));
    const blobs = Object.fromEntries(files.map((x, i) => [`f1/b1/${i}-${x.f}`, new Uint8Array(readFileSync(`${DIR}/${x.f}`))]));
    const { db, tables } = memoryDb({ ca_document_extractions: docs, ca_clients: [{ id: "row1", business_id: "b1", ca_firm_id: "f1", client_name: "Sunrise Traders Private Limited" }] }, blobs);
    const { processExtraction } = await import("@/lib/practice/documents.server");
    for (const d of docs) await processExtraction(db, d.id, { trigger: "user", userId: "u1" });
    const ctx = { firmId: "f1", firmName: "Demo CA Firm", firmEmail: null, userId: "u1", role: "owner" as const };
    const { runRecon } = await import("@/lib/practice/recon.server");
    await runRecon(db, ctx, "b1", "September 2026");

    const { makeEvidencePack } = await import("@/lib/practice/evidence/evidence.server");
    const a = await makeEvidencePack(db, ctx, "b1", "2026-09", new Date("2026-12-06T10:00:00Z"));
    const t = a.model.totals;
    if (process.env.DUMP_EVIDENCE) { (await import("node:fs")).writeFileSync(process.env.DUMP_EVIDENCE, a.csv); (await import("node:fs")).writeFileSync(process.env.DUMP_EVIDENCE + ".json", JSON.stringify(a.model)); }
    expect(t.bankLines).toBe(32);
    expect(t.byDisposition).toMatchObject({ matched: 26, set_aside: 4, not_accounted: 0 });
    expect(t.byDisposition.open + t.byDisposition.decided).toBe(2);
    expect(t.allAccountedFor).toBe(true);
    expect(t.statementsPassed).toBe(2);
    // The lines in the pack add up to the lines in the database, by count and by amount, in both directions.
    const bank = ((tables["ca_txns"] ?? []) as Row[]).filter((r) => r["side"] === "bank");
    const sum = (d: string) => Math.round(bank.filter((r) => (d === "d" ? /debit|out/i : /credit|in/i).test(String(r["direction"]))).reduce((s, r) => s + Number(r["amount"]), 0) * 100) / 100;
    expect(t.debits.amount).toBe(sum("d"));
    expect(t.credits.amount).toBe(sum("c"));
    expect(t.debits.count + t.credits.count).toBe(32);
    // The bank's own totals checks are carried into the pack as they were written.
    expect(a.model.statements.every((s) => s.checks.some((c) => /bank's own totals/i.test(c.label)))).toBe(true);
    // What the lines of each statement add up to is what the bank prints: HDFC 14 debits ₹22,24,779.21 and 12 credits ₹13,50,832.00; ICICI 3 and 3, ₹1,85,354.00 and ₹7,73,000.00.
    const ps = (n: string) => t.perStatement.find((x) => x.statement.startsWith(n))!;
    expect(ps("01_HDFC")).toMatchObject({ debits: { count: 14, amount: 2224779.21 }, credits: { count: 12, amount: 1350832 } });
    expect(ps("02_ICICI")).toMatchObject({ debits: { count: 3, amount: 185354 }, credits: { count: 3, amount: 773000 } });
    // The PDF is a real PDF, carries the hash on every page and says all 32 lines are accounted for.
    const { evidencePdf } = await import("@/lib/practice/evidence/pdf");
    const pdf = new Uint8Array(evidencePdf(a.model, a.hash, a.madeAt));
    if (process.env.DUMP_EVIDENCE) (await import("node:fs")).writeFileSync(process.env.DUMP_EVIDENCE + ".pdf", pdf);
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
    const { extractText } = await import("unpdf");
    const txt = await extractText(pdf, { mergePages: false });
    const pages = (txt.text as string[]);
    expect(pages.length).toBeGreaterThan(1);
    for (const pg of pages) expect(pg.replace(/\s+/g, "")).toContain(a.hash);
    const all = pages.join("\n");
    expect(all).toContain("Every bank line is accounted for");
    expect(all).toContain("32 bank lines in the month");
    // CSV: one data row per bank line, and the hash is in it.
    expect(a.csv).toContain(a.hash);
    expect(a.csv.split("\r\n").filter((l) => /^\d+,2026-09-/.test(l)).length).toBe(32);
    // Same month, same decisions, same hash, whenever it is made. The time is not part of it.
    const b = await makeEvidencePack(db, ctx, "b1", "2026-09", new Date("2027-01-01T00:00:00Z"));
    expect(b.hash).toBe(a.hash);
    expect(b.madeAt).not.toBe(a.madeAt);
    // The activity log gets the hash and counts, never a line of the client's data.
    const log = ((tables["ca_activity_log"] ?? []) as Row[]).filter((l) => l["action_type"] === "evidence");
    expect(log.length).toBe(2);
    expect(String(log[0]!["description"])).not.toMatch(/KAVERI|HDFC|CHQ/i);
  });
});
