// @vitest-environment node
// Runs the year-end checks on the client's own files. Set SATKAARIKA_DRIVE to a folder holding the Day Book, Trial Balance and GSTR-1 files.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { memoryDb } from "../../helpers/memoryDb";
vi.mock("@/lib/practice/orchestrator.server", () => ({ startRun: async () => "r", finishRun: async () => undefined, afterExtraction: async () => ({ pipeline: [] }), afterRecon: async () => false, loadMemories: async () => [], markMemoriesApplied: async () => undefined, teachFromReview: async () => undefined }));
const DIR = process.env.SATKAARIKA_DRIVE ?? "";
it.skipIf(!DIR || !existsSync(DIR))("year-end checks on Satkaarika's real files", async () => {
  const names = ["Satkaarika - Day Book FY 2025-26.xlsx", "Satkaarika - Trial Balance and Ledger Masters FY 2025-26.xlsx", "GSTR-1 FY 2025-26.xlsx"];
  const docs = names.map((n, i) => ({ id: `d${i}`, ca_firm_id: "f1", business_id: "b1", original_filename: n, storage_path: `f1/b1/${n}`, side: /Day Book/.test(n) ? "books" : null, extract_status: "done", extracted: { source: "Tally" }, created_at: "2026-11-20T10:00:00Z" }));
  const blobs = Object.fromEntries(names.map((n) => [`f1/b1/${n}`, new Uint8Array(readFileSync(`${DIR}/${n}`))]));
  const { db } = memoryDb({ ca_document_extractions: docs, ca_clients: [{ id: "c1", business_id: "b1", ca_firm_id: "f1", client_name: "Satkaarika Enterprises Private Limited", entity_type: "company" }] }, blobs);
  const ctx = { firmId: "f1", firmName: "F", firmEmail: null, userId: "u1", role: "owner" as const };
  const { clientYearChecks } = await import("@/lib/practice/yearChecks.server");
  const r = await clientYearChecks(db, ctx, "b1");
  writeFileSync(`${DIR}/year-result.json`, JSON.stringify(r, null, 1));
  for (const c of r.checks) console.log("REAL", c.id, c.status, c.rows.length, "|", c.summary.slice(0, 200));
  expect(r.checks.length).toBe(7);
}, 120000);
