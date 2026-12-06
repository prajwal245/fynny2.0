/**
 * A purchase invoice, read and then PROVED. Pure code.
 *
 *   read:   the printed text of a PDF is parsed by label (invoice number, date, supplier GSTIN, taxable value, tax split, total). A scan or photo
 *           is read by the AI into the same shape. Either way the reader only reports what is PRINTED: a field it cannot see is null, never worked out.
 *   proof:  code checks the arithmetic (taxable + tax = total), the GSTIN shape and check character, that the tax split fits the states, that the rate
 *           is a GST slab, that the date and number are valid. An invoice that fails any check goes to a person, with the reason, and is never trusted.
 */
import { gstinProblem, validGstin } from "../india";
import { isoDate, money, type GstInvoice } from "../gst/invoices";

export interface InvoiceRead {
  supplierName: string | null;
  supplierGstin: string | null;
  buyerGstin: string | null;
  invoiceNo: string | null;
  /** ISO date. */
  date: string | null;
  /** Two-digit state code of the place of supply. */
  pos: string | null;
  taxable: number | null;
  cgst: number | null;
  sgst: number | null;
  igst: number | null;
  cess: number | null;
  total: number | null;
  hsn: string | null;
  source: "text" | "ai";
}

export interface InvoiceCheck { id: string; label: string; ok: boolean; detail: string }
export interface InvoiceProof { checks: InvoiceCheck[]; ok: boolean; reasons: string[] }

const GSTIN = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g;
const NUM = String.raw`([\d,]*\d(?:\.\d{1,2})?)`;
const CUR = String.raw`[:\-]?\s*(?:₹|rs\.?|inr)?\s*`;
const clean = (t: string) => t.replace(/[  ]/g, " ").replace(/[ \t]+/g, " ");
const amt = (s: string | undefined | null) => (s == null ? null : money(s));

const first = (t: string, re: RegExp): string | null => re.exec(t)?.[1]?.trim() ?? null;

/** All amounts that follow a label on the same line, in order. */
function labelled(t: string, label: RegExp): number[] {
  const out: number[] = [];
  for (const line of t.split("\n")) {
    const m = new RegExp("(?:" + label.source + ")" + String.raw`\s*(?:@?\s*\d+(?:\.\d+)?\s*%)?\s*` + CUR + NUM, "i").exec(line);
    if (m) { const v = amt(m[m.length - 1]); if (v != null) out.push(v); }
  }
  return out;
}

export function parseInvoiceText(textIn: string): InvoiceRead {
  const text = clean(textIn);
  const gstins = [...new Set(text.toUpperCase().match(GSTIN) ?? [])];
  const upper = text.toUpperCase();
  // The buyer's GSTIN follows a word like "Bill to" or "Buyer"; the supplier's is the other one (or the first).
  let buyer: string | null = null;
  const bm = /(BILL(?:ED)?\s*TO|BUYER|RECIPIENT|CUSTOMER|CONSIGNEE|SHIP\s*TO)[\s\S]{0,160}?(\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z])/.exec(upper);
  if (bm && gstins.length > 1) buyer = bm[2]!;
  const sm = /(?:SUPPLIER|SOLD\s*BY|FROM|SELLER)?[\s\S]{0,0}GSTIN\s*(?:\/UIN)?\s*[:\-]?\s*(\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z])/.exec(upper);
  const supplier = gstins.find((g) => g !== buyer) ?? (sm ? sm[1]! : null);

  const no = first(text, /(?:tax\s*)?invoice\s*(?:no\.?|number|#)\s*[:\-]?\s*([A-Z0-9][A-Z0-9/\-]{0,24})/i) ?? first(text, /\bbill\s*(?:no\.?|number)\s*[:\-]?\s*([A-Z0-9][A-Z0-9/\-]{0,24})/i);
  const dateRaw = first(text, /(?:invoice\s*)?date\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\.?,?\s+\d{4})/i);
  const posRaw = first(text, /place\s*of\s*supply\s*[:\-]?\s*[^\n\d]*?(\d{2})\b/i);

  const taxable = labelled(text, /(?:total\s*)?taxable\s*(?:value|amount)?/)[0] ?? null;
  const cgst = labelled(text, /\bcgst\b/);
  const sgst = labelled(text, /\bsgst\b|\butgst\b/);
  const igst = labelled(text, /\bigst\b/);
  const cess = labelled(text, /\bcess\b/);
  const totals = [...labelled(text, /grand\s*total/), ...labelled(text, /invoice\s*(?:total|value|amount)/), ...labelled(text, /total\s*(?:invoice\s*)?(?:value|amount)/), ...labelled(text, /amount\s*payable/)];
  const plainTotal = labelled(text, /\btotal\b/);
  const total = totals.length ? totals[totals.length - 1]! : plainTotal.length ? Math.max(...plainTotal) : null;
  const nameLine = text.split("\n").map((l) => l.trim()).find((l) => /(pvt|private|limited|ltd|llp|traders|suppliers|agencies|machinery|builders|packers|enterprises|industries|stores|works)\b/i.test(l) && !/bill\s*to|buyer/i.test(l));

  return {
    supplierName: nameLine ? nameLine.replace(/\s*(GSTIN|Tax Invoice).*$/i, "").slice(0, 120) || null : null,
    supplierGstin: supplier, buyerGstin: buyer, invoiceNo: no, date: dateRaw ? isoDate(dateRaw) : null, pos: posRaw,
    taxable, cgst: cgst.length ? cgst[0]! : null, sgst: sgst.length ? sgst[0]! : null, igst: igst.length ? igst[0]! : null, cess: cess.length ? cess[0]! : null,
    total, hsn: first(text, /\bhsn(?:\/sac)?\s*[:\-]?\s*(\d{4,8})\b/i), source: "text",
  };
}

/** Whether the printed text gave the fields a proof needs; when it did not, the AI is asked (if it is on) and the proof still decides. */
export const hasCore = (r: InvoiceRead) => Boolean(r.invoiceNo && r.taxable != null && r.total != null && r.supplierGstin);

/* ── the AI reader (scan or photo) ─────────────────────── */

export const INVOICE_SYSTEM_PROMPT = `You read ONE Indian GST tax invoice from an image or scan and copy what is PRINTED on it.
Return STRICT JSON: {"supplier_name":string|null,"supplier_gstin":string|null,"buyer_gstin":string|null,"invoice_no":string|null,"date":"YYYY-MM-DD"|null,"place_of_supply_code":string|null,"taxable_value":number|null,"cgst":number|null,"sgst":number|null,"igst":number|null,"cess":number|null,"invoice_total":number|null,"hsn":string|null}
Rules: copy only what is printed. If a figure is not printed or is not legible, use null. Never add, subtract, round or work a figure out. Amounts are plain numbers in rupees with no commas. The supplier is who issued the invoice; the buyer is who it is billed to.`;

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const numOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" ? money(v) : null);

/** Turns the AI's answer into an InvoiceRead. A value of the wrong type becomes null: it cannot smuggle a wrong shape into the proof. */
export function coerceInvoiceRead(data: unknown): InvoiceRead {
  const d = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const g = (v: unknown) => { const s = str(v)?.toUpperCase().replace(/\s+/g, "") ?? null; return s && /^[0-9A-Z]{15}$/.test(s) ? s : s ? s : null; };
  const date = str(d["date"]);
  return {
    supplierName: str(d["supplier_name"]), supplierGstin: g(d["supplier_gstin"]), buyerGstin: g(d["buyer_gstin"]), invoiceNo: str(d["invoice_no"]),
    date: date ? isoDate(date) : null, pos: str(d["place_of_supply_code"])?.replace(/\D/g, "").slice(0, 2) || null,
    taxable: numOrNull(d["taxable_value"]), cgst: numOrNull(d["cgst"]), sgst: numOrNull(d["sgst"]), igst: numOrNull(d["igst"]), cess: numOrNull(d["cess"]),
    total: numOrNull(d["invoice_total"]), hsn: str(d["hsn"]), source: "ai",
  };
}

/* ── the proof ─────────────────────────────────────────── */

const r2 = (n: number) => Math.round(n * 100) / 100;
const inr = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const SLABS = [0, 0.25, 1.5, 3, 5, 12, 18, 28];

export function proveInvoice(r: InvoiceRead, ctx: { ownGstin?: string | null; today?: string } = {}): InvoiceProof {
  const checks: InvoiceCheck[] = [];
  const add = (id: string, label: string, ok: boolean, detail: string) => checks.push({ id, label, ok, detail });
  const missing = ([["invoice number", r.invoiceNo], ["date", r.date], ["supplier GSTIN", r.supplierGstin], ["taxable value", r.taxable], ["invoice total", r.total]] as const).filter(([, v]) => v == null || v === "").map(([k]) => k);
  add("complete", "Everything needed is printed and was read", missing.length === 0, missing.length ? `Not found on the invoice: ${missing.join(", ")}.` : "Number, date, GSTIN, taxable value and total were all read.");

  if (r.supplierGstin) {
    const p = gstinProblem(r.supplierGstin);
    add("gstin", "Supplier GSTIN is valid", p === null, p ?? "The GSTIN has the right shape and its check character matches.");
  }
  if (r.buyerGstin && ctx.ownGstin) {
    const same = r.buyerGstin.toUpperCase() === ctx.ownGstin.toUpperCase();
    add("buyer", "Billed to this client's GSTIN", same, same ? "The buyer GSTIN is the client's." : `The invoice is billed to ${r.buyerGstin}, not ${ctx.ownGstin}. The credit may not be this client's.`);
  }
  const tax = r2((r.cgst ?? 0) + (r.sgst ?? 0) + (r.igst ?? 0) + (r.cess ?? 0));
  if (r.taxable != null && r.total != null) {
    const sum = r2(r.taxable + tax);
    const off = r2(Math.abs(sum - r.total));
    // A rupee of round-off is normal on an invoice; more than that is not.
    add("arithmetic", "Taxable value plus tax equals the total", off <= 1, off <= 1 ? `${inr(r.taxable)} + ${inr(tax)} = ${inr(sum)}${off ? ` (${inr(off)} round-off)` : ""}.` : `${inr(r.taxable)} + ${inr(tax)} = ${inr(sum)}, but the invoice says ${inr(r.total)}: ${inr(off)} apart.`);
  }
  const sup = r.supplierGstin?.slice(0, 2), pos = r.pos ?? null;
  const intra = r.cgst != null || r.sgst != null, inter = (r.igst ?? 0) > 0;
  if (intra && inter) add("split", "Tax split fits one kind of supply", false, "The invoice shows CGST/SGST and IGST together. A supply is either within the state or between states, not both.");
  else if (sup && pos) {
    const same = sup === pos;
    const ok = same ? !inter && Math.abs((r.cgst ?? 0) - (r.sgst ?? 0)) < 0.01 : !intra || ((r.cgst ?? 0) === 0 && (r.sgst ?? 0) === 0);
    add("split", "Tax split fits the states", ok, ok ? (same ? "Supplier and place of supply are in the same state: CGST and SGST are equal." : "Supply is between states: IGST.") : same ? "Supplier and place of supply are in the same state, so the tax should be equal CGST and SGST, not IGST." : "Supplier and place of supply are in different states, so the tax should be IGST, not CGST and SGST.");
  } else if (r.cgst != null && r.sgst != null) {
    const ok = Math.abs(r.cgst - r.sgst) < 0.01;
    add("split", "CGST and SGST are equal", ok, ok ? "CGST equals SGST." : `CGST ${inr(r.cgst)} and SGST ${inr(r.sgst)} differ.`);
  }
  if (r.taxable && r.taxable > 0 && tax - (r.cess ?? 0) >= 0) {
    const rate = ((tax - (r.cess ?? 0)) / r.taxable) * 100;
    const slab = SLABS.find((s) => Math.abs(s - rate) <= 0.15);
    add("rate", "The tax is at a GST rate", slab !== undefined, slab !== undefined ? `${rate.toFixed(1)}% of the taxable value, which is the ${slab}% slab.` : `${rate.toFixed(2)}% of the taxable value is not a GST slab (${SLABS.filter((s) => s).join(", ")}). Mixed rates on one invoice need a person.`);
  }
  if (r.invoiceNo) {
    const ok = r.invoiceNo.length <= 16 && /^[A-Za-z0-9/\-]+$/.test(r.invoiceNo);
    add("number", "Invoice number is in the allowed form", ok, ok ? "Up to 16 characters, letters, digits, / and - only." : "A GST invoice number is at most 16 characters, with only letters, digits, / and -.");
  }
  if (r.date) {
    const today = ctx.today ?? new Date().toISOString().slice(0, 10);
    const ok = r.date <= today;
    add("date", "Invoice date is real and not in the future", ok, ok ? "The date reads and is not in the future." : "The invoice date is after today.");
  }
  const reasons = checks.filter((c) => !c.ok).map((c) => `${c.label}: ${c.detail}`);
  return { checks, ok: reasons.length === 0, reasons };
}

/** The register line for a proved or flagged invoice, in the shape the GSTR-2B reconciliation reads. */
export function toGstInvoice(r: InvoiceRead, row = 0): GstInvoice {
  return {
    gstin: r.supplierGstin ?? "", party: r.supplierName ?? "", no: r.invoiceNo ?? "", date: r.date, pos: r.pos ?? "",
    taxable: r.taxable ?? 0, igst: r.igst ?? 0, cgst: r.cgst ?? 0, sgst: r.sgst ?? 0, cess: r.cess ?? 0, total: r.total, rate: null,
    hsn: r.hsn ?? "", irn: "", reverseCharge: false, itc: null, docType: "invoice", filedIn: null, row, lines: 1, repeats: 0,
  };
}

export { validGstin };
