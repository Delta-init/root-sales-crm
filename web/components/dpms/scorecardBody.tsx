"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Award, CalendarRange, EyeOff, GitBranch, History, Layers, Lightbulb, TrendingUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "./parts";
import { get, when } from "./api";
import { cn } from "@/lib/utils";
import { dayText, num, periodText, type Insight, type LifecycleSegment, type Responsibility, type Revisions, type Scorecard } from "./performanceApi";
import { KpiCard, MissingDataPanel, ReadOnlyNote, ScoreBar, ScoreFigure, StatusBadge, StatusNote } from "./scorecardView";

/*
 * Task 08A/08B: one stored result as an employee scorecard, the same for the employee (My Performance) and for a
 * manager (the directory). Everything shown is what the server sent: it decides what this reader may see.
 */
export function ScorecardBody({ d, base, revisionsPath, historyHref }: { d: Scorecard; base: string; revisionsPath: string; historyHref?: string | null }) {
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

      {d.reference.newerCalculation && <Notice icon={History} title="A newer calculation exists">{d.reference.newerCalculation.note} <Link className="text-primary underline" href={`${base}/${d.reference.newerCalculation.resultId}`}>Open the newer one</Link>.</Notice>}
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

      {historyHref && <p className="text-sm"><Link href={historyHref} className="inline-flex items-center gap-1 text-primary hover:underline"><TrendingUp className="h-4 w-4" />See the history and trends</Link></p>}

      {d.insights && <InsightsPanel insights={d.insights} />}

      <MissingDataPanel d={d} />

      {d.responsibilities && (d.responsibilities.length > 1 || d.responsibilities.some((r) => !r.primary)) && <ResponsibilitiesPanel list={d.responsibilities} partial={!!d.partial} self={d.employee.self} />}

      {d.lifecycle && (d.lifecycle.length > 1 || d.lifecycle.some((s) => s.events.length || s.prorating.length)) && <SegmentsPanel segs={d.lifecycle} />}

      {/* KPI breakdown */}
      <section className="space-y-4" aria-label="KPI breakdown">
        <h2 className="text-lg font-semibold text-foreground">{d.employee.self ? "Your KPIs" : "KPIs"}</h2>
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

      <RevisionsPanel path={revisionsPath} base={base} />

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

function InsightsPanel({ insights }: { insights: { items: Insight[]; note: string } }) {
  if (!insights.items.length) return null;
  const tone = { good: "border-emerald-500/30 bg-emerald-500/5", attention: "border-amber-500/30 bg-amber-500/5", info: "border-border bg-muted/30" } as const;
  return (
    <Card data-testid="insights">
      <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><Lightbulb className="h-4 w-4 text-primary" />Automated indicators</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-2 md:grid-cols-2">
          {insights.items.map((i, n) => (
            <div key={n} className={cn("rounded-md border px-3 py-2 text-sm", tone[i.tone])}>
              <p className="font-medium text-foreground">{i.title}</p>
              {i.evidence.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">{i.evidence.slice(0, 6).map((e, k) => <li key={k}>{e}</li>)}</ul>}
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{insights.note}</p>
      </CardContent>
    </Card>
  );
}

function ResponsibilitiesPanel({ list, partial, self }: { list: Responsibility[]; partial: boolean; self: boolean }) {
  return (
    <Card data-testid="responsibilities">
      <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><Layers className="h-4 w-4 text-primary" />{self ? "Your responsibilities" : "Responsibilities"}</CardTitle></CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-2">
        {list.map((r) => (
          <div key={r.template + r.role} className="rounded-lg border border-border p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-medium text-foreground">{r.name}</p>
                <p className="text-xs text-muted-foreground">{r.primary ? "Main responsibility" : "Additional responsibility"} · {r.template}</p>
              </div>
              <Badge variant="secondary">{r.allocationPercent !== null ? `${num(r.allocationPercent)}% of the score` : `${r.allocations.map(num).join(" / ")}%`}</Badge>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
              <div><dt className="text-xs text-muted-foreground">Score for this responsibility</dt><dd className="font-medium tabular-nums">{r.score !== null ? `${num(r.score)} / 100` : r.parts.map((p) => (p.score !== null ? num(p.score) : "—")).join(" · ")}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Adds to the overall score</dt><dd className="font-medium tabular-nums">{!partial && r.contribution !== null ? num(r.contribution) : "—"}</dd></div>
            </dl>
            <p className="mt-2 text-xs text-muted-foreground">KPIs: {r.kpis.map((k) => k.name).join(", ")}</p>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function SegmentsPanel({ segs }: { segs: LifecycleSegment[] }) {
  return (
    <Card data-testid="segments">
      <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><CalendarRange className="h-4 w-4 text-primary" />How this period is split</CardTitle></CardHeader>
      <CardContent>
        <ol className="relative space-y-4 border-l border-border pl-5">
          {segs.map((s, i) => (
            <li key={i} className="text-sm">
              <span className="absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full bg-primary" aria-hidden />
              <p className="font-medium text-foreground">{dayText(s.from)} to {dayText(s.to)}{!s.hidden && <span className="font-normal text-muted-foreground"> · {s.days} of {s.ofDays} days{s.sharePercent ? ` (${num(s.sharePercent)}% of the period)` : ""}</span>}</p>
              {s.hidden ? <p className="text-muted-foreground">Outside what you may see</p> : (
                <>
                  <p className="text-muted-foreground">{[s.designation, s.department, s.team, s.company].filter(Boolean).join(" · ")}</p>
                  <p className="text-xs text-muted-foreground">Scorecard: {s.templates.map((t) => `${t.template}${t.role !== "PRIMARY" ? ` (${num(t.allocationPercent)}%)` : ""}`).join(", ") || "none"}</p>
                  {s.events.map((e, k) => <p key={k} className="mt-1 text-foreground">• {e.text}</p>)}
                  {s.prorating.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">{s.prorating.map((p) => <li key={p.kpi}>{p.text}</li>)}</ul>}
                </>
              )}
            </li>
          ))}
        </ol>
        <p className="mt-3 text-xs text-muted-foreground">Each part keeps the organization, scorecard and targets that applied on those days, as recorded at the time.</p>
      </CardContent>
    </Card>
  );
}

function RevisionsPanel({ path, base }: { path: string; base: string }) {
  const q = useQuery({ queryKey: ["dpms", "revisions", path], queryFn: () => get<Revisions>(path), retry: false });
  if (!q.data || q.data.items.length < 2) return null;
  return (
    <Card data-testid="revisions">
      <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><GitBranch className="h-4 w-4 text-primary" />Calculation history</CardTitle></CardHeader>
      <CardContent className="space-y-2 text-sm">
        {q.data.items.map((r) => (
          <div key={r.runId} className={cn("flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2", r.opened ? "border-primary/50 bg-primary/5" : "border-border")}>
            <div className="min-w-0">
              <p className="font-medium text-foreground">
                {r.failed ? "Failed attempt" : `Revision ${r.revision}`}{r.current && " · current"}{r.superseded && " · replaced by a newer revision"}{r.opened && " · the one you're viewing"}
              </p>
              <p className="text-xs text-muted-foreground">{when(r.calculatedAt)} · {r.kind.toLowerCase()} · run {r.runId}{r.reason ? ` · ${r.reason}` : ""}</p>
            </div>
            <div className="flex items-center gap-3">
              <span className="tabular-nums text-muted-foreground">{r.score ? `${num(r.score.value)} / ${r.score.max}` : r.failed ? "no result" : "—"}</span>
              {r.resultId && !r.opened && <Link className="text-primary hover:underline" href={`${base}/${r.resultId}`}>Open</Link>}
            </div>
          </div>
        ))}
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><History className="mt-0.5 h-3.5 w-3.5" />{q.data.note}</p>
      </CardContent>
    </Card>
  );
}
