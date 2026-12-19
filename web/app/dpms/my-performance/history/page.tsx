"use client";

import Link from "next/link";
import { ArrowLeft, TrendingUp } from "lucide-react";
import { PageHeader } from "@/components/dpms/parts";
import { HistoryView } from "@/components/dpms/historyView";

/* Task 08B: the employee's own history and trends (only their own: the server finds them by the identity link). */
export default function MyHistoryPage() {
  return (
    <div className="space-y-6">
      <Link href="/dpms/my-performance" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />My Performance</Link>
      <PageHeader icon={TrendingUp} title="My history and trends" description="How your scores and KPIs moved from period to period. A change is shown only when two periods can fairly be compared." />
      <HistoryView path="/me/history" scorecardBase="/dpms/my-performance" />
    </div>
  );
}
