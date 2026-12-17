import { describe, expect, it } from "vitest";
import { currentFy, fyOfDate, fyOfVouchers, workingFy } from "@/lib/practice/review/financialYear";

describe("the working financial year comes from the client's papers (D-035)", () => {
  it("April to March", () => {
    expect(fyOfDate("2025-04-01")).toBe("2025-26");
    expect(fyOfDate("2026-03-31")).toBe("2025-26");
    expect(fyOfDate("2026-04-01")).toBe("2026-27");
    expect(fyOfDate("2024-12-15")).toBe("2024-25");
    expect(fyOfDate("garbage")).toBeNull();
  });
  it("the 26AS year wins, then the Day Book, then today", () => {
    const v = [{ date: "2024-05-01" }, { date: "2024-06-01" }, { date: "2025-04-02" }];
    expect(workingFy({ as26Fy: "2023-24", vouchers: v })).toEqual({ fy: "2023-24", from: "26AS" });
    expect(workingFy({ vouchers: v })).toEqual({ fy: "2024-25", from: "Day Book" });
    expect(workingFy({ today: new Date("2027-01-10") })).toEqual({ fy: "2026-27", from: "today" });
  });
  it("a Day Book that spills a few days into the next year is still its own year", () => {
    const v = [...Array.from({ length: 50 }, () => ({ date: "2025-08-10" })), { date: "2026-04-01" }];
    expect(fyOfVouchers(v)).toBe("2025-26");
  });
  it("a client of FY 2024-25 does not get 2025-26", () => {
    expect(workingFy({ vouchers: [{ date: "2024-11-05" }] }).fy).toBe("2024-25");
    expect(currentFy(new Date("2026-12-16"))).toBe("2026-27");
  });
});
