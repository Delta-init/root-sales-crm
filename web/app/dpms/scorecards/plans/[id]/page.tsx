"use client";

import { useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Camera, UserRound } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice, PageHeader, QueryState } from "@/components/dpms/parts";
import { dubaiToday, get, when, type Me } from "@/components/dpms/api";
import { Field, post } from "@/components/dpms/dataParts";
import { STATE_LABEL, STATE_VARIANT, targetText, useScWrite, type EmployeePlan } from "@/components/dpms/scorecardApi";

/*
 * One person's resolved KPI plan for a period (Task 06): which template applies on which days and why, the rules
 * that lost on precedence, every target and weight with where it came from (KPI, template, inherited override,
 * individual override, final), and the frozen plans with their reproduction check. No scores.
 */
const monthOf = (d: string) => ({ from: `${d.slice(0, 7)}-01`, to: new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).toISOString().slice(0, 10) });
const src: Record<string, string> = { KPI: "KPI", TEMPLATE: "template", OVERRIDE_COMPANY: "company override", OVERRIDE_DEPARTMENT: "department override", OVERRIDE_TEAM: "team override", OVERRIDE_EMPLOYEE: "individual override" };

export default function EmployeePlanPage() {
  const { id } = useParams<{ id: string }>();
  const sp = useSearchParams();
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  const perms = new Set(me.data?.permissions ?? []);
  const [period, setPeriod] = useState(sp.get("from") && sp.get("to") ? { from: sp.get("from")!, to: sp.get("to")! } : monthOf(dubaiToday()));
  const q = useQuery({ queryKey: ["dpms", "sc", "plan", id, period], queryFn: () => get<EmployeePlan>(`/scorecards/plans/employees/${id}`, period) });
  const [reason, setReason] = useState("");
  const freeze = useScWrite((supersede: boolean) => post("/scorecards/snapshots", { employee: id, ...period, reason, supersede }), "Plan frozen", () => q.refetch());
  const [repro, setRepro] = useState<Record<string, { reproduces: boolean; differences: string[]; wouldDifferToday: boolean; todayDifferences: string[] }>>({});
  const check = useScWrite(async (sid: string) => { const r = await post(`/scorecards/snapshots/${sid}/reproduce`); setRepro((x) => ({ ...x, [sid]: r.data })); return r; }, "Reproduced from the records as they were known");
  const p = q.data?.plan;
  return (
    <div className="space-y-6">
      <PageHeader icon={UserRound} title={p ? `${p.subjectLabel}'s KPI plan` : "KPI plan"} description={p ? `${p.employeeCode ?? ""} · ${period.from} to ${period.to} · plan hash ${p.hash.slice(0, 12)}…` : ""}>
        {p && <Badge variant={STATE_VARIANT[p.state]}>{STATE_LABEL[p.state]}</Badge>}
      </PageHeader>
      <div className="flex items-end gap-2">
        <Field label="From"><Input type="date" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} /></Field>
        <Field label="To"><Input type="date" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} /></Field>
      </div>
      <QueryState query={q} what="the plan" retry={() => q.refetch()} />
      {p && (p.reasons.length > 0 || p.lifecycle.flags.length > 0) && (
        <Notice icon={UserRound} title="From HRMS history" tone={p.state === "BLOCKED" ? "bad" : p.state === "PROVISIONAL" ? "warn" : undefined}>
          Joined {p.lifecycle.joiningDate ?? "unknown"} · status {p.lifecycle.employmentStatus ?? "unknown"} · organization records from {p.lifecycle.coverageFrom ?? "unknown"}. {[...p.reasons, ...p.lifecycle.flags].join(" · ")}
        </Notice>
      )}
      {!!p?.redactedSegments && <Notice icon={UserRound} title="Part of this period is outside your scope">This person spent {p.redactedSegments} part(s) of the period in a company or department you don&apos;t cover. Those days are hidden; who covered them then sees them.</Notice>}
      {p?.segments.map((s, i) => (
        <Card key={i}>
          <CardHeader className="pb-2"><CardTitle className="flex flex-wrap items-center gap-2 text-base">{s.from} to {s.to} <span className="text-xs font-normal text-muted-foreground">{s.days} days{s.share && ` · share ${s.share}`}{s.belowMinimumDays && " · below the template's minimum days"} · policy {s.policyKey ?? "—"}</span><Badge variant={STATE_VARIANT[s.state]}>{STATE_LABEL[s.state]}</Badge></CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            {s.org && <p className="text-xs text-muted-foreground">Designation {s.org.designationCode ?? "none"}{s.org.team && ` · team ${s.org.teamDerived ? "(derived from HRMS names, DEP-02)" : ""}`}</p>}
            {s.reasons.length > 0 && <p className="text-xs text-amber-400">{s.reasons.join(" · ")}</p>}
            {s.candidates.length > 1 && s.state === "CONFLICT" && <p className="text-xs text-destructive">Conflicting rules at {s.candidates[0].level.toLowerCase()} level: {s.candidates.map((c) => `${c.templateCode} (${c.ruleVersionId})`).join(" vs ")}. Neither applies until one is ended.</p>}
            {s.shadowed.length > 0 && <p className="text-xs text-muted-foreground">Outranked: {s.shadowed.map((x) => `${x.templateCode} by ${x.level.toLowerCase()} (${x.ruleVersionId})`).join(", ")}</p>}
            {s.plans.map((pl) => (
              <div key={pl.ruleVersionId} className="rounded-md border p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2"><span className="font-mono text-xs">{pl.templateVersionId ?? pl.templateCode}</span><span>{pl.templateName}</span><Badge variant="secondary">{pl.role.toLowerCase()} · {pl.allocationPercent}%</Badge><Badge variant={STATE_VARIANT[pl.state]}>{STATE_LABEL[pl.state]}</Badge><span className="text-xs text-muted-foreground">rule {pl.ruleVersionId}</span></div>
                {pl.reasons.length > 0 && <p className="mb-2 text-xs text-amber-400">{pl.reasons.join(" · ")}</p>}
                <div className="overflow-x-auto"><table className="w-full text-xs">
                  <thead><tr className="border-b text-left text-muted-foreground"><th className="py-1 font-normal">KPI (pinned version)</th><th className="py-1 font-normal">Category</th><th className="py-1 font-normal">Weight: template → final</th><th className="py-1 font-normal">KPI target</th><th className="py-1 font-normal">Template</th><th className="py-1 font-normal">Inherited</th><th className="py-1 font-normal">Individual</th><th className="py-1 font-normal">Final</th></tr></thead>
                  <tbody>{pl.items.map((it) => (
                    <tr key={it.kpi} className="border-b align-top last:border-0">
                      <td className="py-1"><span className="font-mono">{it.kpiVersionId}</span><div className="text-muted-foreground">{it.name}{it.mandatory ? " · mandatory" : ""}</div></td>
                      <td className="py-1">{it.category}</td>
                      <td className="py-1">{it.weight.template}{it.weight.final !== it.weight.template && <> → <b>{it.weight.final}</b></>}<div className="text-muted-foreground">{src[it.weight.source] ?? it.weight.source}</div></td>
                      <td className="py-1">{targetText(it.target.kpiDefault)}</td>
                      <td className="py-1">{it.target.template ? targetText(it.target.template) : "—"}</td>
                      <td className="py-1">{it.target.inherited ? targetText(it.target.inherited) : "—"}</td>
                      <td className="py-1">{it.target.override ? targetText(it.target.override) : "—"}</td>
                      <td className="py-1"><b>{targetText(it.target.final)}</b><div className="text-muted-foreground">{src[it.target.source] ?? it.target.source}</div>{it.target.problems.map((x, j) => <div key={j} className="text-destructive">{x}</div>)}</td>
                    </tr>))}</tbody>
                </table></div>
              </div>
            ))}
          </CardContent>
        </Card>
      ))}
      {q.data && (
        <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><Camera className="h-4 w-4" />Frozen plans</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p className="text-xs text-muted-foreground">A frozen plan cites every version it came from. It never changes and is never replaced silently: re-freezing supersedes it explicitly, and for a period that has ended needs a verified historical-change approval.</p>
            {q.data.snapshots.items.map((s) => (
              <div key={s.snapshotId} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-0">
                <div><span className="font-mono text-xs">{s.snapshotId}</span> {s.periodFrom?.slice?.(0, 10)} <Badge variant={s.current ? "success" : "secondary"}>{s.current ? "current" : `superseded by ${s.supersededBy}`}</Badge><div className="text-xs text-muted-foreground">{when(s.createdAt)} · {s.reason} · hash {s.hash.slice(0, 12)}…</div>
                  {repro[s.snapshotId] && <div className={repro[s.snapshotId].reproduces ? "text-xs text-emerald-400" : "text-xs text-destructive"}>{repro[s.snapshotId].reproduces ? "Reproduces exactly from the records as they were known." : `Differs: ${repro[s.snapshotId].differences.join("; ")}`}{repro[s.snapshotId].wouldDifferToday && <span className="text-muted-foreground"> Resolved today it would differ ({repro[s.snapshotId].todayDifferences.join("; ")}); the frozen plan stands.</span>}</div>}</div>
                <Button size="sm" variant="outline" onClick={() => check.mutate(s.snapshotId)}>Reproduce</Button>
              </div>
            ))}
            {perms.has("assignment.assign") && (
              <div className="flex flex-wrap items-end gap-2"><Field label="Reason (10+ characters)"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
                <Button size="sm" onClick={() => freeze.mutate(false)}>Freeze this plan</Button>
                {q.data.snapshots.items.some((s) => s.current) && <Button size="sm" variant="outline" onClick={() => freeze.mutate(true)}>Supersede the frozen plan</Button>}</div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
