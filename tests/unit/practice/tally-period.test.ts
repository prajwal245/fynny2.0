import { describe, expect, it } from "vitest";
import { checkPostingDate, fyEndOf, indianFyStart, overrideReasonProblem, sameCompany } from "@/lib/practice/tallyPeriod";

const FY = { fyStart: "2026-04-01", source: "tally" as const, booksFrom: "2024-04-01" };

describe("which period an entry may go into", () => {
  it("allows a date inside the financial year", () => {
    expect(checkPostingDate({ date: "2026-11-19", period: FY })).toEqual({ ok: true, fyStart: "2026-04-01", fyEnd: "2027-03-31", month: "2026-11" });
    expect(checkPostingDate({ date: "2026-04-01", period: FY }).ok).toBe(true);
    expect(checkPostingDate({ date: "2027-03-31", period: FY }).ok).toBe(true);
  });

  it("refuses the day before the year starts and the day after it ends, and says which year", () => {
    const before = checkPostingDate({ date: "2026-03-31", period: FY });
    const after = checkPostingDate({ date: "2027-04-01", period: FY });
    expect(before).toMatchObject({ ok: false, code: "outside_year", overridable: false });
    expect(after).toMatchObject({ ok: false, code: "outside_year" });
    if (!before.ok) expect(before.message).toMatch(/01-04-2026 to 31-03-2027/);
  });

  it("refuses a date before the company's books begin", () => {
    const r = checkPostingDate({ date: "2024-03-31", period: { fyStart: "2024-04-01", booksFrom: "2024-04-15" } });
    expect(r).toMatchObject({ ok: false, code: "before_books" });
    const early = checkPostingDate({ date: "2024-04-10", period: { fyStart: "2024-04-01", booksFrom: "2024-04-15" } });
    expect(early).toMatchObject({ ok: false, code: "before_books", overridable: false });
  });

  it("is unknown, and sends nothing, when the year was never read or confirmed", () => {
    for (const period of [null, undefined, { fyStart: null }, { fyStart: "not a date" }]) {
      const r = checkPostingDate({ date: "2026-11-19", period: period as never });
      expect(r).toMatchObject({ ok: false, code: "period_unknown", overridable: false });
      if (!r.ok) expect(r.message).toMatch(/connector to 1\.7\.0/);
    }
  });

  it("holds a signed-off month for a partner's reason, and nothing else is overridable", () => {
    const r = checkPostingDate({ date: "2026-09-12", period: FY, signedOffMonths: ["2026-09"] });
    expect(r).toMatchObject({ ok: false, code: "signed_off", overridable: true });
    expect(checkPostingDate({ date: "2026-10-12", period: FY, signedOffMonths: ["2026-09"] }).ok).toBe(true);
    // a signed-off month outside the year is still outside the year
    expect(checkPostingDate({ date: "2025-09-12", period: FY, signedOffMonths: ["2025-09"] })).toMatchObject({ code: "outside_year", overridable: false });
  });

  it("refuses an unusable date", () => {
    expect(checkPostingDate({ date: "19-11-2026", period: FY }).ok).toBe(false);
    expect(checkPostingDate({ date: "", period: FY }).ok).toBe(false);
  });

  it("works out the end of a twelve-month year and the Indian year of a date", () => {
    expect(fyEndOf("2026-04-01")).toBe("2027-03-31");
    expect(fyEndOf("2023-04-01")).toBe("2024-03-31");
    expect(indianFyStart("2026-03-31")).toBe("2025-04-01");
    expect(indianFyStart("2026-04-01")).toBe("2026-04-01");
  });

  it("uses a stated year end when Tally gives one", () => {
    expect(checkPostingDate({ date: "2027-05-01", period: { fyStart: "2026-04-01", fyEnd: "2027-06-30" } }).ok).toBe(true);
  });

  it("compares company names the way Tally does: spacing and case only", () => {
    expect(sameCompany("Sri  Venkata Traders ", "sri venkata traders")).toBe(true);
    expect(sameCompany("Sri Venkata Traders", "Sri Venkata Traders (2025-26)")).toBe(false);
  });

  it("wants a real reason for an override", () => {
    expect(overrideReasonProblem("")).toMatch(/at least ten/);
    expect(overrideReasonProblem("too short")).toMatch(/at least ten/);
    expect(overrideReasonProblem("..........")).toMatch(/in words/);
    expect(overrideReasonProblem("aaaaaaaaaaaa")).toMatch(/in words/);
    expect(overrideReasonProblem("Late bank charge found after sign-off, client agreed")).toBeNull();
    expect(overrideReasonProblem(undefined)).toMatch(/at least ten/);
  });
});
