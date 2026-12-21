# Tally testing guide (for Devi's team)

Use a throwaway company in TallyPrime, never a client's live books. Allow about 90 minutes. Record each result in the release tracker (Defect Log for a failure, Regression Pack for a figure). Use client codes only, never real names, GSTINs or amounts.

## Before you start
1. Install **connector 1.8.0** on the Tally PC (1.7.1 works for everything except the balance check) (Settings > Integrations > TallyPrime > Download). Older versions do not read the financial year and cannot send a large month.
2. Open TallyPrime with a test company loaded. Keep it open for the whole test.
3. In the connector's setup, answer **Y** to "allow writing". Without it nothing is written, and the app says so.
4. In FynHelp, link the Tally company to a test client (Settings > Integrations > TallyPrime). The connector should show **Online**.
5. Note the connector version shown on the Tally card. It must read 1.7.1.

## Part A: reading (nothing is written)
| # | Do this | Expected | Result |
|---|---|---|---|
| A1 | Press **Sync now** for one month | The month reads; the Tally card shows the voucher count and no error | |
| A2 | Sync a **full month with many vouchers** (over 1,000) | It finishes. It does not fail as "too big". If a month fails, the card names the month | |
| A3 | Look at the company on the card | The **financial year** shows (for example 2025-26). If it shows "confirm the year", a partner confirms it once | |
| A4 | Sync the same month again | No duplicate lines; the count does not double | |
| A5 | Compare the voucher count and the bank total for that month with Tally's own Day Book | Equal | |
| A6 | Add a voucher in Tally, sync again | Only the new voucher arrives | |

## Part B: writing (needs an approval)
Nothing is written until a person presses approve. Use one test bank line for each case.
| # | Do this | Expected in Tally | Expected in FynHelp |
|---|---|---|---|
| B1 | Approve one **Payment** | One Payment voucher, right ledgers and amount, balanced | "Posted and verified" |
| B2 | Approve one **Receipt** | One Receipt voucher | "Posted and verified" |
| B3 | Approve a **cash withdrawal** as a transfer | One Contra voucher | "Posted and verified" |
| B4 | Approve a **bank charge** with "includes GST" ticked | The charge plus both GST ledger lines | "Posted and verified" |
| B5 | Approve a line whose narration is **bank interest** | Credited to **Interest Received** (Indirect Incomes), not a new debtor | "Posted and verified" |
| B6 | Approve a **NEFT/RTGS/UPI payment to a named party** | The party under Sundry Creditors, name kept | "Posted and verified" |
| B7 | Press approve **twice** (double click, then again after a refresh) | **One** voucher only | One posting |
| B8 | Stop the connector, approve a line, start the connector | The entry arrives **once** | Posted once |
| B9 | Close the Tally company, approve a line | Nothing written | A plain reason; **not** marked posted |
| B10 | Type a payee that is not a ledger yet, choose a group, press **Create in Tally** | The ledger appears under that group | The line becomes approvable |
| B11 | Ask for the **same ledger** again | Still one ledger | FynHelp refuses |
| B12 | Ask for a name very close to an existing one | Nothing created | FynHelp stops and names the existing one |

## Part C: things that must NOT happen
- A voucher posted without an approval.
- A line marked posted when Tally did not take it.
- The same line posted twice, including after a re-read of the Tally file.
- A re-read of a file that already read well bringing in duplicate entries.
- A new debtor created for bank interest.
- Posting to a company other than the linked one.

If any of these happens, stop, note the time, the client code and what was on screen, and send it before testing further.

## Part D: other fixes in this release (retest on the same test client)
| # | Do this | Expected |
|---|---|---|
| D1 | Chaser: press **Create** | The chaser is created. No "Illegal invocation" error |
| D2 | MIS: July, August and September of the Satkaarika client | A transfer to an own bank or FD account is under **own-account transfers**, not Receipts or Expenses. A refund of an advance paid to a party is under **Advances / Refunds**, not Receipts |
| D3 | Upload a bank statement CSV with a quoted comma and a day-first date (05/04/2025) | The date reads as 5 April. A cell that is not a date or an amount stops posting and is shown |
| D4 | Upload the **same Day Book twice** on one client | Counts are for one copy; a note says an identical copy was read once |
| D5 | Upload a Trial Balance whose heading names only "Opening Balance" (Client AY) | Closing is the closing, not the opening |
| D6 | GSTR-2B against purchases (Client SD, Client AY, Client SH) | Same supplier, date and tax pairs as a mismatch, not "not on 2B". A debit note pairs with the supplier's credit note |

## How to report
One row per problem in the **Defect Log**: client code, area, severity, the figure on screen, the figure expected, and the **audit rule in one sentence** (for example: "a re-read never adds a line the file already holds"). Attach a screenshot.

## What the app cannot prove
Posting, year reading and resend behaviour were written without a live TallyPrime. This test is the first real run of them. A pass here is the evidence; the automated tests are not.


## Added 17 Dec: team health, quiet-connector alert and auto-approve
Run these after the main guide passes.
1. **Health view.** In Admin, open Tally health. Your test connector should show its version, a recent "last seen", and Healthy. Stop the connector for 20 minutes: the row should turn to Watch ("Not seen for more than 15 minutes").
2. **Quiet alert.** Approve one test entry, then keep the connector stopped for 35 minutes. The row should turn to Act now, and one email should reach the team address. A second alert must not arrive for the same connector that day.
3. **Auto-approve, off.** With the setting off, approve the same kind of entry (for example a bank charge) three times by hand to the same ledger. Nothing should be approved by itself.
4. **Auto-approve, on.** In Settings, Tally, turn it on with a cap of 5,000. Upload a statement where a person has already approved one line, and which holds a fourth line of the same kind. Within about 15 minutes that line should show "Approved by your rule, sends after HH:MM". It must not reach Tally before that time.
5. **Undo.** Cancel that entry before the time. Nothing may be written to Tally. The same kind of line must then not be auto-approved again until it has been approved by hand 3 more times.
6. **Never automatic.** A line above the cap, a Contra, a line in a signed-off month, and a line on a statement where nobody has approved anything must all wait for a person.

## Added 19 Dec: balance read-back (connector 1.8.0)
7. **Balance check.** Use a statement that prints a running balance. Approve and post a few lines, wait for the Day Book to refresh, then open the client's Tally posting screen. Under "Does Tally agree with the statement?" a row for the last posted date should move from Checking to Agrees or Differs within a few minutes.
8. **Read it by hand.** Open the same bank ledger in Tally and look at its closing balance on that date. It must match the figure FynHelp shows for Tally. If it shows the same amount with the opposite Dr or Cr, that is fine: only the amount is compared. If the row says Not read, send us the connector log line that starts with "read".
9. **When it should differ.** Leave one statement line unposted. The row should say Differs, by that line's amount. Post it, and the next check should say Agrees.
