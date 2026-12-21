# Test report, December 2026 (11 Dec fixes, Tally automation, MIS)

Branch: `claude/release-gate-179691488122854`. Automated checks only. Nothing here was run against a real TallyPrime or the testers' real files.

## Automated results
| Check | Result |
|---|---|
| Unit and component tests (vitest) | 2,400 passed, 105 skipped, 0 failed (267 files) |
| Type-check (`tsc --noEmit`) | clean |
| ESLint on changed files | no new errors. Two older errors in `zohoExport.ts` and one in `yearChecks.ts` were there before |
| CI `lint-dashboard`, `supabase-security-lint` | fail on `main` as well (expired CI token), not caused by these changes |

## The 11 Dec doc, item by item
| Item | Fix | Tested by | Proved on real data |
|---|---|---|---|
| Posting off for the firm | `PRACTICE_TALLY_POSTING=on` set by the founder; per-firm list `PRACTICE_TALLY_POSTING_FIRMS`; Settings wording | `posting-off.test.ts` | No: needs a retest on Mehta Rao |
| Full-month sync 413 | Connector 1.7.1 gzips bodies over 1 MB; server unpacks with a size cap; failed months shown on the Tally card | `dh-fixes-dec11.test.ts` (round trip, gzip-bomb refusal) | No: cause of the 413 is inferred; needs a January sync with 1.7.1 installed |
| Chaser Create "Illegal invocation" | `undoable` wraps `setTimeout`/`clearTimeout` | `dh-fixes-dec11.test.ts` (stub that throws on a wrong `this`) | No |
| Re-read duplicates | No automatic re-read of a read that worked; re-read never sends a line the file already holds to Review | suite only, no direct test | No |
| Bank interest to a fake debtor | Interest Received (Indirect Incomes); loan interest to Interest Paid; named bank-transfer payee kept under Sundry Creditors | `dh-fixes-dec11.test.ts` | Import into Tally not retested |
| Excel rounding | Net rounded to 2 decimals | none | No |
| Connector month list | 12 to 36 months | none | No |
| "(as per details)" learned and shown as party | never learned; shown as "Several ledgers" | `dh-fixes-medium-low.test.ts` | No. Existing wrong entries in Settings, Automations still have to be forgotten by hand |
| Recon waiting for the Day Book | a Tally bank ledger counts as the books side of recon, and nothing else | `dh-fixes-medium-low.test.ts`, `one-room.test.ts` | No |
| Bank summary labels | "Credits/Debits in bank (matched lines only)" | none | No |
| Two progress numbers | the lower card is named "Agent workflow progress" so it is not mistaken for the sign-off checklist; the numbers themselves are unchanged | none | No |

## MIS (Dhanvi DH-28, 29, 30)
- A matched line posted against another of the client's own bank, cash-credit or FD ledgers is a transfer between own accounts.
- A credit from a party paid first (no credit above any single payment, all credits within what was paid) is an advance return or a refund, not a receipt.
- Tested on constructed lines only (`mis-transfers-advances.test.ts`). The real July, August and September lines were not available.

## Not done
Data needed badge 24 against 19, counts that disagree (10, 9, 11), "Move it here" flicker, the small-screen items, the 15-second start-up, and Dhanvi's DH-23, 26, 21, 05, 16, 46, 40, 48, 36.

## To run before saying "done"
1. Install connector 1.7.1 on the Tally PC, allow writing, run a January sync.
2. Post one approved entry to a test company; check it in the Day Book; post it again and check there is no duplicate.
3. Rerun the three MIS months on the Satkaarika client.
4. Rerun Chaser Create and the re-read case on a test client.

## 19 Dec 2026: release-tracker defects worked from the Open list
- D-032: a person re-uploading a file that failed under the same client now reads it again; before, the old failed record came back.
- D-044, D-045 (CA portal recon): a line whose type is missing or unknown, or whose date cannot be read, is listed as unmatched with a plain reason ("does not say whether this is money in or out", "the date cannot be read"). It is no longer guessed as money out, and a null type no longer throws. Tests in `tests/unit/caRecon.test.ts`.
- D-022: dates in the cash table, over-limit receipts and payments, adjustment entries, year checks, TDS, ageing, GST ledger loops and the GST missing-invoice list use the shared date format ("2 Apr 2025").
- D-025: a bank or books file that finishes with no lines says "No lines read" and what to do; a register with no entries says "No entries found".
- Not changed: D-026 (the title "Check the dates" is a separate check from verification), D-027 (the saved month already persists within the month), D-047 (the rule is unclear). D-028 to D-031, D-034, D-052 to D-055, D-059 and D-060 need the client's files.

## 21 Dec 2026: retest after PR 175 (D-004, D-063 to D-068)
Reproduced on the real files from the shared Drive (KVB, ICICI 6566, the credit card statement, the Client RR Day Book), read through the same readers as the upload.
- **D-064 (real cause).** The KVB balance ".31" was dropped by the positioned PDF reader's own money reader, which needed a digit before the point. PR 175 fixed the text reader only. The real KVB statement now reads 1,624 lines with the balance 0.31 on 08-07-2025, "Correct and complete", opening 744.31, closing 1,01,383.61. The same fix is in the column reader.
- **D-004 (not reproduced; one latent fault fixed).** On the real KVB file the two 25-07-2025 debits of 15,430.00 carry different UPI references, so they have different keys, and both lines are stored in the live copy of the file. So the missing line KVSV saw on Read again is not explained. What PR 179 fixed is a different fault found while looking: on a re-read the lines the file already holds were skipped before the keys were worked out, so a genuine repeat with the SAME key (equal date, amount and narration, different balance) lost its balance suffix and was dropped as a duplicate. Keys are now worked out over the whole file first (`dedupeKeysInOrder`). D-004 stays open until the real cause is found; it needs the line counts before and after Read again on the real file.
- **D-067 (no line was lost).** The Client RR Day Book reads 3,887 lines. 3,591 were stored, 5 are in review, and the 291 "duplicates" are the same vouchers already held by the earlier file "DayBook 14-10-2026.xlsx" of the same client (its matched lines were kept when it was read again). The client's books hold them once. The file panel now names the earlier file and the number of lines it holds. Nothing in this file repeats a voucher: no two lines share date, direction, amount and voucher number.
- **D-063.** The ICICI 6566 April 2025 statement now reads 11 lines, the last being the 29-04-2025 deposit of 48,179.00 as money in, and the balance follows on every line. The upload KVSV looked at is from 19 Dec, before the Page Total guard; a fresh upload will show it. (The 22-day quiet stretch is real: no lines between 07-04 and 29-04.)
- **D-065.** The card statement's only line, "Autodebit Payment Recd. 9,87,500.00 CR", was read by the AI as money out. A line whose text ends with its amount and CR or DR now takes its direction from that marker (CR is money in), whatever the reader said. A "Cr" after a running balance is ignored. The rule readers already read this line as money in.
- **D-068.** One unsigned amount column with a running balance: each line's direction is taken from the change in the balance (5,000 in, 2,000 out, 3,000 out, 1,000 in, closing 11,000), no assumption, no review. When the only breaks are lines of assumed direction, the hold says "Money in or out is not known" and that the lines are not missing. The first line of a statement with no opening line stays assumed.
- Tests: `retest-21-dec.test.ts`, `dedupe-repeat-lines.test.ts`, `direction-marker.test.ts`. The `.31` test fails without the fix. The real files themselves are not in the repository.
