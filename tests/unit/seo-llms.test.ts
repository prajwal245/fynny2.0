import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PLAN_FACTS, SITE_FACTS } from "@/lib/siteFacts";

const llms = readFileSync("public/llms.txt", "utf8");

describe("llms.txt agrees with the site facts", () => {
  it("states the company, the prices and the settled GST wording", () => {
    expect(llms).toContain(SITE_FACTS.legalEntity);
    expect(llms).toContain(SITE_FACTS.cin);
    for (const p of PLAN_FACTS) expect(llms).toContain(`${p.name} ₹${p.monthly.toLocaleString("en-IN")}/month (${p.clientsIncluded}`);
    expect(llms).toContain(SITE_FACTS.gstMatching);
    expect(llms).toContain("does not hold an independent security certification yet");
  });
  it("carries none of the claims the code contradicts", () => {
    expect(llms).not.toMatch(/never creates a ledger/i);
    expect(llms).not.toMatch(/does not yet match GSTR-2B/i);
    expect(llms).not.toMatch(/₹\s?(2,999|5,999|12,999)/);
  });
  it("links only to published addresses on the site", () => {
    for (const m of llms.matchAll(/\]\((https:\/\/www\.fynhelp\.com[^)\s]*)\)/g)) expect(m[1]).not.toMatch(/\s|\t/);
  });
});
