"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ClipboardList, FlaskConical, ListChecks, Scale } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, Notice, PageHeader, QueryState, Stat, selectClass } from "@/components/dpms/parts";
import { dubaiToday, get, when, type AuditEvent, type Me } from "@/components/dpms/api";
import { AuditList } from "@/components/dpms/AuditList";
import { Pager } from "@/components/dpms/Pager";
import { Field, FormCard, post } from "@/components/dpms/dataParts";
import { cn } from "@/lib/utils";
import {
  STATE_LABEL, STATE_VARIANT, TEMPLATE_STATUS_VARIANT, dubaiDay, lastDay, targetText, useScWrite,
  type Assignment, type BulkPreview, type Coverage, type CoverageRow, type Options, type Override, type Paged, type PlanState, type TemplateRow,
} from "@/components/dpms/scorecardApi";

/*
 * DPMS scorecards (Task 06): templates, who gets which plan, overrides and coverage. Plans are resolved by the
 * server from HRMS history and published versions; nothing on this screen scores anyone.
 */
const TABS = [
  { key: "overview", label: "Overview" }, { key: "library", label: "Template library" }, { key: "assign", label: "Assignment rules" },
  { key: "coverage", label: "Conflicts and unassigned" }, { key: "overrides", label: "Overrides" }, { key: "review", label: "Review and publication" }, { key: "history", label: "History" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const monthOf = (d: string) => ({ from: `${d.slice(0, 7)}-01`, to: new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).toISOString().slice(0, 10) });

export default function ScorecardsPage() {
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  const perms = new Set(me.data?.permissions ?? []);
  const [tab, setTab] = useState<Tab>("overview");
  const [period, setPeriod] = useState(monthOf(dubaiToday()));
  return (
    <div className="space-y-6">
      <PageHeader icon={ClipboardList} title="Scorecards" description="Scorecard templates, the rules that assign them, target and weight overrides, and every person's resolved KPI plan. Nothing here scores: that is Task 07.">
        {perms.has("template.create") && <Link href="/dpms/scorecards/new"><Button size="sm">Create a template</Button></Link>}
      </PageHeader>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap gap-1" role="tablist">
          {TABS.map((t) => <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)} className={cn("rounded-md px-3 py-1.5 text-sm", tab === t.key ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted")}>{t.label}</button>)}
        </div>
        {["overview", "coverage"].includes(tab) && (
          <div className="flex items-end gap-2">
            <Field label="From"><Input type="date" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} /></Field>
            <Field label="To"><Input type="date" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} /></Field>
          </div>
        )}
      </div>
      {tab === "overview" && <OverviewTab period={period} perms={perms} />}
      {tab === "library" && <LibraryTab perms={perms} />}
      {tab === "assign" && <AssignTab perms={perms} email={me.data?.principal.email ?? ""} />}
      {tab === "coverage" && <CoverageTab period={period} />}
      {tab === "overrides" && <OverridesTab perms={perms} email={me.data?.principal.email ?? ""} />}
      {tab === "review" && <ReviewTab />}
      {tab === "history" && <HistoryTab perms={perms} />}
    </div>
  );
}

function useCoverage(period: { from: string; to: string }, enabled = true) {
  return useQuery({ queryKey: ["dpms", "sc", "coverage", period], queryFn: () => get<Coverage>("/scorecards/coverage", period), enabled });
}

function OverviewTab({ period, perms }: { period: { from: string; to: string }; perms: Set<string> }) {
  const cov = useCoverage(period, perms.has("assignment.view"));
  const lib = useQuery({ queryKey: ["dpms", "sc", "templates"], queryFn: () => get<TemplateRow[]>("/scorecards/templates") });
  const published = (lib.data ?? []).filter((t) => t.live).length;
  const demos = (lib.data ?? []).filter((t) => t.current.demonstration?.is).length;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Published templates" value={published} hint={`${lib.data?.length ?? 0} in the library`} />
        <Stat label="Demonstrations" value={demos} hint="Never publishable" />
        <Stat label="People in the period" value={cov.data?.people ?? "—"} />
        <Stat label="Resolved" value={cov.data?.byState.RESOLVED ?? "—"} />
        <Stat label="Conflicts" value={cov.data?.byState.CONFLICT ?? "—"} tone={cov.data?.byState.CONFLICT ? "bad" : undefined} />
        <Stat label="Unassigned" value={cov.data?.byState.UNASSIGNED ?? "—"} tone={cov.data?.byState.UNASSIGNED ? "warn" : undefined} />
      </div>
      {!perms.has("assignment.view") && <Notice icon={Scale} title="Coverage needs the assignment view permission">You can browse templates; coverage, conflicts and assignments need it.</Notice>}
      {cov.data && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">Coverage dashboard <span className="text-xs font-normal text-muted-foreground">{cov.data.period.from} to {cov.data.period.to} · {cov.data.activeRules} active rules, {cov.data.pendingRules} waiting for approval · worked out in {cov.data.ms} ms</span></CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="flex h-5 overflow-hidden rounded-full bg-muted" aria-label="Plan states">
              {(Object.keys(STATE_LABEL) as PlanState[]).map((s) => cov.data!.people ? <div key={s} title={`${STATE_LABEL[s]}: ${cov.data!.byState[s]}`} style={{ width: `${(cov.data!.byState[s] / cov.data!.people) * 100}%` }} className={{ RESOLVED: "bg-emerald-500", PROVISIONAL: "bg-amber-500", EXCLUDED: "bg-slate-500", UNASSIGNED: "bg-slate-300", CONFLICT: "bg-rose-500", BLOCKED: "bg-red-700", NOT_IN_PERIOD: "bg-slate-700" }[s]} /> : null)}
            </div>
            <div className="flex flex-wrap gap-2">{(Object.keys(STATE_LABEL) as PlanState[]).map((s) => <Badge key={s} variant={STATE_VARIANT[s]}>{STATE_LABEL[s]}: {cov.data!.byState[s]}</Badge>)}</div>
            <div className="grid gap-4 md:grid-cols-2">
              <table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-1 font-normal">Template version</th><th className="py-1 text-right font-normal">People</th></tr></thead>
                <tbody>{cov.data.byTemplate.map((t) => <tr key={t.template} className="border-b last:border-0"><td className="py-1 font-mono text-xs">{t.template}</td><td className="py-1 text-right">{t.people}</td></tr>)}</tbody></table>
              <table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-1 font-normal">Company</th><th className="py-1 text-right font-normal">Resolved</th><th className="py-1 text-right font-normal">Needs action</th></tr></thead>
                <tbody>{cov.data.byCompany.map((c) => <tr key={c.company} className="border-b last:border-0"><td className="py-1">{c.company}</td><td className="py-1 text-right">{c.states.RESOLVED + c.states.PROVISIONAL}</td><td className="py-1 text-right">{c.states.CONFLICT + c.states.UNASSIGNED + c.states.BLOCKED}</td></tr>)}</tbody></table>
            </div>
          </CardContent>
        </Card>
      )}
      <QueryState query={cov} what="coverage" retry={() => cov.refetch()} />
    </div>
  );
}

function LibraryTab({ perms }: { perms: Set<string> }) {
  const [level, setLevel] = useState("");
  const lib = useQuery({ queryKey: ["dpms", "sc", "templates", level], queryFn: () => get<TemplateRow[]>("/scorecards/templates", { level: level || undefined }) });
  const seed = useScWrite(() => post("/scorecards/templates/demonstrations"), "Demonstration drafts created (never publishable)");
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between pb-2"><CardTitle className="text-base">Template library</CardTitle>
        <div className="flex gap-2">
          <select className={selectClass} value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Level"><option value="">Every level</option>{["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"].map((l) => <option key={l} value={l}>{l.toLowerCase()}</option>)}</select>
          {perms.has("template.create") && <Button size="sm" variant="outline" onClick={() => seed.mutate(undefined)}><FlaskConical className="mr-1 h-4 w-4" />Add demonstrations</Button>}
        </div>
      </CardHeader>
      <CardContent>
        <QueryState query={lib} what="the templates" retry={() => lib.refetch()} />
        {lib.data && !lib.data.length && <EmptyState title="No templates yet">Create one, or add the labelled demonstration drafts to see how department templates look.</EmptyState>}
        {lib.data && lib.data.length > 0 && (
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3 font-normal">Template</th><th className="py-2 pr-3 font-normal">Level</th><th className="py-2 pr-3 font-normal">In force</th><th className="py-2 pr-3 font-normal">Draft</th><th className="py-2 pr-3 font-normal">KPIs</th><th className="py-2 pr-3 font-normal">Versions</th></tr></thead>
            <tbody>{lib.data.map((r) => {
              const t = r.live ?? r.open ?? r.current;
              return (
                <tr key={r.code} className="border-b align-top last:border-0">
                  <td className="py-2 pr-3"><Link className="hover:underline" href={`/dpms/scorecards/templates/${t._id}`}><span className="font-mono text-xs">{r.code}</span> {t.name}</Link>{t.demonstration?.is && <Badge variant="warning" className="ml-2">demonstration</Badge>}<div className="text-xs text-muted-foreground">{(t.ownerScopeType ?? "GROUP").toLowerCase()} · {(t.frequency ?? "").toLowerCase()}</div></td>
                  <td className="py-2 pr-3 text-xs">{(t.level ?? "").toLowerCase()}</td>
                  <td className="py-2 pr-3 text-xs">{r.live ? <>{r.live.versionId}<div className="text-muted-foreground">from {dubaiDay(r.live.effectiveFrom)}</div></> : "—"}</td>
                  <td className="py-2 pr-3">{r.open ? <Badge variant={TEMPLATE_STATUS_VARIANT[r.open.status]}>{r.open.versionId} · {r.open.status.replace("_", " ")}</Badge> : <span className="text-xs text-muted-foreground">—</span>}</td>
                  <td className="py-2 pr-3 text-xs">{t.items?.length ?? 0}</td>
                  <td className="py-2 pr-3 text-xs">{r.versions}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </CardContent>
    </Card>
  );
}

function AssignTab({ perms, email }: { perms: Set<string>; email: string }) {
  const [status, setStatus] = useState("open");
  const [page, setPage] = useState(1);
  const rules = useQuery({ queryKey: ["dpms", "sc", "assignments", status, page], queryFn: () => get<Paged<Assignment>>("/scorecards/assignments", status === "open" ? { page: String(page) } : { all: "1", page: String(page) }) });
  const options = useQuery({ queryKey: ["dpms", "sc", "options"], queryFn: () => get<Options>("/scorecards/options") });
  const lib = useQuery({ queryKey: ["dpms", "sc", "templates"], queryFn: () => get<TemplateRow[]>("/scorecards/templates") });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ templateCode: "", targetType: "DEPARTMENT", targets: "", company: "", role: "PRIMARY", allocationPercent: "", validFrom: dubaiToday(), validTo: "", reason: "", historicalApprovalId: "" });
  const [preview, setPreview] = useState<BulkPreview | null>(null);
  const body = () => ({ ...f, targets: f.targetType === "GROUP" ? [null] : f.targets.split(/[\s,]+/).filter(Boolean), validTo: f.validTo || undefined, company: f.company || undefined, allocationPercent: f.allocationPercent || undefined, historicalApprovalId: f.historicalApprovalId || undefined });
  const runPreview = useScWrite(async (changesPage?: number) => { const r = await post("/scorecards/assignments/bulk/preview", { ...body(), changesPage: { page: changesPage ?? 1 } }); setPreview(r.data); return r; }, "Preview ready: nothing has been written");
  const commit = useScWrite(() => post("/scorecards/assignments/bulk", { ...body(), token: preview?.token }), "Assignments recorded", () => { setPreview(null); setOpen(false); rules.refetch(); });
  const [note, setNote] = useState<Record<string, string>>({});
  const decide = useScWrite((x: { id: string; decision: string }) => post(`/scorecards/assignments/${x.id}/decide`, { decision: x.decision, note: note[x.id] ?? "" }), "Decision recorded", () => rules.refetch());
  const end = useScWrite((x: { id: string }) => post(`/scorecards/assignments/${x.id}/end`, { reason: note[x.id] ?? "", validTo: undefined }), "Assignment ended", () => rules.refetch());
  return (
    <div className="space-y-4">
      <Notice icon={ListChecks} title="Precedence, from the most specific">
        {(options.data?.precedence ?? []).map((p) => p.toLowerCase()).join(" → ")}. Two rules at the winning level are a <b>conflict</b>: never combined, never picked at random. Teams must be permanent HRMS teams (DEP-02); cadres wait for a cadre master (DEP-04).
      </Notice>
      {open && (
        <FormCard title="Assign a template (manual, rule-based or bulk)" onClose={() => { setOpen(false); setPreview(null); }}>
          <div className="space-y-3 md:col-span-2">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Published template"><select className={cn(selectClass, "w-full")} value={f.templateCode} onChange={(e) => setF({ ...f, templateCode: e.target.value })}><option value="">Pick one</option>{(lib.data ?? []).filter((t) => t.live).map((t) => <option key={t.code} value={t.code}>{t.code} ({t.live!.level.toLowerCase()})</option>)}</select></Field>
            <Field label="Assign to"><select className={cn(selectClass, "w-full")} value={f.targetType} onChange={(e) => setF({ ...f, targetType: e.target.value })}>{(options.data?.targets ?? []).map((t) => <option key={t} value={t} disabled={t === "CADRE"}>{t.toLowerCase()}{t === "CADRE" ? " (DEP-04)" : ""}</option>)}</select></Field>
            {f.targetType !== "GROUP" && <Field label={f.targetType === "DESIGNATION" ? "Designation ids" : "Ids (one or many, for bulk)"}>{f.targetType === "DESIGNATION" ? <select className={cn(selectClass, "w-full")} value={f.targets} onChange={(e) => setF({ ...f, targets: e.target.value })}><option value="">Pick one</option>{(options.data?.designations ?? []).map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}</select> : <Input value={f.targets} onChange={(e) => setF({ ...f, targets: e.target.value })} placeholder="HRMS unit or employee ids" />}</Field>}
            {f.targetType === "DESIGNATION" && <Field label="Only in company (id, optional)"><Input value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} /></Field>}
            <Field label="Responsibility"><select className={cn(selectClass, "w-full")} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="PRIMARY">Primary plan</option><option value="ADDITIONAL">Additional responsibility (approved)</option></select></Field>
            {f.role === "ADDITIONAL" && <Field label="Share of the person's plan (%)"><Input value={f.allocationPercent} onChange={(e) => setF({ ...f, allocationPercent: e.target.value })} /></Field>}
            <Field label="From"><Input type="date" value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} /></Field>
            <Field label="To (last day, optional)"><Input type="date" value={f.validTo} onChange={(e) => setF({ ...f, validTo: e.target.value })} /></Field>
            <Field label="Verified approval (only for a past start)"><Input value={f.historicalApprovalId} onChange={(e) => setF({ ...f, historicalApprovalId: e.target.value })} placeholder="CA-…" /></Field>
            <Field label="Reason" className="sm:col-span-3"><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="At least 10 characters" /></Field>
          </div>
          <div className="mt-3 flex gap-2"><Button size="sm" variant="outline" disabled={runPreview.isPending} onClick={() => runPreview.mutate(undefined)}>Preview who it reaches</Button>
            {preview && <Button size="sm" disabled={commit.isPending || preview.refused.length > 0 || preview.conflicts.length > 0} onClick={() => commit.mutate(undefined)}>Record {preview.willCreate} assignment{preview.willCreate === 1 ? "" : "s"}</Button>}</div>
          {preview && <BulkPreviewView p={preview} onPage={(n) => runPreview.mutate(n)} />}
        </div>
        </FormCard>
      )}
      <Card>
        <CardHeader className="flex-row items-center justify-between pb-2"><CardTitle className="text-base">Assignment rules</CardTitle>
          <div className="flex gap-2"><select className={selectClass} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="open">Active and pending</option><option value="all">Every revision</option></select>
            {perms.has("assignment.assign") && <Button size="sm" onClick={() => setOpen(true)}>Assign</Button>}</div></CardHeader>
        <CardContent>
          <QueryState query={rules} what="the assignment rules" retry={() => rules.refetch()} />
          {rules.data && !rules.data.items.length && <EmptyState title="No assignment rules">Assign a published template to a person, team, designation, department, company or the group.</EmptyState>}
          {rules.data && rules.data.items.length > 0 && (
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3 font-normal">Rule</th><th className="py-2 pr-3 font-normal">Target</th><th className="py-2 pr-3 font-normal">Template</th><th className="py-2 pr-3 font-normal">Days</th><th className="py-2 pr-3 font-normal">Recorded · approved</th><th className="py-2 pr-3 font-normal">Status</th></tr></thead>
              <tbody>{rules.data.items.map((a) => (
                <tr key={a._id} className="border-b align-top last:border-0">
                  <td className="py-2 pr-3"><span className="font-mono text-xs">{a.versionId}</span><div className="text-xs text-muted-foreground">{a.mode.toLowerCase()}{a.bulkId && ` · ${a.bulkId}`}</div></td>
                  <td className="py-2 pr-3 text-xs">{a.targetType.toLowerCase()}: {a.targetLabel}</td>
                  <td className="py-2 pr-3 text-xs"><span className="font-mono">{a.templateCode}</span> ({a.templateLevel.toLowerCase()}){a.role === "ADDITIONAL" && <div className="text-muted-foreground">additional, {a.allocationPercent}%</div>}</td>
                  <td className="py-2 pr-3 text-xs">{dubaiDay(a.validFrom)} → {lastDay(a.validTo)}</td>
                  <td className="py-2 pr-3 text-xs">{a.createdByEmail} · {when(a.recordedAt)}<div className="text-muted-foreground">{a.reason}</div>{a.approvedByEmail && <div>{a.approvedByEmail}: {a.approvalNote}</div>}{a.closeReason && <div className="text-muted-foreground">closed: {a.closeReason}</div>}</td>
                  <td className="py-2 pr-3"><Badge variant={a.status === "ACTIVE" ? "success" : a.status === "PENDING_APPROVAL" ? "warning" : "secondary"}>{a.status.toLowerCase().replace("_", " ")}</Badge>
                    {["ACTIVE", "PENDING_APPROVAL"].includes(a.status) && (perms.has("assignment.assign") || perms.has("assignment.approve")) && <div className="mt-2 grid gap-1">
                      <Input className="h-8 text-xs" placeholder="Note or reason (10+ characters)" value={note[a._id] ?? ""} onChange={(e) => setNote({ ...note, [a._id]: e.target.value })} />
                      <div className="flex gap-1">
                        {a.status === "PENDING_APPROVAL" && perms.has("assignment.approve") && a.createdByEmail.toLowerCase() !== email.toLowerCase() && <><Button size="sm" className="h-7" onClick={() => decide.mutate({ id: a._id, decision: "approve" })}>Approve</Button><Button size="sm" variant="outline" className="h-7" onClick={() => decide.mutate({ id: a._id, decision: "reject" })}>Reject</Button></>}
                        {perms.has("assignment.assign") && <Button size="sm" variant="outline" className="h-7" onClick={() => end.mutate({ id: a._id })}>{a.status === "ACTIVE" ? "End" : "Cancel"}</Button>}
                      </div></div>}
                  </td>
                </tr>))}</tbody>
            </table></div>
          )}
          <Pager data={rules.data} onPage={setPage} />
        </CardContent>
      </Card>
    </div>
  );
}

function BulkPreviewView({ p, onPage }: { p: BulkPreview; onPage: (page: number) => void }) {
  return (
    <div className="mt-4 space-y-3 border-t pt-3">
      <div className="flex flex-wrap gap-2 text-xs">
        <Badge variant="secondary">{p.templateVersionId ?? p.templateCode}</Badge><Badge variant="secondary">{p.willCreate} to create</Badge><Badge variant="secondary">{p.affected} people reached</Badge><Badge variant="secondary">{p.summary.changed} plans change</Badge>
        {p.needsApproval && <Badge variant="warning">needs a second person&apos;s approval</Badge>}{p.backdated && <Badge variant="warning">starts in the past</Badge>}
        {Object.entries(p.summary).filter(([k, v]) => k !== "changed" && v > 0).map(([k, v]) => <Badge key={k} variant="outline">{k}: {v}</Badge>)}
      </div>
      {p.refused.length > 0 && <div className="text-xs text-destructive">{p.refused.map((r, i) => <div key={i}>Refused {r.target ?? "group"}: {r.error}</div>)}</div>}
      {p.conflicts.length > 0 && <div className="text-xs text-destructive">{p.conflicts.map((c, i) => <div key={i}>{c.label} already has {c.existing} ({c.templateCode})</div>)}</div>}
      <div className="max-h-72 overflow-auto"><table className="w-full text-xs">
        <thead><tr className="border-b text-left text-muted-foreground"><th className="py-1 font-normal">Person</th><th className="py-1 font-normal">Before</th><th className="py-1 font-normal">After</th><th className="py-1 font-normal">Why</th></tr></thead>
        <tbody>{p.changes.items.map((c) => <tr key={c.employee} className="border-b last:border-0"><td className="py-1">{c.name} <span className="text-muted-foreground">{c.code}</span></td><td className="py-1"><Badge variant={STATE_VARIANT[c.before]}>{STATE_LABEL[c.before]}</Badge> {c.templateBefore}</td><td className="py-1"><Badge variant={STATE_VARIANT[c.after]}>{STATE_LABEL[c.after]}</Badge> {c.templateAfter}</td><td className="py-1 text-muted-foreground">{c.reasons.join("; ")}</td></tr>)}</tbody>
      </table><Pager data={p.changes} onPage={onPage} /></div>
    </div>
  );
}

const LIST_STATE = { conflicts: "CONFLICT", unassigned: "UNASSIGNED", blocked: "BLOCKED", excluded: "EXCLUDED", provisional: "PROVISIONAL" } as const;
function CoverageTab({ period }: { period: { from: string; to: string } }) {
  const [which, setWhich] = useState<"conflicts" | "unassigned" | "blocked" | "excluded" | "provisional">("conflicts");
  const [page, setPage] = useState(1);
  const cov = useQuery({ queryKey: ["dpms", "sc", "coverage", period, which, page], queryFn: () => get<Coverage>("/scorecards/coverage", { ...period, state: LIST_STATE[which], page: String(page) }) });
  const rows: CoverageRow[] = cov.data?.[which].items ?? [];
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between pb-2"><CardTitle className="text-base">People who need action</CardTitle>
        <select className={selectClass} value={which} onChange={(e) => { setWhich(e.target.value as typeof which); setPage(1); }} aria-label="List">{(["conflicts", "unassigned", "blocked", "excluded", "provisional"] as const).map((w) => <option key={w} value={w}>{w} ({cov.data?.[w].total ?? 0})</option>)}</select></CardHeader>
      <CardContent>
        <QueryState query={cov} what="coverage" retry={() => cov.refetch()} />
        {cov.data && !rows.length && <EmptyState title={`No ${which}`}>Nobody in this period is {which === "conflicts" ? "in conflict" : which}.</EmptyState>}
        {rows.length > 0 && (
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3 font-normal">Person</th><th className="py-2 pr-3 font-normal">Where</th><th className="py-2 pr-3 font-normal">State</th><th className="py-2 pr-3 font-normal">Why</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.employee} className="border-b align-top last:border-0">
                <td className="py-2 pr-3"><Link className="hover:underline" href={`/dpms/scorecards/plans/${r.employee}?from=${period.from}&to=${period.to}`}>{r.name}</Link> <span className="text-xs text-muted-foreground">{r.code}</span></td>
                <td className="py-2 pr-3 text-xs">{r.company}{r.department && ` · ${r.department}`}</td>
                <td className="py-2 pr-3"><Badge variant={STATE_VARIANT[r.state]}>{STATE_LABEL[r.state]}</Badge>{r.state === "CONFLICT" && r.candidates.length > 1 && <div className="mt-1 text-xs text-muted-foreground">{Array.from(new Set(r.candidates.map((c) => c.templateCode))).join(" vs ")}</div>}</td>
                <td className="py-2 pr-3 text-xs text-muted-foreground">{r.reasons.join("; ")}</td>
              </tr>))}</tbody>
          </table></div>
        )}
        <Pager data={cov.data?.[which]} onPage={setPage} />
      </CardContent>
    </Card>
  );
}

function OverridesTab({ perms, email }: { perms: Set<string>; email: string }) {
  const [page, setPage] = useState(1);
  const list = useQuery({ queryKey: ["dpms", "sc", "overrides", page], queryFn: () => get<Paged<Override>>("/scorecards/overrides", { page: String(page) }) });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ layer: "EMPLOYEE", target: "", templateCode: "", kind: "TARGET", kpi: "", type: "FIXED", value: "", cats: "", items: "", validFrom: dubaiToday(), validTo: "", reason: "" });
  const request = useScWrite(() => {
    const pairs = (text: string) => text.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean).map((x) => x.split(/[=:]/).map((y) => y.trim()));
    return post("/scorecards/overrides", {
      layer: f.layer, target: f.target, templateCode: f.templateCode, kind: f.kind, validFrom: f.validFrom, validTo: f.validTo, reason: f.reason,
      ...(f.kind === "TARGET" ? { kpi: f.kpi, targetConfig: { type: f.type, value: f.value } } : { categoryWeights: pairs(f.cats).map(([key, weight]) => ({ key, weight })), itemWeights: pairs(f.items).map(([kpi, weight]) => ({ kpi, weight })) }),
    });
  }, "Override requested: it applies once someone else approves it", () => { setOpen(false); list.refetch(); });
  const [note, setNote] = useState<Record<string, string>>({});
  const decide = useScWrite((x: { id: string; decision: string }) => post(`/scorecards/overrides/${x.id}/decide`, { decision: x.decision, note: note[x.id] ?? "" }), "Decision recorded", () => list.refetch());
  const revoke = useScWrite((x: { id: string }) => post(`/scorecards/overrides/${x.id}/revoke`, { reason: note[x.id] ?? "" }), "Override closed", () => list.refetch());
  return (
    <div className="space-y-4">
      <Notice icon={Scale} title="Overrides never change a published KPI or template">
        They layer company → department → team → person, each with its own dates, reason and a second person&apos;s approval, and they expire. Two overrides of the same thing at one layer make the plan <b>blocked</b>, not guessed. Nobody overrides their own targets or weights.
      </Notice>
      {open && (
        <FormCard title="Request an override" onClose={() => setOpen(false)}>
          <div className="space-y-3 md:col-span-2">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Layer"><select className={cn(selectClass, "w-full")} value={f.layer} onChange={(e) => setF({ ...f, layer: e.target.value })}>{["COMPANY", "DEPARTMENT", "TEAM", "EMPLOYEE"].map((l) => <option key={l} value={l}>{l.toLowerCase()}</option>)}</select></Field>
            <Field label="Who or which unit (id)"><Input value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })} /></Field>
            <Field label="Template code"><Input value={f.templateCode} onChange={(e) => setF({ ...f, templateCode: e.target.value.toUpperCase() })} /></Field>
            <Field label="Kind"><select className={cn(selectClass, "w-full")} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="TARGET">A KPI&apos;s target</option><option value="WEIGHT">Weights (the full set)</option></select></Field>
            {f.kind === "TARGET" ? <>
              <Field label="KPI code"><Input value={f.kpi} onChange={(e) => setF({ ...f, kpi: e.target.value.toUpperCase() })} /></Field>
              <Field label="Target"><div className="flex gap-1"><select className={cn(selectClass, "w-full")} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{["FIXED", "PERCENTAGE", "MIN_THRESHOLD", "MAX_THRESHOLD"].map((t) => <option key={t} value={t}>{t.toLowerCase().replace("_", " ")}</option>)}</select><Input value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} /></div></Field>
            </> : <>
              <Field label="Category weights, one per line"><textarea className="min-h-20 w-full rounded-md border bg-background p-2 text-sm" value={f.cats} onChange={(e) => setF({ ...f, cats: e.target.value })} placeholder={"RESULTS=60\nACTIVITY=40"} /></Field>
              <Field label="Every KPI's weight, one per line"><textarea className="min-h-20 w-full rounded-md border bg-background p-2 text-sm" value={f.items} onChange={(e) => setF({ ...f, items: e.target.value })} placeholder={"K_DEALS=60\nK_CALLS=40"} /></Field>
            </>}
            <Field label="From"><Input type="date" value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} /></Field>
            <Field label="Expires after (last day)"><Input type="date" value={f.validTo} onChange={(e) => setF({ ...f, validTo: e.target.value })} /></Field>
            <Field label="Reason" className="sm:col-span-3"><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="At least 10 characters" /></Field>
          </div>
          <Button size="sm" className="mt-3" disabled={request.isPending} onClick={() => request.mutate(undefined)}>Request</Button>
        </div>
        </FormCard>
      )}
      <Card>
        <CardHeader className="flex-row items-center justify-between pb-2"><CardTitle className="text-base">Target and weight overrides</CardTitle>{perms.has("override.manage") && <Button size="sm" onClick={() => setOpen(true)}>Request an override</Button>}</CardHeader>
        <CardContent>
          <QueryState query={list} what="the overrides" retry={() => list.refetch()} />
          {list.data && !list.data.items.length && <EmptyState title="No overrides">Plans use the template&apos;s and the KPI&apos;s published values.</EmptyState>}
          {list.data && list.data.items.length > 0 && (
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3 font-normal">Override</th><th className="py-2 pr-3 font-normal">For</th><th className="py-2 pr-3 font-normal">Changes</th><th className="py-2 pr-3 font-normal">Days</th><th className="py-2 pr-3 font-normal">Requested · approved</th><th className="py-2 pr-3 font-normal">Status</th></tr></thead>
              <tbody>{list.data.items.map((o) => (
                <tr key={o._id} className="border-b align-top last:border-0">
                  <td className="py-2 pr-3 font-mono text-xs">{o.versionId}</td>
                  <td className="py-2 pr-3 text-xs">{o.layer.toLowerCase()}: {o.targetLabel}<div className="font-mono text-muted-foreground">{o.templateCode}</div></td>
                  <td className="py-2 pr-3 text-xs">{o.kind === "TARGET" ? <>{o.kpi}: {targetText(o.targetConfig)}</> : <>{o.categoryWeights.map((c) => `${c.key} ${c.weight}`).join(", ")}<div className="text-muted-foreground">{o.itemWeights.map((c) => `${c.kpi} ${c.weight}`).join(", ")}</div></>}</td>
                  <td className="py-2 pr-3 text-xs">{dubaiDay(o.validFrom)} → {lastDay(o.validTo)}{o.expired && <div className="text-muted-foreground">expired</div>}</td>
                  <td className="py-2 pr-3 text-xs">{o.requestedByEmail}<div className="text-muted-foreground">{o.reason}</div>{o.approvedByEmail && <div>{o.approvedByEmail}: {o.approvalNote}</div>}</td>
                  <td className="py-2 pr-3"><Badge variant={o.status === "APPROVED" ? "success" : o.status === "PENDING" ? "warning" : "secondary"}>{o.status.toLowerCase()}</Badge>
                    {["PENDING", "APPROVED"].includes(o.status) && !o.expired && <div className="mt-2 grid gap-1"><Input className="h-8 text-xs" placeholder="Note or reason (10+ characters)" value={note[o._id] ?? ""} onChange={(e) => setNote({ ...note, [o._id]: e.target.value })} />
                      <div className="flex gap-1">{o.status === "PENDING" && perms.has("override.approve") && o.requestedByEmail.toLowerCase() !== email.toLowerCase() && <><Button size="sm" className="h-7" onClick={() => decide.mutate({ id: o._id, decision: "approve" })}>Approve</Button><Button size="sm" variant="outline" className="h-7" onClick={() => decide.mutate({ id: o._id, decision: "reject" })}>Reject</Button></>}
                        {perms.has("override.manage") && <Button size="sm" variant="outline" className="h-7" onClick={() => revoke.mutate({ id: o._id })}>{o.status === "PENDING" ? "Cancel" : "Revoke"}</Button>}</div></div>}
                  </td>
                </tr>))}</tbody>
            </table></div>
          )}
          <Pager data={list.data} onPage={setPage} />
        </CardContent>
      </Card>
    </div>
  );
}

function ReviewTab() {
  const lib = useQuery({ queryKey: ["dpms", "sc", "templates"], queryFn: () => get<TemplateRow[]>("/scorecards/templates") });
  const waiting = (lib.data ?? []).filter((r) => r.open && ["in_review", "approved"].includes(r.open.status));
  return (
    <Card><CardHeader className="pb-2"><CardTitle className="text-base">Waiting for review or publication</CardTitle></CardHeader>
      <CardContent>
        <QueryState query={lib} what="the templates" retry={() => lib.refetch()} />
        {lib.data && !waiting.length && <EmptyState title="Nothing waiting">Templates submitted for review show here until they are published.</EmptyState>}
        {waiting.map((r) => (
          <div key={r.code} className="flex items-center justify-between border-b py-2 text-sm last:border-0">
            <div><Link className="hover:underline" href={`/dpms/scorecards/templates/${r.open!._id}`}><span className="font-mono text-xs">{r.open!.versionId}</span> {r.open!.name}</Link><div className="text-xs text-muted-foreground">by {r.open!.createdByEmail} · {r.open!.reviews?.length ?? 0} of {r.open!.review?.approvalsRequired ?? 1} review(s)</div></div>
            <Badge variant={TEMPLATE_STATUS_VARIANT[r.open!.status]}>{r.open!.status.replace("_", " ")}</Badge>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function HistoryTab({ perms }: { perms: Set<string> }) {
  const [page, setPage] = useState(1);
  const audit = useQuery({ queryKey: ["dpms", "sc", "audit", page], queryFn: () => get<Paged<AuditEvent>>("/scorecards/audit", { page: String(page) }), enabled: perms.has("template.history") });
  if (!perms.has("template.history")) return <EmptyState title="Plan history needs its permission">Ask for template history access.</EmptyState>;
  return (
    <Card><CardHeader className="pb-2"><CardTitle className="text-base">Templates, assignments, overrides and frozen plans: audit</CardTitle></CardHeader>
      <CardContent><QueryState query={audit} what="the history" retry={() => audit.refetch()} />{audit.data && <><AuditList items={audit.data.items} /><Pager data={audit.data} onPage={setPage} /></>}</CardContent>
    </Card>
  );
}
