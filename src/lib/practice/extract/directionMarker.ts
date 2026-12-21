/**
 * An amount that ends its line with CR or DR ("9,87,500.00 CR") says which way it went: CR is a credit to the account, money in
 * (on a credit card, a payment received), DR a debit, money out. The marker belongs to that amount only when the number just before it
 * is the line's amount; a "Cr" after a running balance is the balance's own marker and says nothing about the line.
 * Used to correct a line the AI read the wrong way round (D-065: a card payment received was read as money out).
 */
export function markerDirection(rawText: string | null | undefined, amount: number | null | undefined): "in" | "out" | null {
  if (!rawText || !amount) return null;
  const m = /(\d[\d,]*(?:\.\d{1,2})?)\s*(CR|DR)\.?\s*$/i.exec(rawText.trim());
  if (!m) return null;
  const n = Number(m[1]!.replace(/,/g, ""));
  if (!Number.isFinite(n) || Math.abs(n - Math.abs(amount)) > 0.005) return null;
  return m[2]!.toUpperCase() === "CR" ? "in" : "out";
}
