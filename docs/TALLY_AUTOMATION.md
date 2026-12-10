# Tally automation: how it works and how to run it

## Rules the code enforces
1. **Nothing unreviewed reaches Tally.** Only an entry a partner or manager approved (`approvePosting`, `src/lib/practice/tallyPosting.server.ts`) is ever queued. The sync agent (`tallyAgent.server.ts`) cannot approve, queue, change or write; it settles, holds and notifies.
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

## Not verified here
No TallyPrime was available. The Company field names used to read the year (`StartingFrom`, `BooksFrom`) and resend behaviour must be checked on a test company; until then a partner can confirm the year in the app, so a wrong field name cannot block posting for good.
