/**
 * What each module does, what a person still decides, what it does not do, and the questions buyers ask about it.
 * Every statement is checked against the code (docs/seo/CLAIMS.md). The questions are the ones AI answer engines were asked and did not
 * name FynHelp for. The FAQ here feeds both the visible questions and the FAQPage structured data, so the two cannot differ.
 */
import { SITE_FACTS } from "@/lib/siteFacts";

export type AgentDetail = {
  /** One sentence: what it does. */
  answer: string;
  /** What a person still decides. */
  humanDecides: string;
  doesNot: string[];
  faqs: [string, string][];
};

export const AGENT_DETAILS: Record<string, AgentDetail> = {
  extract: {
    answer: "Extract reads a client's bank statements, Tally or Zoho exports, and GST, TDS and payroll registers into dated, signed transaction lines, and checks GSTINs and TDS rates as it reads.",
    humanDecides: "A person confirms every line below the confidence bar in the Review queue. Extract never fills in a figure it cannot read.",
    doesNot: [
      "It does not file GST or TDS returns.",
      "It does not guess an amount or a date it cannot read: the line goes to review.",
      "It does not change anything in Tally or Zoho Books.",
    ],
    faqs: [
      ["Which files can FynHelp read?", "Bank statements as PDF, Excel, CSV or a phone photo; Tally exports (the Day Book as XML or Excel, ledgers as Excel); Zoho Books through a connection; and GST, TDS, payroll and payment-gateway registers."],
      ["What happens to a line FynHelp is not sure about?", "It waits in the Review queue with its confidence score. A person confirms or corrects it. Nothing unsure is added to the reconciliation or the MIS."],
      ["Does FynHelp check GSTINs?", "Yes. It verifies the GSTIN check digit on every register and invoice it reads and flags the ones that fail."],
    ],
  },
  recon: {
    answer: "Recon matches a client's bank lines to their Tally or Zoho Books entries in five rule-based passes, shows every line it cannot match with a reason code, and reconciles GSTR-2B with the purchase register invoice by invoice.",
    humanDecides: "A person decides every exception, and writes a note when amounts differ.",
    doesNot: [
      "No AI decides a match: the same input always gives the same matches.",
      "It does not file GST returns or change anything on the GST portal.",
      "It does not write to Tally or Zoho Books unless the firm switches writing on, and then only after a person approves each entry.",
    ],
    faqs: [
      ["How do I reconcile a client's bank statement with Tally?", "Upload the bank statement and the Tally Day Book or bank ledger export for the month. FynHelp matches them in five passes: exact, same-day, close, your firm's rules, then split payments. What does not match waits in the Exception queue with a reason."],
      ["Does it work with both Tally and Zoho Books?", "Yes. Upload Tally exports, or connect Zoho Books to pull a client's bank ledger and open invoices. The matching is the same, and the firm keeps its ledger where it is."],
      ["Does FynHelp reconcile GSTR-2B?", SITE_FACTS.gstMatching],
      ["Does Recon change my Tally or Zoho Books data?", SITE_FACTS.ledgerWriting],
    ],
  },
  narrate: {
    answer: "Narrate drafts a client's monthly MIS from matched lines only, and every figure opens the transactions behind it.",
    humanDecides: "A partner signs the MIS off, or sends it back with a note, before it reaches the client.",
    doesNot: [
      "It does not let AI calculate a figure: figures are computed in code, and AI only writes the commentary.",
      "It does not use unmatched lines.",
      "It does not send anything to a client without a partner's sign-off.",
    ],
    faqs: [
      ["How do I make an MIS report where every number can be traced?", "Draft the MIS from reconciled lines only and let any figure open the bank and book lines behind it, with a total that ties. In FynHelp every MIS figure is computed in code and links to those lines, and a partner signs it off."],
      ["Does AI calculate the numbers?", "No. Figures are computed in code from matched lines. AI reads documents and writes the short commentary, and each insight names the transactions it is based on."],
      ["What formats can the MIS be downloaded in?", "PDF and Excel."],
    ],
  },
  chaser: {
    answer: "Chaser asks clients for missing documents by email on a schedule, offers a one-click WhatsApp message, and stops the moment the document arrives.",
    humanDecides: "The partner sees every item that is still unanswered after two follow-ups, with the history of what was sent.",
    doesNot: [
      "It does not make the client log in: each request carries a private upload link.",
      "It does not press send on WhatsApp for you: the quick-send link opens a ready message.",
      "It does not keep chasing a document that has arrived.",
    ],
    faqs: [
      ["How do I collect documents from clients without chasing them by hand?", "Ask once. FynHelp sends email reminders on a schedule (day 0, 3 and 7 by default) and stops as soon as the file arrives. After two unanswered follow-ups it tells the partner."],
      ["Can clients send files without logging in?", "Yes. Each request carries a private link where the client uploads the files. No login is needed, and the link expires."],
      ["What can a client send?", "Bank statements and other documents as PDF or Excel, or a photo from their phone, including the Tally exports you ask for."],
      ["Does it use WhatsApp?", "WhatsApp messages are prepared for you and open with one click, and you press send. Email reminders go out on their own."],
    ],
  },
};
