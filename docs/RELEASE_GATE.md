# Release gate

Nothing goes to a firm unless it passes this. It exists because fixes proved on synthetic files held on only about half of the real ones, and because a wrong figure shown as correct is the one failure a CA cannot accept.

## 1. The regression pack (every release)

Real client files, exactly as the client sent them, with figures a CA signed. The expected figures come from the CA, never from this app.

```
<pack>/
  K Srinu Ramesh/
    KVB CA 4850....pdf            ← real files
    ICICI CA 1108....pdf
    Day Book.xlsx
    expected.csv                  ← signed by the CA
  K Lakshmi/ ...
```

`expected.csv` (template: `tests/regression/expected.template.csv`):

| file | measure | value | period_start | period_end |
|---|---|---|---|---|
| KVB CA 4850....pdf | side | bank | | |
| KVB CA 4850....pdf | lines / opening / debits / credits / closing | the CA's figure | | |
| Day Book.xlsx | vouchers | 1887 | | |
| (blank) | matched_bank_lines, bank_lines_left | the CA's count | 2025-04-01 | 2025-04-30 |
| (blank) | gst_cash_ledger_closing | 0 | | |
| (blank) | gst_credit_ledger_closes | yes | | |

Run it:

```bash
REGRESSION_PACK_DIR=/path/to/pack npm run release:gate
```

`release:gate` **fails** if the pack is missing. Besides the signed figures it enforces rules that need no figure: every file leaves a row with a status; a statement marked passed really ties (opening + credits − debits = closing); no line is kept with a nil amount; no line goes to review as "No amount"; a file is on the side the CA signed. The harness is itself tested on a synthetic client (`tests/regression/harness.test.ts`), including that it fails on a wrong figure.

## 2. Exit test (before a feature is called ready)

- **Three fresh clients each round**, not seen before by the team, files uploaded as the firm would upload them.
- **Ready when two rounds in a row give no high-severity defect.**
- A new client's first upload should raise **no more than two issues**. More than that is a defect in the product, not in the client's files.
- DP's team tests every release on these terms; the pack is run by us first, and we retest on the real files before asking for theirs.

## 3. What is released

| Area | State |
|---|---|
| Book checks (cash, 40A(3), 269ST, year-end checks) | First release |
| GST return checks (sales vs GSTR-1, ITC vs 2B, ledger loops) | First release |
| Bank reconciliation | **Preview** until it passes the exit test: the Recon tab carries a note that it is not yet verified. `VITE_BANK_RECON_RELEASED=off` hides the tab; `on` releases it (`src/v2/lib/release.ts`). |

## 4. Rules for a fix

See `docs/AUDIT_RULES.md`: the rule is written first and confirmed by the CA, the class is searched, all places are changed together, the test covers a case the report did not mention.
