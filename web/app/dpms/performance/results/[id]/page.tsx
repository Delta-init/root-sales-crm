"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AxiosError } from "axios";
import { ArrowLeft, SearchX } from "lucide-react";
import { Notice, QueryState } from "@/components/dpms/parts";
import { get, type Me } from "@/components/dpms/api";
import { ScorecardBody } from "@/components/dpms/scorecardBody";
import type { Scorecard } from "@/components/dpms/performanceApi";

/* Task 08B: one employee's scorecard for a manager or HR, exactly as stored, redacted by the server to their scope. */
export default function ManagerScorecardPage() {
  const { id } = useParams<{ id: string }>();
  const q = useQuery({ queryKey: ["dpms", "scorecard", id], queryFn: () => get<Scorecard>(`/scorecards/results/${id}`), retry: false });
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  const canHistory = (me.data?.permissions ?? []).includes("perf.history.view");
  const notFound = q.error instanceof AxiosError && q.error.response?.status === 404;
  return (
    <div className="space-y-6">
      <Link href="/dpms/performance" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />People performance</Link>
      {notFound ? <Notice icon={SearchX} title="Scorecard not found">There's no scorecard here within your scope.</Notice> : <QueryState query={q} what="the scorecard" retry={() => q.refetch()} />}
      {q.data && <ScorecardBody d={q.data} base="/dpms/performance/results" revisionsPath={`/performance/results/${id}/revisions`} historyHref={canHistory ? `/dpms/performance/employees/${q.data.employee.id}` : null} />}
    </div>
  );
}
