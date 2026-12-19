# Pilot defect log, D-020 to D-062: what was fixed, how it was tested, what is still open

Source: the shared release tracker "FynHelp release tracker" (Defect Log). Each fix is stated as an audit rule first, then built.
Suite at the end of this round: 2,486 tests pass, 105 skipped by design, none fail. Type-check and lint are clean on the changed files.
Nothing here has been run against the testers' real files or a live TallyPrime. Every item below needs a retest by the CA team.

## Fixed in code

| ID | Audit rule | Fix | Tested by |
|---|---|---|---|
| D-036 | A date is day-first and is never moved by a time-zone conversion | Legacy intake and the MIS period tests read dates with the shared `parseDate` (05/04/2025 is 5 April). `new Date(string)` is no longer used on a cell | `intake-parse.test.ts` |
| D-037 | A cell that cannot be read is shown, never invented | An unreadable date is an error that blocks posting; it is no longer replaced by today | `intake-parse.test.ts` |
| D-038 | A comma inside quotes is not a column break | Quote-aware line split for the CSV bank import | `intake-parse.test.ts` |
| D-039 | A cell that is text but not an amount is an error, never 0 | Amounts are read with the shared money reader (Dr/Cr, brackets, rupee grouping); an unreadable amount keeps its text and blocks posting | `intake-parse.test.ts` |
| D-040 | A guess is flagged to the reviewer | A row with both debit and credit filled carries a review note | `intake-parse.test.ts` |
| D-041 | A guess is flagged to the reviewer | An unsigned amount with no type column is flagged as assumed money in; an unreadable amount is flagged, not treated as money out | `intake-parse.test.ts` |
| D-042 | The party column is a name, not a flag | A voucher is set aside as Optional, Memorandum or Cancelled only by its type or number, or by Tally's own marker forms in the party column | `daybook-integrity.test.ts` |
| D-043 | A date must exist on the calendar | 31-02-2025 and 45-04-2025 are refused by the Day Book reader | `daybook-integrity.test.ts` |
| D-046 | Client rows never go to the console | The import logger prints the layout and a row count in development only, no dates, narrations or amounts | none (logging only) |
| D-050 | A file read twice is counted once | An identical second copy of a Day Book is read once; its counts are not added again and the notes say so | `daybook-twice.test.ts` |
| D-051 | Closing is not opening | A heading that names only "Opening Balance" no longer makes closing equal opening; movement and closing are taken from the numbers under the unnamed columns, and the note says so | `tally-trial-balance.test.ts` |
| D-056 | Same supplier, same date, same tax is the same invoice | A pair whose tax agrees but whose taxable value differs is reported as a mismatch, not "not on 2B" | `gst-reconcile.test.ts` |
| D-056 (three suppliers) | Books are dated by the booking, the supplier's invoice by its issue | Same supplier and same amounts match across up to 45 days; the nearest date wins | `gst-reconcile.test.ts` |
| D-057 | A small tax difference is a mismatch to review, not credit at risk | Tax within 0.5% (at most ₹1,000) pairs the invoice and lists the difference; ITC at risk no longer counts it | `gst-reconcile.test.ts` |
| D-058 | A debit note and the supplier's credit note are one document | Notes are compared by size, not sign (the portal stores credit notes negative) | `gst-reconcile.test.ts` |
| D-020, D-021 | One money format | Review checks and the India rules use the shared `rupees` (two decimals, one minus in front of the symbol). The private-formatter ceiling is lowered from 12 to 8 | `format-consistency.test.ts` |
| D-023 | A return period is a month | The RCM row is labelled "Oct 2025", not "2025-10-01" | suite |
| D-024 | Say what is, and nothing when there is nothing | "1 Cancelled voucher was set aside: it does not post". The vouchers-from line and the cash line are not shown when the Day Book gave no vouchers | `daybook-twice.test.ts` |
| D-033 | An error stays until it is read | The year-end drop zone keeps each file error on the page until dismissed | type-check only (no UI test) |
| D-035 | The year comes from the client's papers | The year-end screen uses the 26AS year, then the year of the Day Book, then today. It no longer assumes 2025-26 | `financial-year.test.ts` |
| D-061 | The list follows the server | A removed file leaves the Documents list at once | type-check only (no UI test) |
| D-062 | One minus sign, direction in words | No "−−" and no "higher by −" in the sales against GSTR-1 text | `year-format-minus.test.ts` |

Already fixed earlier and live (the 9 Dec retest was against an older build): D-048 and D-049 are D-008 and D-009; D-054 is D-011.

## Not fixed, and why
| ID | Reason |
|---|---|
| D-022 | Dates on the review-check screens now use one style. Other screens still print their own. Not closed |
| D-025, D-026, D-027, D-031, D-032, D-034 | Need the live app or the client's file to reproduce; the cause is not shown by the code alone |
| D-028 | A speed problem on the live server (30 to 60 seconds to open). Not a code fix in this round |
| D-029, D-030, D-060 | Client SH March bank lines and GST portal ledgers read as books lines: needs the client's files |
| D-044, D-045, D-047 | Not reached |
| D-052, D-053, D-055, D-059 | Need the client's files. D-055: the charges rule is already in the code, so the remaining months must be traced against the Day Book |

## To retest (the CA team)
1. Import a CSV with a quoted comma and a day-first date; check the date and that an unreadable cell stops posting.
2. Upload the same Day Book twice on the same client; check the year-end counts are for one copy.
3. Upload Client AY's Trial Balance; check the closing for Capital is the closing, not the opening.
4. Run GSTR-2B against purchases for Client SD and Client AY; check the supplier with the same date and tax, and the ₹60 invoices, now sit under mismatched, not under missing.
5. Client SH: our debit note 2 against the supplier's credit note.


## Added 19 Dec: code-review items D-044 and D-045 (recon)
- **D-044:** a book entry with no readable direction (neither in nor out) stopped the matching run. It is now left unmatched and the other lines still match. Test: `tests/unit/practice/recon-robust-inputs.test.ts`.
- **D-045:** a date that is not a calendar date made the match score NaN. It now scores zero for the date and the explanation says `date_unreadable`. Same test file.
- **D-047 (one bank line to one document only):** not done. It needs a design decision on many-to-one matching, not a patch.
