"use client";

/*
 * DPMS Task 04B screens: data explorer and totals, lineage, source coverage, imports (CSV and Excel, with preview,
 * verification and history), connection settings and field mapping, Marketing CPL/CPQL readiness, integration
 * readiness and alerts. Every number and every decision is the server's; these screens only show and ask.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BellRing, ChevronRight, FileSpreadsheet, GitBranch, Plus, RefreshCw, Upload } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { EmptyState, Notice, QueryState, Stat, selectClass } from "@/components/dpms/parts";
import { day, get, when } from "@/components/dpms/api";
import { Field, FormCard, ReasonAction, post, put, useWrite } from "@/components/dpms/dataParts";
import {
  ALERT_KIND, EXCEPTION_LABEL, QUALITY, READINESS, STAGE,
  type AdapterInfo, type AlertRule, type Batch, type CoverageRow, type Lineage, type MarketingReadiness, type MetricCoverage, type MetricGroup,
  type Observation, type ObservationPage, type RaisedAlert, type Readiness, type Snapshot, type Source, type Totals,
} from "@/components/dpms/dataApi";

const th = "py-2 pr-3 font-normal";
const COVERAGE: Record<string, { label: string; variant: "success" | "warning" | "outline" }> = {
  COMPLETE: { label: "Coverage complete", variant: "success" },
  ACCEPTED: { label: "Gap accepted", variant: "outline" },
  INCOMPLETE: { label: "Coverage incomplete", variant: "warning" },
};

/** Why a value does or doesn't count, in one badge. */
function Counts({ o }: { o: Observation }) {
  if (o.official) return <Badge variant="success">Counts officially</Badge>;
  return <span className="text-xs text-muted-foreground"><Badge variant="outline">Doesn&apos;t count</Badge> {o.whyNotOfficial}</span>;
}

/* ── Data explorer, totals and lineage ────────────────────────────────────── */

export function ExplorerTab() {
  const metrics = useQuery({ queryKey: ["dpms", "data", "metrics"], queryFn: () => get<MetricGroup[]>("/data/metrics") });
  const sources = useQuery({ queryKey: ["dpms", "data", "sources"], queryFn: () => get<Source[]>("/data/sources") });
  const snap = useQuery({ queryKey: ["dpms", "data", "snapshot"], queryFn: () => get<Snapshot>("/data/snapshot") });
  const [f, setF] = useState({ metric: "", source: "", view: "visible", official: "", quality: "", from: "", to: "", campaign: "", asOfSeq: "" });
  const [cursors, setCursors] = useState<string[]>([]);
  const [groupBy, setGroupBy] = useState("none");
  const [open, setOpen] = useState<string | null>(null);
  const params = Object.fromEntries(Object.entries({ ...f, cursor: cursors.at(-1), limit: "50" }).filter(([, v]) => v)) as Record<string, string>;
  const page = useQuery({ queryKey: ["dpms", "data", "observations", params], queryFn: () => get<ObservationPage>("/data/observations", params) });
  const totals = useQuery({
    queryKey: ["dpms", "data", "aggregate", f.metric, f.source, f.from, f.to, f.asOfSeq, groupBy],
    enabled: !!f.metric,
    queryFn: () => Promise.all(["true", "false"].map((official) => get<Totals>("/data/aggregate", Object.fromEntries(Object.entries({ metric: f.metric, source: f.source, from: f.from, to: f.to, asOfSeq: f.asOfSeq, groupBy, official }).filter(([, v]) => v)) as Record<string, string>))),
  });
  const set = (k: keyof typeof f, v: string) => { setF({ ...f, [k]: v }); setCursors([]); };
  const [off, all] = totals.data ?? [];
  return (
    <div className="space-y-6">
      {snap.data && (
        <Notice icon={GitBranch} title={`Reading at commit ${f.asOfSeq || snap.data.visibleSeq}${snap.data.pendingCommits ? ` · ${snap.data.pendingCommits} commit(s) finishing` : ""}`}>
          {snap.data.contract} Enter an earlier commit to see the data exactly as it was then.
        </Notice>
      )}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Data explorer</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
            <select className={selectClass} value={f.metric} onChange={(e) => set("metric", e.target.value)} aria-label="Metric"><option value="">Every metric</option>{metrics.data?.map((m) => <option key={m.code} value={m.code}>{m.code}</option>)}</select>
            <select className={selectClass} value={f.source} onChange={(e) => set("source", e.target.value)} aria-label="Source"><option value="">Every source</option>{sources.data?.map((s) => <option key={s._id} value={s._id}>{s.code}</option>)}</select>
            <select className={selectClass} value={f.view} onChange={(e) => set("view", e.target.value)} aria-label="Which rows"><option value="visible">Visible now</option><option value="staged">Staged (not counted yet)</option><option value="all">Every revision</option></select>
            <select className={selectClass} value={f.official} onChange={(e) => set("official", e.target.value)} aria-label="Official"><option value="">Official or not</option><option value="true">Only what counts officially</option></select>
            <select className={selectClass} value={f.quality} onChange={(e) => set("quality", e.target.value)} aria-label="Quality"><option value="">Every quality</option>{Object.entries(QUALITY).map(([k, q]) => <option key={k} value={k}>{q.label}</option>)}</select>
            <Input type="date" value={f.from} onChange={(e) => set("from", e.target.value)} aria-label="From" />
            <Input type="date" value={f.to} onChange={(e) => set("to", e.target.value)} aria-label="To" />
            <Input placeholder="Campaign" value={f.campaign} onChange={(e) => set("campaign", e.target.value)} />
            <Input placeholder="As of commit (optional)" value={f.asOfSeq} onChange={(e) => set("asOfSeq", e.target.value.replace(/\D/g, ""))} />
            <Button variant="ghost" size="sm" onClick={() => { setF({ metric: "", source: "", view: "visible", official: "", quality: "", from: "", to: "", campaign: "", asOfSeq: "" }); setCursors([]); }}>Clear</Button>
          </div>
          {f.metric && (
            <div className="rounded-md border p-3 text-sm">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="font-medium">Totals of {f.metric}</span>
                <select className={cn(selectClass, "h-8 text-xs")} value={groupBy} onChange={(e) => setGroupBy(e.target.value)} aria-label="Group by">
                  {["none", "day", "month", "company", "department", "entity", "source", "platformCampaign", "quality"].map((g) => <option key={g} value={g}>{g === "none" ? "No grouping" : `By ${g === "platformCampaign" ? "campaign" : g}`}</option>)}
                </select>
                <span className="text-xs text-muted-foreground">Computed in the database over every row; nothing is sampled or cut off.</span>
              </div>
              <QueryState query={totals} what="the totals" />
              {off && all && (
                <table className="w-full text-xs">
                  <thead><tr className="border-b text-left text-muted-foreground"><th className={th}>Group</th><th className={th}>Official value</th><th className={th}>Rows counted</th><th className={th}>Duplicates removed</th><th className={th}>Visible rows (all qualities)</th><th className={th}>Missing</th></tr></thead>
                  <tbody>{all.groups.map((g) => {
                    const o = off.groups.find((x) => x.key === g.key);
                    return (
                      <tr key={g.key ?? "all"} className="border-b last:border-0">
                        <td className="py-1.5 pr-3">{g.key ?? "All"}</td>
                        <td className="py-1.5 pr-3 font-medium tabular-nums">{o?.value ?? "—"} <span className="font-normal text-muted-foreground">{off.unit}</span></td>
                        <td className="py-1.5 pr-3 tabular-nums">{o?.rows ?? 0}</td>
                        <td className="py-1.5 pr-3 tabular-nums">{o?.copiesRemoved ?? 0}</td>
                        <td className="py-1.5 pr-3 tabular-nums">{g.rows}</td>
                        <td className="py-1.5 pr-3 tabular-nums">{g.missing}</td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              )}
              {off && <p className="mt-2 text-xs text-muted-foreground">{off.aggregation.toLowerCase().replace(/_/g, " ")} · read at commit {off.asOfSeq} · {off.rowsRead} official rows. These are prepared figures, not KPI scores.</p>}
            </div>
          )}
          <QueryState query={page} what="the values" retry={() => page.refetch()} />
          {page.data && (page.data.items.length === 0 ? <EmptyState title="Nothing matches">Change the filters, or collect data first.</EmptyState> : (
            <div className="overflow-x-auto">
              <p className="mb-1 text-xs text-muted-foreground">{page.data.total !== null ? `${page.data.total} rows match` : "Next page"}{page.data.shadowedOnPage ? ` · ${page.data.shadowedOnPage} on this page counted once from a more trusted source` : ""} · commit {page.data.asOfSeq}</p>
              <table className="w-full text-xs">
                <thead><tr className="border-b text-left text-muted-foreground"><th className={th}>Record</th><th className={th}>Metric</th><th className={th}>Belongs to</th><th className={th}>Day</th><th className={th}>Value</th><th className={th}>Quality</th><th className={th}>Counts?</th><th className={th} /></tr></thead>
                <tbody>{page.data.items.map((o) => (
                  <ExplorerRow key={o._id} o={o} open={open === o._id} onToggle={() => setOpen(open === o._id ? null : o._id)} />
                ))}</tbody>
              </table>
              <div className="mt-2 flex gap-2">
                <Button variant="outline" size="sm" disabled={!cursors.length} onClick={() => setCursors(cursors.slice(0, -1))}>Previous</Button>
                <Button variant="outline" size="sm" disabled={!page.data.nextCursor} onClick={() => setCursors([...cursors, page.data!.nextCursor!])}>Next</Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function ExplorerRow({ o, open, onToggle }: { o: Observation; open: boolean; onToggle: () => void }) {
  return (
    <>
      <tr className="border-b align-top">
        <td className="py-1.5 pr-3 font-mono">{o.sourceRecordId}<div className="font-sans text-muted-foreground">{o.sourceCode} · rev {o.revision}</div></td>
        <td className="py-1.5 pr-3">{o.metric} v{o.metricVersion}</td>
        <td className="py-1.5 pr-3">{o.entityName ?? "—"}<div className="text-muted-foreground">{[o.companyName, o.departmentName].filter(Boolean).join(" › ")}{o.dimensions.campaignId ? ` · ${o.dimensions.adAccountId}/${o.dimensions.campaignId}` : ""}{o.dimensions.salesOwner ? ` · sales: ${o.dimensions.salesOwner}` : ""}</div></td>
        <td className="py-1.5 pr-3">{o.day}<div className="text-muted-foreground">{o.timeZone}</div></td>
        <td className="py-1.5 pr-3 tabular-nums">{o.baseText ?? o.nativeText ?? o.value ?? "—"}</td>
        <td className="py-1.5 pr-3"><Badge variant={QUALITY[o.quality]?.variant ?? "outline"} title={QUALITY[o.quality]?.hint}>{QUALITY[o.quality]?.label ?? o.quality}</Badge></td>
        <td className="py-1.5 pr-3"><Counts o={o} /></td>
        <td className="py-1.5 pr-3"><Button variant="ghost" size="sm" onClick={onToggle}>Lineage <ChevronRight className={cn("ml-1 h-3 w-3 transition-transform", open && "rotate-90")} /></Button></td>
      </tr>
      {open && <tr className="border-b"><td colSpan={8} className="bg-muted/20 p-4"><LineageView id={o._id} /></td></tr>}
    </>
  );
}

/** Where one value came from: source and metric versions, mapping, assignment, rate, batch, commit, revisions. */
export function LineageView({ id }: { id: string }) {
  const l = useQuery({ queryKey: ["dpms", "data", "lineage", id], queryFn: () => get<Lineage>(`/data/observations/${id}/lineage`) });
  const d = l.data;
  const item = (k: string, v: React.ReactNode) => <div className="flex gap-2"><span className="w-40 shrink-0 text-muted-foreground">{k}</span><span>{v}</span></div>;
  return (
    <div className="space-y-3 text-xs">
      <QueryState query={l} what="the lineage" />
      {d && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-1">
            <p className="font-medium">Lineage</p>
            {item("Source", d.source ? `${d.source.code} · ${d.source.name} (system ${d.source.sourceSystem})` : "—")}
            {item("Source settings", d.sourceVersion ? `version ${d.sourceVersion.version}, ${d.sourceVersion.changedByEmail}: ${d.sourceVersion.reason}` : "—")}
            {item("Metric definition", d.metricVersion ? `${d.metricVersion.versionId} · ${d.metricVersion.aggregation.toLowerCase()} · from ${day(d.metricVersion.effectiveFrom)}` : "—")}
            {item("Identity mapping", d.mapping ? `${d.mapping.externalId} → HRMS ${d.mapping.hrmsId}, verified by ${d.mapping.verifiedByEmail}` : "Not a person's value")}
            {item("Assignment", d.assignment ? `from ${day(d.assignment.validFrom)}${d.assignment.validTo ? ` to ${day(d.assignment.validTo)}` : ""}` : "—")}
            {item("Exchange rate", d.rate ? `1 ${d.rate.currency} = ${d.rate.basePerUnit} ${d.rate.baseCurrency} from ${day(d.rate.effectiveFrom)} (${d.rate.rateSource})` : "None needed")}
            {item("Batch", d.batch ? `${d.batch.batchId} · ${d.batch.mode.toLowerCase()} by ${d.batch.startedByEmail}${d.batch.verifiedByEmail ? `, verified by ${d.batch.verifiedByEmail}` : ""}` : "—")}
            {item("Commit", d.observation.commitSeq ? `${d.observation.commitSeq}${d.observation.supersededAtSeq ? `, replaced at ${d.observation.supersededAtSeq}` : ", current"}` : "Not committed")}
            {item("Evidence", d.observation.evidence || "—")}
            {item("Counts?", <Counts o={d.observation} />)}
          </div>
          <div className="space-y-2">
            <p className="font-medium">Revisions</p>
            <ul className="space-y-1">{d.revisions.map((r) => <li key={r._id} className="flex flex-wrap gap-2"><span>rev {r.revision}</span><span className="tabular-nums">{r.baseText ?? r.value ?? "—"}</span><Badge variant={QUALITY[r.quality]?.variant ?? "outline"}>{QUALITY[r.quality]?.label ?? r.quality}</Badge><span className="text-muted-foreground">commit {r.commitSeq ?? "—"}{r.supersededAtSeq ? ` → replaced at ${r.supersededAtSeq}` : ""} · {r.entityName ?? ""}</span></li>)}</ul>
            {d.sameEventElsewhere.length > 0 && (
              <>
                <p className="font-medium">The same business event elsewhere</p>
                <ul>{d.sameEventElsewhere.map((p) => <li key={p._id}>{p.sourceCode} · {p.sourceRecordId} · {p.day}</li>)}</ul>
              </>
            )}
            <a className="text-primary hover:underline" href={`/dpms/audit?entity_type=batch`}>Audit history of batches →</a>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Source coverage ──────────────────────────────────────────────────────── */

export function CoverageTab() {
  const c = useQuery({ queryKey: ["dpms", "data", "coverage"], queryFn: () => get<CoverageRow[]>("/data/coverage") });
  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-base">Source coverage</CardTitle></CardHeader>
      <CardContent className="space-y-4 overflow-x-auto">
        <p className="text-sm text-muted-foreground">Per source and metric, over the batches that counted: what arrived, what was placed, what was excluded and why; then what still waits or was rejected, and whether the metric may be used for official assessment. A batch can be ready while a metric in it is not complete: excluded records keep that metric out of official figures until an approver accepts the gap.</p>
        <QueryState query={c} what="the coverage" retry={() => c.refetch()} />
        {c.data?.length === 0 && <EmptyState title="No sources yet">Register a source to see its coverage.</EmptyState>}
        {c.data?.map((s) => (
          <div key={s.source._id} className="rounded-md border p-3">
            <div className="mb-2 flex flex-wrap items-center gap-2"><span className="font-medium">{s.source.code}</span><span className="text-sm text-muted-foreground">{s.source.name}</span><Badge variant={s.fresh ? "success" : "warning"}>{s.fresh ? "Fresh" : s.lastCommittedAt ? "Stale" : "Never counted"}</Badge>{s.lastCommittedAt && <span className="text-xs text-muted-foreground">last counted {when(s.lastCommittedAt)}</span>}</div>
            {s.metrics.length === 0 ? <p className="text-xs text-muted-foreground">No metric collected yet.</p> : (
              <table className="w-full text-xs">
                <thead><tr className="border-b text-left text-muted-foreground"><th className={th}>Metric</th><th className={th}>Received</th><th className={th}>Placed</th><th className={th}>Excluded (why)</th><th className={th}>Not counted (batches)</th><th className={th}>Official eligibility</th></tr></thead>
                <tbody>{s.metrics.map((m) => (
                  <tr key={m.metric} className="border-b align-top last:border-0">
                    <td className="py-1.5 pr-3 font-medium">{m.metric}</td>
                    <td className="py-1.5 pr-3 tabular-nums">{m.received}</td>
                    <td className="py-1.5 pr-3 tabular-nums">{m.placed}</td>
                    <td className="py-1.5 pr-3">{m.excluded ? <>{m.excluded}<div className="text-muted-foreground">{Object.entries(m.reasons).map(([k, n]) => `${EXCEPTION_LABEL[k] ?? k}: ${n}`).join(" · ")}</div></> : "0"}</td>
                    <td className="py-1.5 pr-3 tabular-nums">{m.waiting} waiting{m.rejected ? ` · ${m.rejected} rejected` : ""}</td>
                    <td className="py-1.5 pr-3"><Badge variant={m.eligibility.startsWith("NOT") ? "warning" : "success"}>{m.eligibility.startsWith("NOT") ? "Not eligible" : "Eligible"}</Badge><div className="text-muted-foreground">{m.eligibility.split(": ")[1] ?? ""}{m.incomplete.length ? ` (${m.incomplete.join(", ")})` : ""}</div></td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

/** A batch's coverage per metric, with acceptance of a gap by an approver (not the starter). */
export function BatchCoverage({ batch, perms }: { batch: Batch; perms: Set<string> }) {
  const accept = useWrite((x: { metric: string; reason: string }) => post(`/data/batches/${batch._id}/coverage/${x.metric}/accept`, { reason: x.reason }), "Coverage gap accepted");
  const rows: MetricCoverage[] = batch.metricCoverage ?? [];
  if (!rows.length) return null;
  return (
    <div>
      <p className="mb-1 font-medium">Coverage by metric</p>
      <table className="w-full text-xs">
        <thead><tr className="border-b text-left text-muted-foreground"><th className={th}>Metric</th><th className={th}>Received</th><th className={th}>Placed</th><th className={th}>Excluded</th><th className={th}>Coverage</th><th className={th} /></tr></thead>
        <tbody>{rows.map((c) => (
          <tr key={c.metric} className="border-b align-top last:border-0">
            <td className="py-1.5 pr-3">{c.metric}</td><td className="py-1.5 pr-3 tabular-nums">{c.received}</td><td className="py-1.5 pr-3 tabular-nums">{c.placed}</td>
            <td className="py-1.5 pr-3">{c.excluded}{c.reasons && Object.keys(c.reasons).length > 0 && <div className="text-muted-foreground">{Object.entries(c.reasons).map(([k, n]) => `${EXCEPTION_LABEL[k] ?? k}: ${n}`).join(" · ")}</div>}</td>
            <td className="py-1.5 pr-3"><Badge variant={COVERAGE[c.status].variant}>{COVERAGE[c.status].label}</Badge>{c.acceptedByEmail && <div className="text-muted-foreground">by {c.acceptedByEmail}: {c.acceptReason}</div>}</td>
            <td className="py-1.5 pr-3">{c.status === "INCOMPLETE" && batch.commitSeq && perms.has("data.approve") && <ReasonAction label="Accept the gap" placeholder="What did you check? (10+ characters)" onConfirm={(reason) => accept.mutate({ metric: c.metric, reason })} />}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/* ── Connection settings and field mapping ────────────────────────────────── */

export function SourceSettings({ s, adapter, perms }: { s: Source; adapter: AdapterInfo | undefined; perms: Set<string> }) {
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(s.config).map(([k, v]) => [k, String(v)])));
  const [sync, setSync] = useState({ schedule: s.sync.schedule, time: s.sync.time, pageSize: String(s.sync.pageSize), freshnessHours: String(s.sync.freshnessHours), lookbackMinutes: String(s.sync.lookbackMinutes ?? 60) });
  const [reason, setReason] = useState("");
  const save = useWrite(() => put(`/data/sources/${s._id}`, { config, sync: { schedule: sync.schedule, time: sync.time, pageSize: Number(sync.pageSize), freshnessHours: Number(sync.freshnessHours), lookbackMinutes: Number(sync.lookbackMinutes) }, expectedRevision: s.revision, reason }).then(() => setOpen(false)), "Settings saved as a new version");
  const b = s.credentialBinding;
  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex items-center justify-between"><p className="font-medium">Connection and field mapping</p>{perms.has("datasource.manage") && !open && <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>Edit</Button>}</div>
      {b && b.status !== "NONE" && (
        <p className="text-xs">Credential: <Badge variant={b.status === "BOUND" ? "success" : "warning"}>{b.status === "BOUND" ? "Bound" : "Needs rebinding"}</Badge> <span className="text-muted-foreground">{b.adapterKey} contract v{b.contractVersion} · {b.origins.join(", ") || "no network destination"}{b.boundByEmail ? ` · by ${b.boundByEmail}` : ""}</span>{b.status === "REBIND_REQUIRED" && <span className="block text-amber-600">The settings now point somewhere else: the credentials holder must bind the credential again before anything is collected.</span>}</p>
      )}
      {open && (
        <div className="grid gap-2 sm:grid-cols-2">
          {adapter?.configFields.map((c) => (
            <Field key={c.key} label={`${c.label}${c.required ? " *" : ""}`} className={c.key === "columnMap" ? "sm:col-span-2" : undefined}>
              {c.type === "enum"
                ? <select className={cn(selectClass, "w-full")} value={config[c.key] ?? ""} onChange={(e) => setConfig({ ...config, [c.key]: e.target.value })}><option value="">Pick</option>{c.options?.map((o) => <option key={o} value={o}>{o}</option>)}</select>
                : <Input value={config[c.key] ?? ""} onChange={(e) => setConfig({ ...config, [c.key]: e.target.value })} placeholder={c.help} />}
              {c.help && <span className="text-[11px]">{c.help}</span>}
            </Field>
          ))}
          <Field label="Collection"><select className={cn(selectClass, "w-full")} value={sync.schedule} onChange={(e) => setSync({ ...sync, schedule: e.target.value as "manual" | "daily" })}><option value="manual">When started</option><option value="daily">Daily</option></select></Field>
          <Field label="Daily at (Dubai)"><Input value={sync.time} onChange={(e) => setSync({ ...sync, time: e.target.value })} /></Field>
          <Field label="Records per page"><Input value={sync.pageSize} onChange={(e) => setSync({ ...sync, pageSize: e.target.value })} /></Field>
          <Field label="Fresh within (hours)"><Input value={sync.freshnessHours} onChange={(e) => setSync({ ...sync, freshnessHours: e.target.value })} /></Field>
          <Field label="Look back on incremental collection (minutes)"><Input value={sync.lookbackMinutes} onChange={(e) => setSync({ ...sync, lookbackMinutes: e.target.value })} /></Field>
          <Field label="Why the change"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <div className="flex gap-2 sm:col-span-2"><Button size="sm" disabled={save.isPending || reason.trim().length < 5} onClick={() => save.mutate(undefined)}>Save as a new version</Button><Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button></div>
        </div>
      )}
    </div>
  );
}

/* ── Imports: CSV and Excel, preview, verification queue, history ────────── */

type Preview = { records: { sourceRecordId: string; metric: string; eventAt: string | null; outcome: { quality?: string; value?: string | null; problem?: string; kind?: string } }[]; problems: string[]; note?: string };

export function ImportsTab({ perms }: { perms: Set<string> }) {
  const sources = useQuery({ queryKey: ["dpms", "data", "sources"], queryFn: () => get<Source[]>("/data/sources") });
  const files = (sources.data ?? []).filter((s) => ["csv-file", "excel-file"].includes(s.adapterKey) && s.status === "active");
  const [src, setSrc] = useState("");
  const [file, setFile] = useState<{ name: string; csv?: string; xlsxBase64?: string } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const chosen = files.find((s) => s._id === src);
  const doPreview = useWrite(() => post(`/data/sources/${src}/preview`, file!.csv !== undefined ? { csv: file!.csv } : { xlsxBase64: file!.xlsxBase64 }).then((r) => setPreview(r.data as Preview)), "Preview ready: nothing was stored");
  const doImport = useWrite(() => post(`/data/sources/${src}/${chosen?.adapterKey === "excel-file" ? "import-excel" : "import"}`, { fileName: file!.name, ...(file!.csv !== undefined ? { csv: file!.csv } : { xlsxBase64: file!.xlsxBase64 }) }).then(() => { setFile(null); setPreview(null); }), "Imported: it waits for a second person's verification");
  const waiting = useQuery({ queryKey: ["dpms", "data", "batches", "waiting"], queryFn: () => get<Batch[]>("/data/batches", { readiness: "AWAITING_VERIFICATION" }) });
  const history = useQuery({ queryKey: ["dpms", "data", "batches", "imports"], queryFn: () => get<Batch[]>("/data/batches", { mode: "IMPORT,MANUAL" }) });
  const verify = useWrite((x: { id: string; reason: string }) => post(`/data/batches/${x.id}/verify`, { reason: x.reason }), "Verified: it counts");
  const reject = useWrite((x: { id: string; reason: string }) => post(`/data/batches/${x.id}/reject`, { reason: x.reason }), "Rejected");
  const read = async (f: File) => {
    if (/\.xlsx$/i.test(f.name)) {
      const buf = new Uint8Array(await f.arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, Array.from(buf.subarray(i, i + 0x8000)));
      setFile({ name: f.name, xlsxBase64: btoa(bin) });
    } else setFile({ name: f.name, csv: await f.text() });
    setPreview(null);
  };
  return (
    <div className="space-y-6">
      {perms.has("datasource.sync") && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><FileSpreadsheet className="h-4 w-4" /> CSV and Excel import</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p className="text-muted-foreground">Pick a file source, choose a .csv or .xlsx in the DPMS template (or with the source&apos;s column mapping), preview it, then import. Excel formulas are never evaluated. An import counts for nothing until a second person verifies it.</p>
            <div className="flex flex-wrap items-center gap-2">
              <select className={selectClass} value={src} onChange={(e) => { setSrc(e.target.value); setPreview(null); }} aria-label="File source"><option value="">Pick a file source</option>{files.map((s) => <option key={s._id} value={s._id}>{s.code} · {s.adapterLabel}</option>)}</select>
              <input type="file" accept={chosen?.adapterKey === "excel-file" ? ".xlsx" : ".csv,text/csv"} disabled={!src} onChange={(e) => { const f = e.target.files?.[0]; if (f) void read(f); }} />
              <Button size="sm" variant="outline" disabled={!file || !src || doPreview.isPending} onClick={() => doPreview.mutate(undefined)}>Preview</Button>
              <Button size="sm" disabled={!file || !src || !preview || preview.problems.length > 0 || doImport.isPending} onClick={() => doImport.mutate(undefined)}><Upload className="mr-1 h-4 w-4" /> Import {file?.name}</Button>
            </div>
            {chosen && <p className="text-xs text-muted-foreground">Column mapping: {String(chosen.config.columnMap ?? "") || "none (the file uses the template's column names)"}</p>}
            {preview && (
              <div className="rounded-md border p-2">
                {preview.problems.length ? <p className="text-destructive">{preview.problems.join("; ")}</p> : (
                  <table className="w-full text-xs">
                    <thead><tr className="border-b text-left text-muted-foreground"><th className={th}>Record</th><th className={th}>Metric</th><th className={th}>Date</th><th className={th}>Would become</th></tr></thead>
                    <tbody>{preview.records.map((r) => (
                      <tr key={r.sourceRecordId} className="border-b last:border-0"><td className="py-1 pr-3 font-mono">{r.sourceRecordId}</td><td className="py-1 pr-3">{r.metric}</td><td className="py-1 pr-3">{r.eventAt ?? "—"}</td>
                        <td className="py-1 pr-3">{r.outcome.problem ? <span className="text-amber-600">Set aside: {EXCEPTION_LABEL[r.outcome.kind ?? ""] ?? r.outcome.kind} — {r.outcome.problem}</span> : <><Badge variant={QUALITY[r.outcome.quality ?? ""]?.variant ?? "outline"}>{QUALITY[r.outcome.quality ?? ""]?.label ?? r.outcome.quality}</Badge> {r.outcome.value ?? ""}</>}</td></tr>
                    ))}</tbody>
                  </table>
                )}
                {preview.note && <p className="mt-1 text-xs text-muted-foreground">{preview.note}</p>}
              </div>
            )}
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Waiting for verification</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          <QueryState query={waiting} what="the queue" />
          {waiting.data?.length === 0 && <p className="text-muted-foreground">Nothing waits for verification.</p>}
          {waiting.data?.map((b) => (
            <div key={b._id} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
              <span className="font-mono text-xs">{b.batchId}</span><span className="text-xs text-muted-foreground">{b.sourceCode} · {b.mode.toLowerCase()} by {b.startedByEmail} · {when(b.startedAt)}{b.fileName ? ` · ${b.fileName}` : ""} · {b.counts.fetched} records</span>
              <span className="ml-auto" />
              {perms.has("data.approve") && <ReasonAction label="Verify" placeholder="What did you check it against?" onConfirm={(reason) => verify.mutate({ id: b._id, reason })} />}
              {perms.has("data.approve") && <ReasonAction label="Reject" tone="destructive" placeholder="Why reject it?" onConfirm={(reason) => reject.mutate({ id: b._id, reason })} />}
            </div>
          ))}
          <p className="text-xs text-muted-foreground">Whoever uploaded or typed the figures can&apos;t verify them, and nobody verifies figures about themselves.</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Import history</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <QueryState query={history} what="the history" />
          {history.data && (history.data.length === 0 ? <EmptyState title="No imports yet">Uploads and hand-entered figures appear here.</EmptyState> : (
            <table className="w-full text-xs">
              <thead><tr className="border-b text-left text-muted-foreground"><th className={th}>Batch</th><th className={th}>File or entry</th><th className={th}>By</th><th className={th}>Records</th><th className={th}>Readiness</th></tr></thead>
              <tbody>{history.data.map((b) => (
                <tr key={b._id} className="border-b align-top last:border-0">
                  <td className="py-1.5 pr-3 font-mono">{b.batchId}<div className="font-sans text-muted-foreground">{b.sourceCode}</div></td>
                  <td className="py-1.5 pr-3">{b.fileName || (b.mode === "MANUAL" ? "Entered by hand" : "—")}</td>
                  <td className="py-1.5 pr-3">{b.startedByEmail}<div className="text-muted-foreground">{when(b.startedAt)}</div>{b.verifiedByEmail && <div className="text-muted-foreground">verified by {b.verifiedByEmail}</div>}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{b.counts.fetched} · {b.counts.quarantined} set aside · {b.counts.invalid} invalid</td>
                  <td className="py-1.5 pr-3"><Badge variant={READINESS[b.readiness].variant}>{READINESS[b.readiness].label}</Badge>{b.readinessReasons.map((r) => <div key={r} className="text-muted-foreground">{r}</div>)}</td>
                </tr>
              ))}</tbody>
            </table>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

/* ── Marketing CPL / CPQL data readiness ──────────────────────────────────── */

const RD: Record<string, "success" | "warning" | "outline"> = { READY: "success", PROVISIONAL: "outline", NOT_READY: "warning" };
export function MarketingTab() {
  const [range, setRange] = useState({ from: "2026-09-01", to: "2026-09-30" });
  const m = useQuery({ queryKey: ["dpms", "data", "marketing", range], queryFn: () => get<MarketingReadiness>("/data/marketing-readiness", range) });
  const missing = Object.entries(m.data?.metricsDefined ?? {}).filter(([, v]) => !v).map(([k]) => k);
  return (
    <div className="space-y-6">
      <Notice icon={FileSpreadsheet} title="Readiness of the inputs only">
        CPL and CPQL are not calculated or scored in Task 04. This shows whether the spend and lead figures each would need are complete, official and reconciled. Leads come from the Delta, Draw and Remote CRMs and Root&apos;s lead traffic; Bangalore and uploaded cold databases are excluded by scope rules. Spend is the platform&apos;s delivered spend, else verified manual spend; Finance payments only reconcile it.
      </Notice>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Input type="date" className="w-40" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="From" />
        <Input type="date" className="w-40" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="To" />
        {missing.length > 0 && <span className="text-xs text-amber-600">Not defined as metrics yet: {missing.join(", ")}</span>}
      </div>
      <QueryState query={m} what="the readiness" retry={() => m.refetch()} />
      {m.data && (m.data.campaigns.length === 0 ? <EmptyState title="No marketing data in this period">Collect lead traffic, CRM leads and spend first.</EmptyState> : (
        <Card>
          <CardContent className="overflow-x-auto pt-4">
            <table className="w-full text-xs">
              <thead><tr className="border-b text-left text-muted-foreground"><th className={th}>Platform · campaign</th><th className={th}>Spend (AED)</th><th className={th}>Leads</th><th className={th}>Qualification</th><th className={th}>Excluded · duplicates removed</th><th className={th}>CPL inputs</th><th className={th}>CPQL inputs</th></tr></thead>
              <tbody>{m.data.campaigns.map((c) => (
                <tr key={c.key} className="border-b align-top last:border-0">
                  <td className="py-2 pr-3 font-medium">{c.platform}<div className="font-normal text-muted-foreground">{c.campaign}</div></td>
                  <td className="py-2 pr-3 tabular-nums">{c.spend.used === "PLATFORM_DELIVERED" ? c.spend.delivered : c.spend.used === "MANUAL_VERIFIED" ? c.spend.manualVerified : "—"}<div className="text-muted-foreground">{c.spend.used === "PLATFORM_DELIVERED" ? "platform delivered" : c.spend.used === "MANUAL_VERIFIED" ? "manual, verified" : "no official spend"}{c.spend.financePayments ? ` · Finance paid ${c.spend.financePayments}` : ""}</div></td>
                  <td className="py-2 pr-3 tabular-nums">{c.leads.received ?? 0} received · {c.leads.unique ?? 0} unique<div className="text-muted-foreground">{c.leads.invalid ?? 0} invalid · {c.leads.duplicate ?? 0} duplicate</div></td>
                  <td className="py-2 pr-3 tabular-nums">{c.leads.qualified ?? 0} qualified · {c.leads.pending ?? 0} pending<div className="text-muted-foreground">{c.leads.unqualified ?? 0} unqualified · {c.leads.duplicateInCrm ?? 0} CRM duplicates</div></td>
                  <td className="py-2 pr-3">{Object.entries(c.excluded).map(([k, n]) => <div key={k}>{k}: {n} excluded</div>)}{Object.entries(c.duplicatesRemoved).map(([k, n]) => <div key={k} className="text-muted-foreground">{k}: {n} counted once</div>)}{!Object.keys(c.excluded).length && !Object.keys(c.duplicatesRemoved).length && "—"}</td>
                  <td className="py-2 pr-3"><Badge variant={RD[c.cpl.readiness]}>{c.cpl.readiness.replace("_", " ").toLowerCase()}</Badge>{c.cpl.reasons.map((r) => <div key={r} className="text-muted-foreground">{r}</div>)}</td>
                  <td className="py-2 pr-3"><Badge variant={RD[c.cpql.readiness]}>{c.cpql.readiness.replace("_", " ").toLowerCase()}</Badge>{c.cpql.reasons.map((r) => <div key={r} className="text-muted-foreground">{r}</div>)}</td>
                </tr>
              ))}</tbody>
            </table>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

/* ── Integration readiness ────────────────────────────────────────────────── */

export function ReadinessTab() {
  const r = useQuery({ queryKey: ["dpms", "data", "readiness"], queryFn: () => get<Readiness>("/data/readiness") });
  const counts = (r.data?.systems ?? []).reduce<Record<string, number>>((m, s) => ({ ...m, [s.stage]: (m[s.stage] ?? 0) + 1 }), {});
  return (
    <div className="space-y-6">
      <QueryState query={r} what="the readiness" retry={() => r.refetch()} />
      {r.data && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Production connections" value={0} hint={r.data.note} />
            <Stat label="Working, fixture-tested" value={counts.WORKING_FIXTURE_TESTED ?? 0} />
            <Stat label="Contract only" value={counts.CONTRACT_ONLY ?? 0} />
            <Stat label="Blocked" value={counts.BLOCKED ?? 0} tone={counts.BLOCKED ? "warn" : undefined} />
          </div>
          <Card>
            <CardContent className="overflow-x-auto pt-4">
              <table className="w-full text-xs">
                <thead><tr className="border-b text-left text-muted-foreground"><th className={th}>System</th><th className={th}>Stage</th><th className={th}>Reads</th><th className={th}>Before production</th><th className={th}>Sources here</th></tr></thead>
                <tbody>{r.data.systems.map((s) => (
                  <tr key={s.system} className="border-b align-top last:border-0">
                    <td className="py-2 pr-3 font-medium">{s.system}<div className="font-mono font-normal text-muted-foreground">{s.adapter ?? "no adapter yet"}{s.contractVersion ? ` · v${s.contractVersion}` : ""}</div></td>
                    <td className="py-2 pr-3"><Badge variant={STAGE[s.stage].variant}>{STAGE[s.stage].label}</Badge></td>
                    <td className="py-2 pr-3">{s.reads}</td>
                    <td className="py-2 pr-3">{s.blockers.length ? <ul className="list-disc pl-4">{s.blockers.map((b) => <li key={b}>{b}</li>)}</ul> : "—"}</td>
                    <td className="py-2 pr-3">{s.sources.length ? s.sources.map((x) => <div key={x.code}>{x.code} · {x.status} · credential {x.credential.toLowerCase().replace("_", " ")}{x.lastReadyAt ? ` · ${when(x.lastReadyAt)}` : ""}</div>) : <span className="text-muted-foreground">none</span>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

/* ── Alerts ───────────────────────────────────────────────────────────────── */

export function AlertsTab({ perms }: { perms: Set<string> }) {
  const rules = useQuery({ queryKey: ["dpms", "data", "alert-rules"], queryFn: () => get<AlertRule[]>("/data/alert-rules") });
  const raised = useQuery({ queryKey: ["dpms", "data", "alerts"], queryFn: () => get<RaisedAlert[]>("/data/alerts"), refetchInterval: 30_000 });
  const sources = useQuery({ queryKey: ["dpms", "data", "sources"], queryFn: () => get<Source[]>("/data/sources") });
  const empty = { name: "", kind: "FRESHNESS" as AlertRule["kind"], source: "", threshold: "26", recipients: "", cooldownHours: "24", reason: "" };
  const [form, setForm] = useState<typeof empty | null>(null);
  const create = useWrite(() => post("/data/alert-rules", { ...form, source: form!.source || null, threshold: Number(form!.threshold), cooldownHours: Number(form!.cooldownHours), recipients: form!.recipients.split(/[,\s]+/).filter(Boolean) }).then(() => setForm(null)), "Alert rule saved");
  const toggle = useWrite((x: { r: AlertRule; reason: string }) => put(`/data/alert-rules/${x.r._id}`, { active: !x.r.active, reason: x.reason }), "Alert rule saved");
  return (
    <div className="space-y-6">
      <Notice icon={BellRing} title="Alerts stay inside DPMS for now">
        Rules raise an alert when data is stale, exceptions pile up, a batch stays not ready or a coverage gap is left unaccepted. Delivery uses the configured notification transport; until a mail transport is approved, alerts are kept here (outbox) and nothing is sent outside the server.
      </Notice>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2"><CardTitle className="text-base">Alert rules</CardTitle>{perms.has("datasource.manage") && !form && <Button size="sm" variant="outline" onClick={() => setForm(empty)}><Plus className="mr-1 h-4 w-4" /> New rule</Button>}</CardHeader>
        <CardContent className="space-y-3 text-sm">
          {form && (
            <FormCard title="New alert rule" onClose={() => setForm(null)}>
              <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="When"><select className={cn(selectClass, "w-full")} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as AlertRule["kind"] })}>{Object.entries(ALERT_KIND).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></Field>
              <Field label="Source"><select className={cn(selectClass, "w-full")} value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })}><option value="">Every source (group-wide)</option>{sources.data?.map((s) => <option key={s._id} value={s._id}>{s.code}</option>)}</select></Field>
              <Field label={`Threshold (${ALERT_KIND[form.kind].threshold})`}><Input value={form.threshold} onChange={(e) => setForm({ ...form, threshold: e.target.value })} /></Field>
              <Field label="Recipients (emails)"><Input value={form.recipients} onChange={(e) => setForm({ ...form, recipients: e.target.value })} placeholder="ops@example.com, …" /></Field>
              <Field label="Cool-down (hours)"><Input value={form.cooldownHours} onChange={(e) => setForm({ ...form, cooldownHours: e.target.value })} /></Field>
              <Field label="Why" className="md:col-span-2"><Input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
              <div className="md:col-span-2"><Button size="sm" disabled={create.isPending || form.reason.trim().length < 5} onClick={() => create.mutate(undefined)}>Save rule</Button></div>
            </FormCard>
          )}
          <QueryState query={rules} what="the rules" />
          {rules.data?.length === 0 && <p className="text-muted-foreground">No rules yet.</p>}
          {rules.data?.map((r) => (
            <div key={r._id} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
              <span className="font-medium">{r.name}</span><Badge variant={r.active ? "success" : "secondary"}>{r.active ? "active" : "off"}</Badge>
              <span className="text-xs text-muted-foreground">{ALERT_KIND[r.kind].label} · over {r.threshold} {ALERT_KIND[r.kind].threshold} · {r.sourceCode ?? "every source"} · to {r.recipients.join(", ")} · at most every {r.cooldownHours} h</span>
              <span className="ml-auto" />
              {perms.has("datasource.manage") && <ReasonAction label={r.active ? "Turn off" : "Turn on"} placeholder="Why?" onConfirm={(reason) => toggle.mutate({ r, reason })} />}
            </div>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2"><CardTitle className="text-base">Alerts raised</CardTitle><Button variant="ghost" size="sm" onClick={() => raised.refetch()}><RefreshCw className="h-4 w-4" /></Button></CardHeader>
        <CardContent className="space-y-1.5 text-sm">
          <QueryState query={raised} what="the alerts" />
          {raised.data?.length === 0 && <p className="text-muted-foreground">No alert raised.</p>}
          {raised.data?.map((a) => (
            <div key={a._id} className="flex flex-wrap items-center gap-2 border-b py-1.5 text-xs last:border-0">
              <span className="text-muted-foreground">{when(a.raisedAt)}</span><span>{a.message}</span>
              <span className="ml-auto text-muted-foreground">{a.transport} → {a.recipients.join(", ")}</span>
              <Badge variant={a.delivered ? "outline" : "destructive"}>{a.delivered ? (a.transport === "outbox" ? "kept in DPMS" : "delivered") : `failed: ${a.deliveryError}`}</Badge>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
