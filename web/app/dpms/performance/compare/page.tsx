"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AxiosError } from "axios";
import { AlertTriangle, ArrowLeft, GitCompare } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Notice, PageHeader, QueryState } from "@/components/dpms/parts";
import { get } from "@/components/dpms/api";
import { num, periodText, type Comparison } from "@/components/dpms/performanceApi";
import { StatusBadge } from "@/components/dpms/scorecardView";

/*
 * Task 08B: comparable results side by side, for a manager's review. The server refuses results that aren't
 * comparable (different period, templates, policy, or no score) or not wholly in scope. No ranks: the order is the
 * order chosen.
 */
export default function Page() {
  return <Suspense><ComparePage /></Suspense>;
}

function ComparePage() {
  const ids = useSearchParams().get("ids") ?? "";
  const q = useQuery({ queryKey: ["dpms", "compare", ids], queryFn: () => get<Comparison>(`/performance/compare?ids=${ids}`), retry: false });
  const err = q.error instanceof AxiosError ? q.error.response : null;
  const reasons = (err?.data as { errors?: { reasons?: string[] } } | undefined)?.errors?.reasons;
  const d = q.data;
  return (
    <div className="space-y-6">
      <Link href="/dpms/performance" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />People performance</Link>
      <PageHeader icon={GitCompare} title="Compare results" description="Comparable results side by side. No ranking, and nothing here is an approved assessment." />
      {err?.status === 422 ? (
        <Notice icon={AlertTriangle} title="These results can't be compared" tone="warn">
          {reasons?.length ? <ul className="mt-1 list-disc space-y-0.5 pl-5">{reasons.map((r, i) => <li key={i}>{r}</li>)}</ul> : String((err.data as { message?: string })?.message ?? "")}
          <p className="mt-2">Only results for the same period, on the same scorecard templates and policy, each with a score, are compared.</p>
        </Notice>
      ) : <QueryState query={q} what="the comparison" retry={() => q.refetch()} />}
      {d && (
        <>
          <p className="text-sm text-muted-foreground">{periodText(d.period)}</p>
          {d.warnings.length > 0 && <Notice icon={AlertTriangle} title="Keep in mind" tone="warn"><ul className="list-disc pl-5">{d.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></Notice>}
          <Card>
            <CardContent className="overflow-x-auto p-0">
              <table className="w-full min-w-[560px] text-sm" data-testid="compare-table">
                <thead className="border-b border-border">
                  <tr><th className="px-3 py-3 text-left text-xs font-normal text-muted-foreground">KPI</th>{d.employees.map((e) => (
                    <th key={e.resultId} className="px-3 py-3 text-left align-top font-normal">
                      <Link href={`/dpms/performance/results/${e.resultId}`} className="font-medium text-foreground hover:text-primary hover:underline">{e.employee.name}</Link>
                      <p className="text-xs text-muted-foreground">{e.employee.code}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5"><StatusBadge status={e.status} /><span className="tabular-nums text-foreground">{e.score ? `${num(e.score.value)} / ${e.score.max}` : "—"}</span></div>
                    </th>
                  ))}</tr>
                </thead>
                <tbody>
                  {d.kpis.map((k) => (
                    <tr key={k.kpi} className="border-b border-border/60 last:border-0">
                      <td className="px-3 py-2 font-medium text-foreground">{k.name}</td>
                      {k.values.map((v, i) => <td key={i} className="px-3 py-2 tabular-nums">{v ? <><span className="text-foreground">{v.actual === null ? "no data" : num(v.actual)}</span><span className="text-muted-foreground"> / {num(v.target)}{v.achievementPercent !== null ? ` · ${num(v.achievementPercent)}%` : ""}</span><p className="text-xs text-muted-foreground">{v.points !== null ? `${num(v.points)} of ${num(v.maxPoints)} pts` : "—"} · weight {num(v.weight)}%</p></> : <span className="text-muted-foreground">not in their plan</span>}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
          <p className="text-xs text-muted-foreground">{d.note}</p>
        </>
      )}
    </div>
  );
}
