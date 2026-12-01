# Real-client regression set

Satkaarika was the only client the product was built and tested against, so it fitted Satkaarika's files. This is the gate that stops that happening again.

## How it works

One folder per client, holding the files exactly as the client sent them (Tally Day Book, Trial Balance, GSTR-1, bank statements). Run:

```bash
REAL_CLIENTS_DIR=/path/to/clients npx vitest run tests/unit/practice/real-clients.test.ts
```

For every client it proves, with no figures typed in:

1. **Every voucher row is accounted for.** Vouchers in the file = vouchers read + vouchers set aside (Optional, Memorandum, Cancelled) + vouchers whose date could not be read. If any date cannot be read the file is refused with a reason (for example a Tally Educational export), and nothing is calculated from it.
2. **The Day Book ties to the Trial Balance**, ledger by ledger, with cash-in-hand and sales broken out. An Optional voucher counted as real, a voucher dropped, or a file read twice makes cash or sales differ, and the gate fails.
3. **Anything pinned in `expected.json`** (optional, figures the accountant confirmed): `{ "vouchersInFile": 518, "vouchersRead": 518 }`.

The same tie-out runs in the product: the Year-end checks card prints "Day Book against the Trial Balance: N of M ledgers agree" with cash and sales, so a reviewer sees it on every client.

## Clients in the set

| Client | Entity | What it tests | Status |
|---|---|---|---|
| Satkaarika Enterprises | Private limited | Prepared Trial Balance, GSTR-1 portal report, loan statements, CC | Day Book 4,362 of 4,362 read; ties to the Trial Balance on 439 of 439 ledgers, cash and sales exact |
| Sri Satyanarayana Swamy Logistics | Proprietorship | A different Day Book layout (`Debit` / `Credit` over `Amount`), 10,724 vouchers | 10,724 of 10,724 read |
| Shira Diamonds | Private limited | Rate-wise GST ledgers, Union Bank CA and CC, ₹1 crore journal | Waiting for the files |
| Raghavendra Refrigerations | Proprietorship | Tally Educational export, several loans | Waiting for the files |
| Sri Manikanta Sai Steel Tubes | Proprietorship | 9,819 vouchers with quantities, 150 Optional vouchers | Waiting for the files |

To add a client, copy the files into a new folder and run the gate. If a file cannot be read, the test says which sheet and why.

## What the unit tests cover without client files

`daybook-integrity.test.ts` (Optional, Memorandum, Cancelled, Educational dates, date styles, purchases from the Day Book, file classification, cash-credit totals including the brought-forward balance, NBFC loan statements, B2C-only GSTR-1), `tally-trial-balance.test.ts` (Dr/Cr from the number format, groups from totals), `recon-cash-deposits.test.ts` (several deposits that are one book entry), `gst-ledger-names.test.ts` (rate-wise GST ledger names), `year-checks*.test.ts`.
