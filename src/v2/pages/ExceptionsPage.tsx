import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AnimatePresence, motion } from "framer-motion";
import { ShieldCheck } from "lucide-react";
import { BulkBar, ConfirmButton, SEL_STYLES, SelectAllHeader, SelectCell, useSelection } from "../components/Selection";
import {
  Badge,
  Card,
  Drawer,
  EmptyState,
  Modal,
  PageHeader,
  Segmented,
  SortTh,
  V,
  formatDate,
  formatINR,
  useSort,
} from "../ui";
import { AgentStatusBadge } from "../agents";
import { EXCEPTION_REASONS, Exception, monthOf, useV2 } from "../store";
import { openExceptions } from "../lib/exceptions";
import { AssignControl, DueText, HandlingPanel, KindBadge, OwnTransfersPanel, OwnerChip, WorkBadge } from "../components/ExceptionHandling";
import { useExceptionWork } from "../lib/exceptionWork";
import { EXCEPTION_KINDS, KIND_LABEL, WORK_LABEL, WORK_STATUSES, belongsTo } from "@/lib/practice/exceptionKinds";
import { ZohoPostPanel } from "../components/ZohoPost";
import { BooksExportButton, BooksExportDrawer, BX_STYLES, SYSTEM_LABEL, SystemLogo, useBooksFor } from "../components/BooksExport";
import type { BooksSystem } from "@/lib/practice/zohoExport";

/**
 * Exception Queue. Cross-client as a page; the client's Exceptions tab when
 * given a clientId. Only matched transactions reach the MIS, so every open
 * item here is either matched by a person, resolved elsewhere, or ignored.
 */
export default function ExceptionsPage({
  clientId: scopedClient,
  focusTxnId,
  onFocused,
}: { clientId?: string; focusTxnId?: string; onFocused?: () => void } = {}) {
  const { exceptions, clients, clientName, setExceptionStatus, reopenException, runs, docs, period, refresh, patchExceptions, ensureAllRows } =
    useV2();
  // Matching an exception looks across months: wait on the background read of the rest of the year (usually already done).
  useEffect(() => { void ensureAllRows(); }, [ensureAllRows]);
  const work = useExceptionWork(refresh, patchExceptions as (ids: string[], p: Record<string, unknown>) => void);
  // My exceptions, the unassigned ones awaiting an owner, or all; then narrowed by kind, status and owner.
  const [tab, setTab] = useState<"mine" | "unassigned" | "all">("all");
  const [kindF, setKindF] = useState("all");
  const [statusF, setStatusF] = useState("all");
  const [ownerF, setOwnerF] = useState("all");
  // The queue follows the period in the top bar; "All periods" shows everything.
  const [scope, setScope] = useState<"period" | "all">("period");
  const [confirmAction, setConfirmAction] = useState<null | "ignore" | "reconciled_external">(null);
  const [client, setClient] = useState(scopedClient ?? "all");
  const [reason, setReason] = useState("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [exportFor, setExportFor] = useState<BooksSystem | null>(null);
  const [note, setNote] = useState("");
  const [actError, setActError] = useState<string | null>(null);

  const reconRunning = runs.some((r) => r.agent === "recon" && r.status === "running");
  const inScope = (e: (typeof exceptions)[number]) =>
    (client === "all" || e.clientId === client) && (scope === "all" || monthOf(e.date) === period);
  // Same rule as the sidebar badge: a failed bank line and its book twin are one decision.
  const allOpen = openExceptions(exceptions).filter((e) => client === "all" || e.clientId === client);
  const openInScope = allOpen.filter(inScope);
  const myId = work.me?.userId ?? "";
  const narrowed = openInScope
    .filter((e) => reason === "all" || e.reason === reason)
    .filter((e) => kindF === "all" || e.kind === kindF)
    .filter((e) => statusF === "all" || (e.workStatus ?? "open") === statusF)
    .filter((e) => ownerF === "all" || (ownerF === "none" ? !e.ownerId : e.ownerId === ownerF));
  const tabCount = (t: "mine" | "unassigned" | "all") => narrowed.filter((e) => belongsTo({ ownerId: e.ownerId ?? null }, myId, t)).length;
  const list = narrowed.filter((e) => belongsTo({ ownerId: e.ownerId ?? null }, myId, tab));
  const exSort = useSort(
    list,
    {
      client: (e) => clientName(e.clientId),
      reason: (e) => e.reason,
      kind: (e) => (e.kind ? KIND_LABEL[e.kind] : ""),
      owner: (e) => work.nameOf(e.ownerId) ?? "~",
      status: (e) => e.workStatus ?? "open",
      due: (e) => e.dueDate ?? "9999",
      side: (e) => e.side ?? "",
      narration: (e) => e.narration,
      amount: (e) => e.amount,
      date: (e) => e.date,
    },
    null,
  );
  const decided = exceptions.filter((e) => e.status !== "open" && inScope(e));
  const active = exceptions.find((e) => e.id === openId) ?? null;
  // Entries already matched elsewhere are never offered again.
  const matchedIds = useMemo(
    () => new Set(docs.flatMap((d) => d.rows).filter((r) => r.id && r.matchStatus === "matched").map((r) => r.id as string)),
    [docs],
  );
  const liveCandidates = (e: Exception) =>
    e.candidates
      .map((label, i) => ({ label, id: e.candidateIds?.[i], amount: e.candidateAmounts?.[i] }))
      .filter((c) => !c.id || !matchedIds.has(c.id))
      // Never suggest an entry at less than half or more than double the amount (stored before this rule).
      .filter((c) => c.amount === undefined || !e.amount || (Math.abs(c.amount) / Math.abs(e.amount) >= 0.5 && Math.abs(c.amount) / Math.abs(e.amount) <= 2));

  // Any other unmatched entry on the opposite side, same direction, for a manual match.
  const others = useMemo(() => {
    if (!active) return [];
    const wantSide = active.side === "books" ? "bank" : "books";
    const suggested = new Set(active.candidateIds ?? []);
    return docs
      .filter((d) => d.clientId === active.clientId)
      .flatMap((d) => d.rows)
      .filter(
        (r) =>
          r.id &&
          r.side === wantSide &&
          (r.matchStatus === "unmatched" || r.matchStatus === "exception") &&
          Math.sign(r.amount) === Math.sign(active.amount) &&
          !suggested.has(r.id),
      )
      .sort(
        (a, b) =>
          Math.abs(Math.abs(a.amount) - Math.abs(active.amount)) -
          Math.abs(Math.abs(b.amount) - Math.abs(active.amount)),
      )
      .slice(0, 25);
  }, [active, docs]);

  const openItem = (e: Exception) => {
    setOpenId(e.id);
    setPicked(liveCandidates(e).filter((c) => c.id).slice(0, 1).map((c) => c.id as string));
    setNote("");
    setActError(null);
  };
  // Opened from a line elsewhere (Recon tab "Match"): open that line's drawer straight away.
  useEffect(() => {
    if (!focusTxnId) return;
    const open = exceptions.filter((e) => e.status === "open");
    const hit = open.find((e) => e.txnId === focusTxnId) ?? open.find((e) => e.candidateIds?.includes(focusTxnId));
    if (hit) {
      if (monthOf(hit.date) !== period) setScope("all");
      openItem(hit);
    }
    onFocused?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTxnId]);
  const toggle = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const close = () => {
    setOpenId(null);
    setConfirmAction(null);
  };

  // What the picked entries add up to against this line.
  const amountOf = (id: string) => {
    if (!active) return 0;
    const i = active.candidateIds?.indexOf(id) ?? -1;
    if (i >= 0 && active.candidateAmounts?.[i] !== undefined) return Math.abs(active.candidateAmounts[i]);
    const row = docs.flatMap((d) => d.rows).find((r) => r.id === id);
    return Math.abs(row?.amount ?? 0);
  };
  const pickedTotal = picked.reduce((s, id) => s + amountOf(id), 0);
  const difference = active ? Math.round((Math.abs(active.amount) - pickedTotal) * 100) / 100 : 0;
  const differs = picked.length > 0 && Math.abs(difference) >= 0.01;

  const act = async (
    e: Exception,
    action: "match" | "reconciled_external" | "ignore",
    ids?: string[],
  ) => {
    if (action === "match" && !ids?.length) {
      toast.error("Pick the entry this matches");
      return;
    }
    if (action === "match" && differs && !note.trim()) {
      toast.error("Add a note saying why the amounts differ");
      return;
    }
    if (action !== "match" && !note.trim()) {
      toast.error("Add a short note for the audit trail");
      return;
    }
    // Close at once so the result (and its Undo) is in view; reopen with the reason if it is refused.
    const keepNote = note;
    const keepPicked = picked;
    close();
    const error = await setExceptionStatus(
      e.id,
      action === "ignore" ? "ignored" : "resolved",
      action === "ignore"
        ? { note: keepNote }
        : { action, counterpartIds: ids, note: keepNote || undefined, allowDifference: action === "match" && differs },
    );
    if (error) {
      setOpenId(e.id);
      setNote(keepNote);
      setPicked(keepPicked);
      setActError(error);
      return;
    }
    toast.success(
      action === "match"
        ? "Matched. It now counts in the MIS."
        : action === "ignore"
          ? "Ignored. It stays out of the MIS."
          : "Marked as reconciled outside FynHelp.",
      { action: { label: "Undo", onClick: () => void reopenException(e.id) }, duration: 8000 },
    );
  };
  // Matching from the table is only offered when the suggestion is for the same amount.
  const safeMatch = (e: Exception) => {
    const c = liveCandidates(e)[0];
    return Boolean(c?.id) && c.amount !== undefined && Math.abs(Math.abs(c.amount) - Math.abs(e.amount)) < 0.01;
  };

  const sel = useSelection(list.map((e) => e.id));
  const selected = list.filter((e) => sel.has(e.id));
  const selectedClients = new Set(selected.map((e) => e.clientId));
  const [bulk, setBulk] = useState<null | "ignore" | "reconciled_external">(null);
  const [bulkNote, setBulkNote] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkExport, setBulkExport] = useState<BooksSystem | null>(null);
  const matchable = selected.filter((e) => safeMatch(e));
  /** Runs one decision per selected line, one after the other, then offers a single Undo for all of them. */
  const runBulk = async (rows: Exception[], make: (e: Exception) => Parameters<typeof setExceptionStatus>, done: string) => {
    setBulkBusy(true);
    const closed: string[] = [];
    let failed = 0;
    for (const e of rows) {
      const err = await setExceptionStatus(...make(e));
      if (err) failed++;
      else closed.push(e.id);
    }
    setBulkBusy(false);
    sel.clear();
    if (closed.length)
      toast.success(`${closed.length} ${done}${failed ? `. ${failed} could not be changed and stay open.` : "."}`, {
        action: { label: "Undo", onClick: () => void closed.reduce((p, id) => p.then(() => reopenException(id)), Promise.resolve()) },
        duration: 10000,
      });
    else if (failed) toast.error(`None of the ${failed} lines could be changed.`);
  };

  return (
    <>
      <style>{BX_STYLES + SEL_STYLES}</style>
      {!scopedClient && (
        <PageHeader
          title="Exception Queue"
          subtitle="Lines the Recon agent could not settle on its own. Separate from the Review Queue."
          action={
            <AgentStatusBadge
              agent="recon"
              active={reconRunning}
              label={
                reconRunning ? "Matching transactions" : `${list.length} open`
              }
            />
          }
        />
      )}

      <OwnTransfersPanel clientId={scopedClient} refresh={refresh} />

      <div style={{ marginBottom: 12 }}>
        <Segmented
          label="Whose exceptions"
          value={tab}
          onChange={(v) => setTab(v)}
          options={[
            { value: "mine", label: "My exceptions", count: tabCount("mine") },
            { value: "unassigned", label: "Unassigned", count: tabCount("unassigned") },
            { value: "all", label: "All", count: tabCount("all") },
          ]}
        />
      </div>

      <div
        style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap" }}
      >
        {!scopedClient && (
          <select
            className="v2-input"
            style={{ width: "auto", minWidth: 200 }}
            value={client}
            onChange={(e) => setClient(e.target.value)}
          >
            <option value="all">All clients</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <select
          className="v2-input"
          style={{ width: "auto", minWidth: 180 }}
          value={scope}
          onChange={(e) => setScope(e.target.value as "period" | "all")}
          aria-label="Period"
        >
          <option value="period">{period} · {allOpen.filter((e) => monthOf(e.date) === period).length} open</option>
          <option value="all">All periods · {allOpen.length} open</option>
        </select>
        <select
          className="v2-input"
          style={{ width: "auto", minWidth: 200 }}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        >
          <option value="all">All reason codes</option>
          {EXCEPTION_REASONS.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <select className="v2-input" style={{ width: "auto", minWidth: 190 }} value={kindF} onChange={(e) => setKindF(e.target.value)} aria-label="Type of exception">
          <option value="all">All types</option>
          {EXCEPTION_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
        <select className="v2-input" style={{ width: "auto", minWidth: 150 }} value={statusF} onChange={(e) => setStatusF(e.target.value)} aria-label="Status">
          <option value="all">Any status</option>
          {WORK_STATUSES.filter((x) => x !== "resolved").map((x) => <option key={x} value={x}>{WORK_LABEL[x]}</option>)}
        </select>
        <select className="v2-input" style={{ width: "auto", minWidth: 160 }} value={ownerF} onChange={(e) => setOwnerF(e.target.value)} aria-label="Owner">
          <option value="all">Any owner</option>
          <option value="none">Unassigned</option>
          {work.members.map((m) => <option key={m.userId} value={m.userId}>{m.isYou ? `${m.name} (you)` : m.name}</option>)}
        </select>
        <span style={{ marginLeft: "auto" }}>
          <BooksExportButton clientId={client} allPeriods={scope === "all"} />
        </span>
      </div>

      {list.length === 0 ? (
        <EmptyState
          icon={<ShieldCheck size={22} />}
          title={tab === "mine" ? "Nothing is assigned to you" : tab === "unassigned" ? "Every open exception has an owner" : scope === "period" ? `No open exceptions in ${period}` : "No open exceptions"}
          description={
            reason !== "all"
              ? "Nothing open with this reason code."
              : decided.length
                ? `${decided.filter((d) => d.status === "resolved").length} matched or resolved and ${decided.filter((d) => d.status === "ignored").length} ignored${scope === "period" ? ` in ${period}` : ""}. Ignored lines stay out of the MIS.`
                : "Anything the Recon agent cannot settle appears here with a reason code."
          }
        />
      ) : (
        <Card style={{ padding: 0 }} className="v2-scroll">
          <table className="v2-table v2-table-stack v2-review-table" style={{ width: scopedClient ? 1856 : 2036 }}>
            <colgroup>
              <col style={{ width: 48 }} />
              {!scopedClient && <col style={{ width: 180 }} />}
              <col style={{ width: 230 }} />
              <col style={{ width: 80 }} />
              <col style={{ width: 420 }} />
              <col style={{ width: 140 }} />
              <col style={{ width: 118 }} />
              <col style={{ width: 260 }} />
              <col style={{ width: 150 }} />
              <col style={{ width: 150 }} />
              <col style={{ width: 130 }} />
              <col style={{ width: 160 }} />
            </colgroup>
            <thead>
              <tr>
                <SelectAllHeader sel={sel} total={list.length} />
                {!scopedClient && <SortTh label="Client" k="client" sort={exSort.sort} toggle={exSort.toggle} />}
                <SortTh label="Type" k="kind" sort={exSort.sort} toggle={exSort.toggle} />
                <SortTh label="Side" k="side" sort={exSort.sort} toggle={exSort.toggle} />
                <SortTh label="Narration" k="narration" sort={exSort.sort} toggle={exSort.toggle} />
                <SortTh label="Amount" k="amount" sort={exSort.sort} toggle={exSort.toggle} align="right" />
                <SortTh label="Date" k="date" sort={exSort.sort} toggle={exSort.toggle} />
                <th>Best candidate</th>
                <SortTh label="Owner" k="owner" sort={exSort.sort} toggle={exSort.toggle} />
                <SortTh label="Status" k="status" sort={exSort.sort} toggle={exSort.toggle} />
                <SortTh label="Due" k="due" sort={exSort.sort} toggle={exSort.toggle} />
                <th className="v2-sticky-end" />
              </tr>
            </thead>
            <tbody>
              <AnimatePresence initial={false}>
                {exSort.sorted.map((e) => (
                  <motion.tr
                    key={e.id}
                    layout
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0, x: 24 }}
                    transition={{ duration: 0.28 }}
                    className={`clickable${sel.has(e.id) ? " is-selected" : ""}`}
                    onClick={() => openItem(e)}
                  >
                    <SelectCell sel={sel} id={e.id} label={`${e.narration.slice(0, 40)}, ${formatINR(e.amount)}`} />
                    {!scopedClient && (
                      <td className="rv-cut" style={{ fontWeight: 600 }} title={clientName(e.clientId)}>
                        {clientName(e.clientId)}
                      </td>
                    )}
                    <td className="rv-nowrap">
                      {e.kind ? <KindBadge e={e} /> : <Badge tone="warn">{e.reason}</Badge>}{e.precedent && <span title="The Recon agent learned a decision for this line" style={{ marginLeft: 6 }}><Badge tone="info">Learned</Badge></span>}
                      <div style={{ fontSize: 11.5, color: V.muted, marginTop: 3 }}>{e.reason}</div>
                    </td>
                    <td style={{ color: V.body }}>
                      {e.side === "books" ? "Books" : "Bank"}
                    </td>
                    <td style={{ color: V.body }} title={`${e.narration}${e.detail ? `\n\n${e.detail}` : ""}`}>
                      <div className="rv-cut v2-mono" style={{ fontSize: 13 }}>{e.narration}</div>
                      {e.detail && <div className="rv-cut" style={{ fontSize: 11.5, color: V.muted, marginTop: 2 }}>{e.detail}</div>}
                    </td>
                    <td
                      className="num rv-nowrap"
                      style={{ textAlign: "right", fontWeight: 600, color: e.amount < 0 ? V.maroon : V.green }}
                    >
                      {formatINR(e.amount)}
                    </td>
                    <td className="num rv-nowrap" style={{ color: V.body }}>
                      {formatDate(e.date)}
                    </td>
                    <td style={{ color: V.body, fontSize: 12.5 }} title={liveCandidates(e)[0]?.label ?? ""}>
                      <div className="rv-cut2">{liveCandidates(e)[0]?.label ?? "No candidate found"}</div>
                    </td>
                    <td><OwnerChip name={work.nameOf(e.ownerId)} you={Boolean(e.ownerId) && e.ownerId === myId} /></td>
                    <td><WorkBadge e={e} /></td>
                    <td><DueText date={e.dueDate} /></td>
                    <td className="v2-sticky-end">
                      <div
                        style={{
                          display: "flex",
                          gap: 7,
                          justifyContent: "flex-end",
                        }}
                        onClick={(ev) => ev.stopPropagation()}
                      >
                        {safeMatch(e) && (
                          <button
                            className="bx-btn bx-sm bx-primary"
                            title="Match with the suggested entry (same amount)"
                            onClick={() => void act(e, "match", [liveCandidates(e)[0].id as string])}
                          >
                            Match
                          </button>
                        )}
                        <button
                          className="bx-btn bx-sm"
                          onClick={() => openItem(e)}
                        >
                          Decide
                        </button>
                      </div>
                    </td>
                  </motion.tr>
                ))}
              </AnimatePresence>
            </tbody>
          </table>
        </Card>
      )}

      <Drawer open={!!active} onClose={close} title="Resolve exception">
        {active && (
          <div style={{ display: "grid", gap: 18 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Badge tone="warn">{active.reason}</Badge>
              <Badge>{clientName(active.clientId)}</Badge>
              <Badge tone="info">
                {active.side === "books" ? "Books entry" : "Bank line"}
              </Badge>
              {active.stage && <Badge>Reached {active.stage} stage</Badge>}
            </div>
            <div style={{ background: V.gray, borderRadius: 14, padding: 14 }}>
              <div style={{ fontWeight: 600 }}>{active.narration}</div>
              <div
                className="num"
                style={{
                  marginTop: 4,
                  color: active.amount < 0 ? V.maroon : V.green,
                }}
              >
                {formatINR(active.amount)} on {formatDate(active.date)}
              </div>
              {active.detail && (
                <div style={{ fontSize: 13, color: V.body, marginTop: 8 }}>
                  {active.detail}
                </div>
              )}
            </div>

            <HandlingPanel ex={active} work={work} role={work.me?.role ?? "junior"} />

            {active.status === "open" && active.side !== "books" && <ExportHint clientId={active.clientId} onOpen={(sys) => setExportFor(sys)} />}
            {active.status === "open" && <ZohoPostPanel clientId={active.clientId} txnId={active.txnId} side={active.side} open={!!active} />}

            <div>
              <label className="v2-label">Suggested by the Recon agent</label>
              {liveCandidates(active).length === 0 ? (
                <div style={{ fontSize: 13, color: V.muted }}>
                  {active.candidates.length ? "The suggested entry has since been matched to another line. Pick from the other entries below." : "No close candidate was found."}
                </div>
              ) : (
                <div style={{ display: "grid", gap: 8 }}>
                  {liveCandidates(active).slice(0, 3).map(({ label: c, id }) => {
                    return (
                      <label
                        key={c}
                        style={{
                          display: "flex",
                          gap: 10,
                          alignItems: "flex-start",
                          background: V.gray,
                          borderRadius: 12,
                          padding: 10,
                          cursor: id ? "pointer" : "default",
                          fontSize: 13,
                        }}
                      >
                        {id && (
                          <input
                            type="checkbox"
                            checked={picked.includes(id)}
                            onChange={() => toggle(id)}
                            style={{ marginTop: 3 }}
                          />
                        )}
                        <span>{c}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            {others.length > 0 && (
              <div>
                <label className="v2-label">
                  Other unmatched{" "}
                  {active.side === "books" ? "bank lines" : "book entries"}
                </label>
                <div
                  style={{
                    display: "grid",
                    gap: 6,
                    maxHeight: 240,
                    overflowY: "auto",
                  }}
                >
                  {others.map((r) => (
                    <label
                      key={r.id}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "auto auto minmax(0,1fr) auto",
                        gap: 10,
                        alignItems: "center",
                        fontSize: 12.5,
                        padding: "6px 4px",
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={picked.includes(r.id!)}
                        onChange={() => toggle(r.id!)}
                      />
                      <span className="num" style={{ color: V.muted }}>
                        {formatDate(r.date)}
                      </span>
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {r.particulars}
                      </span>
                      <span
                        className="num"
                        style={{ color: r.amount < 0 ? V.maroon : V.green }}
                      >
                        {formatINR(r.amount)}
                      </span>
                    </label>
                  ))}
                </div>
                <div style={{ fontSize: 12, color: V.muted, marginTop: 6 }}>
                  {active.side === "books"
                    ? "Pick every bank line that paid this entry (part payments)."
                    : "Pick more than one book entry when one payment covers several bills."}
                </div>
              </div>
            )}

            {differs && (
              <div role="alert" style={{ background: V.warnBg, color: V.warnFg, borderRadius: 12, padding: "10px 12px", fontSize: 13 }}>
                The picked {picked.length > 1 ? "entries add up to" : "entry is"} {formatINR(pickedTotal)}, a difference of {formatINR(Math.abs(difference))}.
                Pick the other part of the payment, or write why the amounts differ to match anyway.
              </div>
            )}

            <div>
              <label className="v2-label">Note (kept on the audit trail){differs || confirmAction ? " · required" : ""}</label>
              <input
                className="v2-input"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. part payment against invoice 1042"
              />
            </div>

            {active.precedent && (
              <div data-testid="learned-decision" style={{ background: V.cream, borderLeft: `3px solid ${V.brand}`, borderRadius: 12, padding: "10px 12px", fontSize: 13, display: "grid", gap: 8 }}>
                <div>
                  <b>Learned from your team:</b> {active.precedent.by ? <><b>{active.precedent.by}</b> </> : "this line was "}{active.precedent.by ? (active.precedent.action === "ignore" ? "ignored this line" : "marked this line reconciled elsewhere") : (active.precedent.action === "ignore" ? "ignored" : "marked reconciled elsewhere")}
                  {active.precedent.times > 1 ? ` ${active.precedent.times} times` : ""}, last on {formatDate(active.precedent.at.slice(0, 10))}
                  {active.precedent.note ? <> with the note "{active.precedent.note}"</> : null}. Nothing is applied until you confirm.
                </div>
                <div>
                  <button
                    className="v2-btn v2-btn-quiet"
                    onClick={() => {
                      setNote(active.precedent!.note || "Same as last month");
                      setConfirmAction(active.precedent!.action === "ignore" ? "ignore" : "reconciled_external");
                    }}
                  >
                    Use the same decision
                  </button>
                </div>
              </div>
            )}

            {actError && (
              <div role="alert" data-testid="exception-error" style={{ background: V.warnBg, color: V.maroon, borderRadius: 12, padding: "10px 12px", fontSize: 13 }}>
                Not saved: {actError}
              </div>
            )}

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {confirmAction ? (
                <>
                  <div style={{ width: "100%", fontSize: 13, color: V.body }}>
                    {confirmAction === "ignore"
                      ? "Ignore this line? It stays out of the MIS. You can undo for a few seconds after."
                      : "Mark this line as reconciled outside FynHelp? It will count as reconciled."}
                  </div>
                  <button className="v2-btn v2-btn-primary" disabled={!note.trim()} onClick={() => void act(active, confirmAction)}>
                    {confirmAction === "ignore" ? "Ignore line" : "Mark reconciled"}
                  </button>
                  <button className="v2-btn v2-btn-quiet" onClick={() => setConfirmAction(null)}>Cancel</button>
                </>
              ) : (
                <>
                  <button
                    className="v2-btn v2-btn-primary"
                    disabled={picked.length === 0 || (differs && !note.trim())}
                    onClick={() => void act(active, "match", picked)}
                  >
                    {differs ? "Match with difference" : `Match ${picked.length > 1 ? `${picked.length} entries` : "selected"}`}
                  </button>
                  <button className="v2-btn v2-btn-ghost" onClick={() => setConfirmAction("reconciled_external")}>
                    Reconciled elsewhere
                  </button>
                  <button className="v2-btn v2-btn-ghost" onClick={() => setConfirmAction("ignore")}>
                    Ignore
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </Drawer>
      <BulkBar sel={sel} total={list.length} noun={selected.length === 1 ? "line" : "lines"}>
        <AssignControl ids={selected.map((e) => e.id)} work={work} onDone={() => sel.clear()} />
        <button
          className="bx-btn bx-sm bx-primary"
          disabled={bulkBusy || matchable.length === 0}
          title={matchable.length ? "Match each line with its same-amount suggestion" : "None of the selected lines has a same-amount suggestion"}
          onClick={() =>
            void runBulk(matchable, (e) => [e.id, "resolved", { action: "match", counterpartIds: [liveCandidates(e)[0]!.id as string] }], "matched. They now count in the MIS")
          }
        >
          Match suggested ({matchable.length})
        </button>
        <button className="bx-btn bx-sm" disabled={bulkBusy} onClick={() => setBulk("reconciled_external")}>
          Reconciled elsewhere
        </button>
        <button className="bx-btn bx-sm" disabled={bulkBusy} onClick={() => setBulk("ignore")}>
          Ignore
        </button>
        {(["zoho", "tally"] as const).map((s) => (
          <button
            key={s}
            className="bx-btn bx-sm bx-logo"
            style={{ minHeight: 40, padding: "4px 12px" }}
            // Never a silent dead button: say why nothing opens.
            aria-disabled={selectedClients.size !== 1 || selected.every((e) => e.side === "books")}
            aria-label={`Export selected to ${SYSTEM_LABEL[s]}`}
            title={selectedClients.size !== 1 ? "Select lines from one client to export" : `Export selected to ${SYSTEM_LABEL[s]}`}
            onClick={() => {
              if (selectedClients.size !== 1) return void toast.info("Select lines from one client first. An export is for one client at a time.");
              if (selected.every((e) => e.side === "books")) return void toast.info(`Only bank lines can be exported to ${SYSTEM_LABEL[s]}. The lines you selected are from the books, so there is nothing missing to export.`);
              setBulkExport(s);
            }}
          >
            <SystemLogo system={s} />
          </button>
        ))}
      </BulkBar>
      <Modal open={bulk !== null} onClose={() => (bulkBusy ? undefined : setBulk(null))} title={bulk === "ignore" ? `Ignore ${selected.length} lines` : `Mark ${selected.length} lines reconciled elsewhere`}>
        <p style={{ fontSize: 13, color: V.muted, lineHeight: 1.6, marginTop: 0 }}>
          {bulk === "ignore" ? "Ignored lines stay out of the MIS." : "These were settled outside FynHelp, so they leave the queue."} The note below goes in the audit trail for every line, and you can undo the whole batch afterwards.
        </p>
        <label className="v2-label" htmlFor="bulk-note">Note (required)</label>
        <textarea id="bulk-note" className="v2-input" rows={3} value={bulkNote} onChange={(e) => setBulkNote(e.target.value)} placeholder="e.g. Cleared in Zoho on 5 Oct" autoFocus />
        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 14 }}>
          <button className="bx-btn" onClick={() => setBulk(null)} disabled={bulkBusy}>Cancel</button>
          <button
            className="bx-btn bx-primary"
            disabled={bulkBusy || !bulkNote.trim()}
            onClick={async () => {
              const kind = bulk!;
              const note = bulkNote.trim();
              await runBulk(
                selected,
                (e) => (kind === "ignore" ? [e.id, "ignored", { note }] : [e.id, "resolved", { action: "reconciled_external", note }]),
                kind === "ignore" ? "ignored. They stay out of the MIS" : "marked reconciled outside FynHelp",
              );
              setBulk(null);
              setBulkNote("");
            }}
          >
            {bulkBusy ? "Working…" : `Apply to ${selected.length}`}
          </button>
        </div>
      </Modal>
      {selectedClients.size === 1 && (
        <BooksExportDrawer open={bulkExport !== null} onClose={() => setBulkExport(null)} clientId={[...selectedClients][0]!} allPeriods initialSystem={bulkExport ?? undefined} onlyIds={selected.map((e) => e.id)} />
      )}
      {active && <BooksExportDrawer open={exportFor !== null} onClose={() => setExportFor(null)} clientId={active.clientId} allPeriods={scope === "all"} initialSystem={exportFor ?? undefined} similarTo={{ amount: active.amount, narration: active.narration }} />}
    </>
  );
}

/** Inside an exception: one button per connected books system, with its logo. */
function ExportHint({ clientId, onOpen }: { clientId: string; onOpen: (s: BooksSystem) => void }) {
  const connected = useBooksFor(clientId);
  const shown: BooksSystem[] = connected.length ? connected : ["zoho", "tally"];
  if (!connected.ready) return null;
  return (
    <div className="bx-hint" role="note">
      <style>{BX_STYLES}</style>
      <strong>Not in the books yet?</strong>
      <p>Add it in {shown.map((s) => SYSTEM_LABEL[s]).join(" or ")}, or export this line and the ones like it as a file ready to import. Tap the logo:</p>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        {shown.map((s) => (
          <button key={s} className="bx-btn bx-logo" onClick={() => onOpen(s)} aria-label={`Export this and similar lines to ${SYSTEM_LABEL[s]}`} title={`Export this and similar lines to ${SYSTEM_LABEL[s]}`}>
            <SystemLogo system={s} />
          </button>
        ))}
      </div>
    </div>
  );
}
