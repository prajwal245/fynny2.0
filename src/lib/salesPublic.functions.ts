/**
 * Two small public calls for the sales work. Neither takes or returns anything personal.
 *  - listSignupHelpers: the first names of active reps, for the optional "Did someone from FynHelp help you?" field.
 *  - recordDemoBooked: a demo was booked through the Calendly widget; counted against the rep named on the visitor's link.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { creditedTouch, repHandleOf, type LeadAttr } from "./sales/credit";
import { tidyTag } from "./leadAttribution";

export const listSignupHelpers = createServerFn({ method: "GET" }).handler(async () => {
  try {
    const { adminDb } = await import("./practice/db.server");
    const db = await adminDb();
    const { data } = await db.from("sales_reps").select("handle, display_name").eq("active", true).order("display_name").limit(50);
    return { helpers: ((data ?? []) as { handle: string; display_name: string }[]).map((r) => ({ handle: r.handle, name: r.display_name.split(" ")[0] ?? r.display_name })) };
  } catch {
    return { helpers: [] as { handle: string; name: string }[] };
  }
});

const t = z.string().max(120).optional();
const touch = z.object({ utm_source: t, utm_medium: t, utm_campaign: t, utm_content: t, utm_term: t, ts: z.number().optional() }).partial();

export const recordDemoBooked = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ lead: z.object({ first: touch.optional(), last: touch.optional() }) }).parse(d))
  .handler(async ({ data }) => {
    const { enforceRateLimit, POLICIES, requestIp } = await import("./rateLimit.server");
    const { getRequest } = await import("@tanstack/react-start/server");
    const req = getRequest();
    if (req) await enforceRateLimit(POLICIES.anonForm, requestIp(req), "Too many requests from this network. Please try again later.");
    const clean = (x: Record<string, unknown> | undefined) => {
      const out: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(x ?? {})) if (typeof v === "string" && v) out[k] = tidyTag(v);
      if (typeof x?.["ts"] === "number") out["ts"] = x["ts"] as number;
      return out;
    };
    const lead: LeadAttr = { first: clean(data.lead.first) as never, last: clean(data.lead.last) as never };
    const { touch: credited } = creditedTouch(lead, Date.now());
    if (!credited) return { recorded: false };
    const { adminDb } = await import("./practice/db.server");
    const db = await adminDb();
    const { error } = await db.from("sales_demo_events").insert({
      handle: repHandleOf(credited.utm_content),
      medium: credited.utm_medium ?? null,
      campaign: credited.utm_campaign ?? null,
      lead: lead as never,
    } as never);
    return { recorded: !error };
  });
