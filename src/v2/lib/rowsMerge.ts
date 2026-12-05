/**
 * Merging lines that arrive in two steps: the month on screen first, the rest of the year after. Pure, so the order and the no-duplicates rule are tested.
 * Lines of one document stay in date order; lines with the same date came in one step and keep the order they had.
 */
export interface RowLike { id?: string; date: string }
export interface DocLike<R extends RowLike> { id: string; rows: R[]; txnCount?: number; rowsPartial?: boolean }

export function mergeRows<R extends RowLike, D extends DocLike<R>>(docs: D[], byDoc: Record<string, R[]>): D[] {
  return docs.map((d) => {
    const more = byDoc[d.id];
    if (!more?.length) return { ...d, rowsPartial: d.txnCount != null && d.rows.length < d.txnCount ? true : undefined };
    const seen = new Set(d.rows.map((r) => r.id).filter(Boolean) as string[]);
    const fresh = more.filter((r) => !r.id || !seen.has(r.id));
    const rows = [...d.rows, ...fresh].map((r, i) => ({ r, i })).sort((a, b) => (a.r.date < b.r.date ? -1 : a.r.date > b.r.date ? 1 : a.i - b.i)).map((x) => x.r);
    return { ...d, rows, rowsPartial: d.txnCount != null && rows.length < d.txnCount ? true : undefined };
  });
}

/** The first and last day of a month label such as "October 2026", or null. */
export function windowOfPeriod(label: string): { start: string; end: string } | null {
  const d = new Date(`1 ${label}`);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear(), m = d.getMonth();
  const pad = (n: number) => String(n).padStart(2, "0");
  return { start: `${y}-${pad(m + 1)}-01`, end: `${y}-${pad(m + 1)}-${pad(new Date(y, m + 1, 0).getDate())}` };
}
