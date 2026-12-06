/** Partner-only: whether this client sees where their month stands on their upload link. On by default. It shows counts and what is missing, never amounts. */
import { useState } from "react";
import { toast } from "sonner";
import { Card, V } from "../ui";
import { setPracticeClientStatusPage } from "@/lib/practice/practice.functions";

export function StatusPageSwitch({ clientId, off, onChanged }: { clientId: string; off: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const toggle = async (on: boolean) => {
    setBusy(true);
    try {
      await setPracticeClientStatusPage({ data: { business_id: clientId, on } });
      toast.success(on ? "The client will see where their month stands." : "The client will no longer see this.");
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not change this.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card style={{ marginBottom: 18 }}>
      <label style={{ display: "flex", gap: 10, alignItems: "flex-start", cursor: busy ? "wait" : "pointer" }}>
        <input type="checkbox" checked={!off} disabled={busy} onChange={(e) => void toggle(e.target.checked)} style={{ marginTop: 3 }} data-testid="status-page-switch" />
        <span style={{ fontSize: 13.5 }}>
          <b>Show the client where their month stands</b>
          <span style={{ display: "block", color: V.muted, fontSize: 12.5, marginTop: 2 }}>On their upload link: how much of the bank is checked against their books, and what is still missing. No amounts, no lines, nothing internal.</span>
        </span>
      </label>
    </Card>
  );
}
