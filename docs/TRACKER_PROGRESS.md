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

## Day 4: Precision audit: done
- **What it does.** On a client's Recon tab, a partner presses "Check a sample". Up to 30 of the matches Recon made on its own that month are drawn at random (stratified by stage so a rare stage is not lost; the same seed draws the same sample; a month with 30 or fewer is checked in full). Each is shown as the bank line beside the book entry, with the stage, score and reason. The partner marks **Right** or **Wrong**.
- **Wrong** needs a note, and is taken back exactly like "Unmatch": both lines return to the Exception Queue with the note, and Recon will not pair them again on its own (the existing negative memory). A verdict is final: it is part of the audit record.
- **Reported with its sample size.** Precision per stage and overall, as "25 of 26 checked matches were right (96.2%). With only 26 checked, we can stand behind at least 80.x% for the whole month". The lower bound (Wilson, 95%) is shown so a small sample is not mistaken for a large one. Shown in the sample panel and on the value card ("Precision of the automatic matches...") once anything is checked.
- **Privacy.** Partner only. The table stores the verdict, the stage and the note, never a copy of the lines; the lines are read from their own tables. Server-only table.
- **Demo pack.** All 26 automatic matches are in the sample; marking all right shows 100% of n=26 (lower bound 85 to 90%); one deliberately wrong pair is marked wrong: its match is reversed, its lines are open decisions again, the precision becomes 25 of 26 (96.2%), a second verdict on the same match is refused, a junior is refused, and a wrong verdict without a note is refused.
- **Where the numbers appear.** The value card and the sample panel. There is no separate Metrics screen in the product today; the Metrics sheet in the tracker is filled by hand from these figures.
- **SQL to run:** `supabase/migrations/20261205110000_match_audits.sql`.
- Tests: 2,083 passed, 96 skipped, 0 failed (7 new for the draw and the precision arithmetic, 2 on the demo pack).

## Day 5: intake quality gate (5 Dec 2026)
- Gate checks on arrival: wrong client, wrong month, blank, blurry or low-res scan, cut-off pages, duplicate, unreadable. Counts and codes only are stored (`intake_facts`).
- A held file names the exact reason; "Ask client to send it again" builds the message from the finding and opens a chase (8 s undo before it leaves).
- Evidence: 15 gate tests on real fixture files; full suite 2098 passed; real gate unchanged.

## Day 6: ledger recommendation depth (6 Dec 2026)
- `src/lib/practice/ledgerAdvice.ts`: up to 3 ledgers per line, each with confidence and a one-sentence reason ("4 earlier payments to this payee went to Office Expenses"); party history, amount range, the team's taught choices, and a number in the narration that is in one ledger's name. Only ledgers that exist in Tally. Under 80% or two within 8 points: marked "Decide", never pre-filled.
- GST hint (taxable, exempt, reverse charge, outside GST, check) and TDS section hint (192, 194C, 194H, 194I, 194J, 194A), each with the reason and "confirm on the invoice". Sections are the 1961 Act's for payments to 31 March 2026; the screen says to check the section number under the 2025 Act after that.
- Measured on the real SSSL Day Book (2,464 paired lines; history from EARLIER lines only; 1,149 lines had an earlier similar entry): first option right on 82.1%; where the product commits ("suggest", 729 of the 1,149), right on 93.8% (684). The remaining lines are mostly the accountant's own split of one memo ("Maintenance" vs "Repairs and Maintenance") and are marked Decide. The 90% target is met for lines it commits to, not for every line with an earlier entry.
- Satkaarika's year has only 40 paired single-entry lines (5 with an earlier similar entry): reported, not asserted.
- Tried and dropped: matching on the UPI id (it made the result worse, 82% to 74%, because one person is paid under several heads).

## Day 8: invoice reading against GSTR-2B (6 Dec 2026)
- `src/lib/practice/invoice/read.ts`: a text PDF is parsed by label with no AI; a scan or photo goes to the AI reader (when the firm has it on). Then code PROVES it: arithmetic (taxable + tax = total, ₹1 round-off), GSTIN shape and check character, tax split against the states, GST slab, number form, date, and the buyer GSTIN when the client's is known. Any failed check puts the invoice with a person, with the reason; "Include anyway" is the person's call.
- `readPracticeInvoices` (server): up to 12 files, 8 MB each, read in memory and not stored. The Gst page has a "Purchase invoices (PDF or photo)" panel; invoices that pass join the books side of the GSTR-2B comparison.
- Evidence: the demo pack's six invoices, rendered as PDFs in two layouts, are all read and proved, and against the demo GSTR-2B give 4 matched, 1 amount difference (VB-77) and 1 missing in the portal (KP/09/12), the same as the register. Three broken invoices (wrong total, bad GSTIN check character, IGST inside one state) each go to review with the exact reason. Scan, photo and image-only PDF are read through an injected AI reader and proved; an AI that misreads a figure is caught by the arithmetic.
- NOT done: the live Gemini test on the scan and photo. No AI key is set in this environment, so the AI path is tested with a stand-in reader only. Run it once with the firm's key before telling a customer a photo is read.

## Day 9: client status on the upload link (6 Dec 2026)
- The no-login upload page now shows "Where September 2026 stands": how much of the bank is matched to the books (a percentage, with a bar), and what is still missing (statements by account ending, and the documents the firm asked for). Counts and titles only.
- Server: `clientStatus.server.ts` reads the same Close data the firm sees. Evidence: on the demo pack its bank-line count equals the Close step's, and its percentage equals matched over the lines needing a match (set-asides are not counted, as in Close).
- Privacy tests: nothing about another client, no rupee amount of any line, no internal field; the status keys are exactly month, counts, percentage and missing list. It expires and is revoked with the link. A partner can turn it off per client (Overview, "Show the client where their month stands"); a non-partner cannot. No SQL: the switch lives in the client's existing notes field.

## Day 10: connector updater and installer readiness (6 Dec 2026)
- Connector 1.7.0 (`public/downloads/fynhelp-tally-connector.mjs`): version compare, update decision, download staging with SHA-256 check, a download-address allowlist, a pause on writing below the minimum version, and a status JSON for the tray and status panel. Server: the check-in reply carries `latest_version`, `min_version`, `download_url`, `sha256` from four `CONNECTOR_*` settings (nothing sent unless valid).
- Evidence: 10 new tests, with the connector as a real child process against a fake Tally and a local FynHelp running the real pairing and check-in code: pairing end to end (and a reused code refused, nothing saved), staged update, tampered download rejected, wrong host refused, below-minimum pause, amber and red tray, no token in any file the tray reads. The existing 38 connector and pairing tests still pass.
- Not claimed: a signed installer. The exact remaining list for a Windows engineer is section 10 of `docs/TALLY_CONNECTOR_INSTALLER_SPEC.md` (8 items; the Authenticode check and the swap are among them).
- Settings to apply when a build exists: `CONNECTOR_LATEST_VERSION`, `CONNECTOR_MIN_VERSION`, `CONNECTOR_DOWNLOAD_URL`, `CONNECTOR_SHA256`.

## Day 11 — Mobile exception review at 390 px (done)
- Audit: real shell + Exceptions queue, exception detail, client exceptions and Review at 390 px (Playwright, isMobile).
- Root cause found: a stray `}` in the phone CSS in `src/v2/ui.tsx` made the browser drop the rules after it, and the stacked rows had a fixed desktop width (2036 px) so the card clipped the reason chips and amounts.
- Fix: removed the stray brace; stacked tables fit the card; 44 px minimum on buttons, tabs, inputs, header buttons and nav links on phones; Partner/Junior switch 44 px.
- Result (tap targets under 44 px, per screen): queue 46 → 3, detail 62 → 4, client exceptions 51 → 3, review 30 → 0. No sideways scroll on any screen (page width 390).
- Honest gap: the remaining ones are 22 px checkboxes (meets the 24 px WCAG 2.2 minimum only by spacing, not by size) and two text links. Not redesigned.
- Screenshots: docs/evidence/day11/before-queue.png, after-queue.png. tsc clean; vitest 2130 passed, 101 skipped.

## Day 12 — Evidence pack (done)
- Close tab → "Evidence pack" card → PDF and CSV of one client-month. Files: `src/lib/practice/evidence/{pack,pdf,evidence.server}.ts`, `src/v2/components/EvidencePackCard.tsx`, server function `exportPracticeEvidencePack`.
- Contents: every bank line with one outcome (matched with stage and reason, set aside with why, decided by a person, still open, or "NOT ACCOUNTED FOR" — never hidden); each statement's checks against the bank's own totals; what the lines add up to per statement; exception owner and history; close steps and sign-off; the partner's sample check (counts).
- Hash: SHA-256 of the content (not the time made), printed on every PDF page and in the CSV. Honest limit: it proves the pack was not changed after it was made, not that the bank statement is genuine.
- Demo pack result (test `evidence-pack.test.ts`): 32 of 32 bank lines accounted for (26 matched, 4 set aside, 2 open); HDFC 14 debits Rs 22,24,779.21 and 12 credits Rs 13,50,832.00 and ICICI 3 and 3 (Rs 1,85,354.00 / Rs 7,73,000.00) equal what the banks print; same month gives the same hash; PDF carries the hash on every page.
- DPDP: read-only; activity log gets the hash and counts only (test proves no line text in the log); CSV cells that start with = + - @ are made harmless.
- No SQL needed. Samples: docs/evidence/day12/.
- Gates: tsc clean; vitest 2134 passed, 101 skipped; real-file gate 15 passed.

## Day 13 — Layout memory (done; needs one SQL file to be switched on)
- What it does: when the AI reads a text-PDF bank statement and the result passes the checks, the column positions of that layout are remembered under a fingerprint (hash of the heading words and where they sit). The next statement with that fingerprint is read by rules from those positions with no reading call. If it does not tie, it is dropped for that statement and the AI reads it as before; two misses in a row drop the layout until the AI reads it again.
- Gates before anything is remembered: (1) the rules, given the learned positions, reproduce the AI's lines exactly (same dates, amounts, directions); (2) the statement's own running balance carries through and the bank's printed totals tie. Gates before a remembered read is used: running balance carries through, the bank's printed counts and totals tie.
- Shown per document: "Read by rules" / "Read by rules, using a remembered layout" / "Read by AI" (`ReadByNote`).
- Stored: fingerprint + column positions in points, per firm, server-only table `ca_statement_layouts`. No text, no amounts, no names (tests assert it).
- Proof (tests/unit/practice/layout-memory.test.ts): first statement read by the (stand-in) AI and layout learned; a second statement in the same layout read by rules with 0 reading calls and the same lines the rules read without memory; a statement that does not tie (the demo's one-line-missing copy) is NOT read from memory and goes to the AI; a drifted layout falls back to the AI.
- Real statements (tests/unit/practice/layout-memory-real.test.ts, REAL_STATEMENTS): learned and reproduced exactly on 3 of 7 real PDF layouts (HDFC, Kotak, UBI). Not learned on 4 (ICICI: date and amount on different lines; two with too few located lines; one cash-credit layout): those stay on the existing path. So this speeds up some banks, not all. No claim beyond that.
- Honest limits: the live AI is not wired in this environment (no key), so "AI reads once" is proven with a stand-in that returns the true lines. Statements read by Excel/CSV, scans and photos are not affected. A second opinion on the category of an unclear narration (extract_classify) can still use AI; only reading is saved.
- SQL to apply once: supabase/migrations/20261206100000_statement_layouts.sql. Until then nothing is remembered and every statement is read as before.
- Gates: tsc clean; vitest 2143 passed, 104 skipped; real-file gate 15 passed (unchanged results).
