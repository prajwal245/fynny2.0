# Daily Tracker: evidence per row (started 5 Dec 2026)

One section per tracker row: what was already there, what was added, the evidence (commit, tests), the metric before and after, and what blocks it. Nothing is marked done without a test or a measurement behind it. Privacy: every feature below was built to keep personal data to the minimum the job needs (see DPDP_CHECKLIST.md).

## Day 1: Real-file regression gate: done
- Already built (#117, #149): `npm run real:gate`, `tests/real-gate-expected.json` (counts only), README `docs/REAL_FILE_GATE.md`.
- Re-verified today: 15 of 15 pass on the real folder; switching the loan rule off failed 4 tests; reverted.
- Metric: before 15/15 (baseline 22 Nov), after 15/15; failing when broken proven.

## Day 2: Fast open: done in code; production timing still to be taken
- **Change.** The workspace read at start-up now carries only the month on screen (`getPracticeWorkspace({ start, end })`); the rest of the year's lines are read straight after, in the background (`getPracticeRows`), and merged without duplicates. One document is read in full when its drawer opens. A refresh reads everything again once everything has been read, as before.
- **Correctness kept.** A file with lines in other months is marked `rowsPartial`, so the close step does not mistake it for "no lines, count it by upload date"; the Exception Queue and report drill-down wait for the background read; a test proves the two steps together equal the full set (nothing missing, nothing twice).
- **Timing log** (counts and milliseconds only, no personal data): the server returns `timing`, and the browser logs `[boot] server N ms, N documents, N lines; client total N ms`.
- **Measured** (memory harness, 20 documents of 1,000 lines over a year, `tests/unit/practice/boot-load.test.ts`; in-process, no network):

| | Before | After | Change |
|---|---|---|---|
| Lines carried at start-up | 20,000 | 1,660 | -92% |
| Payload | 4,315,747 bytes | 365,137 bytes | -92% |
| Server time | 345 to 394 ms | 42 ms | -86% to -89% |
| Database pages for lines | 20 | 2 | -90% |

- **Not measured:** the real browser and network. The gain there is at least the payload and round-trip reduction above; take a timing in production from the `[boot]` log and put it in the Metric columns.
- Tests: 2,068 passed, 96 skipped, 0 failed (full suite).

## Day 3: Measured value card: done
- **Already there** (#120): the card on the Portfolio (firm-wide), with the 45-second assumption printed, and the hand-count test on the demo pack (32 lines, 4 set aside, 26 matched of 28 work lines, 3 decisions).
- **Added:**
  - **Per client and firm-wide**: the card is on each client's Overview and on Reports, as well as the Portfolio.
  - **Time to close**: from the first file uploaded for the month to Bank and Books Closed, per client and as a median firm-wide with how many closed (`closeTiming`). "Closed" is defined on the card's data only: lines in the month, Recon has run, no unexplained decision left; it closed at the later of the last Recon run and the last change to an exception. Not closed: it says so.
  - **The assumption is editable**: Settings, Automation, "Time a person takes per bank line by hand" (10 to 180 seconds, partner only; stored on the firm). The card prints the number it used and links to the setting.
  - **No invented numbers**: with no bank lines the card says "No bank lines dated in <month> yet", and the hours estimate says it is an estimate and shows its basis.
  - **Matches a hand count on a real file**: the real gate now checks the Satkaarika month's card against the run: its bank lines equal the lines the run saw and its percentage is its own matches over the work lines.
- **SQL to run** (one column): `supabase/migrations/20261205100000_value_assumption.sql`. Without it the card uses 45 seconds and the setting asks for the file.
- Tests: 2,074 passed, 96 skipped, 0 failed; real gate 15 of 15.
