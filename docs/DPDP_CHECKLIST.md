# DPDP checklist: what each feature touches, and what proves it

Date: 6 Dec 2026. Written by the engineering side from the code and tests in this repo. **Not legal advice.** Counsel or the firm's company secretary should review the privacy policy, the data terms and the DPA before a pilot firm signs. Timelines under the DPDP Rules 2025 should be confirmed with counsel.

The rule we build to: **collect the least, keep it where the firm already has it, let only a partner do the sensitive things, and write down what happened without copying the client's data into logs.**

## The five rules every feature follows

| # | Rule | How it is enforced | Where to look |
|---|---|---|---|
| 1 | Counts and codes in logs and tracker, never a client's line or name | Activity-log text carries counts, hashes and codes only | `evidence-pack.test.ts` (log has no line text), `client-status.test.ts`, `layout-memory.test.ts` |
| 2 | Sensitive actions are partner-only | `canSignOff(ctx)` before the action | `precision.server.ts`, `clientStatus.server.ts` (`setClientStatusPage`) |
| 3 | New tables are server-only (no browser access) | `ENABLE ROW LEVEL SECURITY`, `REVOKE ALL FROM anon, authenticated`, grant to `service_role` only | `20261205110000_match_audits.sql`, `20261206100000_statement_layouts.sql` |
| 4 | A decision and its record are never edited afterwards | Exception history, close events and match-audit verdicts are append-only; the evidence pack is hashed | `20261116100000_close_workflow.sql`, `evidence/pack.ts` |
| 5 | Nothing posts to Tally or Zoho without a person approving; posting stays OFF | `PRACTICE_TALLY_POSTING` and `ZOHO_POSTING_FIRMS` default to off | `docs/INDIA_HOSTING.md` |

## Feature by feature (Days 1 to 13)

| Day | Feature | Personal data it touches | What it stores | Who can use it | Retention and removal | Proof |
|---|---|---|---|---|---|---|
| 1 | Real-file regression gate | Real statements, **outside the repo** (a local folder) | Counts only in `docs/` | Engineers, on their own machine | Files are never committed | `npm run real:gate` reads `REAL_STATEMENTS`; skipped without it |
| 2 | Fast open (rows on demand) | Same data the firm already sees | Nothing new | Firm members | n/a | `workspace` window tests |
| 3 | Value card | Counts of lines and matches | Nothing new (computed) | Firm members | n/a | `value.test.ts` |
| 4 | Precision audit | Match verdicts by a partner | Verdict, note, who, when. **No copy of any line** (lines are read from their own tables) | Partner only | With the client's data | `precision` tests; table is server-only |
| 5 | Intake gate and resend | Counts and codes about a file ("password needed", "wrong month") | `intake_facts` (counts, codes). The resend asks the client for a file again; it carries no data from the file | Firm members | With the document | `intake` tests |
| 6 | Ledger advice | Party names the firm already has in Tally, and amounts | Nothing new. Advice is computed from the firm's own history | Firm members; **a person approves every ledger** | n/a | `ledger-advice*.test.ts` |
| 8 | Invoice reader | An invoice (PDF or photo) the firm chooses to read | **Nothing stored.** Bytes are read in memory; the result returns to the screen | Firm members | Not retained. Scans and photos go to the AI provider (see "AI" below) | `invoice-read.test.ts` |
| 9 | Client status page | A client sees **counts and what is missing** on their own upload link | Switch in the client's notes meta | Link holder sees; **partner switches it off** | Off in one click | `client-status.test.ts`: no amounts, no lines, no names of other clients |
| 10 | Connector updater | The Tally connector's version and a status file | Status JSON on the user's PC. **It never contains the token** | Whoever installs it | Delete the file | `connector-update.test.ts` (SHA-256, host allow-list) |
| 11 | Mobile screens | None new | None | n/a | n/a | Screenshots in `docs/evidence/day11/` |
| 12 | Evidence pack | The month's lines, as the firm already sees them, in a file the firm downloads | The activity log records **that a pack was made, its hash and the line count**. The pack itself is not stored by us | Firm members | The firm owns the file; delete it as any file | `evidence-pack.test.ts` |
| 13 | Layout memory | None of the client's. A layout is a fingerprint and column positions in points | `ca_statement_layouts`: fingerprint, positions, counters. **No text, no amounts, no names** | System; firm-scoped | Deleted with the firm (`ON DELETE CASCADE`) | `layout-memory.test.ts` asserts the stored object has no statement text |

## AI: what leaves our servers, and what does not

- **Rules first.** Excel, CSV, Tally XML and text PDFs that rules can read never go to an AI.
- **When the AI is used:** scans, photos, and layouts the rules cannot read. The document text or image is sent to the AI provider the backend is configured with, so that it can be read. The data terms must say so (`docs/INDIA_HOSTING.md`).
- **Switch if a firm requires it:** `PRACTICE_DATA_RESIDENCY=india` limits AI to an allow-listed Indian endpoint; with none configured, AI reading is off and rules still work. It is **not** set today.
- **The AI never decides.** Its output is checked by code (running balance, the bank's own totals, GSTIN check character, arithmetic). A statement that does not tie is held and named. A person approves what is posted.
- **Layout memory stores no AI output.** Only column positions.
- Gemini: the live provider test is **not done** (no key in the build environment). Until a key is configured, AI reads are exercised only with a stand-in in tests.

## What a firm can do about its data

| Request | How today |
|---|---|
| See what we hold | The workspace shows documents, lines and history; the evidence pack exports a month |
| Correct | A person edits or re-matches in the app; history is kept |
| Remove | Archive a client (14-day restore), then support removes on request. Layout rows go with the firm |
| Stop the client seeing the status page | Partner switch on the client's overview |
| Who did what | Close history, exception history, activity log |

## Still open (owner actions or decisions; none is hidden)

1. **Database and file storage region.** `docs/INDIA_HOSTING.md` says the project has shown as Sydney. Moving it to Mumbai is an owner action (runbook: `docs/MUMBAI_MIGRATION_RUNBOOK.md`). Until it is done, do not tell a firm "your data stays in India".
2. **AI provider terms.** Confirm the provider's retention and training terms in writing, or switch on the India-only mode.
3. **Privacy policy placeholders** (grievance officer name, DPO contact) need real names. Counsel to review.
4. **Breach process.** A written 72-hour internal process and a contact list. The plan is in `docs/TRUST_COMPLIANCE_AND_QC_MODULE_PLAN.md`; it is not yet a tested drill.
5. **Email and WhatsApp.** Messages go through providers outside our control. Keep statements out of message bodies (links only).
6. **Installer.** The Windows installer is not signed (Day 10); an unsigned installer is a trust and a security issue until it is. The Windows engineer's list is in `docs/TALLY_CONNECTOR_INSTALLER_SPEC.md`.
7. **Retention schedule.** We have no automatic deletion schedule for old documents. A written retention period, agreed with the firm, is needed before a pilot.

## SQL to apply (once, in this order, by someone with database access)

1. `supabase/migrations/20261205110000_match_audits.sql` (precision audit)
2. `supabase/migrations/20261205100000_value_assumption.sql` (value card assumption)
3. `supabase/migrations/20261206100000_statement_layouts.sql` (layout memory)

Each is additive and safe to run again. The app works without them; the feature it belongs to stays quiet until it is applied.
