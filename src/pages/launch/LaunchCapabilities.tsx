/**
 * The launch page's agent team: what each agent does for the firm, in business terms, and what stays with a person.
 * Same cards, kickers and dark card as the rest of the page. Every line is something the product does today; what is
 * not built yet lives in the FAQ under "What’s coming next?".
 */
import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { BellRing, Check, ClipboardCheck, FileCheck2, GitCompareArrows, MessageSquareText, Receipt, Send } from "lucide-react";
import { css } from "./css";
import { C } from "@/lib/sitePalette";
import { Head } from "./LaunchStory";

type Agent = { icon: ReactNode; tag: string; title: string; body: string; you: string };

export const CAPABILITIES: Agent[] = [
  { icon: <BellRing size={22} />, tag: "Chaser", title: "Collects documents so your team does not have to.", body: "Follows up with clients on WhatsApp and email until the statements arrive. Clients reply or upload, with no login and nothing to install.", you: "You set when and how often it follows up." },
  { icon: <FileCheck2 size={22} />, tag: "Extract", title: "Reads every statement and bill.", body: "Ties each statement to the bank’s own totals and holds anything it is unsure of, so a wrong figure never reaches your books.", you: "You decide what to do with a held file." },
  { icon: <GitCompareArrows size={22} />, tag: "Recon", title: "Matches bank to books and hands you the exceptions.", body: "Clears the routine lines, sets aside transfers between a client’s own accounts, and gives each exception a reason and an owner.", you: "You decide every exception." },
  { icon: <Receipt size={22} />, tag: "GST", title: "Checks GST before it becomes a problem.", body: "Compares GSTR-2B with your purchase register, shows the credit at risk and drafts the supplier follow-ups. Checks your returns against your books too.", you: "You chase and you file. It never files for you." },
  { icon: <ClipboardCheck size={22} />, tag: "Year-end", title: "Prepares the year-end review.", body: "Runs the review checks on the files already uploaded: sales against returns, TDS against 26AS, opening balances against the audit, and ageing. It says plainly what it could not check.", you: "You decide what each finding means." },
  { icon: <Send size={22} />, tag: "Posting", title: "Posts to Tally, once you approve.", body: "Suggests the ledger for each entry, and after approval writes it into Tally and confirms it landed.", you: "You approve every entry. Writing is off until you turn it on." },
  { icon: <MessageSquareText size={22} />, tag: "Narrate", title: "Drafts the MIS from matched lines.", body: "Every figure opens to the bank and book lines behind it, and the month locks at sign-off with an evidence pack to keep.", you: "The partner signs off." },
];

const ALSO = ["Unlimited users", "Month locks at sign-off", "One-click evidence pack", "Export all your data"];

export const CAP_STYLES = `
.ls .caps { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap:16px; }
.ls .caps .card { display:flex; flex-direction:column; }
@media (min-width:1000px){ .ls .caps .rule { grid-column:span 2; } }
.ls .you { display:flex; gap:8px; align-items:flex-start; margin-top:auto; padding-top:14px; border-top:1px solid ${C.line}; font-size:13.5px; line-height:1.45; color:${C.maroon}; font-weight:500; }
.ls .chip { display:inline-flex; align-items:center; background:${C.card}; border:1px solid ${C.line}; border-radius:999px; padding:8px 16px; font-size:13.5px; font-weight:500; color:${C.ink}; }
`;

export function Capabilities() {
  return (
    <section id="capabilities" className="ls" style={css("padding:72px 0 56px")}>
      <div className="wrap">
        <Head kicker="Your agent team" title="Seven agents work the month. You approve what matters." sub="Each one takes a job off your team’s desk, and each one stops where your judgment starts." />
        <div className="caps">
          {CAPABILITIES.map((c, i) => (
            <motion.div key={c.tag} className="card" initial={{ opacity: 0, y: 18 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-60px" }} transition={{ duration: 0.5, delay: (i % 3) * 0.08 }}>
              <div style={css("display:flex;align-items:center;gap:12px")}>
                <div style={css(`width:46px;height:46px;border-radius:14px;background:rgba(226,103,63,.12);color:${C.maroon};display:grid;place-items:center;flex:0 0 auto`)}>{c.icon}</div>
                <span style={css(`font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;padding:3px 10px;border-radius:99px;background:${C.pageAlt};color:${C.maroonDeep};font-weight:600`)}>{c.tag}</span>
              </div>
              <h3 style={css("margin:16px 0 8px;font-size:18px;font-weight:500;line-height:1.3")}>{c.title}</h3>
              <p style={css(`margin:0 0 16px;font-size:14.5px;line-height:1.6;color:${C.body}`)}>{c.body}</p>
              <div className="you"><Check size={16} style={{ flex: "0 0 16px", marginTop: 2 }} aria-hidden="true" />{c.you}</div>
            </motion.div>
          ))}
          <motion.div className="card rule" initial={{ opacity: 0, y: 18 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-60px" }} transition={{ duration: 0.5, delay: 0.16 }}
            style={{ background: `linear-gradient(140deg, ${C.maroon} 0%, ${C.maroonDeep} 62%, ${C.inkDeep} 100%)`, color: C.onDark, border: 0, justifyContent: "center", gap: 10 }}>
            <div style={css(`font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:rgba(247,241,230,.62);font-weight:500`)}>The rule for every agent</div>
            <h3 style={css("margin:0;font-size:24px;font-weight:500;line-height:1.2;letter-spacing:-0.02em")}>Agents prepare. People decide. The partner signs.</h3>
            <p style={css("margin:0;font-size:14.5px;line-height:1.6;color:rgba(247,241,230,.62)")}>Nothing is sent, posted or filed without a person approving it.</p>
          </motion.div>
        </div>
        <div style={css("margin-top:28px;display:flex;flex-wrap:wrap;justify-content:center;gap:10px")}>
          {ALSO.map((t) => <span key={t} className="chip"><Check size={14} color={C.maroon} style={{ marginRight: 8 }} aria-hidden="true" />{t}</span>)}
        </div>
      </div>
    </section>
  );
}
