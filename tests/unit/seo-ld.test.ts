import { describe, expect, it } from "vitest";
import { articleLd, cleanImageUrl, isPersonName, organizationLd, softwareLd } from "@/lib/seo";

describe("structured data", () => {
  it("the organization carries the legal name, CIN and profiles", () => {
    const o = organizationLd() as Record<string, any>;
    expect(o["@id"]).toBe("https://www.fynhelp.com/#organization");
    expect(o.legalName).toBe("FIVENTO AI PRIVATE LIMITED");
    expect(o.identifier).toEqual({ "@type": "PropertyValue", propertyID: "CIN", value: "U62013AP2026PTC126138" });
    expect(o.sameAs).toHaveLength(3);
    expect(o.address.addressLocality).toBe("Bengaluru");
  });
  it("a byline that is the company is an Organization, a real name is a Person", () => {
    const base = { title: "T", description: "D", path: "/blog/x" };
    expect((articleLd({ ...base, authorName: "FynHelp Team" }) as any).author["@type"]).toBe("Organization");
    expect((articleLd({ ...base, authorName: null }) as any).author["@type"]).toBe("Organization");
    const person = articleLd({ ...base, authorName: "A. Sharma", authorJobTitle: "Chartered Accountant", authorUrl: "https://www.fynhelp.com/about" }) as any;
    expect(person.author).toMatchObject({ "@type": "Person", name: "A. Sharma", jobTitle: "Chartered Accountant" });
    expect(isPersonName("FynHelp")).toBe(false);
    expect(isPersonName("Priya Rao")).toBe(true);
  });
  it("reviewedBy appears only when a reviewer is supplied", () => {
    const base = { title: "T", description: "D", path: "/blog/x" };
    expect(articleLd(base)).not.toHaveProperty("reviewedBy");
    expect((articleLd({ ...base, reviewedBy: { name: "CA Rao" } }) as any).reviewedBy.name).toBe("CA Rao");
  });
  it("an image address with a tab or space in it is repaired, and a broken one falls back", () => {
    expect(cleanImageUrl("https://www.fynhelp.com/\t automated-bank-reconciliation.png")).toBe("https://www.fynhelp.com/automated-bank-reconciliation.png");
    expect(cleanImageUrl("   ")).toBe("/og/default.png");
    expect(cleanImageUrl("javascript:alert(1)")).toBe("/og/default.png");
    expect(cleanImageUrl("/blog/cover.png")).toBe("/blog/cover.png");
    expect((articleLd({ title: "T", description: "D", path: "/blog/x", image: "https://www.fynhelp.com/\t a.png" }) as any).image[0]).toBe("https://www.fynhelp.com/a.png");
  });
  it("the feature list names GST reconciliation", () => {
    expect(JSON.stringify(softwareLd())).toMatch(/GSTR-2B against purchase register/);
  });
});
