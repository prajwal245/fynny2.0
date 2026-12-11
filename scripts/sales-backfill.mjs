#!/usr/bin/env node
/**
 * Dry-run report: who the credit rule gives each firm created since 30 Oct 2026 to. Read-only.
 * The dashboard computes credit when it is read, so there is nothing to write back; this prints the counts so you can
 * check the rule against real data before the team relies on it.
 *
 *   SUPABASE_ACCESS_TOKEN=sbp_... node scripts/sales-backfill.mjs [project-ref] [--since=2026-10-30] [--list]
 */
import { creditFor } from "../src/lib/sales/credit.ts";

const token = process.env.SUPABASE_ACCESS_TOKEN;
const ref = process.argv.find((a) => /^[a-z]{20}$/.test(a)) || "qfowcjyueonpwmxzthmz";
const since = (process.argv.find((a) => a.startsWith("--since=")) || "--since=2026-10-30").slice(8);
const list = process.argv.includes("--list");
if (!token) { console.error("Set SUPABASE_ACCESS_TOKEN (read-only use)."); process.exit(1); }

async function q(sql) {
  const r = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ query: sql }),
  });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json();
}

const reps = await q("select handle from public.sales_reps where active").catch(() => []);
const known = new Set(reps.map((r) => String(r.handle).toLowerCase()));
const firms = await q(`select id, created_at, lead_attribution, credited_rep, credited_rep_reason, signup_helped_by from public.ca_firms where created_at >= '${since}' and coalesce(is_test,false)=false and coalesce(is_demo,false)=false order by created_at`).catch(async () =>
  q(`select id, created_at, lead_attribution from public.ca_firms where created_at >= '${since}' order by created_at`));

const tally = {};
for (const f of firms) {
  const c = creditFor({
    signupAt: Date.parse(f.created_at), lead: f.lead_attribution, knownHandles: known,
    override: f.credited_rep ? { handle: f.credited_rep, reason: f.credited_rep_reason } : null, helpedBy: f.signup_helped_by,
  });
  const key = c.state === "credited" ? `rep:${c.handle} (${c.via})` : c.state === "unknown_handle" ? `unknown handle: ${c.rawHandle}` : "unattributed";
  tally[key] = (tally[key] || 0) + 1;
  if (list) console.log(f.id, f.created_at, key);
}
console.log(`Firms since ${since}: ${firms.length}  |  active reps: ${known.size}  |  DRY RUN, nothing written`);
for (const [k, v] of Object.entries(tally).sort((a, b) => b[1] - a[1])) console.log(String(v).padStart(4), k);
