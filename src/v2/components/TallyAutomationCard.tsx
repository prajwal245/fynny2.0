/**
 * Dashboard home, right-hand column: the Tally auto-posting feature, and the one next step for this firm. The card never posts
 * anything. It says where the firm stands (connect Tally, turn writing on, or live) and sends them to Settings → Integrations.
 * Trust is stated up front: every entry waits for a partner's approval, and the audit trail records each step.
 */
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Check, X } from "lucide-react";
import { getPostingMode, tallyConnectors } from "@/lib/practice/practice.functions";
import { V } from "../ui";
import { TallyIcon } from "./BrandIcons";

export type TallyCardState = "loading" | "connect" | "enable" | "live" | "unavailable";

/** Where the firm stands. `connected` is a connector online; `postingOn` is the firm-level switch; `wrote` is a posting already done. */
export function tallyCardState(i: { connected: boolean; postingOn: boolean; wrote: boolean } | null): TallyCardState {
  if (!i) return "loading";
  if (!i.postingOn) return "unavailable";
  if (!i.connected) return "connect";
  return i.wrote ? "live" : "enable";
}

const COPY: Record<Exclude<TallyCardState, "loading">, { badge: string; tone: string; title: string; text: string; cta: string }> = {
  connect: {
    badge: "New",
    tone: "#1F4E9C",
    title: "Post to Tally on its own",
    text: "Connect TallyPrime once. FynHelp prepares each voucher from your reconciled bank lines and posts it after you approve.",
    cta: "Connect Tally",
  },
  enable: {
    badge: "Ready",
    tone: V.green,
    title: "Turn on auto-posting",
    text: "Your connector is online. Allow writing in the connector and approved entries go into the right company and year.",
    cta: "Set up auto-posting",
  },
  live: {
    badge: "On",
    tone: V.green,
    title: "Auto-posting is on",
    text: "Approved entries post to Tally and are checked back in the Day Book. Anything unclear is held for a person.",
    cta: "See what posted",
  },
  unavailable: {
    badge: "Soon",
    tone: V.muted,
    title: "Tally auto-posting",
    text: "Posting is not switched on for your firm yet. See how it works and what you will need.",
    cta: "How it works",
  },
};

const STEPS = ["Reads the bank line", "Prepares the voucher", "You approve", "Posts and verifies"];
const DISMISS_KEY = "fynhelp.tallyAutomationCard.dismissed";
const readDismissed = () => {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
};

export function TallyAutomationCard() {
  const [state, setState] = useState<TallyCardState>("loading");
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    setHidden(readDismissed());
    let live = true;
    (async () => {
      try {
        const [mode, list] = await Promise.all([getPostingMode(), tallyConnectors()]);
        const online = list.filter((c) => c.online);
        const wrote = online.some((c) => c.companies.some((co) => co.last_synced_at));
        if (live) setState(tallyCardState({ connected: online.length > 0, postingOn: Boolean(mode.tally), wrote }));
      } catch {
        if (live) setState("connect");
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  if (hidden || state === "loading") return null;
  const c = COPY[state];
  return (
    <section className="tally-auto" data-testid="tally-automation-card" data-state={state} aria-label="Tally auto-posting">
      <style>{`
        .tally-auto{position:relative;background:${V.card};border:1px solid ${V.line};border-radius:18px;padding:18px 18px 16px;box-shadow:var(--v2-card-shadow);overflow:hidden;margin-bottom:14px}
        .tally-auto::before{content:"";position:absolute;right:-46px;top:-46px;width:150px;height:150px;border-radius:50%;background:radial-gradient(closest-side,${c.tone}22,transparent)}
        .tally-auto .ta-top{display:flex;align-items:center;gap:8px;margin-bottom:10px;position:relative}
        .tally-auto .ta-badge{font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;padding:2px 8px;border-radius:999px;background:${c.tone}1A;color:${c.tone}}
        .tally-auto .ta-close{margin-left:auto;background:none;border:0;cursor:pointer;color:${V.muted};padding:4px;border-radius:8px;line-height:0}
        .tally-auto .ta-close:hover{background:${V.gray}}
        .tally-auto h3{font-size:16px;margin:0 0 4px;position:relative}
        .tally-auto p{font-size:13px;line-height:1.55;color:${V.body};margin:0 0 12px;position:relative}
        .tally-auto ol{list-style:none;margin:0 0 14px;padding:0;position:relative;display:grid;gap:6px}
        .tally-auto li{display:flex;align-items:center;gap:9px;font-size:12.5px;color:${V.ink}}
        .tally-auto li .ta-dot{width:18px;height:18px;border-radius:50%;display:grid;place-items:center;font-size:10.5px;font-weight:700;background:${V.gray};color:${V.body};flex:0 0 auto}
        .tally-auto li.ta-you .ta-dot{background:${c.tone};color:#fff}
        .tally-auto .ta-safe{display:flex;gap:7px;align-items:flex-start;font-size:12px;color:${V.muted};margin:0 0 14px;position:relative}
        .tally-auto .ta-cta{display:inline-flex;align-items:center;gap:6px;position:relative}
        .tally-auto .ta-pulse{width:7px;height:7px;border-radius:50%;background:${c.tone};animation:ta-pulse 2s ease-in-out infinite}
        @keyframes ta-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(1.35)}}
        @media (prefers-reduced-motion:reduce){.tally-auto .ta-pulse{animation:none}}
      `}</style>
      <div className="ta-top">
        <TallyIcon size={26} />
        <span className="ta-badge">
          {state === "enable" && <span className="ta-pulse" style={{ display: "inline-block", marginRight: 5 }} aria-hidden="true" />}
          {c.badge}
        </span>
        <button
          className="ta-close"
          aria-label="Hide this card"
          title="Hide this card"
          onClick={() => {
            try {
              window.localStorage.setItem(DISMISS_KEY, "1");
            } catch {
              /* private window: hidden for this visit only */
            }
            setHidden(true);
          }}
        >
          <X size={14} />
        </button>
      </div>
      <h3>{c.title}</h3>
      <p>{c.text}</p>
      <ol aria-label="How auto-posting works">
        {STEPS.map((s, i) => (
          <li key={s} className={i === 2 ? "ta-you" : undefined}>
            <span className="ta-dot">{i === 2 ? <Check size={11} /> : i + 1}</span>
            {s}
          </li>
        ))}
      </ol>
      <div className="ta-safe">
        <Check size={13} style={{ marginTop: 2, flex: "0 0 auto", color: V.green }} />
        <span>Nothing posts without your approval. Each step is kept in the audit trail.</span>
      </div>
      <Link to="/app/settings" search={{ tab: "integrations" } as never} className="v2-btn v2-btn-primary ta-cta" data-testid="tally-automation-cta">
        {c.cta} <ArrowRight size={14} />
      </Link>
    </section>
  );
}
