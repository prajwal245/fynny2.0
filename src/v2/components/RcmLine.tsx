import { reverseChargeSummary } from "@/lib/practice/gst/reports";
import { rupees as inr } from "@/lib/format";

/** Reverse-charge documents on a GSTR-2B, on a line of their own: the mixed total is never the only figure on screen. */
export function RcmLine({ invoices }: { invoices: Parameters<typeof reverseChargeSummary>[0] }) {
  const rc = reverseChargeSummary(invoices);
  return (
    <p data-testid="rcm-line" style={{ color: "var(--v2-muted, #6b7280)", fontSize: 12.5, margin: "0 0 12px" }}>
      {rc.count
        ? `Reverse charge on GSTR-2B, shown on its own: ${rc.count} document${rc.count === 1 ? "" : "s"}, taxable value ${inr(rc.taxable)}, tax ${inr(rc.tax)}. These are paid by you, not claimed from the supplier, so they are not in the credit totals.`
        : "Reverse charge on GSTR-2B: no document is marked reverse charge."}
    </p>
  );
}
