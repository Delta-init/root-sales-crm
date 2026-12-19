"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AxiosError } from "axios";
import { ArrowLeft, Award, EyeOff, History, SearchX } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice, QueryState } from "@/components/dpms/parts";
import { get, when } from "@/components/dpms/api";
import { dayText, num, periodText, type Scorecard } from "@/components/dpms/performanceApi";
import { KpiCard, MissingDataPanel, ReadOnlyNote, ScoreBar, ScoreFigure, StatusBadge, StatusNote } from "@/components/dpms/scorecardView";

/*
 * Task 08A: one of the employee's own scorecards, exactly as stored (result id, run and revision shown). Someone
 * else's result, or one that doesn't exist, is "not found" the same way; the server decides.
 */
export default function MyScorecardPage() {
  const { id } = useParams<{ id: string }>();
  const q = useQuery({ queryKey: ["dpms", "me", "scorecard", id], queryFn: () => get<Scorecard>(`/me/scorecards/${id}`), retry: false });
  const notFound = q.error instanceof AxiosError && q.error.response?.status === 404;
  return (
    <div className="space-y-6">
      <Link href="/dpms/my-performance" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />My Performance</Link>
      {notFound ? (
        <Notice icon={SearchX} title="Scorecard not found">There's no scorecard here that you may see. Open your scorecards from My Performance.</Notice>
      ) : <QueryState query={q} what="the scorecard" retry={() => q.refetch()} />}
      {q.data && <ScorecardBody d={q.data} />}
    </div>
  );
}

function ScorecardBody({ d }: { d: Scorecard }) {
  const e = d.employee;
  const initials = e.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  const visible = d.segments.filter((s) => !s.hidden);
  const multi = d.segments.length > 1;
  return (
    <>
      {/* Header: who, where, which period */}
      <Card>
        <CardContent className="flex flex-col gap-5 p-5 md:flex-row md:items-start md:justify-between">
          <div className="flex min-w-0 gap-4">
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-primary/10 text-lg font-semibold text-primary" title={e.photoNote} aria-hidden>{initials}</div>
            <div className="min-w-0">
              <h1 className="text-xl font-bold text-foreground">{e.name}</h1>
              <p className="text-sm text-muted-foreground">{[e.code, e.designation].filter(Boolean).join(" · ")}</p>
              <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                <Row k="Company" v={e.company} /><Row k="Department" v={e.department} />
                <Row k="Team" v={e.team} /><Row k="Reporting manager" v={e.manager} />
              </dl>
            </div>
          </div>
          <div className="space-y-1 md:text-right">
            <p className="flex items-center gap-2 font-semibold text-foreground md:justify-end"><Award className="h-4 w-4 text-primary" />{periodText(d.period)}</p>
            <p className="text-xs text-muted-foreground">{dayText(d.period.from)} to {dayText(d.period.to)}{d.period.live ? " · progress so far (live)" : ""}</p>
            <StatusBadge status={d.status} className="mt-1" />
          </div>
        </CardContent>
      </Card>

      {d.reference.newerCalculation && <Notice icon={History} title="A newer calculation exists">{d.reference.newerCalculation.note} <Link className="text-primary underline" href={`/dpms/my-performance/${d.reference.newerCalculation.resultId}`}>Open the newer one</Link>.</Notice>}
      {d.partial && <Notice icon={EyeOff} title="Part of this period is hidden">{d.partial.note}</Notice>}

      {/* Result summary */}
      {!d.partial && (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardContent className="space-y-4 p-5">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <p className="text-xs text-muted-foreground">Score</p>
                  <ScoreFigure score={d.score} status={d.status} />
                </div>
                <div className="sm:text-right">
                  <p className="text-xs text-muted-foreground">Grade</p>
                  {d.grade ? (
                    <><p className="text-2xl font-semibold text-foreground">{d.grade.label ?? d.grade.code} <span className="text-base font-normal text-muted-foreground">({d.grade.code})</span></p>
                      <p className="text-xs text-muted-foreground">{d.gradeDescription} · not yet approved</p></>
                  ) : <p className="text-base font-medium text-muted-foreground">No grade given</p>}
                </div>
              </div>
              <ScoreBar score={d.score} status={d.status} />
              <StatusNote d={d} />
            </CardContent>
          </Card>
          <Card>
            <CardContent className="grid grid-cols-2 gap-4 p-5 text-sm">
              <Mini k="KPIs assigned" v={String(d.counts.assigned)} />
              <Mini k="KPIs with data" v={`${d.counts.measured} of ${d.counts.assigned}`} />
              <Mini k="Weight with data" v={d.coverage?.weightWithData !== null && d.coverage?.weightWithData !== undefined ? `${num(d.coverage.weightWithData)}%` : "—"} />
              <Mini k="Days scored" v={d.coverage?.days ? `${d.coverage.days.scoredDays} of ${d.coverage.days.assessableDays}` : "—"} />
              <Mini k="Calculated" v={when(d.calculation.calculatedAt)} />
              <Mini k="Data as of" v={when(d.calculation.dataAsOf)} />
            </CardContent>
          </Card>
        </div>
      )}

      <MissingDataPanel d={d} />

      {/* KPI breakdown */}
      <section className="space-y-4" aria-label="KPI breakdown">
        <h2 className="text-lg font-semibold text-foreground">Your KPIs</h2>
        {visible.length === 0 && <p className="text-sm text-muted-foreground">No KPI plan applied in this period.</p>}
        {d.segments.map((s, i) => s.hidden ? (
          multi ? <p key={i} className="rounded-md border border-dashed border-border px-3 py-2 text-sm text-muted-foreground">{dayText(s.from)} to {dayText(s.to)}: {s.reason}</p> : null
        ) : (
          <div key={i} className="space-y-3">
            {multi && <p className="text-sm font-medium text-foreground">{dayText(s.from)} to {dayText(s.to)} <span className="font-normal text-muted-foreground">· {s.days} days{s.departmentName ? ` in ${s.departmentName}` : ""}{s.companyName ? `, ${s.companyName}` : ""}{s.score !== null ? ` · ${num(s.score)} for these days` : ""}</span></p>}
            {s.plans.length === 0 && <p className="text-sm text-muted-foreground">No plan for these days{s.reasons.length ? `: ${s.reasons.join("; ")}` : "."}</p>}
            {s.plans.map((p) => (
              <Card key={p.template + p.role}>
                <CardHeader className="pb-3">
                  <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
                    <span>{p.template}{p.role !== "PRIMARY" && <span className="ml-2 text-sm font-normal text-muted-foreground">additional responsibility · {num(p.allocationPercent)}%</span>}</span>
                    {p.score !== null && !d.partial && <span className="text-sm font-normal text-muted-foreground">Plan score {num(p.score)} / 100</span>}
                  </CardTitle>
                  {p.redistributed && <p className="text-xs text-muted-foreground">Weight from KPIs without data was shared across the others, under an approved policy.</p>}
                </CardHeader>
                <CardContent className="grid gap-3 xl:grid-cols-2">
                  {p.kpis.map((k) => <KpiCard key={k.kpi} k={k} showContribution={!d.partial} />)}
                </CardContent>
              </Card>
            ))}
          </div>
        ))}
      </section>

      {/* Exactly which stored calculation this is */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">About this scorecard</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-xs text-muted-foreground">
          <p>Stored result <span className="font-mono text-foreground">{d.reference.resultId}</span> · run <span className="font-mono text-foreground">{d.reference.runId}</span> · revision {d.reference.revision} of {d.reference.revisions} · engine {d.reference.engineVersion}</p>
          {d.reference.kpiVersions.length > 0 && <p>KPI versions: {d.reference.kpiVersions.join(", ")}</p>}
          {d.reference.templateVersions.length > 0 && <p>Templates: {d.reference.templateVersions.join(", ")}</p>}
          {d.calculation.limitations.length > 0 && <ul className="list-disc pl-5">{d.calculation.limitations.map((l, i) => <li key={i}>{l}</li>)}</ul>}
          <ReadOnlyNote text={d.permissions.note} />
        </CardContent>
      </Card>
    </>
  );
}

function Row({ k, v }: { k: string; v: string | null }) {
  return <div className="flex gap-1.5"><dt className="text-muted-foreground">{k}:</dt><dd className="text-foreground">{v ?? "—"}</dd></div>;
}
function Mini({ k, v }: { k: string; v: string }) {
  return <div><p className="text-xs text-muted-foreground">{k}</p><p className="font-medium tabular-nums text-foreground">{v}</p></div>;
}
