import { describe, expect, it } from "vitest";
import { PLAN_FACTS, SITE_FACTS, monthlyFor } from "@/lib/siteFacts";

describe("site facts", () => {
  it("match the plans the product bills by", () => {
    expect(PLAN_FACTS.map((p) => [p.name, p.monthly, p.clientsIncluded, p.extraClient])).toEqual([
      ["Essential", 1999, 10, 149],
      ["Firm", 4499, 30, 119],
      ["Scale", 9999, 75, 99],
    ]);
  });
  it("yearly billing is ten months for twelve", () => {
    for (const p of PLAN_FACTS) expect(p.annual).toBe(p.monthly * 10);
  });
  it("40 clients on Firm is the figure the blog posts quote", () => {
    expect(monthlyFor("Firm", 40)).toBe(5689);
    expect(monthlyFor("Nope", 40)).toBeNull();
  });
  it("carry the company details and the settled wording", () => {
    expect(SITE_FACTS.cin).toBe("U62013AP2026PTC126138");
    expect(SITE_FACTS.ledgerWriting).toMatch(/read-only by default/);
    expect(SITE_FACTS.ledgerWriting).toMatch(/one plain ledger/);
    expect(SITE_FACTS.ledgerWriting).not.toMatch(/never creates a ledger/);
    expect(SITE_FACTS.gstMatching).toMatch(/invoice by invoice/);
    expect(SITE_FACTS.registeredOfficeFullAddress).toBeNull();
  });
});
