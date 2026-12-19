import { useEffect, useMemo, useState } from "react";
import { dateLabel } from "@/lib/format";
import { toast } from "sonner";
import { Download } from "lucide-react";
import { Badge, Card, V } from "../ui";
import { getPracticeYearChecks } from "@/lib/practice/practice.functions";
import { useV2 } from "../store";
import { workbookBytes, type SheetSpec } from "@/lib/practice/review/workpaper";
import type { YearCheck } from "@/lib/practice/review/yearChecks";

const TONE = { findings: "warn", clear: "good", blocked: "neutral" } as const;
const WORD = { findings: "To look at", clear: "Nothing found", blocked: "Not checked" } as const;

const sheetOf = (c: YearCheck, header: [string, string | number][]): SheetSpec => ({
  name: c.label.slice(0, 31).replace(/[\\/?*[\]:]/g, " "), header: [...header, ["Source of the figures", (c.sources ?? []).join("; ")]], columns: ["Reference", "Date", "Books", "Other record", "Difference", "Running difference", "What we found", "CA decision"],
  rows: c.rows.map((r) => [r.ref, r.date ?? "", r.books ?? null, r.other ?? null, r.amount ?? null, r.cumulative ?? null, r.detail, ""]),
  notes: [c.summary, "A finding is a reason to look, not a conclusion. The CA decides."],
});

/**
 * Seven year-end checks from the files already on the client. A check without its file says Not checked and names the file: never Passed.
 * Every count opens to the rows behind it.
 */
export default function YearChecks({ clientId, clientName }: { clientId: string; clientName: string }) {
  const [res, setRes] = useState<Awaited<ReturnType<typeof getPracticeYearChecks>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  // The checks run again when a document is added from any screen (the Year-end drop zone, the Documents tab, the GST page).
  const { docs } = useV2();
  useEffect(() => {
    let live = true;
    setBusy(true);
    setError(null);
    getPracticeYearChecks({ data: { business_id: clientId } })
      .then((r) => { if (live) setRes(r); })
      .catch((e) => { if (live) setError(e instanceof Error && e.message ? e.message : "The checks did not finish. The files may be large; try again."); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [clientId, docs.length, again]);

  const download = () => {
    if (!res) return;
    const header: [string, string | number][] = [["Client", clientName], ["Prepared by", "FynHelp"], ["Status", "For CA review"]];
    const bytes = workbookBytes(res.checks.filter((c) => c.status === "findings").map((c) => sheetOf(c, header)));
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a");
    a.href = url; a.download = `${clientName} year-end checks.xlsx`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  // Accounts closed by journal: no default cut-off. The CA may set one for this client; nothing is hidden until they do.
  const [floor, setFloor] = useState("");
  const shown = useMemo(() => (res?.checks ?? []).map((c) => (c.id === "closed_by_journal" && Number(floor) > 0 ? { ...c, rows: c.rows.filter((r) => Math.abs(r.amount ?? 0) >= Number(floor)) } : c)), [res, floor]);
  const withFindings = res?.checks.filter((c) => c.status === "findings").length ?? 0;
  return (
    <Card data-testid="year-checks" style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <strong style={{ fontSize: 15 }}>Year-end checks</strong>
        {res && <Badge tone="info">{res.checks.filter((c) => c.status !== "blocked").length} of {res.checks.length} could run</Badge>}
        {withFindings > 0 && <button className="v2-btn" style={{ marginLeft: "auto" }} onClick={download}><Download size={14} /> Download the findings (Excel)</button>}
      </div>
      <p style={{ margin: "6px 0 10px", fontSize: 13, color: V.body }}>Run from the files already on this client. A check that is missing a file says so and is never shown as passed.</p>
      {res && (res.notes ?? []).length > 0 && (
        <div data-testid="year-notes" style={{ margin: "0 0 10px", fontSize: 12.5, color: V.body, display: "grid", gap: 4 }}>
          {(res.notes ?? []).map((n, i) => <p key={i} style={{ margin: 0 }}>{n}</p>)}
        </div>
      )}
      {error && (
        <div data-testid="year-error" style={{ margin: "0 0 10px", fontSize: 13, color: V.maroon, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <span>The year-end checks could not run: {error}</span>
          <button className="v2-btn" onClick={() => setAgain((n) => n + 1)}>Try again</button>
        </div>
      )}
      {busy && !res && <p style={{ fontSize: 13, color: V.muted }}>Reading the client's files…</p>}
      {res && (
        <div style={{ display: "grid", gap: 8 }}>
          {shown.map((c) => (
            <details key={c.id} data-testid={`year-check-${c.id}`} style={{ border: `1px solid ${V.line}`, borderRadius: 10, padding: "10px 12px" }} open={c.status === "findings" && c.rows.length <= 8}>
              <summary style={{ cursor: c.rows.length ? "pointer" : "default", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <b style={{ fontSize: 13.5 }}>{c.label}</b>
                <Badge tone={TONE[c.status]}>{WORD[c.status]}{c.status === "findings" ? `: ${c.rows.length}` : ""}</Badge>
                <span style={{ fontSize: 12.5, color: V.body, flexBasis: "100%" }}>{c.summary}</span>
                {c.sources && c.sources.length > 0 && c.status !== "blocked" && <span style={{ fontSize: 11.5, color: V.muted, flexBasis: "100%" }}>From: {c.sources.join(" · ")}</span>}
              </summary>
              {c.id === "closed_by_journal" && c.status !== "blocked" && (
                <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12.5, margin: "8px 0 0" }}>Show only amounts from ₹
                  <input className="v2-input" style={{ maxWidth: 140 }} inputMode="numeric" placeholder="no cut-off" value={floor} onChange={(e) => setFloor(e.target.value.replace(/[^0-9]/g, ""))} data-testid="journal-floor" />
                  <span style={{ color: V.muted }}>This client only. Blank shows every case, largest first.</span>
                </label>
              )}
              {c.rows.length > 0 && (
                <ul style={{ margin: "8px 0 0 18px", fontSize: 12.5, color: V.body, display: "grid", gap: 4 }}>
                  {c.rows.slice(0, 150).map((r, i) => <li key={i}><b>{r.ref}</b>{r.date ? ` · ${dateLabel(r.date)}` : ""}: {r.detail}</li>)}
                  {c.rows.length > 150 && <li style={{ color: V.muted }}>{c.rows.length - 150} more are in the Excel download.</li>}
                </ul>
              )}
            </details>
          ))}
        </div>
      )}
    </Card>
  );
}
