# Audit rules the product is built on

Every check starts here as a rule a CA would state, then is built, then is tested on real files. A fix that handles only the example that was reported is not a fix: the rule is the fix, and every place that applies the same rule is changed together.

**How a rule is added.** One card: *Rule* (one sentence, in audit terms) · *Why* (what the auditor is protecting) · *Where it applies* (every check that uses it) · *Test* (the file or figure that proves it). The CA confirms the sentence before any code is written. A rule that was reported as an example gets its class searched in the code before the fix is closed.

## Rules in force

| # | Rule | Why | Applies in |
|---|---|---|---|
| R1 | In a sales voucher, every credit that is not tax, TCS/TDS, an advance or round-off is part of the value of the supply and is sales. No list of charge names. | GSTR-1 reports the full value billed on the invoice: goods, loading, freight, transport, installation, anything else. | Sales vs GSTR-1 (`review/yearChecks.ts`) |
| R2 | Each ledger line of a voucher stands on its own. A voucher spread over several ledgers is tested ledger by ledger, each with its own share of the cash; the whole voucher is never given to its biggest line. | 40A(3) and 269ST are tested per payee or payer per day. One expense head carrying the whole voucher overstates it and hides the others. | 40A(3) list, 269ST list (`review/cash.ts`) |
| R3 | A customer or supplier is known by its group (Sundry Debtors / Creditors), never by its name. "Pvt Ltd" in a party name says nothing about the client's own constitution. | Capital and entity checks must read the client's capital ledgers, not its trade parties. | Chart of accounts (`review/yearChecks.ts`) |
| R4 | A printed `0.00` in the unused amount column is empty. | Statements print both columns on every line; reading the first number loses real deposits. | Statement readers (`extract/pdfTable.ts`, `textStatement.ts`) |
| R5 | Brought-forward and opening lines are not transactions. The printed opening balance must equal the balance the first line implies, or the statement fails. | A wrong first line moves the opening with it; a check that compares a figure with itself proves nothing. | `extract/statementCheck.ts` |
| R6 | A file is a bank statement when its lines follow their own running balance, whatever it is called. A person's choice of side wins over the reader. | File names cannot be trusted; a statement filed as books cannot match anything. | `extract/pipeline.ts` |
| R7 | A check that cannot verify its inputs says so. It never shows "Agrees", "Passed" or "Closes" on an input it could not read, a column that is empty, or a file that read partly. | A wrong result shown as correct is worse than no result: a CA signs on it. | ITC vs 2B ("Cannot judge"), GSTR-1 (partial), statements |
| R8 | No read of more than 1,000 rows without paging. | The database returns at most 1,000 rows per response whatever the limit says; every total above that is silently wrong. | `fetchAll`; `row-cap.test.ts` |
| R9 | A file that is not added still leaves a row that says why and where its first copy is. | A file that "vanishes" is a lost document in the CA's eyes. | Upload (`v2/store.tsx`) |
| R10 | The portal's own ledgers decide the GST ledger loops. Credit posted after 1 April for the previous year's return is credit, not opening. Debits that table 6.1 does not show (interest, late fee, demand) still leave the cash ledger. | The loop must reproduce the portal's closing balance, not Tally's opening. | `gst/ledgers.ts` |

## Before a rule is closed

1. Search the code for the same logic (names, regexes, "largest leg", "first number", "limit(N)"). List the places. Change them all in the same change.
2. Add the test for the rule, not only for the reported case: at least one case the report did not mention.
3. Run the regression pack (`docs/RELEASE_GATE.md`) on the real files.
