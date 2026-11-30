// @vitest-environment node
// Measures the ledger suggestion on a client's own data: statement lines are imported, matched to the Tally Day Book, and the ledger
// we would suggest is compared with the ledger the accountant actually used. Needs SATKAARIKA_DIR (statements, Day Book) and SATKAARIKA_DRIVE (masters).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { it, vi } from "vitest";
import { memoryDb } from "../../helpers/memoryDb";
vi.mock("@/lib/practice/orchestrator.server", () => ({ startRun: async () => "r", finishRun: async () => undefined, afterExtraction: async () => ({ pipeline: [] }), afterRecon: async () => false, loadMemories: async () => [], markMemoriesApplied: async () => undefined, teachFromReview: async () => undefined }));
vi.mock("@/lib/practice/llm.server", () => ({ practiceLlm: () => null, withinAiCap: async () => false, residencyIndiaOnly: () => false }));
vi.mock("@/lib/practice/ocr.server", () => ({ practiceOcr: () => null }));
const BASE = process.env.SATKAARIKA_DIR ?? "";
const DRIVE = process.env.SATKAARIKA_DRIVE ?? "";
it.skipIf(!BASE || !DRIVE || !existsSync(DRIVE))("ledger sorting after statement import, against the ledgers the accountant used", async () => {
  const files: [string, string][] = [];
  for (const f of readdirSync(`${BASE}/real`)) if (/^Satkaarika\|\|CA |^Satkaarika\|\|CC /.test(f)) files.push([`${BASE}/real/${f}`, f.split("||").slice(1).join("||")]);
  files.push([`${DRIVE}/Satkaarika - Day Book FY 2025-26.xlsx`, "Satkaarika - Day Book FY 2025-26.xlsx"]);
  const docs = files.map(([, n], i) => ({ id: `d${i + 1}`, ca_firm_id: "f1", business_id: "b1", original_filename: n, storage_path: `f1/b1/${i}-${n}`, side: /Day Book/.test(n) ? "books" : "bank", extract_status: null, extract_attempts: 0, extracted: { source: /Day Book/.test(n) ? "Tally" : "Manual" }, uploaded_by: "u1", created_at: "2026-11-20T10:00:00Z" }));
  const blobs = Object.fromEntries(files.map(([p], i) => [`f1/b1/${i}-${files[i]![1]}`, new Uint8Array(readFileSync(p))]));
  const { db, tables } = memoryDb({ ca_document_extractions: docs, ca_clients: [{ id: "row1", business_id: "b1", ca_firm_id: "f1", client_name: "Satkaarika Enterprises Pvt Ltd" }] }, blobs);
  const { processExtraction } = await import("@/lib/practice/documents.server");
  for (const d of docs) { try { await processExtraction(db, d.id, { trigger: "user", userId: "u1" }); } catch (e) { console.log("LS extract ERR", d.original_filename, (e as Error).message); } }
  const ctx = { firmId: "f1", firmName: "F", firmEmail: null, userId: "u1", role: "owner" as const };
  const { runRecon } = await import("@/lib/practice/recon.server");
  const r = await runRecon(db, ctx, "b1", { start: "2025-04-01", end: "2026-03-31" });
  console.log("LS recon", r.message?.slice(0, 160));
  const txns = (tables["ca_txns"] ?? []) as Record<string, unknown>[];
  const byId = new Map(txns.map((t) => [String(t["id"]), t]));
  const matches = (tables["ca_recon_matches"] ?? []) as { bank_txn_id: string; book_txn_ids: string[] }[];
  const XLSX = await import("xlsx");
  const wb = XLSX.read(new Uint8Array(readFileSync(`${DRIVE}/Satkaarika - Trial Balance and Ledger Masters FY 2025-26.xlsx`)), { type: "array", raw: false });
  const masters = XLSX.utils.sheet_to_json<string[]>(wb.Sheets["Ledger Masters"]!, { header: 1, raw: false, defval: "" }).slice(4).map((x) => String(x[0]).trim()).filter(Boolean);
  const { suggestLedger } = await import("@/lib/practice/tallyLedgerSuggest");
  const tally = { suggest: 0, uncertain: 0, none: 0, right: 0, wrong: 0, total: 0 };
  const wrong: string[] = [];
  for (const m of matches) {
    const b = byId.get(m.bank_txn_id);
    const bk = m.book_txn_ids.map((i) => byId.get(i)).filter(Boolean)[0];
    if (!b || !bk) continue;
    const truth = String(bk["counterparty"] ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim();
    if (!truth || /bank|cash/i.test(truth) && !/charges|interest/i.test(truth)) continue;
    tally.total++;
    const s = suggestLedger({ counterparty: (b["counterparty"] as string) ?? null, description: (b["description"] as string) ?? null, reference: null, direction: b["direction"] === "credit" || b["direction"] === "in" ? "in" : "out" }, masters, undefined, "Satkaarika Enterprises Private Limited");
    tally[s.kind]++;
    if (s.kind === "suggest") { if (s.ledger.toLowerCase() === truth.toLowerCase()) tally.right++; else { tally.wrong++; if (wrong.length < 8) wrong.push(`${String(b["description"]).slice(0, 50)} -> ${s.ledger} (accountant: ${truth})`); } }
  }
  for (const m of matches.slice(0, 400).filter((_, i) => i % 9 === 0)) { const b = byId.get(m.bank_txn_id)!; const bk = byId.get(m.book_txn_ids[0]!)!; console.log("LS ex", JSON.stringify({ d: b["description"], cp: b["counterparty"], dir: b["direction"], ref: b["reference"] }), "=>", bk["counterparty"], "|", String(bk["description"]).slice(0, 60)); }
  console.log("LS result", JSON.stringify(tally));
  for (const w of wrong) console.log("LS wrong", w);
  const bankTxns = txns.filter((t) => t["side"] === "bank").length;
  console.log("LS bank lines", bankTxns, "matched", matches.length);
}, 300000);
