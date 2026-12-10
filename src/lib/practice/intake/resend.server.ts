/**
 * "Ask the client to send it again": one tap on a held file. Builds the message from what the gate found (exact, plain words) and opens a chase for it,
 * which the Chaser sends and follows up until the file arrives. The team sees and can edit nothing hidden: the same text is what the client gets.
 */
import { PracticeError, parsePeriod } from "../core";
import { assertClient, clientMeta, type Db, type FirmContext } from "../db.server";
import { resendMessage } from "./gate";

export async function askClientToResend(db: Db, ctx: FirmContext, documentId: string): Promise<{ chaseId: string | null; message: string; sentTo: string }> {
  const { data: doc } = await db.from("ca_document_extractions").select("id, business_id, original_filename, extracted, extract_status, request_id").eq("id", documentId).eq("ca_firm_id", ctx.firmId).maybeSingle();
  if (!doc) throw new PracticeError("not_found", "That document was not found.");
  const d = doc as { id: string; business_id: string | null; original_filename: string | null; extracted: Record<string, unknown> | null; request_id: string | null };
  if (!d.business_id) throw new PracticeError("invalid", "Choose the client for this file first, then ask them to send it again.");
  const client = await assertClient(db, ctx, d.business_id);
  const { intakeIssuesFor } = await import("../workspace.server");
  const ex = (d.extracted ?? {}) as Parameters<typeof intakeIssuesFor>[1];
  let month: string | null = null;
  if (d.request_id) {
    const { data: rq } = await db.from("ca_document_requests").select("period").eq("id", d.request_id).maybeSingle();
    try { if ((rq as { period?: string } | null)?.period) month = parsePeriod(String((rq as { period: string }).period)).start.slice(0, 7); } catch { /* not a month */ }
  }
  const { data: others } = await db.from("ca_clients").select("business_id, client_name").eq("ca_firm_id", ctx.firmId);
  const issues = intakeIssuesFor({ original_filename: d.original_filename, extract_status: null }, ex, client.client_name, ((others ?? []) as { business_id: string; client_name: string }[]).map((c) => ({ id: c.business_id, name: c.client_name })), month);
  const meta = clientMeta(client.notes);
  const who = meta.contactName || client.client_name;
  const message = resendMessage(issues, who);
  if (!message) throw new PracticeError("nothing_to_ask", "Nothing about this file needs the client: the problem is for your team to settle.");
  const email = client.client_email || undefined, phone = client.client_phone || undefined;
  if (!email && !phone) throw new PracticeError("invalid", "Add the client's email or WhatsApp number first, so there is a way to reach them.");
  const { createChase } = await import("../chaser.server");
  const made = await createChase(db, ctx, {
    business_id: d.business_id, type: `Send again: ${d.original_filename ?? "file"}`.slice(0, 200), contact: who, email, phone,
    note: message.slice(0, 1000), channels: email ? "email" : "whatsapp", period: month,
  }, { sendNow: true });
  return { chaseId: (made as { id?: string } | null)?.id ?? null, message, sentTo: email ?? phone ?? "" };
}
