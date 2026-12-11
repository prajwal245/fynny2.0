/**
 * What a firm is shown while a feature is still being proved on real clients.
 * Bank reconciliation is released only after it passes the release gate (`npm run release:gate`: real files against figures a CA signed, then
 * three fresh clients per round with two clean rounds in a row). Until then:
 *   "preview" (default)  the Recon tab stays, with a plain note that it is not yet verified, so no one signs off on it unawares
 *   "off"                the Recon tab is hidden
 *   "on"                 released, no note
 * Set VITE_BANK_RECON_RELEASED to on / preview / off.
 */
export type ReleaseState = "on" | "preview" | "off";

export function bankReconState(raw: string | undefined = (import.meta as { env?: Record<string, string | undefined> }).env?.["VITE_BANK_RECON_RELEASED"]): ReleaseState {
  const v = (raw ?? "").trim().toLowerCase();
  return v === "on" || v === "off" ? v : "preview";
}

export const BANK_RECON_NOTE = "Bank reconciliation is in preview. It is still being checked against real client files, so treat every match and every \"left\" count as a draft and tick it against the bank statement yourself before you rely on it.";
