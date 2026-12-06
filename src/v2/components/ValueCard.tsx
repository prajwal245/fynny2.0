/**
 * What FynHelp handled this month, in plain numbers a partner can check: share matched automatically, decisions left, how long the month took to close,
 * and an estimate of hours saved with its assumption shown and editable in Settings. Nothing is made up: with no bank lines it says so.
 * Firm-wide on the Portfolio and Reports; for one client when given a businessId.
 */
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { getPracticePrecision, getPracticeValue } from "@/lib/practice/practice.functions";
import { closeLine, type ValueSummary } from "@/lib/practice/value";
import { Card, V } from "../ui";

export function ValueCard({ period, businessId }: { period: string; businessId?: string }) {
  const [v, setV] = useState<ValueSummary | null | "error">(null);
  const [prec, setPrec] = useState<Awaited<ReturnType<typeof getPracticePrecision>> | null>(null);
  useEffect(() => {
    let live = true;
    setV(null);
    getPracticeValue({ data: { period, ...(businessId ? { business_id: businessId } : {}) } })
      .then((r) => live && setV(r))
      .catch(() => live && setV("error"));
    getPracticePrecision({ data: { period, ...(businessId ? { business_id: businessId } : {}) } }).then((r) => live && setPrec(r)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [period, businessId]);

  if (v === null || v === "error") return null;
  const who = businessId ? "this client" : "your firm";
  if (v.autoPct === null)
    return (
      <Card data-testid="value-card" style={{ marginBottom: 18 }}>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>What FynHelp handled in {period}</div>
        <div style={{ fontSize: 13.5, color: V.muted }}>No bank lines dated in {period} for {who} yet, so there is nothing to measure. Upload a statement and this fills in.</div>
      </Card>
    );
  const stat = (label: string, value: string, hint?: string) => (
    <div style={{ minWidth: 120 }}>
      <div style={{ fontSize: 11.5, letterSpacing: ".08em", textTransform: "uppercase", color: V.muted, fontWeight: 600 }}>{label}</div>
      <div className="num" style={{ fontSize: 26, fontWeight: 600, color: V.ink, letterSpacing: "-0.02em" }}>{value}</div>
      {hint && <div style={{ fontSize: 12, color: V.muted }}>{hint}</div>}
    </div>
  );
  return (
    <Card data-testid="value-card" style={{ marginBottom: 18 }}>
      <div style={{ fontWeight: 600, marginBottom: 12 }}>What FynHelp handled in {period}{businessId ? "" : ", across your clients"}</div>
      <div style={{ display: "flex", gap: 28, flexWrap: "wrap" }}>
        {stat("Matched automatically", `${v.autoPct}%`, `${v.autoMatched} of ${v.workLines} bank lines`)}
        {stat("Left for a person", String(v.decisionsLeft), v.decisionsLeft === 1 ? "decision" : "decisions")}
        {v.manualMatched > 0 && stat("Matched by a person", String(v.manualMatched), "manual matches")}
        {v.setAside > 0 && stat("Set aside", String(v.setAside), "transfers and reversals")}
        {stat("Hours saved (estimate)", String(v.hoursSaved), `at ${v.secondsPerLine} seconds a line by hand`)}
      </div>
      <div data-testid="value-close" style={{ marginTop: 12, fontSize: 13, color: V.body }}>{closeLine(v.timing, businessId ? "client" : "firm")}</div>
      {prec && prec.checked > 0 && <div data-testid="value-precision" style={{ marginTop: 6, fontSize: 13, color: V.body }}>Precision of the automatic matches: {prec.pct}% of {prec.checked} checked by a partner (at least {prec.lower95}% for the whole month).</div>}
      <div style={{ marginTop: 6, fontSize: 12, color: V.muted }}>
        The hours figure is an estimate: lines handled automatically times {v.secondsPerLine} seconds. <Link to="/app/settings" style={{ color: V.maroon, fontWeight: 600 }}>Change the assumption in Settings</Link>.
      </div>
    </Card>
  );
}
