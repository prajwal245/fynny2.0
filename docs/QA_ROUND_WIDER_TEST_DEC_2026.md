# Wider test round (bank reconciliation, book checks, GST, stability): what was wrong and what changed

A tester ran bank reconciliation on two clients, three more Day Books, the GST tabs, bad files and a half-year Day Book, and reported 19 problems. This page is the engineering record: for each one, the real cause, the fix, the test that now guards it, and what could not be proved here.

## The rules this round added (read these before changing the areas below)

1. **A bank statement is read for what it says, not for what it is called.** When a deterministic statement reader accepts a PDF (balances tie for at least 70% of lines), the file is a bank statement, whatever its name. A person's choice of side always wins over the reader (`side_by: "person"`, `sideLocked`).
2. **An amount column that prints `0.00` is empty.** Statements print `0.00` in the unused Withdrawals or Deposits column. A line takes its amount from the non-zero column, or the one that matches the running-balance change. It is never the first number.
3. **Opening / brought-forward lines are not transactions.** They set the opening balance. The check "Opening balance as printed" compares the printed B/F with the balance implied by the first line. A mismatch fails the file; "Verification: Passed" is shown only when every check passed.
4. **Never read more than 1,000 rows with one query.** The database API returns at most 1,000 rows per response, whatever `.limit(N)` says. Any read that can exceed that goes through `fetchAll` (`src/lib/practice/db.server.ts`). `tests/unit/practice/row-cap.test.ts` fails if `value.server.ts` or `close/close.server.ts` gains a `.limit(>1000)`.
5. **One set of counters, one sentence.** The workspace shows per side: lines, matched, set aside, left, marked exception, and a sentence that adds up (`src/v2/lib/reconCounts.ts`). Open exceptions are loaded in full (not the latest 1,000).
6. **Changing a file's side or client starts the read clean.** All lines and review items of that file are removed first, a file with matched lines cannot move (reverse the matches first), and a big file (over 600 rows) is queued for the background reader instead of being read inside one request.
7. **One books basis for sales.** The year-end check and the Returns check both use Sales and Credit Note vouchers, with round-off ledgers excluded. Sales-ledger entries in Journals and other vouchers are reported as a separate figure, never mixed in silently.
8. **A check that cannot judge says so.** ITC vs GSTR-2B shows "Cannot judge" when the 2B column is nil in every month while credit was claimed, or when the report's own arithmetic fails. A GSTR-1 that failed to read, or covers fewer than 12 months, is called partial on the check.
9. **A file that is not added still leaves a row.** Empty files, oversize files and files already filed under another client appear in the document list as Failed with the reason (and, for a duplicate, where the first copy is).
10. **Start-up cannot hang.** Each workspace load attempt is bounded (15 s); after the retries the person sees the retry screen with the reason.

## The 19 items

| # | Reported | Cause | Fix | Guard |
|---|---|---|---|---|
| 1 | ICICI Aug-2025: ₹10,00,000 deposit "No amount"; opening ₹11,14,705.31 vs B/F ₹1,14,705.31; still "Passed" | Unused column printed `0.00` was taken as the amount; the opening check compared a figure with itself | Rule 2 and rule 3 | `statement-zero-column.test.ts` (real ICICI layout) |
| 2 | Statements filed as "Books side" | Side came from the file name only; PDFs with unhelpful names defaulted to books | Rule 1; more bank names and account patterns | `statement-zero-column.test.ts` |
| 3 | All KVB credits and ICICI deposits "No amount" | Same as 1 | Rule 2 | same |
| 4 | "Bank statement" + "Move and read again" changed nothing | Re-read kept the old rows, which were counted as duplicates of themselves | Rule 6 | `move-side-reread.test.ts` |
| 5 | SBI 77 lines vs Day Book 77 lines: 0 matched | Statement side and account tail not established, so the books entries were parked as "awaiting statement" | Rule 1; a statement whose account number cannot be read is tied to the one unclaimed ledger where 80%+ of lines have a twin by date, side and amount; more bank ledger names (KVB, Karur, UBI, IOB, SBI-style `CA 1234`…) | `bank-account-evidence.test.ts` |
| 6 | B/F line of ICICI 6566 read as a transaction | Text reader had no B/F handling | Rule 3 | `statement-zero-column.test.ts` |
| 7 | "Unmatched 0", "146 open exceptions", "Needs matching 255" together; July "0 open exceptions" with 338 marked | Counters from different sources; exceptions feed capped at 1,000 | Rules 4 and 5 | `recon-counters.test.ts`, `row-cap.test.ts` |
| 8 | 40A(3): voucher of six heads shown as Office Rent | The whole voucher was given to its biggest ledger | A voucher with several expense ledgers is one payment keyed by voucher; the split is shown; "payee not named in the voucher" is said | `cash-multi-head.test.ts` |
| 9 | "Pvt Ltd" customers/suppliers reported as company ledgers under Capital | The entity test matched `pvt` in any ledger name | Capital is judged only from non-party ledgers (not under Sundry Debtors/Creditors); `pvt`/`private limited` removed from the capital words | `year-checks.test.ts` |
| 10 | Two screens, two books sales figures | Year-end check counted every voucher type and round-off; Returns check counts invoices | Rule 7 | `year-checks.test.ts` |
| 11 | Satyadeva: difference from a failed GSTR-1, correct upload ignored | GSTR-1 was chosen by file name, newest first, even if it failed | GSTR-1 is found by content; a read file beats a failed one; the most complete wins; Rule 8 | `yearChecks.server.ts` |
| 12 | ITC vs 2B: 2B ₹0, "Agrees", months twice, self-checks fail | No guard on an empty 2B column; repeated month rows not removed | Rule 8; a month printed twice is counted once | `gst-portal-ledgers.test.ts` |
| 13 | Credit ledger: signs reversed; "portal ledger not on file"; March credit posted 17-04 not in opening | The portal's electronic credit ledger was never recognised; opening came from Tally only | New reader for the portal credit ledger (opening, credits, debits, closing); credits posted after 1 April for the previous year are credit, not opening; same amount on the opposite side is named as such | `gst-portal-ledgers.test.ts` |
| 14 | Cash ledger ₹4,275 left vs portal nil | Portal cash ledger debits (interest, late fee) not used | Portal cash ledger reader; its debits are counted as used | same |
| 15 | Returns check ignores chosen client and saved files | Its own client picker | Follows the page's client; books load by themselves | `GstReturnsCheck.tsx` |
| 16 | Stuck on "Opening your practice…" after a 504; "Client not found" right after creating a client | Start-up call had no time bound; the client lookup ran before the new row was visible | Rule 10; the client lookup looks again briefly | `gst-portal-ledgers.test.ts` (start-up) |
| 17 | Uploads vanish without a row or message | Duplicates and empty files showed only a short message | Rule 9 | `store.tsx` |
| 18 | Half-year Day Book re-read timed out | Re-read ran inside one request | Rule 6 (queued over 600 rows) | `documents.server.ts` |
| 19 | "1000 of 1688 bank lines" | 1,000-row cap | Rule 4 across value, close, workspace, recon and document reads | `row-cap.test.ts` |

## Second pass (14 Dec): reading the 19 fixes against other bank layouts

Each fix above was re-tried on layouts the tester did not send (State Bank style with an abbreviated "OPENING BAL", signed single-column amounts, credit-before-debit headings, overdrawn "Dr" statements, balances carried onto each page, wrapped narrations). Three real faults were found and fixed; all are guarded by `statement-direction-no-opening.test.ts`.

11. **A line with no balance before it takes its direction from the column the amount sat in** (the heading says whether Debit or Credit comes first), or from a sign printed on the amount (`-2,500.00`, `+10,000.00`). The balance's own "Cr" or "Dr" is no longer read as a hint about the line: on a Cr-balance statement with no opening balance, the first withdrawal used to be read as money in. Such lines stay at 0.8 to 0.85 confidence and say why.
12. **"OPENING BAL", "BAL B/F", "BALANCE FORWARD" are opening balances, not transactions.** Only the full words were recognised, so an abbreviated opening line became a ₹1,00,000 line of unclear direction.
13. **Dead code removed:** the unused account-link helper (`recon/accountLinks.ts`); the same job is done by the evidence rule in item 5.
14. **Dev dependency:** `@testing-library/dom` (a peer of `@testing-library/react`) was not declared, so three UI test files could not start on a clean install.

## What could not be proved here (do these on the tester's account)

- The SBI/KVB/ICICI 6566 files and the GST portal ledgers were not available in this environment. Statement fixes were proved on the real ICICI August 2025 layout; the portal credit and cash ledger readers read by heading and were tested on a synthetic file of that shape. **Upload the real portal credit and cash ledger for Sree Ayyappa Sai Enterprises and confirm the closing is nil (cash) and the credit ledger closes.**
- The IGST sign in item 13: if Tally truly carries the input ledger as a credit balance, the screen now says the amounts agree and the side is opposite; the ledger's nature in Tally is the thing to fix.
- Item 5 for SBI: confirm the statement now files as bank and matches 77 of 77 after "Read again".

## Release gate (use before telling anyone "done")

Run these on a copy of the tester's data, not only on the test suite: one statement per bank in the firm (PDF and Excel), a full-year Day Book, the portal GSTR-1/2B/3B and both electronic ledgers, a zero-byte file, a duplicate of a file filed under another client, and a 1,500-line statement. Every screen's figure must equal the figure on the screen it came from, and every file must leave a visible row.

## Third pass: Dhanvi retest (30 Nov to 5 Dec) and the 11 Dec list

Changed, with tests:
- MIS own-account transfers (DH-28, DH-30). A posting against one of the client's own FD, CC, OD or bank ledgers is a transfer even when the narration reads like a loan ("CC A/c") or the ledger is named "FDR ..." or "Fixed Deposits". A loan account ("Term Loan A/c") is not an own account. Interest, charges, tax and suspense keep their bucket.
- Advance returns (DH-29). A refund that names the party only in the narration is matched to the party named on the payment out. A name that fits two parties moves nothing.
- Help prompt (DH-36). The side panel used by several screens is now announced as modal, so each opening is counted and nothing is offered while it is open.

Not changed, and why:
- DH-21, 23, 26, 05, 16, 46, 40, 48 need Dhanvi's actual files (Satkaarika, Kaveri ageing, MON and TUE XML). They are not in this environment, so no fix was written blind. xml-owner already holds another company's Tally XML and camt.053 by rule; if she still sees it accepted, send the file.
- DH-36 on the Decide screen: that screen was already modal. The prompt counts three openings within 60 seconds, which a person reading each exception may not reach. Dhanvi's timing is needed before widening it.
- 11 Dec items 6, 7, 11 to 13, 15, 16 (progress numbers, badge counts, flicker, small-screen items, 15 s start-up) are untouched.

### Fourth pass (11 Dec items 6 and 12)
- Overview (item 6): the client Overview shows one close figure, the checklist line that reads the real steps. The second bar, counted from a different list ("89%, 8 of 9"), is removed from that page. The client cards on the Portfolio still use it.
- Counts (item 12): the "Data needed" badge now equals the plan the page and the request use (client asks, party asks and team tasks). The headline counts only what the message lists, so "9 to ask the client" and the message agree.
- Not done: the team list showing 11 against a smaller count needs a client where it reproduces.
