/**
 * DPMS Task 05: KPI scoring methods. Each turns a formula result (and its target) into points between the KPI's
 * minimum and maximum, exactly, with an explanation. Precision and rounding default to the published Task 02 policy.
 * No method gives negative points, or points above the maximum, unless a stretch is configured with an explicit
 * authorization reference, and never above the stretch cap.
 */
import * as D from "./decimal.js";
import type { Dec } from "./decimal.js";
import { achievementOf, noValue, type Operand, type Problem, type State } from "./formula.js";
import type { Direction, ResolvedTarget } from "./targets.js";

export const SCORING_METHODS = ["PROPORTIONAL", "SLABS", "PASS_FAIL", "RANGE", "THRESHOLD", "CONDITIONAL", "MANUAL", "CHECKLIST", "COMPOSITE"] as const;
export type ScoringMethod = (typeof SCORING_METHODS)[number];

export interface Slab { from: string | null; to: string | null; fromInclusive: boolean; toInclusive: boolean; points: string; label?: string }
export interface Rule { variable: "VALUE" | "ACHIEVEMENT"; op: "gt" | "gte" | "lt" | "lte" | "eq"; than: string }
export interface ScoringConfig {
  method: ScoringMethod;
  maxPoints: string;
  minPoints?: string;
  /** Null: the policy's. */
  precision?: number | null;
  rounding?: D.Rounding | null;
  /** What slabs, thresholds and conditions read. */
  basis?: "ACHIEVEMENT" | "VALUE";
  /** CAP: never above the maximum. STRETCH: up to stretchCapPercent of the maximum, with an authorization reference. */
  overachievement?: "CAP" | "STRETCH";
  stretchCapPercent?: string | null;
  aboveMaxAuthorization?: string;
  slabs?: Slab[];
  /** THRESHOLD: below this (value or achievement) the minimum; at the target the maximum; linear between. */
  threshold?: string | null;
  /** RANGE: outside the range, ZERO points or LINEAR decline to zero over `tolerance`. */
  rangeOutside?: "ZERO" | "LINEAR";
  tolerance?: string | null;
  /** CONDITIONAL: the first rule whose conditions all hold decides the scoring; else the default. */
  rules?: { when: Rule[]; scoring: ScoringConfig }[];
  default?: ScoringConfig | null;
  /** CHECKLIST. */
  checklist?: { id: string; label: string; points: string; mandatory?: boolean }[];
  mandatoryFailure?: "ZERO" | "NONE";
  /** COMPOSITE: validated sub-KPIs and their weights (percent, adding to 100). */
  components?: { kpi: string; weight: string }[];
}

export interface PolicyDefaults { precision: number; rounding: D.Rounding; policyVersionId: string | null }

/* ── Validation ───────────────────────────────────────────────────────────── */

export function scoringProblems(c: unknown, ctx: { direction: Direction; targetType?: string; targetIsZero?: boolean; componentKpis?: (code: string) => boolean }, path = "scoring", depth = 0): Problem[] {
  const p: Problem[] = [];
  const bad = (f: string, m: string) => p.push({ path: `${path}.${f}`, message: m });
  if (!c || typeof c !== "object") return [{ path, message: "Configure the scoring" }];
  const x = c as ScoringConfig;
  if (!SCORING_METHODS.includes(x.method)) return [{ path: `${path}.method`, message: `The method is one of ${SCORING_METHODS.join(", ")}` }];
  const maxP = D.tryDec(x.maxPoints), minP = D.tryDec(x.minPoints ?? "0");
  if (!maxP || D.cmp(maxP, D.ZERO) <= 0) bad("maxPoints", "Maximum points must be above zero");
  if (!minP || D.isNeg(minP)) bad("minPoints", "Minimum points can't be negative");
  if (maxP && minP && D.cmp(minP, maxP) >= 0) bad("minPoints", "Minimum points must be below the maximum");
  if (x.precision !== undefined && x.precision !== null && !(Number.isInteger(x.precision) && x.precision >= 0 && x.precision <= 6)) bad("precision", "0 to 6 decimal places");
  if (x.rounding && !["HALF_UP", "HALF_EVEN", "FLOOR", "CEIL"].includes(x.rounding)) bad("rounding", "Unknown rounding");
  let ceiling = maxP;
  if (x.overachievement === "STRETCH") {
    const cap = D.tryDec(x.stretchCapPercent);
    if (!cap || D.cmp(cap, D.HUNDRED) <= 0 || D.cmp(cap, D.dec(150)) > 0) bad("stretchCapPercent", "A stretch cap is above 100% and at most 150% of the maximum");
    if (!x.aboveMaxAuthorization || x.aboveMaxAuthorization.trim().length < 5) bad("aboveMaxAuthorization", "Points above the maximum need a reference to the policy decision that allows them");
    if (cap && maxP) ceiling = D.div(D.mul(maxP, cap), D.HUNDRED);
  }
  const pointsOk = (v: unknown, f: string) => {
    const d = D.tryDec(v);
    if (!d) { bad(f, "Points must be a number"); return; }
    if (D.isNeg(d)) bad(f, "Points can't be negative");
    else if (ceiling && D.cmp(d, ceiling) > 0) bad(f, `${D.str(d)} points is more than possible (${D.str(ceiling)})`);
    else if (minP && D.cmp(d, minP) < 0) bad(f, `${D.str(d)} points is below the minimum (${D.str(minP)})`);
  };
  // Task 05 review (A6): a zero target, or zero tolerance, has no achievement percentage. Methods that read the
  // achievement can't score it; they must read the value, or pass/fail.
  const readsAchievement = (cfg: ScoringConfig): boolean => cfg.method === "PROPORTIONAL"
    || (["SLABS", "THRESHOLD"].includes(cfg.method) && (cfg.basis ?? "ACHIEVEMENT") === "ACHIEVEMENT")
    || (cfg.method === "CONDITIONAL" && ((cfg.rules ?? []).some((r) => (r?.when ?? []).some((w) => w?.variable === "ACHIEVEMENT")) || (!!cfg.default && readsAchievement(cfg.default)) || (cfg.rules ?? []).some((r) => !!r?.scoring && readsAchievement(r.scoring))));
  if (depth === 0 && (ctx.targetType === "ZERO_TOLERANCE" || ctx.targetIsZero) && readsAchievement(x)) {
    bad("method", ctx.targetType === "ZERO_TOLERANCE"
      ? "Zero tolerance has no achievement percentage: score it pass/fail, or with slabs, a threshold or conditions on the value"
      : "A zero target has no achievement percentage: use a zero-tolerance target, or score on the value (or pass/fail)");
  }
  if (x.overachievement && !["CAP", "STRETCH"].includes(x.overachievement)) bad("overachievement", "CAP or STRETCH");
  switch (x.method) {
    case "SLABS": p.push(...slabProblems(x.slabs, `${path}.slabs`, pointsOk)); break;
    case "THRESHOLD": { const t = D.tryDec(x.threshold); if (!t || D.isNeg(t)) bad("threshold", "Give the threshold below which no points are earned"); break; }
    case "RANGE":
      if (ctx.direction !== "RANGE") bad("method", "Range scoring needs a within-range direction and a range target");
      if (x.rangeOutside === "LINEAR") { const t = D.tryDec(x.tolerance); if (!t || D.cmp(t, D.ZERO) <= 0) bad("tolerance", "Give how far outside the range points fall to zero"); }
      break;
    case "CONDITIONAL":
      if (depth > 2) bad("rules", "Conditional scoring nests at most 2 levels");
      if (!Array.isArray(x.rules) || !x.rules.length) bad("rules", "Give at least one rule");
      for (const [i, r] of (x.rules ?? []).entries()) {
        if (!Array.isArray(r?.when) || !r.when.length) bad(`rules[${i}].when`, "A rule needs at least one condition");
        for (const [j, w] of (r?.when ?? []).entries()) {
          if (!["VALUE", "ACHIEVEMENT"].includes(w?.variable)) bad(`rules[${i}].when[${j}]`, "A condition reads the value or the achievement");
          if (!["gt", "gte", "lt", "lte", "eq"].includes(w?.op)) bad(`rules[${i}].when[${j}]`, "Unknown comparison");
          if (!D.tryDec(w?.than)) bad(`rules[${i}].when[${j}]`, "Compare with a number");
        }
        p.push(...scoringProblems({ ...r?.scoring, maxPoints: r?.scoring?.maxPoints ?? x.maxPoints }, ctx, `${path}.rules[${i}].scoring`, depth + 1));
      }
      if (!x.default) bad("default", "Say how to score when no rule applies");
      else p.push(...scoringProblems({ ...x.default, maxPoints: x.default.maxPoints ?? x.maxPoints }, ctx, `${path}.default`, depth + 1));
      break;
    case "CHECKLIST": {
      if (!Array.isArray(x.checklist) || !x.checklist.length) { bad("checklist", "Give the checklist items"); break; }
      let total = D.ZERO;
      const ids = new Set<string>();
      for (const [i, it] of x.checklist.entries()) {
        if (!it?.id || ids.has(it.id)) bad(`checklist[${i}].id`, "Each item needs a unique id");
        ids.add(it?.id);
        if (!it?.label) bad(`checklist[${i}].label`, "Each item needs a label");
        const d = D.tryDec(it?.points);
        if (!d || D.isNeg(d)) bad(`checklist[${i}].points`, "Points can't be negative");
        else total = D.add(total, d);
      }
      if (maxP && D.cmp(total, maxP) !== 0) bad("checklist", `The items add up to ${D.str(total)}, not the maximum ${D.str(maxP)}`);
      break;
    }
    case "COMPOSITE": {
      if (!Array.isArray(x.components) || x.components.length < 2) { bad("components", "A composite needs at least two validated components"); break; }
      let total = D.ZERO;
      const seen = new Set<string>();
      for (const [i, cpt] of x.components.entries()) {
        const code = String(cpt?.kpi ?? "").toUpperCase();
        if (seen.has(code)) bad(`components[${i}].kpi`, `${code} is listed twice`);
        seen.add(code);
        if (!ctx.componentKpis?.(code)) bad(`components[${i}].kpi`, `${code || "(none)"} isn't a published KPI`);
        const w = D.tryDec(cpt?.weight);
        if (!w || D.cmp(w, D.ZERO) <= 0) bad(`components[${i}].weight`, "A weight is above zero");
        else total = D.add(total, w);
      }
      if (D.cmp(total, D.HUNDRED) !== 0) bad("components", `The weights add up to ${D.str(total)}%, not 100%`);
      break;
    }
    case "PASS_FAIL": case "PROPORTIONAL": case "MANUAL": break;
  }
  return p;
}

/** Slabs must cover every possible value once: no gaps, no overlaps, valid boundaries, possible points. */
export function slabProblems(slabs: unknown, path: string, pointsOk?: (v: unknown, f: string) => void): Problem[] {
  const p: Problem[] = [];
  const bad = (f: string, m: string) => p.push({ path: `${path}${f}`, message: m });
  if (!Array.isArray(slabs) || !slabs.length) return [{ path, message: "Give at least one slab" }];
  const xs = (slabs as Slab[]).map((s, i) => ({ ...s, i, f: s.from === null || s.from === "" ? null : D.tryDec(s.from), t: s.to === null || s.to === "" ? null : D.tryDec(s.to) }));
  for (const s of xs) {
    if (s.from !== null && s.from !== "" && !s.f) bad(`[${s.i}].from`, "The start isn't a number");
    if (s.to !== null && s.to !== "" && !s.t) bad(`[${s.i}].to`, "The end isn't a number");
    if (s.f && s.t) {
      const k = D.cmp(s.f, s.t);
      if (k > 0) bad(`[${s.i}]`, "The slab starts after it ends");
      if (k === 0 && !(s.fromInclusive && s.toInclusive)) bad(`[${s.i}]`, "A slab of one value must include it at both ends");
    }
    pointsOk?.(s.points, `slabs[${s.i}].points`);
  }
  if (p.length) return p;
  const lo = (s: (typeof xs)[number]) => s.f;
  const sorted = [...xs].sort((a, b) => (lo(a) === null ? -1 : lo(b) === null ? 1 : D.cmp(lo(a)!, lo(b)!)));
  if (sorted.filter((s) => s.f === null).length > 1) bad("", "Only one slab can start from the lowest value");
  if (sorted.filter((s) => s.t === null).length > 1) bad("", "Only one slab can run to the highest value");
  if (sorted[0].f !== null && D.cmp(sorted[0].f, D.ZERO) > 0) bad(`[${sorted[0].i}].from`, `Values below ${D.str(sorted[0].f)} have no slab`);
  if (sorted[0].f !== null && D.cmp(sorted[0].f, D.ZERO) === 0 && !sorted[0].fromInclusive) bad(`[${sorted[0].i}].from`, "Zero has no slab: include it in the first slab");
  if (sorted[sorted.length - 1].t !== null) bad(`[${sorted[sorted.length - 1].i}].to`, `Values above ${D.str(sorted[sorted.length - 1].t!)} have no slab: leave the last slab open`);
  for (let k = 1; k < sorted.length; k++) {
    const a = sorted[k - 1], b = sorted[k];
    if (a.t === null) { bad(`[${b.i}]`, `Overlaps slab ${a.i + 1}, which is open-ended`); continue; }
    if (b.f === null) continue;
    const c = D.cmp(a.t, b.f);
    if (c < 0) bad(`[${b.i}].from`, `Gap between ${D.str(a.t)} and ${D.str(b.f)}`);
    else if (c > 0) bad(`[${b.i}].from`, `Overlaps the slab ending at ${D.str(a.t)}`);
    else if (a.toInclusive && b.fromInclusive) bad(`[${b.i}].from`, `${D.str(b.f)} is in two slabs: make one boundary exclusive`);
    else if (!a.toInclusive && !b.fromInclusive) bad(`[${b.i}].from`, `${D.str(b.f)} is in no slab: make one boundary inclusive`);
  }
  return p;
}

/* ── Scoring ──────────────────────────────────────────────────────────────── */

export interface ScoreInput {
  result: Operand;
  target: ResolvedTarget;
  direction: Direction;
  policy: PolicyDefaults;
  manual?: { points: string; enteredBy: string; verifiedBy?: string | null } | null;
  checked?: string[];
  components?: Map<string, { points: Dec | null; maxPoints: Dec; state: State }>;
  /** The formula already is an achievement percentage (its root is ACHIEVEMENT): scoring uses it as is. */
  resultIsAchievement?: boolean;
}
export interface ScoreResult {
  points: string | null;
  unrounded: string | null;
  state: State;
  achievement: string | null;
  slab: { index: number; label: string; from: string | null; to: string | null } | null;
  capped: "AT_MAX" | "AT_STRETCH_CAP" | "AT_MIN" | null;
  explanation: string[];
  reasons: string[];
}

export function score(cfg: ScoringConfig, input: ScoreInput): ScoreResult {
  const explanation: string[] = [];
  const maxP = D.dec(cfg.maxPoints), minP = D.dec(cfg.minPoints ?? "0");
  const precision = cfg.precision ?? input.policy.precision;
  const rounding = cfg.rounding ?? input.policy.rounding;
  const r = input.result, t = input.target.target;
  const out = (points: Dec | null, state: State, extra: Partial<ScoreResult> = {}): ScoreResult => ({
    points: points ? D.fixed(points, precision, rounding) : null, unrounded: points ? D.str(points) : null, state,
    achievement: null, slab: null, capped: null, explanation, reasons: [...new Set([...r.reasons, ...(t.reasons ?? [])])], ...extra,
  });

  // Methods that don't read the formula result.
  if (cfg.method === "MANUAL") {
    const m = input.manual;
    if (!m) return out(null, "MISSING", { reasons: ["No manual assessment entered"] });
    const pts = D.tryDec(m.points);
    if (!pts || D.isNeg(pts) || D.cmp(pts, maxP) > 0) return out(null, "INVALID", { reasons: [`Manual points must be 0 to ${D.str(maxP)}`] });
    explanation.push(`manual assessment by ${m.enteredBy}: ${D.str(pts)} points`);
    if (!m.verifiedBy) return out(pts, "AWAITING_VERIFICATION", { reasons: ["A second person must verify the manual assessment"] });
    if (m.verifiedBy === m.enteredBy) return out(null, "INVALID", { reasons: ["Whoever assessed can't verify their own assessment"] });
    explanation.push(`verified by ${m.verifiedBy}`);
    return out(pts, D.isZeroDec(pts) ? "ZERO" : "VALID");
  }
  if (cfg.method === "CHECKLIST") {
    const checked = new Set(input.checked ?? []);
    let pts = D.ZERO;
    for (const it of cfg.checklist ?? []) {
      const ok = checked.has(it.id);
      explanation.push(`${ok ? "✓" : "✗"} ${it.label}${ok ? ` (+${it.points})` : ""}${!ok && it.mandatory ? " — mandatory" : ""}`);
      if (ok) pts = D.add(pts, D.dec(it.points));
    }
    const failed = (cfg.checklist ?? []).some((it) => it.mandatory && !checked.has(it.id));
    if (failed && (cfg.mandatoryFailure ?? "ZERO") === "ZERO") { explanation.push("a mandatory item is missing: no points"); pts = minP; }
    return out(pts, D.isZeroDec(pts) ? "ZERO" : "VALID");
  }
  if (cfg.method === "COMPOSITE") {
    let total = D.ZERO;
    const states: State[] = [];
    for (const c of cfg.components ?? []) {
      const s = input.components?.get(c.kpi.toUpperCase());
      if (!s || s.points === null) return out(null, s?.state ?? "MISSING", { reasons: [`Component ${c.kpi} has no score`] });
      if (!["VALID", "ZERO"].includes(s.state)) states.push(s.state);
      const share = D.mul(D.div(s.points, s.maxPoints), D.div(D.dec(c.weight), D.HUNDRED));
      explanation.push(`${c.kpi}: ${D.str(s.points)} of ${D.str(s.maxPoints)} × ${c.weight}%`);
      total = D.add(total, share);
    }
    const pts = D.mul(total, maxP);
    return out(pts, states[0] ?? (D.isZeroDec(pts) ? "ZERO" : "VALID"));
  }

  // The rest read the result: without one there are no points (missing is never zero).
  if (r.value === null) return out(null, r.state);
  if (t.value === null && !["CONDITIONAL"].includes(cfg.method)) return out(null, t.state === "MISSING" ? "BLOCKED" : t.state, { reasons: ["No target: nothing to measure against"] });
  const flags: State[] = [...(r.flags ?? []), ...(t.flags ?? []), r.state, t.state].filter((s) => !["VALID", "ZERO"].includes(s)) as State[];
  const carried = flags[0] ?? null;

  let ach: Dec | null = null;
  // A zero actual against a positive lower-is-better target is the best possible result: full points (never a
  // stretch, which needs a measurable over-achievement).
  let bestLower = false;
  if (input.resultIsAchievement) ach = r.value;
  else if (t.value !== null && input.target.type !== "ZERO_TOLERANCE") {
    const a = achievementOf(r.value, t.value, input.direction === "RANGE" ? "HIGHER" : input.direction);
    if (!("state" in a)) ach = a;
    else if (input.direction === "LOWER" && D.isZeroDec(r.value) && D.cmp(t.value, D.ZERO) > 0) { bestLower = true; explanation.push("zero against a lower-is-better target: the best possible result"); }
    else explanation.push(a.reasons[0]);
  }
  if (ach) explanation.push(`achievement ${D.fixed(ach, 2)}% (${input.direction.toLowerCase()} is better)`);
  const basis = cfg.basis ?? "ACHIEVEMENT";
  const x = basis === "VALUE" ? r.value : ach;

  let raw: Dec | null = null;
  let slab: ScoreResult["slab"] = null;
  switch (cfg.method) {
    case "PROPORTIONAL":
      if (!ach) { if (bestLower) { raw = maxP; explanation.push("full points"); } break; }
      raw = D.div(D.mul(maxP, ach), D.HUNDRED);
      explanation.push(`${D.str(maxP)} × ${D.fixed(ach, 2)}% = ${D.fixed(raw, 4)}`);
      break;
    case "SLABS": {
      if (!x) { if (bestLower && basis === "ACHIEVEMENT") { raw = maxP; explanation.push("full points (the best possible result is above every slab)"); } break; }
      const i = (cfg.slabs ?? []).findIndex((s) => inSlab(x, s));
      if (i < 0) return out(null, "INVALID", { reasons: [`${D.str(x)} falls in no slab`] });
      const s = cfg.slabs![i];
      raw = D.dec(s.points);
      slab = { index: i, label: s.label ?? `slab ${i + 1}`, from: s.from, to: s.to };
      explanation.push(`${basis === "VALUE" ? "value" : "achievement"} ${D.fixed(x, 2)} is in ${slab.label} (${s.from ?? "−∞"}${s.fromInclusive ? " incl." : ""} to ${s.to ?? "∞"}${s.toInclusive ? " incl." : ""}) → ${s.points} points`);
      break;
    }
    case "PASS_FAIL": {
      const pass = input.target.type === "ZERO_TOLERANCE" ? D.cmp(r.value, D.ZERO) <= 0
        : input.direction === "LOWER" ? D.cmp(r.value, t.value!) <= 0
          : input.direction === "RANGE" ? inRange(r.value, input.target)
            : D.cmp(r.value, t.value!) >= 0;
      raw = pass ? maxP : minP;
      explanation.push(pass ? "target met: pass" : "target not met: fail");
      break;
    }
    case "RANGE": {
      if (inRange(r.value, input.target)) { raw = maxP; explanation.push(`within ${input.target.min}–${input.target.max}: full points`); break; }
      if ((cfg.rangeOutside ?? "ZERO") === "ZERO") { raw = minP; explanation.push("outside the range: minimum points"); break; }
      const lo = D.dec(input.target.min), hi = D.dec(input.target.max), tol = D.dec(cfg.tolerance);
      const dist = D.cmp(r.value, lo) < 0 ? D.sub(lo, r.value) : D.sub(r.value, hi);
      const frac = D.cmp(dist, tol) >= 0 ? D.ZERO : D.sub(D.ONE, D.div(dist, tol));
      raw = D.max(minP, D.mul(maxP, frac));
      explanation.push(`${D.str(dist)} outside the range, tolerance ${D.str(tol)}: ${D.fixed(raw, 4)} points`);
      break;
    }
    case "THRESHOLD": {
      if (!x) { if (bestLower) { raw = maxP; explanation.push("target reached: maximum points"); } break; }
      const th = D.dec(cfg.threshold), full = basis === "VALUE" ? t.value! : D.HUNDRED;
      const lowerBetter = input.direction === "LOWER" && basis === "VALUE";
      const below = lowerBetter ? D.cmp(x, th) > 0 : D.cmp(x, th) < 0;
      const atTarget = lowerBetter ? D.cmp(x, full) <= 0 : D.cmp(x, full) >= 0;
      if (below) { raw = minP; explanation.push(`beyond the threshold ${D.str(th)}: minimum points`); }
      else if (atTarget) { raw = maxP; explanation.push("target reached: maximum points"); }
      else {
        const span = lowerBetter ? D.sub(th, full) : D.sub(full, th);
        const got = lowerBetter ? D.sub(th, x) : D.sub(x, th);
        raw = D.add(minP, D.mul(D.sub(maxP, minP), D.div(got, span)));
        explanation.push(`between the threshold and the target: ${D.fixed(raw, 4)} points`);
      }
      break;
    }
    case "CONDITIONAL": {
      const vars = { VALUE: r.value, ACHIEVEMENT: ach };
      // A condition on an achievement that doesn't exist can't be decided: never silently false (A6).
      const undecided = (cfg.rules ?? []).find((ru) => ru.when.some((w) => !vars[w.variable]));
      if (undecided) return out(null, "NOT_APPLICABLE", { reasons: ["A scoring condition reads the achievement, which this result doesn't have (zero target or zero actual): it can't be decided"] });
      const rule = (cfg.rules ?? []).find((ru) => ru.when.every((w) => {
        const k = D.cmp(vars[w.variable]!, D.dec(w.than));
        return { gt: k > 0, gte: k >= 0, lt: k < 0, lte: k <= 0, eq: k === 0 }[w.op];
      }));
      const sub = rule ? rule.scoring : cfg.default!;
      explanation.push(rule ? `rule ${cfg.rules!.indexOf(rule) + 1} applies: ${rule.when.map((w) => `${w.variable.toLowerCase()} ${w.op} ${w.than}`).join(" and ")}` : "no rule applies: the default scoring");
      const inner = score({ ...sub, maxPoints: sub.maxPoints ?? cfg.maxPoints, precision, rounding }, input);
      explanation.push(...inner.explanation.map((e) => `  ${e}`));
      if (inner.unrounded === null) return out(null, inner.state, { reasons: inner.reasons });
      raw = D.dec(inner.unrounded);
      slab = inner.slab;
      break;
    }
  }
  if (raw === null) return out(null, "NOT_APPLICABLE", { reasons: ["The scoring rule can't be applied to this result"], achievement: ach ? D.fixed(ach, 4) : null });

  // Caps: never below the minimum; above the maximum only with an authorized stretch, and never above its cap.
  let capped: ScoreResult["capped"] = null;
  const stretch = cfg.overachievement === "STRETCH" && cfg.aboveMaxAuthorization ? D.div(D.mul(maxP, D.dec(cfg.stretchCapPercent ?? "100")), D.HUNDRED) : maxP;
  if (D.cmp(raw, stretch) > 0) { raw = stretch; capped = D.cmp(stretch, maxP) > 0 ? "AT_STRETCH_CAP" : "AT_MAX"; explanation.push(`capped at ${D.str(stretch)} points${capped === "AT_STRETCH_CAP" ? ` (stretch authorized: ${cfg.aboveMaxAuthorization})` : ""}`); }
  if (D.cmp(raw, minP) < 0) { raw = minP; capped = "AT_MIN"; explanation.push(`raised to the minimum ${D.str(minP)} points`); }
  explanation.push(`points ${D.fixed(raw, precision, rounding)} (${precision} places, ${rounding.toLowerCase().replace("_", " ")}${input.policy.policyVersionId ? `, policy ${input.policy.policyVersionId}` : ", policy defaults"})`);
  const state: State = carried ?? (D.isZeroDec(raw) ? "ZERO" : "VALID");
  return out(raw, state, { achievement: ach ? D.fixed(ach, 4) : null, slab, capped });
}

function inSlab(x: Dec, s: Slab): boolean {
  if (s.from !== null && s.from !== "") { const k = D.cmp(x, D.dec(s.from)); if (k < 0 || (k === 0 && !s.fromInclusive)) return false; }
  if (s.to !== null && s.to !== "") { const k = D.cmp(x, D.dec(s.to)); if (k > 0 || (k === 0 && !s.toInclusive)) return false; }
  return true;
}
function inRange(v: Dec, t: ResolvedTarget): boolean {
  if (t.min === null || t.max === null) return false;
  return D.cmp(v, D.dec(t.min)) >= 0 && D.cmp(v, D.dec(t.max)) <= 0;
}

export const noScore = (state: State, reason: string) => ({ ...noValue(state, reason) });
