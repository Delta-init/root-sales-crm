"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, CircleDot, UserRound } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader, QueryState } from "@/components/dpms/parts";
import { AuditList } from "@/components/dpms/AuditList";
import { day, get, STATUS_LABEL, type EmployeeDetail } from "@/components/dpms/api";
import { cn } from "@/lib/utils";

export default function EmployeePage() {
  const { id } = useParams<{ id: string }>();
  const q = useQuery({ queryKey: ["dpms", "employee", id], queryFn: () => get<EmployeeDetail>(`/employees/${id}`) });
  const d = q.data;
  const live = d?.assignments.filter((a) => !a.superseded) ?? [];
  const replaced = d?.assignments.filter((a) => a.superseded) ?? [];

  return (
    <div className="space-y-6">
      <Link href="/dpms/employees" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Employees
      </Link>
      <QueryState query={q} what="this person" retry={() => q.refetch()} />
      {d && (
        <>
          <PageHeader icon={UserRound} title={d.employee.name} description={`${d.employee.employeeCode} · ${d.employee.company ?? "No company"} · HRMS ID ${d.employee.hrmsId}`}>
            <Badge variant={d.employee.left ? "secondary" : d.employee.status === "active" ? "success" : "outline"}>{STATUS_LABEL[d.employee.status] ?? d.employee.status}</Badge>
            {d.employee.missingSince && <Badge variant="warning">Not in HRMS since {day(d.employee.missingSince)}</Badge>}
          </PageHeader>

          <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            {[
              ["Joined (HRMS)", day(d.employee.joiningDate)],
              ["Record starts", day(d.employee.coverageFrom)],
              ["First synced", day(d.employee.firstSeenAt)],
              ["Last seen in HRMS", day(d.employee.lastSeenAt)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg bg-muted/50 px-3 py-2.5">
                <p className="text-xs text-muted-foreground">{k}</p>
                <p className="mt-0.5 font-medium">{v}</p>
              </div>
            ))}
          </div>
          {d.employee.coverageFrom && d.employee.joiningDate && d.employee.coverageFrom > d.employee.joiningDate && (
            <p className="-mt-3 text-xs text-muted-foreground">
              HRMS has no history for this person before {day(d.employee.coverageFrom)}, so DPMS shows nothing earlier rather than guess.
            </p>
          )}

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Assignment history</CardTitle></CardHeader>
            <CardContent>
              {live.length === 0 ? (
                <p className="text-sm text-muted-foreground">No department, designation or manager on record yet.</p>
              ) : (
                <ol className="space-y-4">
                  {[...live].reverse().map((a, i) => (
                    <li key={a.id} className="flex gap-3">
                      <CircleDot className={cn("mt-0.5 h-4 w-4 shrink-0", i === 0 && !a.validTo ? "text-primary" : "text-muted-foreground/50")} />
                      <div className="min-w-0 text-sm">
                        <p className="font-medium">
                          {[a.designation, a.department, a.team].filter(Boolean).join(" · ") || "No details"}
                        </p>
                        <p className="text-muted-foreground">
                          {day(a.validFrom)} – {a.validTo ? day(a.validTo) : "now"}
                          {a.manager && ` · reports to ${a.manager}`}
                          {a.company && ` · ${a.company}`}
                          {!a.team && " · no team"}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
              {(d.hiddenPeriods ?? 0) > 0 && (
                <p className="mt-4 text-xs text-muted-foreground">
                  {d.hiddenPeriods} other {d.hiddenPeriods === 1 ? "period is" : "periods are"} outside your access and not shown.
                </p>
              )}
              {replaced.length > 0 && (
                <details className="mt-5 text-sm">
                  <summary className="cursor-pointer text-muted-foreground">{replaced.length} earlier version{replaced.length === 1 ? "" : "s"}, replaced when HRMS corrected its history</summary>
                  <ul className="mt-2 space-y-1 text-muted-foreground">
                    {replaced.map((a) => (
                      <li key={a.id}>{day(a.validFrom)} – {a.validTo ? day(a.validTo) : "now"}: {[a.designation, a.department, a.team].filter(Boolean).join(" · ")} (recorded {day(a.recordedAt)})</li>
                    ))}
                  </ul>
                </details>
              )}
            </CardContent>
          </Card>

          {d.auditShown !== false && <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Changes recorded</CardTitle></CardHeader>
            <CardContent>
              {d.audit.length ? <AuditList items={d.audit} compact /> : <p className="text-sm text-muted-foreground">Nothing has changed since this person was first synced.</p>}
            </CardContent>
          </Card>}
        </>
      )}
    </div>
  );
}
