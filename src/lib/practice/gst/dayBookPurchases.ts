/**
 * The purchase register, built from the Day Book's purchase vouchers, for a client that has not uploaded one. The books side of the
 * GSTR-2B check must be the books, so it comes from the vouchers the accountant posted and not from any other invoice file on the client.
 *
 * Tax is read from ledger NAMES that carry a tax head, whatever the rate prefix ("9% Cgst Input", "3% Igst Purchases"). The Day Book has
 * the voucher number, not the supplier's invoice number, so the number here is the voucher number and matching rests on the supplier,
 * the date and the amounts. The result says so.
 */
import type { Voucher } from "../review/dayBook";
import type { GstInvoice, ReadInvoices } from "./invoices";

const r2 = (n: number) => Math.round(n * 100) / 100;
const TAX = /\b(cgst|sgst|utgst|igst|cess)\b|\b(c|s|i)gst\b/i;
const ROUND = /round(ing)?[\s-]*off/i;
const RCM = /\brcm\b|reverse\s*charge/i;

export function purchaseInvoicesFromVouchers(vouchers: Voucher[], gstinOf: (party: string) => string = () => ""): ReadInvoices {
  const invoices: GstInvoice[] = [];
  const skippedWhy: string[] = [];
  for (const v of vouchers) {
    const t = v.type.toLowerCase();
    const debitNote = /^debit note/.test(t);
    const purchase = /purchase|inward|import/.test(t) && !/order|return|debit note|credit note/.test(t);
    if (!purchase && !debitNote) continue;
    // Where the voucher has its own tax ledger ("Igst Input"), a ledger like "3% Igst Purchases" is the goods; where it has none, that ledger carries the tax.
    const namedAfterGoods = /purchase|expense|import|goods/i;
    const hasTaxLedger = v.legs.some((l) => TAX.test(l.ledger) && !namedAfterGoods.test(l.ledger));
    const tax = { igst: 0, cgst: 0, sgst: 0, cess: 0 };
    let rcm = false, round = 0;
    const others = v.legs.filter((l) => {
      if (ROUND.test(l.ledger)) { round += l.debit - l.credit; return false; }
      // "3% Igst Purchases" is the goods ledger of an interstate purchase, named after the tax that applies to it; it is not the tax.
      if (!TAX.test(l.ledger) || (namedAfterGoods.test(l.ledger) && hasTaxLedger)) return true;
      const a = Math.abs(l.debit - l.credit);
      if (RCM.test(l.ledger)) rcm = true;
      if (/igst/i.test(l.ledger)) tax.igst += a; else if (/cgst/i.test(l.ledger)) tax.cgst += a; else if (/sgst|utgst/i.test(l.ledger)) tax.sgst += a; else tax.cess += a;
      return false;
    });
    // The party is the leg on the other side from the purchase: a credit on a purchase, a debit on a debit note.
    const partyLegs = others.filter((l) => (purchase ? l.credit > l.debit : l.debit > l.credit));
    const party = [...partyLegs].sort((a, b) => Math.abs(b.credit - b.debit) - Math.abs(a.credit - a.debit))[0];
    if (!party) { skippedWhy.push(`${v.no} (no supplier leg)`); continue; }
    const goods = others.filter((l) => l !== party && (purchase ? l.debit > l.credit : l.credit > l.debit));
    const taxable = r2(goods.reduce((n, l) => n + Math.abs(l.debit - l.credit), 0));
    if (!taxable) { skippedWhy.push(`${v.no} (no taxable amount)`); continue; }
    const sign = debitNote ? -1 : 1;
    invoices.push({
      gstin: gstinOf(party.ledger), party: party.ledger, no: v.no, date: v.date, pos: "",
      taxable: r2(sign * taxable), igst: r2(sign * tax.igst), cgst: r2(sign * tax.cgst), sgst: r2(sign * tax.sgst), cess: r2(sign * tax.cess),
      total: null, rate: null, hsn: "", irn: "", reverseCharge: rcm, itc: null, docType: debitNote ? "debit_note" : "invoice",
      filedIn: null, bookedOn: v.date, row: v.row, lines: v.legs.length, repeats: 0, voucherNo: true,
    });
  }
  const notes = [`${invoices.length} purchase vouchers read from the Day Book. The numbers are Tally voucher numbers, so invoices are matched on the supplier, the date and the amounts.`];
  if (skippedWhy.length) notes.push(`${skippedWhy.length} purchase vouchers could not be read as an invoice: ${skippedWhy.slice(0, 8).join(", ")}${skippedWhy.length > 8 ? ", …" : ""}.`);
  return { invoices, period: null, ownGstin: null, notes };
}
