import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { adminSalesDashboard, adminSalesInviteRep, adminSalesReps, adminSalesSaveRep, adminSalesSetCredit } from "@/lib/admin/admin.functions";
import { adminCall, adminError } from "@/components/admin/adminClient";
import { CAMPAIGN_DEFAULT, FIRM_ROW_KEYS, type FirmRow } from "@/lib/sales/dashboard";
import { istDay, istWeek } from "@/lib/sales/credit";
import { Btn, Empty, ErrorNote, Kpi, PageHead, Panel, Pill, Table, Td, ink, line, maroon, muted, when } from "./ui";

const MEDIA = ["all", "call-followup", "direct", "dm", "group", "referral", "qr", "organic-social", "other"];
const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);
const csvCell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

function exportCsv(rows: FirmRow[], name: string) {
  const text = [FIRM_ROW_KEYS.join(","), ...rows.map((r) => FIRM_ROW_KEYS.map((k) => csvCell(r[k])).join(","))].join("\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function Trend({ daily, target, rep }: { daily: { day: string; signups: number; activations: number; byRep: Record<string, { signups: number; activations: number }> }[]; target: number; rep: string }) {
  const val = (d: (typeof daily)[number], k: "signups" | "activations") => (rep === "team" ? d[k] : (d.byRep[rep]?.[k] ?? 0));
  const max = Math.max(1, target, ...daily.flatMap((d) => [val(d, "signups"), val(d, "activations")]));
  const w = 28;
  const h = 120;
  const y = (n: number) => h - (n / max) * (h - 8);
  return (
    <div className="overflow-x-auto">
      <svg width={Math.max(280, daily.length * w + 30)} height={h + 28} role="img" aria-label="Sign-ups and activations per day">
        {rep === "team" && <line x1={24} x2={daily.length * w + 28} y1={y(target)} y2={y(target)} stroke={maroon} strokeDasharray="4 3" />}
        {rep === "team" && <text x={26} y={y(target) - 3} fontSize={10} fill={maroon}>{target} a day</text>}
        {daily.map((d, i) => {
          const x = 26 + i * w;
          const s = val(d, "signups");
          const a = val(d, "activations");
          return (
            <g key={d.day}>
              <rect x={x} y={y(s)} width={10} height={h - y(s)} fill={ink} rx={2}><title>{`${d.day}: ${s} sign-ups`}</title></rect>
              <rect x={x + 12} y={y(a)} width={10} height={h - y(a)} fill="#1F5A46" rx={2}><title>{`${d.day}: ${a} activated`}</title></rect>
              <text x={x + 11} y={h + 14} fontSize={9} textAnchor="middle" fill={muted}>{d.day.slice(8)}</text>
            </g>
          );
        })}
      </svg>
      <div className="text-xs flex gap-4" style={{ color: muted }}><span>■ Sign-ups</span><span style={{ color: "#1F5A46" }}>■ Activated</span></div>
    </div>
  );
}

function CreditCell({ r }: { r: FirmRow }) {
  if (r.credit === "credited") return <span>{r.handle}{r.setBy ? <span style={{ color: muted }}> (set by {r.setBy})</span> : null}{r.via === "helped_by" ? <span style={{ color: muted }}> (their answer)</span> : null}</span>;
  if (r.credit === "unknown_handle") return <Pill tone="warn">Unknown handle: {r.rawHandle}</Pill>;
  return <Pill>Unattributed</Pill>;
}

function FirmTable({ rows, canManage, reps, onChanged }: { rows: FirmRow[]; canManage: boolean; reps: { handle: string; name: string }[]; onChanged: () => void }) {
  const [fixing, setFixing] = useState<FirmRow | null>(null);
  const [handle, setHandle] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (clear = false) => {
    if (!fixing) return;
    setBusy(true);
    try {
      await adminCall(() => adminSalesSetCredit({ data: { firmId: fixing.id, handle: clear ? null : handle, reason } }));
      toast.success(clear ? "Correction removed." : "Credit changed. The captured link is unchanged.");
      setFixing(null);
      setReason("");
      onChanged();
    } catch (e) {
      toast.error(adminError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Table head={["Firm", "Signed up", "Credited", "Medium", "First click", "Last click", "Term", "Activated", "No upload", "Clients", "Trial", "Paid", "Owner", ""]} testId="sales-firms">
        {rows.map((r) => (
          <tr key={r.id}>
            <Td>{r.firmName}</Td>
            <Td>{when(r.signedUpAt)}</Td>
            <Td><CreditCell r={r} /></Td>
            <Td>{r.medium ?? "—"}</Td>
            <Td>{r.firstClick ?? "—"}</Td>
            <Td>{r.lastClick ?? "—"}</Td>
            <Td>{r.term ?? "—"}</Td>
            <Td>{r.activated ? <Pill tone="good">{when(r.activatedAt)}</Pill> : <Pill>No</Pill>}</Td>
            <Td>{r.needsCall ? <Pill tone="warn">{r.daysSinceSignupNoUpload} days: call</Pill> : r.daysSinceSignupNoUpload !== null ? `${r.daysSinceSignupNoUpload} d` : "—"}</Td>
            <Td>{r.clients}</Td>
            <Td>{r.trialActive ? "Active" : r.activated ? "Ended" : "—"}</Td>
            <Td>{r.paid ? "Yes" : "No"}</Td>
            <Td>{r.ownerEmail ?? "—"}<br /><span style={{ color: muted }}>{r.ownerPhone ?? ""}</span></Td>
            <Td>{canManage && <Btn onClick={() => { setFixing(r); setHandle(r.handle ?? reps[0]?.handle ?? ""); }}>Change credit</Btn>}</Td>
          </tr>
        ))}
      </Table>
      {fixing && (
        <div className="rounded-xl p-3 mt-3" style={{ border: `1px solid ${line}`, background: "rgba(23,18,8,.03)" }} role="dialog" aria-label="Change who gets the credit">
          <p className="text-sm mb-2"><b>{fixing.firmName}</b>: someone may have clicked on one device and signed up on another. This changes who is credited. The link they actually used stays as captured.</p>
          <div className="flex flex-wrap gap-2 items-center">
            <select className="rounded-lg px-2 py-1.5 text-sm" style={{ border: `1px solid ${line}` }} value={handle} onChange={(e) => setHandle(e.target.value)} aria-label="Rep">
              {reps.map((r) => <option key={r.handle} value={r.handle}>{r.name}</option>)}
            </select>
            <input className="rounded-lg px-2 py-1.5 text-sm flex-1 min-w-[220px]" style={{ border: `1px solid ${line}` }} placeholder="Why (required)" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason" />
            <Btn kind="primary" disabled={busy || reason.trim().length < 5 || !handle} onClick={() => void save(false)}>Save</Btn>
            {fixing.setBy && <Btn disabled={busy} onClick={() => void save(true)}>Remove correction</Btn>}
            <Btn onClick={() => setFixing(null)}>Cancel</Btn>
          </div>
        </div>
      )}
    </>
  );
}

function RepsPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin", "sales", "reps"], queryFn: () => adminCall(() => adminSalesReps()) });
  const [draft, setDraft] = useState<{ userId: string; handle: string; displayName: string }>({ userId: "", handle: "", displayName: "" });
  const save = async (v: { userId: string; handle: string; displayName: string; active: boolean; dailyTargets: { links: number; signups: number; demos: number } }) => {
    try {
      await adminCall(() => adminSalesSaveRep({ data: v }));
      toast.success("Saved.");
      setDraft({ userId: "", handle: "", displayName: "" });
      await qc.invalidateQueries({ queryKey: ["admin", "sales"] });
    } catch (e) {
      toast.error(adminError(e));
    }
  };
  const [invite, setInvite] = useState({ email: "", displayName: "", handle: "" });
  const sendInvite = async () => {
    try {
      await adminCall(() => adminSalesInviteRep({ data: invite }));
      toast.success(`Invite sent to ${invite.email}.`);
      setInvite({ email: "", displayName: "", handle: "" });
      await qc.invalidateQueries({ queryKey: ["admin", "sales"] });
    } catch (e) {
      toast.error(adminError(e));
    }
  };
  const targets = { links: 15, signups: 1, demos: 1 };
  return (
    <Panel title="Reps and targets">
      <ErrorNote error={q.error} />
      <Table head={["Name", "Handle (utm_content)", "Active", "Daily sign-ups target", ""]}>
        {(q.data?.reps ?? []).map((r) => (
          <tr key={r.user_id}>
            <Td>{r.display_name}</Td>
            <Td mono>{r.handle}</Td>
            <Td>{r.active ? "Yes" : "No"}</Td>
            <Td>{r.daily_targets?.signups ?? 1}</Td>
            <Td><Btn onClick={() => void save({ userId: r.user_id, handle: r.handle, displayName: r.display_name, active: !r.active, dailyTargets: { ...targets, ...(r.daily_targets ?? {}) } })}>{r.active ? "Deactivate" : "Activate"}</Btn></Td>
          </tr>
        ))}
      </Table>
      {(q.data?.candidates ?? []).length === 0 && (
        <div className="mt-3" data-testid="invite-rep">
          <div className="text-sm font-medium" style={{ color: ink }}>{(q.data?.reps ?? []).length ? "Add another rep" : "Add your first rep"}</div>
          {q.data?.canInvite ? (
            <>
              <div className="text-xs mt-1" style={{ color: muted }}>They get an email to set a password, then sign in at /admin/login. Their handle is their lower-case first name, the same as utm_content in their links.</div>
              <div className="flex flex-wrap gap-2 items-center mt-2">
                <input className="rounded-lg px-2 py-1.5 text-sm" style={{ border: `1px solid ${line}` }} placeholder="Work email" value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} aria-label="Work email" />
                <input className="rounded-lg px-2 py-1.5 text-sm" style={{ border: `1px solid ${line}` }} placeholder="Name" value={invite.displayName} onChange={(e) => setInvite({ ...invite, displayName: e.target.value })} aria-label="Name" />
                <input className="rounded-lg px-2 py-1.5 text-sm" style={{ border: `1px solid ${line}` }} placeholder="handle, like vaibhav" value={invite.handle} onChange={(e) => setInvite({ ...invite, handle: e.target.value })} aria-label="Handle" />
                <Btn kind="primary" disabled={!invite.email.includes("@") || invite.handle.length < 2} onClick={() => void sendInvite()}>Invite and add rep</Btn>
              </div>
            </>
          ) : (
            <div className="text-xs mt-1" style={{ color: muted }}>Ask a Super Admin to invite the person in Admin, Team with the role Sales rep. They then appear here to get a handle.</div>
          )}
        </div>
      )}
      {(q.data?.candidates ?? []).length > 0 && (
        <div className="flex flex-wrap gap-2 items-center mt-3">
          <select className="rounded-lg px-2 py-1.5 text-sm" style={{ border: `1px solid ${line}` }} value={draft.userId} onChange={(e) => setDraft({ ...draft, userId: e.target.value })} aria-label="Person with a sales role">
            <option value="">Add a person with a sales role…</option>
            {q.data!.candidates.map((c) => <option key={c.userId} value={c.userId}>{c.email}</option>)}
          </select>
          <input className="rounded-lg px-2 py-1.5 text-sm" style={{ border: `1px solid ${line}` }} placeholder="Name" value={draft.displayName} onChange={(e) => setDraft({ ...draft, displayName: e.target.value })} aria-label="Name" />
          <input className="rounded-lg px-2 py-1.5 text-sm" style={{ border: `1px solid ${line}` }} placeholder="handle, like vaibhav" value={draft.handle} onChange={(e) => setDraft({ ...draft, handle: e.target.value })} aria-label="Handle" />
          <Btn kind="primary" disabled={!draft.userId || draft.handle.length < 2} onClick={() => void save({ ...draft, active: true, dailyTargets: targets })}>Add rep</Btn>
        </div>
      )}
    </Panel>
  );
}

export default function SalesPage() {
  const qc = useQueryClient();
  const week = useMemo(() => istWeek(istDay(Date.now())), []);
  const [f, setF] = useState({ from: week.from, to: week.to, campaign: CAMPAIGN_DEFAULT, rep: "all", medium: "all" });
  const [trendRep, setTrendRep] = useState("team");
  const q = useQuery({ queryKey: ["admin", "sales", f], queryFn: () => adminCall(() => adminSalesDashboard({ data: f })), placeholderData: (p) => p });
  const d = q.data;
  const own = d?.scope === "own";
  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin", "sales"] });
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const input = "rounded-lg px-2 py-1.5 text-sm";
  const border = { border: `1px solid ${line}` };

  return (
    <div>
      <PageHead title="Sales" sub={own ? "Your sign-ups and activations." : "Sign-ups, activations and who brought them in."} action={d && d.firms.length ? <Btn onClick={() => exportCsv(d.firms, `sales-${f.from}-to-${f.to}.csv`)}>Export CSV</Btn> : undefined} />
      <Panel>
        <div className="flex flex-wrap gap-3 items-end">
          <label className="text-xs" style={{ color: muted }}>From<br /><input type="date" className={input} style={border} value={f.from} onChange={(e) => set("from")(e.target.value)} /></label>
          <label className="text-xs" style={{ color: muted }}>To<br /><input type="date" className={input} style={border} value={f.to} onChange={(e) => set("to")(e.target.value)} /></label>
          <label className="text-xs" style={{ color: muted }}>Campaign<br />
            <select className={input} style={border} value={f.campaign} onChange={(e) => set("campaign")(e.target.value)}>
              <option value={CAMPAIGN_DEFAULT}>{CAMPAIGN_DEFAULT}</option>
              <option value="ny-letter-dec26">ny-letter-dec26</option>
              <option value="all">All campaigns</option>
            </select>
          </label>
          {!own && (
            <label className="text-xs" style={{ color: muted }}>Rep<br />
              <select className={input} style={border} value={f.rep} onChange={(e) => set("rep")(e.target.value)}>
                <option value="all">Everyone</option>
                {(d?.repsList ?? []).map((r) => <option key={r.handle} value={r.handle}>{r.name}</option>)}
              </select>
            </label>
          )}
          <label className="text-xs" style={{ color: muted }}>Medium<br />
            <select className={input} style={border} value={f.medium} onChange={(e) => set("medium")(e.target.value)}>
              {MEDIA.map((m) => <option key={m} value={m}>{m === "all" ? "All mediums" : m}</option>)}
            </select>
          </label>
        </div>
      </Panel>
      <ErrorNote error={q.error} />
      {q.isLoading && <Empty>Loading…</Empty>}
      {d && (
        <>
          {d.goal && (
            <Panel title="Progress to the 31 Dec goal">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <Kpi label="Sign-ups" value={`${d.goal.signups} / ${d.goal.targetSignups}`} hint={`${d.goal.signupsPerDayNeeded} a working day needed`} />
                <Kpi label="Activated" value={`${d.goal.activated} / ${d.goal.targetActivated}`} hint={`${d.goal.activatedPerDayNeeded} a working day needed`} />
                <Kpi label="Working days left" value={d.goal.daysLeft} hint={`to ${d.goal.end}`} />
                <Kpi label="Counted" value="From 12 Dec" hint="Firms credited to a rep" />
              </div>
            </Panel>
          )}
          <Panel title="Scorecard" testId="sales-scorecard">
            <Table head={["Rep", "Sign-ups", "Target", "Activated", "Activation", "Demos booked", "Trials active", "Paid", "Best medium", "Last sign-up"]}>
              {[...d.reps, ...(d.team ? [d.team] : [])].map((r) => (
                <tr key={r.handle} style={r.handle === "team" ? { fontWeight: 600 } : undefined}>
                  <Td>{r.name}</Td>
                  <Td>{r.signups}</Td>
                  <Td>{r.target}</Td>
                  <Td>{r.activated}</Td>
                  <Td>{pct(r.activationRate)}</Td>
                  <Td>{r.demos}</Td>
                  <Td>{r.trialsActive}</Td>
                  <Td>{r.paid}</Td>
                  <Td>{r.bestMedium ?? "—"}</Td>
                  <Td>{r.lastSignupAt ? when(r.lastSignupAt) : "—"}</Td>
                </tr>
              ))}
            </Table>
            <p className="text-xs mt-2" style={{ color: muted }}>Target is the daily sign-ups target × {d.workingDays} working day{d.workingDays === 1 ? "" : "s"} (Monday to Friday) in the range.</p>
          </Panel>
          <Panel title="Day by day" action={!own ? <select aria-label="Show" className={input} style={border} value={trendRep} onChange={(e) => setTrendRep(e.target.value)}><option value="team">Team</option>{d.reps.map((r) => <option key={r.handle} value={r.handle}>{r.name}</option>)}</select> : undefined}>
            <Trend daily={d.daily} target={d.teamDailyTarget} rep={own ? (d.reps[0]?.handle ?? "team") : trendRep} />
          </Panel>
          <div className="grid md:grid-cols-2 gap-4">
            <Panel title="By medium">
              {d.media.length ? (
                <Table head={["Medium", "Sign-ups", "Activated"]}>
                  {d.media.map((m) => <tr key={m.medium}><Td>{m.medium}</Td><Td>{m.signups}</Td><Td>{m.activated}</Td></tr>)}
                </Table>
              ) : <Empty>No sign-ups in this range.</Empty>}
            </Panel>
            <Panel title="Funnel">
              <Table head={["Step", "Firms", "Dropped"]}>
                {d.funnel.map((s, i) => (
                  <tr key={s.label}><Td>{s.label}</Td><Td>{s.count}</Td><Td>{i === 0 || !d.funnel[i - 1]!.count ? "—" : pct(1 - s.count / d.funnel[i - 1]!.count)}</Td></tr>
                ))}
              </Table>
            </Panel>
          </div>
          <Panel title={`Recent sign-ups${d.firmsShown > d.firms.length ? ` (latest ${d.firms.length} of ${d.firmsShown})` : ` (${d.firmsShown})`}`}>
            {d.firms.length ? <FirmTable rows={d.firms} canManage={d.canManage} reps={d.repsList} onChanged={refresh} /> : <Empty>No credited sign-ups in this range.</Empty>}
          </Panel>
          {d.unknownHandles && d.unknownHandles.length > 0 && (
            <Panel title="Unknown handle">
              <p className="text-sm mb-2" style={{ color: muted }}>These links used a personal-link medium but a name that matches no active rep, such as a typo. They are not credited to anyone. Fix the link, or set the credit on the firm.</p>
              <Table head={["What the link said", "Firms"]}>{d.unknownHandles.map((u) => <tr key={u.raw}><Td mono>{u.raw}</Td><Td>{u.count}</Td></tr>)}</Table>
            </Panel>
          )}
          {d.unattributed && (
            <Panel title={`Unattributed (${d.unattributed.length})`}>
              <p className="text-sm mb-2" style={{ color: muted }}>No campaign tags, or tags that name no rep. Never given to anyone automatically.</p>
              {d.unattributed.length ? <FirmTable rows={d.unattributed} canManage={d.canManage} reps={d.repsList} onChanged={refresh} /> : <Empty>None in this range.</Empty>}
            </Panel>
          )}
          {d.canManage && <RepsPanel />}
          <Panel title="How to read this">
            <ul className="text-sm list-disc pl-5 space-y-1" style={{ color: muted }}>{d.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          </Panel>
        </>
      )}
    </div>
  );
}
