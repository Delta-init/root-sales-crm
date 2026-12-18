"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, LayoutDashboard, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useAsOf } from "@/components/dpms/DpmsShell";
import { AsOfPicker, EmptyState, FreshnessBanner, HistoricalBanner, PageHeader, QueryState, Stat, StatGridSkeleton, useSyncStatus } from "@/components/dpms/parts";
import { ago, day, get, OUTCOME, when, type Overview } from "@/components/dpms/api";

const LEVELS = [
  ["GROUP", "Group"], ["COMPANY", "Company"], ["DEPARTMENT", "Department"], ["TEAM", "Team"], ["EMPLOYEE", "Employee"],
] as const;

export default function DpmsOverviewPage() {
  const { param, asOf, today } = useAsOf();
  const past = asOf !== today;
  const onDay = past ? `on ${day(`${asOf}T12:00:00Z`)}` : "today";
  const q = useQuery({ queryKey: ["dpms", "overview", param], queryFn: () => get<Overview>("/overview", { as_of: param }) });
  const sync = useSyncStatus();
  const o = q.data;

  return (
    <div className="space-y-6">
      <PageHeader icon={LayoutDashboard} title="Overview" description={o?.scope === "PARTIAL" ? "The part of the organization your DPMS access covers, as HRMS has it, on the day you pick." : "The whole group as HRMS has it: companies, departments, teams and people, on the day you pick."}>
        <AsOfPicker />
      </PageHeader>
      <HistoricalBanner />
      {o?.scope === "PARTIAL" && (
        <div className="rounded-md border px-3 py-2 text-sm text-muted-foreground">
          Showing only what your DPMS access covers. Units and people outside it aren&apos;t counted.
        </div>
      )}
      <FreshnessBanner assumedBefore={o?.assumedBefore} />
      {q.isLoading ? <StatGridSkeleton /> : <QueryState query={q} what="the overview" retry={() => q.refetch()} />}

      {o && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <Stat label={`Companies ${onDay}`} value={o.totals.companies} />
            <Stat label={`Departments ${onDay}`} value={o.totals.departments} />
            <Stat label={`Teams ${onDay}`} value={o.totals.teams} />
            <Stat label={`People ${onDay}`} value={o.totals.employees} hint="With a role on that day, counted once each" />
            <Stat label="Of them, still employed" value={o.totals.active} hint={o.totals.employees - o.totals.active ? `${o.totals.employees - o.totals.active} ${o.totals.employees - o.totals.active === 1 ? "has" : "have"} left since (status today)` : "Status today"} />
          </div>
          {(o.totals.unassigned > 0 || o.totals.missing > 0) && (
            <div className="flex flex-wrap gap-2 text-sm">
              {o.totals.unassigned > 0 && <Badge variant="warning">{o.totals.unassigned} with no department or role on this day</Badge>}
              {o.totals.missing > 0 && <Badge variant="warning">{o.totals.missing} no longer returned by HRMS</Badge>}
            </div>
          )}

          <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Companies</CardTitle></CardHeader>
              <CardContent>
                {o.companies.length === 0 ? (
                  o.scope === "PARTIAL"
                    ? <EmptyState title="No whole company in your access">You see part of a company. Open Organization or Employees for what you cover.</EmptyState>
                    : <EmptyState title="No companies yet">They appear after the first sync from HRMS.</EmptyState>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b text-left text-xs text-muted-foreground">
                          <th className="py-2 pr-3 font-normal">Company</th>
                          <th className="py-2 pr-3 text-right font-normal">Departments</th>
                          <th className="py-2 pr-3 text-right font-normal">Teams</th>
                          <th className="py-2 pr-3 text-right font-normal">People</th>
                          <th className="py-2 pr-3 text-right font-normal" title="Status today">Still employed</th>
                          <th className="py-2" />
                        </tr>
                      </thead>
                      <tbody>
                        {o.companies.map((c) => (
                          <tr key={c.id} className="border-b last:border-0">
                            <td className="py-2.5 pr-3">
                              <span className="font-medium">{c.name}</span>
                              {c.status === "inactive" && <Badge variant="secondary" className="ml-2">Inactive</Badge>}
                              {c.missing && <Badge variant="warning" className="ml-2">Not in HRMS</Badge>}
                            </td>
                            <td className="py-2.5 pr-3 text-right tabular-nums">{c.counts.departments}</td>
                            <td className="py-2.5 pr-3 text-right tabular-nums">{c.counts.teams}</td>
                            <td className="py-2.5 pr-3 text-right tabular-nums">{c.counts.employees}</td>
                            <td className="py-2.5 pr-3 text-right tabular-nums">{c.counts.active}</td>
                            <td className="py-2.5 text-right">
                              <Link href={`/dpms/organization?company=${c.id}`} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                                Open <ArrowRight className="h-3 w-3" />
                              </Link>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>

            <div className="space-y-6">
              {sync.allowed && <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">HRMS sync</CardTitle></CardHeader>
                <CardContent className="space-y-2 text-sm">
                  {sync.data?.running ? (
                    <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> In progress…</p>
                  ) : sync.data?.latest ? (
                    <p className="flex flex-wrap items-center gap-2">
                      <Badge variant={OUTCOME[sync.data.latest.outcome].variant}>{OUTCOME[sync.data.latest.outcome].label}</Badge>
                      <span className="text-muted-foreground">{ago(sync.data.latest.startedAt)}</span>
                    </p>
                  ) : (
                    <p className="text-muted-foreground">No sync has run yet.</p>
                  )}
                  {sync.data?.lastSuccessAt && <p className="text-muted-foreground">Last success {when(sync.data.lastSuccessAt)}</p>}
                  {sync.data && (sync.data.open.quarantined > 0 || sync.data.open.review > 0) && (
                    <p className="text-muted-foreground">{sync.data.open.quarantined} rows set aside · {sync.data.open.review} to review</p>
                  )}
                  <Link href="/dpms/sync" className="inline-flex items-center gap-1 pt-1 text-xs text-primary hover:underline">Open HRMS sync <ArrowRight className="h-3 w-3" /></Link>
                </CardContent>
              </Card>}
              {o.scope !== "PARTIAL" && <Card>
                <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
                  <CardTitle className="text-base">Assessment eligibility</CardTitle>
                  <Badge variant="outline">Today</Badge>
                </CardHeader>
                <CardContent>
                  <ul className="space-y-1.5 text-sm">
                    {LEVELS.map(([key, label]) => (
                      <li key={key} className="flex justify-between">
                        <span className="text-muted-foreground">{label}</span>
                        <span className="tabular-nums">{o.subjects[key] ?? 0}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-3 text-xs text-muted-foreground">
                    Who and what can be given a scorecard <b>now</b>: active units and people still employed, from HRMS, with nothing hardcoded.
                    {past && " This doesn't change with the day picked above; the counts on the left do."}
                  </p>
                </CardContent>
              </Card>}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
