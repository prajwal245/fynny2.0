/**
 * Pure parts of the Tally connection: the connector's token, which months to pull, and a
 * cheap check that a Day Book really contains vouchers. Tested without a database.
 */

export const TOKEN_PREFIX = "fyn_tc_";

/** A new connector secret: shown once, only its hash is stored. */
export function newConnectorToken(
  bytes: Uint8Array = crypto.getRandomValues(new Uint8Array(32)),
): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return (
    TOKEN_PREFIX +
    btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  );
}

export const looksLikeToken = (t: string | null | undefined): t is string =>
  /^fyn_tc_[A-Za-z0-9_-]{40,60}$/.test(t ?? "");

export async function hashToken(token: string): Promise<string> {
  const d = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)),
  );
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const bearerOf = (header: string | null | undefined): string | null => {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return m ? m[1] : null;
};

const shift = (month: string, d: number) => {
  const [y, m] = month.split("-").map(Number);
  const i = y * 12 + (m - 1) + d;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
};

/**
 * Months the connector should send. A company never synced gets the last few months so Recon
 * has something to work on at once; after that the current and previous month are refreshed
 * (late entries and back-dated vouchers land in the previous month).
 */
export function monthsToPull(
  lastSyncedAt: string | null,
  now: Date = new Date(),
  backfill = 3,
): string[] {
  const cur = now.toISOString().slice(0, 7);
  const back = lastSyncedAt ? 1 : Math.max(1, backfill);
  return Array.from({ length: back + 1 }, (_, i) => shift(cur, -(back - i)));
}

export const validMonth = (m: unknown): m is string =>
  typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);

/** Number of vouchers in a Tally export, without parsing the whole file. */
export function voucherCount(xml: string): number {
  return (xml.match(/<VOUCHER[\s>]/g) ?? []).length;
}

/** Clean company names from the connector: trimmed, unique, bounded. */
export function cleanCompanyNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const n = v.replace(/\s+/g, " ").trim();
    if (n && n.length <= 200) out.add(n);
    if (out.size >= 200) break;
  }
  return [...out];
}

/** "Online" while the connector has checked in recently. */
export const connectorOnline = (
  lastSeenAt: string | null | undefined,
  now: Date = new Date(),
  minutes = 15,
): boolean =>
  Boolean(lastSeenAt) &&
  now.getTime() - Date.parse(lastSeenAt!) < minutes * 60_000;

/** The distinct voucher dates (YYYYMMDD) in a Tally export. */
export function voucherDatesOf(xml: string): string[] {
  const out = new Set<string>();
  for (const m of xml.matchAll(
    /<VOUCHER\b[\s\S]*?<DATE>\s*(\d{8})\s*<\/DATE>/gi,
  ))
    out.add(m[1]);
  return [...out].sort();
}

/** Voucher dates (YYYYMMDD) that fall outside the month ("2026-01"): proof Tally answered for another period. */
export function datesOutsideMonth(xml: string, month: string): string[] {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const from = `${y}${String(m).padStart(2, "0")}01`;
  const to = `${y}${String(m).padStart(2, "0")}${String(last).padStart(2, "0")}`;
  return voucherDatesOf(xml).filter((d) => d < from || d > to);
}

/** True when a connector's version ("1.4.0") is at least `min`. An unknown or malformed version is older than anything. */
export function versionAtLeast(
  version: string | null | undefined,
  min: string,
): boolean {
  const parse = (v: string | null | undefined) => {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec((v ?? "").trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const a = parse(version);
  const b = parse(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return true;
}

/** The Tally group a party ledger sits under. Sundry Debtors and Sundry Creditors are the parties Tally flags in a voucher. */
export const isPartyGroup = (parent: string | null | undefined): boolean =>
  /^sundry\s+(debtors|creditors)$/i.test((parent ?? "").trim());

/* ── Pairing code ─────────────────────────────────────────────
 * A person at the PC types a short code instead of copying a 50-character token. The code is single-use and lives 15 minutes.
 * Letters that look alike (I, L, O, U, 0, 1) are left out, so a code read aloud or from a screen is typed right.
 */
export const PAIRING_MINUTES = 15;
const PAIR_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A new pairing code such as "7K2QM-X9HTD" (10 characters, about 49 bits). */
export function newPairingCode(bytes: Uint8Array = crypto.getRandomValues(new Uint8Array(10))): string {
  let s = "";
  for (const b of bytes) s += PAIR_ALPHABET[b % PAIR_ALPHABET.length];
  return `${s.slice(0, 5)}-${s.slice(5, 10)}`;
}

/** What a person typed, made comparable: upper case, no spaces or dashes, look-alikes mapped (O to 0 is not allowed, so they are rejected). */
export function normalizePairingCode(raw: string | null | undefined): string | null {
  const c = String(raw ?? "").toUpperCase().replace(/[\s-]/g, "");
  return c.length === 10 && [...c].every((ch) => PAIR_ALPHABET.includes(ch)) ? c : null;
}

/** The stored form of a pairing code. It is a lookup key only: a code is useless without being redeemed within its time. */
export const pairingHash = (normalized: string) => hashToken(`pair:${normalized}`);

export const pairingExpired = (createdAt: string | Date, now = Date.now()) => now - new Date(createdAt).getTime() > PAIRING_MINUTES * 60_000;

/**
 * What the check-in tells the connector about versions, from settings the team controls (nothing is invented). All four must be valid for a download to be
 * offered; a minimum version alone is still sent, so an old connector knows to stop writing. The address must be on FynHelp's own site and the checksum a SHA-256.
 */
export function updateOffer(env: Record<string, string | undefined>): { latest_version?: string; min_version?: string; download_url?: string; sha256?: string } {
  const ver = (v: string | undefined) => (v && /^\d+\.\d+\.\d+$/.test(v.trim()) ? v.trim() : undefined);
  const out: { latest_version?: string; min_version?: string; download_url?: string; sha256?: string } = {};
  const latest = ver(env["CONNECTOR_LATEST_VERSION"]), min = ver(env["CONNECTOR_MIN_VERSION"]);
  if (min) out.min_version = min;
  const url = env["CONNECTOR_DOWNLOAD_URL"]?.trim(), sha = env["CONNECTOR_SHA256"]?.trim().toLowerCase();
  let hostOk = false;
  try { const u = new URL(url ?? ""); hostOk = u.protocol === "https:" && (u.hostname === "fynhelp.com" || u.hostname.endsWith(".fynhelp.com")); } catch { /* not a URL */ }
  if (latest) out.latest_version = latest;
  if (latest && hostOk && sha && /^[a-f0-9]{64}$/.test(sha)) { out.download_url = url; out.sha256 = sha; }
  return out;
}
