// @vitest-environment node
import { describe, expect, it } from "vitest";
import { memoryDb } from "../../helpers/memoryDb";
import { loadWorkspace } from "@/lib/practice/workspace.server";
import type { FirmContext } from "@/lib/practice/db.server";

const ctx = { firmId: "f", firmName: "F", firmEmail: null, userId: "u", role: "owner" } as FirmContext;

/** A firm the size of the largest we have seen: 20 documents of 1,000 lines each, spread over a financial year. */
function bigFirm(docs = 20, perDoc = 1000) {
  const ca_document_extractions = Array.from({ length: docs }, (_, d) => ({
    id: `d${d}`, ca_firm_id: "f", business_id: `b${d % 4}`, original_filename: `Statement ${d}.pdf`, source_type: "upload", extracted: { source: "Manual" },
    review_state: "ok", extract_status: "parsed", side: d % 2 ? "books" : "bank", file_kind: "bank_statement", txn_count: perDoc, created_at: "2026-04-02T00:00:00Z",
  }));
  const ca_txns: Record<string, unknown>[] = [];
  for (let d = 0; d < docs; d++) for (let i = 0; i < perDoc; i++) {
    const month = (i % 12) + 1; // an even spread over twelve months
    ca_txns.push({
      id: `t${d}-${i}`, ca_firm_id: "f", extraction_id: `d${d}`, txn_date: `${month >= 4 ? 2025 : 2026}-${String(month).padStart(2, "0")}-${String((i % 27) + 1).padStart(2, "0")}`,
      description: `UPI payment to vendor ${i} reference ${d}${i}`, counterparty: `Vendor ${i % 50}`, reference: `R${d}${i}`, amount: 100 + (i % 977), direction: i % 2 ? "in" : "out",
      side: d % 2 ? "books" : "bank", match_status: i % 3 ? "matched" : "unmatched", recon_tag: null, row_index: i,
    });
  }
  const ca_clients = [0, 1, 2, 3].map((b) => ({ id: `c${b}`, business_id: `b${b}`, ca_firm_id: "f", client_name: `Client ${b}`, created_at: "2026-01-01T00:00:00Z" }));
  return { ca_document_extractions, ca_txns, ca_clients, ca_firms: [{ id: "f", firm_name: "F" }] };
}

describe("boot payload on a 20,000-line firm", () => {
  it("measures what the first screen has to carry", async () => {
    const { db } = memoryDb(bigFirm());
    const t0 = performance.now();
    const w = (await loadWorkspace(db, ctx)) as unknown as { docs: { rows: unknown[] }[] };
    const ms = performance.now() - t0;
    const lines = w.docs.reduce((n, d) => n + d.rows.length, 0);
    const bytes = JSON.stringify(w).length;
    console.log(`BOOT_BASELINE lines=${lines} bytes=${bytes} ms=${Math.round(ms)}`);
    expect(lines).toBeGreaterThan(0);
  });
});

import { loadRowsOutside } from "@/lib/practice/workspace.server";
import { mergeRows, windowOfPeriod } from "@/v2/lib/rowsMerge";

describe("start-up reads only the month on screen, and the rest completes it", () => {
  const window = { start: "2025-10-01", end: "2025-10-31" };
  it("carries a small fraction of the lines and bytes at boot", async () => {
    const { db } = memoryDb(bigFirm());
    const t0 = performance.now();
    const full = (await loadWorkspace(db, ctx)) as unknown as { docs: { rows: unknown[] }[] };
    const tFull = performance.now() - t0;
    const t1 = performance.now();
    const boot = (await loadWorkspace(db, ctx, { window })) as unknown as { docs: { rows: unknown[]; rowsPartial?: boolean; txnCount: number }[] };
    const tBoot = performance.now() - t1;
    const linesFull = full.docs.reduce((n, d) => n + d.rows.length, 0), linesBoot = boot.docs.reduce((n, d) => n + d.rows.length, 0);
    const bytesFull = JSON.stringify(full).length, bytesBoot = JSON.stringify(boot).length;
    console.log(`BOOT_WINDOWED lines=${linesBoot}/${linesFull} bytes=${bytesBoot}/${bytesFull} ms=${Math.round(tBoot)}/${Math.round(tFull)}`);
    expect(linesBoot).toBeLessThan(linesFull * 0.2);
    expect(bytesBoot).toBeLessThan(bytesFull * 0.4);
    expect(boot.docs.every((d) => d.rowsPartial === true)).toBe(true);
    expect(boot.docs[0]!.txnCount).toBe(1000);
  });
  it("completes to exactly the full set: nothing missing, nothing twice", async () => {
    const { db } = memoryDb(bigFirm(6, 240));
    const full = (await loadWorkspace(db, ctx)) as unknown as { docs: { id: string; rows: { id: string }[]; txnCount: number }[] };
    const boot = (await loadWorkspace(db, ctx, { window })) as unknown as { docs: { id: string; rows: { id: string; date: string }[]; txnCount: number }[] };
    const rest = await loadRowsOutside(db, ctx, window);
    const merged = mergeRows(boot.docs as never, rest as never) as unknown as { id: string; rows: { id: string }[]; rowsPartial?: boolean }[];
    for (const d of full.docs) {
      const m = merged.find((x) => x.id === d.id)!;
      expect(m.rows.map((r) => r.id).sort()).toEqual(d.rows.map((r) => r.id).sort());
      expect(m.rowsPartial).toBeUndefined();
    }
  });
  it("reads one document in full when its drawer opens", async () => {
    const { db } = memoryDb(bigFirm(3, 60));
    const one = await loadRowsOutside(db, ctx, { docId: "d1" });
    expect(Object.keys(one)).toEqual(["d1"]);
    expect(one["d1"]).toHaveLength(60);
  });
  it("does not merge the same line twice, and keeps lines in date order", () => {
    const d = { id: "d", txnCount: 3, rows: [{ id: "b", date: "2025-10-05" }] };
    const m = mergeRows([d], { d: [{ id: "a", date: "2025-09-30" }, { id: "b", date: "2025-10-05" }, { id: "c", date: "2025-11-02" }] });
    expect(m[0]!.rows.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(m[0]!.rowsPartial).toBeUndefined();
  });
  it("reads a month label as its first and last day", () => {
    expect(windowOfPeriod("October 2026")).toEqual({ start: "2026-10-01", end: "2026-10-31" });
    expect(windowOfPeriod("February 2028")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(windowOfPeriod("nonsense")).toBeNull();
  });
});
