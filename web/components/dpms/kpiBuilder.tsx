"use client";

/*
 * DPMS Task 05: the KPI builder's parts — visual formula builder, metric picker, target, scoring and slab editors,
 * data-quality requirements, and the simulator. Plain words first: each part explains itself. The formula is built
 * as a tree of blocks (never typed as code), and every check and every number comes from the server.
 */
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { FlaskConical, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { selectClass } from "@/components/dpms/parts";
import { Field } from "@/components/dpms/dataParts";
import { api, apiErrorMessage } from "@/lib/axios";
import {
  DIRECTION_LABEL, METHOD_LABEL, STATE_LABEL, TARGET_LABEL, render,
  type Cond, type Definition, type KpiOptions, type MetricOption, type Node, type Requirements, type Scoring, type SimResult, type Slab, type Target,
} from "@/components/dpms/kpiApi";

const sel = cn(selectClass, "h-8 text-xs");
const inp = "h-8 text-xs";

/* ── Formula builder ──────────────────────────────────────────────────────── */

const BLOCKS: { type: string; label: string; make: () => Node }[] = [
  { type: "metric", label: "A metric", make: () => ({ type: "metric", metric: "", agg: "DEFAULT" }) },
  { type: "const", label: "A number", make: () => ({ type: "const", value: "", unit: "number" }) },
  { type: "ratio", label: "A ÷ B (ratio)", make: () => ({ type: "ratio", numerator: null, denominator: null }) },
  { type: "percent", label: "A as a % of B", make: () => ({ type: "percent", numerator: null, denominator: null }) },
  { type: "op:add", label: "A + B", make: () => ({ type: "op", op: "add", left: null, right: null }) },
  { type: "op:sub", label: "A − B", make: () => ({ type: "op", op: "sub", left: null, right: null }) },
  { type: "op:mul", label: "A × B", make: () => ({ type: "op", op: "mul", left: null, right: null }) },
  { type: "op:div", label: "A ÷ B", make: () => ({ type: "op", op: "div", left: null, right: null }) },
  { type: "fn:sum", label: "Sum of several", make: () => ({ type: "fn", fn: "sum", args: [null, null] }) },
  { type: "fn:avg", label: "Average of several", make: () => ({ type: "fn", fn: "avg", args: [null, null] }) },
  { type: "fn:min", label: "Smallest of several", make: () => ({ type: "fn", fn: "min", args: [null, null] }) },
  { type: "fn:max", label: "Largest of several", make: () => ({ type: "fn", fn: "max", args: [null, null] }) },
  { type: "wavg", label: "Weighted average", make: () => ({ type: "wavg", items: [{ value: null, weight: null }, { value: null, weight: null }] }) },
  { type: "if", label: "If … then … else", make: () => ({ type: "if", cond: { type: "cmp", op: "gt", left: null, right: null }, then: null, else: null }) },
  { type: "achievement", label: "Achievement % against the target", make: () => ({ type: "achievement", actual: null }) },
  { type: "target", label: "The target", make: () => ({ type: "target" }) },
  { type: "kpi", label: "Another KPI's result", make: () => ({ type: "kpi", code: "" }) },
];
const AGG_HELP: Record<string, string> = {
  DEFAULT: "as the metric defines", SUM: "total", AVG: "average", MIN: "smallest", MAX: "largest", LATEST: "latest", COUNT: "number of records",
  DISTINCT_COUNT: "number of distinct events", NUMERATOR: "summed numerator", DENOMINATOR: "summed denominator",
};

export function FormulaBuilder({ value, onChange, options }: { value: Node | null; onChange: (n: Node | null) => void; options: KpiOptions }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground">Start from:</span>
        <Button size="sm" variant="outline" onClick={() => onChange({ type: "ratio", numerator: { type: "metric", metric: "", agg: "DEFAULT" }, denominator: { type: "metric", metric: "", agg: "DEFAULT" } })}>A ÷ B</Button>
        <Button size="sm" variant="outline" onClick={() => onChange({ type: "percent", numerator: { type: "metric", metric: "", agg: "DEFAULT" }, denominator: { type: "metric", metric: "", agg: "DEFAULT" } })}>A as a % of B</Button>
        <Button size="sm" variant="outline" onClick={() => onChange({ type: "achievement", actual: { type: "metric", metric: "", agg: "DEFAULT" } })}>Achievement of A against the target</Button>
        <Button size="sm" variant="outline" onClick={() => onChange({ type: "metric", metric: "", agg: "DEFAULT" })}>One metric</Button>
        <Button size="sm" variant="ghost" onClick={() => onChange(null)}>Clear</Button>
      </div>
      <div className="rounded-md border bg-muted/20 p-3 font-mono text-sm">{render(value)}</div>
      <Block node={value} onChange={onChange} options={options} depth={0} />
    </div>
  );
}

function Block({ node, onChange, options, depth, label }: { node: Node | null; onChange: (n: Node | null) => void; options: KpiOptions; depth: number; label?: string }) {
  if (!node) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-dashed px-2 py-1.5 text-xs">
        {label && <span className="text-muted-foreground">{label}</span>}
        <select className={sel} value="" onChange={(e) => { const b = BLOCKS.find((x) => x.type === e.target.value); if (b) onChange(b.make()); }} aria-label={`Choose ${label ?? "a part"}`}>
          <option value="">Choose…</option>{BLOCKS.map((b) => <option key={b.type} value={b.type}>{b.label}</option>)}
        </select>
      </div>
    );
  }
  const child = (n: Node | null, set: (x: Node | null) => void, l: string) => <Block node={n} onChange={set} options={options} depth={depth + 1} label={l} />;
  const head = (title: string) => (
    <div className="mb-1.5 flex items-center gap-2 text-xs font-medium">
      {label && <span className="font-normal text-muted-foreground">{label}:</span>}<span>{title}</span>
      <button className="ml-auto text-muted-foreground hover:text-destructive" onClick={() => onChange(null)} aria-label="Remove"><Trash2 className="h-3.5 w-3.5" /></button>
    </div>
  );
  const box = (title: string, children: React.ReactNode) => (
    <div className={cn("rounded-md border p-2", depth % 2 ? "bg-background" : "bg-muted/10")}>{head(title)}<div className="space-y-1.5 pl-3">{children}</div></div>
  );
  switch (node.type) {
    case "metric": {
      const m = options.metrics.find((x) => x.code === node.metric);
      const aggs = ["DEFAULT", "SUM", "AVG", "MIN", "MAX", "LATEST", "COUNT", ...(m?.businessKeyed ? ["DISTINCT_COUNT"] : []), ...(m?.dataType === "RATIO" ? ["NUMERATOR", "DENOMINATOR"] : [])];
      return box("Metric", (
        <div className="flex flex-wrap items-center gap-2">
          <MetricPicker value={node.metric} metrics={options.metrics} onChange={(code) => onChange({ ...node, metric: code })} />
          <select className={sel} value={node.agg ?? "DEFAULT"} onChange={(e) => onChange({ ...node, agg: e.target.value })} aria-label="How to combine">{aggs.map((a) => <option key={a} value={a}>{AGG_HELP[a]}</option>)}</select>
          {m && <span className="text-[11px] text-muted-foreground">{m.dataType.toLowerCase()} · {m.unit} · {m.aggregation.toLowerCase().replace(/_/g, " ")}</span>}
        </div>
      ));
    }
    case "const":
      return box("Number", (
        <div className="flex gap-2"><Input className={cn(inp, "w-32")} value={node.value} onChange={(e) => onChange({ ...node, value: e.target.value })} placeholder="e.g. 100" />
          <select className={sel} value={node.unit ?? "number"} onChange={(e) => onChange({ ...node, unit: e.target.value })} aria-label="Unit">{["number", "count", "money", "percent", "days", "hours", "minutes"].map((u) => <option key={u}>{u}</option>)}</select></div>
      ));
    case "op":
      return box({ add: "Add", sub: "Subtract", mul: "Multiply", div: "Divide" }[node.op], <>{child(node.left, (x) => onChange({ ...node, left: x }), "A")}{child(node.right, (x) => onChange({ ...node, right: x }), node.op === "div" ? "B (divide by)" : "B")}</>);
    case "ratio": case "percent":
      return box(node.type === "ratio" ? "Ratio A ÷ B" : "Percentage: A as a % of B", <>{child(node.numerator, (x) => onChange({ ...node, numerator: x }), "A")}{child(node.denominator, (x) => onChange({ ...node, denominator: x }), "B")}</>);
    case "fn":
      return box(`${{ sum: "Sum", avg: "Average", min: "Smallest", max: "Largest" }[node.fn]} of`, <>
        {node.args.map((a, i) => <div key={i} className="flex items-start gap-1"><div className="flex-1">{child(a, (x) => onChange({ ...node, args: node.args.map((y, j) => (j === i ? x : y)) }), `#${i + 1}`)}</div>{node.args.length > 1 && <button className="mt-2 text-muted-foreground" onClick={() => onChange({ ...node, args: node.args.filter((_, j) => j !== i) })} aria-label="Remove value"><Trash2 className="h-3 w-3" /></button>}</div>)}
        <Button size="sm" variant="ghost" onClick={() => onChange({ ...node, args: [...node.args, null] })}><Plus className="mr-1 h-3 w-3" /> Add a value</Button>
      </>);
    case "wavg":
      return box("Weighted average", <>
        {node.items.map((it, i) => <div key={i} className="grid gap-1 sm:grid-cols-2">{child(it.value, (x) => onChange({ ...node, items: node.items.map((y, j) => (j === i ? { ...y, value: x } : y)) }), `value ${i + 1}`)}{child(it.weight, (x) => onChange({ ...node, items: node.items.map((y, j) => (j === i ? { ...y, weight: x } : y)) }), `weight ${i + 1}`)}</div>)}
        <Button size="sm" variant="ghost" onClick={() => onChange({ ...node, items: [...node.items, { value: null, weight: null }] })}><Plus className="mr-1 h-3 w-3" /> Add a value</Button>
      </>);
    case "if":
      return box("If … then … else", <>
        <CondBlock cond={node.cond} onChange={(c) => onChange({ ...node, cond: c })} options={options} depth={depth + 1} />
        {child(node.then, (x) => onChange({ ...node, then: x }), "then")}
        {child(node.else, (x) => onChange({ ...node, else: x }), "else")}
      </>);
    case "achievement":
      return box("Achievement % (actual against target, by the KPI's direction)", <>
        {child(node.actual, (x) => onChange({ ...node, actual: x }), "actual")}
        {node.target !== undefined ? child(node.target ?? null, (x) => onChange({ ...node, target: x }), "target") : <Button size="sm" variant="ghost" onClick={() => onChange({ ...node, target: null })}>Use another figure as the target (default: the KPI's target)</Button>}
      </>);
    case "target": return box("The KPI's target", <p className="text-xs text-muted-foreground">The target configured for this KPI and period.</p>);
    case "kpi": return box("Another KPI's result", <Input className={cn(inp, "w-56")} value={node.code} onChange={(e) => onChange({ ...node, code: e.target.value.toUpperCase() })} placeholder="KPI code" />);
  }
}

function CondBlock({ cond, onChange, options, depth }: { cond: Cond | null; onChange: (c: Cond | null) => void; options: KpiOptions; depth: number }) {
  if (!cond) return <select className={sel} value="" onChange={(e) => onChange(e.target.value === "cmp" ? { type: "cmp", op: "gt", left: null, right: null } : e.target.value === "not" ? { type: "not", arg: null } : { type: e.target.value as "and", args: [null, null] })} aria-label="Condition"><option value="">Choose a condition…</option><option value="cmp">Compare two values</option><option value="and">All of…</option><option value="or">Any of…</option><option value="not">Not…</option></select>;
  if (cond.type === "cmp") {
    return (
      <div className="rounded-md border border-dashed p-2">
        <div className="mb-1 flex items-center gap-2 text-xs"><span className="text-muted-foreground">if</span>
          <select className={sel} value={cond.op} onChange={(e) => onChange({ ...cond, op: e.target.value })} aria-label="Comparison">{[["gt", "is more than"], ["gte", "is at least"], ["lt", "is less than"], ["lte", "is at most"], ["eq", "equals"], ["ne", "is not"]].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <button className="ml-auto text-muted-foreground" onClick={() => onChange(null)} aria-label="Remove condition"><Trash2 className="h-3 w-3" /></button></div>
        <div className="space-y-1 pl-3"><Block node={cond.left} onChange={(x) => onChange({ ...cond, left: x })} options={options} depth={depth} label="this" /><Block node={cond.right} onChange={(x) => onChange({ ...cond, right: x })} options={options} depth={depth} label="compared with" /></div>
      </div>
    );
  }
  if (cond.type === "not") return <div className="rounded-md border border-dashed p-2 text-xs">NOT <CondBlock cond={cond.arg} onChange={(c) => onChange({ ...cond, arg: c })} options={options} depth={depth} /></div>;
  return (
    <div className="space-y-1 rounded-md border border-dashed p-2 text-xs">
      <div className="flex items-center gap-2">{cond.type === "and" ? "All of these:" : "Any of these:"}<button className="ml-auto text-muted-foreground" onClick={() => onChange(null)} aria-label="Remove condition"><Trash2 className="h-3 w-3" /></button></div>
      {cond.args.map((a, i) => <CondBlock key={i} cond={a} onChange={(c) => onChange({ ...cond, args: cond.args.map((y, j) => (j === i ? c : y)) })} options={options} depth={depth} />)}
    </div>
  );
}

export function MetricPicker({ value, metrics, onChange }: { value: string; metrics: MetricOption[]; onChange: (code: string) => void }) {
  const groups = Array.from(new Set(metrics.map((m) => m.sourceSystem))).sort();
  return (
    <select className={cn(sel, "max-w-xs")} value={value} onChange={(e) => onChange(e.target.value)} aria-label="Metric">
      <option value="">Pick a metric…</option>
      {groups.map((g) => <optgroup key={g} label={g}>{metrics.filter((m) => m.sourceSystem === g).map((m) => <option key={m.code} value={m.code}>{m.code} — {m.name}</option>)}</optgroup>)}
    </select>
  );
}

/** The metric registry, to choose from with what each metric means. */
export function MetricCatalogue({ metrics, used }: { metrics: MetricOption[]; used: string[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead><tr className="border-b text-left text-muted-foreground"><th className="py-1.5 pr-2 font-normal">Metric</th><th className="py-1.5 pr-2 font-normal">Type · unit</th><th className="py-1.5 pr-2 font-normal">Combined as</th><th className="py-1.5 pr-2 font-normal">Levels</th><th className="py-1.5 pr-2 font-normal">Source</th></tr></thead>
        <tbody>{metrics.map((m) => (
          <tr key={m.code} className={cn("border-b last:border-0", used.includes(m.code) && "bg-primary/5")}>
            <td className="py-1.5 pr-2"><span className="font-mono">{m.code}</span>{used.includes(m.code) && <Badge variant="outline" className="ml-1">in the formula</Badge>}<div className="text-muted-foreground">{m.name}</div></td>
            <td className="py-1.5 pr-2">{m.dataType.toLowerCase()} · {m.unit}</td>
            <td className="py-1.5 pr-2">{m.aggregation.toLowerCase().replace(/_/g, " ")}{m.additive ? "" : " (not additive)"}{m.businessKeyed ? " · distinct events" : ""}</td>
            <td className="py-1.5 pr-2">{m.levels.map((l) => l.toLowerCase()).join(", ")}</td>
            <td className="py-1.5 pr-2">{m.sourceSystem} · {m.versionId}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/* ── Target ───────────────────────────────────────────────────────────────── */

export function TargetEditor({ target, direction, onChange, onDirection, options }: { target: Target; direction: string; onChange: (t: Target) => void; onDirection: (d: "HIGHER" | "LOWER" | "RANGE") => void; options: KpiOptions }) {
  const t = target;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Which way is better"><select className={cn(selectClass, "w-full")} value={direction} onChange={(e) => onDirection(e.target.value as "HIGHER")}>{options.directions.map((d) => <option key={d} value={d}>{DIRECTION_LABEL[d]}</option>)}</select></Field>
      <Field label="Target type"><select className={cn(selectClass, "w-full")} value={t.type} onChange={(e) => onChange({ type: e.target.value })}>{options.targetTypes.map((x) => <option key={x} value={x}>{TARGET_LABEL[x] ?? x}</option>)}</select></Field>
      {["FIXED", "PERCENTAGE", "MIN_THRESHOLD", "MAX_THRESHOLD"].includes(t.type) && <Field label={t.type === "PERCENTAGE" ? "Target (%)" : "Target"}><Input value={t.value ?? ""} onChange={(e) => onChange({ ...t, value: e.target.value })} /></Field>}
      {t.type === "RANGE" && <><Field label="From"><Input value={t.min ?? ""} onChange={(e) => onChange({ ...t, min: e.target.value })} /></Field><Field label="To"><Input value={t.max ?? ""} onChange={(e) => onChange({ ...t, max: e.target.value })} /></Field></>}
      {t.type === "ZERO_TOLERANCE" && <p className="text-sm text-muted-foreground sm:col-span-2">The target is zero: any occurrence misses it. Pair it with pass-or-fail scoring.</p>}
      {t.type === "WORKING_DAY_ADJUSTED" && <Field label="Target per working day"><Input value={t.perWorkingDay ?? ""} onChange={(e) => onChange({ ...t, perWorkingDay: e.target.value })} /><span className="text-[11px] text-amber-600">Working days count weekends only until a holiday calendar exists: such targets are provisional.</span></Field>}
      {t.type === "PERIOD_BASED" && (
        <div className="space-y-2 sm:col-span-2">
          <Field label="Default when no period matches"><Input value={t.value ?? ""} onChange={(e) => onChange({ ...t, value: e.target.value })} /></Field>
          {(t.periods ?? []).map((p, i) => <div key={i} className="flex gap-2"><Input className={inp} value={p.period} onChange={(e) => onChange({ ...t, periods: t.periods!.map((x, j) => (j === i ? { ...x, period: e.target.value } : x)) })} placeholder="2026-09, 2026-Q4 or 2026" /><Input className={inp} value={p.value} onChange={(e) => onChange({ ...t, periods: t.periods!.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} placeholder="Target" /><Button size="sm" variant="ghost" onClick={() => onChange({ ...t, periods: t.periods!.filter((_, j) => j !== i) })}><Trash2 className="h-3 w-3" /></Button></div>)}
          <Button size="sm" variant="outline" onClick={() => onChange({ ...t, periods: [...(t.periods ?? []), { period: "", value: "" }] })}><Plus className="mr-1 h-3 w-3" /> Add a period</Button>
        </div>
      )}
      {t.type === "FORMULA" && <div className="sm:col-span-2"><p className="mb-1 text-sm text-muted-foreground">Build the target from metrics (for example last period × 1.1).</p><FormulaBuilder value={t.formula ?? null} onChange={(f) => onChange({ ...t, formula: f })} options={options} /></div>}
      <p className="text-xs text-muted-foreground sm:col-span-2">This is the default target. Targets for particular people, teams, departments or companies are set with assignments (Task 06).</p>
    </div>
  );
}

/* ── Scoring ──────────────────────────────────────────────────────────────── */

export function ScoringEditor({ scoring, onChange, options, nested = false }: { scoring: Scoring; onChange: (s: Scoring) => void; options: KpiOptions; nested?: boolean }) {
  const s = scoring;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Scoring method"><select className={cn(selectClass, "w-full")} value={s.method} onChange={(e) => onChange({ ...s, method: e.target.value })}>{options.scoringMethods.filter((m) => !nested || !["CONDITIONAL", "COMPOSITE", "MANUAL", "CHECKLIST"].includes(m)).map((m) => <option key={m} value={m}>{METHOD_LABEL[m]?.label ?? m}</option>)}</select></Field>
        <Field label="Maximum points"><Input value={s.maxPoints} onChange={(e) => onChange({ ...s, maxPoints: e.target.value })} /></Field>
        {!nested && <Field label="Minimum points"><Input value={s.minPoints ?? "0"} onChange={(e) => onChange({ ...s, minPoints: e.target.value })} /></Field>}
      </div>
      <p className="text-sm text-muted-foreground">{METHOD_LABEL[s.method]?.help}</p>
      {!nested && (
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Decimal places"><Input value={s.precision ?? ""} placeholder="as the policy" onChange={(e) => onChange({ ...s, precision: e.target.value === "" ? null : Number(e.target.value) })} /></Field>
          <Field label="Rounding"><select className={cn(selectClass, "w-full")} value={s.rounding ?? ""} onChange={(e) => onChange({ ...s, rounding: e.target.value || null })}><option value="">As the policy</option>{["HALF_UP", "HALF_EVEN", "FLOOR", "CEIL"].map((r) => <option key={r} value={r}>{r.replace("_", " ").toLowerCase()}</option>)}</select></Field>
          {["SLABS", "THRESHOLD", "CONDITIONAL"].includes(s.method) && <Field label="Slabs and thresholds read"><select className={cn(selectClass, "w-full")} value={s.basis ?? "ACHIEVEMENT"} onChange={(e) => onChange({ ...s, basis: e.target.value as "VALUE" })}><option value="ACHIEVEMENT">Achievement %</option><option value="VALUE">The KPI's value</option></select></Field>}
          <Field label="Above the target"><select className={cn(selectClass, "w-full")} value={s.overachievement ?? "CAP"} onChange={(e) => onChange({ ...s, overachievement: e.target.value as "CAP" })}><option value="CAP">Capped at the maximum</option><option value="STRETCH">Stretch (authorized)</option></select></Field>
        </div>
      )}
      {s.overachievement === "STRETCH" && !nested && (
        <div className="grid gap-3 rounded-md border border-amber-500/40 p-3 sm:grid-cols-2">
          <Field label="Stretch cap (% of the maximum, up to 150)"><Input value={s.stretchCapPercent ?? ""} onChange={(e) => onChange({ ...s, stretchCapPercent: e.target.value })} /></Field>
          <Field label="Policy decision that allows points above the maximum"><Input value={s.aboveMaxAuthorization ?? ""} onChange={(e) => onChange({ ...s, aboveMaxAuthorization: e.target.value })} /></Field>
        </div>
      )}
      {s.method === "SLABS" && <SlabEditor slabs={s.slabs ?? []} onChange={(slabs) => onChange({ ...s, slabs })} unit={s.basis === "VALUE" ? "value" : "%"} />}
      {s.method === "THRESHOLD" && <Field label={`Threshold (${s.basis === "VALUE" ? "value" : "achievement %"}) below which no points are earned`}><Input value={s.threshold ?? ""} onChange={(e) => onChange({ ...s, threshold: e.target.value })} /></Field>}
      {s.method === "RANGE" && <div className="grid gap-3 sm:grid-cols-2"><Field label="Outside the range"><select className={cn(selectClass, "w-full")} value={s.rangeOutside ?? "ZERO"} onChange={(e) => onChange({ ...s, rangeOutside: e.target.value as "ZERO" })}><option value="ZERO">Minimum points</option><option value="LINEAR">Falling to zero over a tolerance</option></select></Field>{s.rangeOutside === "LINEAR" && <Field label="Tolerance"><Input value={s.tolerance ?? ""} onChange={(e) => onChange({ ...s, tolerance: e.target.value })} /></Field>}</div>}
      {s.method === "CONDITIONAL" && (
        <div className="space-y-2">
          {(s.rules ?? []).map((r, i) => (
            <div key={i} className="space-y-2 rounded-md border p-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">Rule {i + 1}: when
                {r.when.map((w, j) => <span key={j} className="flex items-center gap-1"><select className={sel} value={w.variable} onChange={(e) => onChange({ ...s, rules: s.rules!.map((x, k) => (k === i ? { ...x, when: x.when.map((y, m) => (m === j ? { ...y, variable: e.target.value as "VALUE" } : y)) } : x)) })}><option value="ACHIEVEMENT">achievement %</option><option value="VALUE">value</option></select><select className={sel} value={w.op} onChange={(e) => onChange({ ...s, rules: s.rules!.map((x, k) => (k === i ? { ...x, when: x.when.map((y, m) => (m === j ? { ...y, op: e.target.value } : y)) } : x)) })}>{[["gte", "≥"], ["gt", ">"], ["lte", "≤"], ["lt", "<"], ["eq", "="]].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select><Input className={cn(inp, "w-20")} value={w.than} onChange={(e) => onChange({ ...s, rules: s.rules!.map((x, k) => (k === i ? { ...x, when: x.when.map((y, m) => (m === j ? { ...y, than: e.target.value } : y)) } : x)) })} /></span>)}
                <Button size="sm" variant="ghost" onClick={() => onChange({ ...s, rules: s.rules!.filter((_, k) => k !== i) })}><Trash2 className="h-3 w-3" /></Button>
              </div>
              <ScoringEditor scoring={r.scoring} onChange={(x) => onChange({ ...s, rules: s.rules!.map((y, k) => (k === i ? { ...y, scoring: x } : y)) })} options={options} nested />
            </div>
          ))}
          <Button size="sm" variant="outline" onClick={() => onChange({ ...s, rules: [...(s.rules ?? []), { when: [{ variable: "ACHIEVEMENT", op: "gte", than: "100" }], scoring: { method: "PASS_FAIL", maxPoints: s.maxPoints } }] })}><Plus className="mr-1 h-3 w-3" /> Add a rule</Button>
          <div className="rounded-md border p-2"><p className="mb-1 text-xs font-medium">Otherwise</p><ScoringEditor scoring={s.default ?? { method: "PROPORTIONAL", maxPoints: s.maxPoints }} onChange={(x) => onChange({ ...s, default: x })} options={options} nested /></div>
        </div>
      )}
      {s.method === "CHECKLIST" && (
        <div className="space-y-1.5">
          {(s.checklist ?? []).map((c, i) => <div key={i} className="flex flex-wrap items-center gap-2"><Input className={cn(inp, "w-56")} value={c.label} placeholder="Item" onChange={(e) => onChange({ ...s, checklist: s.checklist!.map((x, j) => (j === i ? { ...x, label: e.target.value, id: x.id || `item${i + 1}` } : x)) })} /><Input className={cn(inp, "w-20")} value={c.points} placeholder="Points" onChange={(e) => onChange({ ...s, checklist: s.checklist!.map((x, j) => (j === i ? { ...x, points: e.target.value } : x)) })} /><label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={!!c.mandatory} onChange={(e) => onChange({ ...s, checklist: s.checklist!.map((x, j) => (j === i ? { ...x, mandatory: e.target.checked } : x)) })} /> mandatory</label><Button size="sm" variant="ghost" onClick={() => onChange({ ...s, checklist: s.checklist!.filter((_, j) => j !== i) })}><Trash2 className="h-3 w-3" /></Button></div>)}
          <Button size="sm" variant="outline" onClick={() => onChange({ ...s, checklist: [...(s.checklist ?? []), { id: `item${(s.checklist?.length ?? 0) + 1}`, label: "", points: "" }] })}><Plus className="mr-1 h-3 w-3" /> Add an item</Button>
        </div>
      )}
      {s.method === "COMPOSITE" && (
        <div className="space-y-1.5">
          {(s.components ?? []).map((c, i) => <div key={i} className="flex gap-2"><Input className={cn(inp, "w-56")} value={c.kpi} placeholder="Published KPI code" onChange={(e) => onChange({ ...s, components: s.components!.map((x, j) => (j === i ? { ...x, kpi: e.target.value.toUpperCase() } : x)) })} /><Input className={cn(inp, "w-24")} value={c.weight} placeholder="Weight %" onChange={(e) => onChange({ ...s, components: s.components!.map((x, j) => (j === i ? { ...x, weight: e.target.value } : x)) })} /><Button size="sm" variant="ghost" onClick={() => onChange({ ...s, components: s.components!.filter((_, j) => j !== i) })}><Trash2 className="h-3 w-3" /></Button></div>)}
          <Button size="sm" variant="outline" onClick={() => onChange({ ...s, components: [...(s.components ?? []), { kpi: "", weight: "" }] })}><Plus className="mr-1 h-3 w-3" /> Add a component</Button>
        </div>
      )}
      {s.method === "MANUAL" && <p className="text-sm text-muted-foreground">An assessor enters the points (0 to the maximum) with assessments (Task 06); a different person verifies them before they count.</p>}
    </div>
  );
}

/** Slabs as a table: from, to, whether each end is included, and the points. */
export function SlabEditor({ slabs, onChange, unit }: { slabs: Slab[]; onChange: (s: Slab[]) => void; unit: string }) {
  const set = (i: number, patch: Partial<Slab>) => onChange(slabs.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div className="space-y-2">
      <table className="w-full text-xs">
        <thead><tr className="border-b text-left text-muted-foreground"><th className="py-1 pr-2 font-normal">Label</th><th className="py-1 pr-2 font-normal">From ({unit})</th><th className="py-1 pr-2 font-normal">included?</th><th className="py-1 pr-2 font-normal">To ({unit})</th><th className="py-1 pr-2 font-normal">included?</th><th className="py-1 pr-2 font-normal">Points</th><th /></tr></thead>
        <tbody>{slabs.map((s, i) => (
          <tr key={i} className="border-b last:border-0">
            <td className="py-1 pr-2"><Input className={inp} value={s.label ?? ""} onChange={(e) => set(i, { label: e.target.value })} placeholder={`Slab ${i + 1}`} /></td>
            <td className="py-1 pr-2"><Input className={inp} value={s.from ?? ""} placeholder="lowest" onChange={(e) => set(i, { from: e.target.value === "" ? null : e.target.value })} /></td>
            <td className="py-1 pr-2"><input type="checkbox" checked={s.fromInclusive} onChange={(e) => set(i, { fromInclusive: e.target.checked })} aria-label="From included" /></td>
            <td className="py-1 pr-2"><Input className={inp} value={s.to ?? ""} placeholder="no limit" onChange={(e) => set(i, { to: e.target.value === "" ? null : e.target.value })} /></td>
            <td className="py-1 pr-2"><input type="checkbox" checked={s.toInclusive} onChange={(e) => set(i, { toInclusive: e.target.checked })} aria-label="To included" /></td>
            <td className="py-1 pr-2"><Input className={inp} value={s.points} onChange={(e) => set(i, { points: e.target.value })} /></td>
            <td className="py-1"><Button size="sm" variant="ghost" onClick={() => onChange(slabs.filter((_, j) => j !== i))} aria-label="Remove slab"><Trash2 className="h-3 w-3" /></Button></td>
          </tr>
        ))}</tbody>
      </table>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => { const last = slabs[slabs.length - 1]; onChange([...slabs.map((s, j) => (j === slabs.length - 1 && s.to === null ? { ...s, to: "" } : s)), { from: last?.to ?? null, to: null, fromInclusive: true, toInclusive: false, points: "" }]); }}><Plus className="mr-1 h-3 w-3" /> Add a slab</Button>
        <Button size="sm" variant="ghost" onClick={() => onChange([{ from: null, to: "50", fromInclusive: true, toInclusive: false, points: "0" }, { from: "50", to: "75", fromInclusive: true, toInclusive: false, points: "4" }, { from: "75", to: "90", fromInclusive: true, toInclusive: false, points: "7" }, { from: "90", to: "100", fromInclusive: true, toInclusive: false, points: "9" }, { from: "100", to: null, fromInclusive: true, toInclusive: false, points: "10" }])}>Use a standard 5-slab pattern</Button>
      </div>
      <p className="text-[11px] text-muted-foreground">Every possible value must fall in exactly one slab: the first starts from the lowest value, the last has no upper limit, and where two slabs meet exactly one includes the boundary. The server checks gaps, overlaps and impossible points.</p>
    </div>
  );
}

/* ── Data quality ─────────────────────────────────────────────────────────── */

export function RequirementsEditor({ value, onChange, metrics }: { value: Requirements; onChange: (r: Requirements) => void; metrics: string[] }) {
  const r = value;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Minimum sample (records or distinct events)"><Input value={String(r.minSample)} onChange={(e) => onChange({ ...r, minSample: Number(e.target.value) || 0 })} /></Field>
      <Field label="Counted on"><select className={cn(selectClass, "w-full")} value={r.sampleMetric ?? ""} onChange={(e) => onChange({ ...r, sampleMetric: e.target.value || null })}><option value="">Every metric in the formula</option>{metrics.map((m) => <option key={m}>{m}</option>)}</select></Field>
      <Field label="Data completeness required (% of records placed)"><Input value={String(r.minCompletenessPercent)} onChange={(e) => onChange({ ...r, minCompletenessPercent: Number(e.target.value) })} /></Field>
      <Field label="Maximum data age (hours; empty: each metric's own)"><Input value={r.maxAgeHours ?? ""} onChange={(e) => onChange({ ...r, maxAgeHours: e.target.value === "" ? null : Number(e.target.value) })} /></Field>
      <Field label="When data is missing"><select className={cn(selectClass, "w-full")} value={r.missingBehaviour} onChange={(e) => onChange({ ...r, missingBehaviour: e.target.value as "PENDING" })}><option value="PENDING">Pending: wait for the data</option><option value="NOT_APPLICABLE">Not applicable: excluded per the policy</option><option value="BLOCK">Blocked</option></select><span className="text-[11px]">Missing data is never scored as zero.</span></Field>
      <Field label="Accepted coverage gaps"><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={r.allowAcceptedGaps} onChange={(e) => onChange({ ...r, allowAcceptedGaps: e.target.checked })} /> authorized for official use (each batch also needs an independently verified eligibility approval)</label>{r.allowAcceptedGaps && <Input className="mt-1" value={r.allowAcceptedGapsReason ?? ""} placeholder="Why (required)" onChange={(e) => onChange({ ...r, allowAcceptedGapsReason: e.target.value })} />}</Field>
      <Field label="Supporting evidence" className="sm:col-span-2"><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={r.evidence.required} onChange={(e) => onChange({ ...r, evidence: { ...r.evidence, required: e.target.checked } })} /> required before a result can be official</label>{r.evidence.required && <Input className="mt-1" value={r.evidence.description} placeholder="What evidence (e.g. the signed delivery note)" onChange={(e) => onChange({ ...r, evidence: { ...r.evidence, description: e.target.value } })} />}</Field>
    </div>
  );
}

/* ── Simulator ────────────────────────────────────────────────────────────── */

const SIM_STATES = ["VALID", "MISSING", "INCOMPLETE", "STALE", "INVALID", "AWAITING_VERIFICATION", "INSUFFICIENT_SAMPLE"];
export function StateBadge({ s }: { s: string }) {
  const x = STATE_LABEL[s] ?? { label: s, variant: "outline" as const, hint: "" };
  return <Badge variant={x.variant} title={x.hint}>{x.label}</Badge>;
}

export function Simulator({ kpiId, definition, refs, canSnapshot, companies }: { kpiId?: string; definition?: Definition; refs: { metric: string; agg: string }[]; canSnapshot: boolean; companies: { id: string; name: string }[] }) {
  const [mode, setMode] = useState<"SIMULATED" | "SNAPSHOT">("SIMULATED");
  const [values, setValues] = useState<Record<string, { value: string; state: string; rows: string }>>({});
  const [period, setPeriod] = useState({ from: "2026-09-01", to: "2026-09-30" });
  const [level, setLevel] = useState("COMPANY");
  const [entity, setEntity] = useState("");
  const [asOfSeq, setAsOfSeq] = useState("");
  const [manual, setManual] = useState({ points: "", enteredBy: "assessor@example", verifiedBy: "" });
  const keys = Array.from(new Map(refs.map((r) => [`${r.metric}|${r.agg ?? "DEFAULT"}`, r])).keys());
  const run = useMutation({
    mutationFn: async () => (await api.post("/dpms/kpis/simulate", {
      ...(kpiId ? { kpiId } : { definition }),
      sim: mode === "SIMULATED"
        ? { mode, period, values: Object.fromEntries(keys.map((k) => [k, { value: values[k]?.value ?? "", state: values[k]?.state || undefined, rows: values[k]?.rows ? Number(values[k].rows) : undefined }])), manual: manual.points ? { ...manual, verifiedBy: manual.verifiedBy || null } : null }
        : { mode, period, level, entityId: entity || null, asOfSeq: asOfSeq ? Number(asOfSeq) : undefined },
    })).data.data as SimResult,
  });
  const r = run.data;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border p-0.5 text-xs" role="tablist">
          <button className={cn("rounded px-2 py-1", mode === "SIMULATED" && "bg-primary/10 font-medium text-primary")} onClick={() => setMode("SIMULATED")}>Simulated values</button>
          <button disabled={!canSnapshot} title={canSnapshot ? "" : "Needs permission to read collected data"} className={cn("rounded px-2 py-1 disabled:opacity-40", mode === "SNAPSHOT" && "bg-primary/10 font-medium text-primary")} onClick={() => setMode("SNAPSHOT")}>Collected data (snapshot, read-only)</button>
        </div>
        <Input type="date" className={cn(inp, "w-36")} value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} aria-label="From" />
        <Input type="date" className={cn(inp, "w-36")} value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} aria-label="To" />
      </div>
      {mode === "SIMULATED" ? (
        <div className="space-y-1.5">
          <p className="text-xs text-amber-600">Simulated values are invented for testing. They are never collected data, and a simulation never creates an assessment.</p>
          {keys.length === 0 && <p className="text-sm text-muted-foreground">The formula has no metrics yet.</p>}
          {keys.map((k) => (
            <div key={k} className="flex flex-wrap items-center gap-2 text-xs">
              <span className="w-56 font-mono">{k.replace("|DEFAULT", "").replace("|", " · ")}</span>
              <Input className={cn(inp, "w-28")} placeholder="value (empty: missing)" value={values[k]?.value ?? ""} onChange={(e) => setValues({ ...values, [k]: { ...values[k], value: e.target.value } })} />
              <select className={sel} value={values[k]?.state ?? ""} onChange={(e) => setValues({ ...values, [k]: { ...values[k], state: e.target.value } })} aria-label="Data state"><option value="">as given</option>{SIM_STATES.map((s) => <option key={s} value={s}>{STATE_LABEL[s].label}</option>)}</select>
              <Input className={cn(inp, "w-24")} placeholder="records" value={values[k]?.rows ?? ""} onChange={(e) => setValues({ ...values, [k]: { ...values[k], rows: e.target.value } })} />
            </div>
          ))}
          {definition?.scoring.method === "MANUAL" && <div className="flex gap-2 text-xs"><Input className={cn(inp, "w-24")} placeholder="points" value={manual.points} onChange={(e) => setManual({ ...manual, points: e.target.value })} /><Input className={cn(inp, "w-40")} placeholder="verified by" value={manual.verifiedBy} onChange={(e) => setManual({ ...manual, verifiedBy: e.target.value })} /></div>}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select className={sel} value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Level"><option value="GROUP">Group</option><option value="COMPANY">Company</option></select>
          {level === "COMPANY" && <select className={sel} value={entity} onChange={(e) => setEntity(e.target.value)} aria-label="Company"><option value="">Pick a company</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
          <Input className={cn(inp, "w-40")} placeholder="as of commit (optional)" value={asOfSeq} onChange={(e) => setAsOfSeq(e.target.value.replace(/\D/g, ""))} />
          <span className="text-muted-foreground">Reads the official collected data at a snapshot; the same snapshot always gives the same answer.</span>
        </div>
      )}
      <Button size="sm" onClick={() => run.mutate()} disabled={run.isPending}><FlaskConical className="mr-1 h-4 w-4" /> Run the simulation</Button>
      {run.error && <p className="text-sm text-destructive">{apiErrorMessage(run.error, "The simulation failed")}{((run.error as { response?: { data?: { problems?: { message: string }[] } } }).response?.data?.problems ?? []).map((p) => <span key={p.message} className="block">{p.message}</span>)}</p>}
      {r && <SimulationView r={r} />}
    </div>
  );
}

export function SimulationView({ r }: { r: SimResult }) {
  return (
    <div className="space-y-4 rounded-md border p-4 text-sm">
      <div className={cn("rounded-md px-3 py-2 text-xs", r.simulated ? "bg-amber-500/10 text-amber-700 dark:text-amber-400" : "bg-sky-500/10 text-sky-700 dark:text-sky-400")}>{r.notice}</div>
      <div className="grid gap-3 sm:grid-cols-4">
        <div><p className="text-xs text-muted-foreground">Formula result</p><p className="text-xl font-semibold tabular-nums">{r.result.value ?? "—"}</p><StateBadge s={r.result.state} /></div>
        <div><p className="text-xs text-muted-foreground">Achievement</p><p className="text-xl font-semibold tabular-nums">{r.score.achievement ? `${Number(r.score.achievement).toFixed(2)}%` : "—"}</p><p className="text-xs text-muted-foreground">target {r.target.target.value ?? "—"} ({r.target.explanation})</p></div>
        <div><p className="text-xs text-muted-foreground">Points</p><p className="text-xl font-semibold tabular-nums">{r.score.points ?? "—"}</p><StateBadge s={r.score.state} />{r.score.capped && <Badge variant="outline" className="ml-1">{r.score.capped.toLowerCase().replace(/_/g, " ")}</Badge>}</div>
        <div><p className="text-xs text-muted-foreground">Slab</p><p className="font-medium">{r.score.slab ? `${r.score.slab.label} (${r.score.slab.from ?? "−∞"} to ${r.score.slab.to ?? "∞"})` : "—"}</p></div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <p className="mb-1 font-medium">Step by step</p>
          <ol className="space-y-0.5 text-xs">{r.steps.map((s, i) => <li key={i} className="flex gap-2"><span className="w-5 text-muted-foreground">{i + 1}.</span><span className="flex-1 font-mono">{s.text}</span><span className="tabular-nums">{s.value ?? ""}</span></li>)}</ol>
          <p className="mb-1 mt-3 font-medium">Scoring</p>
          <ul className="space-y-0.5 text-xs">{r.score.explanation.map((e, i) => <li key={i} className="whitespace-pre-wrap">{e}</li>)}</ul>
        </div>
        <div className="space-y-3">
          <div><p className="mb-1 font-medium">Calculation</p><p className="text-xs">{r.eligibility.calculation.eligible ? "Calculable" : "Not calculable"} · <StateBadge s={r.eligibility.calculation.state} /></p><ul className="list-disc pl-4 text-xs text-muted-foreground">{r.eligibility.calculation.reasons.map((x) => <li key={x}>{x}</li>)}</ul></div>
          <div><p className="mb-1 font-medium">Official assessment</p><p className="text-xs">{r.eligibility.official.eligible ? "Eligible" : "Not eligible"} · <StateBadge s={r.eligibility.official.state} /></p><ul className="list-disc pl-4 text-xs text-muted-foreground">{r.eligibility.official.reasons.map((x) => <li key={x}>{x}</li>)}</ul></div>
          <div><p className="mb-1 font-medium">Inputs</p><table className="w-full text-xs"><tbody>{Object.entries(r.inputs).map(([k, v]) => <tr key={k} className="border-b last:border-0"><td className="py-0.5 pr-2 font-mono">{k.replace("|DEFAULT", "")}</td><td className="py-0.5 pr-2 tabular-nums">{v.value ?? "—"}</td><td className="py-0.5 pr-2"><StateBadge s={v.state} /></td><td className="py-0.5 text-muted-foreground">{v.rows} rec.{v.distinct ? ` · ${v.distinct} distinct` : ""}{v.fromAcceptedGaps ? ` · ${v.fromAcceptedGaps} batch(es) with accepted gaps, ${v.gapApproved?.length ?? 0} approved for official use` : ""}{v.zeroEvidence?.length ? ` · zero confirmed by ${v.zeroEvidence.join(", ")}` : ""}</td></tr>)}</tbody></table></div>
          <p className="text-[11px] text-muted-foreground">Evaluated as {r.contract.kpi} {r.contract.version} · formula {r.contract.formulaVersion} · policy {r.contract.policy}{r.contract.policyUnconfigured ? " (no published policy: defaults)" : ""}{r.contract.asOfSeq !== null ? ` · data at commit ${r.contract.asOfSeq}` : ""} · {r.contract.period.from} to {r.contract.period.to}</p>
        </div>
      </div>
    </div>
  );
}
