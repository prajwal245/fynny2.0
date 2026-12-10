// @vitest-environment node
/**
 * The release gate. `REGRESSION_PACK_DIR=/path/to/clients RELEASE_GATE=1 npx vitest run tests/regression`
 * Without RELEASE_GATE the pack is skipped when the folder is absent; with it, an absent pack FAILS the run, so a release cannot go out untested.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { compare, invariants, observe, packClients, parseExpected } from "./harness";

vi.mock("@/lib/practice/orchestrator.server", () => ({
  startRun: async () => "run1", finishRun: async () => undefined, afterExtraction: async () => ({ pipeline: [] }),
  afterRecon: async () => false, loadMemories: async () => [], markMemoriesApplied: async () => undefined, teachFromReview: async () => undefined,
}));
vi.mock("@/lib/practice/llm.server", () => ({ practiceLlm: () => null, withinAiCap: async () => false }));
vi.mock("@/lib/practice/ocr.server", () => ({ practiceOcr: () => null }));

const ROOT = process.env["REGRESSION_PACK_DIR"] ?? "";
const GATE = process.env["RELEASE_GATE"] === "1";
const clients = packClients(ROOT);

describe("release gate: the pack exists", () => {
  it.runIf(GATE)("a release is not allowed without the real-file pack", () => {
    expect(clients.length, "Set REGRESSION_PACK_DIR to the folder of client folders, each with its files and the CA-signed expected.csv").toBeGreaterThan(0);
  });
});

describe.skipIf(!clients.length)("regression pack: real files against figures the CA signed", { timeout: 900_000 }, () => {
  for (const c of clients) {
    it(c, async () => {
      const expects = parseExpected(readFileSync(`${ROOT}/${c}/expected.csv`, "utf8"));
      expect(expects.length, `${c}/expected.csv has no figures`).toBeGreaterThan(0);
      const obs = await observe(`${ROOT}/${c}`, expects);
      const problems = [...compare(expects, obs), ...invariants(expects, obs)];
      if (problems.length) console.log(`REGRESSION ${c}:\n  - ${problems.join("\n  - ")}`);
      expect(problems).toEqual([]);
    });
  }
});
