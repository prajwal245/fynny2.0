import { describe, expect, it } from "vitest";
import { markerDirection } from "@/lib/practice/extract/directionMarker";

describe("CR and DR printed after an amount decide its direction (D-065)", () => {
  it("a credit card payment received is money in", () => {
    expect(markerDirection("02/04/2025 11018395461 Autodebit Payment Recd. 0 9,87,500.00 CR", 987500)).toBe("in");
  });
  it("DR is money out", () => expect(markerDirection("05/04/2025 AMAZON PAY 1,250.50 DR", 1250.5)).toBe("out"));
  it("lower case and a trailing full stop", () => expect(markerDirection("x 500.00 Cr.", 500)).toBe("in"));
  it("a Cr that follows a running balance says nothing about the line", () => {
    expect(markerDirection("08-07-2025 UPI PAYMENT 3,300.00 1,25,000.00 Cr", 3300)).toBeNull();
  });
  it("no marker, no answer", () => {
    expect(markerDirection("08-07-2025 UPI PAYMENT 3,300.00", 3300)).toBeNull();
    expect(markerDirection(null, 5)).toBeNull();
    expect(markerDirection("5.00 CR", 0)).toBeNull();
  });
});
