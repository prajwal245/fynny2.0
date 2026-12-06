// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readInvoiceFile } from "@/lib/practice/invoice/readFile.server";
import { proveInvoice, toGstInvoice, type InvoiceRead } from "@/lib/practice/invoice/read";
import { reconcileGstr2b } from "@/lib/practice/gst/reconcile";
import { readGstr2bJson } from "@/lib/practice/gst/invoices";
import type { LlmClient } from "@/lib/practice/extract/pipeline";

const DIR = "tests/fixtures/invoices";
const file = (n: string) => new Uint8Array(readFileSync(`${DIR}/${n}`));
const OWN = "37ABCDE1234F1ZZ";

describe("invoice reading", () => {
  it("reads the demo pack's six purchase invoices from PDF, proves each, and reproduces the register result against GSTR-2B", async () => {
    const files = ["inv1_a.pdf", "inv2_b.pdf", "inv3_a.pdf", "inv4_b.pdf", "inv5_a.pdf", "inv6_b.pdf"];
    const res = await Promise.all(files.map((f) => readInvoiceFile(file(f), f, "application/pdf", { ownGstin: OWN, today: "2026-10-30" })));
    for (const r of res) expect(r.status, `${r.file}: ${r.message}`).toBe("proved");
    expect(res.every((r) => r.via === "text")).toBe(true);
    const books = res.map((r, i) => toGstInvoice(r.read!, i + 2));
    const portal = readGstr2bJson(JSON.parse(readFileSync("demo/sample-pack/07_GSTR2B_Sep2026.json", "utf8")));
    const g = reconcileGstr2b(books, portal.invoices, { period: "2026-09" });
    expect(g.matched.length).toBe(4);
    expect(g.mismatched.length).toBe(1);
    expect(g.missingInPortal.length).toBe(1);
    expect(g.mismatched[0]!.books.no).toBe("VB-77");
    expect(g.missingInPortal[0]!.no).toBe("KP/09/12");
  });

  it("an invoice whose total is wrong goes to review, with the exact difference", async () => {
    const r = await readInvoiceFile(file("bad_total.pdf"), "bad_total.pdf", "application/pdf", { today: "2026-10-30" });
    expect(r.status).toBe("review");
    expect(r.proof!.checks.find((c) => c.id === "arithmetic")!.detail).toMatch(/₹5,000\.00 apart/);
  });
  it("a GSTIN with a wrong check character goes to review", async () => {
    const r = await readInvoiceFile(file("bad_gstin.pdf"), "bad_gstin.pdf", "application/pdf", { today: "2026-10-30" });
    expect(r.status).toBe("review");
    expect(r.proof!.checks.find((c) => c.id === "gstin")!.ok).toBe(false);
    expect(r.message).toMatch(/GSTIN/);
  });
  it("IGST on a supply inside one state goes to review", async () => {
    const r = await readInvoiceFile(file("igst_in_state.pdf"), "igst_in_state.pdf", "application/pdf", { today: "2026-10-30" });
    expect(r.status).toBe("review");
    expect(r.proof!.checks.find((c) => c.id === "split")!.detail).toMatch(/same state/);
  });
  it("a different buyer GSTIN is flagged", () => {
    const r: InvoiceRead = { supplierName: "X", supplierGstin: "37SUNON1234M1ZS", buyerGstin: "29ABCDE1234F1Z5", invoiceNo: "A-1", date: "2026-09-03", pos: "37", taxable: 100, cgst: 9, sgst: 9, igst: null, cess: null, total: 118, hsn: null, source: "text" };
    const p = proveInvoice(r, { ownGstin: OWN, today: "2026-10-30" });
    expect(p.checks.find((c) => c.id === "buyer")!.ok).toBe(false);
  });
  it("a scan or photo is read by the AI into the same shape and then proved by code; with no AI it says so", async () => {
    const answer = { supplier_name: "Sunon Modular India Private Limited", supplier_gstin: "37SUNON1234M1ZS", buyer_gstin: OWN, invoice_no: "SM/2026/041", date: "2026-09-03", place_of_supply_code: "37", taxable_value: 800000, cgst: 72000, sgst: 72000, igst: null, cess: null, invoice_total: 944000, hsn: "8479" };
    let seen: { mime?: string; purpose?: string } = {};
    const llm: LlmClient = { json: async (req) => { seen = { mime: req.attachment?.mime, purpose: req.purpose }; return { data: answer, provider: "fake", model: "fake", latency_ms: 1, raw: "" }; } };
    for (const [f, mime] of [["scan1.png", "image/png"], ["photo1.jpg", "image/jpeg"], ["scan1_imageonly.pdf", "application/pdf"]] as const) {
      const r = await readInvoiceFile(file(f), f, mime, { llm, ownGstin: OWN, today: "2026-10-30" });
      expect(r.via, f).toBe("ai");
      expect(r.status, `${f}: ${r.message}`).toBe("proved");
      expect(seen.purpose).toBe("invoice_read");
    }
    // The AI misreads a figure: the proof, not the AI, decides.
    const wrong: LlmClient = { json: async () => ({ data: { ...answer, invoice_total: 954000 }, provider: "fake", model: "fake", latency_ms: 1, raw: "" }) };
    const bad = await readInvoiceFile(file("photo1.jpg"), "photo1.jpg", "image/jpeg", { llm: wrong, today: "2026-10-30" });
    expect(bad.status).toBe("review");
    const none = await readInvoiceFile(file("photo1.jpg"), "photo1.jpg", "image/jpeg", { today: "2026-10-30" });
    expect(none.status).toBe("unread");
    expect(none.message).toMatch(/AI reader, which is not switched on/);
  });
  it("refuses a file that is not an invoice format, and a very large one", async () => {
    expect((await readInvoiceFile(new Uint8Array([1, 2, 3]), "a.docx", "application/msword")).status).toBe("unread");
    expect((await readInvoiceFile(new Uint8Array(9 * 1024 * 1024), "a.pdf", "application/pdf")).message).toMatch(/8 MB/);
  });
});
