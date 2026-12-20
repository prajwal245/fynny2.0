/**
 * The agent team, shown as product rather than described: a list of agents on the left and, on the right, the screen that
 * agent produces. The panel changes with the agent (it advances by itself while on screen, and stops once the visitor picks one).
 * Every name and figure is an example and the page says so. Colours come only from the marketing palette.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useInView, useReducedMotion } from "framer-motion";
import { Check } from "lucide-react";
import { css } from "./css";
import { C, ON_PRIMARY } from "@/lib/sitePalette";
import { Head } from "./LaunchStory";

const MONO = "var(--font-geist-mono), 'Geist Mono', ui-monospace, monospace";

type Tone = "good" | "warn" | "bad" | "neutral";
const TONE: Record<Tone, [string, string]> = {
  good: ["rgba(31,90,70,.10)", C.green],
  warn: ["rgba(139,105,20,.12)", C.gold],
  bad: ["rgba(169,56,56,.10)", C.maroon],
  neutral: [C.pageAlt, C.body],
};
const Pill = ({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) => (
  <span style={css(`display:inline-flex;align-items:center;gap:6px;white-space:nowrap;background:${TONE[tone][0]};color:${TONE[tone][1]};border-radius:999px;padding:3px 10px;font-size:12px;font-weight:500`)}>
    <i style={css(`width:6px;height:6px;border-radius:99px;background:${TONE[tone][1]};display:block`)} />{children}
  </span>
);
const Label = ({ children }: { children: ReactNode }) => (
  <div style={css(`font-family:${MONO};font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:${C.muted}`)}>{children}</div>
);
const Num = ({ children }: { children: ReactNode }) => <span style={css(`font-family:${MONO};font-variant-numeric:tabular-nums`)}>{children}</span>;

type Col = { w?: string; right?: boolean };
function Table({ cols, head, rows }: { cols: Col[]; head: string[]; rows: ReactNode[][] }) {
  const tpl = cols.map((c) => c.w ?? "1fr").join(" ");
  const cell = (c: Col): string => `min-width:0;${c.right ? "text-align:right;justify-self:end" : ""}`;
  return (
    <div role="table" style={css(`border:1px solid ${C.line};border-radius:12px;overflow:hidden;background:${C.card}`)}>
      <div role="row" className="wb-row wb-head" style={{ gridTemplateColumns: tpl }}>
        {head.map((h, i) => <div key={h} role="columnheader" style={css(cell(cols[i]))}><Label>{h}</Label></div>)}
      </div>
      {rows.map((r, i) => (
        <div key={i} role="row" className="wb-row" style={{ gridTemplateColumns: tpl }}>
          {r.map((c, j) => <div key={j} role="cell" style={css(cell(cols[j]))}>{c}</div>)}
        </div>
      ))}
    </div>
  );
}

const Stat = ({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: Tone }) => (
  <div style={css(`border:1px solid ${C.line};border-radius:12px;padding:14px 16px;background:${C.card};min-width:0`)}>
    <Label>{label}</Label>
    <div style={css(`margin-top:8px;font-size:22px;font-weight:500;letter-spacing:-0.02em;font-family:${MONO};font-variant-numeric:tabular-nums;color:${tone ? TONE[tone][1] : C.ink}`)}>{value}</div>
    {sub && <div style={css(`margin-top:2px;font-size:12.5px;color:${C.body}`)}>{sub}</div>}
  </div>
);

const Chat = ({ children }: { children: ReactNode }) => (
  <div style={css(`align-self:start;max-width:420px;background:${C.pageAlt};border-radius:4px 16px 16px 16px;padding:12px 14px;font-size:13.5px;line-height:1.5`)}>{children}</div>
);

type Item = { key: string; name: string; line: string; title: string; ctx: string; you: string; panel: ReactNode };

const ITEMS: Item[] = [
  {
    key: "chaser", name: "Chaser", line: "Collects what is missing from clients.", title: "Document requests", ctx: "August · 30 clients", you: "You set when and how often it follows up.",
    panel: (
      <>
        <Table cols={[{ w: "1.3fr" }, { w: "1fr" }, { w: "auto", right: true }]} head={["Client", "Needed", "Status"]} rows={[
          ["Sharma Traders", "Bank statement", <Pill tone="good" key="a">Received</Pill>],
          ["Kapoor & Sons", "Bank statement", <Pill tone="warn" key="b">Reminded, day 3</Pill>],
          ["Iyer Textiles", "Tally export", <Pill tone="warn" key="c">Reminded, day 7</Pill>],
          ["Rao Logistics", "Bank statement", <Pill tone="bad" key="d">With partner, day 10</Pill>],
        ]} />
        <Chat>Hi Kapoor &amp; Sons, we still need your August bank statement. You can reply here with the file, or upload it through this secure link. No login needed.</Chat>
      </>
    ),
  },
  {
    key: "extract", name: "Extract", line: "Reads statements and proves them.", title: "HDFC Current A/c, August", ctx: "412 lines read", you: "You decide what to do with a held file.",
    panel: (
      <>
        <div className="wb-stats">
          <Stat label="Opening" value="₹12,40,310" />
          <Stat label="Credits" value="₹8,92,400" sub="126 lines" />
          <Stat label="Debits" value="₹7,18,925" sub="286 lines" />
          <Stat label="Closing" value="₹14,13,785" />
        </div>
        <div style={css(`border:1px solid ${C.line};border-radius:12px;background:${C.card};padding:6px 16px`)}>
          {[["Opening and closing balance tie to the bank’s own figures", "good", "Ties"], ["Debit and credit totals tie", "good", "Ties"], ["Line counts tie to the statement", "good", "Ties"], ["Two lines the reader was unsure of", "warn", "Held for review"]].map(([t, tone, p]) => (
            <div key={t} className="wb-line"><span style={css("font-size:13.5px")}>{t}</span><Pill tone={tone as Tone}>{p}</Pill></div>
          ))}
        </div>
      </>
    ),
  },
  {
    key: "recon", name: "Recon", line: "Matches bank to books.", title: "Reconciliation", ctx: "Sharma Traders · August", you: "You decide every exception.",
    panel: (
      <>
        <div style={css(`border:1px solid ${C.line};border-radius:12px;background:${C.card};padding:16px`)}>
          <div style={css("display:flex;justify-content:space-between;align-items:baseline;gap:12px")}>
            <div><span style={css("font-size:26px;font-weight:500;letter-spacing:-0.02em")}><Num>409</Num></span><span style={css(`font-size:15px;color:${C.body}`)}> of 412 lines matched</span></div>
            <Pill tone="warn">3 exceptions</Pill>
          </div>
          <div style={css(`margin-top:12px;height:6px;border-radius:99px;background:${C.line};overflow:hidden`)}><div style={css(`width:99.3%;height:100%;background:${C.green};border-radius:99px`)} /></div>
        </div>
        <Table cols={[{ w: "1.4fr" }, { w: "1.6fr" }, { w: "auto", right: true }]} head={["Line", "Why it needs you", "Owner"]} rows={[
          [<span key="a"><Num>₹18,500</Num> in, UPI</span>, "Receipt with no entry in the books", <Pill key="a2">Anil</Pill>],
          [<span key="b"><Num>₹62,000</Num> out, NEFT</span>, "Books show ₹200 more", <Pill key="b2">Meera</Pill>],
          [<span key="c"><Num>₹9,800</Num> out, cheque</span>, "Cleared in a different month", <Pill tone="warn" key="c2">Unassigned</Pill>],
        ]} />
      </>
    ),
  },
  {
    key: "gst", name: "GST", line: "Protects credit and checks returns.", title: "GSTR-2B against purchases", ctx: "August", you: "You chase and you file. It never files for you.",
    panel: (
      <>
        <div className="wb-stats wb-stats3">
          <Stat label="Credit matched" value="₹6,42,180" tone="good" />
          <Stat label="Credit at risk" value="₹48,320" tone="bad" />
          <Stat label="On portal, not booked" value="7 invoices" tone="warn" />
        </div>
        <Table cols={[{ w: "1.4fr" }, { w: "1fr" }, { w: "auto", right: true }]} head={["Supplier", "Credit at risk", "Follow-up"]} rows={[
          ["Metro Packaging", <Num key="a">₹21,600</Num>, <Pill tone="good" key="a2">Message ready</Pill>],
          ["Shree Polymers", <Num key="b">₹14,040</Num>, <Pill tone="good" key="b2">Message ready</Pill>],
          ["Anand Traders", <Num key="c">₹12,680</Num>, <Pill tone="good" key="c2">Message ready</Pill>],
        ]} />
      </>
    ),
  },
  {
    key: "year", name: "Year-end", line: "Prepares the review file.", title: "Year-end review", ctx: "FY 2025-26", you: "You decide what each finding means.",
    panel: (
      <>
        <Table cols={[{ w: "1.6fr" }, { w: "auto", right: true }]} head={["Check", "Result"]} rows={[
          ["Sales against GSTR-1", <Pill tone="warn" key="a">To look at, 2 months</Pill>],
          ["Reverse charge", <Pill tone="good" key="b">Nothing found</Pill>],
          ["AIS against books", <Pill key="c">Not checked, needs the AIS file</Pill>],
          ["Ledgers opened and closed in the year", <Pill tone="good" key="d">Nothing found</Pill>],
          ["Entries closed by journal", <Pill tone="warn" key="e">To look at, 3 entries</Pill>],
        ]} />
        <div style={css(`font-size:13px;color:${C.body};line-height:1.5`)}>A check without its file says <strong style={{ fontWeight: 600, color: C.ink }}>Not checked</strong> and names the file. It never says Passed.</div>
      </>
    ),
  },
  {
    key: "post", name: "Posting", line: "Enters approved items in Tally.", title: "Post to Tally", ctx: "HDFC line 14", you: "You approve every entry. Writing is off until you turn it on.",
    panel: (
      <div className="wb-split">
        <div style={css(`border:1px solid ${C.line};border-radius:12px;background:${C.card};padding:18px;display:flex;flex-direction:column;gap:14px`)}>
          <div style={css("display:flex;justify-content:space-between;align-items:center")}><Label>Payment, 14 Aug</Label><Pill tone="good">Ledger suggested</Pill></div>
          <div style={css("font-size:30px;font-weight:500;letter-spacing:-0.03em")}><Num>₹4,720.00</Num></div>
          <div style={css(`display:grid;gap:8px;font-size:13.5px`)}>
            <div className="wb-kv"><span>From</span><b>HDFC Current A/c</b></div>
            <div className="wb-kv"><span>To ledger</span><b>Bank Charges</b></div>
            <div className="wb-kv"><span>Why</span><b>Chosen the same way before</b></div>
          </div>
          <div style={css("display:flex;gap:10px;margin-top:4px")}>
            <span style={css(`background:${C.maroon};color:${ON_PRIMARY};border-radius:999px;padding:9px 20px;font-size:13.5px;font-weight:500`)}>Approve</span>
            <span style={css(`border:1px solid ${C.line};border-radius:999px;padding:9px 18px;font-size:13.5px;font-weight:500`)}>Change ledger</span>
          </div>
        </div>
        <ol className="wb-steps">
          {[["Suggested", "From your own Tally ledgers"], ["Approved", "By Meera, partner"], ["Posted", "Entered in Tally, once"], ["Confirmed", "Landed, and the day’s balance agrees"]].map(([a, b]) => (
            <li key={a}><span className="dot"><Check size={12} strokeWidth={3} aria-hidden="true" /></span><div><div style={css("font-size:14px;font-weight:500")}>{a}</div><div style={css(`font-size:12.5px;color:${C.body}`)}>{b}</div></div></li>
          ))}
        </ol>
      </div>
    ),
  },
  {
    key: "narrate", name: "Narrate", line: "Drafts the MIS you sign.", title: "August MIS", ctx: "Ready for sign-off", you: "The partner signs off.",
    panel: (
      <>
        <Table cols={[{ w: "1.4fr" }, { w: "1fr", right: true }]} head={["Figure", "August"]} rows={[
          ["Revenue", <Num key="a">₹21,40,000</Num>],
          ["Expenses", <Num key="b">₹16,85,600</Num>],
          [<strong key="c" style={{ fontWeight: 600 }}>Net operating result</strong>, <strong key="c2" style={{ fontWeight: 600 }}><Num>₹4,54,400</Num></strong>],
        ]} />
        <div style={css(`border:1px dashed ${C.muted};border-radius:12px;padding:14px 16px;background:${C.card}`)}>
          <Label>Behind net operating result</Label>
          {[["UPI receipt, Sharma Traders", "₹18,500"], ["NEFT payment, Metro Packaging", "₹62,000"], ["Rent, August", "₹95,000"]].map(([t, v]) => (
            <div key={t} className="wb-line" style={{ padding: "8px 0" }}><span style={css("font-size:13.5px")}>{t}</span><Num>{v}</Num></div>
          ))}
        </div>
      </>
    ),
  },
];

export const WB_STYLES = `
.ls .wb { display:grid; grid-template-columns:minmax(0,300px) minmax(0,1fr); gap:32px; align-items:start; }
@media (max-width:960px){ .ls .wb { grid-template-columns:minmax(0,1fr); gap:20px; } }
.ls .wb-tabs { display:flex; flex-direction:column; gap:2px; }
@media (max-width:960px){ .ls .wb-tabs { flex-direction:row; overflow-x:auto; gap:8px; padding-bottom:4px; } }
.ls .wb-tab { all:unset; box-sizing:border-box; cursor:pointer; position:relative; display:block; padding:14px 16px 14px 18px; border-radius:12px; transition:background .25s ease; }
@media (max-width:960px){ .ls .wb-tab { flex:0 0 auto; padding:10px 16px; border:1px solid ${C.line}; } .ls .wb-tab .d { display:none; } }
.ls .wb-tab:hover { background:rgba(23,18,8,.04); }
.ls .wb-tab[aria-selected="true"] { background:${C.card}; box-shadow:0 1px 0 ${C.line}, 0 14px 30px -24px rgba(23,18,8,.35); }
.ls .wb-tab::before { content:""; position:absolute; left:0; top:14px; bottom:14px; width:2px; border-radius:2px; background:transparent; transition:background .25s ease; }
.ls .wb-tab[aria-selected="true"]::before { background:${C.maroon}; }
@media (max-width:960px){ .ls .wb-tab::before { display:none; } }
.ls .wb-tab:focus-visible { outline:2px solid ${C.maroon}; outline-offset:2px; }
.ls .wb-tab .n { font-size:15.5px; font-weight:500; }
.ls .wb-tab .d { margin-top:2px; font-size:13.5px; line-height:1.45; color:${C.body}; }
.ls .wb-win { text-align:left; background:${C.pageAlt}; border:1px solid ${C.line}; border-radius:22px; padding:10px; box-shadow:0 40px 80px -48px rgba(23,18,8,.45); }
.ls .wb-bar { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:10px 12px 12px; }
.ls .wb-bar .dots { display:flex; gap:6px; } .ls .wb-bar .dots i { width:9px; height:9px; border-radius:99px; background:${C.line}; display:block; box-shadow:inset 0 0 0 1px rgba(23,18,8,.08); }
.ls .wb-body { background:${C.page}; border-radius:14px; padding:20px; display:flex; flex-direction:column; gap:14px; min-height:430px; }
@media (max-width:560px){ .ls .wb-body { padding:14px; } }
.ls .wb-row { display:grid; gap:12px; align-items:center; padding:12px 16px; border-top:1px solid ${C.line}; font-size:13.5px; }
.ls .wb-row.wb-head { border-top:0; background:${C.page}; padding:9px 16px; }
@media (max-width:560px){ .ls .wb-row { padding:10px 12px; gap:8px; font-size:13px; } }
.ls .wb-stats { display:grid; grid-template-columns:repeat(4, minmax(0,1fr)); gap:10px; }
.ls .wb-stats3 { grid-template-columns:repeat(3, minmax(0,1fr)); }
@media (max-width:700px){ .ls .wb-stats, .ls .wb-stats3 { grid-template-columns:repeat(2, minmax(0,1fr)); } }
.ls .wb-line { display:flex; justify-content:space-between; align-items:center; gap:12px; padding:11px 0; border-top:1px solid ${C.line}; }
.ls .wb-line:first-child { border-top:0; }
.ls .wb-split { display:grid; grid-template-columns:minmax(0,1.2fr) minmax(0,1fr); gap:14px; }
@media (max-width:700px){ .ls .wb-split { grid-template-columns:minmax(0,1fr); } }
.ls .wb-kv { display:flex; justify-content:space-between; gap:12px; } .ls .wb-kv span { color:${C.body}; } .ls .wb-kv b { font-weight:500; text-align:right; }
.ls .wb-steps { list-style:none; margin:0; padding:6px 4px 0 8px; display:grid; gap:18px; position:relative; }
.ls .wb-steps li { display:flex; gap:12px; align-items:flex-start; position:relative; }
.ls .wb-steps li:not(:last-child)::after { content:""; position:absolute; left:10px; top:24px; bottom:-18px; width:1px; background:${C.green}; opacity:.35; }
.ls .wb-steps .dot { flex:0 0 21px; height:21px; border-radius:99px; background:${C.green}; color:${ON_PRIMARY}; display:grid; place-items:center; }
.ls .trio { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); border-top:1px solid ${C.line}; margin-top:56px; }
@media (max-width:760px){ .ls .trio { grid-template-columns:minmax(0,1fr); } }
.ls .trio > div { padding:28px 28px 0 0; } .ls .trio > div + div { padding-left:28px; border-left:1px solid ${C.line}; }
@media (max-width:760px){ .ls .trio > div + div { padding-left:0; border-left:0; border-top:1px solid ${C.line}; margin-top:24px; } }
@media (prefers-reduced-motion: reduce) { .ls .wb-tab { transition:none; } }
`;

const TRIO: [string, string, string][] = [
  ["01", "Agents prepare", "They collect, read, match, check and draft, so your team starts from a short list instead of a blank sheet."],
  ["02", "People decide", "Every exception, every posting and every follow-up waits for a person. Nothing is sent, posted or filed without one."],
  ["03", "The partner signs", "Every figure in the report opens to the lines behind it. You sign what you can see."],
];

export function Workbench() {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { margin: "-20% 0px" });
  const reduce = useReducedMotion();
  const [i, setI] = useState(0);
  const [auto, setAuto] = useState(true);
  useEffect(() => {
    if (!seen || reduce || !auto) return;
    const t = setInterval(() => setI((n) => (n + 1) % ITEMS.length), 6500);
    return () => clearInterval(t);
  }, [seen, reduce, auto]);
  const it = ITEMS[i];
  const pick = (n: number) => { setAuto(false); setI(n); };

  return (
    <section id="agents" className="ls" style={css("padding:80px 0 72px")}>
      <div className="wrap" ref={ref}>
        <Head kicker="Your agent team" title="Seven agents. One close. You make every decision." sub="This is what each one puts on your screen. Pick an agent to see it." />
        <div className="wb">
          <div className="wb-tabs" role="tablist" aria-label="Agents">
            {ITEMS.map((x, n) => (
              <button key={x.key} type="button" role="tab" id={`tab-${x.key}`} aria-selected={n === i} aria-controls="wb-panel" className="wb-tab" onClick={() => pick(n)}>
                <div className="n">{x.name}</div>
                <div className="d">{x.line}</div>
              </button>
            ))}
          </div>
          <div className="wb-win" role="tabpanel" id="wb-panel" aria-labelledby={`tab-${it.key}`}>
            <div className="wb-bar">
              <div className="dots" aria-hidden="true"><i /><i /><i /></div>
              <div style={css(`font-family:${MONO};font-size:12px;color:${C.body};text-align:center`)}>{it.title} · {it.ctx}</div>
              <span className="hide-sm" style={css(`font-family:${MONO};font-size:11px;color:${C.muted}`)}>Example</span>
            </div>
            <div className="wb-body">
                <motion.div key={it.key} initial={reduce ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.28 }} style={{ display: "flex", flexDirection: "column", gap: 14, flex: 1 }}>
                  {it.panel}
                </motion.div>
              <div style={css(`margin-top:auto;padding-top:14px;border-top:1px solid ${C.line};display:flex;align-items:center;gap:10px;font-size:13.5px;font-weight:500;color:${C.maroon}`)}>
                <Check size={16} aria-hidden="true" />{it.you}
              </div>
            </div>
          </div>
        </div>
        <p style={css(`margin:14px 0 0;font-size:12.5px;color:${C.muted};text-align:center`)}>Example screens. Names and figures are illustrative.</p>

        <div className="trio">
          {TRIO.map(([n, h, t]) => (
            <div key={n}>
              <div style={css(`font-family:${MONO};font-size:12px;color:${C.maroon}`)}>{n}</div>
              <h3 style={css("margin:10px 0 8px;font-size:20px;font-weight:500;letter-spacing:-0.02em")}>{h}</h3>
              <p style={css(`margin:0;font-size:15px;line-height:1.6;color:${C.body}`)}>{t}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export const WORKBENCH_AGENTS = ITEMS.map((x) => x.name);
