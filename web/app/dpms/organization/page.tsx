"use client";

import { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Building2, ChevronRight, Users } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAsOf } from "@/components/dpms/DpmsShell";
import { AsOfPicker, EmptyState, FreshnessBanner, HistoricalBanner, PageHeader, QueryState, selectClass } from "@/components/dpms/parts";
import { get, TYPE_LABEL, type StructureNode } from "@/components/dpms/api";
import { cn } from "@/lib/utils";

export default function OrganizationPage() {
  return (
    <Suspense fallback={null}>
      <Organization />
    </Suspense>
  );
}

/** Which Employees filter shows a unit's people. */
const peopleLink = (n: StructureNode) =>
  n.type === "COMPANY" ? `/dpms/employees?company=${n.id}` : n.type === "TEAM" ? `/dpms/employees?team=${n.id}` : n.type === "GROUP" ? "/dpms/employees" : `/dpms/employees?department=${n.id}`;

function Organization() {
  const { param } = useAsOf();
  const router = useRouter();
  const params = useSearchParams();
  const company = params.get("company") ?? "";
  const [status, setStatus] = useState("all");
  const [closed, setClosed] = useState<Set<string>>(new Set());

  const companies = useQuery({
    queryKey: ["dpms", "organizations", param, "", "all"],
    queryFn: () => get<{ items: StructureNode[] }>("/organizations", { as_of: param }),
  });
  const q = useQuery({
    queryKey: ["dpms", "organizations", param, company, status],
    queryFn: () => get<{ items: StructureNode[]; assumedBefore: string | null }>("/organizations", { as_of: param, company, status }),
  });

  const children = useMemo(() => {
    const map = new Map<string | null, StructureNode[]>();
    for (const n of q.data?.items ?? []) map.set(n.parentId, [...(map.get(n.parentId) ?? []), n]);
    return map;
  }, [q.data]);
  // The top of what the user may see: the Group for group-wide access, else their company, department or team.
  const ids = new Set((q.data?.items ?? []).map((n) => n.id));
  const roots = (q.data?.items ?? []).filter((n) => !n.parentId || !ids.has(n.parentId));
  const companyOptions = (companies.data?.items ?? []).filter((n) => n.type === "COMPANY");

  const toggle = (id: string) =>
    setClosed((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const rows: { node: StructureNode; depth: number }[] = [];
  const walk = (n: StructureNode, depth: number) => {
    rows.push({ node: n, depth });
    if (closed.has(n.id)) return;
    for (const c of children.get(n.id) ?? []) walk(c, depth + 1);
  };
  roots.forEach((r) => walk(r, 0));

  return (
    <div className="space-y-6">
      <PageHeader icon={Building2} title="Organization" description="Group, companies, departments and teams, as HRMS had them on the day you pick. People are counted once each, under every unit above them.">
        <AsOfPicker />
      </PageHeader>
      <HistoricalBanner />
      <FreshnessBanner assumedBefore={q.data?.assumedBefore} />

      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Company"
          className={selectClass}
          value={company}
          onChange={(e) => router.replace(e.target.value ? `/dpms/organization?company=${e.target.value}` : "/dpms/organization")}
        >
          <option value="">All companies</option>
          {companyOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select aria-label="Status" className={selectClass} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">Active and inactive units</option>
          <option value="active">Active units</option>
          <option value="inactive">Inactive units</option>
        </select>
        {closed.size > 0 && <Button variant="ghost" size="sm" onClick={() => setClosed(new Set())}>Expand all</Button>}
      </div>

      <QueryState query={q} what="the organization" retry={() => q.refetch()} />
      {q.data && (rows.length === 0 ? (
        <EmptyState title="Nothing here yet">The structure appears after the first sync from HRMS.</EmptyState>
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2.5 font-normal">Unit</th>
                    <th className="px-3 py-2.5 font-normal">Type</th>
                    <th className="px-3 py-2.5 font-normal">HRMS ID</th>
                    <th className="px-3 py-2.5 text-right font-normal">Departments</th>
                    <th className="px-3 py-2.5 text-right font-normal">Teams</th>
                    <th className="px-3 py-2.5 text-right font-normal">People</th>
                    <th className="px-3 py-2.5 text-right font-normal" title="Status today">Still employed</th>
                    <th className="px-4 py-2.5" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ node: n, depth }) => {
                    const kids = children.get(n.id)?.length ?? 0;
                    return (
                      <tr key={n.id} className={cn("border-b last:border-0", n.type === "GROUP" && "bg-muted/30", n.type === "COMPANY" && "bg-muted/10")}>
                        <td className="px-4 py-2">
                          <div className="flex items-center gap-1.5" style={{ paddingLeft: depth * 20 }}>
                            {kids ? (
                              <button
                                type="button"
                                onClick={() => toggle(n.id)}
                                aria-label={closed.has(n.id) ? `Show what is under ${n.name}` : `Hide what is under ${n.name}`}
                                aria-expanded={!closed.has(n.id)}
                                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                              >
                                <ChevronRight className={cn("h-4 w-4 transition-transform", !closed.has(n.id) && "rotate-90")} />
                              </button>
                            ) : (
                              <span className="w-5" />
                            )}
                            <span className={cn(n.type === "GROUP" || n.type === "COMPANY" ? "font-semibold" : "font-medium", n.status === "inactive" && "text-muted-foreground")}>
                              {n.name}
                            </span>
                            {n.code && n.type !== "GROUP" && <span className="text-xs text-muted-foreground">{n.code}</span>}
                            {n.status === "inactive" && <Badge variant="secondary">Inactive</Badge>}
                            {n.missing && <Badge variant="warning">Not in HRMS</Badge>}
                            {n.assumed && <Badge variant="outline" title="Before DPMS recorded the structure, shown where it was first recorded">Assumed</Badge>}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">{TYPE_LABEL[n.type]}</td>
                        <td className="max-w-[11rem] px-3 py-2">
                          {n.hrmsIdKind === "dpms" ? (
                            <span className="text-xs text-muted-foreground">DPMS only</span>
                          ) : (
                            <span
                              className="block truncate font-mono text-[11px] text-muted-foreground"
                              title={n.hrmsIdKind === "derived" ? `HRMS has no team records. Identified by its department's HRMS ID and the team name: ${n.hrmsId}` : n.hrmsId}
                            >
                              {n.hrmsIdKind === "derived" ? "derived · " : ""}{n.hrmsId}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{n.type === "GROUP" || n.type === "COMPANY" ? n.counts.departments : ""}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{n.type === "TEAM" ? "" : n.counts.teams}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{n.counts.employees}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{n.counts.active}</td>
                        <td className="px-4 py-2 text-right">
                          {n.counts.employees > 0 && (
                            <Link href={peopleLink(n)} className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-primary hover:underline">
                              <Users className="h-3 w-3" /> People
                            </Link>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
