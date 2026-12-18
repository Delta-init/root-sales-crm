"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Search, Users, X } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAsOf } from "@/components/dpms/DpmsShell";
import { AsOfPicker, EmptyState, FreshnessBanner, HistoricalBanner, PageHeader, QueryState, selectClass } from "@/components/dpms/parts";
import { get, STATUS_LABEL, type EmployeeRow, type Facets, type Page } from "@/components/dpms/api";

export default function EmployeesPage() {
  return (
    <Suspense fallback={null}>
      <Employees />
    </Suspense>
  );
}

const PAGE = 50;
const KEYS = ["company", "department", "team", "designation", "status", "q"] as const;
type Key = (typeof KEYS)[number];

function Employees() {
  const { param, asOf, today } = useAsOf();
  const past = asOf !== today;
  const router = useRouter();
  const params = useSearchParams();
  // The filters live in the address, so a drill-down from Organization lands filtered and a link can be shared.
  const f = Object.fromEntries(KEYS.map((k) => [k, params.get(k) ?? ""])) as Record<Key, string>;
  // On a past day, everybody who had a role then is shown by default: who has left *since* is today's status.
  const status = f.status || (past ? "all" : "current");
  const [text, setText] = useState(f.q);
  const [offset, setOffset] = useState(0);
  useEffect(() => setText(f.q), [f.q]);
  useEffect(() => setOffset(0), [param, f.company, f.department, f.team, f.designation, status, f.q]);

  const set = (changes: Partial<Record<Key, string>>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    // A narrower pick that no longer sits inside the wider one is dropped.
    if ("company" in changes) { next.delete("department"); next.delete("team"); }
    if ("department" in changes) next.delete("team");
    router.replace(`/dpms/employees${next.toString() ? `?${next}` : ""}`);
  };

  const facets = useQuery({ queryKey: ["dpms", "facets", param], queryFn: () => get<Facets>("/facets", { as_of: param }) });
  const q = useQuery({
    queryKey: ["dpms", "employees", param, f.company, f.department, f.team, f.designation, status, f.q, offset],
    queryFn: () => get<Page<EmployeeRow>>("/employees", {
      as_of: param, company: f.company, department: f.department, team: f.team, designation: f.designation, status, q: f.q,
      cursor: offset ? String(offset) : undefined, limit: String(PAGE),
    }),
    placeholderData: keepPreviousData,
  });

  const fx = facets.data;
  const departments = (fx?.departments ?? []).filter((d) => !f.company || d.companyId === f.company);
  const teams = (fx?.teams ?? []).filter((t) => (!f.company || t.companyId === f.company) && (!f.department || t.departmentId === f.department));
  const companyName = (id: string | null) => fx?.companies.find((c) => c.id === id)?.name;
  const filtered = KEYS.some((k) => k !== "status" && f[k]) || status !== (past ? "all" : "current");
  const total = q.data?.total ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader icon={Users} title="Employees" description="Everyone HRMS has that your DPMS access covers, with where each person sat on the day you pick. Open somebody to see every move they made.">
        <AsOfPicker />
      </PageHeader>
      <HistoricalBanner />
      <FreshnessBanner />

      <div className="flex flex-wrap items-center gap-2">
        <form className="relative" onSubmit={(e) => { e.preventDefault(); set({ q: text.trim() }); }}>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text.trim() !== f.q && set({ q: text.trim() })} placeholder="Name, code or role" className="h-9 w-52 pl-8" aria-label="Search" />
        </form>
        <select aria-label="Company" className={selectClass} value={f.company} onChange={(e) => set({ company: e.target.value })}>
          <option value="">All companies</option>
          {fx?.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select aria-label="Department" className={selectClass} value={f.department} onChange={(e) => set({ department: e.target.value })}>
          <option value="">All departments</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}{!f.company && fx && fx.companies.length > 1 ? ` · ${d.companyName ?? companyName(d.companyId) ?? ""}` : ""}</option>)}
        </select>
        <select aria-label="Team" className={selectClass} value={f.team} onChange={(e) => set({ team: e.target.value })} disabled={!teams.length}>
          <option value="">{teams.length ? "All teams" : "No teams"}</option>
          {teams.map((t) => <option key={t.id} value={t.id}>{t.name} · {t.departmentName ?? t.companyName ?? ""}</option>)}
        </select>
        <select aria-label="Designation" className={selectClass} value={f.designation} onChange={(e) => set({ designation: e.target.value })}>
          <option value="">All designations</option>
          {fx?.designations.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <select aria-label="Status" className={selectClass} value={status} onChange={(e) => set({ status: e.target.value === (past ? "all" : "current") ? "" : e.target.value })}>
          <option value="current">Employed today</option>
          <option value="left">Left (status today)</option>
          <option value="all">{past ? "Everyone with a role that day" : "Everyone"}</option>
        </select>
        {filtered && (
          <Button variant="ghost" size="sm" onClick={() => router.replace("/dpms/employees")}>
            <X className="mr-1 h-3.5 w-3.5" /> Clear
          </Button>
        )}
        <span className="ml-auto text-sm text-muted-foreground">{q.data ? `${total} ${total === 1 ? "person" : "people"}` : ""}</span>
      </div>
      <p className="-mt-3 text-xs text-muted-foreground">Cadre isn&apos;t in HRMS yet, so there is no cadre filter until HR names a source for it.</p>

      <QueryState query={q} what="employees" retry={() => q.refetch()} />
      {q.data && (q.data.items.length === 0 ? (
        <EmptyState title={filtered ? "No one matches these filters" : "No employees yet"}>
          {filtered ? "Clear a filter, or pick another day." : "People appear after the first sync from HRMS."}
        </EmptyState>
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2.5 font-normal">Name</th>
                    <th className="px-3 py-2.5 font-normal">Company</th>
                    <th className="px-3 py-2.5 font-normal">Department</th>
                    <th className="px-3 py-2.5 font-normal">Team</th>
                    <th className="px-3 py-2.5 font-normal">Designation</th>
                    <th className="px-3 py-2.5 font-normal">Manager</th>
                    <th className="px-4 py-2.5 font-normal">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.items.map((e) => (
                    <tr key={e.id} className="cursor-pointer border-b transition-colors last:border-0 hover:bg-muted/40" onClick={() => router.push(`/dpms/employees/${e.id}`)}>
                      <td className="px-4 py-2.5">
                        <Link href={`/dpms/employees/${e.id}`} className="font-medium hover:text-primary" onClick={(ev) => ev.stopPropagation()}>{e.name}</Link>
                        <span className="ml-2 text-xs text-muted-foreground">{e.employeeCode}</span>
                      </td>
                      <td className="px-3 py-2.5 text-muted-foreground">{e.company?.name ?? "—"}</td>
                      {e.assigned ? (
                        <>
                          <td className="px-3 py-2.5">{e.department?.name ?? "—"}</td>
                          <td className="px-3 py-2.5 text-muted-foreground">{e.team?.name ?? "—"}</td>
                          <td className="px-3 py-2.5">{e.designation ?? "—"}</td>
                          <td className="px-3 py-2.5 text-muted-foreground">{e.manager?.name ?? "—"}</td>
                        </>
                      ) : (
                        <td colSpan={4} className="px-3 py-2.5 text-xs text-muted-foreground">No record for this day</td>
                      )}
                      <td className="px-4 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          <Badge variant={e.left ? "secondary" : e.status === "active" ? "success" : "outline"}>{STATUS_LABEL[e.status] ?? e.status}</Badge>
                          {e.missing && <Badge variant="warning">Not in HRMS</Badge>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      ))}
      {q.data && total > PAGE && (
        <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
          {offset + 1}–{Math.min(offset + PAGE, total)} of {total}
          <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
          <Button variant="outline" size="sm" disabled={!q.data.cursor} onClick={() => setOffset(offset + PAGE)}>Next</Button>
        </div>
      )}
    </div>
  );
}
