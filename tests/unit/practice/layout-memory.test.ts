// @vitest-environment node
/**
 * Layout memory: after the AI reads a bank layout once and the result passes the checks, the next statement of that layout is read by
 * rules with no AI call; a layout that stops tying falls back to the AI. Uses the demo pack's own PDFs.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runExtract, type ExtractDeps, type ExtractOutcome } from "@/lib/practice/extract/pipeline";
import { layoutFingerprint, learnLayout } from "@/lib/practice/extract/layoutMemory";
import type { LayoutHint } from "@/lib/practice/extract/pdfTable";
import { pdfItems, pdfText } from "@/lib/practice/files.server";

const DIR = "demo/sample-pack";
const present = existsSync(`${DIR}/01_HDFC_Current_Sep2026.pdf`);
const file = (f: string) => new Uint8Array(readFileSync(`${DIR}/${f}`));
const base = { pdfText: (b: Uint8Array) => pdfText(b), pdfItems: (b: Uint8Array) => pdfItems(b) };
const input = (f: string) => ({ bytes: file(f), filename: f, mime: "application/pdf", side: "bank" as const, businessId: null });

/** A model that answers with the lines it is told to, in the compact format the reader asks for. It counts its calls. */
function standIn(rows: ExtractOutcome["rows"]) {
  const purposes: string[] = [];
  const llm = { json: async (req: { purpose: string }) => { purposes.push(req.purpose); return { data: { k: "bank_statement", r: rows.map((r) => [r.date, r.amount, r.direction, r.description ?? "", r.balance ?? null, null]) }, provider: "stand-in", model: "stand-in", latency_ms: 1, raw: "{}", usage: { input_tokens: 1, output_tokens: 1 } }; } };
  // Reading calls only: a second opinion on the category of an unclear narration (extract_classify) is a different job from reading the statement.
  return { llm: llm as unknown as ExtractDeps["llm"], calls: () => purposes.filter((p) => /^extract_read/.test(p)).length };
}

describe.skipIf(!present)("layout memory", () => {
  it("two statements of one layout share a fingerprint; moving the headings changes it", async () => {
    const a = layoutFingerprint(await pdfItems(file("01_HDFC_Current_Sep2026.pdf")));
    const b = layoutFingerprint(await pdfItems(file("03_HDFC_Current_Sep2026_one_line_missing.pdf")));
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).toBe(b);
    const moved = (await pdfItems(file("01_HDFC_Current_Sep2026.pdf"))).map((p) => p.map((i) => (/^(Date|Narration|Withdrawal Amt\.|Deposit Amt\.|Closing Balance)$/.test(i.str) ? { ...i, x: i.x + 25 } : i)));
    expect(layoutFingerprint(moved)).not.toBe(a);
  });

  it("the stored layout is positions and a fingerprint only: no text, no amounts", async () => {
    const items = await pdfItems(file("01_HDFC_Current_Sep2026.pdf"));
    const truth = await runExtract(input("01_HDFC_Current_Sep2026.pdf"), { llm: null, ...base });
    const hint = learnLayout(items, truth.rows)!;
    expect(hint).toBeTruthy();
    expect(Object.keys(hint).sort()).toEqual(["balanceAt", "dateAt", "edge", "money", "v"]);
    expect(JSON.stringify(hint)).not.toMatch(/SHARMA|NEFT|350000|Sunrise/i);
  });

  it("first statement: read by the AI, layout learned. Second statement of that layout: read by rules, zero AI calls", async () => {
    const truth = await runExtract(input("01_HDFC_Current_Sep2026.pdf"), { llm: null, ...base });
    expect(truth.readBy).toBe("rules");
    const remembered = new Map<string, LayoutHint>();
    const layouts = { find: async (fp: string) => remembered.get(fp) ?? null };

    // Pass 1: the general rule readers are off (as for a layout they cannot read), so the model reads it. It is a stand-in that gives the true lines.
    const m1 = standIn(truth.rows);
    const first = await runExtract(input("01_HDFC_Current_Sep2026.pdf"), { llm: m1.llm, ...base, layouts, heuristicsOff: true });
    expect(first.readBy).toBe("ai");
    expect(m1.calls()).toBeGreaterThan(0);
    expect(first.layoutCandidate).toBeTruthy();
    remembered.set(first.layoutCandidate!.fingerprint, first.layoutCandidate!.hint);

    // Pass 2: a different statement in the same layout (the ICICI one has other lines and its own totals). The model must not be called.
    const m2 = standIn([]);
    const second = await runExtract(input("02_ICICI_Current_Sep2026.pdf"), { llm: m2.llm, ...base, layouts, heuristicsOff: true });
    expect(second.layoutMiss?.reason).toBeUndefined();
    expect(m2.calls()).toBe(0);
    expect(second.readBy).toBe("rules_remembered");
    expect(second.aiCalls.filter((c) => /^extract_read/.test(c.purpose)).length).toBe(0);
    expect(second.rows.length).toBe(6);
    // And it reads what the rules read without memory: same dates, amounts, directions.
    const plain = await runExtract(input("02_ICICI_Current_Sep2026.pdf"), { llm: null, ...base });
    const key = (o: ExtractOutcome) => o.rows.map((r) => `${r.date}|${r.amount}|${r.direction}`).sort();
    expect(key(second)).toEqual(key(plain));
  });

  it("a statement that does not tie to the bank's own totals is not read from memory: it goes to the AI", async () => {
    const truth = await runExtract(input("01_HDFC_Current_Sep2026.pdf"), { llm: null, ...base });
    const hint = learnLayout(await pdfItems(file("01_HDFC_Current_Sep2026.pdf")), truth.rows)!;
    // The copy with one line missing: the bank prints 14 debits, the layout gives 13. The memory must not hide that.
    const m = standIn([]);
    const out = await runExtract(input("03_HDFC_Current_Sep2026_one_line_missing.pdf"), { llm: m.llm, ...base, layouts: { find: async () => hint }, heuristicsOff: true });
    expect(out.layoutMiss?.reason).toMatch(/balance|debit/i);
    expect(out.readBy).not.toBe("rules_remembered");
    expect(m.calls()).toBeGreaterThan(0);
  });

  it("a remembered layout that stops fitting is dropped and the statement goes to the AI", async () => {
    const truth = await runExtract(input("01_HDFC_Current_Sep2026.pdf"), { llm: null, ...base });
    const hdfc = learnLayout(await pdfItems(file("01_HDFC_Current_Sep2026.pdf")), truth.rows)!;
    // The bank keeps its headings but moves the money columns in the body (a redesign). The old positions no longer fit.
    const drifted = async (b: Uint8Array) => (await pdfItems(b)).map((p) => p.map((i) => (/^[\d,]+\.\d{2}$/.test(i.str) ? { ...i, x: i.x + 40 } : i)));
    const layouts = { find: async () => hdfc };
    const m = standIn(truth.rows);
    const out = await runExtract(input("01_HDFC_Current_Sep2026.pdf"), { llm: m.llm, ...base, pdfItems: drifted, layouts, heuristicsOff: true });
    expect(out.layoutMiss?.reason).toBeTruthy();
    expect(out.readBy).toBe("ai");
    expect(m.calls()).toBeGreaterThan(0);
  });

  it("without layout memory switched on, nothing changes: rules read it, readBy says so", async () => {
    const out = await runExtract(input("01_HDFC_Current_Sep2026.pdf"), { llm: null, ...base });
    expect(out.readBy).toBe("rules");
    expect(out.layoutCandidate).toBeUndefined();
    expect(out.rows.length).toBe(26);
  });
});

describe("layout memory: the store", () => {
  const hint: LayoutHint = { v: 1, dateAt: 30, edge: "right", money: [{ at: 500, dir: "out" }, { at: 595, dir: "in" }], balanceAt: 700 };
  it("remembers a layout only when the statement passed its checks; one firm cannot see another's", async () => {
    const { memoryDb } = await import("../../helpers/memoryDb");
    const { findLayout, recordLayoutUse } = await import("@/lib/practice/layoutStore.server");
    const { db, tables } = memoryDb({ ca_statement_layouts: [] });
    const cand = { readBy: "ai" as const, layoutCandidate: { fingerprint: "abc", hint } };
    await recordLayoutUse(db, "f1", cand, false);
    expect(await findLayout(db, "f1", "abc")).toBeNull();
    await recordLayoutUse(db, "f1", cand, true);
    expect(await findLayout(db, "f1", "abc")).toEqual(hint);
    expect(await findLayout(db, "f2", "abc")).toBeNull();
    // What is stored is the fingerprint and positions: no text.
    expect(JSON.stringify(tables["ca_statement_layouts"])).not.toMatch(/SHARMA|NEFT|Sunrise/i);
  });
  it("two statements in a row that do not tie drop the layout, so the AI reads it again; one miss does not", async () => {
    const { memoryDb } = await import("../../helpers/memoryDb");
    const { findLayout, recordLayoutUse } = await import("@/lib/practice/layoutStore.server");
    const { db } = memoryDb({ ca_statement_layouts: [] });
    await recordLayoutUse(db, "f1", { readBy: "ai", layoutCandidate: { fingerprint: "abc", hint } }, true);
    const miss = { readBy: "ai" as const, layoutMiss: { fingerprint: "abc", reason: "debit count differs" } };
    await recordLayoutUse(db, "f1", miss, false);
    expect(await findLayout(db, "f1", "abc")).toEqual(hint);
    await recordLayoutUse(db, "f1", miss, false);
    expect(await findLayout(db, "f1", "abc")).toBeNull();
    // Read by the AI again and it passes: remembered again.
    await recordLayoutUse(db, "f1", { readBy: "ai", layoutCandidate: { fingerprint: "abc", hint } }, true);
    expect(await findLayout(db, "f1", "abc")).toEqual(hint);
  });
  it("a missing table is not an error: nothing is remembered and statements are read as before", async () => {
    const { findLayout, recordLayoutUse } = await import("@/lib/practice/layoutStore.server");
    const broken = { from: () => { throw new Error("relation does not exist"); } } as never;
    expect(await findLayout(broken, "f1", "abc")).toBeNull();
    await expect(recordLayoutUse(broken, "f1", { readBy: "ai", layoutCandidate: { fingerprint: "abc", hint } }, true)).resolves.toBeUndefined();
  });
});
