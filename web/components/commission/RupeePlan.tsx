"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, IndianRupee, Pencil, Plus, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, apiErrorMessage } from "@/lib/axios";
import type { CommissionSlabRow, CrmCommissionPlan, RootCommissionPlan } from "@/lib/types";

/*
 * A plan kept in rupees (the user, 2026-12-16: "Bangalore commission and salary slab same as the Sales CRM") — the
 * Banglore CRM's. It had no plan of its own to copy, so it is started here; then each course's commission for the
 * salesperson who closes it, and the salespeople's slab: the month's revenue reaching a level pays its salary and
 * that share of the commission. Team leaders are on the same slab with their own sales; there is no team leader or
 * manager commission yet. Stage 1 is the plan only: the CRM doesn't count its sales on it yet, and nobody's pay or
 * payroll changes.
 */

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const when = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Dubai" }).format(new Date(iso)) : "";

type Plans = CrmCommissionPlan[];

/** A change: then the plans as they now stand. */
function useChange(code: string, done: () => void, said: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ method, path, body }: { method: "put" | "post"; path: string; body?: unknown }) =>
      (await api[method](`/commission-plans/${code}/${path}`, body ?? {})).data.data as Plans,
    onSuccess: (data) => {
      qc.setQueryData(["commission-plans"], data);
      toast.success(said);
      done();
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not save the plan")),
  });
}

export default function RupeePlan({ plan }: { plan: CrmCommissionPlan }) {
  const root = plan.root ?? null;
  const start = useChange(plan.code, () => {}, `${plan.name}'s plan started`);
  if (!root) {
    return (
      <Card data-testid="rupee-plan-start">
        <CardContent className="space-y-3 pt-6 text-sm">
          <p className="font-medium">{plan.name} has no commission plan yet.</p>
          <p className="text-muted-foreground">
            It never had one of its own to copy, so it is started here, in rupees: every course at ₹0 until you type its commission, and the salespeople&apos;s salary slab
            (₹20,000 below ₹75,000 of revenue, up to ₹60,000 and all the commission from ₹3,00,000). Nobody&apos;s pay changes yet — the CRM doesn&apos;t count its sales on this plan until the next stage.
          </p>
          {plan.startable ? (
            <Button disabled={start.isPending} onClick={() => start.mutate({ method: "post", path: "start" })}>
              {start.isPending ? "Starting…" : `Start ${plan.name}'s plan`}
            </Button>
          ) : (
            <p className="text-muted-foreground">It can&apos;t be started from here.</p>
          )}
        </CardContent>
      </Card>
    );
  }
  return <RupeePlanView plan={plan} root={root} />;
}

function RupeePlanView({ plan, root }: { plan: CrmCommissionPlan; root: RootCommissionPlan }) {
  const [course, setCourse] = useState<RootCommissionPlan["courses"][number] | null>(null);
  const [slab, setSlab] = useState(false);
  const set = root.courses.filter((c) => c.sales > 0).length;
  return (
    <div className="space-y-6" data-testid="rupee-plan">
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardContent className="pt-5">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Currency</p>
            <p className="mt-1 flex items-center gap-1 text-lg font-semibold"><IndianRupee className="h-4 w-4" /> Rupees — every figure here</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-5">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Who earns</p>
            <p className="mt-1 text-sm">{plan.tlRuleLabel}. Team leaders are on the salespeople&apos;s slab with their own sales.</p>
          </CardContent>
        </Card>
        <Card className="border-amber-500/40 bg-amber-500/5">
          <CardContent className="flex gap-2 pt-5 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <p>The plan only, for now: {plan.name} doesn&apos;t count its sales on it yet, so nobody&apos;s pay or payroll changes.</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-baseline justify-between gap-2 text-base">
            <span>Per course, for each sale — to the salesperson who closes it</span>
            <span className="shrink-0 text-sm font-normal text-muted-foreground">{set} of {root.courses.length} set</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {root.courses.length === 0 ? (
            <p className="text-sm text-muted-foreground">{plan.available ? "The CRM has no courses." : "The CRM's courses can't be read right now."}</p>
          ) : (
            <table className="w-full min-w-[520px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="pb-2 pr-3 font-medium">Course</th>
                  <th className="pb-2 pr-3 font-medium">Fee</th>
                  <th className="pb-2 pr-3 text-right font-medium">Salesperson</th>
                  <th className="pb-2 text-right font-medium" />
                </tr>
              </thead>
              <tbody>
                {root.courses.map((c) => (
                  <tr key={c.id} className="border-b border-border/50 last:border-0">
                    <td className="py-2.5 pr-3">
                      <span className="font-medium">{c.name}</span>
                      {c.status && c.status !== "active" && <Badge variant="outline" className="ml-2 text-[10px]">{c.status}</Badge>}
                      {!c.inCrm && <span className="block text-[11px] text-muted-foreground">No longer in the CRM</span>}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-3 text-muted-foreground">{c.fee ? rupees(c.fee) : "—"}</td>
                    <td className="whitespace-nowrap py-2.5 pr-3 text-right">{c.sales ? rupees(c.sales) : <span className="text-muted-foreground">₹0</span>}</td>
                    <td className="py-2.5 text-right">
                      <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setCourse(c)} aria-label={`Edit ${c.name}`}><Pencil className="h-3.5 w-3.5" /></Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-baseline justify-between gap-2 text-base">
            <span>Salespeople&apos;s salary slab</span>
            <Button size="sm" variant="outline" onClick={() => setSlab(true)}><Pencil className="mr-1 h-3.5 w-3.5" /> Edit slab</Button>
          </CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <p className="mb-2 text-xs text-muted-foreground">
            The month&apos;s revenue (money received on approved sales) reaches a level; the level pays its salary and that share of the month&apos;s commission.
          </p>
          <table className="w-full text-sm" data-testid="rupee-slab">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th className="pb-2 pr-3 font-medium">Monthly revenue</th>
                <th className="pb-2 pr-3 text-right font-medium">Monthly salary</th>
                <th className="pb-2 text-right font-medium">Commission paid</th>
              </tr>
            </thead>
            <tbody>
              {[...root.slabs.sales].reverse().map((s, i, all) => {
                const above = i > 0 ? all[i - 1]!.target : null;
                const range = above === null ? `${rupees(s.target)} and above` : s.target === 0 ? `Below ${rupees(above)}` : `${rupees(s.target)} – ${rupees(above - 1)}`;
                return (
                  <tr key={s.name + s.target} className="border-b border-border/50 last:border-0">
                    <td className="py-2 pr-3">{range}</td>
                    <td className="py-2 pr-3 text-right font-semibold">{rupees(s.salary)}</td>
                    <td className="py-2 text-right">{s.percent}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {root.slabs.updatedByEmail && (
            <p className="mt-2 text-xs text-muted-foreground">Last changed {when(root.slabs.updatedAt)} by {root.slabs.updatedByEmail}</p>
          )}
        </CardContent>
      </Card>

      {root.changes.length > 0 && (
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-base">Recent changes</CardTitle></CardHeader>
          <CardContent className="space-y-1.5 text-sm">
            {root.changes.map((c, i) => (
              <p key={i}><span className="text-muted-foreground">{when(c.at)} · {c.by}</span> — {c.detail}</p>
            ))}
          </CardContent>
        </Card>
      )}

      {course && <RupeeCourseDialog code={plan.code} course={course} onClose={() => setCourse(null)} />}
      {slab && <RupeeSlabDialog code={plan.code} rows={root.slabs.sales} onClose={() => setSlab(false)} />}
    </div>
  );
}

function RupeeCourseDialog({ code, course, onClose }: { code: string; course: RootCommissionPlan["courses"][number]; onClose: () => void }) {
  const [sales, setSales] = useState(String(course.sales || ""));
  const save = useChange(code, onClose, "Commission plan saved");
  const n = sales.trim() === "" ? 0 : Number(sales);
  const problem = !Number.isFinite(n) || n < 0 ? "The amount is ₹0 or more" : n > 1_000_000 ? "At most ₹10,00,000" : null;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{course.name}</DialogTitle>
          <DialogDescription>What a sale of this course pays the salesperson who closes it, in rupees. Sales already counted keep theirs.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="rupee-sales">Salesperson (₹)</Label>
          <Input id="rupee-sales" inputMode="decimal" value={sales} onChange={(e) => setSales(e.target.value)} placeholder="0" />
        </div>
        {problem && <p className="text-sm text-destructive">{problem}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!!problem || save.isPending}
            onClick={() => save.mutate({ method: "put", path: `courses/${course.id}`, body: { sales: n, tl: 0, sm: 0, creditUsd: 0 } })}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RupeeSlabDialog({ code, rows, onClose }: { code: string; rows: CommissionSlabRow[]; onClose: () => void }) {
  const [list, setList] = useState(rows.map((r) => ({ name: r.name, target: String(r.target), salary: String(r.salary), percent: String(r.percent) })));
  const save = useChange(code, onClose, "Commission plan saved");
  const parsed = list.map((r) => ({ name: r.name.trim(), target: Number(r.target), salary: Number(r.salary), percent: Number(r.percent) }));
  const problem = !parsed.length ? "A slab needs its base row"
    : parsed.some((r) => !r.name) ? "Each level needs a name"
    : parsed.some((r) => [r.target, r.salary, r.percent].some((x) => !Number.isFinite(x) || x < 0) || r.percent > 100) ? "Amounts are 0 or more; the percent at most 100"
    : parsed[0]!.target !== 0 ? "The first row is the base: its revenue must be 0"
    : parsed.some((r, i) => i > 0 && !(r.target > parsed[i - 1]!.target)) ? "Each level's revenue must be higher than the one before"
    : null;
  const set = (i: number, k: "name" | "target" | "salary" | "percent", v: string) => setList((l) => l.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Salespeople&apos;s salary slab (₹)</DialogTitle>
          <DialogDescription>
            From what monthly revenue each level starts, its salary and the share of commission it pays. The change is in force from this month; past months keep their slab.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <div className="grid grid-cols-[1fr_1fr_1fr_80px_32px] gap-2 text-xs text-muted-foreground">
            <span>Level</span><span>Revenue from (₹)</span><span>Salary (₹)</span><span>Percent</span><span />
          </div>
          {list.map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_1fr_80px_32px] gap-2">
              <Input aria-label="Level" value={r.name} onChange={(e) => set(i, "name", e.target.value)} />
              <Input aria-label="Revenue from" inputMode="decimal" value={r.target} disabled={i === 0} onChange={(e) => set(i, "target", e.target.value)} />
              <Input aria-label="Salary" inputMode="decimal" value={r.salary} onChange={(e) => set(i, "salary", e.target.value)} />
              <Input aria-label="Percent" inputMode="decimal" value={r.percent} onChange={(e) => set(i, "percent", e.target.value)} />
              <Button size="sm" variant="ghost" className="h-9 px-2" disabled={i === 0} aria-label="Remove level"
                onClick={() => setList((l) => l.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>
            </div>
          ))}
          <Button size="sm" variant="outline" disabled={list.length >= 12}
            onClick={() => setList((l) => [...l, { name: "", target: "", salary: "", percent: "" }])}><Plus className="mr-1 h-3.5 w-3.5" /> Add a level</Button>
        </div>
        {problem && <p className="text-sm text-destructive">{problem}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!!problem || save.isPending} onClick={() => save.mutate({ method: "put", path: "slabs/sales", body: { rows: parsed } })}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
