/**
 * Settings, Tally: the firm's auto-approve rule for repeat entries. Off until a partner turns it on.
 * It says in plain words what it will and will not do, because a partner is handing over a small part of approval.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { tallyAutoGet, tallyAutoSet } from "@/lib/practice/practice.functions";
import { AUTO_MIN_TAUGHT } from "@/lib/practice/tallyAutoApprove";
import { V } from "../ui";

const errMsg = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Please try again.");

export function TallyAutoApprove({ canChange }: { canChange: boolean }) {
  const [s, setS] = useState<{ on: boolean; capInr: number; undoMinutes: number } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void tallyAutoGet().then(setS).catch(() => setS(null)); }, []);
  if (!s) return null;
  const save = async (next: typeof s) => {
    setBusy(true);
    try { setS(await tallyAutoSet({ data: next })); toast.success(next.on ? "Auto-approve is on." : "Auto-approve is off."); }
    catch (e) { toast.error(errMsg(e)); }
    finally { setBusy(false); }
  };
  return (
    <div className="v2-card" data-testid="tally-auto-approve" style={{ padding: 16, display: "grid", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <b>Auto-approve repeat entries</b>
        <span style={{ marginLeft: "auto", fontSize: 12.5, color: s.on ? V.green : V.muted }}>{s.on ? "On" : "Off"}</span>
      </div>
      <div style={{ fontSize: 13, color: V.muted }}>
        When on, a bank line is approved for Tally by FynHelp only if your team has already chosen the same ledger for the same kind of line at least {AUTO_MIN_TAUGHT} times, never a different one, and the amount is within your cap.
        Contra and split entries are never automatic. A signed-off month, a possible duplicate or a doubtful bank still waits for a person.
        Each entry waits {s.undoMinutes} minutes before it can be sent, and you can cancel it in that time. Cancelling one makes FynHelp forget that pattern until your team approves it again.
      </div>
      {canChange ? (
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <label style={{ fontSize: 13 }}>Cap per entry (₹){" "}
            <input className="v2-input" type="number" min={1} max={100000} style={{ width: 110 }} value={s.capInr} disabled={busy} onChange={(e) => setS({ ...s, capInr: Number(e.target.value) })} />
          </label>
          <label style={{ fontSize: 13 }}>Undo window (minutes){" "}
            <input className="v2-input" type="number" min={10} max={240} style={{ width: 90 }} value={s.undoMinutes} disabled={busy} onChange={(e) => setS({ ...s, undoMinutes: Number(e.target.value) })} />
          </label>
          <button className="v2-btn v2-btn-primary" disabled={busy} data-testid="auto-approve-toggle" onClick={() => void save({ ...s, on: !s.on })}>
            {s.on ? "Turn off" : "Turn on"}
          </button>
          {s.on && <button className="v2-btn v2-btn-ghost" disabled={busy} onClick={() => void save(s)}>Save changes</button>}
        </div>
      ) : (
        <div style={{ fontSize: 12.5, color: V.muted }}>Only a partner can change this.</div>
      )}
    </div>
  );
}
