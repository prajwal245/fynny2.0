/**
 * Conservation checks for the MIS. A figure on the report is only believable if the lines behind it add back to what the bank
 * itself says moved. These checks are independent of how a line was classified: whatever bucket a line is put in, it must be in
 * exactly one, in the right direction, and the buckets must add back to the month's receipts and payments.
 * A failure is shown on the report, never hidden: it means the classification (or the data) needs a person.
 */
import type { MisBucket } from "./flows";

export interface ConLine { id: string; direction: "in" | "out"; amount: number }
const paise = (n: number) => Math.round(Math.abs(n) * 100);

export function misConservation(input: {
  matched: ConLine[];
  bucketOf: Map<string, MisBucket>;
  /** Receipts and payments as the report states them from the bank lines directly (not from the buckets). */
  totalReceipts: number;
  totalPayments: number;
}): string[] {
  const out: string[] = [];
  const inr = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
  const sums = { in: 0, out: 0 };
  for (const t of input.matched) {
    const b = input.bucketOf.get(t.id);
    if (!b) { out.push(`A matched line (${inr(paise(t.amount))}) was not put in any MIS bucket.`); continue; }
    // Direction rules that follow from what the words mean: income is money in, an expense is money out.
    if (b === "revenue" && t.direction !== "in") out.push(`A payment of ${inr(paise(t.amount))} was counted as Receipts.`);
    if (b === "expense" && t.direction !== "out") out.push(`A receipt of ${inr(paise(t.amount))} was counted as Expenses.`);
    if ((b === "other_income" || b === "unidentified") && t.direction !== "in") out.push(`A payment of ${inr(paise(t.amount))} was counted as income.`);
    sums[t.direction] += paise(t.amount);
  }
  // Every rupee in and out is in exactly one bucket, so the buckets add back to the bank's own movement.
  const bucketIn = input.matched.filter((t) => t.direction === "in" && input.bucketOf.has(t.id)).reduce((n, t) => n + paise(t.amount), 0);
  const bucketOut = input.matched.filter((t) => t.direction === "out" && input.bucketOf.has(t.id)).reduce((n, t) => n + paise(t.amount), 0);
  if (bucketIn !== paise(input.totalReceipts)) out.push(`Receipts by bucket (${inr(bucketIn)}) do not add up to the bank's receipts (${inr(paise(input.totalReceipts))}).`);
  if (bucketOut !== paise(input.totalPayments)) out.push(`Payments by bucket (${inr(bucketOut)}) do not add up to the bank's payments (${inr(paise(input.totalPayments))}).`);
  return out;
}
