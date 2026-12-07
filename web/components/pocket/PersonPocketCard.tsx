"use client";

import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Mic } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/providers/AuthProvider";
import { api } from "@/lib/axios";
import { addDays, dubaiToday, talkTime } from "@/lib/calls";
import { dubaiDay, pocketError, type PocketPersonList } from "@/lib/pocket";
import type { Range } from "@/components/reports/RangePicker";
import { RecordingDialog } from "@/components/pocket/RecordingDialog";
import { RecordingLine } from "@/components/pocket/RecordingLine";

/*
 * This person's Pocket recordings (2026-12-07), on their Salesperson or CSE page, in the page's period — the same
 * recordings as the Pocket recordings page, found by their id in the portal and by their address. "All time" is the
 * last 90 days. Root admins only (the user: "only root admin only"): the Salesperson page is open to anybody given
 * Salespeople access, and for them this card is not drawn and nothing is asked.
 */
export function PersonPocketCard({ portal, userId, email, period }: { portal: string; userId: string; email?: string; period: Range }) {
  const { admin } = useAuth();
  const root = admin?.role === "root_admin";
  const today = dubaiToday();
  const allTime = !period.from && !period.to;
  const days = allTime
    ? { from: addDays(today, -89), to: today }
    : { from: period.from ? dubaiDay(period.from) : addDays(period.to ? dubaiDay(period.to) : today, -89), to: period.to ? dubaiDay(period.to) : today };
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["pocket-person", portal, userId, email ?? "", days.from, days.to],
    queryFn: async () => (await api.get("/pocket/person", { params: { portal, userId, ...(email ? { email } : {}), ...days } })).data.data as PocketPersonList,
    enabled: root && (!!userId || !!email),
    placeholderData: keepPreviousData,
  });
  if (!root) return null;
  const d = q.data;

  return (
    <Card id="section-pocket" className="scroll-mt-24">
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <Mic className="h-4 w-4 text-primary" /> Pocket recordings{d ? ` · ${d.totals.recordings}` : ""}
          <span className="text-xs font-normal text-muted-foreground">
            {days.from === days.to ? days.from : `${days.from} – ${days.to}`}{allTime ? " (last 90 days)" : ""}
            {d && d.totals.recordings > 0 ? ` · ${talkTime(d.totals.seconds)} recorded · ${d.totals.matched} with a client` : ""}
          </span>
          <Link href="/pocket" className="ml-auto text-xs font-normal text-primary hover:underline">All recordings</Link>
        </CardTitle>
      </CardHeader>
      <CardContent className="max-h-[480px] overflow-auto">
        {q.isPending ? <div className="space-y-2">{[0, 1].map((i) => <Skeleton key={i} className="h-9 w-full" />)}</div>
          : q.isError ? <p className="py-6 text-center text-sm text-amber-400">{pocketError(q.error)}</p>
          : !d?.rows.length ? <p className="py-6 text-center text-sm text-muted-foreground">No Pocket recordings in this period.</p>
          : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border/40 text-left text-xs text-muted-foreground">
                  <th className="pb-2 pr-3 font-medium">When (Dubai)</th><th className="pb-2 pr-3 font-medium">Recording</th>
                  <th className="pb-2 pr-3 font-medium">With</th><th className="pb-2 pr-3 text-right font-medium">Length</th>
                  <th className="pb-2 text-right font-medium">To do</th>
                </tr>
              </thead>
              <tbody>{d.rows.map((r) => <RecordingLine key={r.id} r={r} showMaker={false} onOpen={() => setOpen(r.id)} />)}</tbody>
            </table>
          )}
        {d && d.rows.length >= 200 && <p className="pt-2 text-center text-xs text-muted-foreground">The latest 200 — narrow the period for the rest.</p>}
      </CardContent>
      <RecordingDialog id={open} onClose={() => setOpen(null)} />
    </Card>
  );
}
