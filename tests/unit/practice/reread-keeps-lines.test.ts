// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { memoryDb } from "../../helpers/memoryDb";
vi.mock("@/lib/practice/orchestrator.server", () => ({ startRun: async () => "r", finishRun: async () => undefined, afterExtraction: async () => ({ pipeline: [] }), afterRecon: async () => false, loadMemories: async () => [], markMemoriesApplied: async () => undefined, teachFromReview: async () => undefined }));
vi.mock("@/lib/practice/llm.server", () => ({ practiceLlm: () => null, withinAiCap: async () => false, residencyIndiaOnly: () => false }));
vi.mock("@/lib/practice/ocr.server", () => ({ practiceOcr: () => null }));

it("reading the same file again keeps its transaction count, so its lines stay on screen", async () => {
  const name = "hdfc_statement_sep2026.csv";
  const bytes = new Uint8Array(readFileSync(new URL(`../../../public/samples/${name}`, import.meta.url)));
  const { db, tables } = memoryDb({ ca_document_extractions: [{ id: "d1", ca_firm_id: "f1", business_id: "b1", original_filename: name, storage_path: `f1/b1/${name}`, side: "bank", extract_status: null, extract_attempts: 0, extracted: { source: "Manual" }, uploaded_by: "u1", created_at: "2026-11-20T10:00:00Z" }], ca_clients: [{ id: "c", business_id: "b1", ca_firm_id: "f1", client_name: "X" }] }, { [`f1/b1/${name}`]: bytes });
  const { processExtraction } = await import("@/lib/practice/documents.server");
  await processExtraction(db, "d1", { trigger: "user", userId: "u1" });
  const first = ((tables["ca_document_extractions"] ?? []) as { txn_count: number }[])[0]!.txn_count;
  const stored = ((tables["ca_txns"] ?? []) as unknown[]).length;
  expect(first).toBeGreaterThan(0);
  // Recon matched them; a re-read keeps matched lines and finds nothing new to insert.
  for (const t of (tables["ca_txns"] ?? []) as { match_status: string }[]) t.match_status = "matched";
  await processExtraction(db, "d1", { trigger: "retry", userId: "u1" });
  const second = ((tables["ca_document_extractions"] ?? []) as { txn_count: number }[])[0]!.txn_count;
  expect(((tables["ca_txns"] ?? []) as unknown[]).length).toBe(stored);
  expect(second).toBe(stored);
});
