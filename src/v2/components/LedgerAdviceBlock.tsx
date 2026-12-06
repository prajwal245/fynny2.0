/**
 * The ledger advice for one bank line: up to three ledgers, each a button with its confidence, the reason for the one in view, and the GST and TDS hints.
 * A line under the threshold says "Decide" and why: the first option is a starting point, never pre-filled.
 */
import type { LedgerAdvice } from "@/lib/practice/ledgerAdvice";
import { V } from "../ui";
import { ConfidenceBadge } from "./kit/Kit";

export function LedgerAdviceBlock({ advice, chosen, onPick, fallback }: { advice: LedgerAdvice; chosen: string; onPick: (ledger: string) => void; fallback: string }) {
  const { options } = advice;
  const shown = options.find((o) => o.ledger.toLowerCase() === chosen.trim().toLowerCase()) ?? options[0];
  return (
    <div style={{ display: "grid", gap: 8, fontSize: 12.5, color: V.body }} data-testid="ledger-advice">
      {options.length === 0 ? (
        <div>{advice.why ?? fallback}</div>
      ) : (
        <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {advice.decision === "decide" && <span className="kt-pill warn" title={advice.why}>Decide</span>}
            {options.map((o) => {
              const on = shown?.ledger === o.ledger;
              return (
                <button
                  key={o.ledger}
                  type="button"
                  className="v2-btn v2-btn-ghost"
                  aria-pressed={chosen.trim().toLowerCase() === o.ledger.toLowerCase()}
                  onClick={() => onPick(o.ledger)}
                  style={{ padding: "4px 10px", fontSize: 12.5, borderColor: on ? V.coral : undefined, display: "inline-flex", gap: 6, alignItems: "center" }}
                >
                  <b>{o.ledger}</b> <ConfidenceBadge score={o.confidence} reason={o.reason} />
                </button>
              );
            })}
          </div>
          {shown && <div>{shown.reason}</div>}
          {advice.decision === "decide" && advice.why && <div style={{ color: V.muted }}>{advice.why}</div>}
        </>
      )}
      {advice.gst && <div><b>GST hint:</b> {advice.gst.text}</div>}
      {advice.tds && <div><b>TDS hint ({advice.tds.section}):</b> {advice.tds.text}</div>}
      {(advice.gst || advice.tds) && <div style={{ color: V.muted, fontSize: 11.5 }}>Hints are read from the narration and the ledger. Confirm on the invoice before posting.</div>}
    </div>
  );
}
