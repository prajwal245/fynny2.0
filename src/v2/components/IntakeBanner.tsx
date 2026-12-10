/**
 * What the intake gate found wrong with a file, in plain words: the exact reason, what the team does, and (when the client can fix it)
 * one button that asks them, with the same text they will receive. The send has the 8 second undo.
 */
import { useState } from "react";
import { AlertTriangle, Send } from "lucide-react";
import { toast } from "sonner";
import { V } from "../ui";
import { sendWithUndo } from "../lib/sendWithUndo";
import { askPracticeClientToResend } from "@/lib/practice/practice.functions";
import type { IntakeIssue } from "@/lib/practice/intake/gate";

export function IntakeBanner({ docId, issues, canAsk }: { docId: string; issues: IntakeIssue[]; canAsk: boolean }) {
  const [sent, setSent] = useState(false);
  if (!issues.length) return null;
  const asking = issues.filter((i) => i.askClient && i.severity === "hold");
  const ask = () => {
    sendWithUndo("chase_send", "Asking the client to send this file again", async () => {
      try {
        const r = await askPracticeClientToResend({ data: { document_id: docId } });
        setSent(true);
        toast.success(`Asked ${r.sentTo || "the client"} to send it again.`);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Could not send the request.");
      }
    });
  };
  return (
    <div data-testid="intake-banner" role="status" style={{ background: "rgba(176,112,16,.08)", border: "1px solid rgba(176,112,16,.28)", borderRadius: 14, padding: 14, fontSize: 13, color: V.body, display: "grid", gap: 10 }}>
      {issues.map((i) => (
        <div key={i.code}>
          <div style={{ fontWeight: 600, color: V.ink, display: "flex", gap: 6, alignItems: "center" }}>
            <AlertTriangle size={14} aria-hidden /> {i.title}
            <span style={{ fontWeight: 500, fontSize: 11.5, color: V.muted }}>{i.severity === "hold" ? "Held until settled" : "Look at this"}</span>
          </div>
          <div style={{ marginTop: 3 }}>{i.why}</div>
          <div style={{ marginTop: 3, color: V.muted }}>{i.fix}</div>
        </div>
      ))}
      {asking.length > 0 && canAsk && (
        <div>
          <button className="v2-btn v2-btn-ghost" disabled={sent} onClick={ask} data-testid="intake-resend">
            <Send size={15} /> {sent ? "Asked, waiting for the file" : "Ask client to send it again"}
          </button>
        </div>
      )}
    </div>
  );
}
