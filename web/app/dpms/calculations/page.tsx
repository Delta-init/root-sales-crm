"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Calculator, CircleSlash, Clock, Play, ShieldAlert } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, Notice, PageHeader, QueryState, Stat, selectClass } from "@/components/dpms/parts";
import { dubaiToday, get, when, type AuditEvent, type Me } from "@/components/dpms/api";
import { AuditList } from "@/components/dpms/AuditList";
import { Pager, type Paged } from "@/components/dpms/Pager";
import { Field, ReasonAction, post, put } from "@/components/dpms/dataParts";
import { cn } from "@/lib/utils";
import {
  KIND_LABEL, RESULT_STATE, RUN_STATUS, STATE_BAR, ms, pct, scoreText, useCalcWrite,
  type CalcOptions, type Compare, type Overview, type Readiness, type ResultPage, type ResultState, type Run, type Schedule,
} from "@/components/dpms/calcApi";

/*
 * DPMS calculations (Task 07): run the engine over a period, follow the queue, explore results and their
 * explanations, compare runs, see what is missing or blocked. The server calculates, scopes and audits everything.
 * A result is monitoring-only until its official eligibility says otherwise.
 */
const TABS = [
  { key: "overview", label: "Overview" }, { key: "new", label: "New run" }, { key: "queue", label: "Queue" }, { key: "results", label: "Results" },
  { key: "missing", label: "Missing and blocked" }, { key: "compare", label: "Compare runs" }, { key: "schedules", label: "Schedules" }, { key: "audit", label: "Audit" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const lastMonth = () => {
  const t = dubaiToday(), y = Number(t.slice(0, 4)), m = Number(t.slice(5, 7));
  const d = new Date(Date.UTC(y, m - 2, 1));
  return { from: d.toISOString().slice(0, 10), to: new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10) };
};
const useOptions = () => useQuery({ queryKey: ["dpms", "calc", "options"], queryFn: () => get<CalcOptions>("/calculations/options") });

export default function CalculationsPage() {
  return <Suspense fallback={null}><Calculations /></Suspense>;
}

function Calculations() {
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  const perms = new Set(me.data?.permissions ?? []);
  const params = useSearchParams();
  const router = useRouter();
  const tab = (TABS.find((t) => t.key === params.get("tab"))?.key ?? "overview") as Tab;
  const setTab = (t: Tab) => router.replace(`/dpms/calculations?tab=${t}`, { scroll: false });
  return (
    <div className="space-y-6">
      <PageHeader icon={Calculator} title="Calculations" description="Runs the calculation engine over a period: each entity's frozen plan, its KPIs at the pinned data snapshot, weighted scores and grades, with every input explained. Results stay monitoring-only until they are officially eligible." />
      <div className="flex flex-wrap gap-1" role="tablist">
        {TABS.map((t) => <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)} className={cn("rounded-md px-3 py-1.5 text-sm", tab === t.key ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted")}>{t.label}</button>)}
      </div>
      {tab === "overview" && <OverviewTab />}
      {tab === "new" && <NewRunTab perms={perms} onQueued={() => setTab("queue")} />}
      {tab === "queue" && <QueueTab perms={perms} />}
      {tab === "results" && <ResultsTab />}
      {tab === "missing" && <ResultsTab missing />}
      {tab === "compare" && <CompareTab />}
      {tab === "schedules" && <SchedulesTab perms={perms} />}
      {tab === "audit" && <AuditTab />}
    </div>
  );
}

function RunBadge({ s }: { s: Run["status"] }) { return <Badge variant={RUN_STATUS[s].variant}>{RUN_STATUS[s].label}</Badge>; }
function StateBadge({ s, superseded }: { s: ResultState; superseded?: boolean }) {
  const v = superseded ? RESULT_STATE.SUPERSEDED : RESULT_STATE[s];
  return <Badge variant={v.variant} title={v.meaning}>{v.label}</Badge>;
}
function ProgressBar({ run }: { run: Run }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-28 overflow-hidden rounded-full bg-muted"><div className={cn("h-full", run.status === "FAILED" ? "bg-destructive" : "bg-primary")} style={{ width: `${pct(run.progress)}%` }} /></div>
      <span className="text-xs text-muted-foreground">{run.progress.done.toLocaleString()}/{run.progress.total.toLocaleString()}{run.progress.failed ? `, ${run.progress.failed} failed` : ""}</span>
    </div>
  );
}

function OverviewTab() {
  const ov = useQuery({ queryKey: ["dpms", "calc", "overview"], queryFn: () => get<Overview>("/calculations/overview"), refetchInterval: 5000 });
  const d = ov.data;
  return (
    <div className="space-y-4">
      <QueryState query={ov} what="the calculation overview" retry={() => ov.refetch()} />
      {d && <>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Pending" value={d.runs.QUEUED ?? 0} />
          <Stat label="Calculating" value={d.runs.RUNNING ?? 0} />
          <Stat label="Completed" value={d.runs.COMPLETED ?? 0} />
          <Stat label="Failed" value={d.runs.FAILED ?? 0} tone={d.runs.FAILED ? "bad" : undefined} />
          <Stat label="Cancelled" value={d.runs.CANCELLED ?? 0} />
          <Stat label="Enabled schedules" value={d.enabledSchedules} hint={d.scheduler.enabled ? "Scheduler on" : "Scheduler off"} />
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <Notice icon={d.worker.enabled ? Play : CircleSlash} title={d.worker.enabled ? "The worker is on" : "The worker is off"} tone={d.worker.enabled ? undefined : "warn"}>{d.worker.note}. Engine {d.engineVersion}.</Notice>
          <Notice icon={Clock} title={d.scheduler.enabled ? "The scheduler is on" : "The scheduler is off"} tone={d.scheduler.enabled ? undefined : "warn"}>{d.scheduler.note}.</Notice>
        </div>
        {d.blockers.length > 0 && (
          <Notice icon={ShieldAlert} title="Every result is monitoring-only for now" tone="warn">
            <ul className="list-disc pl-4">{d.blockers.map((b) => <li key={b}>{b}</li>)}</ul>
          </Notice>
        )}
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">Latest runs</CardTitle></CardHeader>
          <CardContent>{d.recent.length ? <RunTable runs={d.recent} /> : <EmptyState title="No runs yet">Start one from New run.</EmptyState>}</CardContent>
        </Card>
      </>}
    </div>
  );
}

function RunTable({ runs, actions }: { runs: Run[]; actions?: (r: Run) => React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-1.5 font-normal">Run</th><th className="font-normal">Kind</th><th className="font-normal">Period</th><th className="font-normal">Level</th><th className="font-normal">Status</th><th className="font-normal">Progress</th><th className="font-normal">By</th><th className="font-normal">Time</th>{actions && <th />}</tr></thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.runId} className="border-b align-middle last:border-0">
              <td className="py-1.5"><Link className="font-mono text-xs text-primary hover:underline" href={`/dpms/calculations/runs/${r.runId}`}>{r.runId}</Link>{r.recalcOf && <div className="text-[11px] text-muted-foreground">recalculates {r.recalcOf}</div>}</td>
              <td>{KIND_LABEL[r.kind] ?? r.kind}{r.mode === "LIVE" && <Badge variant="outline" className="ml-1">live</Badge>}</td>
              <td className="whitespace-nowrap">{r.periodFrom} → {r.periodTo}</td>
              <td className="lowercase">{r.level}</td>
              <td><RunBadge s={r.status} />{r.cancelRequested && r.status === "RUNNING" && <span className="ml-1 text-xs text-muted-foreground">cancelling</span>}</td>
              <td><ProgressBar run={r} /></td>
              <td className="max-w-[10rem] truncate text-xs text-muted-foreground">{r.requestedByEmail}</td>
              <td className="whitespace-nowrap text-xs text-muted-foreground">{ms(r.durationMs)}</td>
              {actions && <td className="text-right">{actions(r)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ScopePicker({ value, onChange, options }: { value: { company: string; department: string }; onChange: (v: { company: string; department: string }) => void; options?: CalcOptions }) {
  const companies = (options?.units ?? []).filter((u) => u.type === "COMPANY");
  const departments = (options?.units ?? []).filter((u) => u.type === "DEPARTMENT" && (!value.company || u.company === value.company));
  return (
    <>
      <Field label="Company"><select className={cn(selectClass, "w-full")} value={value.company} onChange={(e) => onChange({ company: e.target.value, department: "" })}><option value="">Everything I may calculate</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <Field label="Department"><select className={cn(selectClass, "w-full")} value={value.department} onChange={(e) => onChange({ ...value, department: e.target.value })}><option value="">Every department</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
    </>
  );
}

function NewRunTab({ perms, onQueued }: { perms: Set<string>; onQueued: () => void }) {
  const opts = useOptions();
  const [f, setF] = useState({ level: "EMPLOYEE", mode: "PERIOD_END", periodType: "MONTHLY", date: lastMonth().from, from: lastMonth().from, to: lastMonth().to, prorateBasis: "CALENDAR_DAYS", company: "", department: "", reason: "" });
  const body = { level: f.level, mode: f.mode, periodType: f.periodType, date: f.date, from: f.from, to: f.to, prorateBasis: f.prorateBasis, company: f.company || undefined, department: f.department || undefined, reason: f.reason };
  const ready = useQuery({ queryKey: ["dpms", "calc", "readiness", JSON.stringify({ ...body, reason: "" })], queryFn: () => post("/calculations/readiness", body).then((r) => r.data as Readiness), enabled: perms.has("calc.run"), retry: false });
  const create = useCalcWrite(() => post("/calculations/runs", body), "Run queued", onQueued);
  if (!perms.has("calc.run")) return <Notice icon={ShieldAlert} title="Starting runs needs calc.run">You can view runs and results your scope covers.</Notice>;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <Card><CardHeader className="pb-2"><CardTitle className="text-base">Run configuration</CardTitle></CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <Field label="Level"><select className={cn(selectClass, "w-full")} value={f.level} onChange={set("level")}>{(opts.data?.levels ?? ["EMPLOYEE"]).map((l) => <option key={l} value={l}>{l.toLowerCase()}</option>)}</select></Field>
          <Field label="Mode"><select className={cn(selectClass, "w-full")} value={f.mode} onChange={set("mode")}><option value="PERIOD_END">Period end (can become official)</option><option value="LIVE">Live monitoring (never official)</option></select></Field>
          <Field label="Period"><select className={cn(selectClass, "w-full")} value={f.periodType} onChange={set("periodType")}>{(opts.data?.periodTypes ?? ["MONTHLY"]).map((p) => <option key={p} value={p}>{p.toLowerCase().replace("_", " ")}</option>)}</select></Field>
          {f.periodType === "CUSTOM"
            ? <div className="grid grid-cols-2 gap-2"><Field label="From"><Input type="date" value={f.from} onChange={set("from")} /></Field><Field label="To"><Input type="date" value={f.to} onChange={set("to")} /></Field></div>
            : <Field label="A day in the period"><Input type="date" value={f.date} onChange={set("date")} /></Field>}
          <ScopePicker value={f} onChange={(v) => setF({ ...f, ...v })} options={opts.data} />
          <Field label="Prorate by"><select className={cn(selectClass, "w-full")} value={f.prorateBasis} onChange={set("prorateBasis")}><option value="CALENDAR_DAYS">Calendar days</option><option value="WORKING_DAYS">Working days (provisional: no holiday calendar, DEP-27)</option></select></Field>
          <Field label="Reason" className="sm:col-span-2"><Input value={f.reason} onChange={set("reason")} placeholder="Why this run (at least 10 characters)" /></Field>
          <div className="sm:col-span-2 flex justify-end"><Button disabled={create.isPending || f.reason.trim().length < 10 || !ready.data?.ready} onClick={() => create.mutate(undefined)}><Play className="mr-1 h-4 w-4" />Queue the run</Button></div>
        </CardContent>
      </Card>
      <Card><CardHeader className="pb-2"><CardTitle className="text-base">Readiness {ready.data && <span className="text-xs font-normal text-muted-foreground">{ready.data.period.from} → {ready.data.period.to} · {ready.data.entities.toLocaleString()} {ready.data.level.toLowerCase()}{ready.data.entities === 1 ? "" : "s"} · data sequence {ready.data.dataSeq}</span>}</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <QueryState query={ready} what="readiness" retry={() => ready.refetch()} />
          {ready.data?.checks.map((c) => (
            <div key={c.key + c.message} className={cn("flex gap-2 rounded-md border p-2 text-sm", c.severity === "BLOCKER" ? "border-destructive/50 bg-destructive/5" : c.severity === "WARNING" ? "border-amber-500/40 bg-amber-500/5" : "")}>
              <Badge variant={c.severity === "BLOCKER" ? "destructive" : c.severity === "WARNING" ? "warning" : "secondary"} className="h-5 shrink-0">{c.severity.toLowerCase()}</Badge>
              <span><span className="font-medium">{c.key}</span>: {c.message}</span>
            </div>
          ))}
          {ready.data && !ready.data.ready && <p className="text-sm text-destructive">A blocker must be resolved before this run can be queued.</p>}
        </CardContent>
      </Card>
    </div>
  );
}

function QueueTab({ perms }: { perms: Set<string> }) {
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const runs = useQuery({ queryKey: ["dpms", "calc", "runs", status, page], queryFn: () => get<Paged<Run>>("/calculations/runs", { status: status || undefined, page: String(page) }), refetchInterval: 3000 });
  const cancel = useCalcWrite((x: { id: string; reason: string }) => post(`/calculations/runs/${x.id}/cancel`, { reason: x.reason }), "Cancellation recorded");
  const retry = useCalcWrite((x: { id: string; reason: string }) => post(`/calculations/runs/${x.id}/retry`, { reason: x.reason }), "Queued again");
  return (
    <Card><CardHeader className="flex-row items-center justify-between pb-2"><CardTitle className="text-base">Queue and progress <span className="text-xs font-normal text-muted-foreground">refreshes every 3 s</span></CardTitle>
      <select className={selectClass} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Status"><option value="">Every status</option>{Object.entries(RUN_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
    </CardHeader>
      <CardContent>
        <QueryState query={runs} what="the runs" retry={() => runs.refetch()} />
        {runs.data && (runs.data.items.length ? <RunTable runs={runs.data.items} actions={(r) => (
          <div className="flex justify-end">
            {perms.has("calc.cancel") && ["QUEUED", "RUNNING"].includes(r.status) && !r.cancelRequested && <ReasonAction label="Cancel" tone="destructive" placeholder="Why cancel" onConfirm={(reason) => cancel.mutate({ id: r.runId, reason })} />}
            {perms.has("calc.run") && r.status === "FAILED" && <ReasonAction label="Retry" placeholder="What was fixed" onConfirm={(reason) => retry.mutate({ id: r.runId, reason })} />}
          </div>
        )} /> : <EmptyState title="No runs">Nothing matches.</EmptyState>)}
        <Pager data={runs.data} onPage={setPage} />
      </CardContent>
    </Card>
  );
}

function ResultsTab({ missing = false }: { missing?: boolean }) {
  const opts = useOptions();
  const [period, setPeriod] = useState(lastMonth());
  const [level, setLevel] = useState("EMPLOYEE");
  const [mode, setMode] = useState("PERIOD_END");
  const [scope, setScope] = useState({ company: "", department: "" });
  const [state, setState] = useState(missing ? "INCOMPLETE,BLOCKED,FAILED" : "");
  const [official, setOfficial] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [period, level, mode, scope, state, official, search]);
  const q = { periodFrom: period.from, periodTo: period.to, level, mode, company: scope.company || undefined, department: scope.department || undefined, state: state || undefined, official: official || undefined, search: search || undefined, page: String(page) };
  const res = useQuery({ queryKey: ["dpms", "calc", "results", q], queryFn: () => get<ResultPage>("/calculations/results", q) });
  const total = useMemo(() => Object.values(res.data?.byState ?? {}).reduce((a, b) => a + b, 0), [res.data]);
  return (
    <div className="space-y-4">
      <Card><CardContent className="grid gap-3 pt-4 sm:grid-cols-3 lg:grid-cols-8">
        <Field label="From"><Input type="date" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} /></Field>
        <Field label="To"><Input type="date" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} /></Field>
        <Field label="Level"><select className={cn(selectClass, "w-full")} value={level} onChange={(e) => setLevel(e.target.value)}>{(opts.data?.levels ?? ["EMPLOYEE"]).map((l) => <option key={l} value={l}>{l.toLowerCase()}</option>)}</select></Field>
        <Field label="Mode"><select className={cn(selectClass, "w-full")} value={mode} onChange={(e) => setMode(e.target.value)}><option value="PERIOD_END">Period end</option><option value="LIVE">Live</option></select></Field>
        <ScopePicker value={scope} onChange={setScope} options={opts.data} />
        <Field label="State"><select className={cn(selectClass, "w-full")} value={state} onChange={(e) => setState(e.target.value)}>
          {!missing && <option value="">Every state</option>}
          {missing && <option value="INCOMPLETE,BLOCKED,FAILED">Missing, blocked or failed</option>}
          {(missing ? ["INCOMPLETE", "BLOCKED", "FAILED"] : ["CALCULATED", "PROVISIONAL", "INCOMPLETE", "BLOCKED", "FAILED"]).map((s) => <option key={s} value={s}>{RESULT_STATE[s as ResultState].label}</option>)}
        </select></Field>
        {!missing && <Field label="Official"><select className={cn(selectClass, "w-full")} value={official} onChange={(e) => setOfficial(e.target.value)}><option value="">Either</option><option value="1">Eligible</option><option value="0">Monitoring only</option></select></Field>}
        <Field label="Search" className={missing ? "lg:col-span-2" : ""}><Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name" /></Field>
      </CardContent></Card>
      {missing && <Notice icon={AlertTriangle} title="Missing is never zero">An incomplete result has no score: its missing KPIs are listed with the reason, and nothing is redistributed unless an approved policy says so. A blocked result has no plan it can be scored on.</Notice>}
      {res.data && total > 0 && (
        <div className="space-y-2">
          <div className="flex h-4 overflow-hidden rounded-full bg-muted" aria-label="Result states">{(Object.keys(STATE_BAR) as ResultState[]).map((s) => res.data!.byState?.[s] ? <div key={s} title={`${RESULT_STATE[s].label}: ${res.data!.byState![s]}`} className={STATE_BAR[s]} style={{ width: `${(res.data!.byState![s] / total) * 100}%` }} /> : null)}</div>
          <div className="flex flex-wrap gap-2 text-xs">{(Object.keys(STATE_BAR) as ResultState[]).map((s) => <Badge key={s} variant={RESULT_STATE[s].variant}>{RESULT_STATE[s].label}: {res.data!.byState?.[s] ?? 0}</Badge>)}<Badge variant="outline">Officially eligible: {res.data.officiallyEligible ?? 0}</Badge></div>
        </div>
      )}
      <Card><CardHeader className="pb-2"><CardTitle className="text-base">{missing ? "Missing data and blocked results" : "Results explorer"} <span className="text-xs font-normal text-muted-foreground">the current revision per entity: the latest completed run</span></CardTitle></CardHeader>
        <CardContent>
          <QueryState query={res} what="the results" retry={() => res.refetch()} />
          {res.data && (res.data.items.length ? (
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-1.5 font-normal">{level === "EMPLOYEE" ? "Person" : "Unit"}</th><th className="font-normal">State</th><th className="font-normal">Score</th><th className="font-normal">Official</th><th className="font-normal">{missing ? "Why" : "Notes"}</th><th className="font-normal">Run</th></tr></thead>
              <tbody>{res.data.items.map((r) => (
                <tr key={r._id} className="border-b align-top last:border-0">
                  <td className="py-1.5"><Link href={`/dpms/calculations/results/${r._id}`} className="text-primary hover:underline">{r.entityLabel}</Link>{r.employeeCode && <div className="text-[11px] text-muted-foreground">{r.employeeCode}</div>}</td>
                  <td><StateBadge s={r.state} /></td>
                  <td className="whitespace-nowrap font-mono text-xs">{scoreText(r)}</td>
                  <td>{r.official.eligible ? <Badge variant="success">Eligible</Badge> : <span className="text-xs text-muted-foreground" title={r.official.reasons.join("\n")}>Monitoring only</span>}</td>
                  <td className="max-w-md text-xs text-muted-foreground">{(missing ? r.reasons : [...r.reasons, ...r.limitations]).slice(0, 2).join(" · ")}{r.reasons.length + (missing ? 0 : r.limitations.length) > 2 ? " …" : ""}</td>
                  <td className="whitespace-nowrap font-mono text-[11px]"><Link href={`/dpms/calculations/runs/${r.runId}`} className="hover:underline">{r.runId}</Link>{(r.revisions ?? 1) > 1 && <div className="text-muted-foreground">{r.revisions} revisions</div>}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <EmptyState title={missing ? "Nothing missing or blocked" : "No results"}>{missing ? "Every result in the period has its data and a plan." : "No completed run covers this period, level and scope."}</EmptyState>)}
          <Pager data={res.data} onPage={setPage} />
        </CardContent>
      </Card>
    </div>
  );
}

function CompareTab() {
  const params = useSearchParams();
  const [a, setA] = useState(params.get("a") ?? ""), [b, setB] = useState(params.get("b") ?? "");
  const [change, setChange] = useState("");
  const [page, setPage] = useState(1);
  const done = useQuery({ queryKey: ["dpms", "calc", "runs", "COMPLETED", "all"], queryFn: () => get<Paged<Run>>("/calculations/runs", { status: "COMPLETED", pageSize: "100" }) });
  const cmp = useQuery({ queryKey: ["dpms", "calc", "compare", a, b, change, page], queryFn: () => get<Compare>("/calculations/compare", { a, b, change: change || undefined, page: String(page) }), enabled: !!a && !!b && a !== b, retry: false });
  const label = (r: Run) => `${r.runId} · ${r.level.toLowerCase()} ${r.periodFrom}→${r.periodTo} · ${KIND_LABEL[r.kind] ?? r.kind}`;
  return (
    <div className="space-y-4">
      <Card><CardContent className="grid gap-3 pt-4 md:grid-cols-3">
        <Field label="Run A (earlier)"><select className={cn(selectClass, "w-full")} value={a} onChange={(e) => { setA(e.target.value); setPage(1); }}><option value="">Choose a completed run</option>{done.data?.items.map((r) => <option key={r.runId} value={r.runId}>{label(r)}</option>)}</select></Field>
        <Field label="Run B (later)"><select className={cn(selectClass, "w-full")} value={b} onChange={(e) => { setB(e.target.value); setPage(1); }}><option value="">Choose a completed run</option>{done.data?.items.map((r) => <option key={r.runId} value={r.runId}>{label(r)}</option>)}</select></Field>
        <Field label="Show"><select className={cn(selectClass, "w-full")} value={change} onChange={(e) => { setChange(e.target.value); setPage(1); }}><option value="">Everyone</option><option value="CHANGED">Changed</option><option value="SAME">Unchanged</option><option value="ONLY_A,ONLY_B">Only in one run</option></select></Field>
      </CardContent></Card>
      {cmp.data && <div className="flex flex-wrap gap-2 text-sm"><Badge variant="warning">Changed: {cmp.data.byChange.CHANGED ?? 0}</Badge><Badge variant="secondary">Unchanged: {cmp.data.byChange.SAME ?? 0}</Badge><Badge variant="outline">Only in A: {cmp.data.byChange.ONLY_A ?? 0}</Badge><Badge variant="outline">Only in B: {cmp.data.byChange.ONLY_B ?? 0}</Badge><span className="text-xs text-muted-foreground">data sequence {cmp.data.a.dataSeq} → {cmp.data.b.dataSeq}</span></div>}
      <Card><CardHeader className="pb-2"><CardTitle className="text-base">Run comparison</CardTitle></CardHeader>
        <CardContent>
          {!a || !b ? <EmptyState title="Choose two runs">Two completed runs are compared entity by entity: state, score, grade and official eligibility.</EmptyState> : <QueryState query={cmp} what="the comparison" retry={() => cmp.refetch()} />}
          {cmp.data && <table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-1.5 font-normal">Entity</th><th className="font-normal">Change</th><th className="font-normal">A</th><th className="font-normal">B</th></tr></thead>
            <tbody>{cmp.data.items.map((r) => (
              <tr key={r._id} className="border-b last:border-0">
                <td className="py-1.5">{r.b ? <Link className="text-primary hover:underline" href={`/dpms/calculations/results/${r.b.id}`}>{r.label}</Link> : r.label}</td>
                <td><Badge variant={r.change === "CHANGED" ? "warning" : r.change === "SAME" ? "secondary" : "outline"}>{{ CHANGED: "Changed", SAME: "Unchanged", ONLY_A: "Only in A", ONLY_B: "Only in B" }[r.change]}</Badge></td>
                <td className="font-mono text-xs">{r.a ? `${r.a.state.toLowerCase()} · ${r.a.rounded ?? "no score"}${r.a.grade ? ` (${r.a.grade})` : ""}` : "—"}</td>
                <td className="font-mono text-xs">{r.b ? `${r.b.state.toLowerCase()} · ${r.b.rounded ?? "no score"}${r.b.grade ? ` (${r.b.grade})` : ""}` : "—"}</td>
              </tr>
            ))}</tbody>
          </table>}
          <Pager data={cmp.data} onPage={setPage} />
        </CardContent>
      </Card>
    </div>
  );
}

function SchedulesTab({ perms }: { perms: Set<string> }) {
  const opts = useOptions();
  const list = useQuery({ queryKey: ["dpms", "calc", "schedules"], queryFn: () => get<Schedule[]>("/calculations/schedules") });
  const [f, setF] = useState({ name: "", frequency: "MONTHLY", atHour: "2", periodType: "MONTHLY", mode: "PERIOD_END", level: "EMPLOYEE" });
  const create = useCalcWrite(() => post("/calculations/schedules", { ...f, atHour: Number(f.atHour) }), "Schedule saved, disabled");
  const toggle = useCalcWrite((x: { s: Schedule; reason: string }) => put(`/calculations/schedules/${x.s.scheduleId}`, { name: x.s.name, frequency: x.s.frequency, atHour: x.s.atHour, periodType: x.s.periodType, mode: x.s.mode, level: x.s.level, enabled: !x.s.enabled, reason: x.reason }), "Schedule saved");
  const can = perms.has("calc.schedule");
  return (
    <div className="space-y-4">
      <Notice icon={Clock} title="Schedules are disabled by default">A new schedule is saved disabled. Even enabled, nothing is queued unless the scheduler is switched on in the environment (DPMS_CALC_SCHEDULER), and it is off everywhere today. Each due run carries an idempotency key of schedule, period and day, so it is never queued twice.</Notice>
      {can && <Card><CardHeader className="pb-2"><CardTitle className="text-base">New schedule</CardTitle></CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-3 lg:grid-cols-7">
          <Field label="Name" className="lg:col-span-2"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Monthly period end" /></Field>
          <Field label="Every"><select className={cn(selectClass, "w-full")} value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value })}>{(opts.data?.frequencies ?? []).map((x) => <option key={x} value={x}>{x.toLowerCase()}</option>)}</select></Field>
          <Field label="Hour"><Input type="number" min={0} max={23} value={f.atHour} onChange={(e) => setF({ ...f, atHour: e.target.value })} /></Field>
          <Field label="Period"><select className={cn(selectClass, "w-full")} value={f.periodType} onChange={(e) => setF({ ...f, periodType: e.target.value })}>{(opts.data?.periodTypes ?? []).filter((p) => p !== "CUSTOM").map((x) => <option key={x} value={x}>{x.toLowerCase().replace("_", " ")}</option>)}</select></Field>
          <Field label="Level"><select className={cn(selectClass, "w-full")} value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })}>{(opts.data?.levels ?? []).map((x) => <option key={x} value={x}>{x.toLowerCase()}</option>)}</select></Field>
          <div className="flex items-end"><Button disabled={create.isPending || f.name.trim().length < 3} onClick={() => create.mutate(undefined)}>Save disabled</Button></div>
        </CardContent></Card>}
      <Card><CardHeader className="pb-2"><CardTitle className="text-base">Schedules</CardTitle></CardHeader>
        <CardContent>
          <QueryState query={list} what="the schedules" retry={() => list.refetch()} />
          {list.data && (list.data.length ? <table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-1.5 font-normal">Schedule</th><th className="font-normal">When</th><th className="font-normal">Calculates</th><th className="font-normal">State</th><th className="font-normal">Last run</th><th /></tr></thead>
            <tbody>{list.data.map((s) => (
              <tr key={s.scheduleId} className="border-b last:border-0">
                <td className="py-1.5">{s.name}<div className="font-mono text-[11px] text-muted-foreground">{s.scheduleId} · revision {s.revision}</div></td>
                <td className="text-xs">{s.frequency.toLowerCase()} at {String(s.atHour).padStart(2, "0")}:00 {s.timeZone}</td>
                <td className="text-xs">{s.periodType.toLowerCase()} · {s.level.toLowerCase()} · {s.mode === "LIVE" ? "live" : "period end"}</td>
                <td>{s.enabled ? <Badge variant="success">Enabled</Badge> : <Badge variant="secondary">Disabled</Badge>}</td>
                <td className="text-xs text-muted-foreground">{s.lastRunId ? <Link href={`/dpms/calculations/runs/${s.lastRunId}`} className="font-mono hover:underline">{s.lastRunId}</Link> : "never"}</td>
                <td className="text-right">{can && <ReasonAction label={s.enabled ? "Disable" : "Enable"} tone={s.enabled ? "destructive" : "default"} placeholder="Reason" onConfirm={(reason) => toggle.mutate({ s, reason })} />}</td>
              </tr>
            ))}</tbody>
          </table> : <EmptyState title="No schedules">{can ? "Save one above; it starts disabled." : "Managing schedules needs calc.schedule across the group."}</EmptyState>)}
        </CardContent>
      </Card>
    </div>
  );
}

function AuditTab() {
  const [page, setPage] = useState(1);
  const [runId, setRunId] = useState("");
  const a = useQuery({ queryKey: ["dpms", "calc", "audit", page, runId], queryFn: () => get<Paged<AuditEvent>>("/calculations/audit", { page: String(page), runId: runId || undefined }) });
  return (
    <Card><CardHeader className="flex-row items-center justify-between pb-2"><CardTitle className="text-base">Calculation audit</CardTitle>
      <Input className="h-8 w-56" value={runId} onChange={(e) => { setRunId(e.target.value.trim()); setPage(1); }} placeholder="Filter by run (CR-…)" /></CardHeader>
      <CardContent>
        <QueryState query={a} what="the audit" retry={() => a.refetch()} />
        {a.data && (a.data.items.length ? <AuditList items={a.data.items} /> : <EmptyState title="Nothing audited">No calculation event matches.</EmptyState>)}
        <Pager data={a.data} onPage={setPage} />
        <p className="pt-2 text-xs text-muted-foreground">Times in Dubai. {a.data?.items[0] ? `Latest ${when(a.data.items[0].at)}.` : ""}</p>
      </CardContent>
    </Card>
  );
}
