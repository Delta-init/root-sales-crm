"use client";

/*
 * DPMS Task 05: the KPI creation wizard. Eight plain steps; the server checks the whole definition as you go and
 * lists every problem where it belongs. Saving keeps a draft (problems and all); only a draft without problems can
 * go to review.
 */
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, ChevronLeft, ChevronRight, Save, Send } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, apiErrorMessage } from "@/lib/axios";
import { cn } from "@/lib/utils";
import { selectClass } from "@/components/dpms/parts";
import { Field } from "@/components/dpms/dataParts";
import { get, type Facets } from "@/components/dpms/api";
import { FormulaBuilder, MetricCatalogue, RequirementsEditor, ScoringEditor, Simulator, TargetEditor } from "@/components/dpms/kpiBuilder";
import { AGG_LABEL, render, type Definition, type KpiOptions, type Node, type Problem } from "@/components/dpms/kpiApi";

const STEPS = [
  { key: "basics", title: "1. What it is", paths: ["name", "category", "owner", "levels", "measurementFrequency", "assessmentFrequency", "cadres", "designations", "code"] },
  { key: "metrics", title: "2. Metrics", paths: [] },
  { key: "formula", title: "3. Formula", paths: ["formula", "unit", "aggregation"] },
  { key: "target", title: "4. Target", paths: ["target", "direction"] },
  { key: "scoring", title: "5. Scoring", paths: ["scoring"] },
  { key: "quality", title: "6. Data quality", paths: ["requirements"] },
  { key: "simulate", title: "7. Try it", paths: [] },
  { key: "review", title: "8. Review", paths: [] },
] as const;

export function metricRefs(n: unknown, out: { metric: string; agg: string }[] = []): { metric: string; agg: string }[] {
  if (!n || typeof n !== "object") return out;
  const x = n as Node;
  if (x.type === "metric" && x.metric) out.push({ metric: x.metric, agg: x.agg ?? "DEFAULT" });
  for (const v of Object.values(n as object)) if (v && typeof v === "object") (Array.isArray(v) ? v : [v]).forEach((y) => metricRefs(y, out));
  return out;
}

export function KpiWizard({ initial, kpiId, revision, perms }: { initial: Definition; kpiId?: string; revision?: number; perms: Set<string> }) {
  const router = useRouter();
  const [def, setDef] = useState<Definition>(initial);
  const [step, setStep] = useState(0);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [busy, setBusy] = useState(false);
  const options = useQuery({ queryKey: ["dpms", "kpis", "options"], queryFn: () => get<KpiOptions>("/kpis/options") });
  const facets = useQuery({ queryKey: ["dpms", "facets", "today"], queryFn: () => get<Facets>("/facets") });
  const set = (patch: Partial<Definition>) => setDef((d) => ({ ...d, ...patch }));
  const refs = useMemo(() => metricRefs(def.formula), [def.formula]);

  // The server checks the whole definition as it changes.
  useEffect(() => {
    const t = setTimeout(() => {
      api.post("/dpms/kpis/validate", def).then((r) => setProblems(r.data.data.problems as Problem[])).catch(() => undefined);
    }, 400);
    return () => clearTimeout(t);
  }, [def]);

  const stepProblems = (i: number) => problems.filter((p) => (STEPS[i].paths as readonly string[]).some((x) => p.path === x || p.path.startsWith(`${x}.`) || p.path.startsWith(`${x}[`)));
  const save = async (submit: boolean) => {
    setBusy(true);
    try {
      let id = kpiId;
      if (id) await api.put(`/dpms/kpis/${id}`, { ...def, expectedRevision: revision });
      else id = ((await api.post("/dpms/kpis", def)).data.data as { kpi: { _id: string } }).kpi._id;
      if (submit) await api.post(`/dpms/kpis/${id}/submit`, { note: "Ready for review" });
      toast.success(submit ? "Submitted for review" : "Draft saved");
      router.push(`/dpms/kpis/${id}`);
    } catch (e) {
      const ps = (e as { response?: { data?: { problems?: Problem[] } } }).response?.data?.problems;
      if (ps) setProblems(ps);
      toast.error(apiErrorMessage(e, "Couldn't save"));
    } finally { setBusy(false); }
  };
  const o = options.data;
  if (!o) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const units = facets.data;

  return (
    <div className="grid gap-6 lg:grid-cols-[220px_1fr]">
      <nav className="space-y-1">
        {STEPS.map((s, i) => {
          const n = stepProblems(i).length;
          return (
            <button key={s.key} onClick={() => setStep(i)} className={cn("flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm", step === i ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted")}>
              {s.title}{n ? <Badge variant="warning">{n}</Badge> : i < 6 && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />}
            </button>
          );
        })}
        <p className="px-3 pt-3 text-xs text-muted-foreground">{problems.length ? `${problems.length} thing(s) to fix before review` : "No problems: ready for review"}</p>
      </nav>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">{STEPS[step].title}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {stepProblems(step).length > 0 && <ul className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-amber-700 dark:text-amber-400">{stepProblems(step).map((p, i) => <li key={i}>• {p.message}</li>)}</ul>}

          {STEPS[step].key === "basics" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="KPI code (permanent, e.g. MKT_CPL)"><Input value={def.code} disabled={!!kpiId} onChange={(e) => set({ code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "") })} /></Field>
              <Field label="Name"><Input value={def.name} onChange={(e) => set({ name: e.target.value })} placeholder="Cost per qualified lead" /></Field>
              <Field label="What it measures" className="sm:col-span-2"><Input value={def.description} onChange={(e) => set({ description: e.target.value })} /></Field>
              <Field label="Business objective" className="sm:col-span-2"><Input value={def.objective} onChange={(e) => set({ objective: e.target.value })} placeholder="Why it matters" /></Field>
              <Field label="Category"><Input value={def.category} onChange={(e) => set({ category: e.target.value })} placeholder="Marketing, Sales, HR…" /></Field>
              <Field label="KPI owner"><Input value={def.owner} onChange={(e) => set({ owner: e.target.value })} placeholder="Head of Marketing" /></Field>
              <Field label="Belongs to"><select className={cn(selectClass, "w-full")} value={def.ownerScopeType} onChange={(e) => set({ ownerScopeType: e.target.value as "GROUP", ownerScope: null })}><option value="GROUP">The whole group</option><option value="COMPANY">One company</option><option value="DEPARTMENT">One department</option></select></Field>
              {def.ownerScopeType !== "GROUP" && <Field label={def.ownerScopeType === "COMPANY" ? "Company" : "Department"}><select className={cn(selectClass, "w-full")} value={def.ownerScope ?? ""} onChange={(e) => set({ ownerScope: e.target.value || null })}><option value="">Pick</option>{(def.ownerScopeType === "COMPANY" ? units?.companies : units?.departments)?.map((u) => <option key={u.id} value={u.id}>{u.name}{u.companyName ? ` · ${u.companyName}` : ""}</option>)}</select></Field>}
              <Field label="Responsible departments" className="sm:col-span-2">
                <div className="flex flex-wrap gap-2">{units?.departments.map((u) => <label key={u.id} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={def.responsibleUnits.includes(u.id)} onChange={(e) => set({ responsibleUnits: e.target.checked ? [...def.responsibleUnits, u.id] : def.responsibleUnits.filter((x) => x !== u.id) })} />{u.name}{u.companyName ? ` (${u.companyName})` : ""}</label>)}</div>
              </Field>
              <Field label="Assessed at" className="sm:col-span-2"><div className="flex flex-wrap gap-3">{o.levels.map((l) => <label key={l} className="flex items-center gap-1 text-sm"><input type="checkbox" checked={def.levels.includes(l)} onChange={(e) => set({ levels: e.target.checked ? [...def.levels, l] : def.levels.filter((x) => x !== l) })} />{l.toLowerCase()}</label>)}</div></Field>
              <Field label="Measured"><select className={cn(selectClass, "w-full")} value={def.measurementFrequency} onChange={(e) => set({ measurementFrequency: e.target.value })}>{o.frequencies.map((f) => <option key={f}>{f}</option>)}</select></Field>
              <Field label="Assessed"><select className={cn(selectClass, "w-full")} value={def.assessmentFrequency} onChange={(e) => set({ assessmentFrequency: e.target.value })}>{o.frequencies.map((f) => <option key={f}>{f}</option>)}</select></Field>
              <Field label="Designations (optional)" className="sm:col-span-2"><div className="flex flex-wrap gap-2">{units?.designations.map((d) => <label key={d.id} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={def.designations.includes(d.name)} onChange={(e) => set({ designations: e.target.checked ? [...def.designations, d.name] : def.designations.filter((x) => x !== d.name) })} />{d.name}</label>)}</div><span className="text-[11px]">Designations are free text in HRMS (DEP-03); cadres can't be used yet (no cadre master, DEP-04).</span></Field>
            </div>
          )}

          {STEPS[step].key === "metrics" && (
            <>
              <p className="text-sm text-muted-foreground">Every figure a KPI uses comes from this registry, through the centralized data engine. A formula never reads another portal directly.</p>
              <MetricCatalogue metrics={o.metrics} used={refs.map((r) => r.metric)} />
            </>
          )}

          {STEPS[step].key === "formula" && (
            <>
              <FormulaBuilder value={def.formula} onChange={(f) => set({ formula: f })} options={o} />
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Result measured in"><select className={cn(selectClass, "w-full")} value={def.unit} onChange={(e) => set({ unit: e.target.value })}>{["percent", "number", "count", "money", "money/count", "days", "hours", "minutes", "count/days"].map((u) => <option key={u} value={u}>{u}</option>)}</select></Field>
                <Field label="Above one person (team, department, company, group)"><select className={cn(selectClass, "w-full")} value={def.aggregation.method} onChange={(e) => set({ aggregation: { ...def.aggregation, method: e.target.value } })}>{o.aggregations.map((a) => <option key={a} value={a}>{AGG_LABEL[a]}</option>)}</select></Field>
                {def.aggregation.method === "WEIGHTED_AVERAGE" && <Field label="Weighted by"><select className={cn(selectClass, "w-full")} value={def.aggregation.weightMetric ?? ""} onChange={(e) => set({ aggregation: { ...def.aggregation, weightMetric: e.target.value || null } })}><option value="">Pick a metric</option>{o.metrics.filter((m) => m.additive).map((m) => <option key={m.code}>{m.code}</option>)}</select></Field>}
              </div>
              <p className="text-xs text-muted-foreground">Ratios and percentages are always recomputed from the combined numerator and denominator at each level: a company's CPL is its total spend ÷ its total leads, never an average of people's CPLs.</p>
            </>
          )}

          {STEPS[step].key === "target" && <TargetEditor target={def.target} direction={def.direction} onChange={(t) => set({ target: t })} onDirection={(d) => set({ direction: d })} options={o} />}
          {STEPS[step].key === "scoring" && <ScoringEditor scoring={def.scoring} onChange={(s) => set({ scoring: s })} options={o} />}
          {STEPS[step].key === "quality" && <RequirementsEditor value={def.requirements} onChange={(r) => set({ requirements: r })} metrics={Array.from(new Set(refs.map((r) => r.metric)))} />}
          {STEPS[step].key === "simulate" && (perms.has("kpi.test") ? <Simulator definition={def} refs={refs} canSnapshot={perms.has("data.view")} companies={units?.companies ?? []} /> : <p className="text-sm text-muted-foreground">Testing needs the kpi.test permission.</p>)}

          {STEPS[step].key === "review" && (
            <div className="space-y-3 text-sm">
              <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[180px_1fr]">
                <dt className="text-muted-foreground">KPI</dt><dd>{def.code || "—"} · {def.name || "—"}</dd>
                <dt className="text-muted-foreground">Formula</dt><dd className="font-mono">{render(def.formula)}</dd>
                <dt className="text-muted-foreground">Target</dt><dd>{def.target.type.toLowerCase().replace(/_/g, " ")} {def.target.value ?? def.target.perWorkingDay ?? ""} · {def.direction.toLowerCase()} is better</dd>
                <dt className="text-muted-foreground">Scoring</dt><dd>{def.scoring.method.toLowerCase()} · up to {def.scoring.maxPoints} points</dd>
                <dt className="text-muted-foreground">Levels</dt><dd>{def.levels.join(", ").toLowerCase()}</dd>
              </dl>
              {problems.length ? <ul className="rounded-md border border-amber-500/40 p-3 text-amber-700 dark:text-amber-400">{problems.map((p, i) => <li key={i}>• <span className="font-mono text-xs">{p.path}</span> — {p.message}</li>)}</ul> : <p className="text-emerald-600">No problems. It can be submitted for review. A different person reviews it, and publication needs management approval.</p>}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            <Button variant="ghost" size="sm" disabled={step === 0} onClick={() => setStep(step - 1)}><ChevronLeft className="mr-1 h-4 w-4" /> Back</Button>
            {step < STEPS.length - 1 && <Button variant="outline" size="sm" onClick={() => setStep(step + 1)}>Next <ChevronRight className="ml-1 h-4 w-4" /></Button>}
            <span className="ml-auto" />
            <Button size="sm" variant="outline" disabled={busy || !def.code || !def.name} onClick={() => save(false)}><Save className="mr-1 h-4 w-4" /> Save draft</Button>
            <Button size="sm" disabled={busy || problems.length > 0 || !perms.has("kpi.edit")} onClick={() => save(true)}><Send className="mr-1 h-4 w-4" /> Save and submit for review</Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
