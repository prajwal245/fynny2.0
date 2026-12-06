import { describe, expect, it } from "vitest";
import { drawSample, precisionOf, seeded, wilsonLower } from "@/lib/practice/precision";

const make = (stage: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${stage}${i}`, stage }));

describe("drawing the sample", () => {
  it("takes every match when there are no more than the sample size", () => {
    const all = make("exact", 26);
    expect(drawSample(all, "s").map((m) => m.id).sort()).toEqual(all.map((m) => m.id).sort());
  });
  it("draws exactly 30 from a larger month, at random but the same way for the same seed", () => {
    const all = [...make("exact", 700), ...make("fuzzy", 250), ...make("rules", 50)];
    const a = drawSample(all, "seed-1"), b = drawSample(all, "seed-1"), c = drawSample(all, "seed-2");
    expect(a).toHaveLength(30);
    expect(a.map((m) => m.id)).toEqual(b.map((m) => m.id));
    expect(a.map((m) => m.id)).not.toEqual(c.map((m) => m.id));
    expect(new Set(a.map((m) => m.id)).size).toBe(30); // no match twice
  });
  it("spreads over the stages in proportion, and never loses a rare one", () => {
    const all = [...make("exact", 940), ...make("fuzzy", 55), ...make("rules", 5)];
    const s = drawSample(all, "x");
    const by = (st: string) => s.filter((m) => m.stage === st).length;
    expect(by("rules")).toBeGreaterThanOrEqual(1);
    expect(by("fuzzy")).toBeGreaterThanOrEqual(1);
    expect(by("exact")).toBeGreaterThan(by("fuzzy"));
    expect(s).toHaveLength(30);
  });
  it("is the same generator for the same seed", () => {
    const r = seeded("a"), q = seeded("a");
    expect([r(), r(), r()]).toEqual([q(), q(), q()]);
  });
});

describe("precision, with its sample size", () => {
  it("is 100% of 26 with a stated lower bound, not 'perfect'", () => {
    const p = precisionOf(make("exact", 26).map((m) => ({ stage: m.stage, verdict: "right" as const })));
    expect(p).toMatchObject({ checked: 26, right: 26, wrong: 0, pct: 100 });
    expect(p.lower95).toBeCloseTo(87.1, 0); // Wilson lower bound for 26 of 26
    expect(p.sentence).toMatch(/26 of 26 checked matches were right \(100%\)/);
    expect(p.sentence).toMatch(/at least 8\d(\.\d)?%/);
  });
  it("counts a wrong pair, per stage and overall, and leaves unchecked ones out of the percentage", () => {
    const rows = [
      ...make("exact", 10).map((m) => ({ stage: m.stage, verdict: "right" as const })),
      { stage: "fuzzy", verdict: "wrong" as const }, { stage: "fuzzy", verdict: "right" as const }, { stage: "fuzzy", verdict: null },
    ];
    const p = precisionOf(rows);
    expect(p).toMatchObject({ checked: 12, pending: 1, right: 11, wrong: 1, pct: 91.7 });
    expect(p.byStage.find((s) => s.stage === "fuzzy")).toMatchObject({ checked: 2, right: 1, wrong: 1, pct: 50 });
    expect(p.byStage.find((s) => s.stage === "exact")).toMatchObject({ checked: 10, pct: 100 });
  });
  it("says nothing was checked rather than showing zero percent", () => {
    expect(precisionOf([{ stage: "exact", verdict: null }])).toMatchObject({ checked: 0, pct: null, lower95: null });
    expect(wilsonLower(0, 0)).toBeNull();
  });
});
