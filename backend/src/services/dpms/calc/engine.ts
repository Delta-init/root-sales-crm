/**
 * DPMS Task 07: the calculation engine. It holds no department formula: every number comes from a published KPI
 * version (Task 05), a resolved plan (Task 06), a policy version (Task 02) and the Task 04 data snapshot.
 *
 * For each entity: resolve and freeze its plan against the run's organization snapshot and "known at" instant; read
 * every KPI's inputs at the run's pinned data sequence (in bulk, one aggregation per window and KPI version); evaluate
 * the formula, the target (prorated only where the KPI is additive) and the scoring; decide what each KPI's data
 * allows (scored, missing, not applicable, blocked); normalize points by each KPI's maximum before its weight is
 * applied, once; apply allocations between responsibilities and the segments' shares of the period; map onto the
 * policy's score range, cap, round and grade; and decide official eligibility separately from calculation success.
 * The explanation, lineage and a hash of everything are stored with the result.
 */
import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { DpmsKpiVersion, type IDpmsKpiVersion } from "../../../models/dpms/kpiModels.js";
import { DpmsMetricVersion } from "../../../models/dpms/dataModels.js";
import { DpmsTemplateVersion } from "../../../models/dpms/scorecardModels.js";
import { DpmsPlanSnapshot } from "../../../models/dpms/scorecardModels.js";
import {
  CALC_ENGINE_VERSION, DpmsCalcPlan, type CalcItem, type CalcPlanPart, type CalcResultState, type CalcSegment, type IDpmsCalcResult, type IDpmsCalcRun, type ProrateBasis,
} from "../../../models/dpms/calcModels.js";
import { tenant } from "../data/common.js";
import { dataSettings } from "../data/registry.js";
import { dayIn, isBusinessDay } from "../data/normalize.js";
import * as D from "../kpi/decimal.js";
import { collectMetricRefs, type MetricAgg, type Node } from "../kpi/formula.js";
import { readInputs, refKey, type InputSet, type Level } from "../kpi/inputs.js";
import { evaluateAtLevel, evaluateDefinition, scoreValue } from "../kpi/service.js";
import type { TargetConfig } from "../kpi/targets.js";
import type { resolveFor } from "../policy/service.js";
import { PlanContext, resolveEmployee, resolveUnit, type ResolvedPlan, type Segment } from "../scorecard/resolve.js";
import type { OrgSnapshotData } from "../scorecard/orgSnapshot.js";

type Policy = Awaited<ReturnType<typeof resolveFor>>;
type Kpi = IDpmsKpiVersion;
type Eval = Awaited<ReturnType<typeof evaluateDefinition>> | Awaited<ReturnType<typeof scoreValue>>;
const oid = (s: string) => new mongoose.Types.ObjectId(s);
const HUNDRED = D.HUNDRED;
const decOr = (s: string | null | undefined, d = D.ZERO) => (s === null || s === undefined ? d : D.tryDec(s) ?? d);
const str = (x: D.Dec | null) => (x === null ? null : D.str(x));
/**
 * Intermediate values (normalized points, contributions, plan, segment and period scores) are kept to 10 decimal
 * places, half-even: far below any policy's precision, and free of the division's last-digit noise
 * (40.00000000000000002). Only the policy rounds the final score for display and grading.
 */
export const INTERNAL_PLACES = 10;
const q = (x: D.Dec) => D.round(x, INTERNAL_PLACES, "HALF_EVEN");

/** The instant a YYYY-MM-DD day starts in a time zone (periods are days in the policy's time zone, not in Dubai's). */
export function startOfDayIn(day: string, timeZone: string): Date {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const offset = (t: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t;
  };
  return new Date(guess - offset(guess - offset(guess)));
}
/** The run's time zone: pinned when it was created, from the policy its period was cut in. */
export const zoneOf = (run: { options: { timeZone?: string } }) => run.options.timeZone || "Asia/Dubai";

/** Inclusive day count between two YYYY-MM-DD days. */
export const dayCount = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

/** What a run decided once for all its entities. */
export interface RunContext {
  run: Pick<IDpmsCalcRun, "runId" | "runSeq" | "mode" | "level" | "periodType" | "periodFrom" | "periodTo" | "periodKey" | "dataSeq" | "knownAt" | "orgSnapshotId" | "options">;
  org: OrgSnapshotData | null;
  /** The organization snapshot was rejected: every result is blocked, with these reasons. */
  orgProblems: string[];
  /** Blockers outside any one entity that keep every result monitoring-only (DEP-06 and the like). */
  globalBlockers: string[];
  kpis: Map<string, Kpi>;
  inputs: Map<string, Promise<InputSet>>;
  metricAdditive: Map<string, boolean>;
  workingDays: Map<string, { count: number; authoritative: boolean; note: string }>;
  templates: Map<string, { requirements: { minWeightWithDataPercent: number; mandatoryNeedData: boolean }; prorate: string } | null>;
}

export function newRunContext(run: RunContext["run"], org: OrgSnapshotData | null, orgProblems: string[], globalBlockers: string[]): RunContext {
  return { run, org, orgProblems, globalBlockers, kpis: new Map(), inputs: new Map(), metricAdditive: new Map(), workingDays: new Map(), templates: new Map() };
}

/* ── Shared lookups, cached per run ───────────────────────────────────────── */

async function kpiOf(rc: RunContext, versionId: string): Promise<Kpi | null> {
  if (!rc.kpis.has(versionId)) {
    const k = await DpmsKpiVersion.findOne({ tenant: tenant(), versionId }).lean();
    if (k) rc.kpis.set(versionId, k as Kpi);
  }
  return rc.kpis.get(versionId) ?? null;
}

async function templateOf(rc: RunContext, versionId: string | null) {
  if (!versionId) return null;
  if (!rc.templates.has(versionId)) {
    const t = await DpmsTemplateVersion.findOne({ tenant: tenant(), versionId }).select("requirements periodRules").lean();
    rc.templates.set(versionId, t ? { requirements: { minWeightWithDataPercent: t.requirements?.minWeightWithDataPercent ?? 100, mandatoryNeedData: t.requirements?.mandatoryNeedData ?? true }, prorate: t.periodRules?.prorate ?? "NONE" } : null);
  }
  return rc.templates.get(versionId) ?? null;
}

/** Working days in a window from the configured weekends. Never authoritative: there is no holiday calendar (DEP-27). */
async function workingDaysOf(rc: RunContext, from: string, to: string) {
  const key = `${from}|${to}`;
  if (!rc.workingDays.has(key)) {
    const s = await dataSettings();
    let n = 0;
    for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) if (isBusinessDay(new Date(t).toISOString().slice(0, 10), s.defaultWeekend)) n++;
    rc.workingDays.set(key, { count: n, authoritative: false, note: "Working days count weekends only: no authoritative holiday calendar exists (DEP-27)" });
  }
  return rc.workingDays.get(key)!;
}

const pinsOf = (k: Kpi) => Object.fromEntries((k.dependencies ?? []).filter((d) => d.kind === "METRIC").map((d) => [d.code, d.versionId]));
const requirementsOf = (k: Kpi) => (k.requirements ?? {}) as { maxAgeHours?: number | null };

/** One aggregation per window and KPI version, grouped by employee, at the run's data sequence; shared by every entity. */
function bulkInputs(rc: RunContext, k: Kpi, from: string, to: string): Promise<InputSet> {
  const key = `${from}|${to}|${k.versionId}`;
  if (!rc.inputs.has(key)) {
    rc.inputs.set(key, readInputs(null, collectMetricRefs(k.formula), {
      level: "EMPLOYEE", from, to, asOfSeq: rc.run.dataSeq, groupBy: "EMPLOYEE", pins: pinsOf(k), maxAgeHours: requirementsOf(k).maxAgeHours ?? null, now: rc.run.knownAt,
    }).then((r) => r.groups));
  }
  return rc.inputs.get(key)!;
}

/** Inputs of one employee for a KPI: from the bulk read, or (no rows at all) read alone so a genuine zero can be proved. */
async function employeeInputs(rc: RunContext, k: Kpi, employee: string, from: string, to: string) {
  const refs = collectMetricRefs(k.formula);
  const groups = await bulkInputs(rc, k, from, to);
  const mine = groups.get(employee);
  if (mine && refs.every((r) => mine.has(refKey(r.metric, r.agg)))) return mine;
  // No official, excluded or waiting rows for some reference: read this person alone (zero evidence, A1 of Task 05).
  const r = await readInputs(null, refs, { level: "EMPLOYEE", entityId: employee, from, to, asOfSeq: rc.run.dataSeq, groupBy: null, pins: pinsOf(k), maxAgeHours: requirementsOf(k).maxAgeHours ?? null, now: rc.run.knownAt });
  return r.groups.get("ALL") ?? new Map();
}

/**
 * Additive KPIs (counts and sums) are the only ones whose targets scale with the days of a segment. A ratio, average,
 * percentage or latest value is never prorated: its target means the same over ten days as over thirty.
 */
async function additive(rc: RunContext, k: Kpi): Promise<boolean> {
  const node = k.formula as Node;
  const ok = async (n: Node): Promise<boolean> => {
    if (n.type === "metric") {
      const agg: MetricAgg = n.agg ?? "DEFAULT";
      if (["SUM", "COUNT", "DISTINCT_COUNT"].includes(agg)) return true;
      if (agg !== "DEFAULT") return false;
      if (!rc.metricAdditive.has(n.metric)) {
        const m = await DpmsMetricVersion.findOne({ tenant: tenant(), code: n.metric, status: { $in: ["published", "retired"] } }).sort({ version: -1 }).select("additive aggregation").lean();
        rc.metricAdditive.set(n.metric, !!m && m.additive && m.aggregation === "SUM");
      }
      return rc.metricAdditive.get(n.metric)!;
    }
    if (n.type === "op") return (n.op === "add" || n.op === "sub") && (await ok(n.left)) && (await ok(n.right));
    if (n.type === "fn") return n.fn === "sum" && (await Promise.all(n.args.map(ok))).every(Boolean);
    return false;
  };
  return !!node && ok(node);
}

/** The target of a segment: an additive KPI's FIXED or threshold target scales with the segment's share; nothing else does. */
async function segmentTarget(rc: RunContext, k: Kpi, configured: unknown, share: D.Dec | null, prorate: boolean) {
  const t = (configured ?? k.target) as TargetConfig | null;
  if (!t || !share || !prorate || D.cmp(share, D.ONE) >= 0) return { target: t, factor: null as string | null, note: null as string | null };
  if (!(await additive(rc, k))) return { target: t, factor: null, note: `${k.code} is a ratio or average: its target isn't prorated` };
  if (!["FIXED", "MIN_THRESHOLD", "MAX_THRESHOLD"].includes(t.type) || !t.value) return { target: t, factor: null, note: `${t.type.toLowerCase().replace(/_/g, " ")} targets aren't prorated` };
  const v = D.mul(D.dec(t.value), share);
  const f = D.str(D.round(share, 6, "HALF_EVEN"));
  return { target: { ...t, value: D.str(v) }, factor: f, note: `Target ${t.value} prorated to ${f} of the period: ${D.str(v)}` };
}

/* ── One KPI ──────────────────────────────────────────────────────────────── */

const SCORED_WITH_DOUBT = ["PROVISIONAL", "STALE", "AWAITING_VERIFICATION", "INSUFFICIENT_SAMPLE", "INCOMPLETE"];

function itemOf(k: Kpi, it: Segment["plans"][number]["items"][number], ev: Eval | null, prorated: string | null, note: string | null, failure: string | null): CalcItem {
  // Points are awarded out of the KPI's own maximum: that is what normalizes them (the template's item points are its display scale).
  const maxPoints = decOr((k.scoring as { maxPoints?: string } | null)?.maxPoints, decOr(it.maxPoints, HUNDRED));
  const weight = decOr(it.weight.final ?? it.weight.template);
  const base: CalcItem = {
    kpi: it.kpi, kpiVersionId: it.kpiVersionId, name: it.name, category: it.category, mandatory: it.mandatory,
    weight: D.str(weight), maxPoints: D.str(maxPoints),
    target: { value: null, state: "MISSING", source: "DEFAULT", prorated, reasons: note ? [note] : [] },
    inputs: {}, result: { value: null, state: "MISSING", reasons: [] },
    points: null, unroundedPoints: null, achievement: null, capped: null, normalized: null, contribution: null,
    state: "BLOCKED", included: "BLOCKED", official: { eligible: false, reasons: [] }, explanation: [], steps: [],
  };
  if (!ev) { base.result.reasons.push(failure ?? "Not evaluated"); base.official.reasons.push(failure ?? "Not evaluated"); return base; }
  base.target = { value: ev.target.target.value, state: ev.target.target.state, source: ev.target.source, prorated, reasons: [...(note ? [note] : []), ...ev.target.target.reasons, ev.target.explanation].filter(Boolean) };
  base.inputs = ev.inputs as Record<string, unknown>;
  base.result = ev.result;
  base.steps = (ev.steps ?? []) as unknown[];
  base.explanation = ev.score.explanation;
  base.achievement = ev.score.achievement;
  base.capped = ev.score.capped;
  base.official = { eligible: ev.eligibility.official.eligible, reasons: ev.eligibility.official.reasons };
  const calc = ev.eligibility.calculation;
  const pointsState = ev.score.state;
  // What this KPI's data allows. A missing input is never a zero; a genuine zero (proved by coverage) scores normally.
  if (ev.score.unrounded !== null && calc.eligible && !["BLOCKED", "INVALID", "MISSING", "NOT_APPLICABLE"].includes(pointsState)) {
    const u = D.dec(ev.score.unrounded);
    const normalized = D.div(u, maxPoints);
    base.points = ev.score.points; base.unroundedPoints = ev.score.unrounded;
    base.normalized = D.str(q(normalized));
    base.contribution = D.str(q(D.mul(normalized, weight)));
    base.included = "SCORED";
    base.state = SCORED_WITH_DOUBT.includes(calc.state) ? calc.state : SCORED_WITH_DOUBT.includes(pointsState) ? pointsState : ev.result.state === "ZERO" ? "ZERO" : "VALID";
    return base;
  }
  const st = calc.eligible ? pointsState : calc.state;
  base.state = st;
  base.included = st === "NOT_APPLICABLE" ? "NOT_APPLICABLE" : st === "BLOCKED" || st === "INVALID" ? "BLOCKED" : "MISSING";
  base.result = { ...ev.result, reasons: [...ev.result.reasons, ...calc.reasons, ...ev.score.reasons].filter((x, i, a) => a.indexOf(x) === i) };
  return base;
}

/* ── A plan in a segment ──────────────────────────────────────────────────── */

function scorePlan(items: CalcItem[], policy: Policy, plan: Segment["plans"][number]): CalcPlanPart {
  const reasons: string[] = [];
  let total = D.ZERO, withData = D.ZERO, denominator = D.ZERO, sum = D.ZERO;
  let state = "RESOLVED";
  let redistributed = false;
  const md = policy.config.missingData;
  for (const i of items) {
    const w = D.dec(i.weight);
    total = D.add(total, w);
    if (i.included === "SCORED") { withData = D.add(withData, w); denominator = D.add(denominator, w); sum = D.add(sum, D.dec(i.contribution!)); continue; }
    if (i.included === "BLOCKED") { state = "BLOCKED"; reasons.push(`${i.kpi}: blocked (${i.result.reasons[0] ?? i.state})`); continue; }
    if (i.included === "NOT_APPLICABLE") {
      if (md.notApplicable === "EXCLUDE_NO_RESCALE") { denominator = D.add(denominator, w); reasons.push(`${i.kpi}: not applicable; the policy keeps its weight unscored (no rescaling)`); }
      else reasons.push(`${i.kpi}: not applicable; its weight is left out and the rest rescaled (policy)`);
      continue;
    }
    // Missing. Never zero; redistributed only under an approved policy, and never for a mandatory KPI.
    if (i.mandatory) { if (state !== "BLOCKED") state = "INCOMPLETE"; reasons.push(`${i.kpi} is mandatory and has no usable data (${i.state.toLowerCase().replace(/_/g, " ")})`); continue; }
    if (md.missing === "REDISTRIBUTE" && md.redistributionApproved && md.redistributionApprovalRef) {
      redistributed = true;
      reasons.push(`${i.kpi}: no usable data; its weight is redistributed over the scored KPIs under the policy's approval ${md.redistributionApprovalRef}`);
      continue;
    }
    if (state !== "BLOCKED") state = "INCOMPLETE";
    reasons.push(`${i.kpi}: no usable data (${i.state.toLowerCase().replace(/_/g, " ")}); the policy waits for it rather than redistributing its weight`);
  }
  let score: D.Dec | null = null;
  if (state === "RESOLVED") {
    if (D.isZeroDec(denominator)) { state = "INCOMPLETE"; reasons.push("No KPI of this plan could be scored"); }
    else score = q(D.div(D.mul(sum, HUNDRED), denominator));
  }
  return {
    templateCode: plan.templateCode, templateVersionId: plan.templateVersionId, ruleVersionId: plan.ruleVersionId, role: plan.role, allocationPercent: plan.allocationPercent,
    items, score: str(score), weightWithData: D.str(withData), weightTotal: D.str(total), redistributed, state, reasons,
  };
}

/* ── Final score, rounding and grade ──────────────────────────────────────── */

export function finalScore(total0to100: D.Dec, policy: Policy) {
  const s = policy.config.scoring;
  const min = D.dec(String(s.minScore)), max = D.dec(String(s.maxScore));
  let v = D.add(min, D.div(D.mul(D.sub(max, min), total0to100), HUNDRED));
  let clamped: string | null = null;
  let rejected: string | null = null;
  if (D.cmp(v, max) > 0 || D.cmp(v, min) < 0) {
    const edge = D.cmp(v, max) > 0 ? max : min;
    if (s.capping === "REJECT") rejected = `The score ${D.fixed(v, 6)} is outside the policy's range ${s.minScore}–${s.maxScore}, and the policy rejects such scores`;
    else { clamped = `${D.fixed(v, 6)} capped at ${D.str(edge)} (policy)`; v = edge; }
  }
  const rounded = D.round(v, s.precision, s.rounding as D.Rounding);
  const on = s.gradeOn === "ROUNDED" ? rounded : v;
  const bands = [...(policy.config.grading.bands ?? [])].sort((a, b) => b.minScore - a.minScore);
  const band = bands.find((b) => D.cmp(on, D.dec(String(b.minScore))) >= 0) ?? null;
  return { unrounded: D.str(v), rounded: D.fixed(rounded, s.precision, s.rounding as D.Rounding), grade: band?.code ?? null, gradeLabel: band?.label ?? null, clamped, rejected };
}

/* ── Hash ─────────────────────────────────────────────────────────────────── */

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v instanceof Date) return v.toISOString();
  if (v instanceof mongoose.Types.ObjectId) return String(v);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]));
  return v;
}
/** Everything that decides a result, without the run that produced it: equal inputs give equal hashes. */
export const resultHash = (r: Omit<CalcDraft, "hash" | "durationMs" | "runId" | "runSeq">) => createHash("sha256").update(JSON.stringify(canonical(r))).digest("hex");

export type CalcDraft = Omit<IDpmsCalcResult, "_id" | "tenant" | "createdAt">;

/* ── An employee ──────────────────────────────────────────────────────────── */

const SCORABLE = ["RESOLVED", "PROVISIONAL"];
const NOT_ASSESSED = ["EXCLUDED", "NOT_IN_PERIOD"];

/** Freezes the plan (once per hash) and returns where it is kept, preferring an official frozen plan when one matches. */
async function freeze(plan: ResolvedPlan) {
  const official = await DpmsPlanSnapshot.findOne({ tenant: tenant(), hash: plan.hash, current: true }).select("snapshotId").lean().catch(() => null);
  await DpmsCalcPlan.collection.updateOne({ tenant: tenant(), hash: plan.hash }, { $setOnInsert: { tenant: tenant(), hash: plan.hash, subject: oid(plan.subject), periodFrom: plan.period.from, periodTo: plan.period.to, plan: JSON.parse(JSON.stringify(plan)), createdAt: new Date() } }, { upsert: true });
  return { frozenPlanHash: plan.hash, officialPlanSnapshotId: (official as { snapshotId?: string } | null)?.snapshotId ?? null };
}

export type Outcome = { result: CalcDraft } | { skipped: string };

/** Calculates one resolved plan (an employee's or a unit's). */
export async function calculatePlan(rc: RunContext, plan: ResolvedPlan, ctx: PlanContext, opts: { persistPlan?: boolean } = {}): Promise<Outcome> {
  const t0 = Date.now();
  const run = rc.run;
  const level: Level = plan.subjectType === "EMPLOYEE" ? "EMPLOYEE" : (run.level as Level);
  const periodDays = dayCount(run.periodFrom, run.periodTo);
  const basis: ProrateBasis = run.options.prorateBasis ?? "CALENDAR_DAYS";
  const reasons: string[] = [];
  const limitations: string[] = [];
  const inScope = plan.segments.filter((s) => !NOT_ASSESSED.includes(s.state));
  if (!inScope.length) return { skipped: plan.state === "NOT_IN_PERIOD" || !plan.segments.length ? "Not in the period" : "Excluded from assessment by the plan" };

  const segs: CalcSegment[] = [];
  const zone = ctx.zone; // A1: the entity's company's zone (the group's for group results)
  const excludedDays: { from: string; to: string; days: number; reason: string }[] = [];
  let blocked = false, incomplete = false, provisional = false;
  const officialReasons: string[] = [];
  let lastPolicy: Policy | null = null;
  const periodWorking = basis === "WORKING_DAYS" ? await workingDaysOf(rc, run.periodFrom, run.periodTo) : null;
  if (basis === "WORKING_DAYS") { provisional = true; reasons.push("Prorated by working days, which count weekends only: no authoritative holiday calendar exists (DEP-27). Provisional until there is one."); }

  for (const s of plan.segments) {
    const company = s.org?.company || plan.company || null;
    const policy = await ctx.policy(company, startOfDayIn(s.from, zone));
    const wd = await workingDaysOf(rc, s.from, s.to);
    const eligibleDays = basis === "WORKING_DAYS" ? wd.count : s.days;
    const seg: CalcSegment = { from: s.from, to: s.to, days: s.days, eligibleDays, share: s.share, planState: s.state, org: s.org, policyKey: s.policyKey, scored: false, plans: [], score: null, reasons: [...s.reasons] };
    segs.push(seg);
    if (NOT_ASSESSED.includes(s.state)) { seg.reasons.push("Not assessed for these days"); excludedDays.push({ from: s.from, to: s.to, days: s.days, reason: `Not assessed (${s.state.toLowerCase().replace(/_/g, " ")})` }); continue; }
    if (!SCORABLE.includes(s.state)) { blocked = true; reasons.push(`${s.from} to ${s.to}: the plan is ${s.state.toLowerCase().replace(/_/g, " ")} (${s.reasons[0] ?? ""})`); continue; }
    if (s.belowMinimumDays) {
      // A2: an assessable stretch that isn't scored must not silently leave the score to the other days.
      seg.reasons.push("Fewer days than the template's minimum: not scored");
      excludedDays.push({ from: s.from, to: s.to, days: s.days, reason: "Assessable, but fewer days than the template's minimum: not scored" });
      continue;
    }
    if (s.state === "PROVISIONAL") { provisional = true; reasons.push(`${s.from} to ${s.to}: the plan is provisional (${s.reasons[0] ?? ""})`); }
    lastPolicy = policy;
    const share = basis === "WORKING_DAYS"
      ? (periodWorking!.count ? D.div(D.dec(String(eligibleDays)), D.dec(String(periodWorking!.count))) : null)
      : D.div(D.dec(String(s.days)), D.dec(String(periodDays)));
    let segScore: D.Dec | null = D.ZERO;
    for (const p of s.plans) {
      const tmpl = await templateOf(rc, p.templateVersionId);
      const prorate = (tmpl?.prorate ?? "NONE") === "BY_DAYS";
      const items: CalcItem[] = [];
      for (const it of p.items) {
        const k = await kpiOf(rc, it.kpiVersionId);
        if (!k) { items.push(itemOf({ code: it.kpi, scoring: { maxPoints: it.maxPoints } } as unknown as Kpi, it, null, null, null, `KPI version ${it.kpiVersionId} not found`)); continue; }
        const tgt = await segmentTarget(rc, k, it.target.final, share, prorate);
        let ev: Eval | null = null;
        let failure: string | null = null;
        try {
          if (level === "EMPLOYEE") {
            const ins = await employeeInputs(rc, k, plan.subject, s.from, s.to);
            ev = await evaluateDefinition(null, k as never, { mode: "SNAPSHOT", level: "EMPLOYEE", entityId: plan.subject, period: { from: s.from, to: s.to, key: run.periodKey }, asOfSeq: run.dataSeq, preread: { seq: run.dataSeq, inputs: ins }, policy, target: tgt.target, workingDays: wd });
          } else {
            const method = k.aggregation?.method ?? "RECOMPUTE";
            if (method === "NOT_AGGREGATABLE" || method === "LATEST") {
              limitations.push(`${k.code} isn't aggregated above employee level (${method.toLowerCase().replace("_", " ")}): it is reported as not applicable at ${level.toLowerCase()} level`);
              ev = await scoreValue(k as never, { value: null, state: "NOT_APPLICABLE", reasons: [`${k.code} isn't aggregatable above employee level`] }, { period: { from: s.from, to: s.to, key: run.periodKey }, level, entityId: plan.subject, target: tgt.target, policy, workingDays: wd });
            } else if (method === "RECOMPUTE") {
              ev = await evaluateDefinition(null, k as never, { mode: "SNAPSHOT", level, entityId: level === "GROUP" ? null : plan.subject, period: { from: s.from, to: s.to, key: run.periodKey }, asOfSeq: run.dataSeq, policy, target: tgt.target, workingDays: wd });
            } else {
              const agg = await evaluateAtLevel(null, k as never, { level, entityId: level === "GROUP" ? null : plan.subject, from: s.from, to: s.to, asOfSeq: run.dataSeq });
              const v = "value" in agg && typeof agg.value === "string" ? agg.value : null;
              ev = await scoreValue(k as never, { value: v, state: v === null ? "MISSING" : "VALID", reasons: [`${method.toLowerCase().replace(/_/g, " ")} of ${(agg as { people?: number }).people ?? 0} people's results`] }, { period: { from: s.from, to: s.to, key: run.periodKey }, level, entityId: plan.subject, target: tgt.target, policy, workingDays: wd });
            }
          }
        } catch (e) { failure = (e as Error).message; }
        items.push(itemOf(k, it, ev, tgt.factor, tgt.note, failure));
      }
      const part = scorePlan(items, policy, p);
      if (p.state === "PROVISIONAL") provisional = true;
      for (const i of items) if (i.included === "SCORED" && i.state !== "VALID" && i.state !== "ZERO") { provisional = true; reasons.push(`${i.kpi}: scored on ${i.state.toLowerCase().replace(/_/g, " ")} data`); }
      if (part.state === "BLOCKED") blocked = true;
      if (part.state === "INCOMPLETE") incomplete = true;
      if (part.redistributed) reasons.push(`${p.templateCode}: missing weight redistributed under ${policy.config.missingData.redistributionApprovalRef}`);
      reasons.push(...part.reasons.map((r) => `${p.templateCode}: ${r}`));
      // Official: every KPI, the template's coverage requirements.
      for (const i of items) if (i.included === "SCORED" && !i.official.eligible) officialReasons.push(`${i.kpi}: ${i.official.reasons[0] ?? "not officially eligible"}`);
      if (tmpl) {
        const cov = D.isZeroDec(D.dec(part.weightTotal)) ? D.ZERO : D.div(D.mul(D.dec(part.weightWithData), HUNDRED), D.dec(part.weightTotal));
        if (D.cmp(cov, D.dec(String(tmpl.requirements.minWeightWithDataPercent))) < 0) officialReasons.push(`${p.templateCode}: ${D.fixed(cov, 2)}% of the weight has usable data; the template needs ${tmpl.requirements.minWeightWithDataPercent}%`);
        if (tmpl.requirements.mandatoryNeedData) for (const i of items) if (i.mandatory && i.included !== "SCORED") officialReasons.push(`${p.templateCode}: mandatory ${i.kpi} has no usable data`);
      }
      seg.plans.push(part);
      if (part.score === null) segScore = null;
      else if (segScore !== null) segScore = D.add(segScore, D.div(D.mul(D.dec(part.score), D.dec(part.allocationPercent)), HUNDRED));
    }
    seg.scored = segScore !== null && !!s.plans.length;
    seg.score = seg.scored ? D.str(q(segScore!)) : null;
  }

  // A2: day coverage. Days that were assessable but not scored make the result provisional and never official.
  const assessable = segs.filter((s) => SCORABLE.includes(s.planState as never));
  const assessableDays = assessable.reduce((a, s) => a + s.days, 0);
  const scoredDays = segs.filter((s) => s.scored).reduce((a, s) => a + s.days, 0);
  const unscoredAssessable = assessableDays - scoredDays;
  const dayCoverage = { periodDays, assessableDays, scoredDays, excluded: excludedDays };
  const coverageReasons: string[] = [];
  if (unscoredAssessable > 0 && !blocked) {
    provisional = true;
    coverageReasons.push(`${unscoredAssessable} of ${assessableDays} assessable day(s) weren't scored (${excludedDays.filter((e) => e.reason.startsWith("Assessable")).map((e) => `${e.from}..${e.to}`).join(", ")}): the score reflects only the ${scoredDays} scored day(s)`);
    reasons.push(coverageReasons[0]);
  }

  // Segments combine by their share of the eligible days (calendar days, or working days when asked).
  let combined: D.Dec | null = null;
  const scoredSegs = segs.filter((s) => s.scored);
  if (!blocked && !incomplete) {
    const days = scoredSegs.reduce((a, s) => a + s.eligibleDays, 0);
    if (!scoredSegs.length || !days) { blocked = true; reasons.push("No part of the period could be scored (too few days, or nothing assessable)"); }
    else combined = q(D.div(scoredSegs.reduce((a, s) => D.add(a, D.mul(D.dec(s.score!), D.dec(String(s.eligibleDays)))), D.ZERO), D.dec(String(days))));
    if (scoredSegs.length > 1) reasons.push(`${scoredSegs.length} segments combined by their ${basis === "WORKING_DAYS" ? "working" : "calendar"} days: ${scoredSegs.map((s) => `${s.from}..${s.to} ${s.eligibleDays}d`).join(", ")}`);
  }
  const policy = lastPolicy ?? (await ctx.policy(plan.company, startOfDayIn(run.periodTo, zone)));
  const policies = [...new Set(segs.filter((s) => s.scored).map((s) => s.policyKey).filter((x): x is string => !!x))];
  // A7: a period spanning several policy versions is graded by the policy in force at its end. That rule awaits
  // management approval (DEP-39): until then such a result is never official.
  const grading = { rule: "POLICY_AT_PERIOD_END" as const, policies, approved: false };
  if (policies.length > 1) {
    reasons.push(`The period spans policies ${policies.join(", ")}: the score range, rounding and grades are those in force at the end (${policy.policyKey})`);
    limitations.push("Grading across several policy versions uses the policy in force at the period's end; this rule awaits management approval (DEP-39)");
  }
  const score: IDpmsCalcResult["score"] = { unrounded: null, rounded: null, grade: null, gradeLabel: null, minScore: policy.config.scoring.minScore, maxScore: policy.config.scoring.maxScore, precision: policy.config.scoring.precision, rounding: policy.config.scoring.rounding, gradeOn: policy.config.scoring.gradeOn, clamped: null, coverage: null };
  const weights = segs.flatMap((s) => s.plans);
  const wTotal = weights.reduce((a, p) => D.add(a, D.dec(p.weightTotal)), D.ZERO), wData = weights.reduce((a, p) => D.add(a, D.dec(p.weightWithData)), D.ZERO);
  score.coverage = D.isZeroDec(wTotal) ? null : D.str(D.round(D.div(D.mul(wData, HUNDRED), wTotal), 4, "HALF_UP"));
  if (combined !== null) {
    const f = finalScore(combined, policy);
    if (f.rejected) { blocked = true; reasons.push(f.rejected); }
    else Object.assign(score, { unrounded: f.unrounded, rounded: f.rounded, grade: f.grade, gradeLabel: f.gradeLabel, clamped: f.clamped });
    if (f.clamped) reasons.push(f.clamped);
  }
  if (rc.orgProblems.length) { blocked = true; reasons.unshift(`The organization snapshot was rejected: ${rc.orgProblems.join("; ")}`); }

  const state: CalcResultState = blocked ? "BLOCKED" : incomplete ? "INCOMPLETE" : provisional ? "PROVISIONAL" : "CALCULATED";
  // Official eligibility is a separate decision: a calculated result can still be monitoring-only.
  const official: string[] = [];
  if (state !== "CALCULATED") official.push(`The calculation is ${state.toLowerCase()}`);
  if (run.mode === "LIVE") official.push("Live monitoring of a period in progress is never official");
  // A1: the period has ended in the entity's company's zone; a group result only once it has ended in every zone.
  if (run.mode === "PERIOD_END") {
    const zones = level === "GROUP" ? await groupZones(rc) : [zone];
    const open = zones.filter((z) => run.periodTo >= dayIn(run.knownAt, z));
    if (open.length) official.push(`The period hasn't ended${level === "GROUP" && zones.length > 1 ? ` in every company's time zone (${open.join(", ")})` : ""}`);
  }
  official.push(...coverageReasons);
  if (policies.length > 1) official.push("The period spans several policy versions, and grading across them awaits management approval (DEP-39)");
  if (policy.unconfigured) official.push("No group policy is published: the built-in defaults are for preview only");
  official.push(...rc.globalBlockers, ...officialReasons);

  const references = await (opts.persistPlan === false ? Promise.resolve({ frozenPlanHash: plan.hash, officialPlanSnapshotId: null }) : freeze(plan));
  const draft: Omit<CalcDraft, "hash" | "durationMs"> = {
    runId: run.runId, runSeq: run.runSeq, mode: run.mode,
    entityType: plan.subjectType === "EMPLOYEE" ? "EMPLOYEE" : run.level, entity: oid(plan.subject), entityLabel: plan.subjectLabel, employeeCode: plan.employeeCode ?? "",
    company: plan.company ? oid(plan.company) : null, department: plan.department ? oid(plan.department) : null,
    scopeCompanies: [...new Set([plan.company, ...segs.map((s) => (s.org as { company?: string } | null)?.company)].filter((x): x is string => !!x))].map(oid),
    scopeDepartments: [...new Set([plan.department, ...segs.map((s) => (s.org as { department?: string } | null)?.department)].filter((x): x is string => !!x))].map(oid),
    periodType: run.periodType, periodFrom: run.periodFrom, periodTo: run.periodTo, periodKey: run.periodKey,
    state, official: { eligible: !official.length, reasons: [...new Set(official)] },
    score, segments: segs, dayCoverage, grading, reasons: [...new Set(reasons)], limitations: [...new Set(limitations)],
    references: {
      ...references, orgSnapshotId: run.orgSnapshotId, dataSeq: run.dataSeq, knownAt: run.knownAt.toISOString(),
      kpiVersions: plan.references.kpiVersions, templateVersions: plan.references.templateVersions, policies: [...new Set([...plan.references.policies, policy.policyKey])],
      assignmentRules: plan.references.assignmentRules, overrides: plan.references.overrides, prorateBasis: basis, timeZone: zone,
    },
    engineVersion: CALC_ENGINE_VERSION,
  };
  const { runId: _r, runSeq: _s, ...hashed } = draft;
  void _r; void _s;
  return { result: { ...draft, hash: resultHash(hashed), durationMs: Date.now() - t0 } };
}

/** A failed entity: recorded, never hiding the others (failure isolation). */
export function failedDraft(rc: RunContext, entity: { id: string; label: string; type: string; company?: string | null; department?: string | null }, error: string): CalcDraft {
  const run = rc.run;
  const d: Omit<CalcDraft, "hash" | "durationMs"> = {
    runId: run.runId, runSeq: run.runSeq, mode: run.mode, entityType: entity.type as CalcDraft["entityType"], entity: oid(entity.id), entityLabel: entity.label, employeeCode: "",
    company: entity.company ? oid(entity.company) : null, department: entity.department ? oid(entity.department) : null,
    scopeCompanies: entity.company ? [oid(entity.company)] : [], scopeDepartments: entity.department ? [oid(entity.department)] : [],
    periodType: run.periodType, periodFrom: run.periodFrom, periodTo: run.periodTo, periodKey: run.periodKey,
    state: "FAILED", official: { eligible: false, reasons: ["The calculation failed"] },
    score: { unrounded: null, rounded: null, grade: null, gradeLabel: null, minScore: 0, maxScore: 0, precision: 0, rounding: "", gradeOn: "", clamped: null, coverage: null },
    segments: [], reasons: [error], limitations: [],
    references: { frozenPlanHash: null, officialPlanSnapshotId: null, orgSnapshotId: run.orgSnapshotId, dataSeq: run.dataSeq, knownAt: run.knownAt.toISOString(), kpiVersions: [], templateVersions: [], policies: [], assignmentRules: [], overrides: [], prorateBasis: run.options.prorateBasis, timeZone: zoneOf(run) },
    engineVersion: CALC_ENGINE_VERSION,
  };
  const { runId: _r, runSeq: _s, ...hashed } = d;
  void _r; void _s;
  return { ...d, hash: resultHash(hashed), durationMs: 0 };
}

/** A shared plan context for a chunk of employees (or for units), against the run's snapshot and "known at". */
export async function planContext(rc: RunContext, employeeIds: string[], timeZone?: string | null) {
  return new PlanContext({ from: rc.run.periodFrom, to: rc.run.periodTo }, { knownAt: rc.run.knownAt, orgSnapshot: rc.org, timeZone: timeZone ?? zoneOf(rc.run) }).load(employeeIds);
}

/**
 * A1: a company's time zone, from the policy in force for it at the period's end (its own policy's zone, else its
 * HRMS record's, else the group's home). Cached per run.
 */
const zoneCache = new WeakMap<RunContext, Map<string, Promise<string>>>();
export function companyZone(rc: RunContext, company: string | null): Promise<string> {
  if (!company) return Promise.resolve(zoneOf(rc.run));
  let m = zoneCache.get(rc);
  if (!m) { m = new Map(); zoneCache.set(rc, m); }
  if (!m.has(company)) {
    m.set(company, (async () => {
      const { resolveFor: rf } = await import("../policy/service.js");
      const { DpmsOrgUnit } = await import("../../../models/dpms/orgModels.js");
      const unit = await DpmsOrgUnit.findOne({ tenant: tenant(), _id: company }).lean();
      if (!unit) return zoneOf(rc.run);
      const p = await rf(unit as never, startOfDayIn(rc.run.periodTo, zoneOf(rc.run)));
      return p.config.general.timeZone || zoneOf(rc.run);
    })());
  }
  return m.get(company)!;
}
/** Every company's zone: a group result's period ends only when it has ended in all of them. */
async function groupZones(rc: RunContext): Promise<string[]> {
  const { DpmsOrgUnit } = await import("../../../models/dpms/orgModels.js");
  const companies = await DpmsOrgUnit.find({ tenant: tenant(), type: "COMPANY", status: { $ne: "inactive" } }).select("_id").lean();
  return [...new Set([zoneOf(rc.run), ...(await Promise.all(companies.map((c) => companyZone(rc, String(c._id)))))])];
}

/** Calculates a chunk of employees with one plan context: entity failures are isolated. */
export async function calculateEmployees(rc: RunContext, ids: string[], opts: { persistPlan?: boolean; failOn?: string | null } = {}) {
  const wanted = new Set(ids);
  const { DpmsEmployee } = await import("../../../models/dpms/peopleModels.js");
  const emps = rc.org ? rc.org.employees.filter((e) => wanted.has(String(e._id))) : await DpmsEmployee.find({ tenant: tenant(), _id: { $in: ids.map(oid) } }).lean();
  const found = new Set(emps.map((e) => String(e._id)));
  const out: { id: string; outcome: Outcome }[] = [];
  for (const id of ids) if (!found.has(id)) out.push({ id, outcome: { skipped: rc.org ? "Not in the organization snapshot" : "No such employee" } });
  // A1: each employee's period is cut in their company's zone (their company in the snapshot, at the period's end).
  const byZone = new Map<string, typeof emps>();
  for (const e of emps) {
    const z = await companyZone(rc, e.company ? String(e.company) : null);
    byZone.set(z, [...(byZone.get(z) ?? []), e]);
  }
  const contexts = new Map<string, PlanContext>();
  for (const [z, list] of byZone) contexts.set(z, await planContext(rc, list.map((e) => String(e._id)), z));
  for (const [z, list] of byZone) for (const e of list) {
    const ctx = contexts.get(z)!;
    const id = String(e._id);
    try {
      if (opts.failOn === id) throw new Error("Simulated failure of one entity");
      const plan = await resolveEmployee(ctx, e);
      out.push({ id, outcome: await calculatePlan(rc, plan, ctx, opts) });
    } catch (err) {
      out.push({ id, outcome: { result: failedDraft(rc, { id, label: e.name ?? id, type: "EMPLOYEE" }, (err as Error).message) } });
    }
  }
  // Keep the caller's order.
  const order = new Map(ids.map((id, i) => [id, i]));
  out.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return out;
}

/** Calculates units with their own plans and KPI definitions, on the unit's own data: never an average of employees. */
export async function calculateUnits(rc: RunContext, ids: string[], opts: { persistPlan?: boolean } = {}) {
  const out: { id: string; outcome: Outcome }[] = [];
  const contexts = new Map<string, PlanContext>();
  for (const id of ids) {
    // A1: a company or department in its company's zone; the group in the group policy's zone.
    const company = rc.run.level === "GROUP" ? null : rc.run.level === "COMPANY" ? id : await (async () => {
      const { DpmsOrgLink, DpmsOrgUnit } = await import("../../../models/dpms/orgModels.js");
      let cur = id;
      for (let i = 0; i < 6; i++) {
        const u = await DpmsOrgUnit.findOne({ tenant: tenant(), _id: oid(cur) }).select("type").lean();
        if (u?.type === "COMPANY") return cur;
        const up = await DpmsOrgLink.findOne({ tenant: tenant(), child: oid(cur), isOpen: true, primary: true }).select("parent").lean();
        if (!up) return null;
        cur = String(up.parent);
      }
      return null;
    })();
    const z = await companyZone(rc, company);
    if (!contexts.has(z)) contexts.set(z, await planContext(rc, [], z));
    const ctx = contexts.get(z)!;
    try {
      const plan = await resolveUnit(ctx, id);
      out.push({ id, outcome: await calculatePlan(rc, plan, ctx, opts) });
    } catch (err) {
      out.push({ id, outcome: { result: failedDraft(rc, { id, label: ctx.org.unit(id)?.name ?? id, type: rc.run.level }, (err as Error).message) } });
    }
  }
  return out;
}
