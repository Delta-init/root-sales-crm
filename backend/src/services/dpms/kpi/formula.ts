/**
 * DPMS Task 05: the KPI formula engine. A formula is a structured expression tree (JSON), never text that is run:
 * no JavaScript, SQL or MongoDB expression is ever built from it. Validation checks structure, metric references,
 * units and currency, aggregation compatibility, constant division by zero, circular KPI references and size
 * limits. Evaluation is exact (decimal.ts), explains every step, and never turns missing data into zero.
 */
import * as D from "./decimal.js";
import type { Dec } from "./decimal.js";

/* ── The expression model ─────────────────────────────────────────────────── */

export const METRIC_AGGS = ["DEFAULT", "SUM", "AVG", "MIN", "MAX", "LATEST", "COUNT", "DISTINCT_COUNT", "NUMERATOR", "DENOMINATOR"] as const;
export type MetricAgg = (typeof METRIC_AGGS)[number];
export const OPS = ["add", "sub", "mul", "div"] as const;
export const FNS = ["sum", "avg", "min", "max"] as const;
export const CMPS = ["gt", "gte", "lt", "lte", "eq", "ne"] as const;

export type Node =
  | { type: "metric"; metric: string; agg?: MetricAgg }
  | { type: "const"; value: string; unit?: string }
  | { type: "op"; op: (typeof OPS)[number]; left: Node; right: Node }
  | { type: "percent"; numerator: Node; denominator: Node }
  | { type: "ratio"; numerator: Node; denominator: Node }
  | { type: "fn"; fn: (typeof FNS)[number]; args: Node[] }
  | { type: "wavg"; items: { value: Node; weight: Node }[] }
  | { type: "if"; cond: Cond; then: Node; else: Node }
  | { type: "target" }
  | { type: "achievement"; actual: Node; target?: Node }
  | { type: "kpi"; code: string };
export type Cond =
  | { type: "cmp"; op: (typeof CMPS)[number]; left: Node; right: Node }
  | { type: "and" | "or"; args: Cond[] }
  | { type: "not"; arg: Cond };

export const LIMITS = { nodes: 200, depth: 20, kpiDepth: 5, args: 50, steps: 5000 };

/* ── Units ────────────────────────────────────────────────────────────────── */

/** A unit is a product of base dimensions with exponents (money¹·count⁻¹ is "money per count"), plus a percent mark. */
export interface Unit { dims: Record<string, number>; percent?: boolean; currency?: string }
const BASE: Record<string, string | null> = { count: "count", money: "money", days: "days", minutes: "minutes", hours: "hours", ratio: null, number: null, percent: null, points: "points" };
export function unitOf(name: string, currency?: string): Unit {
  if (name.includes("/")) {
    const [top, bottom] = name.split("/");
    const u = combine(unitOf(top, currency), unitOf(bottom), -1);
    return u;
  }
  const n = name.trim().toLowerCase();
  if (n === "percent") return { dims: {}, percent: true };
  const base = n in BASE ? BASE[n] : n;
  return { dims: base ? { [base]: 1 } : {}, ...(base === "money" && currency ? { currency } : {}) };
}
const sameDims = (a: Unit, b: Unit) => {
  const keys = new Set([...Object.keys(a.dims), ...Object.keys(b.dims)]);
  for (const k of keys) if ((a.dims[k] ?? 0) !== (b.dims[k] ?? 0)) return false;
  return true;
};
const combine = (a: Unit, b: Unit, sign: 1 | -1): Unit => {
  const dims: Record<string, number> = { ...a.dims };
  for (const [k, v] of Object.entries(b.dims)) { dims[k] = (dims[k] ?? 0) + sign * v; if (!dims[k]) delete dims[k]; }
  return { dims, currency: a.currency ?? b.currency };
};
export function unitText(u: Unit): string {
  if (u.percent) return "percent";
  const up = Object.entries(u.dims).filter(([, v]) => v > 0).map(([k, v]) => (v === 1 ? k : `${k}^${v}`));
  const down = Object.entries(u.dims).filter(([, v]) => v < 0).map(([k, v]) => (v === -1 ? k : `${k}^${-v}`));
  if (!up.length && !down.length) return "number";
  return `${up.join("·") || "1"}${down.length ? ` per ${down.join("·")}` : ""}`;
}

/* ── Validation ───────────────────────────────────────────────────────────── */

export interface MetricInfo {
  code: string; dataType: string; unit: string; aggregation: string; additive: boolean;
  /** Events carry a business key, so distinct events can be counted (the metric contract says so). */
  businessKeyed: boolean;
}
export interface Problem { path: string; message: string }
export interface ValidationEnv {
  metrics: Map<string, MetricInfo>;
  /** The reporting currency every money metric is aggregated in (Task 04). */
  reportingCurrency: string;
  /** The formulas of other KPIs, for references and cycle checks. */
  kpiFormula?: (code: string) => Node | null;
  /** The KPI being validated, so a reference back to it is a cycle. */
  selfCode?: string;
  targetUnit?: Unit | null;
}
export interface Validation { problems: Problem[]; unit: Unit | null; metrics: string[]; kpis: string[]; nodes: number; depth: number }

export function validateFormula(root: unknown, env: ValidationEnv): Validation {
  const problems: Problem[] = [];
  const metrics = new Set<string>(), kpis = new Set<string>();
  let nodes = 0, maxDepth = 0;
  const bad = (path: string, message: string) => { problems.push({ path, message }); return null; };

  const metricUnit = (m: MetricInfo, agg: MetricAgg, path: string): Unit | null => {
    const money = m.dataType === "MONEY";
    const base = m.dataType === "RATIO" ? { dims: {} } : m.dataType === "PERCENT" ? { dims: {}, percent: true } : unitOf(money ? "money" : m.unit, money ? env.reportingCurrency : undefined);
    switch (agg) {
      case "DEFAULT": return base;
      case "SUM":
        if (!m.additive) return bad(path, `${m.code} isn't additive (${m.aggregation.toLowerCase().replace(/_/g, " ")}): it can't be summed`);
        return base;
      case "AVG":
        if (m.dataType === "RATIO") return bad(path, `${m.code} is a ratio: average it as the ratio of summed parts (DEFAULT), never as an average of ratios`);
        return base;
      case "MIN": case "MAX": case "LATEST": return base;
      case "COUNT": return { dims: { count: 1 } };
      case "DISTINCT_COUNT":
        if (!m.businessKeyed) return bad(path, `${m.code}'s contract has no business key, so distinct events can't be counted`);
        return { dims: { count: 1 } };
      case "NUMERATOR": case "DENOMINATOR":
        if (m.dataType !== "RATIO") return bad(path, `${agg.toLowerCase()} applies only to ratio metrics`);
        return { dims: {} };
    }
    return bad(path, `Unknown aggregation ${agg}`);
  };

  const walkCond = (c: unknown, path: string, depth: number): void => {
    nodes++;
    if (!c || typeof c !== "object") { bad(path, "A condition is required"); return; }
    const x = c as Cond;
    if (x.type === "cmp") {
      if (!CMPS.includes(x.op)) bad(path, `Unknown comparison ${String(x.op)}`);
      const l = walk(x.left, `${path}.left`, depth + 1), r = walk(x.right, `${path}.right`, depth + 1);
      if (l && r && !(sameDims(l, r) && !!l.percent === !!r.percent)) bad(path, `Compares ${unitText(l)} with ${unitText(r)}`);
    } else if (x.type === "and" || x.type === "or") {
      if (!Array.isArray(x.args) || x.args.length < 2) bad(path, `${x.type} needs at least two conditions`);
      else x.args.forEach((a, i) => walkCond(a, `${path}.args[${i}]`, depth + 1));
    } else if (x.type === "not") walkCond(x.arg, `${path}.arg`, depth + 1);
    else bad(path, `Unknown condition ${String((x as { type?: string }).type)}`);
  };

  const walk = (n: unknown, path: string, depth: number): Unit | null => {
    nodes++;
    maxDepth = Math.max(maxDepth, depth);
    if (nodes > LIMITS.nodes) return nodes === LIMITS.nodes + 1 ? bad(path, `More than ${LIMITS.nodes} parts: simplify the formula`) : null;
    if (depth > LIMITS.depth) return bad(path, `Nested more than ${LIMITS.depth} levels deep`);
    if (!n || typeof n !== "object" || Array.isArray(n)) return bad(path, "Missing operand");
    const x = n as Node;
    switch (x.type) {
      case "metric": {
        const m = env.metrics.get(String(x.metric ?? "").toUpperCase());
        if (!m) return bad(path, `${x.metric || "(none)"} isn't a metric in the registry`);
        metrics.add(m.code);
        const agg = (x.agg ?? "DEFAULT") as MetricAgg;
        if (!METRIC_AGGS.includes(agg)) return bad(path, `Unknown aggregation ${agg}`);
        return metricUnit(m, agg, path);
      }
      case "const": {
        const v = D.tryDec(x.value);
        if (!v) return bad(path, `"${String(x.value)}" isn't a number`);
        const u = unitOf(x.unit ?? "number");
        if (u.dims.money) {
          const cur = (x as { currency?: string }).currency ?? env.reportingCurrency;
          if (cur !== env.reportingCurrency) return bad(path, `A ${cur} amount can't be combined with money metrics, which are in ${env.reportingCurrency}`);
          u.currency = env.reportingCurrency;
        }
        return u;
      }
      case "op": {
        if (!OPS.includes(x.op)) return bad(path, `Unknown operation ${String(x.op)}`);
        const l = walk(x.left, `${path}.left`, depth + 1), r = walk(x.right, `${path}.right`, depth + 1);
        if (!l || !r) return null;
        if (x.op === "add" || x.op === "sub") {
          if (!sameDims(l, r) || !!l.percent !== !!r.percent) return bad(path, `Can't ${x.op === "add" ? "add" : "subtract"} ${unitText(r)} ${x.op === "add" ? "to" : "from"} ${unitText(l)}`);
          return l;
        }
        if (x.op === "mul") {
          if (l.dims.money && r.dims.money) return bad(path, "Money multiplied by money has no meaning");
          return combine(l, r, 1);
        }
        if (x.right?.type === "const" && D.tryDec(x.right.value) && D.isZeroDec(D.dec(x.right.value))) return bad(path, "Division by the constant zero");
        return combine(l, r, -1);
      }
      case "percent": case "ratio": {
        const a = walk(x.numerator, `${path}.numerator`, depth + 1), b = walk(x.denominator, `${path}.denominator`, depth + 1);
        if (!a || !b) return null;
        if (x.denominator?.type === "const" && D.tryDec(x.denominator.value) && D.isZeroDec(D.dec(x.denominator.value))) return bad(path, "Division by the constant zero");
        if (x.type === "percent") {
          if (!sameDims(a, b)) return bad(path, `A percentage compares like with like; this divides ${unitText(a)} by ${unitText(b)}`);
          return { dims: {}, percent: true };
        }
        return combine(a, b, -1);
      }
      case "fn": {
        if (!FNS.includes(x.fn)) return bad(path, `Unknown function ${String(x.fn)}`);
        if (!Array.isArray(x.args) || !x.args.length) return bad(path, `${x.fn} needs at least one value`);
        if (x.args.length > LIMITS.args) return bad(path, `At most ${LIMITS.args} values`);
        const us = x.args.map((a, i) => walk(a, `${path}.args[${i}]`, depth + 1));
        if (us.some((u) => !u)) return null;
        if (us.some((u) => !sameDims(u!, us[0]!) || !!u!.percent !== !!us[0]!.percent)) return bad(path, `${x.fn} combines values of different units`);
        if (x.fn === "sum" && us[0]!.percent) return bad(path, "Percentages can't be summed");
        return us[0];
      }
      case "wavg": {
        if (!Array.isArray(x.items) || !x.items.length) return bad(path, "A weighted average needs at least one value and weight");
        const vs = x.items.map((it, i) => walk(it?.value, `${path}.items[${i}].value`, depth + 1));
        x.items.forEach((it, i) => {
          const w = walk(it?.weight, `${path}.items[${i}].weight`, depth + 1);
          if (w && w.dims.money) bad(`${path}.items[${i}].weight`, "A weight can't be money");
        });
        if (vs.some((u) => !u)) return null;
        if (vs.some((u) => !sameDims(u!, vs[0]!) || !!u!.percent !== !!vs[0]!.percent)) return bad(path, "The weighted values have different units");
        return vs[0];
      }
      case "if": {
        walkCond(x.cond, `${path}.cond`, depth + 1);
        const a = walk(x.then, `${path}.then`, depth + 1), b = walk(x.else, `${path}.else`, depth + 1);
        if (!a || !b) return null;
        if (!sameDims(a, b) || !!a.percent !== !!b.percent) return bad(path, `The two outcomes have different units (${unitText(a)} and ${unitText(b)})`);
        return a;
      }
      case "target":
        return env.targetUnit ?? { dims: {} };
      case "achievement": {
        const a = walk(x.actual, `${path}.actual`, depth + 1);
        const t = x.target ? walk(x.target, `${path}.target`, depth + 1) : env.targetUnit ?? a;
        if (a && t && !(sameDims(a, t) && !!a.percent === !!t.percent)) return bad(path, `The actual (${unitText(a)}) and the target (${unitText(t)}) aren't in the same unit`);
        return { dims: {}, percent: true };
      }
      case "kpi": {
        const code = String(x.code ?? "").toUpperCase();
        if (!code) return bad(path, "Pick the KPI");
        kpis.add(code);
        if (!env.kpiFormula || !env.kpiFormula(code)) return bad(path, `${code} isn't a KPI with a formula`);
        return { dims: {} };
      }
      default:
        return bad(path, `Unknown part ${String((x as { type?: string }).type)}`);
    }
  };

  const unit = walk(root, "formula", 0);
  // Circular references: follow KPI references through their formulas.
  if (env.kpiFormula && kpis.size) {
    const seen: string[] = [];
    const visit = (code: string, chain: string[]): void => {
      if (chain.length > LIMITS.kpiDepth) { problems.push({ path: "formula", message: `KPI references nest more than ${LIMITS.kpiDepth} deep` }); return; }
      if (env.selfCode && code === env.selfCode) { problems.push({ path: "formula", message: `Circular reference: ${[env.selfCode, ...chain].join(" → ")}` }); return; }
      if (chain.slice(0, -1).includes(code)) { problems.push({ path: "formula", message: `Circular reference: ${chain.join(" → ")}` }); return; }
      if (seen.includes(code)) return;
      seen.push(code);
      const f = env.kpiFormula!(code);
      for (const next of f ? collectKpiRefs(f) : []) visit(next, [...chain, next]);
    };
    for (const k of kpis) visit(k, [k]);
  }
  return { problems, unit: problems.length ? unit : unit, metrics: [...metrics], kpis: [...kpis], nodes, depth: maxDepth };
}

export function collectKpiRefs(n: unknown, out: string[] = []): string[] {
  if (!n || typeof n !== "object") return out;
  if ((n as Node).type === "kpi") out.push(String((n as { code: string }).code).toUpperCase());
  for (const v of Object.values(n as object)) if (v && typeof v === "object") Array.isArray(v) ? v.forEach((x) => collectKpiRefs(x, out)) : collectKpiRefs(v, out);
  return out;
}
export function collectMetricRefs(n: unknown, out: { metric: string; agg: MetricAgg }[] = []): { metric: string; agg: MetricAgg }[] {
  if (!n || typeof n !== "object") return out;
  const x = n as Node;
  if (x.type === "metric") out.push({ metric: String(x.metric).toUpperCase(), agg: (x.agg ?? "DEFAULT") as MetricAgg });
  for (const v of Object.values(n as object)) if (v && typeof v === "object") Array.isArray(v) ? v.forEach((y) => collectMetricRefs(y, out)) : collectMetricRefs(v, out);
  return out;
}

/* ── Reading a formula ────────────────────────────────────────────────────── */

const SYM: Record<string, string> = { add: "+", sub: "−", mul: "×", div: "÷", gt: ">", gte: "≥", lt: "<", lte: "≤", eq: "=", ne: "≠" };
export function render(n: unknown): string {
  if (!n || typeof n !== "object") return "?";
  const x = n as Node;
  switch (x.type) {
    case "metric": return x.agg && x.agg !== "DEFAULT" ? `${x.agg.replace("_", " ")}(${x.metric})` : x.metric;
    case "const": return `${x.value}${x.unit && x.unit !== "number" ? ` ${x.unit}` : ""}`;
    case "op": return `(${render(x.left)} ${SYM[x.op]} ${render(x.right)})`;
    case "percent": return `(${render(x.numerator)} ÷ ${render(x.denominator)} × 100%)`;
    case "ratio": return `(${render(x.numerator)} ÷ ${render(x.denominator)})`;
    case "fn": return `${x.fn.toUpperCase()}(${(x.args ?? []).map(render).join(", ")})`;
    case "wavg": return `WEIGHTED AVG(${(x.items ?? []).map((i) => `${render(i.value)} @ ${render(i.weight)}`).join(", ")})`;
    case "if": return `IF ${renderCond(x.cond)} THEN ${render(x.then)} ELSE ${render(x.else)}`;
    case "target": return "TARGET";
    case "achievement": return `ACHIEVEMENT(${render(x.actual)} vs ${x.target ? render(x.target) : "TARGET"})`;
    case "kpi": return `KPI ${x.code}`;
  }
  return "?";
}
function renderCond(c: Cond): string {
  if (!c) return "?";
  if (c.type === "cmp") return `${render(c.left)} ${SYM[c.op]} ${render(c.right)}`;
  if (c.type === "not") return `NOT (${renderCond(c.arg)})`;
  return `(${(c.args ?? []).map(renderCond).join(c.type === "and" ? " AND " : " OR ")})`;
}

/* ── Evaluation ───────────────────────────────────────────────────────────── */

/** Result states (the brief's list). VALID and ZERO carry a value that counts; the rest explain why not. */
export const STATES = ["VALID", "ZERO", "MISSING", "INCOMPLETE", "STALE", "INVALID", "NOT_APPLICABLE", "INSUFFICIENT_SAMPLE", "AWAITING_VERIFICATION", "PROVISIONAL", "BLOCKED"] as const;
export type State = (typeof STATES)[number];
/** States without a value, most serious first. */
const NO_VALUE: State[] = ["BLOCKED", "INVALID", "MISSING", "NOT_APPLICABLE"];
/** States with a value that can't count officially, most serious first. */
const FLAGGED: State[] = ["AWAITING_VERIFICATION", "INCOMPLETE", "STALE", "INSUFFICIENT_SAMPLE", "PROVISIONAL"];

export interface Operand { value: Dec | null; state: State; reasons: string[]; flags?: State[] }
export const valueOf = (v: Dec, reasons: string[] = []): Operand => ({ value: v, state: D.isZeroDec(v) ? "ZERO" : "VALID", reasons });
export const noValue = (state: State, reason: string): Operand => ({ value: null, state, reasons: [reason] });

export interface EvalEnv {
  metric(ref: { metric: string; agg: MetricAgg }): Operand;
  target(): Operand;
  direction: "HIGHER" | "LOWER" | "RANGE";
  kpi?(code: string, depth: number): Operand;
  places?: number;
}
export interface Step { path: string; text: string; value: string | null; state: State }
export interface EvalResult extends Operand { steps: Step[] }

/** Combines operands: any without a value decides the state (most serious first); flags carry through. */
function merge(ops: Operand[], compute: () => Dec | Operand): Operand {
  const reasons = ops.flatMap((o) => o.reasons);
  for (const s of NO_VALUE) if (ops.some((o) => o.state === s || (o.value === null && o.state === s))) return { value: null, state: s, reasons };
  const missing = ops.find((o) => o.value === null);
  if (missing) return { value: null, state: missing.state, reasons };
  const flags = [...new Set(ops.flatMap((o) => [...(o.flags ?? []), ...(FLAGGED.includes(o.state) ? [o.state] : [])]))];
  const r = compute();
  if ("state" in r) return { ...r, reasons: [...reasons, ...r.reasons] };
  const top = FLAGGED.find((f) => flags.includes(f));
  return { value: r, state: top ?? (D.isZeroDec(r) ? "ZERO" : "VALID"), reasons, flags };
}

export function evaluate(root: Node, env: EvalEnv, depth = 0): EvalResult {
  const steps: Step[] = [];
  let count = 0;
  const note = (path: string, text: string, o: Operand) => { steps.push({ path, text, value: o.value ? D.str(o.value) : null, state: o.state }); return o; };
  const divide = (a: Dec, b: Dec): Dec | Operand => (D.isZeroDec(b) ? noValue("NOT_APPLICABLE", "The denominator is zero: there is no result (never shown as zero)") : D.div(a, b));

  const cond = (c: Cond, path: string): { ok: boolean | null; op: Operand } => {
    if (c.type === "cmp") {
      const l = ev(c.left, `${path}.left`), r = ev(c.right, `${path}.right`);
      const m = merge([l, r], () => D.ZERO);
      if (m.value === null) return { ok: null, op: m };
      const k = D.cmp(l.value!, r.value!);
      const ok = { gt: k > 0, gte: k >= 0, lt: k < 0, lte: k <= 0, eq: k === 0, ne: k !== 0 }[c.op];
      return { ok, op: m };
    }
    if (c.type === "not") { const x = cond(c.arg, `${path}.arg`); return { ok: x.ok === null ? null : !x.ok, op: x.op }; }
    const parts = c.args.map((a, i) => cond(a, `${path}.args[${i}]`));
    const unknown = parts.find((p) => p.ok === null);
    if (unknown) return unknown;
    const ok = c.type === "and" ? parts.every((p) => p.ok) : parts.some((p) => p.ok);
    return { ok, op: merge(parts.map((p) => p.op), () => D.ZERO) };
  };

  const ev = (n: Node, path: string): Operand => {
    if (++count > LIMITS.steps) throw Object.assign(new Error(`The formula takes more than ${LIMITS.steps} steps`), { statusCode: 422 });
    switch (n.type) {
      case "metric": {
        const o = env.metric({ metric: n.metric.toUpperCase(), agg: (n.agg ?? "DEFAULT") as MetricAgg });
        return note(path, `${render(n)} = ${o.value ? D.str(o.value) : o.state.toLowerCase().replace(/_/g, " ")}`, o);
      }
      case "const": return note(path, `constant ${n.value}`, valueOf(D.dec(n.value)));
      case "op": {
        const l = ev(n.left, `${path}.left`), r = ev(n.right, `${path}.right`);
        const o = merge([l, r], () => {
          const a = l.value!, b = r.value!;
          return n.op === "add" ? D.add(a, b) : n.op === "sub" ? D.sub(a, b) : n.op === "mul" ? D.mul(a, b) : divide(a, b);
        });
        return note(path, `${l.value ? D.str(l.value) : "?"} ${SYM[n.op]} ${r.value ? D.str(r.value) : "?"}`, o);
      }
      case "percent": case "ratio": {
        const a = ev(n.numerator, `${path}.numerator`), b = ev(n.denominator, `${path}.denominator`);
        const o = merge([a, b], () => {
          const q = divide(a.value!, b.value!);
          return "state" in q || n.type === "ratio" ? q : D.mul(q, D.HUNDRED);
        });
        return note(path, `${a.value ? D.str(a.value) : "?"} ÷ ${b.value ? D.str(b.value) : "?"}${n.type === "percent" ? " × 100" : ""}`, o);
      }
      case "fn": {
        const vs = n.args.map((a, i) => ev(a, `${path}.args[${i}]`));
        const o = merge(vs, () => {
          const xs = vs.map((v) => v.value!);
          if (n.fn === "sum") return xs.reduce(D.add);
          if (n.fn === "avg") return D.div(xs.reduce(D.add), D.dec(xs.length));
          return xs.reduce(n.fn === "min" ? D.min : D.max);
        });
        return note(path, `${n.fn.toUpperCase()} of ${vs.length} value(s)`, o);
      }
      case "wavg": {
        const vs = n.items.map((it, i) => [ev(it.value, `${path}.items[${i}].value`), ev(it.weight, `${path}.items[${i}].weight`)] as const);
        const o = merge(vs.flat(), () => {
          let num = D.ZERO, den = D.ZERO;
          for (const [v, w] of vs) {
            if (D.isNeg(w.value!)) return noValue("INVALID", "A weight is negative");
            num = D.add(num, D.mul(v.value!, w.value!)); den = D.add(den, w.value!);
          }
          return divide(num, den);
        });
        return note(path, `weighted average of ${vs.length} value(s)`, o);
      }
      case "if": {
        const c = cond(n.cond, `${path}.cond`);
        if (c.ok === null) return note(path, "the condition can't be decided", { ...c.op, value: null });
        const branch = c.ok ? ev(n.then, `${path}.then`) : ev(n.else, `${path}.else`);
        const o = merge([{ ...c.op, value: D.ZERO, state: c.op.state === "ZERO" ? "VALID" : c.op.state }, branch], () => branch.value!);
        return note(path, `condition is ${c.ok ? "true" : "false"}`, o);
      }
      case "target": return note(path, "target", env.target());
      case "achievement": {
        const a = ev(n.actual, `${path}.actual`), t = n.target ? ev(n.target, `${path}.target`) : env.target();
        const o = merge([a, t], () => achievementOf(a.value!, t.value!, env.direction));
        return note(path, `achievement (${env.direction.toLowerCase()} is better)`, o);
      }
      case "kpi": {
        if (!env.kpi) return noValue("BLOCKED", "KPI references can't be evaluated here");
        if (depth >= LIMITS.kpiDepth) return noValue("BLOCKED", "KPI references nest too deep");
        return note(path, `KPI ${n.code}`, env.kpi(n.code.toUpperCase(), depth + 1));
      }
    }
    return noValue("INVALID", "Unknown part");
  };

  const out = ev(root, "formula");
  return { ...out, reasons: [...new Set(out.reasons)], steps };
}

/**
 * Achievement percentage. Higher is better: actual ÷ target × 100. Lower is better: target ÷ actual × 100 (a zero
 * actual against a positive target is full achievement of a "less is better" goal only through the scoring rule,
 * so here it has no ratio). A zero target has no achievement percentage.
 */
export function achievementOf(actual: Dec, target: Dec, direction: "HIGHER" | "LOWER" | "RANGE"): Dec | Operand {
  if (direction === "LOWER") {
    if (D.isZeroDec(actual)) return noValue("NOT_APPLICABLE", "A zero actual against a lower-is-better target has no percentage; the scoring rule decides");
    return D.mul(D.div(target, actual), D.HUNDRED);
  }
  if (D.isZeroDec(target)) return noValue("NOT_APPLICABLE", "A zero target has no achievement percentage (use a zero-tolerance target)");
  return D.mul(D.div(actual, target), D.HUNDRED);
}
