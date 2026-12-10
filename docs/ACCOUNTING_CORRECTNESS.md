# Accounting correctness: how we keep the logic right, and what we do not claim

Date: 7 Dec 2026. Written by engineering. **Not a CA's sign-off.** Every accounting rule below must be reviewed by a practising Chartered Accountant before a firm relies on it. We do not claim the product is "bugless" or "errorless": no software of this kind can honestly claim that. We claim that every figure is checked by code against the bank's own numbers, and that a failed check is shown, never hidden.

## 1. Rules (what a line means) are written once, in one place, with their reason

| Rule | Where | Basis |
|---|---|---|
| Receipts are money in from customers. Transfers between the client's own accounts, loans and capital, advances, refunds, GST/TDS and interest are not sales | `narrate/flows.ts` `misBucket` | Basic accounting: cash movement is not income; a transfer between own accounts nets to nil |
| An own transfer is proven by two statements: same amount, opposite sides, within two days, and a shared reference or a named account. Wording alone is accepted only with the holder's own name or account number | `recon/ownTransfers.ts`, `misBucket` | Evidence, not guess |
| Money returned by a party we advanced to nets inside Advances, up to the amount advanced | `relinkAdvanceReturns` | An advance is a balance sheet item (a receivable), not income |
| A statement must tie to its own running balance and the bank's printed totals; a break is red | `statementCheck.ts`, `bankSummary.ts` | The balance is the bank's own proof |
| A file must belong to the client it is filed under (holder, account, Tally company) | `statementOwner.ts`, `xmlOwner.ts` | Wrong-client files corrupt a close |
| Posting to Tally or Zoho needs a person's approval and is off by default | `docs/TALLY_POSTING.md` | Control |

## 2. Checks that run on every report (not on a sample)

`narrate/conservation.ts` runs on every MIS: each matched line is in exactly one bucket, in the right direction (a payment is never income; a receipt is never an expense), and the buckets add back to the bank's total receipts and payments to the paisa. A failure is written on the report as "Internal check failed" and recorded in `integrity`.

## 3. Tests that must stay green

- `mis-invariants.test.ts`: 4,000 generated narrations and 500 generated advance sets; the conservation check is proven to catch a wrong bucket and a wrong total.
- `mis-transfers-advances.test.ts`, `mis-bucket-own.test.ts`, `own-transfers.test.ts`: the cases the testers found.
- The real-file gate (`npm run real:gate`) on real statements held outside the repo.

## 4. What is still not covered (so nobody assumes it is)

1. **We have only seen the testers' and our own files.** Each new client's files will show cases we have not met. Every tester finding becomes a permanent test; that is the only honest way to widen coverage.
2. **No CA has reviewed these rules line by line.** Needed: a written review of `misBucket` and the transfer and advance rules by a practising CA, with their sign-off recorded here.
3. **No end-to-end test yet of a full month (two bank accounts, books, recon, then MIS)** with a hand-computed answer. Next to build, using the testers' July and September cases.
4. **Standards mapping.** The product reads and classifies; it does not apply Ind AS, AS or the Income-tax Act to compute a tax or a return. Where it points to GST, TDS or advance tax, it names a payment, it does not decide liability. Any statement of law in the app should be checked against the current Act, rules and circulars by the CA reviewing it before publishing.
5. **Quarterly review.** Re-run the real-file gate and re-read the rules whenever a tester reports a finding.
