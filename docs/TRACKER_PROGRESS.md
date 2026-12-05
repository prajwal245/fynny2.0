# Daily Tracker: evidence per row (started 5 Dec 2026)

One section per tracker row: what was already there, what was added, the evidence (commit, tests), the metric before and after, and what blocks it. Nothing is marked done without a test or a measurement behind it. Privacy: every feature below was built to keep personal data to the minimum the job needs (see DPDP_CHECKLIST.md).

## Day 1: Real-file regression gate: done
- Already built (#117, #149): `npm run real:gate`, `tests/real-gate-expected.json` (counts only), README `docs/REAL_FILE_GATE.md`.
- Re-verified today: 15 of 15 pass on the real folder; switching the loan rule off failed 4 tests; reverted.
- Metric: before 15/15 (baseline 22 Nov), after 15/15; failing when broken proven.
