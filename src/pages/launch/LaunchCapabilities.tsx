/**
 * The launch page's "everything it does" section: the product beyond the monthly bank-to-books flow, one card per area.
 * Same cards, kickers and chips as the rest of the page. Every line here is something the product does today; the
 * things that are not built yet live in the FAQ under "What’s coming next?".
 */
import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { BellRing, CalendarCheck, ClipboardCheck, FileCheck2, GitCompareArrows, Receipt, ScrollText, Send } from "lucide-react";
import { css } from "./css";
import { C } from "@/lib/sitePalette";
import { Head } from "./LaunchStory";

type Cap = { icon: ReactNode; tag: string; title: string; body: string; chips: string[] };

export const CAPABILITIES: Cap[] = [
  {
    icon: <BellRing size={22} />,
    tag: "Chaser",
    title: "Clients are chased for you, on a schedule.",
    body: "Reminders go out on WhatsApp and email, by default on days 0, 3 and 7, and a partner is told on day 10. Clients reply on WhatsApp or upload through a secure link, with no login. Statements emailed to your firm inbox come in too.",
    chips: ["WhatsApp and email", "No client login", "Gmail intake"],
  },
  {
    icon: <FileCheck2 size={22} />,
    tag: "Extract",
    title: "Every statement is proved against the bank’s own figures.",
    body: "Opening and closing balance, debit and credit counts and totals are tied to what the bank prints. A statement that does not tie is held for a person, never filed wrong. Locked PDFs open with a password that is used once and not saved.",
    chips: ["ICICI, HDFC, SBI", "Indian Bank, Union Bank", "Scans and photos"],
  },
  {
    icon: <GitCompareArrows size={22} />,
    tag: "Recon",
    title: "Matched line by line, with a reason for every exception.",
    body: "Each bank account is matched against its own ledger. Transfers between a client’s own accounts and UPI reversals are paired, and any pair can be undone. Every exception has an owner, a note and a history, with senior review when you want it.",
    chips: ["Own-account transfers", "UPI reversals", "Owner and history"],
  },
  {
    icon: <Receipt size={22} />,
    tag: "GST",
    title: "GSTR-2B against your purchase register.",
    body: "See credit matched, credit at risk and invoices on the portal that you have not booked. Each supplier with missing invoices gets a ready message to send on WhatsApp. Nothing is filed or changed.",
    chips: ["30+ invoice checks", "Supplier follow-up list", "Read only"],
  },
  {
    icon: <ScrollText size={22} />,
    tag: "Returns",
    title: "Your returns checked against your books.",
    body: "GSTR-1 and GSTR-3B against the sales register, credit claimed against credit shown on GSTR-2B, and reverse charge liability. Each difference comes as a figure you can act on, month by month.",
    chips: ["GSTR-1 and 3B", "Claimed vs 2B", "Reverse charge"],
  },
  {
    icon: <ClipboardCheck size={22} />,
    tag: "Year-end",
    title: "Year-end checks from the files already on the client.",
    body: "Sales against GSTR-1, reverse charge, AIS against books, chart of accounts, ledgers opened and closed, unchanged balances and entries closed by journal. A check that is missing a file says Not checked and names the file. It never says Passed.",
    chips: ["Opening vs audited closing", "TDS against 26AS", "Debtor and creditor ageing"],
  },
  {
    icon: <Send size={22} />,
    tag: "Tally",
    title: "Post to Tally, one approved entry at a time.",
    body: "A partner approves each entry against a ledger that already exists. The connector writes it, reads it back and confirms it, then FynHelp checks that Tally’s day balance agrees with the statement. Writing stays off until you switch it on.",
    chips: ["Receipt, Payment, Contra", "Read-back check", "Auto-approve is off by default"],
  },
  {
    icon: <CalendarCheck size={22} />,
    tag: "Close",
    title: "A ten-step close that leaves a trail.",
    body: "Five steps are checked by the system and the rest are confirmed by your team, each with who and when. The month locks at sign-off, and if a document changes later, the lock says so. One click gives the month’s evidence as a PDF and a CSV.",
    chips: ["Period lock", "Evidence pack", "Who and when"],
  },
];

const ALSO = [
  "Unlimited users",
  "Remove a file and its matches reverse",
  "Archived clients restored for 14 days",
  "Help guides and a help assistant in the app",
  "Export all your data",
];

export const CAP_STYLES = `
.ls .caps { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 420px), 1fr)); gap:16px; }
.ls .caps .card { display:flex; flex-direction:column; gap:0; }
.ls .chip { display:inline-flex; align-items:center; background:${C.page}; border:1px solid ${C.line}; border-radius:999px; padding:5px 12px; font-size:12.5px; font-weight:500; color:${C.ink}; }
`;

export function Capabilities() {
  return (
    <section id="capabilities" className="ls" style={css("padding:72px 0 56px")}>
      <div className="wrap">
        <Head kicker="Everything in one close" title="More than a bank match. The whole month-end, checked." sub="Collection, statements, reconciliation, GST, year-end and Tally, in one place. Your team reviews. The partner signs." />
        <div className="caps">
          {CAPABILITIES.map((c, i) => (
            <motion.div key={c.tag} className="card" initial={{ opacity: 0, y: 18 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-60px" }} transition={{ duration: 0.5, delay: (i % 2) * 0.08 }}>
              <div style={css("display:flex;align-items:center;gap:12px")}>
                <div style={css(`width:46px;height:46px;border-radius:14px;background:rgba(226,103,63,.12);color:${C.maroon};display:grid;place-items:center;flex:0 0 auto`)}>{c.icon}</div>
                <span className="tg" style={css(`font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;padding:3px 10px;border-radius:99px;background:${C.pageAlt};color:${C.maroonDeep};font-weight:600`)}>{c.tag}</span>
              </div>
              <h3 style={css("margin:16px 0 8px;font-size:18px;font-weight:500;line-height:1.3")}>{c.title}</h3>
              <p style={css(`margin:0 0 16px;font-size:14.5px;line-height:1.6;color:${C.body}`)}>{c.body}</p>
              <div style={css("display:flex;flex-wrap:wrap;gap:8px;margin-top:auto")}>
                {c.chips.map((t) => <span key={t} className="chip">{t}</span>)}
              </div>
            </motion.div>
          ))}
        </div>
        <div style={css("margin-top:32px;display:flex;flex-direction:column;align-items:center;gap:14px")}>
          <div style={css(`font-size:13px;color:${C.muted};letter-spacing:.06em;text-transform:uppercase;font-weight:500`)}>And the details</div>
          <div style={css("display:flex;flex-wrap:wrap;justify-content:center;gap:10px")}>
            {ALSO.map((t) => <span key={t} className="chip" style={{ fontSize: 13.5, padding: "8px 16px", background: C.card }}>{t}</span>)}
          </div>
        </div>
      </div>
    </section>
  );
}
