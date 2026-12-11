/**
 * Writing to the books is OFF. The QC offering reads and reviews books that are already prepared; it does not post entries to Tally or
 * Zoho Books. The switch below is read on the server for every write path, so no screen, connector call or stale browser can turn it on.
 * Turning it on is a deployment decision (PRACTICE_TALLY_POSTING=on), not a setting a firm can change.
 */
/**
 * Two ways to turn it on, both a deployment decision:
 *  - PRACTICE_TALLY_POSTING=on                    every firm on this deployment
 *  - PRACTICE_TALLY_POSTING_FIRMS=<firm id>,<id>  only the firms listed (a firm is switched on one at a time, without opening it to the rest)
 * With a firm id, either one allows it. Without one, only the first does, so a path that forgot to pass the firm stays off rather than open.
 */
export const tallyPostingEnabled = (firmId?: string | null): boolean => {
  if (process.env["PRACTICE_TALLY_POSTING"] === "on") return true;
  if (!firmId) return false;
  const listed = (process.env["PRACTICE_TALLY_POSTING_FIRMS"] ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  return listed.includes(firmId.toLowerCase());
};

export const POSTING_OFF_MESSAGE = "Posting to Tally is switched off. FynHelp reads and reviews your books; it does not write entries to them.";
