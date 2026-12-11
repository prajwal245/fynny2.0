/**
 * Tally connector, server side. The connector (a small program on the PC with Tally) calls
 * two public endpoints with its secret token: "hello" (who is open, what to send) and
 * "ledger" (one company's Day Book for one month). Books-side documents are filed the same
 * way as Zoho Books, so Extract, Recon and the MIS treat them like an uploaded Tally export.
 */
import { PracticeError } from "./core";
import { TALLY_SCHEMA, companiesSaveProblem, looksLikeSchemaError } from "./tallySchema";
import { assertClient, logActivity, type Db, type FirmContext } from "./db.server";
import { BUCKET, processExtraction, registerDocument } from "./documents.server";
import {
  bearerOf,
  cleanCompanyNames,
  datesOutsideMonth,
  connectorOnline,
  hashToken,
  looksLikeToken,
  monthsToPull,
  newConnectorToken,
  newPairingCode,
  normalizePairingCode,
  pairingExpired,
  pairingHash,
  validMonth,
  voucherCount,
  updateOffer,
} from "./tallyConnector";

export const MAX_LEDGER_BYTES = 25 * 1024 * 1024;

/** Unpacks a gzip upload, stopping as soon as it grows past `limit` bytes (a small file can be built to unpack into gigabytes). */
export async function gunzipLimited(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(data); c.close(); } }).pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) { await reader.cancel(); throw new PracticeError("too_large", "Files larger than 25 MB cannot be processed."); }
      parts.push(value);
    }
  } catch (e) {
    if (e instanceof PracticeError) throw e;
    throw new PracticeError("bad_upload", "The compressed upload could not be unpacked.");
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
export const SYNC_INTERVAL_MINUTES = 60;

export interface ConnectorRow {
  id: string;
  ca_firm_id: string;
  name: string;
  sync_requested_at: string | null;
}

/** The connector behind a request's bearer token, or null. */
export async function authConnector(db: Db, authorization: string | null): Promise<ConnectorRow | null> {
  const token = bearerOf(authorization);
  if (!looksLikeToken(token)) return null;
  const { data } = await db
    .from("ca_tally_connectors")
    .select("id, ca_firm_id, name, sync_requested_at")
    .eq("token_hash", await hashToken(token))
    .eq("is_active", true)
    .maybeSingle();
  return (data as ConnectorRow | null) ?? null;
}

/** Which expected columns the live database does not have, as "table.column". Each is asked for on its own, so the error names it. */
export async function missingTallyColumns(db: Db): Promise<string[]> {
  const out: string[] = [];
  for (const [table, columns] of Object.entries(TALLY_SCHEMA)) {
    for (const col of columns) {
      const { error } = await db.from(table).select(col).limit(1);
      if (error && /schema cache|does not exist/i.test(error.message)) out.push(`${table}.${col}`);
      if (out.length >= 8) return out;
    }
  }
  return out;
}

/** The connector says hello: record it, learn its companies, say what to send. */
export async function hello(
  db: Db,
  c: ConnectorRow,
  body: { version?: unknown; host?: unknown; companies?: unknown; error?: unknown; companyInfo?: unknown; syncErrors?: unknown },
) {
  const names = cleanCompanyNames(body.companies);
  const now = new Date();
  let problem = typeof body.error === "string" && body.error ? body.error.slice(0, 300) : null;
  if (names.length) {
    const { error } = await db
      .from("ca_tally_companies")
      .upsert(names.map((company_name) => ({ ca_firm_id: c.ca_firm_id, connector_id: c.id, company_name })), {
        onConflict: "connector_id,company_name",
        ignoreDuplicates: true,
      });
    // Never swallow this: a failed save here is why "No Tally companies reported yet" can show while Tally has three open.
    if (error) {
      console.error(`[tally] could not save companies for connector ${c.id}: ${error.message}`);
      const missing = looksLikeSchemaError(error.message) ? await missingTallyColumns(db).catch(() => [] as string[]) : [];
      problem = companiesSaveProblem(names.length, error.message, missing);
    }
  } else if (!problem) {
    problem = "The connector checked in, but TallyPrime listed no companies.";
  }
  // Connector 1.7.0 and later also send each company's financial year. Older ones do not, and the year then comes from a partner.
  if (names.length && Array.isArray(body.companyInfo))
    await import("./tallyPosting.server").then((m) => m.ingestCompanyPeriods(db, c, body.companyInfo)).catch(() => 0);
  // Months the connector could not send since the last check-in. The Tally card shows them against the company, so a failed sync is never silent.
  if (Array.isArray(body.syncErrors)) {
    for (const e of body.syncErrors.slice(0, 20) as Record<string, unknown>[]) {
      const company = typeof e?.company === "string" ? e.company : "";
      const month = typeof e?.month === "string" && validMonth(e.month) ? e.month : "";
      const message = typeof e?.message === "string" ? e.message.replace(/\s+/g, " ").slice(0, 160) : "";
      if (!company || !month || !message) continue;
      await db.from("ca_tally_companies").update({ last_sync_note: `${monthLabel(month)}: not received. ${message}` }).eq("connector_id", c.id).eq("company_name", company);
    }
  }
  await db
    .from("ca_tally_connectors")
    .update({
      last_seen_at: now.toISOString(),
      agent_version: typeof body.version === "string" ? body.version.slice(0, 40) : null,
      host_name: typeof body.host === "string" ? body.host.slice(0, 80) : null,
      last_error: problem,
      sync_requested_at: null,
    })
    .eq("id", c.id);
  const { data: rows } = await db
    .from("ca_tally_companies")
    .select("company_name, business_id, last_synced_at")
    .eq("connector_id", c.id);
  // Months a person asked for by hand (an older month with entries added later). Read apart from the connector's row so a
  // database without the column yet still serves every connector; cleared once handed out.
  const { data: asked } = await db.from("ca_tally_connectors").select("sync_months").eq("id", c.id).maybeSingle();
  const extra = ((asked as { sync_months?: string[] | null } | null)?.sync_months ?? []).filter(validMonth);
  if (extra.length) await db.from("ca_tally_connectors").update({ sync_months: null }).eq("id", c.id);
  return {
    ...updateOffer(process.env),
    syncNow: Boolean(c.sync_requested_at) || extra.length > 0,
    intervalMinutes: SYNC_INTERVAL_MINUTES,
    companies: (rows ?? []).map((r) => ({
      name: r.company_name as string,
      mapped: Boolean(r.business_id),
      months: r.business_id ? [...new Set([...monthsToPull(r.last_synced_at as string | null, now), ...extra])].sort() : [],
      // Months a person asked for by hand: the connector sends them even if FynHelp believes it already has them.
      force: r.business_id ? extra : [],
    })),
  };
}

const monthLabel = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type LedgerResult =
  | { status: "synced" | "unchanged" | "empty"; note: string; extractionId?: string }
  | { status: "unmapped" | "paused" | "rejected"; note: string };

/** One company's Day Book for one month, filed as a books-side document for the mapped client. */
export async function ingestLedger(db: Db, c: ConnectorRow, company: string, month: string, bytes: Uint8Array, opts: { force?: boolean } = {}): Promise<LedgerResult> {
  if (!validMonth(month)) throw new PracticeError("bad_month", "The month must look like 2026-04.");
  if (bytes.length === 0) throw new PracticeError("empty", "The file is empty.");
  if (bytes.length > MAX_LEDGER_BYTES) throw new PracticeError("too_large", "Files larger than 25 MB cannot be processed.");
  const { data: co } = await db
    .from("ca_tally_companies")
    .select("id, business_id")
    .eq("connector_id", c.id)
    .eq("company_name", company)
    .maybeSingle();
  if (!co || !co.business_id) return { status: "unmapped", note: "Link this Tally company to a client in FynHelp Settings first." };
  const billing = await import("./billing.server");
  if (!(await billing.firmCanWork(db, c.ca_firm_id))) return { status: "paused", note: "The trial or plan has ended. New work is paused." };

  const label = monthLabel(month);
  const touch = (n: string) => db.from("ca_tally_companies").update({ last_synced_at: new Date().toISOString(), last_sync_note: n }).eq("id", co.id);
  const vouchers = voucherCount(new TextDecoder().decode(bytes));
  if (!vouchers) {
    // Every entry of the month was deleted in Tally: the lines FynHelp filed earlier must go too.
    const path0 = `${c.ca_firm_id}/${co.business_id}/tally/${co.id}-${month}.xml`;
    const { data: was } = await db.from("ca_document_extractions").select("id").eq("ca_firm_id", c.ca_firm_id).eq("storage_path", path0).maybeSingle();
    let removed = 0;
    if (was) {
      removed = (await (await import("./documents.server")).dropSyncedBooks(db, was.id as string)).removed;
      await db.from("ca_document_extractions").update({ content_hash: null, row_count: 0, txn_count: 0 }).eq("id", was.id);
    }
    await touch(`${label}: no vouchers in Tally${removed ? ` (${removed} earlier line${removed === 1 ? "" : "s"} removed)` : ""}`);
    return { status: "empty", note: `No vouchers in Tally for ${label}.${removed ? ` ${removed} line${removed === 1 ? "" : "s"} filed earlier ${removed === 1 ? "was" : "were"} removed.` : ""}` };
  }

  // Tally has been seen to ignore the requested period and answer with another date. Never file the wrong month.
  const outside = datesOutsideMonth(new TextDecoder().decode(bytes), month);
  if (outside.length) {
    const fmt = (d: string) => `${d.slice(6)}-${d.slice(4, 6)}-${d.slice(0, 4)}`;
    await touch(`${label}: refused, Tally sent vouchers dated ${fmt(outside[0])}${outside.length > 1 ? ` and ${outside.length - 1} other date${outside.length > 2 ? "s" : ""}` : ""}, outside the month`);
    return { status: "rejected", note: `Tally answered with vouchers dated outside ${label} (for example ${fmt(outside[0])}). Nothing was filed. Update the connector to the latest version.` };
  }

  const hash = await sha256Hex(bytes);
  const path = `${c.ca_firm_id}/${co.business_id}/tally/${co.id}-${month}.xml`;
  const filename = `Tally - ${company.replace(/[\\/]/g, "-")} - ${label}.xml`.replace(/[:*?"<>|]/g, " ");
  const note = `${label}: ${vouchers} voucher${vouchers === 1 ? "" : "s"}`;
  const { data: prev } = await db.from("ca_document_extractions").select("id, content_hash").eq("ca_firm_id", c.ca_firm_id).eq("storage_path", path).maybeSingle();
  // A month a person asked for by hand is always read again, whatever FynHelp thinks it already has.
  if (prev?.content_hash === hash && !opts.force) {
    await touch(`${note} (no change)`);
    return { status: "unchanged", note: `No changes in Tally since the last sync of ${label}.`, extractionId: prev.id as string };
  }
  // Same company and month with new entries: read the new version in place. Lines already matched stay matched.
  await billing.assertWorkRoom(db, c.ca_firm_id, { businessId: co.business_id as string, newDocument: !prev });
  const { error: upErr } = await db.storage.from(BUCKET).upload(path, bytes, { contentType: "application/xml", upsert: true });
  if (upErr) throw new PracticeError("storage", upErr.message);

  let extractionId: string;
  if (prev) {
    // The new version counts as "received" only once it has really been read. If the document is busy or the read fails, the old
    // fingerprint stays, so the next sync sends this month again instead of answering "no changes" about data FynHelp never took in.
    await db.from("ca_document_extractions").update({ original_filename: filename, extract_status: "queued", error_message: null }).eq("id", prev.id);
    const done = await processExtraction(db, prev.id as string, { trigger: "channel", userId: null });
    if (done.status !== "parsed" && done.status !== "needs_review") {
      await touch(`${label}: not read yet (${done.status}), will be sent again`);
      return { status: "rejected", note: `${label} could not be read yet (${done.error ?? done.status}). It will be sent again at the next check-in.` };
    }
    await db.from("ca_document_extractions").update({ content_hash: hash }).eq("id", prev.id);
    extractionId = prev.id as string;
  } else {
    const reg = await registerDocument(db, { firmId: c.ca_firm_id, userId: null }, {
      storage_path: path,
      filename,
      mime: "application/xml",
      business_id: co.business_id as string,
      side: "books",
      channel: "Tally",
      source_metadata: { tally_company: company, month, connector: c.name },
    });
    extractionId = reg.extraction_id;
  }
  await touch(note);
  await logActivity(db, c.ca_firm_id, co.business_id as string, "extract", `Tally ${note} received from the connector "${c.name}".`);
  return { status: "synced", note, extractionId };
}

/* ── partner-facing management (called from signed-in server functions) ── */

export async function listConnectors(db: Db, ctx: FirmContext) {
  const [{ data: cons }, { data: cos }] = await Promise.all([
    db.from("ca_tally_connectors").select("id, name, is_active, last_seen_at, agent_version, host_name, last_error, created_at, sync_requested_at").eq("ca_firm_id", ctx.firmId).eq("is_active", true).order("created_at"),
    db.from("ca_tally_companies").select("id, connector_id, company_name, business_id, last_synced_at, last_sync_note").eq("ca_firm_id", ctx.firmId).order("company_name"),
  ]);
  const now = new Date();
  return (cons ?? []).map((k) => ({
    ...k,
    online: connectorOnline(k.last_seen_at as string | null, now),
    companies: (cos ?? []).filter((x) => x.connector_id === k.id),
  }));
}

/** Creates a connector. The token is returned once and never stored. */
export async function createConnector(db: Db, ctx: FirmContext, name: string) {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 60);
  if (!clean) throw new PracticeError("bad_name", "Give the connector a name, for example the office PC it runs on.");
  const { count } = await db.from("ca_tally_connectors").select("id", { count: "exact", head: true }).eq("ca_firm_id", ctx.firmId).eq("is_active", true);
  if ((count ?? 0) >= 10) throw new PracticeError("limit", "A firm can have up to 10 active connectors. Remove one first.");
  const token = newConnectorToken();
  const { data, error } = await db
    .from("ca_tally_connectors")
    .insert({ ca_firm_id: ctx.firmId, name: clean, token_hash: await hashToken(token), created_by: ctx.userId })
    .select("id")
    .single();
  if (error) throw new PracticeError("db_error", error.message);
  return { id: data.id as string, name: clean, token };
}

/**
 * A person asks for a pairing code. The connector row is created now but is not active (it has no usable token yet); redeeming the
 * code activates it with a real token. Pending codes that were never used are cleared first, so they do not pile up.
 */
export async function createPairing(db: Db, ctx: FirmContext, name: string) {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 60) || "Office PC";
  const cutoff = new Date(Date.now() - 24 * 3_600_000).toISOString();
  await db.from("ca_tally_connectors").delete().eq("ca_firm_id", ctx.firmId).eq("is_active", false).eq("host_name", "pairing").lt("created_at", cutoff);
  const { count } = await db.from("ca_tally_connectors").select("id", { count: "exact", head: true }).eq("ca_firm_id", ctx.firmId).eq("is_active", true);
  if ((count ?? 0) >= 10) throw new PracticeError("limit", "A firm can have up to 10 active connectors. Remove one first.");
  const code = newPairingCode();
  const { error } = await db
    .from("ca_tally_connectors")
    .insert({ ca_firm_id: ctx.firmId, name: clean, token_hash: await pairingHash(normalizePairingCode(code)!), is_active: false, host_name: "pairing", created_by: ctx.userId });
  if (error) throw new PracticeError("db_error", error.message);
  return { code, name: clean, expiresInMinutes: 15 };
}

/** The connector redeems a code: it gets its real token once, and the code stops working. */
export async function redeemPairing(db: Db, rawCode: string, host?: string, version?: string) {
  const code = normalizePairingCode(rawCode);
  if (!code) return { ok: false as const, status: 400, error: "That is not a pairing code. It looks like 7K2QM-X9HTD." };
  const { data: row } = await db.from("ca_tally_connectors").select("id, name, created_at, is_active, host_name").eq("token_hash", await pairingHash(code)).maybeSingle();
  if (!row || row.is_active || row.host_name !== "pairing") return { ok: false as const, status: 404, error: "That code is not valid, or it was already used. Ask for a new one in FynHelp." };
  if (pairingExpired(row.created_at)) return { ok: false as const, status: 410, error: "That code has expired (codes last 15 minutes). Ask for a new one in FynHelp." };
  const token = newConnectorToken();
  // One winner: the update only applies while the row is still the pending one.
  const { data: won } = await db
    .from("ca_tally_connectors")
    .update({ token_hash: await hashToken(token), is_active: true, host_name: String(host ?? "").slice(0, 80) || null, agent_version: String(version ?? "").slice(0, 20) || null, last_seen_at: new Date().toISOString() })
    .eq("id", row.id)
    .eq("is_active", false)
    .eq("host_name", "pairing")
    .select("id");
  if (!won?.length) return { ok: false as const, status: 404, error: "That code was just used. Ask for a new one in FynHelp." };
  return { ok: true as const, token, name: String(row.name) };
}

export async function revokeConnector(db: Db, ctx: FirmContext, id: string) {
  const { error } = await db.from("ca_tally_connectors").update({ is_active: false }).eq("id", id).eq("ca_firm_id", ctx.firmId);
  if (error) throw new PracticeError("db_error", error.message);
  return { ok: true };
}

export async function mapCompany(db: Db, ctx: FirmContext, companyId: string, businessId: string | null) {
  if (businessId) await assertClient(db, ctx, businessId);
  const { error } = await db.from("ca_tally_companies").update({ business_id: businessId }).eq("id", companyId).eq("ca_firm_id", ctx.firmId);
  if (error) throw new PracticeError("db_error", error.message);
  return { ok: true };
}

export async function requestSync(db: Db, ctx: FirmContext, connectorId: string, months?: string[]) {
  const asked = [...new Set((months ?? []).filter(validMonth))].slice(0, 12);
  if ((months ?? []).length && !asked.length) throw new PracticeError("bad_month", "Choose a month like 2026-09.");
  const future = new Date().toISOString().slice(0, 7);
  if (asked.some((m) => m > future)) throw new PracticeError("bad_month", "That month has not started yet.");
  const { error } = await db
    .from("ca_tally_connectors")
    .update({ sync_requested_at: new Date().toISOString(), ...(asked.length ? { sync_months: asked } : {}) })
    .eq("id", connectorId)
    .eq("ca_firm_id", ctx.firmId);
  if (error) throw new PracticeError("db_error", error.message);
  return { ok: true };
}
