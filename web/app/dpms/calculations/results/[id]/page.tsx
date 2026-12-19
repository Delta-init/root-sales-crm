"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Calculator, EyeOff, FlaskConical, History, ShieldAlert } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Notice, PageHeader, QueryState, Stat } from "@/components/dpms/parts";
import { get, when, type Me } from "@/components/dpms/api";
import { Pager, type Paged } from "@/components/dpms/Pager";
import { post } from "@/components/dpms/dataParts";
import { cn } from "@/lib/utils";
import { RESULT_STATE, scoreText, useCalcWrite, type CalcItem, type CalcOptions, type HistoryRow, type Reproduction, type ResultDetail, type ResultState } from "@/components/dpms/calcApi";

/*
 * One calculated result, explained: each segment of the period, the plan(s) in it with their allocation, and each
 * KPI's input, target, achievement, points, normalization and weighted contribution. Segments outside the reader's
 * scope (a transferred person's other side) are hidden by the server, not here.
 */
const INCLUDED: Record<CalcItem["included"], { label: string; variant: "success" | "warning" | "secondary" | "destructive" }> = {
  SCORED: { label: "Scored", variant: "success" }, MISSING: { label: "Missing", variant: "warning" }, NOT_APPLICABLE: { label: "Not applicable", variant: "secondary" }, BLOCKED: { label: "Blocked", variant: "destructive" },
};

function StateBadge({ s, superseded }: { s: ResultState; superseded?: boolean }) {
  const v = superseded ? RESULT_STATE.SUPERSEDED : RESULT_STATE[s];
  return <Badge variant={v.variant} title={v.meaning}>{v.label}</Badge>;
}

export default function ResultPage() {
  const { id } = useParams<{ id: string }>();
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  const perms = new Set(me.data?.permissions ?? []);
  const r = useQuery({ queryKey: ["dpms", "calc", "result", id], queryFn: () => get<ResultDetail>(`/calculations/results/${id}`) });
  const opts = useQuery({ queryKey: ["dpms", "calc", "options"], queryFn: () => get<CalcOptions>("/calculations/options") });
  const unitName = (uid?: string | null) => (uid ? opts.data?.units.find((u) => u.id === uid)?.name ?? "another unit" : "—");
  const [repro, setRepro] = useState<Reproduction | null>(null);
  const reproduce = useCalcWrite(() => post(`/calculations/results/${id}/reproduce`).then((x) => x.data as Reproduction), "Recalculated in memory and compared", (d) => setRepro(d as Reproduction));
  const d = r.data;
  return (
    <div className="space-y-6">
      <Link href="/dpms/calculations?tab=results" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />Results</Link>
      <QueryState query={r} what="the result" retry={() => r.refetch()} />
      {d && <>
        <PageHeader icon={Calculator} title={d.entityLabel} description={`${d.entityType.toLowerCase()} · ${d.periodFrom} to ${d.periodTo} · ${d.mode === "LIVE" ? "live monitoring" : "period end"} · run ${d.runId}`}>
          <StateBadge s={d.state} superseded={d.superseded} />
          {!d.redactedSegments && <Button size="sm" variant="outline" disabled={reproduce.isPending} onClick={() => reproduce.mutate(undefined)}><FlaskConical className="mr-1 h-4 w-4" />Reproduce</Button>}
        </PageHeader>
        {d.superseded && <Notice icon={History} title="A newer revision replaced this result">It is kept as it was; see the history below.</Notice>}
        {d.redactedSegments > 0 && <Notice icon={EyeOff} title={`${d.redactedSegments} part${d.redactedSegments === 1 ? "" : "s"} of the period hidden`}>The person was outside your scope on those days (a transfer). You see only the days your scope covered.</Notice>}
        {repro && <Notice icon={FlaskConical} title={repro.reproduces ? "Reproduced exactly" : "The recalculation differs"} tone={repro.reproduces ? undefined : "bad"}>
          Recalculated from the pinned organization snapshot {repro.pinned.orgSnapshotId ?? "—"}, data sequence {repro.pinned.dataSeq} and "known at" {when(repro.pinned.knownAt)}: hash {repro.recalculated?.hash.slice(0, 12) ?? "—"} against the stored {repro.stored.hash.slice(0, 12)}. Nothing was written.
        </Notice>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Stat label="Score" value={scoreText(d)} hint={d.score.unrounded !== null ? `Unrounded ${d.score.unrounded}; ${d.score.precision} places, ${d.score.rounding.toLowerCase().replace("_", " ")}` : RESULT_STATE[d.state].meaning} />
          <Stat label="Grade" value={d.score.gradeLabel ?? d.score.grade ?? "—"} hint={`Graded on the ${d.score.gradeOn.toLowerCase()} score`} />
          <Stat label="Range" value={`${d.score.minScore}–${d.score.maxScore}`} hint={d.score.clamped ? `Clamped from ${d.score.clamped}` : "From the policy"} />
          <Stat label="Weight with data" value={d.score.coverage !== null ? `${d.score.coverage}%` : "—"} />
          <Stat label="Official" value={d.official.eligible ? "Eligible" : "Monitoring only"} tone={d.official.eligible ? undefined : "warn"} />
        </div>
        {!d.official.eligible && <Notice icon={ShieldAlert} title="Not officially eligible" tone="warn"><ul className="list-disc pl-4">{d.official.reasons.map((x) => <li key={x}>{x}</li>)}</ul></Notice>}
        {(d.reasons.length > 0 || d.limitations.length > 0) && <Card><CardHeader className="pb-2"><CardTitle className="text-base">Why</CardTitle></CardHeader><CardContent className="space-y-1 text-sm">
          {d.reasons.map((x) => <p key={x}>{x}</p>)}{d.limitations.map((x) => <p key={x} className="text-muted-foreground">Limitation: {x}</p>)}
        </CardContent></Card>}
        {d.segments.map((s, i) => (
          <Card key={i} className={cn(s.redacted && "opacity-60")}>
            <CardHeader className="pb-2"><CardTitle className="flex flex-wrap items-center gap-2 text-base">
              {s.from} → {s.to}
              <span className="text-xs font-normal text-muted-foreground">{s.days} days{s.eligibleDays !== s.days ? `, ${s.eligibleDays} counted` : ""}{s.share ? ` · ${(Number(s.share) * 100).toFixed(1)}% of the period` : ""}{s.org ? ` · ${unitName(s.org.department)}, ${unitName(s.org.company)}` : ""}{s.policyKey ? ` · policy ${s.policyKey}` : ""}</span>
              <span className="ml-auto font-mono text-sm">{s.redacted ? "hidden" : s.score ?? "no score"}</span>
            </CardTitle></CardHeader>
            <CardContent className="space-y-4">
              {s.reasons.length > 0 && <ul className="list-disc pl-4 text-sm text-muted-foreground">{s.reasons.map((x) => <li key={x}>{x}</li>)}</ul>}
              {s.plans.map((p) => (
                <div key={p.ruleVersionId + p.templateCode} className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">{p.templateVersionId ?? p.templateCode}</span>
                    <Badge variant="outline">{p.role.toLowerCase()} · {p.allocationPercent}%</Badge>
                    <span className="text-xs text-muted-foreground">weight with data {p.weightWithData} of {p.weightTotal}{p.redistributed ? " · missing weight redistributed under an approved policy" : ""}</span>
                    <span className="ml-auto font-mono">{p.score ?? "no score"}</span>
                  </div>
                  {p.reasons.length > 0 && <p className="text-xs text-muted-foreground">{p.reasons.join(" · ")}</p>}
                  <div className="overflow-x-auto"><table className="w-full text-sm">
                    <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-1 font-normal">KPI</th><th className="font-normal">Value</th><th className="font-normal">Target</th><th className="font-normal">Achievement</th><th className="font-normal">Points</th><th className="font-normal">÷ max</th><th className="font-normal">× weight</th><th className="font-normal">= contribution</th><th className="font-normal">Included</th></tr></thead>
                    <tbody>{p.items.map((it) => <ItemRow key={it.kpi} it={it} />)}</tbody>
                  </table></div>
                </div>
              ))}
            </CardContent>
          </Card>
        ))}
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">Reproducibility</CardTitle></CardHeader>
          <CardContent className="grid gap-x-6 gap-y-1 text-sm md:grid-cols-2">
            <Ref k="Engine" v={d.engineVersion} /><Ref k="Result hash" v={d.hash} />
            <Ref k="Organization snapshot" v={d.references.orgSnapshotId} /><Ref k="Data sequence" v={String(d.references.dataSeq)} />
            <Ref k="Known at" v={when(d.references.knownAt)} /><Ref k="Frozen plan" v={d.references.frozenPlanHash?.slice(0, 16)} />
            <Ref k="Official plan snapshot" v={d.references.officialPlanSnapshotId} /><Ref k="Prorated by" v={d.references.prorateBasis.toLowerCase().replace("_", " ")} />
            <Ref k="KPI versions" v={d.references.kpiVersions.join(", ")} /><Ref k="Templates" v={d.references.templateVersions.join(", ")} />
            <Ref k="Policies" v={d.references.policies.join(", ")} /><Ref k="Assignment rules" v={d.references.assignmentRules.join(", ")} />
            <Ref k="Overrides" v={d.references.overrides.join(", ") || "none"} /><Ref k="Run" v={`${d.runId} · ${d.run.kind.toLowerCase()}${d.run.recalcOf ? `, recalculates ${d.run.recalcOf}` : ""} · by ${d.run.requestedByEmail}`} />
          </CardContent>
        </Card>
        {perms.has("calc.history") && <HistoryCard entity={d.entity} period={{ from: d.periodFrom, to: d.periodTo }} mode={d.mode} current={d._id} />}
      </>}
    </div>
  );
}

function Ref({ k, v }: { k: string; v: string | null | undefined }) {
  return <div className="flex gap-2 border-b py-1 last:border-0"><span className="w-44 shrink-0 text-muted-foreground">{k}</span><span className="break-all font-mono text-xs">{v || "—"}</span></div>;
}

function ItemRow({ it }: { it: CalcItem }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr className="cursor-pointer border-b align-top hover:bg-muted/40" onClick={() => setOpen(!open)}>
        <td className="py-1"><span className="font-medium">{it.name}</span>{it.mandatory && <Badge variant="outline" className="ml-1">mandatory</Badge>}<div className="font-mono text-[11px] text-muted-foreground">{it.kpiVersionId} · {it.category}</div></td>
        <td className="font-mono text-xs">{it.result.value ?? <span className="text-amber-600">{it.result.state.toLowerCase()}</span>}</td>
        <td className="font-mono text-xs">{it.target.value ?? "—"}{it.target.prorated && <div className="text-[11px] text-muted-foreground">prorated: × {it.target.prorated} of the period</div>}</td>
        <td className="font-mono text-xs">{it.achievement ?? "—"}</td>
        <td className="font-mono text-xs">{it.points ?? "—"}</td>
        <td className="font-mono text-xs">{it.maxPoints} → {it.normalized ?? "—"}</td>
        <td className="font-mono text-xs">{it.weight}</td>
        <td className="font-mono text-xs">{it.contribution ?? "—"}</td>
        <td><Badge variant={INCLUDED[it.included].variant}>{INCLUDED[it.included].label}</Badge></td>
      </tr>
      {open && (
        <tr className="border-b bg-muted/30"><td colSpan={9} className="space-y-1 p-2 text-xs">
          {it.explanation.map((x, i) => <p key={i}>{x}</p>)}
          {[...it.result.reasons, ...it.target.reasons].map((x, i) => <p key={`r${i}`} className="text-muted-foreground">{x}</p>)}
          {!it.official.eligible && <p className="text-muted-foreground">Not official: {it.official.reasons.join("; ")}</p>}
        </td></tr>
      )}
    </>
  );
}

function HistoryCard({ entity, period, mode, current }: { entity: string; period: { from: string; to: string }; mode: string; current: string }) {
  const [page, setPage] = useState(1);
  const h = useQuery({ queryKey: ["dpms", "calc", "history", entity, period, mode, page], queryFn: () => get<Paged<HistoryRow>>(`/calculations/entities/${entity}/history`, { periodFrom: period.from, periodTo: period.to, mode, page: String(page) }) });
  return (
    <Card><CardHeader className="pb-2"><CardTitle className="text-base">Recalculation history <span className="text-xs font-normal text-muted-foreground">every revision is kept; the newest completed one is current</span></CardTitle></CardHeader>
      <CardContent>
        <QueryState query={h} what="the history" retry={() => h.refetch()} />
        {h.data && <table className="w-full text-sm">
          <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-1 font-normal">Revision</th><th className="font-normal">State</th><th className="font-normal">Score</th><th className="font-normal">Why it was calculated</th><th className="font-normal">When</th></tr></thead>
          <tbody>{h.data.items.map((x) => (
            <tr key={x._id} className={cn("border-b last:border-0", x._id === current && "bg-primary/5")}>
              <td className="py-1"><Link href={`/dpms/calculations/results/${x._id}`} className="font-mono text-xs text-primary hover:underline">{x.runId}</Link>{x.current && <Badge variant="success" className="ml-1">current</Badge>}</td>
              <td><StateBadge s={x.state} superseded={x.superseded} /></td>
              <td className="font-mono text-xs">{scoreText(x)}</td>
              <td className="max-w-md text-xs text-muted-foreground">{x.runInfo?.recalcOf ? `Recalculates ${x.runInfo.recalcOf}: ${(x.runInfo.causes ?? []).map((c) => `${c.kind.toLowerCase()} (${c.detail})`).join("; ")}` : x.runInfo?.reason ?? ""}</td>
              <td className="whitespace-nowrap text-xs text-muted-foreground">{when(x.runInfo?.completedAt)} · data {x.runInfo?.dataSeq}</td>
            </tr>
          ))}</tbody>
        </table>}
        <Pager data={h.data} onPage={setPage} />
      </CardContent>
    </Card>
  );
}
