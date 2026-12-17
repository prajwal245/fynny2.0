/**
 * The parts of the Tally screen that say what the sync is doing: which company and year entries go into, what the agent will retry
 * and when, why an entry is held and who has it, and the recorded history of one entry. Nothing here approves or writes anything;
 * the buttons call the same server functions a person would, and each says what it does.
 */
import { useState } from "react";
import { toast } from "sonner";
import { Download, History, Loader2, Search, TriangleAlert } from "lucide-react";
import { tallyConfirmYear, tallyManualExport, tallyRecheck, tallySyncHistory } from "@/lib/practice/practice.functions";
import { fyEndOf, indianFyStart, YEAR_CONNECTOR_VERSION } from "@/lib/practice/tallyPeriod";
import { HandoffNote } from "./kit/Kit";
import type { Handoff } from "../lib/agentTrust";
import { V, formatDate } from "../ui";

const errMsg = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Please try again.");

export interface PostingView {
  id: string;
  status: string;
  last_error: string | null;
  attempts?: number;
  next_attempt_at?: string | null;
  dead_lettered?: boolean;
  overridden?: boolean;
  /** "auto" when the firm's own rule approved it. */
  basis?: string | null;
}

const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/** One line of narration for an entry that is not finished: what the agent is doing, or has stopped doing. */
export function retryLine(p: PostingView, now = Date.now()): string | null {
  // An entry the firm's rule approved waits out its undo window first. That is not a retry: Tally has not been asked yet.
  if (p.status === "queued" && p.basis === "auto" && !(p.attempts ?? 0) && p.next_attempt_at && Date.parse(p.next_attempt_at) > now) return `Approved by your rule. It can be cancelled until ${when(p.next_attempt_at)}; after that the connector will send it.`;
  if (p.status === "queued" && p.next_attempt_at && Date.parse(p.next_attempt_at) > now) return `Tally did not have it, so FynHelp will try again at ${when(p.next_attempt_at)} (attempt ${(p.attempts ?? 1) + 1}, same entry id, so it cannot be made twice).`;
  if (p.status === "queued") return "Approved. Waiting for the connector to take it.";
  if (p.status === "sent") return "The connector has it and is writing it to Tally, then reading it back.";
  if (p.status === "manual") return "Exported as an import file. It closes by itself once the Day Book shows it.";
  return null;
}

/** What FynHelp did, why it stopped and who has the entry now. Used for held and dead-lettered entries. */
export function handoffFor(p: PostingView): Handoff {
  const tries = p.attempts ?? 0;
  return p.dead_lettered
    ? {
        title: "Handed to you",
        did: tries > 1 ? `Tried ${tries} times, with the same entry id each time.` : "Checked the entry before sending it.",
        why: p.last_error || "It could not be written to Tally.",
        now: "You have it. Nothing more is sent until you approve it again or mark it as posted.",
      }
    : {
        title: "Held for a check against Tally",
        did: "Sent the entry, or tried to.",
        why: p.last_error || "Tally did not confirm it, so it may or may not be there.",
        now: "You have it. Use “Check in Tally”, then mark it as posted or approve it again.",
      };
}

export function EntryStatus({ p, reload }: { p: PostingView; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Awaited<ReturnType<typeof tallySyncHistory>> | null>(null);
  const line = retryLine(p);
  const held = p.status === "failed";
  const recheck = async () => {
    if (!window.confirm("Ask the connector to look for this entry in Tally by its id? It only reads; it changes nothing.")) return;
    setBusy(true);
    try {
      await tallyRecheck({ data: { id: p.id } });
      toast.success("Asked. The answer shows here when the connector next checks in.");
      await reload();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const history = async () => {
    if (rows) return setRows(null);
    try {
      setRows(await tallySyncHistory({ data: { id: p.id } }));
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {line && <div role="status" style={{ fontSize: 12.5, color: V.body }}>{line}</div>}
      {held && (
        <HandoffNote
          handoff={handoffFor(p)}
          action={
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="v2-btn v2-btn-ghost" disabled={busy} onClick={() => void recheck()}>
                {busy ? <Loader2 size={14} className="fh-spin" /> : <Search size={14} />} Check in Tally
              </button>
            </div>
          }
        />
      )}
      {p.overridden && <div style={{ fontSize: 12, color: V.muted }}>Posted into a signed-off month by a partner, with a recorded reason.</div>}
      <button type="button" className="v2-btn v2-btn-ghost" style={{ justifySelf: "start", padding: "2px 8px", fontSize: 12 }} aria-expanded={Boolean(rows)} onClick={() => void history()}>
        <History size={13} /> {rows ? "Hide history" : "History"}
      </button>
      {rows && (
        <ol aria-label="History of this entry" style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: V.body, display: "grid", gap: 4 }}>
          {rows.length === 0 && <li>Nothing recorded yet.</li>}
          {rows.map((r) => (
            <li key={r.id}><span style={{ color: V.muted }}>{when(r.created_at)}</span> · {r.actor_kind} · {r.detail || r.event}</li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** The company and year entries will go into, and what to do when the year is not known. */
export function PeriodBanner({
  clientId,
  company,
  period,
  connectorOutdated,
  reload,
}: {
  clientId: string;
  company: string;
  period: { fyStart: string | null; fyEnd?: string | null; source?: string | null } | null;
  connectorOutdated: boolean;
  reload: () => Promise<void>;
}) {
  const [start, setStart] = useState(() => indianFyStart(new Date().toISOString().slice(0, 10)));
  const [busy, setBusy] = useState(false);
  if (period?.fyStart) {
    const end = period.fyEnd || fyEndOf(period.fyStart);
    return (
      <div role="status" style={{ fontSize: 12.5, color: V.body }} data-testid="period-known">
        Entries go into <b>{company}</b>, financial year {formatDate(period.fyStart)} to {formatDate(end)} ({period.source === "person" ? "confirmed by a partner" : "read from Tally"}).
      </div>
    );
  }
  const confirm = async () => {
    if (!window.confirm(`Confirm that the financial year of ${company} in Tally starts on ${formatDate(start)}? Entries are sent only for dates inside it.`)) return;
    setBusy(true);
    try {
      await tallyConfirmYear({ data: { business_id: clientId, fy_start: start } });
      toast.success("Year confirmed. Waiting entries can now be sent.");
      await reload();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="alert" data-testid="period-unknown" style={{ display: "grid", gap: 8, padding: "10px 12px", borderRadius: 12, background: "rgba(176,122,26,.12)", color: "#6d4a08", fontSize: 13 }}>
      <div style={{ display: "flex", gap: 8 }}>
        <TriangleAlert size={16} style={{ flexShrink: 0, marginTop: 2 }} />
        <span>
          <b>FynHelp does not know the financial year of {company}, so nothing is sent.</b>{" "}
          {connectorOutdated ? `Update the FynHelp connector to ${YEAR_CONNECTOR_VERSION} on the Tally PC so it can read the year.` : "The connector could not read it from Tally."} Or a partner can confirm it here.
        </span>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          Year starts on
          <input className="v2-input" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <button className="v2-btn v2-btn-ghost" disabled={busy || !start} onClick={() => void confirm()}>
          {busy ? <Loader2 size={14} className="fh-spin" /> : null} Confirm year
        </button>
      </div>
    </div>
  );
}

/** The fallback when the connector cannot be used: a Tally import file for the approved entries, to import by hand. */
export function ManualExport({ clientId, reload }: { clientId: string; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!window.confirm("Export the approved entries as a Tally import file? They stop being sent by the connector and close once the Day Book shows them after you import.")) return;
    setBusy(true);
    try {
      const r = await tallyManualExport({ data: { business_id: clientId } });
      if (!r.count) {
        toast.info(r.skipped.length ? `Nothing exported: ${r.skipped.length} entr${r.skipped.length === 1 ? "y was" : "ies were"} held back. ${r.skipped[0]!.why}` : "There are no approved entries to export.");
        return;
      }
      const url = URL.createObjectURL(new Blob([r.xml], { type: "application/xml" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = r.filename;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`Exported ${r.count} entr${r.count === 1 ? "y" : "ies"} for ${r.company}. Import the file in Tally (Import Data, Vouchers).`);
      await reload();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button className="v2-btn v2-btn-ghost" disabled={busy} onClick={() => void run()} style={{ justifySelf: "start" }}>
      {busy ? <Loader2 size={14} className="fh-spin" /> : <Download size={14} />} Export as a Tally import file
    </button>
  );
}
