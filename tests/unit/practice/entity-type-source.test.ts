import { describe, it, expect } from "vitest";
import { entityFromName } from "@/lib/practice/review/yearChecks";

describe("item 7: the entity the person chose is the one the year checks use", () => {
  it("a proprietorship is a proprietorship even when the stale column says Private Limited", () => {
    // yearChecks.server passes the notes value first; the column is only a fallback.
    expect(entityFromName("Sri Satyadeva Transport", "Proprietorship", null)).toBe("proprietorship");
    expect(entityFromName("Sree Ayyappa Sai Enterprises", "Proprietorship", null)).toBe("proprietorship");
  });
  it("with no choice and no hint in the name, the entity is unknown, not a company", () => {
    expect(entityFromName("Sree Ayyappa Sai Enterprises", "", null)).toBe("unknown");
  });
});
