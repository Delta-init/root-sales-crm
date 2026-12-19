"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { GitCompare, Search, Users2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState, PageHeader, QueryState, selectClass } from "@/components/dpms/parts";
import { Pager } from "@/components/dpms/Pager";
import { get } from "@/components/dpms/api";
import { cn } from "@/lib/utils";
import { PARTIAL_LOOK, PERIOD_LABEL, STATUS_LOOK, num, periodText, type Directory, type DirectoryOptions, type DirectoryRow, type ScorecardStatus } from "@/components/dpms/performanceApi";

/*
 * Task 08B: the scoped employee performance directory, for managers and HR. Everything (search, filters, paging,
 * counts) happens on the server, within the reader's scope; a person only partly in scope shows no result. Sorted by
 * name: there are no rankings.
 */
const COVERAGE: Record<string, { label: string; min?: number; max?: number }> = {
  "": { label: "Any coverage" }, low: { label: "Below 50%", max: 49.99 }, mid: { label: "50% to 80%", min: 50, max: 79.99 }, high: { label: "80% or more", min: 80 },
};
const KEYS = ["period", "company", "department", "designation", "status", "grade", "coverage", "search", "page"] as const;

export default function Page() {
  return <Suspense><DirectoryPage /></Suspense>;
}

function StatusChip({ s }: { s: DirectoryRow["status"] }) {
  const l = s === "PARTIAL" ? PARTIAL_LOOK : STATUS_LOOK[s as ScorecardStatus];
  return <Badge variant={l.variant}>{l.short}</Badge>;
}

function DirectoryPage() {
  const router = useRouter();
  const params = useSearchParams();
  const f = Object.fromEntries(KEYS.map((k) => [k, params.get(k) ?? ""])) as Record<(typeof KEYS)[number], string>;
  const set = (patch: Partial<typeof f>) => {
    const next = new URLSearchParams();
    for (const k of KEYS) { const v = k in patch ? patch[k] : k === "page" ? "" : f[k]; if (v) next.set(k, v as string); }
    router.replace(`/dpms/performance${next.toString() ? `?${next}` : ""}`, { scroll: false });
  };
  const [text, setText] = useState(f.search);
  useEffect(() => { const t = setTimeout(() => text !== f.search && set({ search: text }), 350); return () => clearTimeout(t); }); // eslint-disable-line react-hooks/exhaustive-deps

  const opts = useQuery({ queryKey: ["dpms", "perf", "options"], queryFn: () => get<DirectoryOptions>("/performance/options"), retry: false });
  const qs = useMemo(() => {
    const p = new URLSearchParams({ pageSize: "25", page: f.page || "1" });
    if (f.period) { const [type, from, to, mode] = f.period.split("|"); p.set("periodType", type); p.set("periodFrom", from); p.set("periodTo", to); p.set("mode", mode); }
    for (const k of ["company", "department", "designation", "status", "grade", "search"] as const) if (f[k]) p.set(k, f[k]);
    const c = COVERAGE[f.coverage] ?? COVERAGE[""];
    if (c.min !== undefined) p.set("coverageMin", String(c.min));
    if (c.max !== undefined) p.set("coverageMax", String(c.max));
    return p.toString();
  }, [f.page, f.period, f.company, f.department, f.designation, f.status, f.grade, f.search, f.coverage]);
  const q = useQuery({ queryKey: ["dpms", "perf", "directory", qs], queryFn: () => get<Directory>(`/performance/directory?${qs}`), placeholderData: keepPreviousData, retry: false });
  const o = opts.data, d = q.data;
  const [pick, setPick] = useState<string[]>([]);
  const toggle = (id: string) => setPick((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 6 ? p : [...p, id]));
  const filtered = KEYS.some((k) => k !== "page" && k !== "period" && f[k]);

  return (
    <div className="space-y-5">
      <PageHeader icon={Users2} title="People performance" description="Scorecards of the people within your scope, for one assessment period. Sorted by name; nothing here is an approved assessment.">
        {o?.canCompare && pick.length >= 2 && (
          <Button size="sm" onClick={() => router.push(`/dpms/performance/compare?ids=${pick.join(",")}`)}><GitCompare className="mr-1 h-4 w-4" />Compare {pick.length}</Button>
        )}
      </PageHeader>

      <Card>
        <CardContent className="space-y-3 p-4">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Search by name or employee code" className="pl-8" aria-label="Search people" />
          </div>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-7">
            <select aria-label="Assessment period" className={selectClass} value={f.period} onChange={(e) => set({ period: e.target.value })}>
              <option value="">Latest month</option>
              {o?.periods.map((p) => { const v = `${p.type}|${p.from}|${p.to}|${p.mode}`; return <option key={v} value={v}>{periodText(p)} · {PERIOD_LABEL[p.type] ?? p.type}{p.mode === "LIVE" ? " (live)" : ""}</option>; })}
            </select>
            <select aria-label="Company" className={selectClass} value={f.company} onChange={(e) => set({ company: e.target.value })}><option value="">All companies</option>{o?.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            <select aria-label="Department" className={selectClass} value={f.department} onChange={(e) => set({ department: e.target.value })}><option value="">All departments</option>{o?.departments.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            <select aria-label="Designation" className={selectClass} value={f.designation} onChange={(e) => set({ designation: e.target.value })}><option value="">All designations</option>{o?.designations.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            <select aria-label="Calculation status" className={selectClass} value={f.status} onChange={(e) => set({ status: e.target.value })}><option value="">Any status</option>{o?.statuses.map((s) => <option key={s.code} value={s.code}>{s.label}</option>)}</select>
            <select aria-label="Grade" className={selectClass} value={f.grade} onChange={(e) => set({ grade: e.target.value })}><option value="">Any grade</option>{o?.grades.map((g) => <option key={g.code} value={g.code}>{g.code} · {g.label}</option>)}</select>
            <select aria-label="Coverage" className={selectClass} value={f.coverage} onChange={(e) => set({ coverage: e.target.value })}>{Object.entries(COVERAGE).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
          </div>
          {filtered && <Button variant="ghost" size="sm" onClick={() => { setText(""); set({ company: "", department: "", designation: "", status: "", grade: "", coverage: "", search: "" }); }}><X className="mr-1 h-3.5 w-3.5" />Clear filters</Button>}
        </CardContent>
      </Card>

      <QueryState query={q} what="the directory" retry={() => q.refetch()} />
      {d && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {d.period && <span className="font-medium text-foreground">{periodText(d.period)}{d.period.mode === "LIVE" ? " (live)" : ""}</span>}
            <span>· {d.total.toLocaleString()} {d.total === 1 ? "person" : "people"}</span>
            {Object.entries(d.byStatus).map(([k, n]) => <span key={k}>· {n} {k === "PARTIAL" ? PARTIAL_LOOK.short.toLowerCase() : STATUS_LOOK[k as ScorecardStatus]?.short.toLowerCase()}</span>)}
          </div>
          {!d.items.length ? <EmptyState title="Nobody matches">{d.note ?? "Try another period or fewer filters."}</EmptyState> : (
            <>
              {/* Wider screens: a table */}
              <Card className="hidden md:block">
                <table className="w-full text-sm" data-testid="directory-table">
                  <thead className="border-b border-border text-left text-xs text-muted-foreground">
                    <tr>{o?.canCompare && <th className="w-10 px-3 py-2"><span className="sr-only">Compare</span></th>}<th className="px-3 py-2 font-normal">Employee</th><th className="px-3 py-2 font-normal">Department · designation</th><th className="px-3 py-2 font-normal">Status</th><th className="px-3 py-2 text-right font-normal">Score</th><th className="px-3 py-2 font-normal">Grade</th><th className="px-3 py-2 text-right font-normal">Weight with data</th></tr>
                  </thead>
                  <tbody>
                    {d.items.map((r) => (
                      <tr key={r.resultId} className="border-b border-border/60 last:border-0 hover:bg-muted/30">
                        {o?.canCompare && <td className="px-3 py-2"><input type="checkbox" aria-label={`Compare ${r.employee.name}`} disabled={r.status === "PARTIAL" || !r.score} checked={pick.includes(r.resultId)} onChange={() => toggle(r.resultId)} /></td>}
                        <td className="px-3 py-2"><Link href={`/dpms/performance/results/${r.resultId}`} className="font-medium text-foreground hover:text-primary hover:underline">{r.employee.name}</Link><p className="text-xs text-muted-foreground">{r.employee.code}</p></td>
                        <td className="px-3 py-2 text-muted-foreground">{[r.org.departmentName, r.org.designationName].filter(Boolean).join(" · ") || "—"}<p className="text-xs">{r.org.companyName}</p></td>
                        <td className="px-3 py-2"><StatusChip s={r.status} /></td>
                        <td className="px-3 py-2 text-right tabular-nums">{r.score ? `${num(r.score.value)}` : "—"}</td>
                        <td className="px-3 py-2">{r.grade ? `${r.grade.code} · ${r.grade.label}` : "—"}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{r.coverage !== null ? `${num(r.coverage)}%` : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
              {/* Phones: cards */}
              <div className="space-y-2 md:hidden">
                {d.items.map((r) => (
                  <Link key={r.resultId} href={`/dpms/performance/results/${r.resultId}`} className="block" data-testid="directory-card">
                    <Card><CardContent className="space-y-1.5 p-4">
                      <div className="flex items-start justify-between gap-2"><div><p className="font-medium text-foreground">{r.employee.name}</p><p className="text-xs text-muted-foreground">{r.employee.code} · {[r.org.departmentName, r.org.designationName].filter(Boolean).join(" · ")}</p></div><StatusChip s={r.status} /></div>
                      <p className={cn("text-sm tabular-nums", r.score ? "text-foreground" : "text-muted-foreground")}>{r.score ? `${num(r.score.value)} / ${r.score.max}` : "No score shown"}{r.grade ? ` · ${r.grade.label}` : ""}{r.coverage !== null ? ` · ${num(r.coverage)}% with data` : ""}</p>
                    </CardContent></Card>
                  </Link>
                ))}
              </div>
              <Pager data={d} onPage={(n) => set({ page: String(n) })} />
            </>
          )}
          <p className="text-xs text-muted-foreground">{d.note}</p>
        </>
      )}
    </div>
  );
}
