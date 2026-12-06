/**
 * The evidence pack as a PDF (A4 landscape). Plain, printable, no colour needed. Every page carries the client, the month and the hash,
 * so a loose page can be traced back. The built-in PDF font has no rupee sign, so amounts are written "Rs." and any character the font
 * cannot draw becomes "?" rather than a blank.
 */
import { jsPDF } from "jspdf";
import { DISPOSITION_LABEL, type EvidenceModel } from "./pack";

const clean = (s: string | null | undefined) =>
  String(s ?? "").replace(/₹\s*/g, "Rs. ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/…/g, "...").replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
const money = (n: number) => `Rs. ${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function evidencePdf(m: EvidenceModel, hash: string, madeAt: string): ArrayBuffer {
  const doc = new jsPDF({ unit: "pt", format: "a4", orientation: "landscape" });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const M = 36;
  let y = M + 14;
  const foot = () => {
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      doc.setPage(i);
      doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(110);
      doc.text(clean(`${m.client} | ${m.period.start} to ${m.period.end} | SHA-256 ${hash}`), M, H - 18);
      doc.text(`Page ${i} of ${n}`, W - M, H - 18, { align: "right" });
    }
  };
  const need = (h: number) => { if (y + h > H - 40) { doc.addPage(); y = M + 14; } };
  const h1 = (t: string) => { need(28); doc.setFont("helvetica", "bold"); doc.setFontSize(12); doc.setTextColor(26, 16, 8); doc.text(clean(t), M, y); y += 8; doc.setDrawColor(200); doc.line(M, y, W - M, y); y += 14; };
  const p = (t: string, o: { bold?: boolean; size?: number; color?: number } = {}) => {
    doc.setFont("helvetica", o.bold ? "bold" : "normal"); doc.setFontSize(o.size ?? 9); doc.setTextColor(o.color ?? 30);
    for (const ln of doc.splitTextToSize(clean(t), W - 2 * M) as string[]) { need(12); doc.text(ln, M, y); y += 12; }
  };
  const table = (cols: { label: string; w: number; right?: boolean }[], rows: string[][]) => {
    const total = cols.reduce((a, c) => a + c.w, 0), scale = (W - 2 * M) / total;
    const xs: number[] = []; let x = M; for (const c of cols) { xs.push(x); x += c.w * scale; }
    const head = () => {
      need(18); doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(60); doc.setFillColor(244, 237, 218);
      doc.rect(M, y - 9, W - 2 * M, 14, "F");
      cols.forEach((c, i) => doc.text(clean(c.label), c.right ? xs[i]! + c.w * scale - 3 : xs[i]! + 3, y, { align: c.right ? "right" : "left" }));
      y += 13;
    };
    head();
    doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(30);
    for (const r of rows) {
      const cells = r.map((v, i) => doc.splitTextToSize(clean(v), cols[i]!.w * scale - 6) as string[]);
      const lines = Math.min(4, Math.max(...cells.map((c) => c.length)));
      const rh = lines * 9 + 5;
      if (y + rh > H - 40) { doc.addPage(); y = M + 14; head(); doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(30); }
      cells.forEach((c, i) => c.slice(0, 4).forEach((ln, k) => doc.text(ln, cols[i]!.right ? xs[i]! + cols[i]!.w * scale - 3 : xs[i]! + 3, y + k * 9, { align: cols[i]!.right ? "right" : "left" })));
      y += rh; doc.setDrawColor(235); doc.line(M, y - 7, W - M, y - 7);
    }
    y += 8;
  };

  doc.setFont("helvetica", "bold"); doc.setFontSize(18); doc.setTextColor(26, 16, 8); doc.text("Evidence pack", M, y); y += 20;
  p(`${m.client}  |  ${m.period.start} to ${m.period.end}`, { bold: true, size: 11 });
  p(`Prepared for ${m.firm}. Made ${madeAt}.`, { color: 90 });
  p(`Content hash (SHA-256): ${hash}`, { size: 8, color: 90 });
  p("The hash covers every line, match, decision and step below, not the time it was made. If any of them changes later, a new pack will carry a different hash. It shows the pack was not altered after it was made; it does not prove the bank statements themselves are genuine.", { size: 8, color: 110 });
  y += 6;

  h1("1. Summary");
  const t = m.totals;
  p(`${t.bankLines} bank lines in the month: ${t.debits.count} debits (${money(t.debits.amount)}) and ${t.credits.count} credits (${money(t.credits.amount)}).`, { bold: true });
  p(t.allAccountedFor ? "Every bank line is accounted for: each is matched, set aside, or listed as a decision." : `NOT every bank line is accounted for: ${t.byDisposition.not_accounted} line(s) have no match, set-aside or exception. They are marked below.`, { bold: true, color: t.allAccountedFor ? 30 : 160 });
  table([{ label: "What happened to the line", w: 5 }, { label: "Lines", w: 1, right: true }], (Object.keys(t.byDisposition) as (keyof typeof t.byDisposition)[]).map((k) => [DISPOSITION_LABEL[k], String(t.byDisposition[k])]));
  if (m.notes.length) for (const n of m.notes) p(`Note: ${n}`, { size: 8, color: 110 });

  h1("2. Bank statements and what the bank itself prints");
  for (const s of m.statements) {
    const ps = t.perStatement.find((x) => x.statement === s.filename);
    p(`${s.filename}  (account ending ${s.accountTail ?? "?"})  -  ${s.result === "passed" ? "Passed" : s.result === "failed" ? (s.held ? "FAILED, held" : `Failed, accepted by ${s.acceptedBy ?? "a team member"}`) : "Not available"}`, { bold: true });
    if (ps) p(`Lines read add up to ${ps.debits.count} debits (${money(ps.debits.amount)}) and ${ps.credits.count} credits (${money(ps.credits.amount)}).`, { size: 8.5 });
    table([{ label: "Check", w: 3 }, { label: "Result", w: 1 }, { label: "Detail", w: 9 }], s.checks.map((c) => [c.label, c.ok === true ? "ok" : c.ok === false ? "DIFFERS" : "n/a", c.detail]));
  }
  if (!m.statements.length) p("No bank statement for this month was found.");

  h1("3. Every bank line");
  table(
    [{ label: "#", w: 0.6 }, { label: "Date", w: 1.4 }, { label: "Description", w: 5 }, { label: "Dr/Cr", w: 0.9 }, { label: "Amount", w: 1.7, right: true }, { label: "What happened", w: 1.6 }, { label: "Why (stage, reason, books entry)", w: 6 }],
    m.lines.map((l) => [String(l.n), l.date, l.description, l.direction === "Debit" ? "Dr" : "Cr", l.amount.toLocaleString("en-IN", { minimumFractionDigits: 2 }), DISPOSITION_LABEL[l.disposition], [l.stage && `${l.stage}${l.score != null ? ` ${l.score}` : ""}`, l.reason, l.bookEntries && `Books: ${l.bookEntries}`, l.decision && `Decision: ${l.decision}`, l.owner && `Owner: ${l.owner}`].filter(Boolean).join(". ")]),
  );

  h1("4. Set aside");
  if (m.setAsides.length) table([{ label: "Date", w: 1.4 }, { label: "Description", w: 6 }, { label: "Amount", w: 1.7, right: true }, { label: "Why it was set aside", w: 5 }], m.setAsides.map((s) => [s.date, s.description, s.amount.toLocaleString("en-IN", { minimumFractionDigits: 2 }), s.kind]));
  else p("Nothing was set aside.");

  h1("5. Exceptions: owner and history");
  if (!m.exceptions.length) p("No exceptions for this month.");
  for (const e of m.exceptions) {
    p(`${e.description ?? e.reason}${e.amount != null ? `  -  ${money(e.amount)}` : ""}  [${e.workStatus ?? e.status}]  Owner: ${e.owner ?? "not assigned"}${e.due ? `  Due: ${e.due}` : ""}`, { bold: true, size: 8.5 });
    if (e.remark) p(`Remark: ${e.remark}`, { size: 8 });
    if (e.note) p(`Decision note: ${e.note}`, { size: 8 });
    for (const v of e.events) p(`${v.at}  ${v.by}: ${v.type}${v.from || v.to ? ` (${v.from ?? ""} -> ${v.to ?? ""})` : ""}${v.note ? `  - ${v.note}` : ""}`, { size: 7.5, color: 80 });
  }

  h1("6. Approvals, close steps and sign-off");
  table([{ label: "Step", w: 5 }, { label: "Status", w: 1.4 }, { label: "Detail", w: 8 }], m.steps.map((s) => [s.label, s.status, [s.detail, s.by && `By ${s.by}`, s.at].filter(Boolean).join(". ")]));
  if (m.closeEvents.length) table([{ label: "When", w: 3 }, { label: "Who", w: 2 }, { label: "Step", w: 3 }, { label: "Action", w: 2 }, { label: "Note", w: 6 }], m.closeEvents.map((e) => [e.at, e.by, e.step, e.action, e.note ?? ""]));
  if (m.precision) p(`Partner's sample check of automatic matches: ${m.precision.checked} checked, ${m.precision.right} right, ${m.precision.wrong} wrong, ${m.precision.pending} not yet checked.`, { size: 8.5 });
  y += 6;
  p("FynHelp reads and checks; a person decides. Nothing in this pack was posted to Tally or any books without approval.", { size: 8, color: 110 });
  foot();
  return doc.output("arraybuffer");
}
