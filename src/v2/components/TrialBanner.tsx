import { useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { track } from "@/lib/analytics";
import { analyticsAllowed } from "@/lib/consent";
import { isQaMode } from "@/lib/qa";
import { claimTrialStartedEvent } from "@/lib/practice/trialEvent.functions";
import { V } from "../ui";
import { useBilling } from "../lib/billing";
import { CALENDLY_URL } from "@/components/site/cta";

/** A plain link to the booking page: opens in a new tab, no pop-up needed. */
const demoLink = (
  <a href={CALENDLY_URL} target="_blank" rel="noreferrer" className="v2-link" style={{ fontSize: 12.5, whiteSpace: "nowrap" }} data-testid="book-demo">
    Book a demo
  </a>
);

let askedAboutTrialEvent = false;

/** One line above every page: days left in the trial, or why new work is paused. */
export function TrialBanner({ partnerView }: { partnerView: boolean }) {
  const b = useBilling();
  const running = Boolean(b && b.access.state === "trial" && !b.access.trialNotStarted && b.access.trialDaysLeft != null);
  // The trial began with the firm's first upload: tell analytics once per firm (the server hands the claim to the first browser to ask).
  useEffect(() => {
    // Claim only when the event can really be sent: a claim spent on a visitor who declined cookies (or a tester) would lose it for good.
    if (!running || askedAboutTrialEvent || isQaMode() || !analyticsAllowed()) return;
    askedAboutTrialEvent = true;
    void claimTrialStartedEvent()
      .then((r) => {
        if (r.claimed) track("trial_started", r.salesRep ? { sales_rep: r.salesRep } : {});
      })
      .catch(() => {
        askedAboutTrialEvent = false;
      });
  }, [running]);
  if (!b) return null;
  const a = b.access;
  const action = (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 14, flexShrink: 0, flexWrap: "wrap" }}>
      {demoLink}
      {partnerView ? (
        <Link to="/app/settings" hash="billing" className="v2-btn v2-btn-sm v2-btn-primary">
          Choose a plan
        </Link>
      ) : (
        <span style={{ fontSize: 12.5, color: V.muted }}>A partner can choose a plan in Settings.</span>
      )}
    </span>
  );
  if (a.state === "paused")
    return (
      <div role="alert" data-testid="billing-paused" style={bar(true)}>
        <span style={{ minWidth: 0 }}>
          <b>New work is paused.</b> {a.reason}
        </span>
        {action}
      </div>
    );
  if (a.state === "past_due")
    return (
      <div role="status" style={bar(true)}>
        <span style={{ minWidth: 0 }}>
          <b>Your last payment did not go through.</b> Razorpay will retry. Update the card or UPI mandate from the link in Razorpay's email to avoid a pause.
        </span>
      </div>
    );
  if (a.state === "trial" && a.trialNotStarted)
    return (
      <div role="status" data-testid="trial-banner" style={bar(false)}>
        <span style={{ minWidth: 0 }}>
          <b>Your free trial starts with your first upload.</b> 14 days, no card needed.
        </span>
        {demoLink}
      </div>
    );
  if (a.state === "trial" && a.trialDaysLeft != null)
    return (
      <div role="status" data-testid="trial-banner" style={bar(a.trialDaysLeft <= 3)}>
        <span style={{ minWidth: 0 }}>
          <b>
            {a.trialDaysLeft <= 1 ? "Last day of your free trial." : `${a.trialDaysLeft} days left in your free trial.`}
          </b>{" "}
          Every Firm feature with 25 free WhatsApp reminders, up to {a.maxActiveClients} active clients and {a.maxDocuments} documents. No card needed.
        </span>
        {action}
      </div>
    );
  return null;
}

const bar = (urgent: boolean): React.CSSProperties => ({
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12,
  flexWrap: "wrap",
  padding: "10px 14px",
  marginBottom: 18,
  borderRadius: 12,
  fontSize: 13,
  lineHeight: 1.5,
  background: urgent ? "#FBE9E6" : V.gray,
  color: urgent ? V.maroon : V.ink,
  border: `1px solid ${urgent ? "rgba(138,30,24,.18)" : "rgba(0,0,0,.05)"}`,
});
