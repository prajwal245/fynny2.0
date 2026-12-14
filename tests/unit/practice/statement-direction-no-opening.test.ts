import { describe, expect, it } from "vitest";
import { rowsFromStatementText } from "@/lib/practice/extract/textStatement";

/**
 * The first line of a statement that prints no opening balance has nothing to prove its direction. It used to be guessed from words,
 * and the balance's own "Cr" suffix counted as the word "credit": every withdrawal on a Cr-balance statement read as money in.
 * It now comes from the column the amount sat in, using the order the statement's own heading gives.
 */
describe("direction of a line with no running balance before it", () => {
  it("a withdrawal in the first column is money out, whatever the balance's Cr says", () => {
    const r = rowsFromStatementText(`Date Narration Debit Credit Balance
01/04/25 NEFT 1,00,000 REF 22334455 TO RAMESH 1,00,000.00 0.00 4,00,000.00 Cr
INFRA PVT LTD
02/04/25 ACH D- TATA CAP 55,555.00 0.00 3,44,445.00 Cr`);
    expect(r.rows.map((x) => [x.amount, x.direction])).toEqual([[100000, "out"], [55555, "out"]]);
    expect(r.rows[0]!.parse_confidence).toBeLessThan(0.9);
    expect(r.rows[0]!.parse_issues.join(" ")).toMatch(/column/i);
    expect(r.rows[0]!.description).toContain("INFRA PVT LTD");
  });

  it("a deposit in the second column is money in", () => {
    const r = rowsFromStatementText(`Date Particulars Withdrawals Deposits Balance
01/04/25 RTGS FROM CUSTOMER 0.00 2,50,000.00 2,50,000.00 Cr`);
    expect(r.rows[0]).toMatchObject({ amount: 250000, direction: "in" });
  });

  it("a statement that lists Credit before Debit is read the other way round", () => {
    const r = rowsFromStatementText(`Date Details Credit Debit Balance
01/04/25 SALES RECEIPT 75,000.00 0.00 75,000.00
02/04/25 RENT PAID 0.00 20,000.00 55,000.00`);
    expect(r.rows.map((x) => x.direction)).toEqual(["in", "out"]);
  });

  it("an overdrawn (Dr) statement and a B/F carried onto each page keep their lines", () => {
    const od = rowsFromStatementText(`Date Narration Withdrawal Deposit Balance
01/04/2025 OPENING BALANCE 5,00,000.00 Dr
02/04/2025 NEFT TO VENDOR 1,00,000.00 0.00 6,00,000.00 Dr
03/04/2025 RTGS FROM CUSTOMER 0.00 2,50,000.00 3,50,000.00 Dr`);
    expect(od.rows.map((x) => [x.amount, x.direction, x.parse_confidence])).toEqual([[100000, "out", 0.95], [250000, "in", 0.95]]);
    const pages = rowsFromStatementText(`Date Narration Chq Withdrawals Deposits Balance
01-04-2025 B/F 10,000.00 Cr
02-04-2025 UPI/12345/PAYTM 1,000.00 0.00 9,000.00 Cr
Page 1 of 2 Balance C/F 9,000.00 Cr
Date Narration Chq Withdrawals Deposits Balance
Balance B/F 9,000.00 Cr
03-04-2025 UPI/99999/ZOMATO 500.00 0.00 8,500.00 Cr`);
    expect(pages.rows).toHaveLength(2);
    expect(pages.printedOpening).toBe(10000);
  });

  it("'OPENING BAL' is the opening balance, never a ₹1,00,000 transaction; a signed amount carries its direction", () => {
    const r = rowsFromStatementText(`Date Narration Amount Balance
01-04-2025 OPENING BAL 1,00,000.00
02-04-2025 UPI TO SHOP -2,500.00 97,500.00
03-04-2025 NEFT FROM X +10,000.00 1,07,500.00`);
    expect(r.rows.map((x) => [x.amount, x.direction])).toEqual([[2500, "out"], [10000, "in"]]);
    expect(r.rows[1]!.description).toBe("NEFT FROM X");
    const noBalance = rowsFromStatementText(`Date Narration Amount
02-04-2025 UPI TO SHOP -2,500.00
03-04-2025 NEFT FROM X +10,000.00`);
    expect(noBalance.rows.map((x) => x.direction)).toEqual(["out", "in"]);
  });
});
