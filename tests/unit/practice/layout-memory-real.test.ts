// @vitest-environment node
/**
 * Layout memory on real bank statements (not in the repo). Set REAL_STATEMENTS to the folder. For each statement the AI would read,
 * the rules with the learned layout must give back exactly the same lines, with no reading call. Layouts that cannot be learned stay on
 * the existing path: that is counted, not hidden.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runExtract } from "@/lib/practice/extract/pipeline";
import { layoutFingerprint, learnLayout } from "@/lib/practice/extract/layoutMemory";
import { pdfItems, pdfText } from "@/lib/practice/files.server";

const DIR = process.env.REAL_STATEMENTS ?? "";
const FILES = ["SSSL||HDFC_2932.pdf", "SSSL||Kotak_3368.pdf", "SSSL||UBI_1967.pdf"];
const have = Boolean(DIR) && FILES.every((f) => existsSync(`${DIR}/${f}`));
const base = { pdfText: (b: Uint8Array) => pdfText(b), pdfItems: (b: Uint8Array) => pdfItems(b) };

describe.skipIf(!have)("layout memory on real statements", () => {
  it.each(FILES)("%s: learned from one read, then read by rules with the same lines and no reading call", async (f) => {
    const bytes = new Uint8Array(readFileSync(`${DIR}/${f}`));
    const input = { bytes, filename: f, mime: "application/pdf", side: "bank" as const, businessId: null };
    const truth = await runExtract(input, { llm: null, ...base });
    const items = await pdfItems(bytes);
    const fp = layoutFingerprint(items)!;
    const hint = learnLayout(items, truth.rows)!;
    expect(fp && hint).toBeTruthy();
    let reads = 0;
    const llm = { json: async (r: { purpose: string }) => { if (/^extract_read/.test(r.purpose)) reads++; return { data: {}, provider: "x", model: "x", latency_ms: 1, raw: "{}", usage: { input_tokens: 0, output_tokens: 0 } }; } };
    const out = await runExtract(input, { llm: llm as never, ...base, layouts: { find: async (x) => (x === fp ? hint : null) }, heuristicsOff: true });
    expect(out.layoutMiss?.reason).toBeUndefined();
    expect(out.readBy).toBe("rules_remembered");
    expect(reads).toBe(0);
    const key = (o: typeof out) => o.rows.map((r) => `${r.date}|${r.amount}|${r.direction}`).sort();
    expect(key(out)).toEqual(key(truth));
  }, 120000);
});
