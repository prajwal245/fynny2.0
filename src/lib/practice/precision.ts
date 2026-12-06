/**
 * Precision of the matches Recon makes on its own: of the ones a partner checked, how many were right.
 * Pure. A sample is drawn at random but reproducibly (the same seed gives the same sample), stratified by the stage that made the match so a rare
 * stage is not lost. The result always carries its sample size and a lower bound, because "100% right" of 26 is a smaller claim than of 2,600.
 */
export const SAMPLE_SIZE = 30;

export type Stage = string;
export interface Drawable { id: string; stage: Stage }

/** A small seeded generator (mulberry32). Not for security: only so a sample can be drawn again exactly. */
export function seeded(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = (h >>> 0) || 1;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * Up to `n` matches, spread over the stages in proportion to how many each made, with at least one from every stage that made any (while room remains).
 * When there are no more than `n` matches, all of them: a month this small is checked in full.
 */
export function drawSample<T extends Drawable>(matches: T[], seed: string, n = SAMPLE_SIZE): T[] {
  if (matches.length <= n) return [...matches];
  const rand = seeded(seed);
  const byStage = new Map<Stage, T[]>();
  for (const m of matches) (byStage.get(m.stage) ?? byStage.set(m.stage, []).get(m.stage)!).push(m);
  const stages = [...byStage.keys()].sort();
  // Proportional shares, floor of one each, then hand out what is left to the largest remainders.
  const share = new Map<Stage, number>();
  let used = 0;
  for (const s of stages) { const k = Math.max(1, Math.floor((byStage.get(s)!.length / matches.length) * n)); share.set(s, Math.min(k, byStage.get(s)!.length)); used += share.get(s)!; }
  const order = stages.map((s) => ({ s, r: (byStage.get(s)!.length / matches.length) * n - Math.floor((byStage.get(s)!.length / matches.length) * n) })).sort((a, b) => b.r - a.r || (a.s < b.s ? -1 : 1));
  for (let i = 0; used < n && order.length; i = (i + 1) % order.length) {
    const s = order[i]!.s;
    if (share.get(s)! < byStage.get(s)!.length) { share.set(s, share.get(s)! + 1); used++; }
    if (order.every((o) => share.get(o.s)! >= byStage.get(o.s)!.length)) break;
  }
  while (used > n) { const s = [...share].sort((a, b) => b[1] - a[1])[0]![0]; if (share.get(s)! <= 1) break; share.set(s, share.get(s)! - 1); used--; }
  const out: T[] = [];
  for (const s of stages) {
    const pool = [...byStage.get(s)!];
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pool[i], pool[j]] = [pool[j]!, pool[i]!]; }
    out.push(...pool.slice(0, share.get(s)!));
  }
  return out;
}

export interface Checked { stage: Stage; verdict: "right" | "wrong" | null }
export interface StagePrecision { stage: Stage; checked: number; right: number; wrong: number; pct: number | null; lower95: number | null }
export interface Precision { checked: number; pending: number; right: number; wrong: number; pct: number | null; lower95: number | null; byStage: StagePrecision[]; sentence: string }

/** Wilson lower bound of a proportion at 95%: the figure we can stand behind for the whole month given only this many checked. */
export function wilsonLower(right: number, n: number): number | null {
  if (n === 0) return null;
  const z = 1.96, p = right / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return Math.max(0, (c - m) / d);
}
const pct1 = (x: number) => Math.round(x * 1000) / 10;

export function precisionOf(rows: Checked[]): Precision {
  const done = rows.filter((r) => r.verdict);
  const right = done.filter((r) => r.verdict === "right").length;
  const stages = [...new Set(rows.map((r) => r.stage))].sort();
  const byStage = stages.map((stage) => {
    const d = done.filter((r) => r.stage === stage);
    const rt = d.filter((r) => r.verdict === "right").length;
    const lo = wilsonLower(rt, d.length);
    return { stage, checked: d.length, right: rt, wrong: d.length - rt, pct: d.length ? pct1(rt / d.length) : null, lower95: lo === null ? null : pct1(lo) };
  });
  const lo = wilsonLower(right, done.length);
  const p = done.length ? pct1(right / done.length) : null;
  const sentence = done.length === 0
    ? "No sample has been checked yet."
    : `${right} of ${done.length} checked matches were right (${p}%). With only ${done.length} checked, we can stand behind at least ${pct1(lo!)}% for the whole month. ${done.length - right ? `${done.length - right} wrong, taken back and sent to the Exception Queue.` : "None wrong."}`;
  return { checked: done.length, pending: rows.length - done.length, right, wrong: done.length - right, pct: p, lower95: lo === null ? null : pct1(lo), byStage, sentence };
}
