# Tally automation: how it works and how to run it

## Rules the code enforces
1. **Nothing unreviewed reaches Tally.** Only an entry a partner or manager approved (`approvePosting`, `src/lib/practice/tallyPosting.server.ts`) is ever queued, with one exception a partner must switch on: the firm's auto-approve rule (see below). The sync agent (`tallyAgent.server.ts`) cannot approve, queue, change or write; it settles, holds and notifies.
2. **Idempotent.** Each voucher carries `REMOTEID` = its posting `line_key` (`fh-<txn_id>`, with an `-rN` suffix when re-approved). Retries reuse it; the connector looks it up before and after writing.
3. **Company and period.** The request names the company (`SVCURRENTCOMPANY`). `tallyPeriod.ts` checks the date lies in the company's financial year and on or after its books-from date, at approval and again at claim time. An unknown year blocks. A signed-off month needs a partner and a recorded reason.
4. **HTTP 200 is not success.** `tallyReply.ts` reads `CREATED/ALTERED/COMBINED/IGNORED/ERRORS/CANCELLED` and `LINEERROR`. Only exactly one creation counts, and the connector reads the voucher back.
5. **Fallback.** "Export as a Tally import file" (`tallyManualExport`); the entry closes when the Day Book shows it.

## Retries (`tallyRetry.ts`)
Automatic only when Tally is proven not to have the voucher (never sent, or no reply and an id lookup finds nothing). At most 3, after 2, 10 and 30 minutes, same id. Anything ambiguous is held for a person ("Check in Tally").

## Audit
Append-only `ca_tally_sync_events`. History per entry is on the Tally screen.

## Deploy
```bash
supabase db push        # applies 20261205100000_tally_sync_audit.sql
```
Install connector **1.7.0** (`public/downloads/fynhelp-tally-connector.mjs`) on each Tally PC. Writing stays off until `allowWrite` is set in the connector and `PRACTICE_TALLY_POSTING=on`.

## Team health and alerts
- **Admin, Tally health** (`/admin/tally-health`, permission `ops.view`, code `src/lib/admin/tallyHealth.ts`): one row per active connector across firms, worst first: version against the latest offered, last seen, companies linked or not, financial year known or not, approved entries stuck over 30 minutes, entries held. Read-only.
- **Team alert** (`tallyTeamAlert.server.ts`): when a connector has been quiet over 15 minutes while approved entries have waited over 30, the sync agent also emails the FynHelp team (`TALLY_ALERT_EMAIL`, default `support@fynhelp.com`), once per connector per day, with counts and names only, never amounts or narrations. Without `RESEND_API_KEY` the alert is recorded in the history only. Each alert is a `team_alert` event.

## Auto-approve for repeat entries (off by default)
A partner, admin or owner turns it on in Settings, Tally (`ca_tally_auto_settings`, server only). Then `autoApproveTick` (its own step in the scheduled run, never the sync agent) approves a bank line only when ALL hold (`tallyAutoApprove.ts`):
- people chose the same ledger for the same kind of line at least 3 times, and never a different one;
- the amount is within the firm's cap (default ₹5,000, at most ₹1,00,000);
- the ledger still exists in the company's Tally;
- a person has already approved a line on the same statement, so the bank ledger was already confirmed by a person;
- it is not a Contra or split.
It goes through `approvePosting`, so the period guard, signed-off months, duplicate and wrong-bank holds and page credits all still apply; any hold leaves the line for a person. The entry is stored with `approval_basis = 'auto'`, recorded as `auto_approved` by the agent (never a person), and kept from the connector for the undo window (default 30 minutes, 10 to 240). A partner can cancel it in that time (the normal Cancel); cancelling resets that pattern's count to zero, so people must approve it again. An approval by the rule never teaches, so the rule cannot reinforce itself. At most 25 per run.
Not built, on purpose: Journal vouchers for non-bank entries. They wait for the real-TallyPrime test to pass.

## Day-balance read-back (connector 1.8.0 or later)
Once an entry is confirmed posted, FynHelp asks the connector for the bank ledger's closing balance in Tally on that date and compares it with the statement's own running balance after the last line of that day (`tallyBalance.ts`, `tallyBalance.server.ts`, table `ca_tally_balance_checks`, one row per company, bank ledger and date). The Tally posting screen shows "Does Tally agree with the statement?" with Agrees, Differs or Not read.
- It only reads. The connector sends an Export request for one ledger; it never writes, and a failure never touches the posting that triggered it.
- "Agrees" is strong proof. "Differs" is a figure to explain, not a fault: it is money still missing from Tally, or an opening balance that differs.
- Only the amounts are compared, not Dr or Cr, because the sign Tally prints for a bank balance has not been checked against a real TallyPrime. The request itself (`ClosingBalance` of the ledger, from the year start to the date) is also unverified until the real test.
- Nothing is asked when the connector is older than 1.8.0, the company's year is unknown, or the statement line has no printed balance. A request no connector answers within 15 minutes is closed as Not read.

## Not verified here
No TallyPrime was available. The Company field names used to read the year (`StartingFrom`, `BooksFrom`) and resend behaviour must be checked on a test company; until then a partner can confirm the year in the app, so a wrong field name cannot block posting for good.
