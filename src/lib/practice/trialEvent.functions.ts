/**
 * The trial_started analytics event, once per firm.
 * The browser asks after it sees the trial running; the server hands the claim to the first asker only (an update that matches
 * a row only while trial_event_sent_at is empty), and says which rep's link the firm came by. Nothing personal is returned.
 */
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const claimTrialStartedEvent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { adminDb, firmContext } = await import("./db.server");
    const db = await adminDb();
    const ctx = await firmContext(db, context.userId).catch(() => null);
    if (!ctx) return { claimed: false as const };
    const { data, error } = await db
      .from("ca_billing")
      .update({ trial_event_sent_at: new Date().toISOString() } as never)
      .eq("ca_firm_id", ctx.firmId)
      .is("trial_event_sent_at" as never, null)
      .not("trial_started_at", "is", null)
      .select("ca_firm_id");
    if (error || !data?.length) return { claimed: false as const };
    const { creditFor } = await import("@/lib/sales/credit");
    const [{ data: firm }, { data: reps }] = await Promise.all([
      db.from("ca_firms").select("created_at, lead_attribution, credited_rep, signup_helped_by").eq("id", ctx.firmId).maybeSingle(),
      db.from("sales_reps").select("handle").eq("active", true).limit(200),
    ]);
    const f = firm as { created_at: string; lead_attribution: never; credited_rep: string | null; signup_helped_by: string | null } | null;
    const credit = f
      ? creditFor({ signupAt: Date.parse(f.created_at), lead: f.lead_attribution, knownHandles: new Set(((reps ?? []) as { handle: string }[]).map((r) => r.handle)), override: f.credited_rep ? { handle: f.credited_rep } : null, helpedBy: f.signup_helped_by })
      : null;
    return { claimed: true as const, salesRep: credit?.handle ?? undefined };
  });
