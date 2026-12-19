"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Calculator, RefreshCcw, ShieldAlert } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, Notice, PageHeader, QueryState, Stat } from "@/components/dpms/parts";
import { get, when, type AuditEvent, type Me } from "@/components/dpms/api";
import { AuditList } from "@/components/dpms/AuditList";
import { Pager, type Paged } from "@/components/dpms/Pager";
import { ReasonAction, post } from "@/components/dpms/dataParts";
import { KIND_LABEL, RESULT_STATE, RUN_STATUS, ms, pct, scoreText, useCalcWrite, type Affected, type ResultPage, type ResultState, type Run } from "@/components/dpms/calcApi";

/* One run: its progress, what it pinned, its results once complete, what changed since, and its audit trail. */
export default function RunPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  const perms = new Set(me.data?.permissions ?? []);
  const run = useQuery({ queryKey: ["dpms", "calc", "run", id], queryFn: () => get<Run>(`/calculations/runs/${id}`), refetchInterval: (q) => (["QUEUED", "RUNNING"].includes((q.state.data as Run | undefined)?.status ?? "") ? 2000 : false) });
  const [page, setPage] = useState(1);
  const results = useQuery({ queryKey: ["dpms", "calc", "results", "run", id, page], queryFn: () => get<ResultPage>("/calculations/results", { runId: id, page: String(page) }), enabled: run.data?.status === "COMPLETED" });
  const aff = useQuery({ queryKey: ["dpms", "calc", "affected", id], queryFn: () => get<Affected>(`/calculations/runs/${id}/affected`), enabled: run.data?.status === "COMPLETED" && perms.has("calc.recalculate"), retry: false });
  const audit = useQuery({ queryKey: ["dpms", "calc", "audit", "run", id], queryFn: () => get<Paged<AuditEvent>>("/calculations/audit", { runId: id }), enabled: perms.has("calc.audit") });
  const [reason, setReason] = useState("");
  const recalc = useCalcWrite((all: boolean) => post(`/calculations/runs/${id}/recalculate`, { all, reason }).then((x) => x.data as { run: Run | null; nothingChanged?: boolean }), "Recalculation queued", (d) => { const r = (d as { run: Run | null }).run; if (r) router.push(`/dpms/calculations/runs/${r.runId}`); });
  const cancel = useCalcWrite((reason: string) => post(`/calculations/runs/${id}/cancel`, { reason }), "Cancellation recorded");
  const r = run.data;
  return (
    <div className="space-y-6">
      <Link href="/dpms/calculations?tab=queue" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />Queue</Link>
      <QueryState query={run} what="the run" retry={() => run.refetch()} />
      {r && <>
        <PageHeader icon={Calculator} title={r.runId} description={`${KIND_LABEL[r.kind] ?? r.kind} · ${r.level.toLowerCase()} · ${r.periodFrom} to ${r.periodTo} · ${r.mode === "LIVE" ? "live monitoring" : "period end"} · requested by ${r.requestedByEmail}`}>
          <Badge variant={RUN_STATUS[r.status].variant}>{RUN_STATUS[r.status].label}</Badge>
          {perms.has("calc.cancel") && ["QUEUED", "RUNNING"].includes(r.status) && !r.cancelRequested && <ReasonAction label="Cancel" tone="destructive" placeholder="Why cancel" onConfirm={(x) => cancel.mutate(x)} />}
        </PageHeader>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Progress" value={`${pct(r.progress)}%`} hint={`${r.progress.done.toLocaleString()} of ${r.progress.total.toLocaleString()}`} />
          <Stat label="Failed entities" value={r.progress.failed} tone={r.progress.failed ? "bad" : undefined} />
          <Stat label="Skipped" value={r.progress.skipped} hint={Object.entries(r.progress.skippedByReason ?? {}).map(([k, v]) => `${v}: ${k}`).join("; ") || undefined} />
          <Stat label="Attempts" value={`${r.attempts}${r.maxAttempts ? ` of ${r.maxAttempts}` : ""}`} />
          <Stat label="Time" value={ms(r.durationMs)} hint={r.completedAt ? when(r.completedAt) : r.startedAt ? `started ${when(r.startedAt)}` : `queued ${when(r.queuedAt)}`} />
          <Stat label="Data sequence" value={r.dataSeq} hint={r.orgSnapshotId ?? "organization not frozen yet"} />
        </div>
        {r.error && <Notice icon={ShieldAlert} title="Error" tone="bad">{r.error}</Notice>}
        {r.status !== "COMPLETED" && <Notice icon={ShieldAlert} title="Results show once the run completes">A run's results become visible all at once, when it completes; until then readers keep seeing the previous run. A cancelled or failed run's results never show.</Notice>}
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">What it pinned</CardTitle></CardHeader>
          <CardContent className="grid gap-x-6 gap-y-1 text-sm md:grid-cols-2">
            <Row k="Reason" v={r.reason} /><Row k="Engine" v={r.engineVersion} />
            <Row k="Known at" v={when(r.knownAt)} /><Row k="Prorated by" v={r.options.prorateBasis.toLowerCase().replace("_", " ")} />
            <Row k="Own result left out" v={r.excludedSelf ? "Yes: someone else calculates it" : "No"} /><Row k="Recalculates" v={r.recalcOf ?? "—"} />
            {r.causes.length > 0 && <div className="md:col-span-2"><Row k="Because" v={r.causes.map((c) => `${c.kind.toLowerCase()}: ${c.detail} (${c.entities})`).join("; ")} /></div>}
          </CardContent>
        </Card>
        {r.status === "COMPLETED" && perms.has("calc.recalculate") && (
          <Card><CardHeader className="pb-2"><CardTitle className="text-base">Changed since this run</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <QueryState query={aff} what="what changed" retry={() => aff.refetch()} />
              {aff.data && (aff.data.entities.length
                ? <ul className="list-disc pl-4 text-sm">{aff.data.causes.map((c) => <li key={c.kind + c.detail}><span className="font-medium">{c.kind.toLowerCase()}</span>: {c.detail} ({c.entities})</li>)}</ul>
                : <p className="text-sm text-muted-foreground">Nothing it calculated has changed: no newer data, plan, KPI or policy version.</p>)}
              <div className="flex flex-wrap items-center gap-2">
                <Input className="h-8 w-80" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for recalculating (at least 10 characters)" />
                <Button size="sm" disabled={!aff.data?.entities.length || reason.trim().length < 10 || recalc.isPending} onClick={() => recalc.mutate(false)}><RefreshCcw className="mr-1 h-4 w-4" />Recalculate {aff.data?.entities.length ?? 0} affected</Button>
                <Button size="sm" variant="outline" disabled={reason.trim().length < 10 || recalc.isPending} onClick={() => recalc.mutate(true)}>Recalculate all</Button>
                <span className="text-xs text-muted-foreground">Creates a new revision; nothing is overwritten.</span>
              </div>
            </CardContent>
          </Card>
        )}
        {r.status === "COMPLETED" && (
          <Card><CardHeader className="pb-2"><CardTitle className="text-base">Results of this run {results.data && <span className="text-xs font-normal text-muted-foreground">{Object.entries(results.data.byState ?? {}).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(" · ")}</span>}</CardTitle></CardHeader>
            <CardContent>
              <QueryState query={results} what="the results" retry={() => results.refetch()} />
              {results.data && (results.data.items.length ? <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-1 font-normal">Entity</th><th className="font-normal">State</th><th className="font-normal">Score</th><th className="font-normal">Official</th></tr></thead>
                <tbody>{results.data.items.map((x) => (
                  <tr key={x._id} className="border-b last:border-0">
                    <td className="py-1"><Link className="text-primary hover:underline" href={`/dpms/calculations/results/${x._id}`}>{x.entityLabel}</Link></td>
                    <td><Badge variant={RESULT_STATE[x.state as ResultState].variant}>{RESULT_STATE[x.state as ResultState].label}</Badge></td>
                    <td className="font-mono text-xs">{scoreText(x)}</td>
                    <td className="text-xs">{x.official.eligible ? "Eligible" : "Monitoring only"}</td>
                  </tr>
                ))}</tbody>
              </table> : <EmptyState title="No results in your scope">The run calculated nobody you may see.</EmptyState>)}
              <Pager data={results.data} onPage={setPage} />
            </CardContent>
          </Card>
        )}
        {perms.has("calc.audit") && <Card><CardHeader className="pb-2"><CardTitle className="text-base">Audit trail</CardTitle></CardHeader><CardContent>{audit.data?.items.length ? <AuditList items={audit.data.items} /> : <p className="text-sm text-muted-foreground">Nothing yet.</p>}</CardContent></Card>}
      </>}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string | null | undefined }) {
  return <div className="flex gap-2 border-b py-1 last:border-0"><span className="w-40 shrink-0 text-muted-foreground">{k}</span><span className="break-all">{v || "—"}</span></div>;
}
