"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, TrendingUp } from "lucide-react";
import { PageHeader } from "@/components/dpms/parts";
import { get } from "@/components/dpms/api";
import { HistoryView } from "@/components/dpms/historyView";
import type { History } from "@/components/dpms/performanceApi";

/* Task 08B: an employee's history for a manager or HR, limited by the server to the periods and segments in scope. */
export default function EmployeeHistoryPage() {
  const { id } = useParams<{ id: string }>();
  const path = `/performance/employees/${id}/history`;
  const h = useQuery({ queryKey: ["dpms", "history", path], queryFn: () => get<History>(path), retry: false });
  return (
    <div className="space-y-6">
      <Link href="/dpms/performance" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />People performance</Link>
      <PageHeader icon={TrendingUp} title={h.data?.employee.name ? `${h.data.employee.name}: history and trends` : "History and trends"} description={h.data?.employee.code ? `${h.data.employee.code} · only the periods and parts of periods within your scope` : "Only the periods and parts of periods within your scope"} />
      <HistoryView path={path} scorecardBase="/dpms/performance/results" />
    </div>
  );
}
