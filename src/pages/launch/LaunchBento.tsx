/**
 * The agent team as a bento: four large cards, each holding a small live screen from the product, then a dense grid of the
 * rest of the close. White cards on a warm page, one coral accent. Every name and figure is an example and the page says so.
 * Colours come only from the marketing palette.
 */
import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { ArrowUpRight, BellRing, ClipboardCheck, Download, FileCheck2, FileDown, GitCompareArrows, Lock, MessageSquareText, Receipt, ScrollText, Send, UserCheck, Users } from "lucide-react";
import { css } from "./css";
import { C } from "@/lib/sitePalette";
import { Em, Head } from "./LaunchStory";

const MONO = "var(--font-geist-mono), 'Geist Mono', ui-monospace, monospace";
const CORAL_SOFT = "rgba(226,103,63,.16)";

const Chip = ({ children, tone = "coral" }: { children: ReactNode; tone?: "coral" | "bad" | "good" | "plain" }) => {
  const [bg, fg] = tone === "coral" ? [CORAL_SOFT, C.maroonDeep] : tone === "bad" ? ["rgba(169,56,56,.10)", C.maroon] : tone === "good" ? ["rgba(31,90,70,.10)", C.green] : [C.pageAlt, C.body];
  return <span style={css(`display:inline-block;white-space:nowrap;background:${bg};color:${fg};border-radius:999px;padding:3px 10px;font-size:12px;font-weight:500`)}>{children}</span>;
};
const Dot = ({ children }: { children: ReactNode }) => (
  <span style={css(`flex:0 0 auto;width:34px;height:34px;border-radius:99px;background:${C.card};border:1px solid ${C.line};display:grid;place-items:center;color:${C.ink}`)}>{children}</span>
);
const Num = ({ children }: { children: ReactNode }) => <span style={css(`font-family:${MONO};font-variant-numeric:tabular-nums`)}>{children}</span>;

/** A white row on the grey panel: icon, label and value on the left, a chip on the right. */
const Row = ({ icon, label, value, chip }: { icon: ReactNode; label: string; value: ReactNode; chip?: ReactNode }) => (
  <div className="bn-row">
    <Dot>{icon}</Dot>
    <div style={{ minWidth: 0, flex: 1 }}>
      <div style={css(`font-size:12.5px;color:${C.body}`)}>{label}</div>
      <div style={css("font-size:15px;font-weight:500")}>{value}</div>
    </div>
    {chip}
  </div>
);

const BARS = [38, 54, 34, 62, 46, 100];
const MONTHS = ["Mar", "Apr", "May", "Jun", "Jul", "Aug"];

type Core = { agent: string; title: string; body: string; you: string; ui: ReactNode };
export const CORE: Core[] = [
  {
    agent: "Chaser", title: "Collect documents without chasing", you: "You set when and how often it follows up",
    body: "Follows up with clients on WhatsApp and email until the statements arrive. Clients reply or upload, with no login and nothing to install.",
    ui: (
      <>
        <Row icon={<FileCheck2 size={16} />} label="Statements received" value={<><Num>26</Num> of 30 clients</>} chip={<Chip>+4 today</Chip>} />
        <Row icon={<BellRing size={16} />} label="Reminders in progress" value={<Num>3</Num>} chip={<Chip tone="plain">Day 3 to 7</Chip>} />
        <Row icon={<UserCheck size={16} />} label="With a partner" value={<Num>1</Num>} chip={<Chip tone="bad">Day 10</Chip>} />
      </>
    ),
  },
  {
    agent: "GST", title: "Know your credit position before the portal does", you: "You chase, and you file. It never files for you",
    body: "Compares GSTR-2B with your purchase register, shows the credit at risk and drafts the supplier follow-ups. Checks your returns against your books too.",
    ui: (
      <div className="bn-chart">
        <div style={css("display:flex;justify-content:space-between;align-items:baseline;gap:10px")}>
          <div><span style={css("font-size:26px;font-weight:500;letter-spacing:-0.02em")}><Num>₹48,320</Num></span><span style={css(`font-size:13px;color:${C.body}`)}> credit at risk</span></div>
          <Chip>7 invoices not booked</Chip>
        </div>
        <div className="bars" role="img" aria-label="Credit difference by month, highest in August">
          {BARS.map((h, i) => (
            <div key={MONTHS[i]} className="col">
              <div className="barwrap">
                {i === 5 && <span className="tip">₹48,320</span>}
                <div className={i === 5 ? "bar hot" : "bar"} style={{ height: `${h}%` }} />
              </div>
              <span className="m">{MONTHS[i]}</span>
            </div>
          ))}
        </div>
      </div>
    ),
  },
  {
    agent: "Recon", title: "Match bank to books, review only the exceptions", you: "You decide every exception",
    body: "Clears the routine lines, sets aside transfers between a client’s own accounts, and gives each exception a reason and an owner.",
    ui: (
      <>
        <div className="bn-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
          <div style={css("display:flex;justify-content:space-between;align-items:baseline")}>
            <div><span style={css("font-size:22px;font-weight:500;letter-spacing:-0.02em")}><Num>409</Num></span><span style={css(`font-size:13px;color:${C.body}`)}> of 412 lines matched</span></div>
            <Chip>3 exceptions</Chip>
          </div>
          <div style={css(`height:6px;border-radius:99px;background:${C.line};overflow:hidden`)}><div style={css(`width:99.3%;height:100%;background:${C.coral};border-radius:99px`)} /></div>
        </div>
        {[["UPI, Sharma Traders", "Receipt not in the books", "₹18,500", "Anil"], ["NEFT, Kapoor & Sons", "Books show ₹200 more", "₹62,000", "Meera"]].map(([a, b, v, o]) => (
          <div key={a} className="bn-row">
            <Dot><GitCompareArrows size={16} /></Dot>
            <div style={{ minWidth: 0, flex: 1 }}><div style={css("font-size:14px;font-weight:500")}>{a}</div><div style={css(`font-size:12px;color:${C.body}`)}>{b}</div></div>
            <div style={css("text-align:right")}><div style={css("font-size:14px;font-weight:500")}><Num>{v}</Num></div><div style={css(`font-size:12px;color:${C.maroon}`)}>{o}</div></div>
          </div>
        ))}
      </>
    ),
  },
  {
    agent: "Posting", title: "Update Tally, one approved entry at a time", you: "You approve every entry. Writing is off until you turn it on",
    body: "Suggests the ledger for each entry, and after approval writes it into Tally and confirms it landed.",
    ui: (
      <>
        <div className="bn-row" style={{ justifyContent: "space-between" }}>
          <span style={css("font-size:14px;font-weight:500")}>Post to Tally</span>
          <span style={css(`background:${CORAL_SOFT};color:${C.maroonDeep};border-radius:999px;padding:5px 12px;font-size:12px;font-weight:500`)}>1 waiting for you</span>
        </div>
        {[["Bank Charges", "HDFC line 14", "₹4,720", "Waiting for approval", "coral"], ["Rent", "HDFC line 9", "₹95,000", "Posted", "plain"], ["Insurance", "HDFC line 3", "₹12,300", "Confirmed in Tally", "good"]].map(([a, b, v, s, t]) => (
          <div key={a} className="bn-row">
            <Dot><Send size={15} /></Dot>
            <div style={{ minWidth: 0, flex: 1 }}><div style={css("font-size:14px;font-weight:500")}>{a}</div><div style={css(`font-size:12px;color:${C.body}`)}>{b}</div></div>
            <div style={css("text-align:right")}><div style={css("font-size:14px;font-weight:500")}><Num>{v}</Num></div><Chip tone={t as "coral" | "plain" | "good"}>{s}</Chip></div>
          </div>
        ))}
      </>
    ),
  },
];

type More = { icon: ReactNode; title: string; body: string };
export const MORE: More[] = [
  { icon: <FileCheck2 size={16} />, title: "Statement proof", body: "Every statement is tied to the bank’s own totals. One that does not tie is held for a person." },
  { icon: <MessageSquareText size={16} />, title: "MIS drafts", body: "Every figure opens to the bank and book lines behind it, ready for the partner to sign." },
  { icon: <ClipboardCheck size={16} />, title: "Year-end review", body: "Checks from the files already uploaded. A check missing its file says so, and never says Passed." },
  { icon: <ScrollText size={16} />, title: "Return checks", body: "GSTR-1 and GSTR-3B against your books, month by month, with each difference as a figure." },
  { icon: <UserCheck size={16} />, title: "Owners and review", body: "Every exception has an owner, a note and a history, with senior review when you want it." },
  { icon: <Lock size={16} />, title: "Period lock", body: "A closed month never changes silently. If a document changes, the lock says so." },
  { icon: <FileDown size={16} />, title: "Evidence pack", body: "One click gives the month’s evidence as a PDF and a CSV for your file." },
  { icon: <Users size={16} />, title: "Unlimited users", body: "Your whole team works in the same close, at one price per active client." },
  { icon: <Download size={16} />, title: "Your data, yours", body: "Export everything whenever you want. Archived clients can be restored for 14 days." },
];

const TRIO: [string, string, string][] = [
  ["01", "Agents prepare", "They collect, read, match, check and draft, so your team starts from a short list instead of a blank sheet."],
  ["02", "People decide", "Every exception, every posting and every follow-up waits for a person. Nothing is sent, posted or filed without one."],
  ["03", "The partner signs", "Every figure in the report opens to the lines behind it. You sign what you can see."],
];

export const BENTO_STYLES = `
.ls .bento { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:20px; }
@media (max-width:860px){ .ls .bento { grid-template-columns:minmax(0,1fr); } }
.ls .bn { background:${C.card}; border-radius:28px; padding:14px 14px 26px; box-shadow:0 1px 0 ${C.line}, 0 30px 60px -44px rgba(23,18,8,.5); transition:transform .5s cubic-bezier(.16,1,.3,1), box-shadow .3s ease; display:flex; flex-direction:column; min-width:0; }
.ls .bn:hover { transform:translateY(-4px); box-shadow:0 1px 0 ${C.line}, 0 40px 70px -44px rgba(23,18,8,.55); }
.ls .bn-panel { background:${C.page}; border-radius:20px; padding:14px; display:flex; flex-direction:column; gap:8px; min-height:272px; justify-content:center; }
.ls .bn-row { display:flex; align-items:center; gap:12px; background:${C.card}; border-radius:14px; padding:12px 14px; min-width:0; }
.ls .bn-chart { background:${C.card}; border-radius:14px; padding:16px; display:flex; flex-direction:column; gap:16px; }
.ls .bars { display:flex; align-items:flex-end; gap:10px; height:150px; margin-top:22px; }
.ls .bars .col { flex:1; display:flex; flex-direction:column; align-items:center; gap:8px; height:100%; min-width:0; }
.ls .bars .barwrap { position:relative; flex:1; width:100%; display:flex; align-items:flex-end; }
.ls .bars .bar { width:100%; border-radius:8px; background:${C.pageAlt}; }
.ls .bars .bar.hot { background:repeating-linear-gradient(135deg, ${C.coral} 0 4px, rgba(226,103,63,.5) 4px 8px); }
.ls .bars .tip { position:absolute; top:-26px; left:50%; transform:translateX(-50%); background:${C.ink}; color:${C.onDark}; font-family:${MONO}; font-size:11px; padding:3px 8px; border-radius:7px; white-space:nowrap; }
.ls .bars .m { font-size:12px; color:${C.body}; }
.ls .bn-copy { padding:22px 14px 0; flex:1; display:flex; flex-direction:column; }
.ls .bn-tag { display:inline-flex; align-items:center; gap:8px; font-size:12px; font-weight:500; color:${C.maroonDeep}; }
.ls .bn-tag::before { content:""; width:6px; height:6px; border-radius:99px; background:${C.coral}; }
.ls .bn-more { display:inline-flex; align-items:center; gap:6px; margin-top:auto; padding-top:16px; font-size:14px; font-weight:500; color:${C.ink}; }
.ls .mini { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:14px; }
@media (max-width:960px){ .ls .mini { grid-template-columns:repeat(2, minmax(0,1fr)); } }
@media (max-width:560px){ .ls .mini { grid-template-columns:minmax(0,1fr); } }
.ls .mn { background:${C.card}; border-radius:20px; padding:20px; box-shadow:0 1px 0 ${C.line}; transition:transform .45s cubic-bezier(.16,1,.3,1), box-shadow .3s ease; }
.ls .mn:hover { transform:translateY(-3px); box-shadow:0 1px 0 ${C.line}, 0 26px 44px -34px rgba(23,18,8,.5); }
.ls .mn .ic { width:36px; height:36px; border-radius:99px; background:${C.coral}; color:${C.ink}; display:grid; place-items:center; }
.ls .trio { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); border-top:1px solid ${C.line}; margin-top:64px; }
@media (max-width:760px){ .ls .trio { grid-template-columns:minmax(0,1fr); } }
.ls .trio > div { padding:28px 28px 0 0; } .ls .trio > div + div { padding-left:28px; border-left:1px solid ${C.line}; }
@media (max-width:760px){ .ls .trio > div + div { padding-left:0; border-left:0; border-top:1px solid ${C.line}; margin-top:24px; } }
@media (prefers-reduced-motion: reduce) { .ls .bn, .ls .mn { transition:none; } }
`;

const fade = (i: number) => ({ initial: { opacity: 0, y: 18 }, whileInView: { opacity: 1, y: 0 }, viewport: { once: true, margin: "-60px" }, transition: { duration: 0.5, delay: (i % 3) * 0.07 } });

export function Bento() {
  return (
    <section id="agents" className="ls" style={css("padding:88px 0 72px")}>
      <div className="wrap">
        <Head kicker="Core capabilities" title={<>Run the whole close from <Em>one place</Em></>} sub="Seven agents take the work off your team’s desk. You make every decision." />
        <div className="bento">
          {CORE.map((c, i) => (
            <motion.article key={c.agent} className="bn" {...fade(i)}>
              <div className="bn-panel">{c.ui}</div>
              <div className="bn-copy">
                <div className="bn-tag">{c.agent} agent</div>
                <h3 style={css("margin:10px 0 8px;font-size:22px;font-weight:500;line-height:1.25;letter-spacing:-0.02em")}>{c.title}</h3>
                <p style={css(`margin:0;font-size:15px;line-height:1.6;color:${C.body}`)}>{c.body}</p>
                <div className="bn-more">{c.you}<ArrowUpRight size={15} aria-hidden="true" /></div>
              </div>
            </motion.article>
          ))}
        </div>
        <p style={css(`margin:14px 0 0;font-size:12.5px;color:${C.muted};text-align:center`)}>Example screens. Names and figures are illustrative.</p>

        <div style={{ height: 88 }} />
        <Head kicker="Everything else in the close" title={<>What a partner needs <Em>to sign with confidence</Em></>} />
        <div className="mini">
          {MORE.map((m, i) => (
            <motion.div key={m.title} className="mn" {...fade(i)}>
              <div className="ic">{m.icon}</div>
              <h3 style={css("margin:16px 0 6px;font-size:16px;font-weight:500")}>{m.title}</h3>
              <p style={css(`margin:0;font-size:14px;line-height:1.55;color:${C.body}`)}>{m.body}</p>
            </motion.div>
          ))}
        </div>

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

export const BENTO_AGENTS = CORE.map((c) => c.agent);
