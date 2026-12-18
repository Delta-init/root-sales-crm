"use client";

import { Suspense, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Database, FlaskConical, Plus, RefreshCw, Upload, X } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, apiErrorMessage } from "@/lib/axios";
import { cn } from "@/lib/utils";
import { EmptyState, Notice, PageHeader, QueryState, Stat, selectClass } from "@/components/dpms/parts";
import { day, get, when, type EmployeeRow, type Facets, type Me, type Page } from "@/components/dpms/api";
import {
  EXCEPTION_LABEL, FRESHNESS, QUALITY, READINESS, WEEKDAYS,
  type AdapterInfo, type Batch, type BatchDetail, type CurrencyView, type DataException, type DataOverview, type Mapping, type MetricGroup, type MetricVersion, type Source, type SourceVersion,
} from "@/components/dpms/dataApi";

export default function DataSourcesPage() {
  return (
    <Suspense fallback={null}>
      <DataSources />
    </Suspense>
  );
}

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "sources", label: "Source registry" },
  { key: "metrics", label: "Metric registry" },
  { key: "identity", label: "Identity mapping" },
  { key: "org", label: "Organization mapping" },
  { key: "campaigns", label: "Campaign ownership" },
  { key: "currency", label: "Currency" },
  { key: "batches", label: "Synchronization history" },
  { key: "exceptions", label: "Data quality exceptions" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

/** A write, with the server's answer as a toast and the screens refreshed. */
function useWrite<T = unknown>(fn: (x: T) => Promise<unknown>, ok: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => { toast.success(ok); qc.invalidateQueries({ queryKey: ["dpms", "data"] }); },
    onError: (e) => {
      const problems = (e as { response?: { data?: { problems?: string[] } } }).response?.data?.problems;
      toast.error(problems?.length ? `${apiErrorMessage(e, "Refused")}: ${problems.join("; ")}` : apiErrorMessage(e, "Refused"));
    },
  });
}
const post = (path: string, body?: unknown) => api.post(`/dpms${path}`, body).then((r) => r.data);
const put = (path: string, body?: unknown) => api.put(`/dpms${path}`, body).then((r) => r.data);

function DataSources() {
  const router = useRouter();
  const params = useSearchParams();
  const tab = (params.get("tab") ?? "overview") as TabKey;
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  const perms = new Set(me.data?.permissions ?? []);
  return (
    <div className="space-y-6">
      <PageHeader icon={Database} title="Data sources" description="Where DPMS's figures come from, how they are matched to people and units, and whether each collection can be trusted. Nothing here calculates a KPI: it prepares clean, traceable data for later.">
        <Badge variant="outline">Task 04A · demonstration data only</Badge>
      </PageHeader>
      <Notice icon={FlaskConical} title="No production system is connected" tone="warn">
        The only collecting adapter is a demonstration one, refused on production servers. Uploads and hand entry need a second person&apos;s verification. Collection on schedule is off until approved.
      </Notice>
      <div className="flex flex-wrap gap-1 rounded-lg border p-1" role="tablist">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => router.replace(`/dpms/data-sources?tab=${t.key}`)}
            className={cn("rounded-md px-3 py-1.5 text-sm transition-colors", tab === t.key ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === "overview" && <OverviewTab />}
      {tab === "sources" && <SourcesTab perms={perms} />}
      {tab === "metrics" && <MetricsTab perms={perms} />}
      {tab === "identity" && <IdentityTab perms={perms} />}
      {tab === "org" && <OrgTab perms={perms} />}
      {tab === "campaigns" && <CampaignTab perms={perms} />}
      {tab === "currency" && <CurrencyTab perms={perms} />}
      {tab === "batches" && <BatchesTab perms={perms} />}
      {tab === "exceptions" && <ExceptionsTab perms={perms} />}
    </div>
  );
}

/* ── Small parts ──────────────────────────────────────────────────────────── */

function ReasonAction({ label, placeholder, onConfirm, tone = "default", busy }: { label: string; placeholder: string; onConfirm: (reason: string) => void; tone?: "default" | "destructive"; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  if (!open) return <Button variant="ghost" size="sm" className={tone === "destructive" ? "text-destructive" : "text-primary"} onClick={() => setOpen(true)}>{label}</Button>;
  return (
    <div className="ml-auto flex w-64 flex-col gap-1.5 text-left">
      <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder={placeholder} className="h-8 text-xs" />
      <div className="flex justify-end gap-1">
        <Button variant="ghost" size="sm" onClick={() => { setOpen(false); setReason(""); }}>Cancel</Button>
        <Button variant={tone === "destructive" ? "destructive" : "default"} size="sm" disabled={busy || reason.trim().length < 5} onClick={() => { onConfirm(reason.trim()); setOpen(false); setReason(""); }}>{label}</Button>
      </div>
    </div>
  );
}

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return <label className={cn("block text-sm text-muted-foreground", className)}>{label}<div className="mt-1">{children}</div></label>;
}

function FormCard({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Card className="border-primary/50">
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></Button>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm md:grid-cols-2">{children}</CardContent>
    </Card>
  );
}

function useFacets() { return useQuery({ queryKey: ["dpms", "facets", "today"], queryFn: () => get<Facets>("/facets") }); }

function EmployeePicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const [q, setQ] = useState("");
  const people = useQuery({ queryKey: ["dpms", "employees", "pick", q], queryFn: () => get<Page<EmployeeRow>>("/employees", { q, status: "all", limit: "20" }) });
  return (
    <div className="space-y-1">
      <Input placeholder="Search employees" value={q} onChange={(e) => setQ(e.target.value)} />
      <select className={cn(selectClass, "w-full")} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Pick an employee</option>
        {people.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name} · HRMS {p.hrmsId} · {p.company?.name ?? ""}</option>)}
      </select>
    </div>
  );
}

const statusBadge = (s: string) => {
  const v = s === "VERIFIED" || s === "active" ? "success" : s === "PROPOSED" || s === "paused" || s === "draft" ? "warning" : "secondary";
  return <Badge variant={v as "success"}>{s.charAt(0) + s.slice(1).toLowerCase()}</Badge>;
};

/* ── Overview ─────────────────────────────────────────────────────────────── */

function OverviewTab() {
  const o = useQuery({ queryKey: ["dpms", "data", "overview"], queryFn: () => get<DataOverview>("/data/overview") });
  const d = o.data;
  return (
    <div className="space-y-6">
      <QueryState query={o} what="the overview" retry={() => o.refetch()} />
      {d && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Sources" value={d.sources.total} hint={Object.entries(d.sources.byStatus).map(([k, v]) => `${v} ${k}`).join(" · ") || "None yet"} />
            <Stat label="Fresh sources" value={d.sources.fresh} hint={`${d.sources.stale.length} stale or never collected`} tone={d.sources.stale.length ? "warn" : undefined} />
            <Stat label="Metrics in force" value={d.metricsInForce} />
            <Stat label="Values that count" value={d.observations.official} hint="Current, from READY batches, valid or genuine zero" />
            <Stat label="Waiting" value={d.observations.staged} hint="Staged in batches that aren't ready" tone={d.observations.staged ? "warn" : undefined} />
            <Stat label="Open exceptions" value={Object.values(d.openExceptions).reduce((a, b) => a + b, 0)} hint={`${d.identitiesWaiting} identity mappings to verify`} tone={Object.keys(d.openExceptions).length ? "warn" : undefined} />
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Batches in the last 7 days</CardTitle></CardHeader>
              <CardContent className="space-y-1.5 text-sm">
                {Object.keys(d.batchesLast7Days).length === 0 ? <p className="text-muted-foreground">No collection yet.</p> : Object.entries(d.batchesLast7Days).map(([k, n]) => (
                  <div key={k} className="flex items-center justify-between"><Badge variant={READINESS[k as Batch["readiness"]]?.variant ?? "outline"}>{READINESS[k as Batch["readiness"]]?.label ?? k}</Badge><span className="tabular-nums">{n}</span></div>
                ))}
                <p className="pt-2 text-xs text-muted-foreground">Only READY batches count. A failed, partial, unreconciled or unverified batch changes nothing that counts.</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Open data quality exceptions</CardTitle></CardHeader>
              <CardContent className="space-y-1.5 text-sm">
                {Object.keys(d.openExceptions).length === 0 ? <p className="text-muted-foreground">Nothing set aside.</p> : Object.entries(d.openExceptions).map(([k, n]) => (
                  <div key={k} className="flex justify-between"><span>{EXCEPTION_LABEL[k] ?? k}</span><span className="tabular-nums">{n}</span></div>
                ))}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Values by data quality</CardTitle></CardHeader>
              <CardContent className="space-y-1.5 text-sm">
                {Object.entries(d.observations.byQuality).sort().map(([k, n]) => {
                  const [state, quality] = k.split(":");
                  return <div key={k} className="flex items-center justify-between gap-2"><span className="flex items-center gap-2"><Badge variant={QUALITY[quality]?.variant ?? "outline"}>{QUALITY[quality]?.label ?? quality}</Badge><span className="text-xs text-muted-foreground">{state.toLowerCase()}</span></span><span className="tabular-nums">{n}</span></div>;
                })}
                <p className="pt-2 text-xs text-muted-foreground">Missing values stay missing: nothing is turned into zero.</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Adapters</CardTitle></CardHeader>
              <CardContent className="space-y-3 text-sm">
                {d.adapters.map((a) => (
                  <div key={a.key}>
                    <div className="flex flex-wrap items-center gap-2 font-medium">{a.label} <span className="font-mono text-xs text-muted-foreground">{a.key}</span>{!a.productionAllowed && <Badge variant="warning">Not on production</Badge>}</div>
                    <p className="text-xs text-muted-foreground">{a.description}</p>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

/* ── Source registry ──────────────────────────────────────────────────────── */

function SourcesTab({ perms }: { perms: Set<string> }) {
  const sources = useQuery({ queryKey: ["dpms", "data", "sources"], queryFn: () => get<Source[]>("/data/sources") });
  const overview = useQuery({ queryKey: ["dpms", "data", "overview"], queryFn: () => get<DataOverview>("/data/overview") });
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="space-y-6">
      {adding && overview.data && <NewSource adapters={overview.data.adapters} onDone={() => setAdding(false)} />}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
          <CardTitle className="text-base">Source registry</CardTitle>
          {perms.has("datasource.manage") && <Button size="sm" onClick={() => setAdding(true)}><Plus className="mr-1 h-4 w-4" /> Register a source</Button>}
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <QueryState query={sources} what="the sources" retry={() => sources.refetch()} />
          {sources.data && (sources.data.length === 0 ? <EmptyState title="No sources yet">Register one to start.</EmptyState> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-muted-foreground">
                <th className="py-2 pr-3 font-normal">Source</th><th className="py-2 pr-3 font-normal">Adapter</th><th className="py-2 pr-3 font-normal">Feeds</th>
                <th className="py-2 pr-3 font-normal">Status</th><th className="py-2 pr-3 font-normal">Freshness</th><th className="py-2 pr-3 font-normal">Credential</th><th className="py-2" />
              </tr></thead>
              <tbody>
                {sources.data.map((s) => (
                  <SourceRow key={s._id} s={s} perms={perms} expanded={open === s._id} onToggle={() => setOpen(open === s._id ? null : s._id)} />
                ))}
              </tbody>
            </table>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function SourceRow({ s, perms, expanded, onToggle }: { s: Source; perms: Set<string>; expanded: boolean; onToggle: () => void }) {
  const test = useWrite(() => post(`/data/sources/${s._id}/test`), "Connection tested");
  const collect = useWrite((mode: string) => post(`/data/sources/${s._id}/collect`, { mode }), "Collection started: see Synchronization history");
  const status = useWrite((x: { status: string; reason: string }) => post(`/data/sources/${s._id}/status`, x), "Status changed");
  return (
    <>
      <tr className="border-b align-top">
        <td className="py-2.5 pr-3">
          <button className="text-left font-medium hover:underline" onClick={onToggle}>{s.name}</button>
          <div className="font-mono text-xs text-muted-foreground">{s.code} · v{s.version} · {s.sourceSystem}</div>
        </td>
        <td className="py-2.5 pr-3 text-muted-foreground">{s.adapterLabel}<div className="text-xs">{s.connectionType.replace("_", " ").toLowerCase()}</div></td>
        <td className="py-2.5 pr-3 text-muted-foreground">{s.authorizedScopeType === "GROUP" ? "The whole group" : "One company"}</td>
        <td className="py-2.5 pr-3">{statusBadge(s.status)}{s.running && <div className="mt-1 text-xs text-muted-foreground">collecting…</div>}</td>
        <td className="py-2.5 pr-3"><Badge variant={FRESHNESS[s.freshness]?.variant ?? "outline"}>{FRESHNESS[s.freshness]?.label ?? s.freshness}</Badge>
          <div className="mt-1 text-xs text-muted-foreground">{s.lastReadyAt ? `ready ${when(s.lastReadyAt)}` : "no ready batch"}{s.openExceptions ? ` · ${s.openExceptions} set aside` : ""}</div></td>
        <td className="py-2.5 pr-3 text-xs">{s.credentialRef ? <><span className="font-mono">{s.credentialRef}</span><div className={s.credentialSet ? "text-emerald-500" : "text-amber-500"}>{s.credentialSet ? "set on the server" : "not set on the server"}</div></> : <span className="text-muted-foreground">none</span>}</td>
        <td className="whitespace-nowrap py-2.5 text-right">
          {perms.has("datasource.manage") && s.pullable && <Button variant="ghost" size="sm" onClick={() => test.mutate(undefined)} disabled={test.isPending}>Test</Button>}
          {perms.has("datasource.sync") && s.pullable && s.status === "active" && (
            <select className={cn(selectClass, "h-8 text-xs")} value="" onChange={(e) => e.target.value && collect.mutate(e.target.value)} aria-label="Collect">
              <option value="">Collect…</option><option value="INCREMENTAL">Changes since last</option><option value="FULL">Everything</option>
            </select>
          )}
          {perms.has("datasource.manage") && s.status === "draft" && <ReasonAction label="Activate" placeholder="Why is it ready?" onConfirm={(reason) => status.mutate({ status: "active", reason })} />}
          {perms.has("datasource.manage") && s.status === "active" && <ReasonAction label="Pause" placeholder="Why pause it?" onConfirm={(reason) => status.mutate({ status: "paused", reason })} />}
        </td>
      </tr>
      {expanded && <tr className="border-b"><td colSpan={7} className="bg-muted/20 p-4"><SourceDetail s={s} perms={perms} /></td></tr>}
    </>
  );
}

function SourceDetail({ s, perms }: { s: Source; perms: Set<string> }) {
  const detail = useQuery({ queryKey: ["dpms", "data", "source", s._id], queryFn: () => get<{ source: Source; versions: SourceVersion[] }>(`/data/sources/${s._id}`) });
  const [ref, setRef] = useState(s.credentialRef ?? "");
  const [refReason, setRefReason] = useState("");
  const cred = useWrite(() => put(`/data/sources/${s._id}/credential`, { credentialRef: ref || null, reason: refReason }), "Credential reference saved");
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const imp = useWrite(() => post(`/data/sources/${s._id}/import`, { fileName, csv }), "File imported: it waits for a second person's verification");
  const [manual, setManual] = useState({ metric: "", eventAt: "", kind: "USER", externalId: "", value: "", currency: "" });
  const enter = useWrite(() => post(`/data/sources/${s._id}/manual`, { records: [{ metric: manual.metric, eventAt: manual.eventAt, value: manual.value, currency: manual.currency || null, subject: manual.kind === "USER" ? { kind: "USER", externalId: manual.externalId } : manual.kind === "CAMPAIGN" ? { kind: "CAMPAIGN", adAccountId: manual.externalId } : { kind: "ORG", orgKind: "BRANCH", value: manual.externalId } }] }), "Figure entered: it waits for approval");
  return (
    <div className="grid gap-6 text-sm lg:grid-cols-2">
      <div className="space-y-2">
        <p className="font-medium">Settings</p>
        <p className="text-muted-foreground">{s.description || "No description"} · Owner: {s.owner || "—"}</p>
        <p className="text-muted-foreground">Collection: {s.sync.schedule === "daily" ? `daily at ${s.sync.time} (Dubai)` : "when started"} · {s.sync.pageSize} per page · at most {s.sync.rateLimitPerMinute} requests a minute · {s.sync.maxRetries} retries · fresh within {s.sync.freshnessHours} h · backfill up to {s.sync.backfillMaxDays} days</p>
        <p className="text-muted-foreground">Settings: <span className="font-mono text-xs">{JSON.stringify(s.config)}</span></p>
        <p className="text-muted-foreground">Connection: {s.connection.status}{s.connection.checkedAt ? ` (${when(s.connection.checkedAt)})` : ""} {s.connection.detail}</p>
        <p className="text-muted-foreground">Incremental collection resumes after: {s.cursor.since ? when(s.cursor.since) : "the beginning"}</p>
        {perms.has("datasource.credentials") && (
          <div className="space-y-2 rounded-md border p-3">
            <p className="font-medium">Credential reference</p>
            <p className="text-xs text-muted-foreground">The name of a server variable starting DPMS_CRED_. DPMS never takes, stores or shows the secret itself.</p>
            <div className="flex gap-2"><Input value={ref} onChange={(e) => setRef(e.target.value.toUpperCase())} placeholder="DPMS_CRED_…" className="font-mono" /><Input value={refReason} onChange={(e) => setRefReason(e.target.value)} placeholder="Why" /></div>
            <Button size="sm" onClick={() => cred.mutate(undefined)} disabled={cred.isPending || refReason.trim().length < 5}>Save reference</Button>
          </div>
        )}
        {s.adapterKey === "csv-file" && s.status === "active" && perms.has("datasource.sync") && (
          <div className="space-y-2 rounded-md border p-3">
            <p className="font-medium">Upload a CSV in the DPMS template</p>
            <p className="font-mono text-[11px] text-muted-foreground">record_id, metric, date, subject_type, subject_id, subject_email, ad_account, campaign, org_kind, value, numerator, denominator, currency, unit, status, evidence</p>
            <input type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setFileName(f.name); setCsv(await f.text()); } }} />
            <Button size="sm" onClick={() => imp.mutate(undefined)} disabled={imp.isPending || !csv}><Upload className="mr-1 h-4 w-4" /> Import {fileName}</Button>
          </div>
        )}
        {s.adapterKey === "manual-entry" && s.status === "active" && perms.has("datasource.sync") && (
          <div className="grid gap-2 rounded-md border p-3 sm:grid-cols-2">
            <p className="font-medium sm:col-span-2">Enter a figure</p>
            <Input placeholder="Metric code" value={manual.metric} onChange={(e) => setManual({ ...manual, metric: e.target.value.toUpperCase() })} />
            <input type="date" className={selectClass} value={manual.eventAt} onChange={(e) => setManual({ ...manual, eventAt: e.target.value })} />
            <select className={selectClass} value={manual.kind} onChange={(e) => setManual({ ...manual, kind: e.target.value })}><option value="USER">A person (their id in this source)</option><option value="CAMPAIGN">An ad account</option><option value="ORG">A branch</option></select>
            <Input placeholder="Id or value" value={manual.externalId} onChange={(e) => setManual({ ...manual, externalId: e.target.value })} />
            <Input placeholder="Value" value={manual.value} onChange={(e) => setManual({ ...manual, value: e.target.value })} />
            <Input placeholder="Currency (money only)" value={manual.currency} onChange={(e) => setManual({ ...manual, currency: e.target.value.toUpperCase() })} />
            <Button size="sm" className="sm:col-span-2" onClick={() => enter.mutate(undefined)} disabled={enter.isPending || !manual.metric || !manual.eventAt}>Enter for approval</Button>
          </div>
        )}
      </div>
      <div>
        <p className="mb-2 font-medium">Version history</p>
        <QueryState query={detail} what="the history" />
        <ul className="space-y-1.5">
          {detail.data?.versions.map((v) => (
            <li key={v._id} className="rounded-md border px-3 py-2">
              <div className="flex justify-between"><span className="font-medium">Version {v.version}</span><span className="text-xs text-muted-foreground">{when(v.at)} · {v.changedByEmail}</span></div>
              <p className="text-xs text-muted-foreground">{v.reason}</p>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function NewSource({ adapters, onDone }: { adapters: AdapterInfo[]; onDone: () => void }) {
  const facets = useFacets();
  const [f, setF] = useState({ name: "", code: "", adapterKey: adapters[0]?.key ?? "", sourceSystem: "", scopeType: "GROUP", company: "", owner: "", description: "", reason: "" });
  const [config, setConfig] = useState<Record<string, string>>({});
  const adapter = adapters.find((a) => a.key === f.adapterKey);
  const save = useWrite(() => post("/data/sources", {
    name: f.name, code: f.code || undefined, adapterKey: f.adapterKey, connectionType: adapter?.connectionTypes[0], sourceSystem: f.sourceSystem,
    authorizedScopeType: f.scopeType, authorizedScope: f.company || undefined, owner: f.owner, description: f.description, reason: f.reason,
    config: Object.fromEntries(Object.entries(config).filter(([, v]) => v !== "")),
  }), "Source registered as a draft");
  return (
    <FormCard title="Register a data source" onClose={onDone}>
      <Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Dubai sales CRM" /></Field>
      <Field label="Code (optional, never reused)"><Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} placeholder="SRC-…" /></Field>
      <Field label="Adapter">
        <select className={cn(selectClass, "w-full")} value={f.adapterKey} onChange={(e) => { setF({ ...f, adapterKey: e.target.value }); setConfig({}); }}>
          {adapters.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
        </select>
      </Field>
      <Field label="Id namespace of the system (identity mappings are per namespace)"><Input value={f.sourceSystem} onChange={(e) => setF({ ...f, sourceSystem: e.target.value.toUpperCase() })} placeholder="SALES_CRM_DUBAI" /></Field>
      <Field label="Its data may be attributed to">
        <select className={cn(selectClass, "w-full")} value={f.scopeType} onChange={(e) => setF({ ...f, scopeType: e.target.value })}><option value="GROUP">The whole group</option><option value="COMPANY">One company</option></select>
      </Field>
      {f.scopeType === "COMPANY" && (
        <Field label="Company">
          <select className={cn(selectClass, "w-full")} value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })}><option value="">Pick</option>{facets.data?.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </Field>
      )}
      {adapter?.configFields.map((c) => (
        <Field key={c.key} label={c.label}>
          {c.type === "enum" ? (
            <select className={cn(selectClass, "w-full")} value={config[c.key] ?? ""} onChange={(e) => setConfig({ ...config, [c.key]: e.target.value })}><option value="">Pick</option>{c.options?.map((o) => <option key={o} value={o}>{o}</option>)}</select>
          ) : <Input value={config[c.key] ?? ""} onChange={(e) => setConfig({ ...config, [c.key]: e.target.value })} />}
          {c.help && <span className="text-xs">{c.help}</span>}
        </Field>
      ))}
      <Field label="Owner"><Input value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })} placeholder="Team or person responsible" /></Field>
      <Field label="Description"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <Field label="Reason" className="md:col-span-2"><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Approved by…" /></Field>
      <div className="md:col-span-2">
        <Button onClick={() => save.mutate(undefined)} disabled={save.isPending || !f.name || !f.sourceSystem || f.reason.length < 5}>Register as draft</Button>
        <p className="mt-2 text-xs text-muted-foreground">Secrets never go in settings; addresses must be on the server&apos;s allowlist; a source starts as a draft.</p>
      </div>
    </FormCard>
  );
}

/* ── Metric registry ──────────────────────────────────────────────────────── */

const EMPTY_METRIC = { code: "", name: "", description: "", sourceSystem: "", sourceField: "", dataType: "INTEGER", unit: "count", aggregation: "SUM", attribution: "EMPLOYEE", numeratorLabel: "", denominatorLabel: "", dateBasis: "EVENT", periodGranularity: "DAY", freshnessHours: "26", levels: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"], min: "", max: "", maxDecimals: "0", allowNegative: false };

function MetricsTab({ perms }: { perms: Set<string> }) {
  const metrics = useQuery({ queryKey: ["dpms", "data", "metrics"], queryFn: () => get<MetricGroup[]>("/data/metrics") });
  const [form, setForm] = useState<typeof EMPTY_METRIC | null>(null);
  const create = useWrite(() => post("/data/metrics", {
    ...form, freshnessHours: Number(form!.freshnessHours), validation: { min: form!.min || null, max: form!.max || null, maxDecimals: Number(form!.maxDecimals), allowNegative: form!.allowNegative },
  }).then(() => setForm(null)), "Metric draft saved");
  const publish = useWrite((x: { id: string; effectiveFrom: string; reason: string }) => post(`/data/metrics/${x.id}/publish`, x), "Metric published");
  const retire = useWrite((x: { id: string; reason: string }) => post(`/data/metrics/${x.id}/retire`, x), "Metric retired");
  const discard = useWrite((id: string) => api.delete(`/dpms/data/metrics/${id}`), "Draft discarded");
  const [pubDay, setPubDay] = useState<Record<string, string>>({});
  return (
    <div className="space-y-6">
      {form && (
        <FormCard title="New metric (or a new version of one)" onClose={() => setForm(null)}>
          <Field label="Code"><Input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} placeholder="LEAD_COUNT" /></Field>
          <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Source system"><Input value={form.sourceSystem} onChange={(e) => setForm({ ...form, sourceSystem: e.target.value.toUpperCase() })} placeholder="DEMO_CRM" /></Field>
          <Field label="Source field"><Input value={form.sourceField} onChange={(e) => setForm({ ...form, sourceField: e.target.value })} placeholder="leads.count" /></Field>
          <Field label="Data type"><select className={cn(selectClass, "w-full")} value={form.dataType} onChange={(e) => setForm({ ...form, dataType: e.target.value })}>{["INTEGER", "DECIMAL", "MONEY", "PERCENT", "DURATION", "RATIO"].map((x) => <option key={x}>{x}</option>)}</select></Field>
          <Field label="Unit (money: “money”; the currency is on each value)"><Input value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></Field>
          <Field label="Aggregation"><select className={cn(selectClass, "w-full")} value={form.aggregation} onChange={(e) => setForm({ ...form, aggregation: e.target.value })}>{["SUM", "AVERAGE", "MIN", "MAX", "LATEST", "RATIO_OF_SUMS"].map((x) => <option key={x}>{x}</option>)}</select></Field>
          <Field label="Attributed to"><select className={cn(selectClass, "w-full")} value={form.attribution} onChange={(e) => setForm({ ...form, attribution: e.target.value })}><option value="EMPLOYEE">The person (identity mapping)</option><option value="CAMPAIGN">The campaign&apos;s owner</option><option value="ORG_UNIT">A unit (organization mapping)</option></select></Field>
          {form.dataType === "RATIO" && <>
            <Field label="Numerator"><Input value={form.numeratorLabel} onChange={(e) => setForm({ ...form, numeratorLabel: e.target.value })} placeholder="Qualified leads" /></Field>
            <Field label="Denominator"><Input value={form.denominatorLabel} onChange={(e) => setForm({ ...form, denominatorLabel: e.target.value })} placeholder="Leads" /></Field>
          </>}
          <Field label="Date basis"><select className={cn(selectClass, "w-full")} value={`${form.dateBasis}:${form.periodGranularity}`} onChange={(e) => { const [b, g] = e.target.value.split(":"); setForm({ ...form, dateBasis: b, periodGranularity: g }); }}><option value="EVENT:DAY">Events on a day</option><option value="PERIOD:MONTH">A value for a month</option></select></Field>
          <Field label="Fresh within (hours)"><Input value={form.freshnessHours} onChange={(e) => setForm({ ...form, freshnessHours: e.target.value })} /></Field>
          <Field label="Valid from … to (optional)"><div className="flex gap-2"><Input value={form.min} onChange={(e) => setForm({ ...form, min: e.target.value })} placeholder="min" /><Input value={form.max} onChange={(e) => setForm({ ...form, max: e.target.value })} placeholder="max" /></div></Field>
          <Field label="Decimal places allowed"><Input value={form.maxDecimals} onChange={(e) => setForm({ ...form, maxDecimals: e.target.value })} /></Field>
          <Field label="Assessment levels" className="md:col-span-2">
            <div className="flex flex-wrap gap-2">{["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"].map((l) => (
              <label key={l} className="flex items-center gap-1.5 rounded-md border px-2 py-1"><input type="checkbox" checked={form.levels.includes(l)} onChange={() => setForm({ ...form, levels: form.levels.includes(l) ? form.levels.filter((x) => x !== l) : [...form.levels, l] })} />{l.toLowerCase()}</label>
            ))}</div>
          </Field>
          <div className="md:col-span-2"><Button onClick={() => create.mutate(undefined)} disabled={create.isPending || !form.code || !form.name}>Save draft</Button>
            <p className="mt-2 text-xs text-muted-foreground">The server refuses definitions that would mislead: adding ratios or percentages, money without currencies, ratios without both parts. No KPI formula is defined here.</p></div>
        </FormCard>
      )}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
          <CardTitle className="text-base">Metric registry</CardTitle>
          {perms.has("datasource.manage") && <Button size="sm" onClick={() => setForm({ ...EMPTY_METRIC })}><Plus className="mr-1 h-4 w-4" /> New metric</Button>}
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <QueryState query={metrics} what="the metrics" retry={() => metrics.refetch()} />
          {metrics.data && (metrics.data.length === 0 ? <EmptyState title="No metrics yet">Define one to start.</EmptyState> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3 font-normal">Metric</th><th className="py-2 pr-3 font-normal">Definition</th><th className="py-2 pr-3 font-normal">In force</th><th className="py-2 pr-3 font-normal">Versions</th><th className="py-2" /></tr></thead>
              <tbody>
                {metrics.data.map((g) => {
                  const m: MetricVersion = g.inForce ?? g.draft ?? g.versions[0];
                  return (
                    <tr key={g.code} className="border-b align-top last:border-0">
                      <td className="py-2.5 pr-3"><div className="font-medium">{m.name}</div><div className="font-mono text-xs text-muted-foreground">{g.code} · {m.sourceSystem}.{m.sourceField}</div></td>
                      <td className="py-2.5 pr-3 text-xs text-muted-foreground">
                        {m.dataType.toLowerCase()} in {m.unit} · {m.aggregation.toLowerCase().replace(/_/g, " ")} · {m.additive ? "additive" : "not additive"}
                        {m.dataType === "RATIO" && <div>{m.numeratorLabel} ÷ {m.denominatorLabel}</div>}
                        <div>attributed to {m.attribution.toLowerCase().replace("_", " ")} · levels {m.levels.map((l) => l.toLowerCase()).join(", ")}</div>
                      </td>
                      <td className="py-2.5 pr-3">{g.inForce ? <><Badge variant="success">{g.inForce.versionId}</Badge><div className="mt-1 text-xs text-muted-foreground">since {day(g.inForce.effectiveFrom)}</div></> : <span className="text-xs text-muted-foreground">none</span>}</td>
                      <td className="py-2.5 pr-3 text-xs text-muted-foreground">{g.versions.map((v) => <div key={v._id}>{v.versionId}: {v.status}{v.effectiveFrom ? ` ${day(v.effectiveFrom)} – ${v.effectiveTo ? day(v.effectiveTo) : "open"}` : ""}</div>)}</td>
                      <td className="whitespace-nowrap py-2.5 text-right">
                        {g.draft && perms.has("datasource.manage") && (
                          <div className="flex flex-col items-end gap-1">
                            <span className="text-xs text-muted-foreground">Draft {g.draft.versionId}</span>
                            <input type="date" className={cn(selectClass, "h-8 text-xs")} value={pubDay[g.code] ?? ""} onChange={(e) => setPubDay({ ...pubDay, [g.code]: e.target.value })} />
                            {pubDay[g.code] && <ReasonAction label="Publish" placeholder="Approved by…" onConfirm={(reason) => publish.mutate({ id: g.draft!._id, effectiveFrom: pubDay[g.code], reason })} />}
                            <Button variant="ghost" size="sm" className="text-destructive" onClick={() => discard.mutate(g.draft!._id)}>Discard draft</Button>
                          </div>
                        )}
                        {g.inForce && !g.draft && perms.has("datasource.manage") && <ReasonAction label="Retire" tone="destructive" placeholder="Why retire it?" onConfirm={(reason) => retire.mutate({ id: g.inForce!._id, reason })} />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

/* ── Mappings ─────────────────────────────────────────────────────────────── */

function MappingTable({ kind, perms, columns }: { kind: "identity" | "org" | "campaign"; perms: Set<string>; columns: { head: string; cell: (m: Mapping) => React.ReactNode }[] }) {
  const [status, setStatus] = useState("");
  const rows = useQuery({ queryKey: ["dpms", "data", "mappings", kind, status], queryFn: () => get<Mapping[]>(`/data/mappings/${kind}`, status ? { status } : {}) });
  const verify = useWrite((x: { id: string; reason: string }) => post(`/data/mappings/${kind}/${x.id}/verify`, x), "Mapping verified");
  const close = useWrite((x: { id: string; reason: string }) => post(`/data/mappings/${kind}/${x.id}/close`, x), "Mapping closed");
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
        <CardTitle className="text-base">{kind === "identity" ? "Identity mappings" : kind === "org" ? "Organization mappings" : "Campaign ownership"}</CardTitle>
        <select className={selectClass} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">All</option><option value="PROPOSED">Proposed</option><option value="VERIFIED">Verified</option><option value="REMOVED">Removed</option><option value="REJECTED">Rejected</option></select>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <QueryState query={rows} what="the mappings" retry={() => rows.refetch()} />
        {rows.data && (rows.data.length === 0 ? <EmptyState title="None">Nothing mapped here yet.</EmptyState> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground">{columns.map((c) => <th key={c.head} className="py-2 pr-3 font-normal">{c.head}</th>)}<th className="py-2 pr-3 font-normal">Dates</th><th className="py-2 pr-3 font-normal">Status</th><th className="py-2" /></tr></thead>
            <tbody>
              {rows.data.map((m) => (
                <tr key={m._id} className="border-b align-top last:border-0">
                  {columns.map((c) => <td key={c.head} className="py-2.5 pr-3">{c.cell(m)}</td>)}
                  <td className="py-2.5 pr-3 text-xs text-muted-foreground">{new Date(m.validFrom) < new Date("2001-01-01") ? "always" : day(m.validFrom)} – {m.validTo ? day(m.validTo) : "open"}</td>
                  <td className="py-2.5 pr-3">{statusBadge(m.status)}<div className="mt-1 text-xs text-muted-foreground">{m.status === "PROPOSED" && m.method === "EMAIL_SUGGESTED" ? "Proposed by the engine: the same email in both systems. Verify only after checking." : `${m.verifiedByEmail ? `verified by ${m.verifiedByEmail}` : `by ${m.proposedByEmail}`}${m.method === "EMAIL_SUGGESTED" ? " (proposed by the engine from the same email)" : ""}${m.reason ? `: ${m.reason}` : ""}`}</div>{m.closeReason && <div className="text-xs text-muted-foreground">closed by {m.closedByEmail}: {m.closeReason}</div>}</td>
                  <td className="whitespace-nowrap py-2.5 text-right">
                    {perms.has("mapping.manage") && m.status === "PROPOSED" && <ReasonAction label="Verify" placeholder="How was it checked?" onConfirm={(reason) => verify.mutate({ id: m._id, reason })} />}
                    {perms.has("mapping.manage") && m.live && <ReasonAction label={m.status === "PROPOSED" ? "Reject" : "Remove"} tone="destructive" placeholder="Why?" onConfirm={(reason) => close.mutate({ id: m._id, reason })} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </CardContent>
    </Card>
  );
}

function IdentityTab({ perms }: { perms: Set<string> }) {
  const [f, setF] = useState<{ sourceSystem: string; externalId: string; externalLabel: string; employee: string; validFrom: string; validTo: string; reason: string } | null>(null);
  const save = useWrite(() => post("/data/mappings/identity", { ...f, verify: true }).then(() => setF(null)), "Identity mapping verified");
  return (
    <div className="space-y-6">
      <Notice icon={Database} title="People are matched by verified ids, never by name">
        A system&apos;s user id maps to an HRMS employee for a span of time. An email match is only a proposal for a person to verify; nobody maps or verifies themselves.
      </Notice>
      {f && (
        <FormCard title="Map a system's user to an HRMS employee" onClose={() => setF(null)}>
          <Field label="Source system"><Input value={f.sourceSystem} onChange={(e) => setF({ ...f, sourceSystem: e.target.value.toUpperCase() })} placeholder="DEMO_CRM" /></Field>
          <Field label="User id in that system"><Input value={f.externalId} onChange={(e) => setF({ ...f, externalId: e.target.value })} /></Field>
          <Field label="Label (shown only, never matched)"><Input value={f.externalLabel} onChange={(e) => setF({ ...f, externalLabel: e.target.value })} /></Field>
          <Field label="HRMS employee"><EmployeePicker value={f.employee} onChange={(employee) => setF({ ...f, employee })} /></Field>
          <Field label="From (optional)"><input type="date" className={cn(selectClass, "w-full")} value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} /></Field>
          <Field label="Until (optional)"><input type="date" className={cn(selectClass, "w-full")} value={f.validTo} onChange={(e) => setF({ ...f, validTo: e.target.value })} /></Field>
          <Field label="How was it checked?" className="md:col-span-2"><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
          <div className="md:col-span-2"><Button onClick={() => save.mutate(undefined)} disabled={save.isPending || !f.externalId || !f.employee || f.reason.length < 5}>Verify mapping</Button></div>
        </FormCard>
      )}
      {perms.has("mapping.manage") && !f && <Button size="sm" onClick={() => setF({ sourceSystem: "", externalId: "", externalLabel: "", employee: "", validFrom: "", validTo: "", reason: "" })}><Plus className="mr-1 h-4 w-4" /> Map a user</Button>}
      <MappingTable kind="identity" perms={perms} columns={[
        { head: "In the source", cell: (m) => <><div className="font-mono text-xs">{m.sourceSystem}</div><div>{m.externalId}</div><div className="text-xs text-muted-foreground">{m.externalLabel || m.externalEmail}</div></> },
        { head: "HRMS employee", cell: (m) => <>{m.employeeName ?? "?"} <span className="font-mono text-xs text-muted-foreground">{m.hrmsId}</span></> },
      ]} />
    </div>
  );
}

function OrgTab({ perms }: { perms: Set<string> }) {
  const facets = useFacets();
  const [f, setF] = useState<{ sourceSystem: string; kind: string; externalValue: string; unit: string; company: string; dimensionValue: string; reason: string } | null>(null);
  const save = useWrite(() => post("/data/mappings/org", f).then(() => setF(null)), "Organization mapping saved");
  const units = f?.kind === "COMPANY" ? facets.data?.companies : f?.kind === "DEPARTMENT" ? facets.data?.departments : f?.kind === "TEAM" ? facets.data?.teams : null;
  return (
    <div className="space-y-6">
      {f && (
        <FormCard title="Map a system's organization value" onClose={() => setF(null)}>
          <Field label="Source system"><Input value={f.sourceSystem} onChange={(e) => setF({ ...f, sourceSystem: e.target.value.toUpperCase() })} /></Field>
          <Field label="Kind"><select className={cn(selectClass, "w-full")} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value, unit: "" })}>{["COMPANY", "BRANCH", "DEPARTMENT", "TEAM", "BRAND", "BUSINESS_UNIT"].map((k) => <option key={k} value={k}>{k.replace("_", " ").toLowerCase()}</option>)}</select></Field>
          <Field label="Value as the source writes it"><Input value={f.externalValue} onChange={(e) => setF({ ...f, externalValue: e.target.value })} /></Field>
          {units ? (
            <Field label="DPMS unit"><select className={cn(selectClass, "w-full")} value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })}><option value="">Pick</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}{u.companyName ? ` · ${u.companyName}` : ""}</option>)}</select>
              {f.kind === "TEAM" && <span className="text-xs text-amber-500">Teams named only by HRMS text (derived ids) are refused until HRMS has team ids (DEP-02).</span>}</Field>
          ) : <>
            <Field label="Company"><select className={cn(selectClass, "w-full")} value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })}><option value="">Pick</option>{facets.data?.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
            <Field label="Name in DPMS"><Input value={f.dimensionValue} onChange={(e) => setF({ ...f, dimensionValue: e.target.value })} /></Field>
          </>}
          <Field label="Reason" className="md:col-span-2"><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
          <div className="md:col-span-2"><Button onClick={() => save.mutate(undefined)} disabled={save.isPending || !f.externalValue || f.reason.length < 5}>Save mapping</Button></div>
        </FormCard>
      )}
      {perms.has("mapping.manage") && !f && <Button size="sm" onClick={() => setF({ sourceSystem: "", kind: "BRANCH", externalValue: "", unit: "", company: "", dimensionValue: "", reason: "" })}><Plus className="mr-1 h-4 w-4" /> Map a value</Button>}
      <MappingTable kind="org" perms={perms} columns={[
        { head: "In the source", cell: (m) => <><div className="font-mono text-xs">{m.sourceSystem} · {m.kind?.toLowerCase().replace("_", " ")}</div><div>{m.externalLabel || m.externalValue}</div></> },
        { head: "In DPMS", cell: (m) => <>{m.unitName ?? m.dimensionValue}<div className="text-xs text-muted-foreground">{m.companyName}</div></> },
      ]} />
    </div>
  );
}

function CampaignTab({ perms }: { perms: Set<string> }) {
  const facets = useFacets();
  const [f, setF] = useState<{ sourceSystem: string; adAccountId: string; campaignId: string; campaignName: string; ownerType: string; owner: string; reason: string } | null>(null);
  const save = useWrite(() => post("/data/mappings/campaign", f).then(() => setF(null)), "Campaign ownership saved");
  return (
    <div className="space-y-6">
      {f && (
        <FormCard title="Who owns an advertising account's or a campaign's results" onClose={() => setF(null)}>
          <Field label="Source system"><Input value={f.sourceSystem} onChange={(e) => setF({ ...f, sourceSystem: e.target.value.toUpperCase() })} /></Field>
          <Field label="Advertising account id"><Input value={f.adAccountId} onChange={(e) => setF({ ...f, adAccountId: e.target.value })} /></Field>
          <Field label="Campaign id (empty: the whole account)"><Input value={f.campaignId} onChange={(e) => setF({ ...f, campaignId: e.target.value })} /></Field>
          <Field label="Campaign name"><Input value={f.campaignName} onChange={(e) => setF({ ...f, campaignName: e.target.value })} /></Field>
          <Field label="Owner"><select className={cn(selectClass, "w-full")} value={f.ownerType} onChange={(e) => setF({ ...f, ownerType: e.target.value, owner: "" })}><option value="EMPLOYEE">A person</option><option value="DEPARTMENT">A department</option><option value="COMPANY">A company</option></select></Field>
          <Field label="Who">{f.ownerType === "EMPLOYEE" ? <EmployeePicker value={f.owner} onChange={(owner) => setF({ ...f, owner })} /> : (
            <select className={cn(selectClass, "w-full")} value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}><option value="">Pick</option>{(f.ownerType === "COMPANY" ? facets.data?.companies : facets.data?.departments)?.map((u) => <option key={u.id} value={u.id}>{u.name}{u.companyName ? ` · ${u.companyName}` : ""}</option>)}</select>
          )}</Field>
          <Field label="Reason" className="md:col-span-2"><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
          <div className="md:col-span-2"><Button onClick={() => save.mutate(undefined)} disabled={save.isPending || !f.adAccountId || !f.owner || f.reason.length < 5}>Save ownership</Button></div>
        </FormCard>
      )}
      {perms.has("mapping.manage") && !f && <Button size="sm" onClick={() => setF({ sourceSystem: "", adAccountId: "", campaignId: "", campaignName: "", ownerType: "EMPLOYEE", owner: "", reason: "" })}><Plus className="mr-1 h-4 w-4" /> Assign an owner</Button>}
      <MappingTable kind="campaign" perms={perms} columns={[
        { head: "Account / campaign", cell: (m) => <><div className="font-mono text-xs">{m.sourceSystem}</div><div>{m.adAccountId}{m.campaignId ? ` / ${m.campaignId}` : " (whole account)"}</div><div className="text-xs text-muted-foreground">{m.campaignName}</div></> },
        { head: "Owner", cell: (m) => <>{m.ownerName ?? "?"}<div className="text-xs text-muted-foreground">{m.ownerType?.toLowerCase()} · {m.companyName}</div></> },
      ]} />
    </div>
  );
}

/* ── Currency ─────────────────────────────────────────────────────────────── */

function CurrencyTab({ perms }: { perms: Set<string> }) {
  const cur = useQuery({ queryKey: ["dpms", "data", "currency"], queryFn: () => get<CurrencyView>("/data/currency") });
  const facets = useFacets();
  const [r, setR] = useState({ currency: "", direction: "basePerUnit", value: "", effectiveFrom: "", rateSource: "", reason: "" });
  const addRate = useWrite(() => post("/data/currency/rates", { currency: r.currency, [r.direction]: r.value, effectiveFrom: r.effectiveFrom, rateSource: r.rateSource, reason: r.reason }), "Rate added");
  const withdraw = useWrite((x: { id: string; reason: string }) => post(`/data/currency/rates/${x.id}/withdraw`, x), "Rate withdrawn");
  const [c, setC] = useState({ code: "", name: "", exponent: "2", reason: "" });
  const addCur = useWrite(() => post("/data/currency/currencies", { ...c, exponent: Number(c.exponent) }), "Currency added");
  const [w, setW] = useState<{ company: string; weekend: number[]; reason: string }>({ company: "", weekend: [0, 6], reason: "" });
  const weekend = useWrite(() => put("/data/currency/weekend", { company: w.company || undefined, weekend: w.weekend, reason: w.reason }), "Working week saved");
  const d = cur.data;
  const base = d?.settings.baseCurrency ?? "AED";
  return (
    <div className="space-y-6">
      <QueryState query={cur} what="the currency configuration" retry={() => cur.refetch()} />
      {d && (
        <>
          <Notice icon={Database} title={`Reporting currency: ${base}`}>
            Every amount keeps its own currency and exact minor units; the {base} figure beside it records the rate, its source and its day. A rate means &ldquo;1 unit = x {base}&rdquo; and converting always multiplies by it. Amounts in different currencies are never added without converting.
          </Notice>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Rates in force today ({day(`${d.today}T12:00:00Z`)})</CardTitle></CardHeader>
              <CardContent className="space-y-1.5 text-sm">
                {d.inForce.map((x) => <div key={x.currency} className="flex justify-between"><span>{x.currency}</span><span className="tabular-nums">{x.rate ? `1 ${x.currency} = ${x.rate.basePerUnit} ${base} · 1 ${base} = ${x.rate.unitsPerBase} ${x.currency}` : <span className="text-amber-500">no rate: amounts are set aside</span>}</span></div>)}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Currencies</CardTitle></CardHeader>
              <CardContent className="space-y-1.5 text-sm">
                {d.currencies.map((x) => <div key={x._id} className="flex justify-between"><span>{x.code} · {x.name}</span><span className="text-muted-foreground">{x.exponent} decimal places{x.code === base ? " · reporting currency" : ""}</span></div>)}
                {perms.has("datasource.manage") && (
                  <div className="mt-3 grid grid-cols-4 gap-2"><Input placeholder="Code" value={c.code} onChange={(e) => setC({ ...c, code: e.target.value.toUpperCase() })} /><Input placeholder="Name" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} /><Input placeholder="Places" value={c.exponent} onChange={(e) => setC({ ...c, exponent: e.target.value })} /><Input placeholder="Reason" value={c.reason} onChange={(e) => setC({ ...c, reason: e.target.value })} />
                    <Button size="sm" className="col-span-4" onClick={() => addCur.mutate(undefined)} disabled={!c.code || c.reason.length < 5}>Add currency</Button></div>
                )}
              </CardContent>
            </Card>
          </div>
          {perms.has("datasource.manage") && (
            <FormCard title="Add an exchange rate" onClose={() => setR({ currency: "", direction: "basePerUnit", value: "", effectiveFrom: "", rateSource: "", reason: "" })}>
              <Field label="Currency"><select className={cn(selectClass, "w-full")} value={r.currency} onChange={(e) => setR({ ...r, currency: e.target.value })}><option value="">Pick</option>{d.currencies.filter((x) => x.code !== base).map((x) => <option key={x._id}>{x.code}</option>)}</select></Field>
              <Field label="Stated as"><select className={cn(selectClass, "w-full")} value={r.direction} onChange={(e) => setR({ ...r, direction: e.target.value })}><option value="basePerUnit">1 {r.currency || "unit"} = x {base}</option><option value="unitsPerBase">1 {base} = x {r.currency || "units"}</option></select></Field>
              <Field label="x"><Input value={r.value} onChange={(e) => setR({ ...r, value: e.target.value })} placeholder="0.044" /></Field>
              <Field label="From"><input type="date" className={cn(selectClass, "w-full")} value={r.effectiveFrom} onChange={(e) => setR({ ...r, effectiveFrom: e.target.value })} /></Field>
              <Field label="Rate source"><Input value={r.rateSource} onChange={(e) => setR({ ...r, rateSource: e.target.value })} placeholder="Finance policy rate" /></Field>
              <Field label="Reason"><Input value={r.reason} onChange={(e) => setR({ ...r, reason: e.target.value })} /></Field>
              <div className="md:col-span-2"><Button onClick={() => addRate.mutate(undefined)} disabled={addRate.isPending || !r.currency || !r.value || !r.effectiveFrom || r.reason.length < 5}>Add rate</Button>
                <p className="mt-2 text-xs text-muted-foreground">A rate given as &ldquo;1 {base} = x&rdquo; is turned round once, exactly, and stored as &ldquo;1 unit = x {base}&rdquo;.</p></div>
            </FormCard>
          )}
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Rate history</CardTitle></CardHeader>
            <CardContent className="overflow-x-auto">
              {d.rates.length === 0 ? <EmptyState title="No rates">Amounts in other currencies are set aside until a rate covers their day.</EmptyState> : (
                <table className="w-full text-sm">
                  <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3 font-normal">Rate</th><th className="py-2 pr-3 font-normal">From</th><th className="py-2 pr-3 font-normal">Source</th><th className="py-2 pr-3 font-normal">Status</th><th className="py-2" /></tr></thead>
                  <tbody>{d.rates.map((x) => (
                    <tr key={x._id} className="border-b last:border-0"><td className="py-2 pr-3 tabular-nums">1 {x.currency} = {x.basePerUnit} {x.baseCurrency}<div className="text-xs text-muted-foreground">1 {x.baseCurrency} = {x.unitsPerBase} {x.currency}</div></td><td className="py-2 pr-3">{x.effectiveFrom}</td><td className="py-2 pr-3 text-muted-foreground">{x.rateSource}<div className="text-xs">by {x.enteredByEmail}: {x.reason}</div></td><td className="py-2 pr-3">{x.status === "ACTIVE" ? <Badge variant="success">Active</Badge> : <Badge variant="secondary">Withdrawn</Badge>}{x.withdrawReason && <div className="text-xs text-muted-foreground">{x.withdrawReason}</div>}</td>
                      <td className="py-2 text-right">{x.status === "ACTIVE" && perms.has("datasource.manage") && <ReasonAction label="Withdraw" tone="destructive" placeholder="Why is it wrong?" onConfirm={(reason) => withdraw.mutate({ id: x._id, reason })} />}</td></tr>
                  ))}</tbody>
                </table>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Working week</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p className="text-muted-foreground">Default weekend: {d.settings.defaultWeekend.map((x) => WEEKDAYS[x]).join(", ")}. {d.settings.companyWeekends.map((c) => `${c.companyName}: ${c.weekend.map((x) => WEEKDAYS[x]).join(", ")}`).join(" · ")}</p>
              <p className="text-xs text-muted-foreground">Each value&apos;s day is taken in its company&apos;s time zone (from its HRMS record or policy), and marked as a working day or not.</p>
              {perms.has("datasource.manage") && (
                <div className="flex flex-wrap items-center gap-2">
                  <select className={selectClass} value={w.company} onChange={(e) => setW({ ...w, company: e.target.value })}><option value="">Default for all companies</option>{facets.data?.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                  {WEEKDAYS.map((n, i) => <label key={n} className="flex items-center gap-1"><input type="checkbox" checked={w.weekend.includes(i)} onChange={() => setW({ ...w, weekend: w.weekend.includes(i) ? w.weekend.filter((x) => x !== i) : [...w.weekend, i] })} />{n}</label>)}
                  <Input className="w-48" placeholder="Reason" value={w.reason} onChange={(e) => setW({ ...w, reason: e.target.value })} />
                  <Button size="sm" onClick={() => weekend.mutate(undefined)} disabled={w.reason.length < 5}>Save</Button>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

/* ── Synchronization history ──────────────────────────────────────────────── */

function BatchesTab({ perms }: { perms: Set<string> }) {
  const batches = useQuery({ queryKey: ["dpms", "data", "batches"], queryFn: () => get<Batch[]>("/data/batches"), refetchInterval: 5000 });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2"><CardTitle className="text-base">Synchronization history</CardTitle><Button variant="ghost" size="sm" onClick={() => batches.refetch()}><RefreshCw className="h-4 w-4" /></Button></CardHeader>
        <CardContent className="overflow-x-auto">
          <QueryState query={batches} what="the batches" retry={() => batches.refetch()} />
          {batches.data && (batches.data.length === 0 ? <EmptyState title="No collection yet">Collect from a source, upload a file or enter figures.</EmptyState> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3 font-normal">Batch</th><th className="py-2 pr-3 font-normal">How</th><th className="py-2 pr-3 font-normal">Collection</th><th className="py-2 pr-3 font-normal">Counts</th><th className="py-2 pr-3 font-normal">Readiness</th></tr></thead>
              <tbody>
                {batches.data.map((b) => (
                  <BatchRow key={b._id} b={b} perms={perms} expanded={open === b._id} onToggle={() => setOpen(open === b._id ? null : b._id)} />
                ))}
              </tbody>
            </table>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function BatchRow({ b, perms, expanded, onToggle }: { b: Batch; perms: Set<string>; expanded: boolean; onToggle: () => void }) {
  return (
    <>
      <tr className="border-b align-top">
        <td className="py-2.5 pr-3"><button className="font-mono text-xs font-medium hover:underline" onClick={onToggle}>{b.batchId}</button><div className="text-xs text-muted-foreground">{b.sourceCode} v{b.sourceVersion}</div></td>
        <td className="py-2.5 pr-3 text-xs text-muted-foreground">{b.mode.toLowerCase()} · {b.trigger.toLowerCase()}<div>{when(b.startedAt)} · {b.startedByEmail}</div>{b.fileName && <div>{b.fileName}</div>}</td>
        <td className="py-2.5 pr-3"><Badge variant={b.status === "COMPLETE" ? "success" : b.status === "RUNNING" ? "outline" : "warning"}>{b.status.toLowerCase()}</Badge>
          <div className="mt-1 text-xs text-muted-foreground">{b.counts.pages} page{b.counts.pages === 1 ? "" : "s"}{b.counts.retries ? ` · ${b.counts.retries} retries` : ""}{b.reconciliation.supported ? ` · ${b.reconciliation.matched === null ? "not counted" : b.reconciliation.matched ? "reconciled" : "doesn't reconcile"}` : ""}</div>{b.error && <div className="text-xs text-destructive">{b.error}</div>}</td>
        <td className="py-2.5 pr-3 text-xs text-muted-foreground tabular-nums">{b.counts.fetched} fetched · {b.counts.staged} new · {b.counts.corrected} corrected · {b.counts.unchanged} unchanged · {b.counts.duplicates} duplicates · {b.counts.quarantined} set aside · {b.counts.missing} missing · {b.counts.invalid} invalid</td>
        <td className="py-2.5 pr-3"><Badge variant={READINESS[b.readiness].variant}>{READINESS[b.readiness].label}</Badge>{b.readinessReasons.map((r) => <div key={r} className="mt-1 text-xs text-muted-foreground">{r}</div>)}{b.verifiedByEmail && <div className="text-xs text-muted-foreground">verified by {b.verifiedByEmail}</div>}</td>
      </tr>
      {expanded && <tr className="border-b"><td colSpan={5} className="bg-muted/20 p-4"><BatchDetailView id={b._id} perms={perms} /></td></tr>}
    </>
  );
}

function BatchDetailView({ id, perms }: { id: string; perms: Set<string> }) {
  const d = useQuery({ queryKey: ["dpms", "data", "batch", id], queryFn: () => get<BatchDetail>(`/data/batches/${id}`) });
  const verify = useWrite((reason: string) => post(`/data/batches/${id}/verify`, { reason }), "Batch verified");
  const reject = useWrite((reason: string) => post(`/data/batches/${id}/reject`, { reason }), "Batch rejected");
  const reprocess = useWrite(() => post(`/data/batches/${id}/reprocess`), "Batch reprocessed");
  const b = d.data?.batch;
  return (
    <div className="space-y-4 text-sm">
      <QueryState query={d} what="the batch" />
      {b && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {b.reconciliation.detail && <span className="text-muted-foreground">{b.reconciliation.detail}{b.reconciliation.sourceCount !== null ? ` (source ${b.reconciliation.sourceCount}, collected ${b.reconciliation.collectedCount})` : ""}.</span>}
            <span className="ml-auto" />
            {perms.has("datasource.sync") && (b.readiness === "NOT_READY" || b.readiness === "AWAITING_VERIFICATION") && <Button variant="ghost" size="sm" onClick={() => reprocess.mutate(undefined)}>Reprocess set-aside records</Button>}
            {perms.has("data.approve") && b.readiness === "AWAITING_VERIFICATION" && <ReasonAction label="Verify" placeholder="What did you check?" onConfirm={(r) => verify.mutate(r)} />}
            {perms.has("data.approve") && b.readiness !== "READY" && b.readiness !== "REJECTED" && b.status !== "RUNNING" && <ReasonAction label="Reject" tone="destructive" placeholder="Why reject it?" onConfirm={(r) => reject.mutate(r)} />}
          </div>
          {d.data!.exceptions.length > 0 && (
            <div>
              <p className="mb-1 font-medium">Set aside ({d.data!.exceptions.length})</p>
              <ul className="space-y-1">{d.data!.exceptions.map((x) => <li key={x._id} className="flex flex-wrap gap-2 text-xs"><Badge variant={x.status === "OPEN" ? "warning" : "secondary"}>{x.status.toLowerCase()}</Badge><span className="font-mono">{x.sourceRecordId}</span><span>{EXCEPTION_LABEL[x.kind] ?? x.kind}: {x.message}</span>{x.resolution && <span className="text-muted-foreground">— {x.resolution}</span>}</li>)}</ul>
            </div>
          )}
          <ObservationTable rows={d.data!.observations} hidden={d.data!.hiddenObservations} />
        </>
      )}
    </div>
  );
}

function ObservationTable({ rows, hidden }: { rows: BatchDetail["observations"]; hidden: number }) {
  if (!rows.length && !hidden) return null;
  return (
    <div className="overflow-x-auto">
      <p className="mb-1 font-medium">Values ({rows.length}{hidden ? `; ${hidden} outside your access not shown` : ""})</p>
      <table className="w-full text-xs">
        <thead><tr className="border-b text-left text-muted-foreground"><th className="py-1.5 pr-2 font-normal">Record</th><th className="py-1.5 pr-2 font-normal">Metric</th><th className="py-1.5 pr-2 font-normal">Belongs to</th><th className="py-1.5 pr-2 font-normal">Day</th><th className="py-1.5 pr-2 font-normal">Value</th><th className="py-1.5 pr-2 font-normal">Quality</th><th className="py-1.5 pr-2 font-normal">State</th></tr></thead>
        <tbody>{rows.map((o) => (
          <tr key={o._id} className="border-b align-top last:border-0">
            <td className="py-1.5 pr-2 font-mono">{o.sourceRecordId}{o.evidence && <div className="font-sans text-muted-foreground">{o.evidence}</div>}</td>
            <td className="py-1.5 pr-2">{o.metric} v{o.metricVersion}</td>
            <td className="py-1.5 pr-2">{o.entityName ?? "—"}{o.hrmsId && <span className="text-muted-foreground"> · HRMS {o.hrmsId}</span>}<div className="text-muted-foreground">{[o.companyName, o.departmentName, o.teamName].filter(Boolean).join(" › ")}{o.dimensions.branch ? ` · branch ${o.dimensions.branch}` : ""}{o.dimensions.brand ? ` · brand ${o.dimensions.brand}` : ""}{o.dimensions.campaignId ? ` · campaign ${o.dimensions.campaignId}` : ""}</div></td>
            <td className="py-1.5 pr-2">{o.day}{o.periodEnd ? ` – ${o.periodEnd}` : ""}<div className="text-muted-foreground">{o.timeZone}{o.businessDay ? "" : " · not a working day"}</div></td>
            <td className="py-1.5 pr-2 tabular-nums">{o.nativeText ? <>{o.nativeText}{o.baseText && o.baseText !== o.nativeText && <div className="text-muted-foreground">= {o.baseText} at {o.base?.rate} ({o.base?.rateDay})</div>}</> : o.numerator !== null ? <>{o.numerator} ÷ {o.denominator}{o.value !== null && <div className="text-muted-foreground">= {o.value}</div>}</> : o.value ?? "—"}</td>
            <td className="py-1.5 pr-2"><Badge variant={QUALITY[o.quality]?.variant ?? "outline"} title={QUALITY[o.quality]?.hint}>{QUALITY[o.quality]?.label ?? o.quality}</Badge>{o.qualityNote && !o.qualityNote.startsWith("then:") && <div className="text-muted-foreground">{o.qualityNote}</div>}</td>
            <td className="py-1.5 pr-2">{o.state.toLowerCase()} · rev {o.revision}{o.official && <div className="text-emerald-500">counts</div>}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/* ── Data quality exceptions ──────────────────────────────────────────────── */

function ExceptionsTab({ perms }: { perms: Set<string> }) {
  const [status, setStatus] = useState("OPEN");
  const [kind, setKind] = useState("");
  const rows = useQuery({ queryKey: ["dpms", "data", "exceptions", status, kind], queryFn: () => get<DataException[]>("/data/exceptions", { status, ...(kind ? { kind } : {}) }) });
  const ignore = useWrite((x: { id: string; reason: string }) => post(`/data/exceptions/${x.id}/ignore`, x), "Set aside for good");
  const kinds = useMemo(() => Object.keys(EXCEPTION_LABEL), []);
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
        <CardTitle className="text-base">Data quality exceptions</CardTitle>
        <div className="flex gap-2">
          <select className={selectClass} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="OPEN">Open</option><option value="RESOLVED">Resolved</option><option value="IGNORED">Ignored</option></select>
          <select className={selectClass} value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind"><option value="">Every kind</option>{kinds.map((k) => <option key={k} value={k}>{EXCEPTION_LABEL[k]}</option>)}</select>
        </div>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <p className="mb-3 text-xs text-muted-foreground">Records DPMS couldn&apos;t place or trust. Nothing here is guessed or turned into zero. Fix the cause (verify a mapping, add a rate) and reprocess the batch, or set the record aside for good with a reason. A batch counts only when none of its records is open.</p>
        <QueryState query={rows} what="the exceptions" retry={() => rows.refetch()} />
        {rows.data && (rows.data.length === 0 ? <EmptyState title="Nothing here">No {status.toLowerCase()} exceptions.</EmptyState> : (
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3 font-normal">What</th><th className="py-2 pr-3 font-normal">Record</th><th className="py-2 pr-3 font-normal">Batch</th><th className="py-2" /></tr></thead>
            <tbody>{rows.data.map((x) => (
              <tr key={x._id} className="border-b align-top last:border-0">
                <td className="py-2.5 pr-3"><div className="font-medium">{EXCEPTION_LABEL[x.kind] ?? x.kind}</div><div className="text-xs text-muted-foreground">{x.message}</div>{x.resolution && <div className="text-xs text-muted-foreground">{x.status.toLowerCase()} by {x.resolvedByEmail}: {x.resolution}</div>}</td>
                <td className="py-2.5 pr-3 text-xs"><span className="font-mono">{x.sourceRecordId}</span> · {x.metric}<div className="text-muted-foreground">{x.record ? JSON.stringify({ date: x.record.eventAt, subject: x.record.subject, value: x.record.value ?? undefined, currency: x.record.currency ?? undefined }) : "in another company: details hidden"}</div></td>
                <td className="py-2.5 pr-3 text-xs"><span className="font-mono">{x.batchId}</span><div className="text-muted-foreground">{x.sourceCode} · {x.batchReadiness?.toLowerCase().replace("_", " ")}</div></td>
                <td className="py-2.5 text-right">{x.status === "OPEN" && perms.has("data.approve") && <ReasonAction label="Set aside for good" tone="destructive" placeholder="Why can it be left out?" onConfirm={(reason) => ignore.mutate({ id: x._id, reason })} />}</td>
              </tr>
            ))}</tbody>
          </table>
        ))}
      </CardContent>
    </Card>
  );
}
