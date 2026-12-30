import { ReadByNote } from "../components/ReadByNote";
import { txnType, txnDirection } from "@/lib/practice/txnType";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { SheetPicker } from "../components/SheetPicker";
import { acceptPracticeStatement, chooseDocumentSheet, revealFilePassword, confirmStatementOwner, removePracticeDocument } from "@/lib/practice/practice.functions";
import { motion, AnimatePresence } from "framer-motion";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Inbox,
  LockKeyhole,
  Trash2,
  RotateCw,
  Search,
  UploadCloud,
} from "lucide-react";
import {
  Badge,
  Card,
  Drawer,
  EmptyState,
  Modal,
  PageHeader,
  SortTh,
  Tabs,
  Tone,
  V,
  formatDate,
  formatINR,
  useSort,
} from "../ui";
import { AgentStatusBadge, RowSkeleton } from "../agents";
import { IntakePanel } from "../components/IntakePanel";
import { BooksPanel } from "../components/BooksPanel";
import { StatementCheckCard } from "../components/StatementCheckCard";
import { UnlockFile } from "../components/UnlockFile";
import { IntakeBanner } from "../components/IntakeBanner";
import { isPasswordMessage } from "@/lib/practice/passwordFile";
import { SourceIcon } from "../components/BrandIcons";
import { Doc, Txn, useV2 } from "../store";
import { BulkBar, SEL_STYLES, SelectAllHeader, SelectCell, useSelection } from "../components/Selection";
import { BX_STYLES, BooksExportDrawer, SYSTEM_LABEL, SystemLogo } from "../components/BooksExport";
import type { BooksSystem } from "@/lib/practice/zohoExport";

const TONE: Record<Doc["status"], Tone> = {
  Uploading: "info",
  Queued: "neutral",
  Processing: "info",
  Parsed: "good",
  "Needs review": "warn",
  Failed: "bad",
};
const STATUS_TABS = ["Queued", "Processing", "Parsed", "Needs review", "Failed"] as const;

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });

/** The status cell: what the Extract agent is doing with this file, honestly. */
type DocRow = Doc["rows"][number];

const rowMatches = (r: DocRow, q: string) => {
  const t = q.trim().toLowerCase();
  if (!t) return true;
  return `${r.particulars} ${r.date} ${Math.abs(r.amount)} ${r.matchStatus ?? ""}`.toLowerCase().includes(t);
};

/** A spreadsheet reads a leading = + - @ as a formula: prefix those so file content can never run. */
const csvCell = (v: string | number) => {
  let t = String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

/** Totals, search and a CSV download for the rows read from a file. The totals are what an accountant checks against the statement. */
function RowTools({ rows, name, query, setQuery, totals }: { rows: DocRow[]; name: string; query: string; setQuery: (q: string) => void; totals?: { in: number; out: number; count: number } }) {
  const money = (pred: (n: number) => boolean) => rows.filter((r) => pred(r.amount)).reduce((a, r) => a + r.amount, 0);
  // The whole file when it is longer than the lines shown; otherwise the lines on screen are all of it.
  const inn = totals ? totals.in : money((n) => n > 0);
  const out = totals ? -totals.out : money((n) => n < 0);
  const shown = rows.filter((r) => rowMatches(r, query)).length;
  const download = () => {
    const head = ["Date", "Particulars", "Amount (+ in, - out)", "Recon"];
    const body = rows.map((r) => [r.date, r.particulars, r.amount.toFixed(2), r.matchStatus ?? ""].map(csvCell).join(","));
    const blob = new Blob([[head.join(","), ...body].join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${name.replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "_").slice(0, 60) || "rows"}-extracted.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  const cell = (label: string, value: string, color?: string) => (
    <div style={{ background: V.gray, borderRadius: 12, padding: "10px 12px", minWidth: 0 }}>
      <div style={{ fontSize: 11.5, color: V.muted }}>{label}</div>
      <div className="num" style={{ fontWeight: 600, fontSize: 15, color: color ?? V.ink, overflowWrap: "anywhere" }}>{value}</div>
    </div>
  );
  return (
    <div style={{ display: "grid", gap: 10 }} data-testid="row-tools">
      <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit,minmax(120px,1fr))" }}>
        {cell("Rows read", String(totals ? totals.count : rows.length))}
        {cell("Money in", formatINR(inn), V.green)}
        {cell("Money out", formatINR(Math.abs(out)), V.maroon)}
        {cell("Net", formatINR(inn + out))}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <input className="v2-input" style={{ flex: "1 1 200px", minWidth: 0 }} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search particulars, date or amount" aria-label="Search the extracted rows" />
        <button className="v2-btn v2-btn-ghost" onClick={download}><Download size={15} /> Download CSV</button>
      </div>
      {query.trim() ? <div style={{ fontSize: 12.5, color: V.muted }}>Showing {shown} of {rows.length} rows</div> : null}
    </div>
  );
}

function DocStatus({ d }: { d: Doc }) {
  if (d.status === "Uploading")
    return <AgentStatusBadge agent="extract" active label="Uploading" />;
  if (d.status === "Processing")
    return <AgentStatusBadge agent="extract" active label="Reading" />;
  if (d.status === "Queued")
    return (
      <span title="Arrived by email or WhatsApp. The Extract agent reads it on the next sync.">
        <Badge tone="neutral">Queued</Badge>
        <div style={{ fontSize: 11.5, color: V.muted, marginTop: 3 }}>Reads on next sync</div>
      </span>
    );
  if (d.status === "Failed" && isPasswordMessage(d.error))
    return (
      <span>
        <Badge tone="warn">Password needed</Badge>
        <div style={{ fontSize: 11.5, color: V.muted, marginTop: 3 }}>Open it to enter the password</div>
      </span>
    );
  if (d.status === "Failed")
    return (
      <span>
        <Badge tone="bad">Failed</Badge>
        <div style={{ fontSize: 11.5, color: d.retryAt ? V.muted : V.maroon, marginTop: 3 }}>
          {d.retryAt ? `Retrying automatically at ${clock(d.retryAt)}` : "Needs your action"}
        </div>
      </span>
    );
  if (d.register)
    return (
      <span title={d.register.note}>
        <Badge tone="good">Register</Badge>
        <div style={{ fontSize: 11.5, color: V.muted, marginTop: 3 }}>{d.register.label}</div>
      </span>
    );
  // Every row was already in the books from an earlier file: say so, not "0".
  if (d.status === "Parsed" && !d.txnCount && d.duplicateCount)
    return (
      <span>
        <Badge tone="neutral">Already received</Badge>
        <div style={{ fontSize: 11.5, color: V.muted, marginTop: 3 }}>{d.duplicateCount} duplicate{d.duplicateCount === 1 ? "" : "s"} skipped</div>
      </span>
    );
  // A bank or books file that finished with no lines at all: say so and what to do, instead of a quiet "Parsed 0".
  if (d.status === "Parsed" && (d.side === "bank" || d.side === "books") && !d.register && !(d.txnCount ?? d.rows.length) && !d.reviewCount && !d.duplicateCount)
    return (
      <span>
        <Badge tone="warn">No lines read</Badge>
        <div style={{ fontSize: 11.5, color: V.muted, marginTop: 3 }}>Nothing was found in this file. Open it, check the type, or upload it again.</div>
      </span>
    );
  // A statement whose figures do not tie is held until a partner accepts it: say "Held", the word the check card uses.
  if (d.status === "Needs review" && d.statementCheck?.hold) return <Badge tone="bad">Held</Badge>;
  // A statement whose balance does not follow is red in the list, not a quiet "Parsed": a missing line is the first thing a CA looks for.
  if (d.statementCheck?.status === "fail")
    return (
      <span title={d.statementCheck.headline}>
        <Badge tone="bad">Balance gap</Badge>
        <div style={{ fontSize: 11.5, color: V.maroon, marginTop: 3 }}>{d.status === "Parsed" ? "Parsed, " : ""}check the statement</div>
      </span>
    );
  return <Badge tone={TONE[d.status]}>{d.status}</Badge>;
}
const SOURCES = ["All sources", "Manual", "Gmail", "WhatsApp", "Zoho Books"] as const;
const ACCEPT = ".csv,.tsv,.txt,.xml,.json,.pdf,.xlsx,.xls,.jpg,.jpeg,.png,.webp";

/**
 * Documents. Firm-wide inbox when used as a page; the client's Documents tab
 * when given a clientId. Unassigned Gmail / WhatsApp arrivals are filed here.
 */
export default function DocumentsPage({
  clientId: scopedClient,
  focusDocId,
}: { clientId?: string; focusDocId?: string } = {}) {
  const {
    docs,
    clients,
    clientName,
    addDoc,
    runs,
    dismissRun,
    reprocessDoc,
    assignDoc,
    openDocument,
    period,
    refresh,
    forgetDoc,
    canSignOff,
    ensureDocRows,
  } = useV2();
  const [tab, setTab] = useState("All");
  const [holdBusy, setHoldBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [rowQuery, setRowQuery] = useState("");
  const [uploadClient, setUploadClient] = useState(
    scopedClient ?? clients[0]?.id ?? "",
  );
  const [drag, setDrag] = useState(false);
  const [sourceFilter, setSourceFilter] =
    useState<(typeof SOURCES)[number]>("All sources");
  const [query, setQuery] = useState("");
  const [assign, setAssign] = useState<{
    clientId: string;
    side: "bank" | "books" | "register" | "";
  }>({ clientId: "", side: "" });
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const scoped = scopedClient
    ? docs.filter((d) => d.clientId === scopedClient)
    : docs;
  const unassigned = scopedClient ? [] : docs.filter((d) => !d.clientId);
  const active = docs.find((d) => d.id === open) ?? null;
  // The start-up read carries only the month on screen: opening a file reads all of its lines.
  const needsRows = Boolean(active?.rowsPartial);
  useEffect(() => {
    if (open && needsRows) void ensureDocRows(open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, needsRows]);
  const rowKey = (r: { id?: string }, i: number) => r.id ?? `row-${i}`;
  const sel = useSelection(active?.rows.map(rowKey) ?? []);
  const [exportRows, setExportRows] = useState<BooksSystem | null>(null);
  const pickedRows = (active?.rows ?? []).filter((r, i) => sel.has(rowKey(r, i)));
  // Inside a client workspace the workspace itself shows the live cards.
  const extractRuns = scopedClient ? [] : runs.filter((r) => r.agent === "extract");
  const targetClient = scopedClient ?? uploadClient;

  const upload = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (!targetClient) {
      toast.error("Add a client before uploading");
      return;
    }
    Array.from(files).forEach((f) => addDoc(f.name, targetClient, "Manual", f));
    toast.success(
      `Extract agent is reading ${files.length > 1 ? `${files.length} files` : files[0].name}`,
    );
    if (fileRef.current) fileRef.current.value = "";
  };

  const q = query.trim().toLowerCase();
  const base = tab.startsWith("Unassigned")
    ? unassigned
    : scoped.filter((d) => d.clientId || scopedClient);
  const list = base.filter((d) => {
    if (tab === "Unassigned email" && d.source !== "Gmail") return false;
    if (tab === "Unassigned WhatsApp" && d.source !== "WhatsApp") return false;
    if ((STATUS_TABS as readonly string[]).includes(tab)) {
      // "Processing" also covers files still uploading in this browser.
      const st = d.status === "Uploading" ? "Processing" : d.status;
      if (st !== tab) return false;
    }
    if (sourceFilter !== "All sources" && d.source !== sourceFilter)
      return false;
    if (
      q &&
      !`${d.name} ${clientName(d.clientId)} ${d.sender ?? ""} ${d.subject ?? ""}`
        .toLowerCase()
        .includes(q)
    )
      return false;
    return true;
  });
  // Click a column heading to sort the files, or the lines of the open statement. Lines start in date order.
  const docSort = useSort(list, {
    name: (d) => d.name,
    client: (d) => (d.clientId ? clientName(d.clientId) : (d.sender ?? "")),
    source: (d) => d.source,
    status: (d) => d.status,
    rows: (d) => d.register ? d.register.entries : (d.txnCount ?? d.rows.length),
    date: (d) => d.date,
  });
  const lineSort = useSort<Txn, "date" | "particulars" | "type" | "direction" | "amount" | "status">(
    active?.rows ?? [],
    {
      date: (r) => r.date,
      particulars: (r) => r.particulars,
      type: (r) => txnType(r.particulars),
      direction: (r) => txnDirection(r.amount),
      amount: (r) => r.amount,
      status: (r) => r.matchStatus ?? "",
    },
    { key: "date", dir: "asc" },
  );
  const count = (s: Doc["status"]) =>
    scoped.filter((d) => (d.clientId || scopedClient) && d.status === s).length;

  // Files that arrived locked (by email, WhatsApp or upload): one tap opens the password box.
  const lockedDocs = scoped.filter((d) => d.status === "Failed" && isPasswordMessage(d.error));
  const openDoc = (d: Doc) => {
    setOpen(d.id);
    setRowQuery("");
    // An unassigned arrival may carry a suggestion; it is only pre-selected, never filed.
    setAssign({ clientId: d.clientId || d.suggestedClientId || "", side: d.register ? "register" : (d.side ?? "") });
  };

  // Opened from "Fix" in Needs you: show that file among the failed ones, drawer open.
  const focused = useRef(false);
  useEffect(() => {
    if (!focusDocId || focused.current) return;
    const d = docs.find((x) => x.id === focusDocId);
    if (!d) return;
    focused.current = true;
    if (d.status === "Failed") setTab("Failed");
    openDoc(d);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the file is known
  }, [focusDocId, docs]);

  const fileIt = async () => {
    if (!active || !assign.clientId) {
      toast.error("Choose the client this document belongs to");
      return;
    }
    setBusy(true);
    // A register is recognised from its columns, so it is read with detection on.
    await assignDoc(active.id, assign.clientId, assign.side === "bank" || assign.side === "books" ? assign.side : undefined);
    setBusy(false);
  };

  return (
    <>
      {!scopedClient && (
        <PageHeader
          title="Documents"
          subtitle="Extract agent. Everything that arrived, from uploads, Gmail and WhatsApp, in one inbox."
          action={
            <AgentStatusBadge
              agent="extract"
              active={extractRuns.length > 0}
              label={extractRuns.length ? "Extracting" : "Extract"}
            />
          }
        />
      )}

      <IntakePanel
        unassignedEmail={unassigned.filter((d) => d.source === "Gmail").length}
        unassignedWhatsApp={unassigned.filter((d) => d.source === "WhatsApp").length}
        onShowUnassigned={(t) => setTab(t)}
        upload={
          <div style={{ padding: scopedClient ? 16 : 20, display: "grid", gap: 14 }}>
            {!scopedClient && clients.length > 0 && (
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <label htmlFor="upload-client" style={{ fontSize: 13, color: V.body, fontWeight: 600 }}>Client</label>
                <select
                  id="upload-client"
                  className="v2-input"
                  style={{ width: "auto", minWidth: 240 }}
                  value={uploadClient}
                  onChange={(e) => setUploadClient(e.target.value)}
                >
                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div
              role="button"
              tabIndex={0}
              aria-label="Upload documents"
              onClick={() => fileRef.current?.click()}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") fileRef.current?.click(); }}
              onDragOver={(e) => {
                e.preventDefault();
                setDrag(true);
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDrag(false);
                upload(e.dataTransfer.files);
              }}
              style={{
                padding: scopedClient ? "22px 18px" : "32px 18px",
                textAlign: "center",
                cursor: "pointer",
                border: `1.5px dashed ${drag ? V.ink : "var(--v2-dash)"}`,
                borderRadius: 14,
                background: drag ? V.gray : "transparent",
                transition: "background .15s ease, border-color .15s ease",
              }}
            >
              <div style={{ width: 46, height: 46, borderRadius: 14, background: V.blue, display: "grid", placeItems: "center", margin: "0 auto 12px", color: V.brandDeep }}>
                <UploadCloud size={22} />
              </div>
              <h3 style={{ fontSize: 16 }}>Drop files here or click to choose</h3>
              <p style={{ fontSize: 13, color: V.body, marginTop: 6 }}>
                Bank statements, Tally exports, bills, GST/TDS registers, payroll and gateway reports. CSV, Excel, Tally XML, PDF and photos, up to 25 MB.
              </p>
              <p style={{ fontSize: 12, color: V.muted, marginTop: 4 }}>
                FynHelp works out what each file is. Registers are summarised and never mixed into bank reconciliation.
              </p>
              <input
                ref={fileRef}
                type="file"
                multiple
                accept={ACCEPT}
                hidden
                onChange={(e) => upload(e.target.files)}
              />
            </div>
          </div>
        }
      />

      {lockedDocs.length > 0 && (
        <div role="status" data-testid="locked-files" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", background: V.warnBg, color: V.warnFg, borderRadius: 14, padding: "12px 16px", marginBottom: 14, fontSize: 13.5 }}>
          <LockKeyhole size={18} aria-hidden="true" />
          <span style={{ flex: "1 1 240px" }}>
            {lockedDocs.length === 1 ? `${lockedDocs[0].name} needs a password to open.` : `${lockedDocs.length} files need a password to open.`}
          </span>
          <button className="v2-btn v2-btn-primary" onClick={() => openDoc(lockedDocs[0])}>Enter password</button>
        </div>
      )}

      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          {
            value: "All",
            label: "All",
            count: scoped.filter((d) => d.clientId || scopedClient).length,
          },
          ...STATUS_TABS.map((st) => ({
            value: st,
            label: st,
            count:
              st === "Processing"
                ? count("Processing") + count("Uploading")
                : count(st),
          })),
          ...(scopedClient
            ? []
            : [
                {
                  value: "Unassigned email",
                  label: "Unassigned email",
                  count: unassigned.filter((d) => d.source === "Gmail").length,
                },
                {
                  value: "Unassigned WhatsApp",
                  label: "Unassigned WhatsApp",
                  count: unassigned.filter((d) => d.source === "WhatsApp")
                    .length,
                },
              ]),
        ]}
      />

      <div
        style={{
          display: "flex",
          gap: 10,
          marginBottom: 14,
          flexWrap: "wrap",
          alignItems: "center",
        }}
      >
        <div style={{ position: "relative", flex: "1 1 240px", maxWidth: 380 }}>
          <Search
            size={15}
            style={{ position: "absolute", left: 12, top: 12, color: V.muted }}
          />
          <input
            className="v2-input"
            style={{ paddingLeft: 34 }}
            placeholder={
              scopedClient
                ? "Search file name"
                : "Search client, file or sender"
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {!tab.startsWith("Unassigned") && (
          <select
            className="v2-input"
            style={{ width: "auto", minWidth: 160 }}
            value={sourceFilter}
            onChange={(e) =>
              setSourceFilter(e.target.value as (typeof SOURCES)[number])
            }
          >
            {SOURCES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        )}
      </div>

      {list.length === 0 ? (
        tab.startsWith("Unassigned") ? (
          <EmptyState
            icon={<Inbox size={22} />}
            title="Nothing waiting to be filed"
            description={`Every ${tab === "Unassigned email" ? "email attachment" : "WhatsApp document"} was matched to a client. Anything from an unknown sender lands here so it is never filed under the wrong client.`}
          />
        ) : (
          <EmptyState
            icon={<FileText size={22} />}
            title={
              q || sourceFilter !== "All sources"
                ? "No documents match"
                : tab !== "All"
                  ? `Nothing in ${tab}`
                  : "No documents here yet"
            }
            description={
              q || sourceFilter !== "All sources"
                ? "Clear the search or source filter to see everything."
                : tab === "Failed"
                  ? "Every file was read. Files that cannot be read show here with the reason and a way to fix it."
                  : tab === "Needs review"
                    ? "No file has rows waiting for a person."
                    : tab === "Processing" || tab === "Queued"
                      ? "Nothing is being read right now."
                      : tab !== "All"
                        ? "Switch to All to see every document."
                        : "Upload a bank statement or a Tally export above and the Extract agent will read every row."
            }
          />
        )
      ) : (
        <Card style={{ padding: 0 }} className="v2-scroll">
          <table className="v2-table v2-table-stack v2-review-table" style={{ width: scopedClient ? 1000 : 1200 }}>
            <colgroup>
              <col style={{ width: 420 }} />
              {!scopedClient && <col style={{ width: 200 }} />}
              <col style={{ width: 130 }} />
              <col style={{ width: 150 }} />
              <col style={{ width: 170 }} />
              <col style={{ width: 130 }} />
            </colgroup>
            <thead>
              <tr>
                <SortTh label="File" k="name" sort={docSort.sort} toggle={docSort.toggle} />
                {!scopedClient && (
                  <SortTh label={tab.startsWith("Unassigned") ? "From" : "Client"} k="client" sort={docSort.sort} toggle={docSort.toggle} />
                )}
                <SortTh label="Source" k="source" sort={docSort.sort} toggle={docSort.toggle} />
                <SortTh label="Status" k="status" sort={docSort.sort} toggle={docSort.toggle} />
                <SortTh label="Rows" k="rows" sort={docSort.sort} toggle={docSort.toggle} />
                <SortTh label="Received" k="date" sort={docSort.sort} toggle={docSort.toggle} />
              </tr>
            </thead>
            <tbody>
              <AnimatePresence initial={false}>
                {docSort.sorted.map((d) => (
                  <motion.tr
                    key={d.id}
                    layout
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.28 }}
                    className="clickable"
                    onClick={() => openDoc(d)}
                  >
                    <td style={{ fontWeight: 600 }} title={d.status === "Failed" && d.error ? `${d.name}\n\n${d.error}` : d.name}>
                      <div className="rv-cut">{d.name}</div>
                      {d.status === "Failed" && d.error && (
                        <div className="rv-cut" style={{ fontSize: 12, color: V.maroon, fontWeight: 400, marginTop: 2 }}>
                          {d.error}
                        </div>
                      )}
                    </td>
                    {!scopedClient && (
                      <td className="rv-cut" style={{ color: V.body }}>
                        {d.clientId
                          ? clientName(d.clientId)
                          : (d.sender ?? "Unknown sender")}
                      </td>
                    )}
                    <td style={{ color: V.body }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                        <SourceIcon source={d.source} />
                        {d.source === "Manual" ? "Upload" : d.source}
                      </span>
                    </td>
                    <td>
                      <DocStatus d={d} />
                    </td>
                    <td className="num" style={{ color: V.body }}>
                      {d.register ? (d.register.entries ? `${d.register.entries} entries` : "No entries found") : !d.txnCount && d.duplicateCount ? `Already read, nothing new (${d.duplicateCount})` : (d.txnCount ?? d.rows.length)}
                      {d.reviewCount ? (
                        <span style={{ color: V.muted }}>
                          {" "}
                          +{d.reviewCount} review
                        </span>
                      ) : null}
                    </td>
                    <td className="num" style={{ color: V.body }}>
                      {formatDate(d.date)}
                    </td>
                  </motion.tr>
                ))}
              </AnimatePresence>
            </tbody>
          </table>
        </Card>
      )}

      <Drawer
        open={!!active}
        onClose={() => setOpen(null)}
        title={active?.name ?? ""}
        expandable
      >
        {active && (
          <div style={{ display: "grid", gap: 18 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Badge tone={active.status === "Needs review" && active.statementCheck?.hold ? "bad" : TONE[active.status]}>{active.status === "Needs review" && active.statementCheck?.hold ? "Held" : active.status}</Badge>
              <Badge>
                {active.clientId ? clientName(active.clientId) : "Unassigned"}
              </Badge>
              <Badge>{active.source}</Badge>
              {active.register ? (
                <Badge tone="info">{active.register.label} · reference only</Badge>
              ) : active.side && active.status !== "Failed" ? (
                <Badge tone="info">
                  {active.side === "bank" ? "Bank side" : "Books side"}
                </Badge>
              ) : null}
              {active.duplicateCount ? (
                <Badge tone="warn">
                  {active.duplicateCount} duplicate
                  {active.duplicateCount > 1 ? "s" : ""} skipped
                </Badge>
              ) : null}
              {active.keptOnReread ? (
                <Badge tone="info">
                  {active.keptOnReread.toLocaleString("en-IN")} line{active.keptOnReread > 1 ? "s" : ""} already held from the earlier read, kept as they were
                </Badge>
              ) : null}
            {active.duplicateSources?.length ? (
              <div style={{ fontSize: 12.5, color: V.body, marginTop: 6 }}>
                Already held by {active.duplicateSources.map((x) => `"${x.name}" (${x.count} line${x.count === 1 ? "" : "s"})`).join(", ")}. They are the same entries read again, so nothing is lost; the client's books hold them once.
              </div>
            ) : null}
            </div>

            {(active.sender || active.subject) && (
              <div
                style={{
                  fontSize: 13,
                  color: V.body,
                  background: V.gray,
                  borderRadius: 12,
                  padding: 12,
                }}
              >
                {active.sender && (
                  <div>
                    From <b>{active.sender}</b>
                  </div>
                )}
                {active.subject && (
                  <div style={{ marginTop: 3 }}>Subject: {active.subject}</div>
                )}
              </div>
            )}

            {active.status === "Failed" && isPasswordMessage(active.error) && (
              <UnlockFile docId={active.id} fileName={active.name} lastError={active.error} />
            )}

            {active.status === "Failed" && !isPasswordMessage(active.error) && (
              <div
                style={{
                  background: "rgba(169,56,56,.07)",
                  border: "1px solid rgba(169,56,56,.25)",
                  borderRadius: 14,
                  padding: 14,
                  fontSize: 13,
                  color: V.maroon,
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: 4 }}>Why it failed</div>
                {active.error ?? "This file could not be read."}
                <div style={{ color: V.body, marginTop: 8 }}>
                  {active.retryAt
                    ? `This looks temporary. The Extract agent will try again at ${clock(active.retryAt)} (attempt ${(active.attempts ?? 1) + 1} of 3), or retry it now.`
                    : "Retry it, or upload a clearer copy (a text PDF, CSV or Excel export reads best)."}
                </div>
              </div>
            )}

            {active.intake && active.intake.length > 0 && <IntakeBanner docId={active.id} issues={active.intake} canAsk={canSignOff} />}

            {active.passwordSaved && <SavedPassword id={active.id} allowed={canSignOff} />}

            {active.status === "Queued" && (
              <div style={{ background: V.gray, borderRadius: 14, padding: 14, fontSize: 13, color: V.body }}>
                Received and waiting for the Extract agent. It reads on the next sync, or you can read it now.
              </div>
            )}

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button
                className="v2-btn v2-btn-ghost"
                onClick={() => openDocument(active.id)}
              >
                <ExternalLink size={15} /> Open original
              </button>
              {active.status !== "Processing" && active.status !== "Uploading" && (
                <button
                  className="v2-btn v2-btn-ghost"
                  onClick={() => reprocessDoc(active.id)}
                >
                  <RotateCw size={15} />{" "}
                  {active.status === "Failed"
                    ? "Retry now"
                    : active.status === "Queued"
                      ? "Read now"
                      : "Read again"}
                </button>
              )}
            </div>

            <div>
              <label className="v2-label">
                {active.clientId ? "Filed under" : "Assign to client"}
              </label>
              {!active.clientId && active.suggestedClientId && (
                <div
                  data-testid="assign-suggestion"
                  style={{ fontSize: 12.5, color: V.body, background: V.gray, borderRadius: 12, padding: "9px 12px", marginBottom: 10 }}
                >
                  Looks like <b>{clientName(active.suggestedClientId)}</b>
                  {active.suggestedBy ? ` (matched by ${active.suggestedBy === "domain" ? "email domain" : active.suggestedBy === "gstin" ? "GSTIN in the subject" : "sender name"})` : ""}.
                  Only a certain match is filed automatically, so please confirm.
                </div>
              )}
              <div
                style={{
                  display: "grid",
                  gap: 10,
                  gridTemplateColumns: "repeat(auto-fit,minmax(min(160px, 100%), 1fr))",
                }}
              >
                <select
                  className="v2-input"
                  value={assign.clientId}
                  onChange={(e) =>
                    setAssign({ ...assign, clientId: e.target.value })
                  }
                >
                  <option value="">Choose client</option>
                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <select
                  className="v2-input"
                  value={assign.side}
                  onChange={(e) =>
                    setAssign({
                      ...assign,
                      side: e.target.value as "bank" | "books" | "register" | "",
                    })
                  }
                  aria-label="Document type"
                >
                  <option value="">Detect automatically</option>
                  <option value="bank">Bank statement</option>
                  <option value="books">Books (Tally, ledger, bills)</option>
                  <option value="register">Register or report (GST, TDS, payroll, gateway)</option>
                </select>
              </div>
              {(assign.clientId !== (active.clientId || "") ||
                (assign.side && assign.side !== (active.register ? "register" : active.side))) && (
                <button
                  className="v2-btn v2-btn-primary"
                  style={{ marginTop: 10 }}
                  disabled={busy}
                  onClick={fileIt}
                >
                  {busy
                    ? "Filing"
                    : active.clientId
                      ? "Move and read again"
                      : "File under this client"}
                </button>
              )}
              <div style={{ fontSize: 12, color: V.muted, marginTop: 6 }}>
                Filing re-reads the file under that client, so its rows join the
                right recon.
              </div>
            </div>

            {active.status !== "Processing" && active.status !== "Uploading" && (
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", margin: "0 0 12px" }}>
                <button className="v2-btn v2-btn-quiet v2-btn-sm" onClick={() => setRemoving(true)} data-testid="remove-file"><Trash2 size={14} /> Remove this file</button>
                <span style={{ fontSize: 12, color: V.muted }}>To replace a file, remove it and upload the new one. Matches that used it are reversed; the original stays stored.</span>
              </div>
            )}
            {active.sheetNames && active.sheetNames.length > 1 && active.status !== "Processing" && active.status !== "Uploading" && (
              <SheetPicker
                docId={active.id}
                current={active.sheetChoice}
                busy={holdBusy}
                onPick={(name) => {
                  setHoldBusy(true);
                  void chooseDocumentSheet({ data: { id: active.id, sheet: name } })
                    .then(() => reprocessDoc(active.id))
                    .catch((err: unknown) => toast.error(err instanceof Error ? err.message : "Could not read that sheet."))
                    .finally(() => setHoldBusy(false));
                }}
              />
            )}
            {active.statementCheck && active.side === "bank" && active.status !== "Processing" && active.status !== "Uploading" && <ReadByNote readBy={active.readBy} />}
            {active.statementCheck && active.side === "bank" && active.status !== "Processing" && active.status !== "Uploading" && <StatementCheckCard
                report={active.statementCheck}
                lineCount={active.rows.length || active.txnCount || 0}
                period={period}
                busy={holdBusy}
                onMove={(cid) => { setHoldBusy(true); void assignDoc(active.id, cid, "bank").finally(() => setHoldBusy(false)); }}
                onAccept={async (note) => {
                  try {
                    await acceptPracticeStatement({ data: { id: active.id, note } });
                    toast.success("Accepted. Every line stays exactly as read.");
                    await refresh();
                    return null;
                  } catch (e) {
                    return e instanceof Error ? e.message : "Could not accept it.";
                  }
                }}
                onConfirm={() => { setHoldBusy(true); void confirmStatementOwner({ data: { id: active.id } }).then(() => reprocessDoc(active.id)).catch((e: unknown) => toast.error(e instanceof Error ? e.message : "Could not confirm.")).finally(() => setHoldBusy(false)); }}
              />}
            {active.status === "Needs review" && active.error && /^This Tally file is for/.test(active.error) && (
              <div data-testid="company-hold" style={{ background: "rgba(169,56,56,.09)", color: "#a93838", borderRadius: 12, padding: 12, fontSize: 13.5 }}>
                <b>On hold: another company's file.</b> {active.error}
                <div style={{ marginTop: 8 }}>
                  <button className="v2-btn" disabled={holdBusy} onClick={() => { setHoldBusy(true); void confirmStatementOwner({ data: { id: active.id } }).then(() => reprocessDoc(active.id)).catch((e: unknown) => toast.error(e instanceof Error ? e.message : "Could not confirm.")).finally(() => setHoldBusy(false)); }}>It does belong to this client</button>
                </div>
              </div>
            )}
            {active.status === "Processing" || active.status === "Uploading" ? (
              <RowSkeleton rows={4} />
            ) : active.register ? (
              <div style={{ display: "grid", gap: 10 }} data-testid="register-summary">
                <div style={{ fontSize: 14, fontWeight: 600 }}>{active.register.label} · {active.register.entries} entries</div>
                <table className="v2-table">
                  <tbody>
                    {active.register.totals.map((t) => (
                      <tr key={t.label}>
                        <td>{t.label}</td>
                        <td className="num" style={{ textAlign: "right" }}>{formatINR(t.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {active.register.groups?.length ? (
                  <div style={{ fontSize: 12.5, color: V.body }}>
                    {active.register.groups.slice(0, 12).map((g) => (
                      <div key={g.key}><span className="v2-mono">{g.key}</span>: <span className="num">{formatINR(g.amount)}</span> ({g.count} line{g.count === 1 ? "" : "s"})</div>
                    ))}
                  </div>
                ) : null}
                {active.register.checks?.length ? (
                  <div style={{ display: "grid", gap: 6 }} data-testid="register-checks">
                    <div className="v2-label" style={{ marginBottom: 0 }}>Checked under Indian GST, TDS and payroll rules</div>
                    {active.register.checks.map((c) => (
                      <div key={c.label} style={{ display: "grid", gridTemplateColumns: "18px minmax(0,1fr)", gap: 8, fontSize: 12.5, alignItems: "start" }}>
                        <span style={{ color: c.ok ? V.green : V.maroon, paddingTop: 1 }}>{c.ok ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}</span>
                        <span style={{ color: c.ok ? V.body : V.ink }}><b>{c.label}.</b> {c.detail}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
                <p style={{ fontSize: 12.5, color: V.muted, margin: 0 }}>{active.register.note}</p>
              </div>
            ) : active.rows.length === 0 ? (
              <p style={{ fontSize: 13.5, color: V.body, margin: 0 }}>
                {active.reviewCount
                  ? `All ${active.reviewCount} rows from this file are waiting in the Review Queue.`
                  : active.duplicateCount
                    ? `Every row in this file was already received from an earlier file: ${active.duplicateCount} duplicate${active.duplicateCount === 1 ? "" : "s"} skipped, nothing added twice.`
                    : active.error ?? `Read, but no line with a date and an amount was found. Say what this file is (bank statement, books ledger or a report), or upload the statement itself.`}
              </p>
            ) : (
              <>
              <RowTools rows={active.rows} name={active.name} query={rowQuery} setQuery={setRowQuery} totals={active.rowsTruncated ? active.moneyTotals : undefined} />
              {active.rowsTruncated && (
                <div role="status" style={{ fontSize: 12.5, color: V.warnFg, background: V.warnBg, borderRadius: 12, padding: "9px 12px" }}>
                  Showing the first {active.rows.length.toLocaleString("en-IN")} of {(active.txnCount ?? 0).toLocaleString("en-IN")} lines. All of them are used for reconciliation.
                </div>
              )}
              <motion.table
                className="v2-table"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.35 }}
              >
                <thead>
                  <tr>
                    <SelectAllHeader sel={sel} total={active.rows.length} />
                    <SortTh label="Date" k="date" sort={lineSort.sort} toggle={lineSort.toggle} />
                    <SortTh label="Particulars" k="particulars" sort={lineSort.sort} toggle={lineSort.toggle} />
                    <SortTh label="Type" k="type" sort={lineSort.sort} toggle={lineSort.toggle} />
                    <SortTh label="In / out" k="direction" sort={lineSort.sort} toggle={lineSort.toggle} />
                    <SortTh label="Amount" k="amount" sort={lineSort.sort} toggle={lineSort.toggle} align="right" />
                    <SortTh label="Recon" k="status" sort={lineSort.sort} toggle={lineSort.toggle} />
                  </tr>
                </thead>
                <tbody>
                  {lineSort.sorted.map((r) => ({ r, i: active.rows.indexOf(r) })).filter(({ r }) => rowMatches(r, rowQuery)).map(({ r, i }) => (
                    <tr key={r.id ?? i} className={sel.has(rowKey(r, i)) ? "is-selected" : undefined}>
                      <SelectCell sel={sel} id={rowKey(r, i)} label={`${r.particulars.slice(0, 40)}, ${formatINR(r.amount)}`} />
                      <td className="num">{formatDate(r.date)}</td>
                      <td>{r.particulars}</td>
                      <td>{txnType(r.particulars)}</td>
                      <td style={{ color: r.amount < 0 ? V.maroon : V.green }}>{txnDirection(r.amount)}</td>
                      <td
                        className="num"
                        style={{
                          textAlign: "right",
                          color: r.amount < 0 ? V.maroon : V.green,
                        }}
                      >
                        {formatINR(r.amount)}
                      </td>
                      <td>
                        {r.matchStatus ? (
                          <Badge
                            tone={
                              r.matchStatus === "matched"
                                ? "good"
                                : r.matchStatus === "exception"
                                  ? "warn"
                                  : "neutral"
                            }
                          >
                            {r.matchStatus}
                          </Badge>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </motion.table>
              </>
            )}
            {active.side === "bank" && active.clientId && active.status === "Parsed" && <BooksPanel clientId={active.clientId} documentId={active.id} />}
            <style>{BX_STYLES + SEL_STYLES}</style>
            <BulkBar sel={sel} total={active.rows.length} noun={pickedRows.length === 1 ? "transaction" : "transactions"} inDrawer>
              {active.side === "bank" && active.clientId
                ? (["zoho", "tally"] as const).map((s) => (
                    <button key={s} className="bx-btn bx-sm bx-logo" style={{ minHeight: 40, padding: "4px 12px" }} aria-label={`Export selected to ${SYSTEM_LABEL[s]}`} title={`Export the selected transactions to ${SYSTEM_LABEL[s]}`} onClick={() => setExportRows(s)}>
                      <SystemLogo system={s} />
                    </button>
                  ))
                : null}
            </BulkBar>
            {active.clientId && (
              <BooksExportDrawer
                open={exportRows !== null}
                onClose={() => setExportRows(null)}
                clientId={active.clientId}
                allPeriods
                initialSystem={exportRows ?? undefined}
                lines={pickedRows.map((r, i) => ({ id: r.id ?? `row-${i}`, clientId: active.clientId, date: r.date, amount: r.amount, narration: r.particulars, side: "bank" as const, status: "open" as const }))}
              />
            )}
          </div>
        )}
      </Drawer>
      <Modal open={removing} onClose={() => (removeBusy ? undefined : setRemoving(false))} title={active ? `Remove ${active.name}?` : "Remove file"}>
        {active && (
          <>
            <p style={{ marginTop: 0, fontSize: 13, color: V.body, lineHeight: 1.6 }}>
              This takes {active.name} and the {(active.txnCount ?? active.rows.length) || 0} line{((active.txnCount ?? active.rows.length) || 0) === 1 ? "" : "s"} read from it out of {clientName(active.clientId)}. Any match that used one of those lines is reversed, and the line on the other side becomes unmatched again. The original file stays stored. {active.side === "bank" ? "Only a partner can remove a bank statement." : ""}
            </p>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 14 }}>
              <button className="bx-btn" onClick={() => setRemoving(false)} disabled={removeBusy}>Keep it</button>
              <button
                className="bx-btn bx-primary"
                disabled={removeBusy}
                onClick={async () => {
                  setRemoveBusy(true);
                  try {
                    // A large file with many matches can take a while. Never leave the button stuck: after a minute, say so and let go.
                    const r = await Promise.race([
                      removePracticeDocument({ data: { id: active.id } }),
                      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Removing is taking longer than usual. It may still finish: refresh the page in a minute to check.")), 60_000)),
                    ]);
                    toast.success(`${r.filename} removed${r.matchesReversed ? `. ${r.matchesReversed} match${r.matchesReversed === 1 ? "" : "es"} reversed.` : "."} Upload the new file, then run recon again.`, { duration: 9000 });
                    setRemoving(false);
                    setOpen(null);
                    setRemoveBusy(false);
                    // The list drops the file now; the refresh only confirms it.
                    forgetDoc(active.id);
                    void refresh();
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : "Could not remove it.");
                    // Show what is really held now: a failed removal changes nothing, a slow one may have finished.
                    void refresh();
                  } finally {
                    setRemoveBusy(false);
                  }
                }}
              >
                {removeBusy ? "Removing…" : "Remove file"}
              </button>
            </div>
          </>
        )}
      </Modal>
    </>
  );
}




/** A locked file the client sent with its password. The partner or manager can show it to open the original; each viewing is logged. */
function SavedPassword({ id, allowed }: { id: string; allowed: boolean }) {
  const [pw, setPw] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const show = async () => {
    setBusy(true);
    try {
      setPw((await revealFilePassword({ data: { id } })).password);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not show the password.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div style={{ background: V.gray, borderRadius: 14, padding: 14, fontSize: 13, color: V.body, display: "grid", gap: 8 }} data-testid="saved-password">
      <div><b>Password-protected file.</b> The client typed its password when sending it. It is stored encrypted and FynHelp uses it to read the file. To open the original yourself, show the password below. Each time it is shown is recorded.</div>
      {allowed ? (
        pw === null ? (
          <div><button className="v2-btn v2-btn-ghost" disabled={busy} onClick={() => void show()}>{busy ? "Showing…" : "Show password"}</button></div>
        ) : (
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <code style={{ fontSize: 15, padding: "4px 8px", background: V.card, borderRadius: 8, wordBreak: "break-all" }}>{pw}</code>
            <button className="v2-btn v2-btn-ghost" onClick={() => { void navigator.clipboard?.writeText(pw).then(() => toast.success("Copied")); }}>Copy</button>
            <button className="v2-btn v2-btn-ghost" onClick={() => setPw(null)}>Hide</button>
          </div>
        )
      ) : (
        <div style={{ color: V.muted }}>A partner or manager can show it.</div>
      )}
    </div>
  );
}
