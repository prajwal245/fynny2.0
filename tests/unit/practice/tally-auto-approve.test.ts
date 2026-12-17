import { describe, expect, it } from "vitest";
import { AUTO_DEFAULT_CAP_INR, AUTO_OFF, autoApproveVerdict, normaliseAutoSettings, type AutoSettings } from "@/lib/practice/tallyAutoApprove";

const on: AutoSettings = { on: true, capInr: 5000, undoMinutes: 30 };
const ledgers = ["Bank Charges", "Interest Received", "Rent"];
const v = (o: Partial<Parameters<typeof autoApproveVerdict>[0]> = {}) =>
  autoApproveVerdict({ settings: on, line: { direction: "out", amount: 118 }, rule: { ledger: "Bank Charges", taught: 3 }, tallyLedgers: ledgers, ...o });

describe("auto-approve rule", () => {
  it("approves a repeat charge approved three times to the same ledger within the cap", () => {
    const r = v();
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.ledger).toBe("Bank Charges");
  });
  it("is off by default and when the firm has not turned it on", () => {
    expect(v({ settings: AUTO_OFF }).ok).toBe(false);
    expect(normaliseAutoSettings(null).on).toBe(false);
    expect(normaliseAutoSettings({}).on).toBe(false);
  });
  it("never approves a first or second occurrence", () => {
    expect(v({ rule: { ledger: "Bank Charges", taught: 2 } }).ok).toBe(false);
    expect(v({ rule: null }).ok).toBe(false);
  });
  it("never approves when people have also chosen a different ledger", () => {
    expect(v({ rule: { ledger: "Bank Charges", taught: 5, other: { ledger: "Rent", taught: 1 } } }).ok).toBe(false);
  });
  it("respects the cap exactly", () => {
    expect(v({ line: { direction: "out", amount: 5000 } }).ok).toBe(true);
    expect(v({ line: { direction: "out", amount: 5000.01 } }).ok).toBe(false);
  });
  it("rejects a zero or negative amount", () => {
    expect(v({ line: { direction: "out", amount: 0 } }).ok).toBe(false);
    expect(v({ line: { direction: "in", amount: -5 } }).ok).toBe(false);
  });
  it("needs the ledger to still exist in Tally, and uses Tally's spelling", () => {
    expect(v({ tallyLedgers: ["Rent"] }).ok).toBe(false);
    const r = v({ rule: { ledger: "bank charges", taught: 3 } });
    expect(r.ok && r.ledger).toBe("Bank Charges");
  });
  it("clamps stored settings into the allowed range", () => {
    expect(normaliseAutoSettings({ enabled: true, cap_inr: 9_999_999, undo_minutes: 1 })).toEqual({ on: true, capInr: 100000, undoMinutes: 10 });
    expect(normaliseAutoSettings({ enabled: "yes", cap_inr: "x" }).on).toBe(false);
    expect(normaliseAutoSettings({ enabled: true, cap_inr: "x" }).capInr).toBe(AUTO_DEFAULT_CAP_INR);
  });
});
