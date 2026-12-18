/**
 * DPMS Task 05: target configuration and resolution. A KPI version carries its default target. The resolver asks
 * an override provider first: employee, team, department, company and template overrides belong to Task 06, so
 * the provider today returns nothing, and the default applies. Every resolution says where its target came from.
 */
import * as D from "./decimal.js";
import { evaluate, noValue, valueOf, type EvalEnv, type Node, type Operand, type Problem } from "./formula.js";

export const TARGET_TYPES = ["FIXED", "PERCENTAGE", "MIN_THRESHOLD", "MAX_THRESHOLD", "RANGE", "ZERO_TOLERANCE", "PERIOD_BASED", "FORMULA", "WORKING_DAY_ADJUSTED"] as const;
export type TargetType = (typeof TARGET_TYPES)[number];
export const DIRECTIONS = ["HIGHER", "LOWER", "RANGE"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export interface TargetConfig {
  type: TargetType;
  /** FIXED, PERCENTAGE, MIN_THRESHOLD, MAX_THRESHOLD; the fallback for PERIOD_BASED. */
  value?: string | null;
  /** RANGE. */
  min?: string | null;
  max?: string | null;
  /** PERIOD_BASED: a value per period key ("2026-09", "2026-Q3", "2026"). */
  periods?: { period: string; value: string }[];
  /** FORMULA: a target computed from metrics (e.g. last period's actual × 1.1). */
  formula?: Node | null;
  /** WORKING_DAY_ADJUSTED: the target for one working day. */
  perWorkingDay?: string | null;
}

export function targetProblems(t: unknown, direction: unknown): Problem[] {
  const p: Problem[] = [];
  const bad = (field: string, message: string) => p.push({ path: `target.${field}`, message });
  if (!t || typeof t !== "object") return [{ path: "target", message: "Configure a target" }];
  const x = t as TargetConfig;
  if (!TARGET_TYPES.includes(x.type)) return [{ path: "target.type", message: `The target type is one of ${TARGET_TYPES.join(", ")}` }];
  if (!DIRECTIONS.includes(direction as Direction)) bad("direction", "Pick higher is better, lower is better, or within a range");
  const num = (f: "value" | "min" | "max" | "perWorkingDay") => {
    const v = x[f];
    if (v === null || v === undefined || v === "") { bad(f, "A number is required"); return null; }
    const d = D.tryDec(v);
    if (!d) bad(f, `"${String(v)}" isn't a number`);
    else if (D.isNeg(d)) bad(f, "A target can't be negative");
    return d;
  };
  switch (x.type) {
    case "FIXED": num("value"); break;
    case "PERCENTAGE": { const v = num("value"); if (v && D.cmp(v, D.dec(1000)) > 0) bad("value", "A percentage target above 1000% is almost certainly a mistake"); break; }
    case "MIN_THRESHOLD": num("value"); if (direction !== "HIGHER") bad("direction", "A minimum threshold means higher is better"); break;
    case "MAX_THRESHOLD": num("value"); if (direction !== "LOWER") bad("direction", "A maximum threshold means lower is better"); break;
    case "RANGE": {
      const a = num("min"), b = num("max");
      if (direction !== "RANGE") bad("direction", "A target range means performance is judged within a range");
      if (a && b && D.cmp(a, b) >= 0) bad("max", "The range's maximum must be above its minimum");
      break;
    }
    case "ZERO_TOLERANCE": if (direction !== "LOWER") bad("direction", "Zero tolerance means lower is better (the target is zero)"); break;
    case "PERIOD_BASED": {
      if (!Array.isArray(x.periods) || !x.periods.length) bad("periods", "Give at least one period's target");
      const keys = new Set<string>();
      for (const [i, r] of (x.periods ?? []).entries()) {
        if (!/^\d{4}(-(0[1-9]|1[0-2]|Q[1-4]|H[12]))?$/.test(String(r?.period))) bad(`periods[${i}].period`, "A period is YYYY, YYYY-MM, YYYY-Qn or YYYY-Hn");
        if (keys.has(String(r?.period))) bad(`periods[${i}].period`, `${r.period} is given twice`);
        keys.add(String(r?.period));
        const d = D.tryDec(r?.value);
        if (!d || D.isNeg(d)) bad(`periods[${i}].value`, "A non-negative number is required");
      }
      break;
    }
    case "FORMULA": if (!x.formula) bad("formula", "Build the target's formula"); break;
    case "WORKING_DAY_ADJUSTED": num("perWorkingDay"); break;
  }
  return p;
}

/** The period a target is asked for: days and keys. */
export interface PeriodInfo { from: string; to: string; key: string }
export function periodKeys(p: PeriodInfo): string[] {
  const y = p.from.slice(0, 4), m = Number(p.from.slice(5, 7));
  return [p.key, `${y}-${String(m).padStart(2, "0")}`, `${y}-Q${Math.ceil(m / 3)}`, `${y}-H${m <= 6 ? 1 : 2}`, y];
}

/**
 * Where overrides come from (Task 06). The order is fixed and deterministic: the most specific layer that has an
 * override wins. Within one layer there must be at most one override in force: two or more (even with equal values)
 * are ambiguous, and the target is BLOCKED rather than one being picked. An override that isn't a valid target for
 * the KPI's direction is INVALID, never skipped in favour of the next layer.
 */
export const OVERRIDE_LAYERS = ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "TEMPLATE"] as const;
export type OverrideLayer = (typeof OVERRIDE_LAYERS)[number];
export interface OverrideCandidate { id: string; target: TargetConfig; label?: string }
export interface OverrideProvider {
  /** Every override in force at this layer for the KPI and context: one, none, or (a problem) several. */
  find(kpiCode: string, layer: OverrideLayer, ctx: TargetContext): Promise<TargetConfig | OverrideCandidate[] | null> | TargetConfig | OverrideCandidate[] | null;
}
/** Task 05: no overrides exist yet. */
export const NO_OVERRIDES: OverrideProvider = { find: () => null };

export interface TargetContext {
  period: PeriodInfo;
  level: "EMPLOYEE" | "TEAM" | "DEPARTMENT" | "COMPANY" | "GROUP";
  entityId: string | null;
  /** Working days in the period, and whether they come from an authoritative calendar (holidays included). */
  workingDays?: { count: number; authoritative: boolean; note: string } | null;
  /** The KPI's direction, to validate overrides against. */
  direction?: Direction;
  /** Evaluates a FORMULA target against the same inputs. */
  formulaEnv?: Omit<EvalEnv, "target"> | null;
}

export interface ResolvedTarget {
  type: TargetType;
  source: "DEFAULT" | `OVERRIDE_${OverrideLayer}`;
  /** The figure the achievement is measured against (the minimum for a range, zero for zero tolerance). */
  target: Operand;
  min: string | null;
  max: string | null;
  explanation: string;
  /** The override records the target came from (one), or that made it ambiguous (several). */
  overrideIds: string[];
}

export async function resolveTarget(kpiCode: string, def: TargetConfig, ctx: TargetContext, overrides: OverrideProvider = NO_OVERRIDES): Promise<ResolvedTarget> {
  for (const layer of OVERRIDE_LAYERS) {
    const found = await overrides.find(kpiCode, layer, ctx);
    const list: OverrideCandidate[] = !found ? [] : Array.isArray(found) ? found : [{ id: "(provider)", target: found }];
    if (!list.length) continue;
    const source = `OVERRIDE_${layer}` as const;
    const ids = list.map((o) => o.id);
    if (list.length > 1) {
      return { type: list[0].target?.type ?? def.type, source, min: null, max: null, overrideIds: ids, target: noValue("BLOCKED", `${list.length} ${layer.toLowerCase()} target overrides are in force for ${kpiCode} (${ids.join(", ")}): ambiguous, so none is applied`), explanation: "ambiguous overrides at one layer" };
    }
    const problems = targetProblems(list[0].target, ctx.direction ?? (def.type === "RANGE" ? "RANGE" : def.type === "MAX_THRESHOLD" || def.type === "ZERO_TOLERANCE" ? "LOWER" : "HIGHER"));
    if (problems.length) {
      return { type: list[0].target?.type ?? def.type, source, min: null, max: null, overrideIds: ids, target: noValue("INVALID", `The ${layer.toLowerCase()} override ${ids[0]} isn't a valid target: ${problems.map((p) => p.message).join("; ")}`), explanation: "invalid override" };
    }
    return { ...concrete(list[0].target, ctx), source, overrideIds: ids };
  }
  return { ...concrete(def, ctx), source: "DEFAULT", overrideIds: [] };
}

function concrete(t: TargetConfig, ctx: TargetContext): Omit<ResolvedTarget, "source" | "overrideIds"> {
  const base = { type: t.type, min: null as string | null, max: null as string | null };
  switch (t.type) {
    case "FIXED": case "PERCENTAGE": case "MIN_THRESHOLD": case "MAX_THRESHOLD":
      return { ...base, target: valueOf(D.dec(t.value)), explanation: `${t.type.toLowerCase().replace(/_/g, " ")} target ${t.value}${t.type === "PERCENTAGE" ? "%" : ""}` };
    case "RANGE":
      return { ...base, min: String(t.min), max: String(t.max), target: valueOf(D.dec(t.min)), explanation: `within ${t.min} to ${t.max}` };
    case "ZERO_TOLERANCE":
      return { ...base, target: valueOf(D.ZERO), explanation: "zero tolerance: any occurrence fails" };
    case "PERIOD_BASED": {
      const keys = periodKeys(ctx.period);
      const hit = keys.map((k) => (t.periods ?? []).find((p) => p.period === k)).find(Boolean);
      if (hit) return { ...base, target: valueOf(D.dec(hit.value)), explanation: `the target for ${hit.period}: ${hit.value}` };
      if (t.value) return { ...base, target: valueOf(D.dec(t.value)), explanation: `no target for ${ctx.period.key}; the default ${t.value}` };
      return { ...base, target: noValue("BLOCKED", `No target is set for ${ctx.period.key}`), explanation: "no target for this period" };
    }
    case "FORMULA": {
      if (!t.formula || !ctx.formulaEnv) return { ...base, target: noValue("BLOCKED", "The target formula can't be evaluated here"), explanation: "formula target" };
      const r = evaluate(t.formula, { ...ctx.formulaEnv, target: () => noValue("INVALID", "A target formula can't refer to the target") });
      return { ...base, target: { value: r.value, state: r.state, reasons: r.reasons }, explanation: "computed from the target formula" };
    }
    case "WORKING_DAY_ADJUSTED": {
      const wd = ctx.workingDays;
      if (!wd) return { ...base, target: noValue("BLOCKED", "No working-day calendar for this period"), explanation: "working-day adjusted" };
      const v = D.mul(D.dec(t.perWorkingDay), D.dec(wd.count));
      // Without an authoritative calendar (holidays), the target is shown but can't be official.
      const target: Operand = wd.authoritative ? valueOf(v) : { value: v, state: "PROVISIONAL", reasons: [wd.note], flags: ["PROVISIONAL"] };
      return { ...base, target, explanation: `${t.perWorkingDay} × ${wd.count} working days${wd.authoritative ? "" : " (weekends only: holidays aren't available)"}` };
    }
  }
}
