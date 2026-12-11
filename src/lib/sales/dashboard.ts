/**
 * The numbers on the sales dashboard, computed from rows already loaded. Pure: no database, no clock (the caller passes `now`).
 *
 * Definitions (also in docs/SALES_DASHBOARD.md):
 *   signup      a ca_firms row (test and demo firms are left out)
 *   activated   the firm's first upload: ca_billing.trial_started_at is set
 *   second client  two or more rows in ca_clients
 *   paid        an active subscription (ca_billing.status = "active")
 *   credited    see credit.ts
 * What cannot be counted is returned as null with a reason, never as a smaller number.
 */
import { creditFor, istDay, isSdrMedium, workingDays, SDR_MEDIA, type Credit, type LeadAttr } from "./credit";

export const CAMPAIGN_DEFAULT = "signups-dec26";
export const GOAL = { signups: 100, activated: 30, start: "2026-12-12", end: "2026-12-31" } as const;
export const TEAM_DAILY_SIGNUPS = 5;
export const NO_UPLOAD_FLAG_DAYS = 2;

export interface FirmIn {
  id: string;
  firm_name: string | null;
  email: string | null;
  phone: string | null;
  created_at: string;
  lead_attribution: LeadAttr | null;
  credited_rep: string | null;
  credited_rep_reason: string | null;
  credited_rep_by_name?: string | null;
  signup_helped_by: string | null;
}
export interface BillingIn {
  ca_firm_id: string;
  status: string | null;
  trial_started_at: string | null;
  trial_ends_at: string | null;
}
export interface RepIn {
  user_id: string;
  handle: string;
  display_name: string;
  active: boolean;
  daily_targets: { links?: number; signups?: number; demos?: number } | null;
}
export interface DemoIn {
  created_at: string;
  handle: string | null;
  medium: string | null;
  campaign: string | null;
}

export interface Params {
  from: string;
  to: string;
  /** A campaign name, or "all". */
  campaign: string;
  /** A rep's handle, or "all". */
  rep: string;
  /** A medium, "other", or "all". */
  medium: string;
}

/** What a firm row may show. This list is the whole of what a sales role can see about a firm. */
export interface FirmRow {
  id: string;
  firmName: string;
  signedUpAt: string;
  ownerEmail: string | null;
  ownerPhone: string | null;
  credit: "credited" | "unknown_handle" | "unattributed";
  handle: string | null;
  rawHandle: string | null;
  via: Credit["via"];
  setBy: string | null;
  setReason: string | null;
  medium: string | null;
  campaign: string | null;
  term: string | null;
  firstClick: string | null;
  lastClick: string | null;
  activated: boolean;
  activatedAt: string | null;
  daysSinceSignupNoUpload: number | null;
  needsCall: boolean;
  clients: number;
  trialActive: boolean;
  paid: boolean;
}
export const FIRM_ROW_KEYS: (keyof FirmRow)[] = ["id", "firmName", "signedUpAt", "ownerEmail", "ownerPhone", "credit", "handle", "rawHandle", "via", "setBy", "setReason", "medium", "campaign", "term", "firstClick", "lastClick", "activated", "activatedAt", "daysSinceSignupNoUpload", "needsCall", "clients", "trialActive", "paid"];

export interface RepRow {
  handle: string;
  name: string;
  signups: number;
  activated: number;
  demos: number;
  trialsActive: number;
  paid: number;
  target: number;
  activationRate: number | null;
  bestMedium: string | null;
  lastSignupAt: string | null;
}

export interface Dashboard {
  params: Params;
  workingDays: number;
  team: RepRow | null;
  reps: RepRow[];
  daily: { day: string; signups: number; activations: number; byRep: Record<string, { signups: number; activations: number }> }[];
  teamDailyTarget: number;
  media: { medium: string; signups: number; activated: number }[];
  funnel: { label: string; count: number }[];
  firms: FirmRow[];
  firmsShown: number;
  unattributed: FirmRow[] | null;
  unknownHandles: { raw: string; count: number }[] | null;
  goal: { signups: number; activated: number; targetSignups: number; targetActivated: number; daysLeft: number; signupsPerDayNeeded: number; activatedPerDayNeeded: number; end: string } | null;
  /** Things the dashboard cannot count, each with the reason. */
  notes: string[];
  scope: "all" | "own";
}

const mediumOf = (m: string | null | undefined) => (m && isSdrMedium(m) ? m.toLowerCase() : "other");
const clickText = (t: { utm_source?: string; utm_medium?: string; utm_content?: string; utm_campaign?: string; landing?: string } | null | undefined) =>
  t && (t.utm_source || t.utm_medium || t.utm_content || t.utm_campaign) ? [t.utm_campaign, t.utm_medium, t.utm_content].filter(Boolean).join(" / ") : null;

export interface BuildInput {
  params: Params;
  firms: FirmIn[];
  billing: BillingIn[];
  clientCounts: Map<string, number>;
  reps: RepIn[];
  demos: DemoIn[];
  now: number;
  /** "own": only this handle's rows leave this function. */
  scope: { kind: "all" } | { kind: "own"; handle: string };
}

export function buildDashboard(input: BuildInput): Dashboard {
  const { params, now } = input;
  const own = input.scope.kind === "own" ? input.scope.handle : null;
  const activeReps = input.reps.filter((r) => r.active);
  // Credit goes to any handle that was ever a rep: switching a rep off must not turn their past sign-ups into "unknown handle".
  const known = new Set(input.reps.map((r) => r.handle.toLowerCase()));
  const billingBy = new Map(input.billing.map((b) => [b.ca_firm_id, b]));
  const today = istDay(now);

  const rowsAll = input.firms.map((f) => {
    const signedAt = Date.parse(f.created_at);
    const credit = creditFor({
      signupAt: signedAt,
      lead: f.lead_attribution,
      knownHandles: known,
      override: f.credited_rep ? { handle: f.credited_rep, reason: f.credited_rep_reason, by: f.credited_rep_by_name ?? null } : null,
      helpedBy: f.signup_helped_by,
    });
    const b = billingBy.get(f.id);
    const activated = Boolean(b?.trial_started_at);
    const clients = input.clientCounts.get(f.id) ?? 0;
    const daysSince = Math.floor((now - signedAt) / 86_400_000);
    const row: FirmRow = {
      id: f.id,
      firmName: f.firm_name ?? "(no name)",
      signedUpAt: f.created_at,
      ownerEmail: f.email,
      ownerPhone: f.phone,
      credit: credit.state,
      handle: credit.handle,
      rawHandle: credit.rawHandle,
      via: credit.via,
      setBy: credit.override ? (credit.override.by ?? "a manager") : null,
      setReason: credit.override?.reason ?? null,
      medium: credit.medium,
      campaign: credit.campaign,
      term: credit.term,
      firstClick: clickText(f.lead_attribution?.first),
      lastClick: clickText(f.lead_attribution?.last),
      activated,
      activatedAt: b?.trial_started_at ?? null,
      daysSinceSignupNoUpload: activated ? null : daysSince,
      needsCall: !activated && daysSince >= NO_UPLOAD_FLAG_DAYS,
      clients,
      trialActive: activated && b?.status === "trialing" && !!b.trial_ends_at && Date.parse(b.trial_ends_at) > now,
      paid: b?.status === "active",
    };
    return { row, credit, signedAt, hasTouch: Boolean(credit.touch) };
  });

  // The team goal is over every credited firm since the push began, whatever the filters on the screen are.
  const goalRows = rowsAll.filter((x) => x.row.credit === "credited" && istDay(x.signedAt) >= GOAL.start && istDay(x.signedAt) <= GOAL.end);

  const inRange = rowsAll.filter((x) => {
    const d = istDay(x.signedAt);
    return d >= params.from && d <= params.to;
  });
  const matchesFilters = (x: (typeof rowsAll)[number]) => {
    if (params.campaign !== "all" && x.credit.campaign !== params.campaign) return false;
    if (params.medium !== "all" && mediumOf(x.credit.medium) !== params.medium) return false;
    return true;
  };
  const filtered = inRange.filter(matchesFilters);
  // Credited rows count toward reps; a rep filter narrows them.
  const credited = filtered.filter((x) => x.row.credit === "credited" && (params.rep === "all" || x.row.handle === params.rep) && (!own || x.row.handle === own));
  const wd = workingDays(params.from, params.to);

  const repName = (h: string) => input.reps.find((r) => r.handle === h)?.display_name ?? h;
  const rowFor = (handle: string, list: typeof credited, demosList: DemoIn[]): RepRow => {
    const rep = input.reps.find((r) => r.handle === handle);
    const perDay = Number(rep?.daily_targets?.signups ?? 1);
    const media = new Map<string, number>();
    for (const x of list) media.set(mediumOf(x.row.medium), (media.get(mediumOf(x.row.medium)) ?? 0) + 1);
    const best = [...media.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const act = list.filter((x) => x.row.activated).length;
    const last = [...list].sort((a, b) => b.signedAt - a.signedAt)[0];
    return {
      handle,
      name: repName(handle),
      signups: list.length,
      activated: act,
      demos: demosList.length,
      trialsActive: list.filter((x) => x.row.trialActive).length,
      paid: list.filter((x) => x.row.paid).length,
      target: perDay * wd,
      activationRate: list.length ? act / list.length : null,
      bestMedium: best,
      lastSignupAt: last ? last.row.signedUpAt : null,
    };
  };
  const demoInRange = input.demos.filter((d) => {
    const day = istDay(Date.parse(d.created_at));
    return day >= params.from && day <= params.to && (params.campaign === "all" || d.campaign === params.campaign) && (params.medium === "all" || mediumOf(d.medium) === params.medium);
  });
  const handles = own ? [own] : params.rep !== "all" ? [params.rep] : input.reps.filter((r) => r.active || credited.some((x) => x.row.handle === r.handle)).map((r) => r.handle);
  const reps = handles.map((h) => rowFor(h, credited.filter((x) => x.row.handle === h), demoInRange.filter((d) => d.handle === h))).sort((a, b) => b.signups - a.signups || a.name.localeCompare(b.name));
  const team: RepRow | null = own
    ? null
    : {
        handle: "team",
        name: "Team",
        signups: reps.reduce((n, r) => n + r.signups, 0),
        activated: reps.reduce((n, r) => n + r.activated, 0),
        demos: reps.reduce((n, r) => n + r.demos, 0),
        trialsActive: reps.reduce((n, r) => n + r.trialsActive, 0),
        paid: reps.reduce((n, r) => n + r.paid, 0),
        target: reps.reduce((n, r) => n + r.target, 0),
        activationRate: null,
        bestMedium: null,
        lastSignupAt: reps.map((r) => r.lastSignupAt).filter(Boolean).sort().pop() ?? null,
      };
  if (team) {
    team.activationRate = team.signups ? team.activated / team.signups : null;
    const media = new Map<string, number>();
    for (const x of credited) media.set(mediumOf(x.row.medium), (media.get(mediumOf(x.row.medium)) ?? 0) + 1);
    team.bestMedium = [...media.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }

  // Daily trend: sign-ups on the day they happened; an activation on the day of the first upload, for firms that signed up in the range.
  const days: string[] = [];
  for (let t = Date.parse(`${params.from}T00:00:00Z`); t <= Date.parse(`${params.to}T00:00:00Z`) && days.length < 400; t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  const daily = days.map((day) => ({ day, signups: 0, activations: 0, byRep: {} as Record<string, { signups: number; activations: number }> }));
  const at = new Map(daily.map((d) => [d.day, d]));
  for (const x of credited) {
    const d = at.get(istDay(x.signedAt));
    if (d) {
      d.signups++;
      const h = x.row.handle!;
      (d.byRep[h] ??= { signups: 0, activations: 0 }).signups++;
    }
    if (x.row.activatedAt) {
      const a = at.get(istDay(Date.parse(x.row.activatedAt)));
      if (a) {
        a.activations++;
        (a.byRep[x.row.handle!] ??= { signups: 0, activations: 0 }).activations++;
      }
    }
  }

  const mediaMap = new Map<string, { medium: string; signups: number; activated: number }>();
  for (const m of [...SDR_MEDIA, "other"]) mediaMap.set(m, { medium: m, signups: 0, activated: 0 });
  for (const x of credited) {
    const r = mediaMap.get(mediumOf(x.row.medium))!;
    r.signups++;
    if (x.row.activated) r.activated++;
  }
  const media = [...mediaMap.values()].filter((m) => m.signups > 0).sort((a, b) => b.signups - a.signups);

  const funnel = [
    { label: "Signed up", count: credited.length },
    { label: "Uploaded (activated)", count: credited.filter((x) => x.row.activated).length },
    { label: "Added a second client", count: credited.filter((x) => x.row.activated && x.row.clients >= 2).length },
    { label: "Paid", count: credited.filter((x) => x.row.paid).length },
  ];

  const sortRows = (l: typeof credited) => [...l].sort((a, b) => b.signedAt - a.signedAt);
  const firms = sortRows(credited).map((x) => x.row);

  // Not for a rep: other people's unattributed and mistyped links.
  const unattributedRows = own ? null : sortRows(inRange.filter((x) => x.row.credit === "unattributed" && (params.campaign === "all" ? true : !x.hasTouch))).map((x) => x.row);
  const unknown = own ? null : inRange.filter((x) => x.row.credit === "unknown_handle" && matchesFilters(x));
  const unknownHandles = unknown ? [...unknown.reduce((m, x) => m.set(x.row.rawHandle ?? "", (m.get(x.row.rawHandle ?? "") ?? 0) + 1), new Map<string, number>()).entries()].map(([raw, count]) => ({ raw, count })).sort((a, b) => b.count - a.count) : null;

  let goal: Dashboard["goal"] = null;
  if (!own) {
    const g = { signups: goalRows.length, activated: goalRows.filter((x) => x.row.activated).length };
    const left = Math.max(1, workingDays(today > GOAL.end ? GOAL.end : today, GOAL.end));
    goal = {
      ...g,
      targetSignups: GOAL.signups,
      targetActivated: GOAL.activated,
      daysLeft: today > GOAL.end ? 0 : left,
      signupsPerDayNeeded: today > GOAL.end ? 0 : Math.max(0, Math.ceil((GOAL.signups - g.signups) / left)),
      activatedPerDayNeeded: today > GOAL.end ? 0 : Math.max(0, Math.ceil((GOAL.activated - g.activated) / left)),
      end: GOAL.end,
    };
  }

  const notes = [
    "Demos booked are counted by the rep named on the link the visitor used, from the day this dashboard started recording them. A demo cannot be tied to a firm, because the booking happens before there is a firm.",
    "GA4 counts only visitors who accepted analytics. This dashboard counts every sign-up from the database, so the two will not match.",
    "Links sent are not recorded anywhere, so the daily target of 15 links cannot be measured here.",
  ];
  return { params, workingDays: wd, team, reps, daily, teamDailyTarget: TEAM_DAILY_SIGNUPS, media, funnel, firms: firms.slice(0, 200), firmsShown: firms.length, unattributed: unattributedRows ? unattributedRows.slice(0, 100) : null, unknownHandles, goal, notes, scope: own ? "own" : "all" };
}
