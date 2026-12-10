import { describe, expect, it, vi } from "vitest";
import { memoryDb } from "../../helpers/memoryDb";
vi.mock("@/lib/practice/orchestrator.server", () => ({
  startRun: async () => "r",
  finishRun: async () => undefined,
  afterExtraction: async () => ({ pipeline: [] }),
  afterRecon: async () => false,
  loadMemories: async () => [],
  markMemoriesApplied: async () => undefined,
  teachFromReview: async () => undefined,
}));
vi.mock("@/lib/practice/llm.server", () => ({ practiceLlm: () => null, withinAiCap: async () => false }));
vi.mock("@/lib/practice/ocr.server", () => ({ practiceOcr: () => null }));

const CSV = [
  "Txn Date,Value Date,Description,Cheque No,Debit,Credit,Balance",
  "01/04/2025,01/04/2025,UPI/ABC TRADERS,,5000.00,0.00,95000.00",
  "02/04/2025,02/04/2025,NEFT/SHARMA AND CO,,0.00,25000.00,120000.00",
  "03/04/2025,03/04/2025,CHQ PAID 1001,1001,10000.00,0.00,110000.00",
  "04/04/2025,04/04/2025,IMPS/RAVI,,2000.00,0.00,108000.00",
].join("\n");
const ctx = { firmId: "f", userId: "u", role: "owner" } as never;

function world(side: "bank" | "books") {
  const file = "kvb statement.csv";
  const doc = { id: "d1", ca_firm_id: "f", business_id: "b", original_filename: file, storage_path: `f/b/${file}`, side, extract_status: "parsed", extract_attempts: 0, extracted: { source: "Manual" }, uploaded_by: "u", source_type: "upload" };
  return memoryDb(
    { ca_document_extractions: [doc], ca_clients: [{ id: "c", business_id: "b", ca_firm_id: "f", client_name: "Srinu Ramesh" }] },
    { [`f/b/${file}`]: new TextEncoder().encode(CSV) },
  );
}

describe("moving a file to the other side and reading it again", () => {
  it("replaces the old rows instead of skipping them as duplicates of themselves", async () => {
    const { db, tables } = world("books");
    const { processExtraction, assignDocument } = await import("@/lib/practice/documents.server");
    await processExtraction(db, "d1", { trigger: "user", userId: "u" });
    // The rows as they were stored when the file was (wrongly) read as books.
    const before = (tables["ca_txns"] ?? []) as Record<string, unknown>[];
    expect(before.length).toBeGreaterThan(0);
    await assignDocument(db, ctx, "d1", "b", "bank");
    const after = (tables["ca_txns"] ?? []) as Record<string, unknown>[];
    expect(after.length).toBe(4);
    expect(after.every((t) => t["side"] === "bank")).toBe(true);
    const doc = (tables["ca_document_extractions"] as Record<string, unknown>[])[0]!;
    expect(doc["side"]).toBe("bank");
    expect(doc["duplicate_count"]).toBe(0);
    expect((doc["extracted"] as { side_by?: string }).side_by).toBe("person");
  });

  it("refuses to move a file whose lines are already matched, and says why", async () => {
    const { db, tables } = world("bank");
    const { processExtraction, assignDocument } = await import("@/lib/practice/documents.server");
    await processExtraction(db, "d1", { trigger: "user", userId: "u" });
    for (const t of (tables["ca_txns"] ?? []) as Record<string, unknown>[]) t["match_status"] = "matched";
    await expect(assignDocument(db, ctx, "d1", "b", "books")).rejects.toThrow(/Reverse those matches/);
  });
});
