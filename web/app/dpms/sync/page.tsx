"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Clock, Loader2, Play, RefreshCw, XCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api, apiErrorMessage } from "@/lib/axios";
import { cn } from "@/lib/utils";
import { EmptyState, Notice, PageHeader, QueryState, Stat, StatGridSkeleton, selectClass, useSyncStatus } from "@/components/dpms/parts";
import { ago, ERROR_LABEL, get, OUTCOME, when, type Page, type SyncItem, type SyncRun } from "@/components/dpms/api";

const ENTITY: Record<SyncItem["entity"], string> = { organization: "Company", department: "Department", employee: "Employee", history: "History" };

export default function SyncPage() {
  const qc = useQueryClient();
  const st = useSyncStatus();
  const [kind, setKind] = useState<"" | "quarantine" | "review">("");
  const running = !!st.data?.running;
  const runs = useQuery({
    queryKey: ["dpms", "sync-runs"],
    queryFn: () => get<Page<SyncRun>>("/sync-runs", { limit: "15" }),
    refetchInterval: running ? 2000 : 60_000,
  });
  const items = useQuery({
    queryKey: ["dpms", "sync-items", kind],
    queryFn: () => get<Page<SyncItem>>("/sync-items", { status: "open", kind, limit: "200" }),
    refetchInterval: running ? 3000 : 60_000,
  });

  const start = useMutation({
    mutationFn: async (mode: "incremental" | "full") => (await api.post("/dpms/sync-runs", { mode, idempotency_key: `ui-${mode}-${Date.now()}` })).data,
    onSuccess: () => {
      toast.success("Sync started");
      qc.invalidateQueries({ queryKey: ["dpms"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't start the sync")),
  });
  // Everything on every screen may have changed when a run finishes.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) qc.invalidateQueries({ queryKey: ["dpms"] });
    wasRunning.current = running;
  }, [running, qc]);

  const s = st.data;
  const latest = s?.latest;

  return (
    <div className="space-y-6">
      <PageHeader icon={RefreshCw} title="HRMS sync" description="DPMS reads companies, departments, people and their history from HRMS every night at 02:00 Dubai time. Bad rows are set aside with a reason; nothing is deleted.">
        {running ? (
          <span className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> In progress…</span>
        ) : (
          <>
            <Button variant="outline" size="sm" disabled={start.isPending || !s?.configured} onClick={() => start.mutate("incremental")}>
              <Play className="mr-1.5 h-3.5 w-3.5" /> Sync changes
            </Button>
            <Button size="sm" disabled={start.isPending || !s?.configured}
              onClick={() => window.confirm("Read everything from HRMS again? A full run is also how DPMS notices records HRMS no longer has.") && start.mutate("full")}>
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Full sync
            </Button>
          </>
        )}
      </PageHeader>

      {st.isLoading ? <StatGridSkeleton /> : <QueryState query={st} what="the sync status" retry={() => st.refetch()} />}
      {s && !s.configured && (
        <Notice icon={AlertTriangle} title="HRMS isn't linked" tone="warn">
          Set HRMS_API_URL, HRMS_CLIENT_ID and HRMS_INTEGRATION_SECRET on the Root server, then restart it.
        </Notice>
      )}
      {s && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <Stat label="Last successful sync" value={s.lastSuccessAt ? ago(s.lastSuccessAt) : "Never"} hint={s.lastSuccessAt ? when(s.lastSuccessAt) : undefined} tone={s.stale ? "warn" : undefined} />
            <Stat label="New in last run" value={latest?.counts.created ?? 0} />
            <Stat label="Changed in last run" value={latest?.counts.updated ?? 0} />
            <Stat label="Set aside" value={s.open.quarantined} hint="Waiting to be fixed in HRMS" tone={s.open.quarantined ? "warn" : undefined} />
            <Stat label="To review" value={s.open.review} hint="Kept, but worth a look" tone={s.open.review ? "warn" : undefined} />
          </div>

          {latest && (
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
                <CardTitle className="text-base">Last run, checked against HRMS</CardTitle>
                <Badge variant={OUTCOME[latest.outcome].variant}>{OUTCOME[latest.outcome].label}</Badge>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                {latest.outcome === "failed" && latest.message && <p className="text-destructive">{latest.message}</p>}
                {latest.warnings.length > 0 && (
                  <ul className="space-y-1">
                    {latest.warnings.map((w) => (
                      <li key={w} className={cn("flex items-start gap-2", latest.outcome === "failed" && w.includes("didn't finish") ? "text-destructive" : "text-amber-600 dark:text-amber-400")}>
                        {latest.outcome === "failed" && w.includes("didn't finish") ? <XCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
                        {w}
                      </li>
                    ))}
                  </ul>
                )}
                {latest.reconciliation.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b text-left text-xs text-muted-foreground">
                          <th className="py-2 pr-3 font-normal">Company</th>
                          <th className="py-2 pr-3 font-normal">What</th>
                          <th className="py-2 pr-3 text-right font-normal">In HRMS</th>
                          <th className="py-2 pr-3 text-right font-normal">In DPMS</th>
                          <th className="py-2 font-normal">Match</th>
                        </tr>
                      </thead>
                      <tbody>
                        {latest.reconciliation.map((r) => (
                          <tr key={`${r.company}-${r.entity}`} className="border-b last:border-0">
                            <td className="py-2 pr-3">{r.company}</td>
                            <td className="py-2 pr-3 capitalize text-muted-foreground">{r.entity}</td>
                            <td className="py-2 pr-3 text-right tabular-nums">{r.source}</td>
                            <td className="py-2 pr-3 text-right tabular-nums">{r.local}</td>
                            <td className="py-2">
                              {r.ok ? (
                                <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="h-4 w-4" /> Yes</span>
                              ) : (
                                <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400"><AlertTriangle className="h-4 w-4" /> {r.source - r.local > 0 ? `${r.source - r.local} not taken` : `${r.local - r.source} extra`}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
          <CardTitle className="text-base">Rows that need attention</CardTitle>
          <select aria-label="Kind" className={selectClass} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="">All</option>
            <option value="quarantine">Set aside</option>
            <option value="review">To review</option>
          </select>
        </CardHeader>
        <CardContent>
          <QueryState query={items} what="the rows" retry={() => items.refetch()} />
          {items.data && (items.data.items.length === 0 ? (
            <EmptyState title="Nothing waiting">Every row HRMS sent was taken.</EmptyState>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-3 font-normal">Kind</th>
                    <th className="py-2 pr-3 font-normal">Record</th>
                    <th className="py-2 pr-3 font-normal">Problem</th>
                    <th className="py-2 pr-3 text-right font-normal">Runs</th>
                    <th className="py-2 font-normal">Since</th>
                  </tr>
                </thead>
                <tbody>
                  {items.data.items.map((i) => (
                    <tr key={i._id} className="border-b align-top last:border-0">
                      <td className="py-2 pr-3"><Badge variant={i.kind === "quarantine" ? "warning" : "outline"}>{i.kind === "quarantine" ? "Set aside" : "Review"}</Badge></td>
                      <td className="py-2 pr-3"><span className="text-muted-foreground">{ENTITY[i.entity]}</span> <span className="font-mono text-xs">{i.sourceId}</span></td>
                      <td className="py-2 pr-3"><span className="font-medium">{ERROR_LABEL[i.errorCode] ?? i.errorCode}</span><span className="block text-xs text-muted-foreground">{i.message}</span></td>
                      <td className="py-2 pr-3 text-right tabular-nums">{i.retryCount + 1}</td>
                      <td className="py-2 text-muted-foreground">{when(i.firstSeenAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-3 text-xs text-muted-foreground">Fix these in HRMS. The next sync takes a fixed row and clears it from this list.</p>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Recent runs</CardTitle></CardHeader>
        <CardContent>
          <QueryState query={runs} what="the runs" retry={() => runs.refetch()} />
          {runs.data && (runs.data.items.length === 0 ? (
            <EmptyState title="No runs yet">Start one above, or wait for tonight&apos;s.</EmptyState>
          ) : (
            <ul className="divide-y text-sm">
              {runs.data.items.map((r) => (
                <li key={r._id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                  <Badge variant={OUTCOME[r.outcome].variant} className="w-44 justify-center">{OUTCOME[r.outcome].label}</Badge>
                  <span className="flex items-center gap-1.5 text-muted-foreground"><Clock className="h-3.5 w-3.5" /> {when(r.startedAt)}</span>
                  <span className="text-muted-foreground">{r.mode === "full" ? "Full" : "Changes only"} · {r.trigger === "manual" ? r.requestedByEmail || "by hand" : r.trigger === "schedule" ? "nightly" : "on start-up"}</span>
                  <span className={cn("ml-auto tabular-nums text-muted-foreground")}>
                    {r.outcome === "in_progress" ? "…" : `${r.counts.created} new · ${r.counts.updated} changed · ${r.counts.quarantined} set aside${r.counts.review ? ` · ${r.counts.review} to review` : ""}`}
                  </span>
                </li>
              ))}
            </ul>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
