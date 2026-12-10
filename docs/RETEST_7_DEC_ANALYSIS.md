# Devi retest, 7 Dec 2026: analysis before fixing

Source: `Devi_defect_retest_results_7_Dec_2026.xlsx` (32 defects, 6 new). The tester's own files ("Files to upload") are NOT in this environment. Where a cause below is marked **reproduced**, it was reproduced in code with a synthetic file of the layout described. Where marked **hypothesis**, it needs the file.

## Scorecard (as reported)
Fixed 9, partly 5, still wrong 9, not tested 9, new bugs 6.

## First principles: what the product must do with any uploaded file
1. **Say what the file is** (identity), from its own content, not its name.
2. **Send it to the one place that identity belongs** (bank recon, books recon, reference register, GST evidence).
3. **Read it by its own layout** (headings may span two rows).
4. **Prove the read** (totals, balances, counts), and show the proof.
5. **If any step fails, say so in words**, where the person is looking. Never silently show zero, never default to a side.
6. **Show every figure once, the same way** (one source for counts, one money format, one date format).

Nearly every defect is a step above that was skipped.

## Root causes (grouped)

### A. No identity step; unknown files default into reconciliation (T3, T4, T7, N1, N4, N5, F6)
- The GST Electronic Cash Ledger is not a known file type, so it falls through to the generic bank/books table reader and its rows become "transactions" in recon. **Reproduced**: `detectRegister` returns null for a cash ledger; `rowsFromTable` then reads it as a deposit with a wrong amount (N1; the "Time of deposit" and "Date of deposit" headings look like a deposit column).
- Same for the credit ledger (N4 "file is empty") and the liability ledger.
- A GSTR-3B summary is not a known register, and a heading starting "GSTR" is taken as GSTR-2B (N5). **Reproduced**: the 3B summary is null; the 2B rule is `heading starts with "gstr"`.
- A loan statement in a layout we do not recognise (Bajaj) falls to "Bank side" (T7).
- The fix is structural: a file-type taxonomy with explicit destinations, and a rule that **an unrecognised file is held and asked about, never sent into reconciliation**.

### B. Single-row heading detection (N2, C13, C14, T4)
- **Reproduced (N2):** the real GSTR-2B portal sheet has two heading rows ("Invoice details" over "Invoice number…", "Tax Amount" over "Integrated Tax…"). `findInvoiceHeader` picks one row, so the tax columns are never mapped: tax = 0 and every invoice differs, with the invoice number read as the text "Invoice number". The pairing by name works, which is why the tester saw 40 paired and 0 matched.
- Hypothesis (C14, T4): the Day Book and the 444 KB GSTR-1 workbook fail the same way (multi-row or multi-sheet headings, "No invoice table found").

### C. Silent failure (F6, T4, N6, C2, C8)
- "Parsed 0" and "No transactions were extracted" with no reason; a 24-row credit ledger called "empty".
- The returns-check tab: handlers exist and ask for files, errors go to a toast; the tester saw nothing. Cause not yet found; needs a browser run with her files (hypothesis: an exception before the toast, or the tab not wired to the same file reader).
- A blank-date row is merged into the previous line instead of being flagged (C2). A bad date on a cash voucher is never surfaced (C8).

### D. Several sources for one number (F7)
Header counts, table rows, "unmatched", "open exceptions", sidebar and tab are computed separately, so they disagree (1 vs 7; 7 vs 10; 7 vs 6). Principle: every count is derived once from the same rows and shown with the filter that produced it.

### E. No single formatter (F1, F2, F3)
Money and dates are formatted in many places (server messages, tables, panels): `₹-1,20,000.00` next to `−₹1,20,000`, `2024-10-26` next to `05 Apr 2024` next to `18 Sept 2024`, whole rupees next to paise. Fix: one money and one date formatter used everywhere, enforced by a test that scans for ad-hoc formats.

### F. Row-level parsing choices (C4, C5, N3)
- `Cr` suffix lines not read and given the wrong reason (C4).
- Debit and Credit both filled read as a negative amount; the balance check then blames a missing line (C5). Correct: flag "both columns filled", do not guess.
- Day Book: unrelated narrations glued onto a bank line (N3): continuation lines are attached to the wrong voucher.

### G. Not tested (F4, F5, T5, T6, T8, T9, C8-C10)
These are not failures. They could not be reached because the returns-check tab and the year-end screens did not work for her.

## Order of work (this is the order I will do it in)
1. N2 / C13 two-row headings (reproduced, high severity, GST matching wrong for every invoice).
2. N1, T3, N4, N5: identify the GST portal ledgers, GSTR-3B and GSTR-2B explicitly; keep them out of recon; read their amounts by column name.
3. Unknown file: hold and ask, never default into recon (T7 and the rest of A).
4. Silent failures: every zero-row result carries a reason (F6, T4); returns-check drop (N6) reproduced in a browser.
5. Count and format consistency (F7, F1-F3).
6. Row-level: C4, C5, C2, N3, C14.
7. Re-run the tester's full list on her files; add every case as a permanent test.

## What I cannot do from here
Her files. Several items (GSTR-1 5,226 invoices, Day Book, Bajaj loan, returns-check) will be confirmed only on them. Please send folder "Files to upload" and expected.json.
