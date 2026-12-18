"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, Plus, Search, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { selectClass } from "@/components/dpms/parts";
import { get } from "@/components/dpms/api";
import { Field, post, put } from "@/components/dpms/dataParts";
import { cn } from "@/lib/utils";
import { targetText, useScWrite, type Options, type Problem, type Readiness, type TemplateDraft, type TemplateItem } from "@/components/dpms/scorecardApi";

/*
 * The scorecard template builder (Task 06): steps for the basics, the KPIs, categories and weights, targets and the
 * rules. Every check is the server's (POST /scorecards/templates/validate), run as you edit; an incomplete draft
 * saves with its problems shown, and only the server decides what may be submitted or published.
 */
const STEPS = ["Basics", "KPIs", "Categories and weights", "Targets", "Rules", "Check and save"] as const;
const PALETTE = ["bg-violet-500", "bg-sky-500", "bg-emerald-500", "bg-amber-500", "bg-rose-500", "bg-teal-500", "bg-fuchsia-500", "bg-lime-500"];

/** Exact decimal sum of weight strings (4 places at most), for the bar only; the server's check is the real one. */
const sum4 = (xs: string[]) => xs.reduce((a, x) => a + Math.round((Number(x) || 0) * 10_000), 0) / 10_000;

export function TemplateBuilder({ initial, id, revision, perms, wizard = false }: { initial: TemplateDraft; id?: string; revision?: number; perms: Set<string>; wizard?: boolean }) {
  const router = useRouter();
  const [d, setD] = useState<TemplateDraft>(initial);
  const [step, setStep] = useState(0);
  const [kpiQuery, setKpiQuery] = useState("");
  const options = useQuery({ queryKey: ["dpms", "sc", "options"], queryFn: () => get<Options>("/scorecards/options") });
  const [check, setCheck] = useState<{ problems: Problem[]; warnings: Problem[]; readiness: Readiness[] | null; policy?: { policyKey: string; weightage: { total: string; tolerance: string } } } | null>(null);

  // The server checks the draft as it changes (debounced). Nothing is saved by checking.
  useEffect(() => {
    const t = setTimeout(() => { post("/scorecards/templates/validate", d).then((r) => setCheck(r.data)).catch(() => undefined); }, 400);
    return () => clearTimeout(t);
  }, [d]);

  const save = useScWrite(async () => {
    if (id) return put(`/scorecards/templates/${id}`, { ...d, expectedRevision: revision });
    const r = await post("/scorecards/templates", d);
    router.push(`/dpms/scorecards/templates/${r.data.template._id}`);
    return r;
  }, id ? "Draft saved" : "Draft created: it shows what is left before review");

  const kpis = options.data?.kpis ?? [];
  const liveKpis = useMemo(() => {
    const seen = new Set<string>();
    return kpis.filter((k) => (k.live || k.status === "published") && !seen.has(k.code) && seen.add(k.code));
  }, [kpis]);
  const kpiOf = (code: string) => liveKpis.find((k) => k.code === code);
  const total = check?.policy?.weightage?.total ?? "100";
  const catTotal = sum4(d.categories.map((c) => c.weight));
  const setItem = (i: number, patch: Partial<TemplateItem>) => setD({ ...d, items: d.items.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const move = <T,>(xs: T[], i: number, by: number) => { const ys = [...xs]; const [x] = ys.splice(i, 1); ys.splice(Math.max(0, Math.min(ys.length, i + by)), 0, x); return ys; };
  const problemsFor = (prefix: string) => (check?.problems ?? []).filter((p) => (p.path ?? p.field ?? "").startsWith(prefix));
  const canEdit = id ? perms.has("template.edit") : perms.has("template.create");

  return (
    <div className="space-y-4">
      {wizard && (
        <ol className="flex flex-wrap gap-2 text-xs">
          {STEPS.map((s, i) => (
            <li key={s}><button type="button" onClick={() => setStep(i)} className={cn("rounded-full border px-3 py-1", i === step ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground")}>{i + 1}. {s}</button></li>
          ))}
        </ol>
      )}

      {(!wizard || step === 0) && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">Basics</CardTitle></CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-3">
            <Field label="Permanent code"><Input value={d.code} disabled={!!id} onChange={(e) => setD({ ...d, code: e.target.value.toUpperCase() })} placeholder="e.g. TPL_SALES_EXEC" /></Field>
            <Field label="Name"><Input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} /></Field>
            <Field label="Assessment level"><select className={selectClass} value={d.level} onChange={(e) => setD({ ...d, level: e.target.value })}>{(options.data?.levels ?? ["EMPLOYEE"]).map((l) => <option key={l} value={l}>{l.toLowerCase()}</option>)}</select></Field>
            <Field label="Description" className="sm:col-span-2"><Input value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></Field>
            <Field label="Frequency"><select className={selectClass} value={d.frequency} onChange={(e) => setD({ ...d, frequency: e.target.value })}>{(options.data?.frequencies ?? ["MONTHLY"]).map((f) => <option key={f} value={f}>{f.toLowerCase()}</option>)}</select></Field>
            <Field label="Owner"><select className={selectClass} value={d.ownerScopeType} onChange={(e) => setD({ ...d, ownerScopeType: e.target.value, ownerScope: e.target.value === "GROUP" ? null : d.ownerScope })}><option value="GROUP">Group-wide</option><option value="COMPANY">One company</option><option value="DEPARTMENT">One department</option></select></Field>
            {d.ownerScopeType !== "GROUP" && <Field label="Owner unit id"><Input value={d.ownerScope ?? ""} onChange={(e) => setD({ ...d, ownerScope: e.target.value })} placeholder="HRMS company or department id" /></Field>}
            <Field label="Only for designations (optional)"><select multiple className={cn(selectClass, "h-24")} value={d.designations} onChange={(e) => setD({ ...d, designations: Array.from(e.target.selectedOptions).map((o) => o.value) })}>{(options.data?.designations ?? []).map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</select></Field>
            <p className="text-xs text-muted-foreground sm:col-span-3">Cadres can&apos;t be used yet: HRMS has no cadre master (DEP-04). Templates are never built in per department: each one is created here, reviewed and published.</p>
          </CardContent>
        </Card>
      )}

      {(!wizard || step === 1) && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">KPI selector</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="relative"><Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" /><Input className="pl-8" value={kpiQuery} onChange={(e) => setKpiQuery(e.target.value)} placeholder="Search published KPIs by code, name or category" /></div>
            <div className="max-h-64 overflow-y-auto rounded-md border">
              {liveKpis.filter((k) => `${k.code} ${k.name} ${k.category}`.toLowerCase().includes(kpiQuery.toLowerCase())).map((k) => {
                const inUse = d.items.some((i) => i.kpi === k.code);
                const fits = k.levels.includes(d.level);
                return (
                  <div key={k.code} className="flex items-center justify-between gap-3 border-b px-3 py-2 text-sm last:border-0">
                    <div><span className="font-mono text-xs">{k.code}</span> <span>{k.name}</span><div className="text-xs text-muted-foreground">{k.category} · {k.unit} · {k.direction.toLowerCase()} is better · target {targetText(k.target)} · {k.versionId}{!fits && <span className="text-amber-400"> · not assessed at {d.level.toLowerCase()} level</span>}</div></div>
                    <Button size="sm" variant="outline" disabled={inUse || !canEdit} onClick={() => setD({ ...d, items: [...d.items, { kpi: k.code, category: d.categories[0]?.key ?? "", weight: "0", maxPoints: "0", mandatory: true, target: null }] })}>{inUse ? "Added" : <><Plus className="mr-1 h-3 w-3" />Add</>}</Button>
                  </div>
                );
              })}
              {!liveKpis.length && <p className="p-3 text-sm text-muted-foreground">No KPI is published yet. Demonstration KPIs ({options.data?.demonstrationKpis.length ?? 0}) can&apos;t be used: they are never published.</p>}
            </div>
          </CardContent>
        </Card>
      )}

      {(!wizard || step === 2) && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">Categories and weights</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div>
              <div className="mb-1 flex justify-between text-xs text-muted-foreground"><span>Category weights</span><span className={catTotal === Number(total) ? "text-emerald-400" : "text-amber-400"}>{catTotal} of {total}</span></div>
              <div className="flex h-4 overflow-hidden rounded-full bg-muted" aria-label="Weight bar">
                {d.categories.map((c, i) => <div key={c.key} title={`${c.name}: ${c.weight}`} className={PALETTE[i % PALETTE.length]} style={{ width: `${Math.max(0, Number(c.weight) || 0)}%` }} />)}
              </div>
            </div>
            {d.categories.map((c, ci) => {
              const its = d.items.map((x, i) => ({ x, i })).filter(({ x }) => x.category === c.key);
              const inCat = sum4(its.map(({ x }) => x.weight));
              return (
                <div key={ci} className="rounded-md border p-3">
                  <div className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_120px_auto]">
                    <Field label="Key"><Input value={c.key} onChange={(e) => { const key = e.target.value.toUpperCase(); setD({ ...d, categories: d.categories.map((x, j) => (j === ci ? { ...x, key } : x)), items: d.items.map((x) => (x.category === c.key ? { ...x, category: key } : x)) }); }} /></Field>
                    <Field label="Name"><Input value={c.name} onChange={(e) => setD({ ...d, categories: d.categories.map((x, j) => (j === ci ? { ...x, name: e.target.value } : x)) })} /></Field>
                    <Field label="Weight"><Input inputMode="decimal" value={c.weight} onChange={(e) => setD({ ...d, categories: d.categories.map((x, j) => (j === ci ? { ...x, weight: e.target.value } : x)) })} /></Field>
                    <div className="flex gap-1"><Button size="icon" variant="ghost" aria-label="Move up" onClick={() => setD({ ...d, categories: move(d.categories, ci, -1) })}><ArrowUp className="h-4 w-4" /></Button><Button size="icon" variant="ghost" aria-label="Move down" onClick={() => setD({ ...d, categories: move(d.categories, ci, 1) })}><ArrowDown className="h-4 w-4" /></Button><Button size="icon" variant="ghost" aria-label="Remove category" onClick={() => setD({ ...d, categories: d.categories.filter((_, j) => j !== ci) })}><Trash2 className="h-4 w-4" /></Button></div>
                  </div>
                  <div className={cn("mt-2 text-xs", inCat === Number(c.weight) ? "text-muted-foreground" : "text-amber-400")}>KPIs in this category: {inCat} of {c.weight || 0}</div>
                  {its.map(({ x, i }) => (
                    <div key={x.kpi} className="mt-2 grid items-end gap-2 sm:grid-cols-[1.5fr_1fr_100px_100px_auto_auto]">
                      <div className="text-sm"><span className="font-mono text-xs">{x.kpi}</span><div className="text-xs text-muted-foreground">{kpiOf(x.kpi)?.name ?? "not a published KPI"}</div></div>
                      <Field label="Category"><select className={selectClass} value={x.category} onChange={(e) => setItem(i, { category: e.target.value })}>{d.categories.map((cc) => <option key={cc.key} value={cc.key}>{cc.name || cc.key}</option>)}</select></Field>
                      <Field label="Weight"><Input inputMode="decimal" value={x.weight} onChange={(e) => setItem(i, { weight: e.target.value, maxPoints: x.maxPoints === x.weight ? e.target.value : x.maxPoints })} /></Field>
                      <Field label="Max points"><Input inputMode="decimal" value={x.maxPoints} onChange={(e) => setItem(i, { maxPoints: e.target.value })} /></Field>
                      <label className="flex items-center gap-1 pb-2 text-xs"><input type="checkbox" checked={x.mandatory} onChange={(e) => setItem(i, { mandatory: e.target.checked })} /> mandatory</label>
                      <div className="flex"><Button size="icon" variant="ghost" aria-label="Move up" onClick={() => setD({ ...d, items: move(d.items, i, -1) })}><ArrowUp className="h-4 w-4" /></Button><Button size="icon" variant="ghost" aria-label="Remove KPI" onClick={() => setD({ ...d, items: d.items.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button></div>
                    </div>
                  ))}
                </div>
              );
            })}
            <Button size="sm" variant="outline" onClick={() => setD({ ...d, categories: [...d.categories, { key: `CAT${d.categories.length + 1}`, name: "New category", weight: "0" }] })}><Plus className="mr-1 h-3 w-3" />Add a category</Button>
            <p className="text-xs text-muted-foreground">Weights are exact decimals (up to 4 places) and must add up to the policy&apos;s {total}, within its tolerance. A KPI without data never hands its weight to the others.</p>
          </CardContent>
        </Card>
      )}

      {(!wizard || step === 3) && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">Targets</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {!d.items.length && <p className="text-sm text-muted-foreground">Add KPIs first.</p>}
            {d.items.map((x, i) => {
              const k = kpiOf(x.kpi);
              const own = !!x.target;
              return (
                <div key={x.kpi} className="grid items-end gap-2 rounded-md border p-2 sm:grid-cols-[1.5fr_1fr_1fr_1fr]">
                  <div className="text-sm"><span className="font-mono text-xs">{x.kpi}</span><div className="text-xs text-muted-foreground">KPI&apos;s published target: {targetText(k?.target)}</div></div>
                  <Field label="Target"><select className={selectClass} value={own ? x.target!.type : ""} onChange={(e) => setItem(i, { target: e.target.value ? { type: e.target.value, value: x.target?.value ?? "" } : null })}><option value="">The KPI&apos;s own</option>{["FIXED", "PERCENTAGE", "MIN_THRESHOLD", "MAX_THRESHOLD", "RANGE", "ZERO_TOLERANCE"].map((t) => <option key={t} value={t}>{t.toLowerCase().replace(/_/g, " ")}</option>)}</select></Field>
                  {own && x.target!.type === "RANGE" ? <>
                    <Field label="From"><Input value={x.target!.min ?? ""} onChange={(e) => setItem(i, { target: { ...x.target!, min: e.target.value } })} /></Field>
                    <Field label="To"><Input value={x.target!.max ?? ""} onChange={(e) => setItem(i, { target: { ...x.target!, max: e.target.value } })} /></Field>
                  </> : own && x.target!.type !== "ZERO_TOLERANCE" ? <Field label="Value"><Input value={x.target!.value ?? ""} onChange={(e) => setItem(i, { target: { ...x.target!, value: e.target.value } })} /></Field> : <div />}
                  {problemsFor(`items.${x.kpi}`).map((p, j) => <p key={j} className="text-xs text-destructive sm:col-span-4">{p.message}</p>)}
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {(!wizard || step === 4) && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">Rules: data, review and the period</CardTitle></CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-3">
            <Field label="Share of weight that must have data (%)"><Input inputMode="numeric" value={String(d.requirements.minWeightWithDataPercent)} onChange={(e) => setD({ ...d, requirements: { ...d.requirements, minWeightWithDataPercent: Number(e.target.value) } })} /></Field>
            <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" checked={d.requirements.mandatoryNeedData} onChange={(e) => setD({ ...d, requirements: { ...d.requirements, mandatoryNeedData: e.target.checked } })} /> Mandatory KPIs need data</label>
            <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" checked={d.requirements.allowProvisionalHistory} onChange={(e) => setD({ ...d, requirements: { ...d.requirements, allowProvisionalHistory: e.target.checked } })} /> A provisional HRMS history may be used</label>
            <Field label="Independent reviewers"><select className={selectClass} value={d.review.approvalsRequired} onChange={(e) => setD({ ...d, review: { ...d.review, approvalsRequired: Number(e.target.value) } })}><option value={1}>One</option><option value={2}>Two</option></select></Field>
            <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" checked={d.review.assignmentApproval} onChange={(e) => setD({ ...d, review: { ...d.review, assignmentApproval: e.target.checked } })} /> Every assignment needs a second person</label>
            <div />
            <Field label="Minimum days in a period"><Input inputMode="numeric" value={String(d.periodRules.minDaysInPeriod)} onChange={(e) => setD({ ...d, periodRules: { ...d.periodRules, minDaysInPeriod: Number(e.target.value) } })} /></Field>
            <Field label="Part periods"><select className={selectClass} value={d.periodRules.prorate} onChange={(e) => setD({ ...d, periodRules: { ...d.periodRules, prorate: e.target.value } })}><option value="NONE">Not pro-rated</option><option value="BY_DAYS">Pro-rated by days</option></select></Field>
            <Field label="A change mid-period"><select className={selectClass} value={d.periodRules.midPeriodChange} onChange={(e) => setD({ ...d, periodRules: { ...d.periodRules, midPeriodChange: e.target.value } })}><option value="SPLIT">Splits the period</option><option value="BLOCK">Blocks the period</option></select></Field>
            <p className="text-xs text-muted-foreground sm:col-span-3">These are prepared for scoring (Task 07). Nothing is scored here.</p>
          </CardContent>
        </Card>
      )}

      {(!wizard || step === 5) && (
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">Checks {check?.policy && <span className="text-xs font-normal text-muted-foreground">against policy {check.policy.policyKey}</span>}</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {check && !check.problems.length && <p className="flex items-center gap-2 text-emerald-400"><CheckCircle2 className="h-4 w-4" />No problems: it can go to review.</p>}
            {check?.problems.map((p, i) => <p key={i} className="flex gap-2 text-destructive"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{p.message}</p>)}
            {check?.warnings.map((p, i) => <p key={i} className="flex gap-2 text-amber-400"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{p.message}</p>)}
            {check?.readiness && check.readiness.length > 0 && <div className="flex flex-wrap gap-1 pt-1">{check.readiness.map((r) => <Badge key={`${r.kpi}-${r.metric}`} variant={r.ready ? "success" : "warning"}>{r.metric}: {r.ready ? "data ready" : "no complete data yet"}</Badge>)}</div>}
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap gap-2">
        {wizard && step > 0 && <Button variant="outline" size="sm" onClick={() => setStep(step - 1)}>Back</Button>}
        {wizard && step < STEPS.length - 1 && <Button variant="outline" size="sm" onClick={() => setStep(step + 1)}>Next</Button>}
        {canEdit && <Button size="sm" disabled={save.isPending} onClick={() => save.mutate(undefined)}>{id ? "Save draft" : "Save as draft"}</Button>}
      </div>
    </div>
  );
}
