// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { memoryDb } from "../../helpers/memoryDb";

vi.mock("@/lib/practice/orchestrator.server", () => ({ startRun: async () => "r", finishRun: async () => undefined, afterExtraction: async () => ({ pipeline: [] }), afterRecon: async () => false, loadMemories: async () => [], markMemoriesApplied: async () => undefined, teachFromReview: async () => undefined }));
vi.mock("@/lib/practice/llm.server", () => ({ practiceLlm: () => null, withinAiCap: async () => false }));
vi.mock("@/lib/practice/ocr.server", () => ({ practiceOcr: () => null }));

const DIR = "demo/sample-pack";
const present = existsSync(`${DIR}/01_HDFC_Current_Sep2026.pdf`);
const FIRM = "f1", BIZ = "b1", OTHER = "b2";
type Row = Record<string, unknown>;

async function world() {
  const files = [{ f: "01_HDFC_Current_Sep2026.pdf", side: "bank" }, { f: "02_ICICI_Current_Sep2026.pdf", side: "bank" }, { f: "04_Tally_DayBook_Sep2026.xlsx", side: "books" }];
  const docs = files.map((x, i) => ({ id: `d${i + 1}`, ca_firm_id: FIRM, business_id: BIZ, original_filename: x.f, storage_path: `${FIRM}/${BIZ}/${i}-${x.f}`, side: x.side, extract_status: null, extract_attempts: 0, extracted: { source: x.side === "books" ? "Tally" : "Manual" }, uploaded_by: "u1", created_at: "2026-10-02T10:00:00Z" }));
  const blobs = Object.fromEntries(files.map((x, i) => [`${FIRM}/${BIZ}/${i}-${x.f}`, new Uint8Array(readFileSync(`${DIR}/${x.f}`))]));
  const { db, tables } = memoryDb({
    ca_document_extractions: docs,
    ca_clients: [{ id: "row1", business_id: BIZ, ca_firm_id: FIRM, client_name: "Sunrise Traders Private Limited", client_status: "active" }, { id: "row2", business_id: OTHER, ca_firm_id: FIRM, client_name: "Another Client Pvt Ltd", client_status: "active" }],
    ca_firms: [{ id: FIRM, firm_name: "Rao & Associates" }],
    ca_document_requests: [{ id: "rq1", ca_firm_id: FIRM, business_id: BIZ, title: "Purchase invoices", period: "2026-09", status: "open" }, { id: "rq2", ca_firm_id: FIRM, business_id: OTHER, title: "Secret other-client request", period: "2026-09", status: "open" }],
  }, blobs);
  const { processExtraction } = await import("@/lib/practice/documents.server");
  for (const d of docs) await processExtraction(db, d.id, { trigger: "user", userId: "u1" });
  const { runRecon } = await import("@/lib/practice/recon.server");
  await runRecon(db, { firmId: FIRM, firmName: "Firm", firmEmail: null, userId: "u1", role: "owner" as const }, BIZ, "September 2026");
  return { db, tables };
}

describe.skipIf(!present)("client status page", () => {
  it("shows the month's reconciled share and what is missing, from the same data as the Close step", async () => {
    const { db, tables } = await world();
    const { createUploadLink, linkInfo } = await import("@/lib/practice/uploadLinks.server");
    const made = (await createUploadLink(db, { firmId: FIRM, businessId: BIZ, requestId: "rq1" }))!;
    for (const l of tables["ca_upload_links"] as Row[]) { l["files_uploaded"] ??= 0; l["max_files"] ??= 20; }
    const info = await linkInfo(db, made.token);
    expect(info.ok).toBe(true);
    if (!info.ok) return;
    const s = info.status!;
    expect(s.monthKey).toBe("2026-09");
    // The bank-line count is the Close step's own, and the percentage is matched over the lines that needed matching.
    const { clientClose } = await import("@/lib/practice/close/close.server");
    const close = await clientClose(db, { firmId: FIRM, firmName: "", firmEmail: null, userId: "u1", role: "owner" } as never, BIZ, "2026-09");
    expect(s.bankLines).toBe(close!.bankLines);
    const bank = (tables["ca_txns"] as Row[]).filter((t) => t["side"] === "bank" && t["match_status"] !== "ignored");
    const done = bank.filter((t) => t["match_status"] === "matched").length;
    expect(s.reconciledLines).toBe(done);
    expect(s.reconciledPct).toBe(Math.round((done / bank.length) * 100));
    expect(s.missing).toContain("Purchase invoices (2026-09)");
  });

  it("shows nothing outside its client: no other client's request, no amounts, no internal fields", async () => {
    const { db, tables } = await world();
    const { createUploadLink, linkInfo } = await import("@/lib/practice/uploadLinks.server");
    const made = (await createUploadLink(db, { firmId: FIRM, businessId: BIZ, requestId: "rq1" }))!;
    for (const l of tables["ca_upload_links"] as Row[]) { l["files_uploaded"] ??= 0; l["max_files"] ??= 20; }
    const info = await linkInfo(db, made.token);
    const text = JSON.stringify(info);
    expect(text).not.toMatch(/Secret other-client/);
    expect(text).not.toMatch(/Another Client/);
    if (info.ok) expect(Object.keys(info.status!).sort()).toEqual(["bankLines", "missing", "monthKey", "monthLabel", "received", "reconciledLines", "reconciledPct"]);
    // No rupee amount of any bank line appears in what the client is sent.
    for (const t of (tables["ca_txns"] as Row[]).slice(0, 40)) expect(text).not.toContain(String(Number(t["amount"]).toFixed(2)));
  });

  it("expires with the link", async () => {
    const { db, tables } = await world();
    const { createUploadLink, linkInfo, LINK_DAYS } = await import("@/lib/practice/uploadLinks.server");
    const made = (await createUploadLink(db, { firmId: FIRM, businessId: BIZ, requestId: "rq1" }))!;
    for (const l of tables["ca_upload_links"] as Row[]) { l["files_uploaded"] ??= 0; l["max_files"] ??= 20; }
    const later = new Date(Date.now() + (LINK_DAYS + 1) * 86_400_000);
    expect(await linkInfo(db, made.token, later)).toEqual({ ok: false, reason: "expired" });
    for (const l of tables["ca_upload_links"] as Row[]) l["revoked_at"] = new Date().toISOString();
    expect(await linkInfo(db, made.token)).toEqual({ ok: false, reason: "invalid" });
  });

  it("a partner can turn it off for one client; a non-partner cannot", async () => {
    const { db, tables } = await world();
    const { setClientStatusPage } = await import("@/lib/practice/clientStatus.server");
    const { createUploadLink, linkInfo } = await import("@/lib/practice/uploadLinks.server");
    const made = (await createUploadLink(db, { firmId: FIRM, businessId: BIZ, requestId: "rq1" }))!;
    for (const l of tables["ca_upload_links"] as Row[]) { l["files_uploaded"] ??= 0; l["max_files"] ??= 20; }
    const member = { firmId: FIRM, firmName: "", firmEmail: null, userId: "u9", role: "member" } as never;
    await expect(setClientStatusPage(db, member, BIZ, false)).rejects.toThrow(/Only a partner/);
    await setClientStatusPage(db, { firmId: FIRM, firmName: "", firmEmail: null, userId: "u1", role: "owner" } as never, BIZ, false);
    const off = await linkInfo(db, made.token);
    expect(off.ok && off.status).toBeNull();
    // The link itself still works for uploading.
    expect(off.ok).toBe(true);
    await setClientStatusPage(db, { firmId: FIRM, firmName: "", firmEmail: null, userId: "u1", role: "owner" } as never, BIZ, true);
    const on = await linkInfo(db, made.token);
    expect(on.ok && on.status).toBeTruthy();
  });
});
