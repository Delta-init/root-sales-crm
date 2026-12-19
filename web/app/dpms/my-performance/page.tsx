"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Award, ChevronRight, Link2Off, Lock, Radio, TrendingUp } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState, Notice, PageHeader, QueryState } from "@/components/dpms/parts";
import { get, when } from "@/components/dpms/api";
import { periodText, type MyPerformance, type PerformanceItem } from "@/components/dpms/performanceApi";
import { ReadOnlyNote, ScoreBar, ScoreFigure, StatusBadge } from "@/components/dpms/scorecardView";

/*
 * Task 08A: "My Performance". The signed-in employee's own scorecards, one per assessment period, newest first; the
 * server finds them through the verified Root-to-HRMS identity link and shows nobody else's. Opening one never
 * recalculates it.
 */
export default function MyPerformancePage() {
  const q = useQuery({ queryKey: ["dpms", "me", "performance"], queryFn: () => get<MyPerformance>("/me/performance") });
  const d = q.data;
  return (
    <div className="space-y-6">
      <PageHeader icon={Award} title="My Performance" description="Your scorecards for each assessment period: your KPIs, your targets, what you achieved, and how your score was worked out." />
      <QueryState query={q} what="your performance" retry={() => q.refetch()} />
      {d && d.state === "NO_LINK" && <Notice icon={Link2Off} title="Your account isn't linked to your employee record yet" tone="warn">{d.message}{d.identity.note && <span className="mt-1 block text-xs">{d.identity.note}</span>}</Notice>}
      {d && d.state === "NO_PERMISSION" && <Notice icon={Lock} title="Not available to you yet">{d.message}</Notice>}
      {d && d.state === "NO_RESULTS" && <EmptyState title="No scorecards yet">{d.message}</EmptyState>}
      {d && d.state === "OK" && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">Signed in as <span className="font-medium text-foreground">{d.identity.employee?.name}</span>. You see only your own scorecards.</p>
            <Link href="/dpms/my-performance/history" className="inline-flex items-center gap-1 text-sm text-primary hover:underline"><TrendingUp className="h-4 w-4" />History and trends</Link>
          </div>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {d.items.map((it) => <PeriodCard key={it.resultId} it={it} />)}
          </div>
          <ReadOnlyNote text="Scorecards are read-only. Nothing here is an approved assessment: a grade appears only once a result is eligible for review, and it becomes official only after approval." />
        </>
      )}
    </div>
  );
}

function PeriodCard({ it }: { it: PerformanceItem }) {
  return (
    <Link href={`/dpms/my-performance/${it.resultId}`} className="group block focus:outline-none" data-testid="period-card">
      <Card className="h-full transition-colors group-hover:border-primary/50 group-focus-visible:ring-2 group-focus-visible:ring-ring">
        <CardContent className="space-y-3 p-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="font-semibold text-foreground">{periodText(it.period)}</p>
              <p className="flex items-center gap-1 text-xs text-muted-foreground">
                {it.mode === "LIVE" ? <><Radio className="h-3 w-3" />Progress so far (live)</> : "Assessment period"}
              </p>
            </div>
            <StatusBadge status={it.status} />
          </div>
          <ScoreFigure score={it.score} status={it.status} />
          <ScoreBar score={it.score} status={it.status} />
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              {it.grade ? <>Grade <span className="font-medium text-foreground">{it.grade.label ?? it.grade.code}</span> (not yet approved)</> : "No grade given"}
              {it.coverage !== null && <> · {it.coverage}% of the weight had data</>}
            </span>
            <ChevronRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
          </div>
          <p className="text-[11px] text-muted-foreground">Calculated {when(it.calculatedAt)}</p>
        </CardContent>
      </Card>
    </Link>
  );
}
