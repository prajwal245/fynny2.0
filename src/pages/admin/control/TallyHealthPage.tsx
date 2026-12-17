import { useQuery } from "@tanstack/react-query";
import { adminTallyHealth } from "@/lib/admin/admin.functions";
import { adminCall } from "@/components/admin/adminClient";
import { Empty, ErrorNote, Kpi, PageHead, Panel, Pill, Table, Td, muted, when } from "./ui";

const TONE = { ok: "good", watch: "warn", act: "bad" } as const;
const WORD = { ok: "Healthy", watch: "Watch", act: "Act now" } as const;

export default function TallyHealthPage() {
  const q = useQuery({
    queryKey: ["admin", "tally-health"],
    queryFn: () => adminCall(() => adminTallyHealth()),
    refetchInterval: 30_000,
  });
  const d = q.data;
  return (
    <div>
      <PageHead title="Tally health" sub="Every Tally connector across all firms: the version it runs, when it last checked in, whether its companies are linked and their year known, and approved entries that are stuck. Worst first." />
      <ErrorNote error={q.error} />
      {d && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-4" data-testid="tally-health-kpis">
          <Kpi label="Connectors" value={d.summary.connectors} hint={`Latest version ${d.latest}`} />
          <Kpi label="Act now" value={d.summary.act} />
          <Kpi label="Watch" value={d.summary.watch} />
          <Kpi label="Entries stuck" value={d.summary.stuck} hint="Approved, waiting over 30 minutes" />
          <Kpi label="Entries held" value={d.summary.held} hint="Need a check against Tally" />
        </div>
      )}
      <Panel>
        {d && d.rows.length === 0 && <Empty>No active Tally connectors yet.</Empty>}
        {!!d?.rows.length && (
          <Table head={["Status", "Firm", "Connector", "Version", "Last seen", "Companies", "Stuck", "Held", "Why"]} testId="tally-health-table">
            {d.rows.map((r) => (
              <tr key={r.connectorId}>
                <Td><Pill tone={TONE[r.level]}>{WORD[r.level]}</Pill></Td>
                <Td>{r.firm}</Td>
                <Td>{r.name}</Td>
                <Td>{r.version ?? "unknown"}{r.outdated && <div className="text-xs" style={{ color: muted }}>old</div>}</Td>
                <Td>{r.lastSeenAt ? when(r.lastSeenAt) : "never"}</Td>
                <Td>{r.companies}<div className="text-xs" style={{ color: muted }}>{r.unlinked} unlinked · {r.yearUnknown} no year</div></Td>
                <Td>{r.stuck}</Td>
                <Td>{r.held}</Td>
                <Td><span className="text-xs">{r.reasons.join("; ") || "All clear"}</span></Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
    </div>
  );
}
