"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownRight, ArrowRight, ArrowUpRight, CircleSlash, Info } from "lucide-react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, QueryState } from "./parts";
import { get } from "./api";
import { cn } from "@/lib/utils";
import { PERIOD_LABEL, num, periodText, type History, type HistoryPoint, type KpiTrend } from "./performanceApi";
import { StatusBadge } from "./scorecardView";

/*
 * Task 08B: performance history and trends. One kind of period at a time (months are never mixed with quarters);
 * a missing period breaks the line (it is not zero); a change is shown only where the server says the two periods are
 * comparable, otherwise the reason is. The table under each chart holds the same values.
 */
const VIOLET = "hsl(262 83% 58%)", GREY = "hsl(220 9% 55%)";
const shortPeriod = (p: { from: string; to: string; type: string }) => {
  const [y, m] = p.from.split("-").map(Number);
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1];
  if (p.type === "QUARTERLY") return `Q${Math.floor((m - 1) / 3) + 1} ${y}`;
  if (p.type === "MONTHLY") return `${mon} ${String(y).slice(2)}`;
  return `${p.from.slice(5)}–${p.to.slice(5)}`;
};

export function HistoryView({ path, scorecardBase }: { path: string; scorecardBase: string }) {
  const q = useQuery({ queryKey: ["dpms", "history", path], queryFn: () => get<History>(path), retry: false });
  const [pick, setPick] = useState(0);
  const d = q.data;
  const s = d?.series[Math.min(pick, (d?.series.length ?? 1) - 1)];
  return (
    <div className="space-y-5">
      <QueryState query={q} what="the history" retry={() => q.refetch()} />
      {d && !d.series.length && <EmptyState title="No history yet">No calculated results to show for this person.</EmptyState>}
      {d && d.series.length > 0 && s && (
        <>
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Kind of period">
            {d.series.map((x, i) => (
              <Button key={x.periodType + x.mode} size="sm" role="tab" aria-selected={i === pick} variant={i === pick ? "default" : "outline"} onClick={() => setPick(i)}>
                {PERIOD_LABEL[x.periodType] ?? x.periodType}{x.mode === "LIVE" ? " (live)" : ""} · {x.points.length}
              </Button>
            ))}
          </div>
          <ScoreTrend points={s.points} />
          <PeriodTable points={s.points} base={scorecardBase} />
          {s.kpiTrends.length > 0 && (
            <section className="space-y-3" aria-label="KPI trends">
              <h2 className="text-lg font-semibold text-foreground">KPI trends: target and actual</h2>
              <div className="grid gap-4 md:grid-cols-2">{s.kpiTrends.map((k) => <KpiTrendCard key={k.kpi} k={k} type={s.periodType} points={s.points} />)}</div>
            </section>
          )}
          <Card><CardContent className="space-y-1 p-4 text-xs text-muted-foreground">
            <p className="flex gap-1.5"><Info className="h-3.5 w-3.5 shrink-0" />{d.rules.comparable}</p>
            <p className="pl-5">{d.rules.missing} {d.rules.steady}</p>
          </CardContent></Card>
        </>
      )}
    </div>
  );
}

function ScoreTrend({ points }: { points: HistoryPoint[] }) {
  // A gap before a period inserts an empty point, so the line breaks there instead of joining across it.
  const data = useMemo(() => points.flatMap((p) => [
    ...(p.gapBefore ? [{ label: "no result", score: null as number | null, status: "", missing: true }] : []),
    { label: shortPeriod(p.period), score: p.score ? Number(p.score.value) : null, status: p.statusLabel, missing: false },
  ]), [points]);
  const scored = data.filter((x) => x.score !== null).length;
  return (
    <Card>
      <CardHeader className="pb-1"><CardTitle className="text-base">Score over time</CardTitle></CardHeader>
      <CardContent>
        {scored === 0 ? <p className="py-6 text-sm text-muted-foreground">No scores to chart: these periods are incomplete, blocked, or only partly within your scope.</p> : (
          <div className="h-56 w-full" role="img" aria-label={`Score over ${points.length} periods; values are in the table below`}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data} margin={{ top: 8, right: 16, left: -16, bottom: 0 }}>
                <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="0" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
                <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tick={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
                <Tooltip cursor={{ stroke: "hsl(var(--border))" }} contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12 }}
                  formatter={(v) => [v === null || v === undefined ? "no score" : `${num(String(v))} / 100`, "Score"]} />
                <Line type="linear" dataKey="score" stroke={VIOLET} strokeWidth={2} dot={{ r: 4, fill: VIOLET, stroke: "hsl(var(--card))", strokeWidth: 2 }} activeDot={{ r: 6 }} connectNulls={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ChangeChip({ p }: { p: HistoryPoint }) {
  if (!p.change) return <span className="text-xs text-muted-foreground">{p.previous || p.gapBefore ? "not compared" : "—"}</span>;
  const c = p.change;
  const Icon = c.direction === "IMPROVING" ? ArrowUpRight : c.direction === "DECLINING" ? ArrowDownRight : ArrowRight;
  return (
    <span className={cn("inline-flex items-center gap-1 text-sm font-medium tabular-nums", c.direction === "IMPROVING" ? "text-emerald-600 dark:text-emerald-400" : c.direction === "DECLINING" ? "text-rose-600 dark:text-rose-400" : "text-muted-foreground")}>
      <Icon className="h-4 w-4" />{Number(c.points) > 0 ? "+" : ""}{num(c.points)} pts{c.percent !== null ? ` (${Number(c.percent) > 0 ? "+" : ""}${c.percent}%)` : ""}
      <span className="sr-only">{c.direction.toLowerCase()}</span>
    </span>
  );
}

function PeriodTable({ points, base }: { points: HistoryPoint[]; base: string }) {
  const rows = [...points].reverse();
  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-base">Period by period</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        {rows.map((p) => (
          <div key={p.resultId} className="rounded-lg border border-border p-3" data-testid="history-row">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <Link href={`${base}/${p.resultId}`} className="font-medium text-foreground hover:text-primary hover:underline">{periodText(p.period)}</Link>
                <p className="text-xs text-muted-foreground">revision from run {p.runId}</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className="tabular-nums text-foreground">{p.score ? `${num(p.score.value)} / ${p.score.max}` : "no score"}</span>
                {p.grade && <Badge variant="secondary">{p.grade.label ?? p.grade.code} · not approved</Badge>}
                <StatusBadge status={p.status} />
                <ChangeChip p={p} />
              </div>
            </div>
            {p.gapBefore && <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground"><CircleSlash className="h-3.5 w-3.5" />No calculated result between {p.gapBefore.from} and {p.gapBefore.to}. It is missing, not zero.</p>}
            {!p.comparable && p.previous && <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">Not compared with the previous period: {p.notComparableBecause.join("; ")}.</p>}
            {p.change && p.change.warnings.length > 0 && <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">Note: {p.change.warnings.join("; ")}.</p>}
            {p.changes.length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">{p.changes.map((c, i) => <li key={i}>{c.text}</li>)}</ul>}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function KpiTrendCard({ k, type }: { k: KpiTrend; type: string; points: HistoryPoint[] }) {
  const row = (p: KpiTrend["points"][number]) => ({ label: shortPeriod({ from: p.period, to: p.period, type }), Target: p.target === null ? null : Number(p.target), Actual: p.actual === null ? null : Number(p.actual) });
  // A missing period breaks both lines (it isn't zero, and isn't joined across).
  const data = k.points.flatMap((p, i) => [...(i && p.gapBefore ? [{ label: "no result", Target: null, Actual: null }] : []), row(p)]);
  const changed = k.points.some((p) => p.changed);
  const gaps = k.points.some((p) => p.gapBefore);
  const unit = k.unit && k.unit !== "number" ? k.unit : "";
  return (
    <Card>
      <CardHeader className="pb-1">
        <CardTitle className="text-sm">{k.name}{unit && <span className="font-normal text-muted-foreground"> ({unit})</span>}</CardTitle>
        {changed && <p className="text-xs text-amber-700 dark:text-amber-400">The target, weight or definition changed along the way: those periods aren't directly comparable.</p>}
        {gaps && <p className="text-xs text-muted-foreground">A period without a result breaks the line: it is missing, not zero.</p>}
      </CardHeader>
      <CardContent>
        <div className="h-40 w-full" role="img" aria-label={`${k.name}: target and actual per period`}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 6, right: 12, left: -12, bottom: 0 }}>
              <CartesianGrid stroke="hsl(var(--border))" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
              <YAxis tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} width={48} />
              <Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12 }} formatter={(v, n) => [v === null || v === undefined ? "no data" : num(String(v)), String(n)]} />
              <Legend iconType="plainline" wrapperStyle={{ fontSize: 12 }} />
              <Line dataKey="Target" stroke={GREY} strokeWidth={2} strokeDasharray="5 4" dot={false} connectNulls={false} isAnimationActive={false} />
              <Line dataKey="Actual" stroke={VIOLET} strokeWidth={2} dot={{ r: 4, fill: VIOLET, stroke: "hsl(var(--card))", strokeWidth: 2 }} connectNulls={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <table className="mt-2 w-full text-xs tabular-nums">
          <thead><tr className="text-muted-foreground"><th className="text-left font-normal">Period</th><th className="text-right font-normal">Target</th><th className="text-right font-normal">Actual</th><th className="text-right font-normal">Achieved</th></tr></thead>
          <tbody>{k.points.map((p, i) => <tr key={i}><td>{row(p).label}{p.changed ? " *" : ""}</td><td className="text-right">{num(p.target)}</td><td className="text-right">{p.actual === null ? "no data" : num(p.actual)}</td><td className="text-right">{p.achievementPercent === null ? "—" : `${num(p.achievementPercent)}%`}</td></tr>)}</tbody>
        </table>
        {changed && <p className="mt-1 text-[11px] text-muted-foreground">* the target, weight or KPI definition changed from the period before.</p>}
      </CardContent>
    </Card>
  );
}
