/**
 * The firm's own rule for repeat entries, decided here and nowhere else. Pure, so every condition is tested.
 *
 * A partner turns the rule on for the firm. Then a bank line is approved for Tally without a person only when ALL of these hold:
 *   - people have chosen this same ledger for this same kind of line at least AUTO_MIN_TAUGHT times, and never a different one;
 *   - the amount is within the firm's cap (a repeat charge or interest, not a large payment);
 *   - the ledger still exists in the company's Tally;
 *   - it is not a Contra or a split (those are always a person's call).
 * Everything else about approval still applies: the period guard, the signed-off month, the duplicate and wrong-bank holds, and the page credits.
 * The entry then waits out an undo window before the connector may take it, and a partner can cancel it in that time.
 */
export const AUTO_MIN_TAUGHT = 3;
export const AUTO_DEFAULT_CAP_INR = 5000;
export const AUTO_MAX_CAP_INR = 100000;
export const AUTO_DEFAULT_UNDO_MINUTES = 30;
export const AUTO_MIN_UNDO_MINUTES = 10;
export const AUTO_MAX_UNDO_MINUTES = 240;
/** The most a single pass approves, so a bad rule cannot approve a whole statement at once. */
export const AUTO_MAX_PER_PASS = 25;

export interface AutoSettings {
  on: boolean;
  capInr: number;
  undoMinutes: number;
}

export const AUTO_OFF: AutoSettings = { on: false, capInr: AUTO_DEFAULT_CAP_INR, undoMinutes: AUTO_DEFAULT_UNDO_MINUTES };

const clamp = (n: unknown, lo: number, hi: number, dflt: number) => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : dflt;
};

/** Settings as stored, forced into the allowed range. A missing row is "off". */
export function normaliseAutoSettings(raw: { enabled?: unknown; cap_inr?: unknown; undo_minutes?: unknown } | null | undefined): AutoSettings {
  if (!raw) return AUTO_OFF;
  return {
    on: raw.enabled === true,
    capInr: clamp(raw.cap_inr, 1, AUTO_MAX_CAP_INR, AUTO_DEFAULT_CAP_INR),
    undoMinutes: clamp(raw.undo_minutes, AUTO_MIN_UNDO_MINUTES, AUTO_MAX_UNDO_MINUTES, AUTO_DEFAULT_UNDO_MINUTES),
  };
}

export interface AutoRule {
  ledger: string;
  /** How many times a person approved this ledger for this kind of line. */
  taught: number;
  /** A different ledger people have also chosen for it. Any value here means the rule is not settled. */
  other?: { ledger: string; taught: number } | null;
}

export type AutoVerdict = { ok: true; ledger: string; taught: number; why: string } | { ok: false; reason: string };

export function autoApproveVerdict(i: {
  settings: AutoSettings;
  line: { direction: "in" | "out"; amount: number };
  rule: AutoRule | null | undefined;
  tallyLedgers: string[];
}): AutoVerdict {
  const no = (reason: string): AutoVerdict => ({ ok: false, reason });
  if (!i.settings.on) return no("Auto-approve is off for this firm.");
  if (!i.rule || !i.rule.ledger) return no("No earlier approvals for this kind of line.");
  if (i.rule.other) return no("People have chosen more than one ledger for this kind of line.");
  if (i.rule.taught < AUTO_MIN_TAUGHT) return no(`Approved ${i.rule.taught} time${i.rule.taught === 1 ? "" : "s"}; needs ${AUTO_MIN_TAUGHT}.`);
  if (!(i.line.amount > 0)) return no("The amount is not a positive figure.");
  if (i.line.amount > i.settings.capInr) return no(`Above the firm's cap of ₹${i.settings.capInr.toLocaleString("en-IN")}.`);
  const exact = i.tallyLedgers.find((l) => l.trim().toLowerCase() === i.rule!.ledger.trim().toLowerCase());
  if (!exact) return no(`The ledger "${i.rule.ledger}" is not in this company's Tally.`);
  return {
    ok: true,
    ledger: exact,
    taught: i.rule.taught,
    why: `Approved ${i.rule.taught} times to "${exact}" before, and ₹${i.line.amount.toLocaleString("en-IN")} is within the ₹${i.settings.capInr.toLocaleString("en-IN")} cap.`,
  };
}
