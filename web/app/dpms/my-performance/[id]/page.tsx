"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AxiosError } from "axios";
import { ArrowLeft, SearchX } from "lucide-react";
import { Notice, QueryState } from "@/components/dpms/parts";
import { get } from "@/components/dpms/api";
import type { Scorecard } from "@/components/dpms/performanceApi";
import { ScorecardBody } from "@/components/dpms/scorecardBody";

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
      {q.data && <ScorecardBody d={q.data} base="/dpms/my-performance" revisionsPath={`/me/scorecards/${id}/revisions`} historyHref="/dpms/my-performance/history" />}
    </div>
  );
}

