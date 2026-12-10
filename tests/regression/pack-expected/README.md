# Signed figures for the regression pack

Source: "FynHelp - Verified Figures.xlsx" (KVSV & Co., position 10-12-2026). Every row here comes from that file. Nothing was produced by the app.
The full list of 205 figures, and which ones the release gate can check today, is in `../verified_figures.csv`.

Layout: one folder per client, each with the `expected.csv` the gate reads. Put the client's files, exactly as received, next to it in the pack folder (`REGRESSION_PACK_DIR`).

## What is in these files
Only figures the gate can compare for one file: voucher counts per Day Book, and for a bank statement its lines, debits, credits, opening and closing as the CA signed them, plus the portal cash ledger closing.

## Not in these files yet (and why)
- The ICICI 0646 statements (K. Srinu Ramesh): the signed figures cover twelve monthly files together; the gate checks one file at a time.
- ICICI 0366 and 6566 (K Lakshmi): the figures list a description, not a file name that exists in the folder. We need the exact file names.
- Trial Balance totals, GSTR-1 and GSTR-2B totals, sales by ledger, cash by day, Section 269ST counts and challan figures: the gate has no measure for these yet (see `verified_figures.csv`, last column).
- KVB total lines: only debit and credit counts are signed (1,530 and 94), so no line total is entered.

## Limits stated by the CA
- Raghavendra Refrigerations: the Day Book is a Tally Educational-mode export. Use it to test file reading only, not accuracy.
- Figures not listed in the verified file are not confirmed.
- Where a Day Book has optional or cancelled vouchers (Sri Manikanta Sai Steel Tubes, Sree Ayyappa Sai Enterprises) the signed count is posted vouchers, which leaves those out. Confirm the gate counts the same way before relying on it.
