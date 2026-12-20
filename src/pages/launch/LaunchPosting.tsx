/**
 * Posting to Tally in business terms, shown the way the agents section shows the close: four steps that play while on screen and a log that
 * reads on its own without motion. The entry is an example and the page says so. Every guard listed is enforced in code
 * (docs/TALLY_POSTING.md, docs/TALLY_AUTOMATION.md).
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useInView, useReducedMotion } from "framer-motion";
import { BookCheck, Check, Lightbulb, PenLine, UserCheck } from "lucide-react";
import { css } from "./css";
import { C, ON_PRIMARY } from "@/lib/sitePalette";
import { Head } from "./LaunchStory";

const MONO = "var(--font-geist-mono), 'Geist Mono', ui-monospace, monospace";

export const POST_STEPS: { name: string; icon: ReactNode; line: string; log: string }[] = [
  { name: "Suggest", icon: <Lightbulb size={20} />, line: "Picks the right ledger from your own Tally.", log: "HDFC line 14, ₹4,720 out, not in the books. Suggested ledger: Bank Charges, as your team has chosen before." },
  { name: "Approve", icon: <UserCheck size={20} />, line: "A partner or manager approves the entry.", log: "Meera approves it as a Payment." },
  { name: "Post", icon: <PenLine size={20} />, line: "The entry goes into Tally.", log: "The entry is posted to your Tally company, once." },
  { name: "Confirm", icon: <BookCheck size={20} />, line: "Checks it landed, and that balances agree.", log: "Confirmed in Tally. The day’s balance agrees with the statement." },
];

const GUARDS = [
  "Only your own ledgers. FynHelp never creates a ledger.",
  "Nothing is written to your books without an approval, and writing is off until you turn it on.",
  "Every entry is confirmed in Tally, or held for you. Existing entries are never changed.",
];

export const POST_STYLES = `
.ls .pflow { display:grid; grid-template-columns:repeat(4, minmax(0,1fr)); gap:12px; }
@media (max-width:1020px){ .ls .pflow { grid-template-columns:repeat(2, minmax(0,1fr)); } }
@media (max-width:420px){ .ls .pflow { grid-template-columns:minmax(0,1fr); } }
.ls .pgrid { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:16px; margin-top:20px; }
@media (max-width:860px){ .ls .pgrid { grid-template-columns:minmax(0,1fr); } }
.ls .vch { background:${C.card}; border:1px solid ${C.line}; border-radius:18px; padding:20px; font-size:13.5px; }
.ls .vch .r { display:flex; justify-content:space-between; gap:12px; padding:8px 0; border-bottom:1px dashed ${C.line}; }
.ls .vch .r:last-child { border-bottom:0; }
.ls .vch .k { color:${C.body}; }
.ls .vch .v { font-family:${MONO}; font-weight:500; text-align:right; }
`;

/** The five posting steps, playing in turn while the section is on screen. */
export function PostingFlow() {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { margin: "-15% 0px" });
  const reduce = useReducedMotion();
  const [step, setStep] = useState(0);
  const [lines, setLines] = useState<number[]>([0]);
  const at = useRef(0);
  useEffect(() => {
    if (!seen || reduce) return;
    const t = setInterval(() => {
      const next = (at.current + 1) % POST_STEPS.length;
      at.current = next;
      setStep(next);
      setLines((l) => (next === 0 ? [0] : l.includes(next) ? l : [...l, next]));
    }, 2600);
    return () => clearInterval(t);
  }, [seen, reduce]);
  const shown = reduce ? POST_STEPS.map((_, i) => i) : lines;
  const status = step < 1 ? "Suggested" : step < 2 ? "Approved" : step < 3 ? "Posting" : "In Tally";

  return (
    <section id="posting" className="ls" style={css("padding:56px 0 72px")}>
      <div className="wrap" ref={ref}>
        <Head kicker="Agentic posting" title="Your books updated by an agent. Approved by you." sub="The agent does the data entry and the checking. A partner makes the decision." />
        <div className="pflow">
          {POST_STEPS.map((s, i) => (
            <div key={s.name} className="node" data-on={step === i} data-done={i < step}>
              <div className="ico">{i < step ? <Check size={20} /> : s.icon}</div>
              <div style={css("margin-top:10px;font-weight:600;font-size:15px")}>{s.name}</div>
              <div className="st">{s.line}</div>
              <div className="bar"><i key={`${s.name}-${step === i}`} /></div>
            </div>
          ))}
        </div>

        <div className="pgrid">
          <div className="vch" aria-label="An example entry">
            <div style={css(`font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:${C.muted};font-weight:500;margin-bottom:6px`)}>Example entry</div>
            {[["Entry type", "Payment"], ["Date", "14 Aug 2026"], ["Amount", "₹4,720.00"], ["Bank ledger", "HDFC Current A/c"], ["Ledger", "Bank Charges"], ["Status", status]].map(([k, v]) => (
              <div key={k} className="r"><span className="k">{k}</span><span className="v" style={k === "Status" ? { color: status === "In Tally" ? C.green : C.maroon } : undefined}>{v}</span></div>
            ))}
          </div>
          <div className="log" role="log" aria-label="What the posting agent did" style={{ minHeight: 0 }}>
            <AnimatePresence initial={false}>
              {shown.map((i) => (
                <motion.div key={i} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
                  <span className="a">{POST_STEPS[i].name}</span>
                  {POST_STEPS[i].log}
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </div>

        <ul style={css("list-style:none;margin:20px 0 0;padding:0;display:grid;grid-template-columns:repeat(auto-fit, minmax(min(100%, 300px), 1fr));gap:12px")}>
          {GUARDS.map((g) => (
            <li key={g} className="lift" style={css(`display:flex;gap:12px;align-items:flex-start;background:${C.card};border:1px solid ${C.line};border-radius:16px;padding:14px 16px;font-size:14.5px;line-height:1.5`)}>
              <span style={css(`flex:0 0 22px;width:22px;height:22px;border-radius:99px;background:${C.maroon};color:${ON_PRIMARY};display:grid;place-items:center;margin-top:1px`)}><Check size={14} strokeWidth={3} aria-hidden="true" /></span>
              {g}
            </li>
          ))}
        </ul>
        <p style={css(`margin:12px 0 0;font-size:12.5px;color:${C.muted};text-align:center`)}>An example entry. Names and figures are illustrative.</p>
      </div>
    </section>
  );
}
