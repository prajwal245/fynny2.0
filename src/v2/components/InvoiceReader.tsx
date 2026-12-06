/**
 * Purchase invoices as PDF or photo, read and checked. Each file shows what the checks found. An invoice that passes every check joins the books side
 * of the GSTR-2B comparison; one that does not waits for a person, who can include it anyway after seeing why.
 */
import { useRef, useState } from "react";
import { FileText, Loader2, ShieldCheck, TriangleAlert, Upload } from "lucide-react";
import { toast } from "sonner";
import { Badge, Card, V } from "../ui";
import { readPracticeInvoices } from "@/lib/practice/practice.functions";
import { toGstInvoice } from "@/lib/practice/invoice/read";
import type { GstInvoice } from "@/lib/practice/gst/invoices";
import type { InvoiceFileResult } from "@/lib/practice/invoice/readFile.server";

const toBase64 = (f: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
  r.onerror = () => reject(r.error);
  r.readAsDataURL(f);
});

export function InvoiceReader({ businessId, onInclude }: { businessId?: string; onInclude: (invoices: GstInvoice[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<(InvoiceFileResult & { included: boolean })[]>([]);

  const pick = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    try {
      const files = await Promise.all([...list].slice(0, 12).map(async (f) => ({ name: f.name, mime: f.type || "application/octet-stream", base64: await toBase64(f) })));
      const { results } = await readPracticeInvoices({ data: { business_id: businessId, files } });
      const mapped = results.map((r) => ({ ...r, included: r.status === "proved" }));
      setRows(mapped);
      const ok = mapped.filter((r) => r.included && r.read).map((r, i) => toGstInvoice(r.read!, i + 1));
      if (ok.length) onInclude(ok);
      const review = mapped.filter((r) => r.status === "review").length, unread = mapped.filter((r) => r.status === "unread").length;
      toast.success(`${ok.length} invoice${ok.length === 1 ? "" : "s"} read and checked${review ? `, ${review} need a person` : ""}${unread ? `, ${unread} could not be read` : ""}.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not read those files.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card style={{ display: "grid", gap: 10 }} data-testid="invoice-reader">
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <b style={{ fontSize: 14 }}>Purchase invoices (PDF or photo)</b>
        <button className="v2-btn v2-btn-ghost" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? <Loader2 size={15} className="fh-spin" /> : <Upload size={15} />} Read invoices
        </button>
        <input ref={input} type="file" accept=".pdf,image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => { void pick(e.target.files); e.target.value = ""; }} />
      </div>
      <div style={{ fontSize: 12.5, color: V.muted }}>Up to 12 files. Each is read in memory and not stored. A text PDF is read with no AI; a scan or photo is read by the AI reader. Then the arithmetic, the GSTIN check character and the tax split are checked by code, and only an invoice that passes joins the comparison.</div>
      {rows.map((r, i) => (
        <div key={r.file + i} style={{ display: "grid", gap: 4, borderTop: `1px solid ${V.line}`, paddingTop: 8, fontSize: 13 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <FileText size={14} aria-hidden /> <b>{r.read?.invoiceNo ?? r.file}</b>
            {r.read?.supplierName && <span style={{ color: V.muted }}>{r.read.supplierName}</span>}
            <Badge tone={r.status === "proved" ? "good" : r.status === "review" ? "warn" : "neutral"}>{r.status === "proved" ? "Checked" : r.status === "review" ? "Needs a person" : "Not read"}</Badge>
            {r.via && <span style={{ fontSize: 11.5, color: V.muted }}>{r.via === "ai" ? "read by AI, checked by code" : "read from the PDF text"}</span>}
            {r.status === "review" && r.read && !r.included && (
              <button className="v2-btn v2-btn-ghost" style={{ padding: "2px 10px", fontSize: 12 }} onClick={() => { onInclude([toGstInvoice(r.read!, i + 1)]); setRows((cur) => cur.map((x, j) => (j === i ? { ...x, included: true } : x))); }}>
                Include anyway
              </button>
            )}
          </div>
          {r.status === "proved" ? (
            <div style={{ color: V.muted, display: "flex", gap: 6, alignItems: "center" }}><ShieldCheck size={13} aria-hidden /> {r.message}</div>
          ) : (
            <div style={{ color: r.status === "review" ? V.maroon : V.muted, display: "grid", gap: 2 }}>
              {r.status === "review" ? r.proof!.reasons.map((x) => <span key={x} style={{ display: "flex", gap: 6 }}><TriangleAlert size={13} aria-hidden style={{ flexShrink: 0, marginTop: 2 }} /> {x}</span>) : r.message}
            </div>
          )}
        </div>
      ))}
    </Card>
  );
}
