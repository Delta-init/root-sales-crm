"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, GitCompare, Pencil, Target } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, apiErrorMessage } from "@/lib/axios";
import { cn } from "@/lib/utils";
import { Notice, PageHeader, QueryState, selectClass } from "@/components/dpms/parts";
import { day, get, when, type Facets, type Me } from "@/components/dpms/api";
import { Simulator } from "@/components/dpms/kpiBuilder";
import { KpiWizard, metricRefs } from "@/components/dpms/kpiWizard";
import { AGG_LABEL, DIRECTION_LABEL, KPI_STATUS, METHOD_LABEL, TARGET_LABEL, pickDefinition, type KpiVersion, type Problem } from "@/components/dpms/kpiApi";

export default function KpiPage() {
  return <Suspense fallback={null}><Kpi /></Suspense>;
}

const TABS = [["definition", "Definition"], ["simulator", "Simulator"], ["review", "Review and publication"], ["versions", "Versions"], ["audit", "Audit history"]] as const;

function Kpi() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const router = useRouter();
  const tab = params.get("tab") ?? "definition";
  const edit = params.get("edit") === "1";
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  const perms = new Set(me.data?.permissions ?? []);
  const d = useQuery({ queryKey: ["dpms", "kpi", id], queryFn: () => get<{ kpi: KpiVersion; versions: KpiVersion[]; problems: Problem[] }>(`/kpis/${id}`) });
  const facets = useQuery({ queryKey: ["dpms", "facets", "today"], queryFn: () => get<Facets>("/facets") });
  const k = d.data?.kpi;
  return (
    <div className="space-y-6">
      <Link href="/dpms/kpis?tab=library" className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="mr-1 h-4 w-4" /> KPI library</Link>
      <QueryState query={d} what="the KPI" retry={() => d.refetch()} />
      {k && (
        <>
          <PageHeader icon={Target} title={k.name} description={`${k.code} · ${k.versionId} · ${k.category || "no category"} · owner ${k.owner || "—"}`}>
            <Badge variant={KPI_STATUS[k.status].variant}>{KPI_STATUS[k.status].label}</Badge>
            {k.status === "draft" && perms.has("kpi.edit") && !edit && <Button size="sm" variant="outline" onClick={() => router.push(`/dpms/kpis/${id}?edit=1`)}><Pencil className="mr-1 h-4 w-4" /> Edit the draft</Button>}
          </PageHeader>
          {k.demonstration?.is && <Notice icon={Target} title={`Demonstration (${k.demonstration.department}) — ${k.demonstration.support === "BLOCKED" ? "blocked" : "fixture only"}`} tone="warn">{k.demonstration.note} Demonstration KPIs show the engine; they are not approved department policies and can never be published.</Notice>}
          {edit && k.status === "draft" ? <KpiWizard initial={pickDefinition(k)} kpiId={k._id} revision={k.revision} perms={perms} /> : (
            <>
              <div className="flex flex-wrap gap-1 rounded-lg border p-1" role="tablist">{TABS.map(([key, l]) => <button key={key} role="tab" aria-selected={tab === key} onClick={() => router.replace(`/dpms/kpis/${id}?tab=${key}`)} className={cn("rounded-md px-3 py-1.5 text-sm", tab === key ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted")}>{l}</button>)}</div>
              {tab === "definition" && <DefinitionView k={k} problems={d.data!.problems} />}
              {tab === "simulator" && <Card><CardContent className="pt-4">{perms.has("kpi.test") ? <Simulator kpiId={k._id} definition={pickDefinition(k)} refs={metricRefs(k.formula)} canSnapshot={perms.has("data.view")} companies={facets.data?.companies ?? []} /> : <p className="text-sm text-muted-foreground">Testing needs the kpi.test permission.</p>}</CardContent></Card>}
              {tab === "review" && <ReviewPanel k={k} perms={perms} me={me.data?.principal?.email ?? ""} />}
              {tab === "versions" && <Versions k={k} versions={d.data!.versions} />}
              {tab === "audit" && <Audit id={k._id} allowed={perms.has("kpi.audit")} />}
            </>
          )}
        </>
      )}
    </div>
  );
}

function DefinitionView({ k, problems }: { k: KpiVersion; problems: Problem[] }) {
  const row = (l: string, v: React.ReactNode) => <><dt className="text-muted-foreground">{l}</dt><dd>{v}</dd></>;
  const t = k.target ?? { type: "" };
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card><CardHeader className="pb-2"><CardTitle className="text-base">What it is</CardTitle></CardHeader><CardContent><dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[160px_1fr]">
        {row("Measures", k.description || "—")}{row("Objective", k.objective || "—")}{row("Owner", k.owner || "—")}
        {row("Belongs to", k.ownerScopeType.toLowerCase())}{row("Assessed at", k.levels.join(", ").toLowerCase())}
        {row("Frequency", `measured ${k.measurementFrequency.toLowerCase()}, assessed ${k.assessmentFrequency.toLowerCase()}`)}
        {row("Designations", k.designations.join(", ") || "all")}{row("Effective", k.effectiveFrom ? `${day(k.effectiveFrom)}${k.effectiveTo ? ` to ${day(k.effectiveTo)}` : " onwards"}` : "not published")}
      </dl></CardContent></Card>
      <Card><CardHeader className="pb-2"><CardTitle className="text-base">How it is calculated</CardTitle></CardHeader><CardContent><dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[160px_1fr]">
        {row("Formula", <span className="font-mono text-xs">{k.formulaText || "—"}</span>)}{row("Result in", k.unit)}{row("Above one person", AGG_LABEL[k.aggregation?.method] ?? "—")}
        {row("Target", `${TARGET_LABEL[t.type] ?? t.type} ${t.value ?? t.perWorkingDay ?? (t.min ? `${t.min}–${t.max}` : "")} · ${DIRECTION_LABEL[k.direction]}`)}
        {row("Scoring", `${METHOD_LABEL[k.scoring?.method]?.label ?? "—"} · ${k.scoring?.minPoints ?? 0} to ${k.scoring?.maxPoints} points${k.scoring?.overachievement === "STRETCH" ? ` · stretch to ${k.scoring.stretchCapPercent}%` : ""}`)}
        {k.scoring?.slabs && row("Slabs", <ul className="text-xs">{k.scoring.slabs.map((s, i) => <li key={i}>{s.label ?? `Slab ${i + 1}`}: {s.from ?? "−∞"}{s.fromInclusive ? " (incl.)" : ""} to {s.to ?? "∞"}{s.toInclusive ? " (incl.)" : ""} → {s.points} pts</li>)}</ul>)}
        {row("Data quality", `sample ≥ ${k.requirements?.minSample ?? 0} · ${k.requirements?.minCompletenessPercent ?? 100}% placed · missing → ${(k.requirements?.missingBehaviour ?? "PENDING").toLowerCase()}${k.requirements?.allowAcceptedGaps ? " · accepted gaps authorized (each batch also needs a verified eligibility approval)" : ""}${k.requirements?.evidence?.required ? " · evidence required" : ""}`)}
        {k.metricRefs?.length > 0 && row("Published against", k.metricRefs.map((m) => m.metricVersionId).join(", ") + (k.policyVersionId ? ` · policy ${k.policyVersionId}` : ""))}
        {(k.dependencies?.length ?? 0) > 0 && row("Pinned versions", <ul className="text-xs">{k.dependencies!.map((d, i) => <li key={i}><span className="font-mono">{d.versionId}</span> <span className="text-muted-foreground">({d.kind.toLowerCase()}, {d.via})</span></li>)}</ul>)}
        {k.historicalApprovalId && row("Backdated with", <span className="font-mono text-xs">{k.historicalApprovalId}</span>)}
      </dl></CardContent></Card>
      {problems.length > 0 && <Card className="lg:col-span-2"><CardHeader className="pb-2"><CardTitle className="text-base">Problems to fix ({problems.length})</CardTitle></CardHeader><CardContent><ul className="space-y-1 text-sm text-amber-700 dark:text-amber-400">{problems.map((p, i) => <li key={i}>• <span className="font-mono text-xs">{p.path}</span> — {p.message}</li>)}</ul></CardContent></Card>}
    </div>
  );
}

function ReviewPanel({ k, perms, me }: { k: KpiVersion; perms: Set<string>; me: string }) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const [pub, setPub] = useState({ effectiveFrom: "", reason: "", approvalRef: "", historicalApprovalId: "" });
  const act = async (path: string, body: unknown, ok: string) => {
    try { await api.post(`/dpms/kpis/${k._id}/${path}`, body); toast.success(ok); qc.invalidateQueries({ queryKey: ["dpms"] }); }
    catch (e) { const ps = (e as { response?: { data?: { problems?: Problem[] } } }).response?.data?.problems; toast.error(`${apiErrorMessage(e, "Refused")}${ps ? `: ${ps.map((p) => p.message).join("; ")}` : ""}`); }
  };
  const authors = new Set([k.createdByEmail, k.submittedByEmail, ...(k.editors ?? [])].map((x) => x?.toLowerCase()));
  const mine = authors.has(me.toLowerCase());
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card><CardHeader className="pb-2"><CardTitle className="text-base">Where it stands</CardTitle></CardHeader><CardContent className="space-y-2 text-sm">
        <ol className="space-y-1.5">
          {[["Drafted", `by ${k.createdByEmail}${k.editors?.length > 1 ? `; edited by ${k.editors.join(", ")}` : ""}`, true], ["Submitted for review", k.submittedByEmail ? `by ${k.submittedByEmail}` : "", !!k.submittedByEmail], ["Reviewed", k.reviewedByEmail ? `by ${k.reviewedByEmail}: ${k.reviewNote}` : "", !!k.reviewedByEmail], ["Published", k.publishedByEmail ? `by ${k.publishedByEmail}, approval ${k.approvalRef}: ${k.changeReason}` : "", !!k.publishedByEmail], ["Retired", k.retiredByEmail ? `by ${k.retiredByEmail}: ${k.retireReason}` : "", !!k.retiredByEmail]].map(([l, d, done]) => <li key={String(l)} className="flex gap-2"><span className={cn("mt-1 h-2 w-2 shrink-0 rounded-full", done ? "bg-emerald-500" : "bg-muted-foreground/30")} /><span><span className="font-medium">{l}</span> {d && <span className="text-muted-foreground">{d}</span>}</span></li>)}
        </ol>
        <p className="text-xs text-muted-foreground">Separation of duties: nobody who drafted or edited a version can review or publish it. Publishing needs a management approval reference; a start date in the past needs a historical-change approval that one person recorded and another, independent person verified (a typed reference isn't enough). It is used once.</p>
      </CardContent></Card>
      <Card><CardHeader className="pb-2"><CardTitle className="text-base">Next step</CardTitle></CardHeader><CardContent className="space-y-3 text-sm">
        {k.status === "draft" && (perms.has("kpi.edit") ? <><p>Submit it once the checks show no problems.</p><Button size="sm" onClick={() => act("submit", { note: "Ready for review" }, "Submitted for review")}>Submit for review</Button></> : <p className="text-muted-foreground">An editor submits it.</p>)}
        {k.status === "in_review" && (perms.has("kpi.review") && !mine ? (
          <><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Review note: what you checked (10+ characters)" /><div className="flex gap-2"><Button size="sm" disabled={note.trim().length < 10} onClick={() => act("review", { decision: "approve", note }, "Approved")}>Approve</Button><Button size="sm" variant="outline" disabled={note.trim().length < 10} onClick={() => act("review", { decision: "changes", note }, "Sent back for changes")}>Ask for changes</Button></div></>
        ) : <p className="text-muted-foreground">{mine ? "You drafted or edited it: someone else must review it." : "Waiting for a reviewer."}</p>)}
        {k.status === "approved" && (k.demonstration?.is ? <p className="text-muted-foreground">A demonstration is never published.</p> : perms.has("kpi.publish") && !mine ? (
          <div className="grid gap-2"><Input type="date" value={pub.effectiveFrom} onChange={(e) => setPub({ ...pub, effectiveFrom: e.target.value })} aria-label="Effective from" /><Input value={pub.approvalRef} onChange={(e) => setPub({ ...pub, approvalRef: e.target.value })} placeholder="Management approval reference" /><Input value={pub.reason} onChange={(e) => setPub({ ...pub, reason: e.target.value })} placeholder="Change reason (10+ characters)" /><Input value={pub.historicalApprovalId} onChange={(e) => setPub({ ...pub, historicalApprovalId: e.target.value })} placeholder="Verified historical-change approval (CA-…), only for a past start date" />
            <Button size="sm" onClick={() => act("publish", pub, "Published")}>Publish</Button></div>
        ) : <p className="text-muted-foreground">{mine ? "You drafted or edited it: someone else must publish it." : "Waiting for a publisher."}</p>)}
        {k.status === "published" && k.live && perms.has("kpi.retire") && <><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why retire it (10+ characters)" /><Button size="sm" variant="destructive" disabled={note.trim().length < 10} onClick={() => act("retire", { reason: note }, "Retired")}>Retire</Button><p className="text-xs text-muted-foreground">A retired version stays for history: results for its own dates still use it.</p></>}
        {(k.status === "published" || k.status === "retired") && perms.has("kpi.create") && <Button size="sm" variant="outline" onClick={async () => { try { const r = await api.post(`/dpms/kpis/code/${k.code}/versions`); window.location.href = `/dpms/kpis/${r.data.data._id}?edit=1`; } catch (e) { toast.error(apiErrorMessage(e, "Refused")); } }}>Start a new version</Button>}
      </CardContent></Card>
    </div>
  );
}

function Versions({ k, versions }: { k: KpiVersion; versions: KpiVersion[] }) {
  const [a, setA] = useState(versions[1]?._id ?? "");
  const [b, setB] = useState(versions[0]?._id ?? "");
  const cmp = useQuery({ queryKey: ["dpms", "kpi", "compare", a, b], enabled: !!a && !!b && a !== b, queryFn: () => get<{ from: string; to: string; changes: { field: string; from: unknown; to: unknown }[] }>("/kpis/compare", { a, b }) });
  return (
    <div className="space-y-6">
      <Card><CardHeader className="pb-2"><CardTitle className="text-base">Version history of {k.code}</CardTitle></CardHeader><CardContent><table className="w-full text-sm">
        <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3 font-normal">Version</th><th className="py-2 pr-3 font-normal">Status</th><th className="py-2 pr-3 font-normal">Effective</th><th className="py-2 pr-3 font-normal">Published</th><th className="py-2 pr-3 font-normal">Formula version</th></tr></thead>
        <tbody>{versions.map((v) => <tr key={v._id} className="border-b last:border-0"><td className="py-2 pr-3"><Link className="font-mono hover:underline" href={`/dpms/kpis/${v._id}`}>{v.versionId}</Link></td><td className="py-2 pr-3"><Badge variant={KPI_STATUS[v.status].variant}>{KPI_STATUS[v.status].label}</Badge></td><td className="py-2 pr-3 text-xs">{v.effectiveFrom ? `${day(v.effectiveFrom)} – ${v.effectiveTo ? day(v.effectiveTo) : "open"}` : "—"}</td><td className="py-2 pr-3 text-xs">{v.publishedByEmail ? `${v.publishedByEmail} · ${v.approvalRef}` : "—"}<div className="text-muted-foreground">{v.changeReason}</div></td><td className="py-2 pr-3 font-mono text-xs">{v.formulaVersion}</td></tr>)}</tbody>
      </table></CardContent></Card>
      {versions.length > 1 && (
        <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><GitCompare className="h-4 w-4" /> Compare versions</CardTitle></CardHeader><CardContent className="space-y-3">
          <div className="flex gap-2"><select className={selectClass} value={a} onChange={(e) => setA(e.target.value)} aria-label="From">{versions.map((v) => <option key={v._id} value={v._id}>{v.versionId}</option>)}</select><span className="self-center">→</span><select className={selectClass} value={b} onChange={(e) => setB(e.target.value)} aria-label="To">{versions.map((v) => <option key={v._id} value={v._id}>{v.versionId}</option>)}</select></div>
          <QueryState query={cmp} what="the comparison" />
          {cmp.data && (cmp.data.changes.length === 0 ? <p className="text-sm text-muted-foreground">No differences.</p> : <table className="w-full text-xs"><thead><tr className="border-b text-left text-muted-foreground"><th className="py-1 pr-2 font-normal">Field</th><th className="py-1 pr-2 font-normal">{cmp.data.from}</th><th className="py-1 font-normal">{cmp.data.to}</th></tr></thead><tbody>{cmp.data.changes.map((c) => <tr key={c.field} className="border-b align-top last:border-0"><td className="py-1 pr-2 font-medium">{c.field}</td><td className="py-1 pr-2 font-mono text-muted-foreground">{typeof c.from === "string" ? c.from : JSON.stringify(c.from)}</td><td className="py-1 font-mono">{typeof c.to === "string" ? c.to : JSON.stringify(c.to)}</td></tr>)}</tbody></table>)}
        </CardContent></Card>
      )}
    </div>
  );
}

function Audit({ id, allowed }: { id: string; allowed: boolean }) {
  const a = useQuery({ queryKey: ["dpms", "kpi", id, "audit"], enabled: allowed, queryFn: () => get<{ _id: string; action: string; actorLabel: string; at: string; reason: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }[]>(`/kpis/${id}/audit`) });
  if (!allowed) return <p className="text-sm text-muted-foreground">The KPI audit history needs the kpi.audit permission.</p>;
  return (
    <Card><CardContent className="pt-4"><QueryState query={a} what="the audit history" />
      <ul className="space-y-2 text-sm">{a.data?.map((e) => <li key={e._id} className="border-b pb-2 last:border-0"><div className="flex flex-wrap gap-2"><span className="font-medium">{e.action.replace("kpi.", "").replace(/_/g, " ")}</span><span className="text-muted-foreground">{e.actorLabel} · {when(e.at)}</span></div>{e.reason && <p className="text-xs">{e.reason}</p>}{e.after && <p className="font-mono text-[11px] text-muted-foreground">{Object.entries(e.after).map(([k2, v]) => `${k2}: ${String(v)}`).join(" · ")}</p>}</li>)}</ul>
    </CardContent></Card>
  );
}
