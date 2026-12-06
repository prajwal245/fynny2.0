import { useCallback, useState } from "react";
import { toast } from "sonner";
import { Check, ClipboardCheck, X } from "lucide-react";
import { V } from "../ui";
import { getPracticePrecisionSample, markPracticePrecisionAudit, startPracticePrecisionSample } from "@/lib/practice/practice.functions";
import { Compare, Kit, SidePanel, StatStrip, StatusPill } from "./kit/Kit";

type Sample = Awaited<ReturnType<typeof startPracticePrecisionSample>>;
type Item = Sample["items"][number];
const inr = (n: number) => `₹${Math.abs(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const errMsg = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Please try again.");

const side = (title: string, l: { date: string; description: string; counterparty: string | null; amount: number; direction: string } | null) => ({
  title,
  lines: (l ? [["Date", l.date], ["Amount", `${l.direction === "in" ? "+" : "−"}${inr(l.amount)}`], ["Details", [l.counterparty, l.description].filter(Boolean).join(" · ") || "No narration"]] : [["", "Not found"]]) as [string, string][],
});

/**
 * "Check a sample": a partner looks at up to 30 matches Recon made on its own, bank line beside book entry, and says right or wrong. Wrong needs a note
 * and sends both lines back to the Exception Queue. The result is a precision figure with its sample size, never a bare "accurate".
 */
export default function PrecisionAudit({ clientId, period, partner, onChanged }: { clientId: string; period: string; partner: boolean; onChanged?: () => void }) {
  const [open, setOpen] = useState(false);
  const [sample, setSample] = useState<Sample | null>(null);
  const [busy, setBusy] = useState(false);
  const [wrongFor, setWrongFor] = useState<string | null>(null);
  const [note, setNote] = useState("");

  const start = useCallback(async () => {
    setOpen(true);
    if (sample) return;
    setBusy(true);
    try { setSample(await startPracticePrecisionSample({ data: { business_id: clientId, period } })); }
    catch (e) { toast.error(errMsg(e)); setOpen(false); }
    finally { setBusy(false); }
  }, [clientId, period, sample]);

  const mark = async (it: Item, verdict: "right" | "wrong") => {
    if (verdict === "wrong" && !note.trim()) { toast.error("Say in a few words why the match is wrong."); return; }
    setBusy(true);
    try {
      await markPracticePrecisionAudit({ data: { audit_id: it.auditId, verdict, ...(verdict === "wrong" ? { note: note.trim() } : {}) } });
      setSample(await getPracticePrecisionSample({ data: { sample_id: sample!.sampleId } }));
      if (verdict === "wrong") { toast.success("Taken back. Both lines are in the Exception Queue."); setWrongFor(null); setNote(""); onChanged?.(); }
    } catch (e) { toast.error(errMsg(e)); }
    finally { setBusy(false); }
  };

  if (!partner) return null;
  const p = sample?.precision;
  const todo = sample?.items.filter((i) => !i.verdict) ?? [];
  return (
    <>
      <button className="v2-btn v2-btn-ghost" onClick={() => void start()} data-testid="check-sample" title="A partner checks a random sample of what Recon matched on its own">
        <ClipboardCheck size={15} /> Check a sample
      </button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={`Check a sample · ${period}`} width={640}>
        <Kit />
        {busy && !sample && <div style={{ color: V.muted, fontSize: 13.5 }}>Drawing a sample…</div>}
        {sample && p && (
          <>
            <StatStrip items={[
              { label: "Checked", value: `${p.checked} of ${sample.items.length}` },
              { label: "Right", value: p.right, tone: "good" },
              { label: "Wrong", value: p.wrong, tone: p.wrong ? "bad" : undefined },
              { label: "Precision", value: p.pct === null ? "–" : `${p.pct}%` },
            ]} />
            <div style={{ fontSize: 13, color: V.body, lineHeight: 1.55 }} data-testid="precision-sentence">{p.sentence}</div>
            {p.byStage.length > 0 && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {p.byStage.map((s) => <StatusPill key={s.stage} tone={s.checked === 0 ? "neutral" : s.wrong ? "warn" : "good"}>{s.stage}: {s.checked ? `${s.right} of ${s.checked} right` : "none checked"}</StatusPill>)}
              </div>
            )}
            {todo.length === 0 && <div role="status" style={{ padding: "12px 14px", borderRadius: 14, background: "var(--v2-good-bg)", color: V.green, fontWeight: 600, fontSize: 13.5 }}>Every match in this sample is checked. The figure above is saved with its sample size.</div>}
            {todo.map((it) => (
              <div key={it.auditId} style={{ display: "grid", gap: 10 }} data-testid="sample-item">
                <Compare left={side("Bank line", it.bank)} right={side(it.books.length > 1 ? `Book entries (${it.books.length})` : "Book entry", it.books[0] ?? null)} diff={{ label: `${it.stage} match${it.score != null ? `, score ${Math.round(it.score * 100)}%` : ""}: ${it.reason}`, value: "", ok: true }} />
                {wrongFor === it.auditId ? (
                  <div style={{ display: "grid", gap: 8 }}>
                    <textarea className="kt-in" aria-label="Why the match is wrong" placeholder="Why is this match wrong? (shown with both lines in the Exception Queue)" value={note} onChange={(e) => setNote(e.target.value)} style={{ minHeight: 70 }} />
                    <div style={{ display: "flex", gap: 8 }}>
                      <button className="v2-btn v2-btn-primary" disabled={busy} onClick={() => void mark(it, "wrong")}><X size={14} /> Mark wrong and send back</button>
                      <button className="v2-btn v2-btn-ghost" onClick={() => { setWrongFor(null); setNote(""); }}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: "flex", gap: 8 }}>
                    <button className="v2-btn v2-btn-primary" disabled={busy} onClick={() => void mark(it, "right")}><Check size={14} /> Right</button>
                    <button className="v2-btn v2-btn-ghost" disabled={busy} onClick={() => { setWrongFor(it.auditId); setNote(""); }}>Wrong</button>
                  </div>
                )}
              </div>
            ))}
          </>
        )}
      </SidePanel>
    </>
  );
}
