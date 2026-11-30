# Ledger sorting after a statement import

**Question:** after a bank statement is imported, does each line land on the right ledger?

**Where it lives:** `src/lib/practice/tallyLedgerSuggest.ts` (suggests an EXISTING Tally ledger for a line; never invents one), `src/lib/practice/ledgerLearning.ts` (remembers what a person chose), `src/lib/practice/tallyPosting.server.ts` (the workbench that shows the suggestion). A person approves every suggestion.

## What we measured (Satkaarika, FY 2025-26)

The ground truth is the accountant's own Day Book. Statement lines were imported, matched to the Day Book (106 of 112 lines matched), and the ledger we would suggest was compared with the ledger the accountant used. Ledgers come from the Tally masters (1,198 ledgers).

| | Suggested right | Suggested wrong | Uncertain (person chooses) | No suggestion |
|---|---|---|---|---|
| Before | 2 | 61 | 5 | 11 |
| After | 30 | 2 | 13 | 34 |

Out of 79 lines with a known accountant ledger. "No suggestion" means a person chooses; it is not an error.

## Why it was failing

1. **The bank's own words were read as the payee.** Indian Bank prints the city and routing in front of the name ("VISAKHAPATNAM / ONLINE B ULULK NEFT TRF 8 NEFT BARB IDIBN520260317342 ... THUMMALA"). The city matched a ledger called "Visakha Polymers", so most of the wrong suggestions went to it.
2. **The transfer fee was read as a bank charge.** The narration carries "Charges. 2.66" for the NEFT fee, which sent salary and vendor transfers to "Bank Charges".
3. **The bank cuts the payee short.** "THUMMALA" is the front of "THUMMALAPUDI SRINIVAS"; "K ALAGANT" is "KALAGANTI HARIHARA KUMAR". Whole-name comparison missed these.
4. **Transfers to the client itself** were suggested to a ledger carrying the client's own name; those are fixed deposits and inter-account transfers.

## What changed

- Payee extraction (`payeeWords`) removes branch, city, routing words, IFSC codes, long numbers and the "Txn Amt / Charges" figures, and joins a name the bank broke ("K ALAGANT").
- A bank word matches a ledger word when equal or when it is the front of it (cut short), scored on both sides so a one-word hit inside a long name is weak.
- The fee text is stripped before bank items (charges, interest, cash) are recognised.
- The client's own name is never suggested as a payee.

## What is still open (honest)

- 34 of 79 lines get no suggestion. Many are bank items with no payee ("MIN BAL CHGS", FD interest) and transfers where the bank prints only an account number.
- Two suggestions were wrong: a name the bank cut to "R K READ/RMC SUPP" that matched "B 2 C Supply", and "Sunon Furniture" against "Sunon Modular India Private Limited" (two close ledgers). Both are why a person approves.
- **Learn from the client's own books.** A matched line already tells us the ledger the accountant used. Seeding the ledger rules (`ledger_choice` memory) from matched pairs would sort repeat payees with no human step. Not built yet.
- A matched line does not need a suggestion at all: its ledger is the matched Day Book entry's counter ledger.

## Where to look for reference (general product knowledge, not checked line by line)

- **Tally Prime** bank statement import and auto reconciliation: the ledger a line maps to is chosen once, then remembered as a rule.
- **Zoho Books and QuickBooks "bank rules"**: a rule is a condition on the description or payee, an amount range and a target account; imported lines are categorised by the first rule that matches, with a person confirming.
- **Vyapar** is built around parties and invoices; its bank features assign a line to a party or an account by the user's choice. Check the current app before copying any specific behaviour.

What to copy from them: rules that a person can see and edit, a clear "why" on every suggestion, and learning from confirmed choices. What not to copy: silent auto-posting.

## Release gate

`tests/unit/practice/ledger-sorting-real.test.ts` (set `SATKAARIKA_DIR` and `SATKAARIKA_DRIVE`) prints the table above. Run it on Satkaarika before a release; wrong suggestions should stay near zero.
