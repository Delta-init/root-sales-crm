"use client";

import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ClipboardList, FlaskConical, GitCompare, History, Lock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice, PageHeader, QueryState, selectClass } from "@/components/dpms/parts";
import { dubaiToday, get, showValue, when, type AuditEvent, type Me } from "@/components/dpms/api";
import { AuditList } from "@/components/dpms/AuditList";
import { Pager, type Paged } from "@/components/dpms/Pager";
import { Field, post } from "@/components/dpms/dataParts";
import { api } from "@/lib/axios";
import { TemplateBuilder } from "@/components/dpms/scorecardBuilder";
import { TEMPLATE_STATUS_VARIANT, dubaiDay, lastDay, showDefValue, targetText, useScWrite, type TemplateDetail, type TemplateDraft } from "@/components/dpms/scorecardApi";

/*
 * One scorecard template: its draft (edited in the builder), the review and publication workflow, every version,
 * comparison between versions, and its audit. A published version never changes: a change is a new version.
 */
export default function TemplatePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  const perms = new Set(me.data?.permissions ?? []);
  const mine = (me.data?.principal.email ?? "").toLowerCase();
  const q = useQuery({ queryKey: ["dpms", "sc", "template", id], queryFn: () => get<TemplateDetail>(`/scorecards/templates/${id}`) });
  const [auditPage, setAuditPage] = useState(1);
  const audit = useQuery({ queryKey: ["dpms", "sc", "template", id, "audit", auditPage], queryFn: () => get<Paged<AuditEvent>>(`/scorecards/templates/${id}/audit`, { page: String(auditPage) }), enabled: perms.has("template.history") });
  const [note, setNote] = useState("");
  const [pub, setPub] = useState({ effectiveFrom: dubaiToday(), reason: "", approvalRef: "", readinessAck: "", historicalApprovalId: "" });
  const [cloneCode, setCloneCode] = useState("");
  const [cmp, setCmp] = useState({ a: "", b: "" });
  const refetch = () => { q.refetch(); audit.refetch(); };
  const submit = useScWrite(() => post(`/scorecards/templates/${id}/submit`, { note }), "Submitted for review", refetch);
  const review = useScWrite((decision: string) => post(`/scorecards/templates/${id}/review`, { decision, note }), "Review recorded", refetch);
  const publish = useScWrite(() => post(`/scorecards/templates/${id}/publish`, { ...pub, historicalApprovalId: pub.historicalApprovalId || undefined, readinessAck: pub.readinessAck || undefined }), "Published: this version can no longer change", refetch);
  const retire = useScWrite(() => post(`/scorecards/templates/${id}/retire`, { reason: note, effectiveTo: pub.effectiveFrom }), "Retired from that day", refetch);
  const clone = useScWrite(async () => { const r = await post(`/scorecards/templates/${id}/clone`, cloneCode ? { code: cloneCode } : {}); router.push(`/dpms/scorecards/templates/${r.data.template._id}`); return r; }, "New draft made from this version");
  const discard = useScWrite(async () => { await api.delete(`/dpms/scorecards/templates/${id}`); router.push("/dpms/scorecards"); }, "Draft discarded");
  const compare = useQuery({ queryKey: ["dpms", "sc", "compare", cmp], queryFn: () => get<{ from: string; to: string; changes: { field: string; from: unknown; to: unknown }[] }>("/scorecards/templates/compare", cmp), enabled: !!cmp.a && !!cmp.b && cmp.a !== cmp.b });

  const t = q.data?.template;
  const demo = !!t?.demonstration?.is;
  const authored = !!t && (t.createdByEmail ?? "").toLowerCase() === mine;
  return (
    <div className="space-y-6">
      <PageHeader icon={ClipboardList} title={t ? `${t.name} (${t.versionId})` : "Template"} description={t ? `${(t.level ?? "").toLowerCase()} level · ${(t.frequency ?? "").toLowerCase()} · owner ${(t.ownerScopeType ?? "GROUP").toLowerCase()} · drafted by ${t.createdByEmail}` : ""}>
        {t && <Badge variant={TEMPLATE_STATUS_VARIANT[t.status]}>{t.status.replace("_", " ")}</Badge>}
      </PageHeader>
      <QueryState query={q} what="the template" retry={() => q.refetch()} />
      {t && demo && <Notice icon={FlaskConical} title="Demonstration only: never published or assigned" tone="warn">{t.demonstration.note} It depends on {t.demonstration.dependencies?.join(", ")}: those are shown as missing, never invented.</Notice>}
      {t && !t.open && <Notice icon={Lock} title="This version is fixed">Published versions never change, through this screen or the database. Make a new version to change anything: plans already frozen keep citing this one.</Notice>}

      {t?.open && t.status === "draft" && perms.has("template.edit") && (
        <TemplateBuilder key={`${t._id}-${t.revision}`} id={t._id} revision={t.revision} perms={perms} initial={{ ...(t as unknown as TemplateDraft), ownerScope: t.ownerScope }} />
      )}

      {t && !(t.open && t.status === "draft" && perms.has("template.edit")) && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">Definition {t.policyKey && <span className="text-xs font-normal text-muted-foreground">pinned to policy {t.policyKey}{t.policyCitation?.length ? ` (${t.policyCitation.map((c) => `${c.scopeName} ${c.versionId}`).join(" + ")})` : t.policyKey === "DEFAULTS" ? " (built-in defaults: no policy published)" : ""}</span>}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {t.categories.map((c) => (
              <div key={c.key}>
                <div className="flex justify-between text-sm font-medium"><span>{c.name}</span><span>{c.weight}</span></div>
                <table className="mt-1 w-full text-sm"><tbody>{t.items.filter((i) => i.category === c.key).map((i) => {
                  const pin = t.kpiPins?.find((p) => p.code === i.kpi);
                  return <tr key={i.kpi} className="border-b last:border-0"><td className="py-1 font-mono text-xs">{i.kpi}{pin && <span className="text-muted-foreground"> · {pin.versionId}</span>}</td><td className="py-1 text-xs">{i.mandatory ? "mandatory" : "optional"}</td><td className="py-1 text-xs">target {i.target ? targetText(i.target) : "the KPI's own"}</td><td className="py-1 text-right">{i.weight}</td></tr>;
                })}</tbody></table>
              </div>
            ))}
            {t.effectiveFrom && <p className="text-xs text-muted-foreground">In force from {dubaiDay(t.effectiveFrom)}{t.effectiveTo ? ` to ${lastDay(t.effectiveTo)}` : ""}. Published by {t.publishedByEmail} under {t.approvalRef}{t.historicalApprovalId && `, backdated with ${t.historicalApprovalId}`}.{t.readinessAck && ` Data readiness acknowledged: “${t.readinessAck}”.`}</p>}
          </CardContent>
        </Card>
      )}

      {q.data && t?.open && (q.data.problems.length > 0 || q.data.warnings.length > 0) && t.status !== "draft" && (
        <Card><CardContent className="space-y-1 pt-4 text-sm">{q.data.problems.map((p, i) => <p key={i} className="flex gap-2 text-destructive"><AlertTriangle className="h-4 w-4" />{p.message}</p>)}{q.data.warnings.map((p, i) => <p key={i} className="flex gap-2 text-amber-400"><AlertTriangle className="h-4 w-4" />{p.message}</p>)}</CardContent></Card>
      )}

      {t && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">Review and publication</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p className="text-muted-foreground">Needs {t.review?.approvalsRequired ?? 1} independent review{(t.review?.approvalsRequired ?? 1) > 1 ? "s" : ""}; the author can neither review nor publish it. {(t.reviews ?? []).length > 0 && <>Reviewed by {t.reviews.map((r) => `${r.email} (${when(r.at)}: ${r.note})`).join("; ")}.</>}</p>
            <Field label="Note or reason"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="At least 10 characters" /></Field>
            <div className="flex flex-wrap gap-2">
              {t.status === "draft" && perms.has("template.edit") && !demo && <Button size="sm" onClick={() => submit.mutate(undefined)}>Submit for review</Button>}
              {t.status === "in_review" && perms.has("template.review") && !authored && <><Button size="sm" onClick={() => review.mutate("approve")}>Approve</Button><Button size="sm" variant="outline" onClick={() => review.mutate("reject")}>Send back</Button></>}
              {t.open && t.status === "draft" && perms.has("template.edit") && <Button size="sm" variant="outline" onClick={() => discard.mutate(undefined)}>Discard draft</Button>}
              {t.live && perms.has("template.publish") && <Button size="sm" variant="outline" onClick={() => retire.mutate(undefined)}>Retire from the day below</Button>}
            </div>
            {t.status === "approved" && perms.has("template.publish") && !authored && !demo && (
              <div className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
                <Field label="In force from"><Input type="date" value={pub.effectiveFrom} onChange={(e) => setPub({ ...pub, effectiveFrom: e.target.value })} /></Field>
                <Field label="Management approval reference"><Input value={pub.approvalRef} onChange={(e) => setPub({ ...pub, approvalRef: e.target.value })} /></Field>
                <Field label="Reason"><Input value={pub.reason} onChange={(e) => setPub({ ...pub, reason: e.target.value })} /></Field>
                <Field label="Verified approval (only for a past start)"><Input value={pub.historicalApprovalId} onChange={(e) => setPub({ ...pub, historicalApprovalId: e.target.value })} placeholder="CA-…" /></Field>
                <Field label="If data isn't ready: what you accept, and why (10+ characters)" className="sm:col-span-2"><Input value={pub.readinessAck} onChange={(e) => setPub({ ...pub, readinessAck: e.target.value })} /></Field>
                <div><Button size="sm" onClick={() => publish.mutate(undefined)}>Publish</Button></div>
              </div>
            )}
            {(t.live || t.status === "retired") && perms.has("template.create") && (
              <div className="flex items-end gap-2"><Field label="Clone as a new template (code), or leave empty for a new version"><Input value={cloneCode} onChange={(e) => setCloneCode(e.target.value.toUpperCase())} /></Field><Button size="sm" variant="outline" onClick={() => clone.mutate(undefined)}>Clone</Button></div>
            )}
          </CardContent>
        </Card>
      )}

      {q.data && (
        <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><GitCompare className="h-4 w-4" />Versions and comparison</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <table className="w-full text-sm"><tbody>{q.data.versions.map((v) => (
              <tr key={v._id} className="border-b last:border-0"><td className="py-1"><a className="font-mono text-xs hover:underline" href={`/dpms/scorecards/templates/${v._id}`}>{v.versionId}</a></td><td className="py-1"><Badge variant={TEMPLATE_STATUS_VARIANT[v.status]}>{v.status.replace("_", " ")}</Badge></td><td className="py-1 text-xs">{v.effectiveFrom ? `from ${dubaiDay(v.effectiveFrom)}` : ""}{v.clonedFrom && ` · cloned from ${v.clonedFrom.versionId}`}</td><td className="py-1 text-xs text-muted-foreground">{v.changeReason}</td></tr>
            ))}</tbody></table>
            {q.data.versions.length > 1 && (
              <div className="flex flex-wrap items-end gap-2">
                <select className={selectClass} value={cmp.a} onChange={(e) => setCmp({ ...cmp, a: e.target.value })} aria-label="From version"><option value="">From…</option>{q.data.versions.map((v) => <option key={v._id} value={v._id}>{v.versionId}</option>)}</select>
                <select className={selectClass} value={cmp.b} onChange={(e) => setCmp({ ...cmp, b: e.target.value })} aria-label="To version"><option value="">To…</option>{q.data.versions.map((v) => <option key={v._id} value={v._id}>{v.versionId}</option>)}</select>
              </div>
            )}
            {compare.data && (
              <table className="w-full text-xs"><thead><tr className="border-b text-left text-muted-foreground"><th className="py-1 font-normal">What</th><th className="py-1 font-normal">{compare.data.from}</th><th className="py-1 font-normal">{compare.data.to}</th></tr></thead>
                <tbody>{compare.data.changes.map((c) => <tr key={c.field} className="border-b align-top last:border-0"><td className="py-1 font-mono">{c.field}</td><td className="py-1">{showDefValue(c.field, c.from)}</td><td className="py-1">{showDefValue(c.field, c.to)}</td></tr>)}</tbody></table>
            )}
          </CardContent>
        </Card>
      )}

      {perms.has("template.history") && audit.data && (
        <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><History className="h-4 w-4" />Audit</CardTitle></CardHeader><CardContent><AuditList items={audit.data.items} compact /><Pager data={audit.data} onPage={setAuditPage} /></CardContent></Card>
      )}
    </div>
  );
}
