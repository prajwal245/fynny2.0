/**
 * Search titles and descriptions for posts stored in the database whose SEO
 * fields were cut mid-word, pasted with their label, or copied from another
 * post. The article itself is not changed. Once a post's SEO fields are
 * corrected in the blog admin, remove its entry here.
 */
export interface SearchOverride {
  title?: string;
  description?: string;
  /** Slug of the main version, when two posts cover the same subject. */
  mainSlug?: string;
}

export const SEARCH_OVERRIDES: Record<string, SearchOverride> = {
  chatgptforaccountingvsfynhelpwhatindiancafirmsactuallyneed: {
    title: "ChatGPT for Accounting vs FynHelp: What CA Firms Need",
    mainSlug: "chatgpt-for-accounting-vs-fynhelp-ca-firms-india",
  },
  "5reasonsbankreconciliationtakeslongerthanexpected": {
    description:
      "Five reasons bank reconciliation takes longer than expected, from incomplete data and split payments to missing references, and how CA firms can fix each.",
  },
  mythvsfactaccountingsoftwaredoesnotmanageyourentirecapractice: {
    title: "Accounting Software Doesn't Run Your Whole CA Practice",
    description:
      "Tally and Zoho manage accounting records, not the practice around them. Five activities CA firms run outside the ledger, and what a connected setup needs.",
  },
  howcafirmscancreatemisreportsthateverynumbercanbetracedbacktoits: {
    title: "Source-Traceable MIS Reports: A Guide for CA Firms",
  },
  tallybankstatementimportautomationwhatcafirmsshouldknow: {
    title: "Tally Bank Statement Import Automation for CA Firms",
  },
  managing30clientswithspreadsheetsvsacentralisedpracticeworkflowwhatch: {
    title: "Managing 30 CA Clients: Spreadsheets vs One Workflow",
  },
  gstmismatchesunidentifiedcreditsandmissinginvoicesstoplettingexceptions: {
    title: "GST Mismatches and Missing Invoices: Track Every Exception",
  },
  junioraccountantsshouldlearnjudgementnotspendyearsasmatchingmachines: {
    title: "Junior Accountants Should Learn Judgement, Not Matching",
  },
  dontreplacetallyorzohobooksfixtheworkhappeningaroundthem: {
    title: "Don't Replace Tally or Zoho Books: Fix the Work Around It",
  },
  mythvsfactbankreconciliationismorethanmatchingtwotransactions: {
    title: "Bank Reconciliation Is More Than Matching Transactions",
  },
};
