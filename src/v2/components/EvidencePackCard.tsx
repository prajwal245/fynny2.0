/** One click: the month's evidence as a PDF and a CSV. Both carry the same hash. Read-only; it changes nothing in the books. */
import { useState } from "react";
import { FileDown, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Card, V } from "../ui";
import { exportPracticeEvidencePack } from "@/lib/practice/practice.functions";

function save(name: string, type: string, data: BlobPart) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function EvidencePackCard({ clientId, periodKey }: { clientId: string; periodKey: string }) {
  const [busy, setBusy] = useState<"pdf" | "csv" | null>(null);
  const [last, setLast] = useState<{ hash: string; bankLines: number; allAccountedFor: boolean; notAccounted: number } | null>(null);
  const go = async (kind: "pdf" | "csv") => {
    setBusy(kind);
    try {
      const r = await exportPracticeEvidencePack({ data: { business_id: clientId, period: periodKey } });
      if (kind === "pdf") {
        const bin = atob(r.pdfBase64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        save(`${r.filenameBase}.pdf`, "application/pdf", u);
      } else save(`${r.filenameBase}.csv`, "text/csv;charset=utf-8", "﻿" + r.csv);
      setLast({ hash: r.hash, bankLines: r.bankLines, allAccountedFor: r.allAccountedFor, notAccounted: r.notAccounted });
      toast.success(r.allAccountedFor ? `Saved. All ${r.bankLines} bank lines are accounted for.` : `Saved. ${r.notAccounted} bank line(s) are not accounted for; they are marked in the file.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The pack could not be made just now.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card style={{ marginBottom: 18 }} data-testid="evidence-pack">
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start", flexWrap: "wrap", justifyContent: "space-between" }}>
        <div style={{ minWidth: 0, flex: "1 1 260px" }}>
          <div style={{ fontWeight: 600, color: V.ink, display: "flex", gap: 8, alignItems: "center" }}><ShieldCheck size={16} aria-hidden="true" /> Evidence pack</div>
          <p style={{ margin: "4px 0 0", fontSize: 12.5, color: V.muted, lineHeight: 1.5 }}>
            Every bank line with what happened to it and why, the bank's own totals checks, each exception's owner and history, and who approved what. A fingerprint (SHA-256) is printed on every page, so a changed pack can be told apart.
          </p>
          {last && <p style={{ margin: "6px 0 0", fontSize: 11.5, color: V.muted, overflowWrap: "anywhere" }}>Fingerprint: <code>{last.hash}</code></p>}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="v2-btn" disabled={busy !== null} onClick={() => void go("pdf")} data-testid="evidence-pdf"><FileDown size={14} /> {busy === "pdf" ? "Making PDF…" : "PDF"}</button>
          <button className="v2-btn" disabled={busy !== null} onClick={() => void go("csv")} data-testid="evidence-csv"><FileDown size={14} /> {busy === "csv" ? "Making CSV…" : "CSV"}</button>
        </div>
      </div>
    </Card>
  );
}
