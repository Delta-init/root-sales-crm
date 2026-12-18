"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BadgeCheck, FileSignature } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, Notice, PageHeader, QueryState, selectClass } from "@/components/dpms/parts";
import { get, when, type Me } from "@/components/dpms/api";
import { Field, FormCard, post, useWrite } from "@/components/dpms/dataParts";

/*
 * DPMS change approvals (Task 05 review, A2 and A4). A typed reference isn't evidence: one person records what
 * management decided, and a different person verifies it before it authorizes anything. Every decision is the
 * server's; this screen only shows and sends.
 */
interface Approval {
  _id: string; approvalId: string; kind: "HISTORICAL_CHANGE" | "GAP_ELIGIBILITY"; subjectType: string; subjectCode: string; subjectVersionId: string;
  metric: string; earliestDay: string; decisionRef: string; description: string; status: string;
  recordedByEmail: string; recordedAt: string; verifiedByEmail: string; verifiedAt: string | null; verifyNote: string; usedFor: string; usedAt: string | null; revokeReason: string;
}
const STATUS: Record<string, "secondary" | "success" | "destructive" | "outline" | "warning"> = { RECORDED: "warning", VERIFIED: "success", REJECTED: "destructive", USED: "secondary", REVOKED: "outline" };
const KIND: Record<string, string> = { HISTORICAL_CHANGE: "Historical change", GAP_ELIGIBILITY: "Accepted gap: official eligibility" };

export default function ApprovalsPage() {
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  const perms = new Set(me.data?.permissions ?? []);
  const [kind, setKind] = useState("");
  const list = useQuery({ queryKey: ["dpms", "approvals", kind], queryFn: () => get<Approval[]>("/approvals", { kind: kind || undefined }) });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ kind: "HISTORICAL_CHANGE", subjectType: "kpi", subjectCode: "", subjectVersionId: "", earliestDay: "", batch: "", metric: "", decisionRef: "", description: "" });
  const record = useWrite(() => post("/approvals", f.kind === "GAP_ELIGIBILITY" ? { ...f, subjectType: "batch_metric" } : f), "Recorded: it authorizes nothing until someone else verifies it");
  const [note, setNote] = useState<Record<string, string>>({});
  const decide = useWrite((x: { id: string; decision: string }) => post(`/approvals/${x.id}/verify`, { decision: x.decision, note: note[x.id] ?? "" }), "Decision recorded");
  const mine = (me.data?.principal.email ?? "").toLowerCase();
  return (
    <div className="space-y-6">
      <PageHeader icon={FileSignature} title="Change approvals" description="Management decisions recorded as evidence: a backdated KPI, template, assignment or override, and data from accepted coverage gaps counting officially. One person records, another verifies.">
        {perms.has("approval.record") && <Button size="sm" onClick={() => setOpen(true)}>Record an approval</Button>}
      </PageHeader>
      <Notice icon={BadgeCheck} title="A reference you type is not an approval">
        Only a <b>verified</b> record authorizes a change. Whoever recorded it can&apos;t verify it, and whoever makes the change can&apos;t have verified it. A historical-change approval names its subject and earliest day, and is used once. Whoever accepted a coverage gap can&apos;t record or verify its official eligibility.
      </Notice>
      {open && (
        <FormCard title="Record a management approval" onClose={() => setOpen(false)}>
          <div className="space-y-3 md:col-span-2">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Kind"><select className={selectClass} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="HISTORICAL_CHANGE">Historical change (a start date in the past)</option><option value="GAP_ELIGIBILITY">Accepted gap may count officially</option></select></Field>
            {f.kind === "HISTORICAL_CHANGE" ? <>
              <Field label="Subject"><select className={selectClass} value={f.subjectType} onChange={(e) => setF({ ...f, subjectType: e.target.value })}><option value="kpi">KPI</option><option value="template">Scorecard template</option><option value="plan_assignment">Plan assignment</option><option value="plan_override">Target or weight override</option></select></Field>
              <Field label="Code or id"><Input value={f.subjectCode} onChange={(e) => setF({ ...f, subjectCode: e.target.value })} placeholder="e.g. MKT_CPL" /></Field>
              <Field label="Exact version (optional)"><Input value={f.subjectVersionId} onChange={(e) => setF({ ...f, subjectVersionId: e.target.value })} placeholder="e.g. MKT_CPL-V2" /></Field>
              <Field label="Earliest effective day"><Input type="date" value={f.earliestDay} onChange={(e) => setF({ ...f, earliestDay: e.target.value })} /></Field>
            </> : <>
              <Field label="Batch id"><Input value={f.batch} onChange={(e) => setF({ ...f, batch: e.target.value })} placeholder="The batch's database id" /></Field>
              <Field label="Metric"><Input value={f.metric} onChange={(e) => setF({ ...f, metric: e.target.value })} placeholder="e.g. LEAD_COUNT" /></Field>
            </>}
            <Field label="Management decision reference"><Input value={f.decisionRef} onChange={(e) => setF({ ...f, decisionRef: e.target.value })} placeholder="Decision or minute number" /></Field>
            <Field label="What it decided" className="sm:col-span-2"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="At least 10 characters" /></Field>
          </div>
          <Button size="sm" className="mt-3" disabled={record.isPending} onClick={() => record.mutate(undefined, { onSuccess: () => { setOpen(false); list.refetch(); } })}>Record</Button>
        </div>
        </FormCard>
      )}
      <Card>
        <CardHeader className="flex-row items-center justify-between pb-2"><CardTitle className="text-base">Approvals</CardTitle>
          <select className={selectClass} value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind"><option value="">Every kind</option>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></CardHeader>
        <CardContent>
          <QueryState query={list} what="the approvals" retry={() => list.refetch()} />
          {list.data && !list.data.length && <EmptyState title="No approvals recorded">Record one when management has decided a historical change or an accepted gap&apos;s eligibility.</EmptyState>}
          {list.data && list.data.length > 0 && (
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3 font-normal">Approval</th><th className="py-2 pr-3 font-normal">Authorizes</th><th className="py-2 pr-3 font-normal">Decision</th><th className="py-2 pr-3 font-normal">Recorded · verified</th><th className="py-2 pr-3 font-normal">Status</th></tr></thead>
              <tbody>{list.data.map((a) => (
                <tr key={a._id} className="border-b align-top last:border-0">
                  <td className="py-2 pr-3"><span className="font-mono text-xs">{a.approvalId}</span><div className="text-xs text-muted-foreground">{KIND[a.kind]}</div></td>
                  <td className="py-2 pr-3 text-xs">{a.kind === "GAP_ELIGIBILITY" ? <>{a.metric} in {a.subjectCode}</> : <>{a.subjectType.replace("_", " ")} <span className="font-mono">{a.subjectCode}</span>{a.subjectVersionId && <> ({a.subjectVersionId})</>}<div className="text-muted-foreground">from {a.earliestDay} at the earliest</div></>}</td>
                  <td className="max-w-xs py-2 pr-3 text-xs">{a.decisionRef}<div className="text-muted-foreground">{a.description}</div></td>
                  <td className="py-2 pr-3 text-xs">{a.recordedByEmail} · {when(a.recordedAt)}{a.verifiedByEmail && <div>{a.verifiedByEmail} · {when(a.verifiedAt)}: {a.verifyNote}</div>}{a.usedFor && <div className="text-muted-foreground">used for {a.usedFor}</div>}{a.revokeReason && <div className="text-muted-foreground">revoked: {a.revokeReason}</div>}</td>
                  <td className="py-2 pr-3"><Badge variant={STATUS[a.status]}>{a.status.toLowerCase()}</Badge>
                    {a.status === "RECORDED" && perms.has("approval.verify") && a.recordedByEmail.toLowerCase() !== mine && <div className="mt-2 grid gap-1"><Input className="h-8 text-xs" placeholder="What you checked (10+ characters)" value={note[a._id] ?? ""} onChange={(e) => setNote({ ...note, [a._id]: e.target.value })} /><div className="flex gap-1"><Button size="sm" className="h-7" onClick={() => decide.mutate({ id: a._id, decision: "verify" }, { onSuccess: () => list.refetch() })}>Verify</Button><Button size="sm" variant="outline" className="h-7" onClick={() => decide.mutate({ id: a._id, decision: "reject" }, { onSuccess: () => list.refetch() })}>Reject</Button></div></div>}
                  </td>
                </tr>))}</tbody>
            </table></div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
