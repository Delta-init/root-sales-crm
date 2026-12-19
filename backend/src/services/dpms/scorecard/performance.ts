/**
 * DPMS Task 08B: performance history, calculation revisions, the scoped employee directory, comparisons, and the
 * scorecard's responsibility, lifecycle and insight sections. Read-only, over stored Task 07 results; nothing here
 * calculates, and nothing is shown that the Task 08A rules wouldn't show.
 *
 * Access (Task 03 permissions, checked on every request):
 * - perf.employee.view: one's own scorecards and history (SELF, by the verified identity link); for other scopes, the
 *   employee directory and single scorecards.
 * - perf.history.view: other employees' history, trends and calculation revisions.
 * - perf.compare: side-by-side comparison of employees' results.
 * Each grant is read at its own scope (employee, team, department, company, group). A grant's historyAccess
 * (FULL_HISTORY) is honoured by the per-result check (Access.employeeAt).
 *
 * Partial-period protection, everywhere. A result is "whole" for a reader only if they may see every one of its
 * segments, judged by each segment's own organization (the one stored with the result, never the person's current
 * department). In the directory this is decided in the database ($expr over the stored segments), so filters by
 * grade, status or coverage, and the counts, only ever use whole results; organization filters only match segments
 * the reader may see. Page rows are then checked again exactly (Access.employeeAt): a row is shown whole only if both
 * agree. History, revisions, insights and comparisons use the exact check. A partial reader never gets a score,
 * grade, coverage, status beyond "partly in your scope", a change, a trend point or a comparison.
 */
import mongoose, { type PipelineStage } from "mongoose";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";
import { env } from "../../../config/env.js";
import { DpmsCalcResult, DpmsCalcRun, type IDpmsCalcResult } from "../../../models/dpms/calcModels.js";
import { DpmsEmployee } from "../../../models/dpms/peopleModels.js";
import { DpmsDesignation, DpmsOrgUnit } from "../../../models/dpms/index.js";
import { DpmsTemplateVersion } from "../../../models/dpms/scorecardModels.js";
import { OrgAt, oidOf, pageOf, paged } from "./common.js";
import { STATUS_TEXT, scopeFilter, statusOf, summaryOf, unitNames, visibleSegments, type ScorecardStatus } from "./employeeScorecard.js";

const tenant = () => env.DPMS_TENANT;
export const VIEW = "perf.employee.view", HISTORY = "perf.history.view", COMPARE = "perf.compare";
const httpError = (message: string, statusCode = 400, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), { statusCode, ...extra });
const notFound = (what = "Not found") => httpError(what, 404);

/** Below this many points either way, a change is "steady" rather than an improvement or a decline. */
export const STEADY_POINTS = 0.5;

/* ── Whole-result visibility, as a database expression ─────────────────────── */

/**
 * For one permission: the reader's scope as (a) a filter on results and (b) expressions saying, inside the database,
 * whether one stored segment, or every segment of a result, is in that scope.
 */
export async function scopeExpr(acc: Access, permission: string) {
  if (acc.bypass || acc.hasGroup(permission)) return { prefilter: {}, segment: () => true as unknown, whole: true as unknown, any: true, selfOnly: false };
  const C = new Set<string>(), D = new Set<string>(), T = new Set<string>(), E = new Set<string>();
  let org: OrgAt | null = null;
  let other = false;
  for (const g of acc.grantsFor(permission)) {
    if (g.scopeType === "SELF") { if (acc.principal.employee) E.add(acc.principal.employee.id); continue; }
    other = true;
    if (!g.scope) continue;
    if (g.scopeType === "EMPLOYEE") E.add(g.scope);
    else if (g.scopeType === "COMPANY") C.add(g.scope);
    else {
      org ??= await new OrgAt().load();
      for (const u of org.descendants(g.scope)) (g.scopeType === "TEAM" ? T : D).add(u);
    }
  }
  const ents = [...E].map(oidOf);
  const segment = (v: string) => ({ $or: [{ $in: [`${v}.org.company`, [...C]] }, { $in: [`${v}.org.department`, [...D]] }, { $in: [`${v}.org.team`, [...T]] }] });
  const whole = { $or: [{ $in: ["$entity", ents] }, { $and: [{ $gt: [{ $size: { $ifNull: ["$segments", []] } }, 0] }, { $allElementsTrue: [{ $map: { input: { $ifNull: ["$segments", []] }, as: "s", in: segment("$$s") } }] }] }] };
  return { prefilter: await scopeFilter(acc, permission), segment: (v: string) => ({ $or: [{ $in: ["$entity", ents] }, segment(v)] }), whole, any: E.size + C.size + D.size + T.size > 0, selfOnly: !other };
}

const STATUS_SWITCH = { $switch: { branches: [
  { case: { $eq: ["$state", "BLOCKED"] }, then: "BLOCKED" }, { case: { $eq: ["$state", "INCOMPLETE"] }, then: "INCOMPLETE" },
  { case: { $eq: ["$state", "PROVISIONAL"] }, then: "PROVISIONAL" }, { case: { $eq: ["$official.eligible", true] }, then: "ELIGIBLE_FOR_REVIEW" },
], default: "MONITORING" } };

const completedRunIds = async (f: Record<string, unknown>) => (await DpmsCalcRun.find({ tenant: tenant(), status: "COMPLETED", level: "EMPLOYEE", ...f }).select("runId").lean()).map((r) => r.runId);

/* ── Directory ─────────────────────────────────────────────────────────────── */

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The scoped employee performance directory for one assessment period: each employee's current (latest valid,
 * completed) result. Server-side search, filters and pagination; sorted by name only (no rankings).
 */
export async function directory(acc: Access, q: Record<string, unknown>) {
  const sc = await scopeExpr(acc, VIEW);
  if (sc.selfOnly) { await denied(acc, "perf.directory", {}).catch(() => undefined); throw httpError("The performance directory is for managers and HR. Your own scorecards are under My Performance.", 403); }
  const p = pageOf(q, 25);
  const periodType = String(q.periodType ?? "MONTHLY").toUpperCase(), mode = String(q.mode ?? "PERIOD_END").toUpperCase();
  let { periodFrom, periodTo } = q as { periodFrom?: string; periodTo?: string };
  if (!periodFrom || !periodTo) {
    const latest = await DpmsCalcRun.findOne({ tenant: tenant(), status: "COMPLETED", level: "EMPLOYEE", periodType, mode }).sort({ periodTo: -1, runSeq: -1 }).select("periodFrom periodTo").lean();
    if (!latest) return { ...paged([], 0, p), period: null, byStatus: {}, byGrade: {}, note: "No calculated results for this kind of period yet" };
    periodFrom = latest.periodFrom; periodTo = latest.periodTo;
  }
  const runIds = await completedRunIds({ periodFrom, periodTo, mode });
  const match: Record<string, unknown> = { tenant: tenant(), entityType: "EMPLOYEE", periodFrom, periodTo, mode, periodType, runId: { $in: runIds }, state: { $ne: "FAILED" }, ...sc.prefilter };
  if (q.search) { const rx = { $regex: esc(String(q.search).slice(0, 80)), $options: "i" }; match.$and = [{ $or: [{ entityLabel: rx }, { employeeCode: rx }] }]; }
  // An organization filter matches only a segment the reader may see (filtering by a department they can't see must
  // not reveal who was in it).
  const orgFilters: unknown[] = [];
  for (const [k, field] of [["company", "company"], ["department", "department"], ["designation", "designation"]] as const) {
    const v = q[k] ? String(q[k]) : "";
    if (!v) continue;
    if (!mongoose.isValidObjectId(v)) throw httpError(`Unknown ${k}`, 422);
    match[`segments.org.${field}`] = v;
    orgFilters.push({ $anyElementTrue: [{ $map: { input: "$segments", as: "s", in: { $and: [{ $eq: [`$$s.org.${field}`, v] }, sc.segment("$$s")] } } }] });
  }
  const after: Record<string, unknown>[] = [];
  // The scope filter is coarse (a team is found through its departments): keep only results with at least one segment
  // the reader may see.
  if (!(acc.bypass || acc.hasGroup(VIEW))) after.push({ $expr: { $or: [{ $in: ["$entity", []] }, { $anyElementTrue: [{ $map: { input: { $ifNull: ["$segments", []] }, as: "s", in: sc.segment("$$s") } }] }] } });
  if (orgFilters.length) after.push({ $expr: { $and: orgFilters } });
  if (q.status) after.push({ vstatus: { $in: String(q.status).split(",") } });
  if (q.grade) after.push({ whole: true, vstatus: "ELIGIBLE_FOR_REVIEW", "score.grade": { $in: String(q.grade).split(",") } });
  if (q.coverageMin !== undefined && q.coverageMin !== "") after.push({ whole: true, $expr: { $gte: [{ $toDouble: { $ifNull: ["$score.coverage", "-1"] } }, Number(q.coverageMin)] } });
  if (q.coverageMax !== undefined && q.coverageMax !== "") after.push({ whole: true, $expr: { $lte: [{ $toDouble: { $ifNull: ["$score.coverage", "101"] } }, Number(q.coverageMax)] } });

  const pipeline: PipelineStage[] = [
    { $match: match },
    { $project: { entity: 1, runId: 1, runSeq: 1, entityLabel: 1, employeeCode: 1, state: 1, "official.eligible": 1, score: 1, periodType: 1, periodFrom: 1, periodTo: 1, periodKey: 1, mode: 1, createdAt: 1, "references.timeZone": 1, "segments.from": 1, "segments.to": 1, "segments.org": 1 } },
    { $sort: { entity: 1, runSeq: -1 } },
    { $group: { _id: "$entity", doc: { $first: "$$ROOT" } } },
    { $replaceRoot: { newRoot: "$doc" } },
    { $addFields: { whole: sc.whole } },
    { $addFields: { vstatus: { $cond: ["$whole", STATUS_SWITCH, "PARTIAL"] } } },
    ...(after.length ? [{ $match: { $and: after } } as PipelineStage] : []),
    { $facet: {
      items: [{ $sort: { entityLabel: 1, entity: 1 } }, { $skip: p.skip }, { $limit: p.pageSize }],
      total: [{ $count: "n" }],
      byStatus: [{ $group: { _id: "$vstatus", n: { $sum: 1 } } }],
      byGrade: [{ $match: { vstatus: "ELIGIBLE_FOR_REVIEW" } }, { $group: { _id: "$score.grade", n: { $sum: 1 } } }],
    } },
  ];
  const [r] = await DpmsCalcResult.aggregate(pipeline).allowDiskUse(true);
  const rows = r.items as (IDpmsCalcResult & { whole: boolean; vstatus: string })[];
  const items = [];
  const ids: string[] = [];
  for (const row of rows) {
    const vis = await visibleSegments(acc, row, VIEW);
    const whole = row.whole && vis.every(Boolean);
    const last = [...row.segments.keys()].filter((i) => vis[i]).pop();
    const o = (last === undefined ? {} : row.segments[last].org ?? {}) as { company?: string; department?: string; designation?: string };
    ids.push(o.company ?? "", o.department ?? "", o.designation ?? "");
    const s = summaryOf(row, whole);
    items.push({
      ...s, status: whole ? s.status : "PARTIAL", statusLabel: whole ? s.statusLabel : "Partly in your scope",
      statusMeaning: whole ? s.statusMeaning : "Part of this period is outside your scope: its overall result isn't shown",
      employee: { id: String(row.entity), name: row.entityLabel, code: row.employeeCode },
      org: { company: o.company ?? null, department: o.department ?? null, designation: o.designation ?? null },
      calculatedAt: row.createdAt,
    });
  }
  const names = await unitNames(ids);
  const desig = new Map((await DpmsDesignation.find({ tenant: tenant(), _id: { $in: ids.filter((x) => mongoose.isValidObjectId(x)).map(oidOf) } }).select("name").lean()).map((d) => [String(d._id), d.name]));
  for (const it of items) Object.assign(it.org, { companyName: names.get(String(it.org.company)) ?? null, departmentName: names.get(String(it.org.department)) ?? null, designationName: desig.get(String(it.org.designation)) ?? null });
  return {
    ...paged(items, r.total[0]?.n ?? 0, p),
    period: { type: periodType, from: periodFrom, to: periodTo, mode },
    byStatus: Object.fromEntries((r.byStatus as { _id: string; n: number }[]).map((x) => [x._id, x.n])),
    byGrade: Object.fromEntries((r.byGrade as { _id: string; n: number }[]).map((x) => [x._id, x.n])),
    note: "Sorted by name. Counts by grade include only results eligible for review and wholly within your scope; nothing here is an approved assessment.",
  };
}

/** What the directory can be filtered by, within the reader's scope: units, designations and calculated periods. */
export async function directoryOptions(acc: Access) {
  const sc = await scopeExpr(acc, VIEW);
  if (sc.selfOnly) throw httpError("The performance directory is for managers and HR", 403);
  let units: { _id: unknown; name: string; type: string }[];
  if (acc.bypass || acc.hasGroup(VIEW)) units = await DpmsOrgUnit.find({ tenant: tenant(), type: { $in: ["COMPANY", "DEPARTMENT"] } }).select("name type").sort({ name: 1 }).lean();
  else {
    const org = await new OrgAt().load();
    const ids = new Set<string>();
    for (const g of acc.grantsFor(VIEW)) if (g.scope && ["COMPANY", "DEPARTMENT", "TEAM"].includes(g.scopeType)) for (const u of org.descendants(g.scope)) ids.add(u);
    units = await DpmsOrgUnit.find({ tenant: tenant(), _id: { $in: [...ids].map(oidOf) }, type: { $in: ["COMPANY", "DEPARTMENT"] } }).select("name type").sort({ name: 1 }).lean();
  }
  const periods = await DpmsCalcRun.aggregate([
    { $match: { tenant: tenant(), status: "COMPLETED", level: "EMPLOYEE" } },
    { $group: { _id: { type: "$periodType", from: "$periodFrom", to: "$periodTo", mode: "$mode" } } },
    { $sort: { "_id.to": -1 } }, { $limit: 200 },
  ]);
  const designations = await DpmsDesignation.find({ tenant: tenant() }).select("name").sort({ name: 1 }).lean();
  const { DEFAULT_POLICY } = await import("../policy/defaults.js");
  return {
    companies: units.filter((u) => u.type === "COMPANY").map((u) => ({ id: String(u._id), name: u.name })),
    departments: units.filter((u) => u.type === "DEPARTMENT").map((u) => ({ id: String(u._id), name: u.name })),
    designations: designations.map((d) => ({ id: String(d._id), name: d.name })),
    periods: periods.map((x) => x._id as { type: string; from: string; to: string; mode: string }),
    grades: DEFAULT_POLICY.grading.bands.map((b) => ({ code: b.code, label: b.label })),
    statuses: [...Object.entries(STATUS_TEXT).map(([k, v]) => ({ code: k, label: v.label })), { code: "PARTIAL", label: "Partly in your scope" }],
    canCompare: acc.has(COMPARE), canSeeHistory: acc.has(HISTORY),
  };
}

/* ── Comparability ─────────────────────────────────────────────────────────── */

type Res = IDpmsCalcResult;
const setEq = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");
const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Why two results of one person (or two people) can't be compared directly; empty when they can. */
export function notComparable(a: Res, b: Res, opts: { samePeriod?: boolean } = {}): string[] {
  const why: string[] = [];
  if (a.periodType !== b.periodType) why.push(`Different kinds of period (${a.periodType.toLowerCase()} and ${b.periodType.toLowerCase()})`);
  if (opts.samePeriod && (a.periodFrom !== b.periodFrom || a.periodTo !== b.periodTo)) why.push("Different assessment periods");
  if (a.mode === "LIVE" || b.mode === "LIVE") why.push("A live month is still in progress");
  if (a.score.rounded === null || b.score.rounded === null || !["CALCULATED", "PROVISIONAL"].includes(a.state) || !["CALCULATED", "PROVISIONAL"].includes(b.state)) why.push("One of them has no score (incomplete or blocked)");
  if (!setEq(a.references.templateVersions, b.references.templateVersions)) why.push(`Different scorecard templates (${a.references.templateVersions.join(", ") || "none"} and ${b.references.templateVersions.join(", ") || "none"})`);
  if (!setEq(a.references.policies, b.references.policies)) why.push("Graded under different policies");
  if (a.score.maxScore !== b.score.maxScore || a.score.minScore !== b.score.minScore) why.push("Different score ranges");
  return why;
}
const warningsOf = (a: Res, b: Res) => [
  ...(a.state === "PROVISIONAL" || b.state === "PROVISIONAL" ? ["One of them is provisional: its inputs may still change"] : []),
  ...(a.segments.length > 1 || b.segments.length > 1 ? ["One of them is split into segments (a transfer or plan change) and is prorated"] : []),
];

/* ── History ───────────────────────────────────────────────────────────────── */

/** The current (latest valid, completed) result of every period of one person; failures and unfinished runs excluded. */
async function currentResults(entity: string, extra: Record<string, unknown>) {
  const rows = await DpmsCalcResult.find({ tenant: tenant(), entityType: "EMPLOYEE", entity: oidOf(entity), state: { $ne: "FAILED" }, ...extra }).sort({ runSeq: -1 }).lean();
  const done = new Set(await completedRunIds({ runId: { $in: [...new Set(rows.map((r) => r.runId))] } }));
  const seen = new Set<string>();
  const out: Res[] = [];
  for (const r of rows) {
    if (!done.has(r.runId)) continue;
    const k = `${r.periodType}|${r.periodFrom}|${r.periodTo}|${r.mode}`;
    if (seen.has(k)) continue;
    seen.add(k); out.push(r);
  }
  return out;
}

/** Who is asking about whom, and with which permission: one's own needs perf.employee.view (SELF), others perf.history.view. */
async function historyAccess(acc: Access, employeeId: string | null) {
  const me = acc.principal.employee;
  const self = employeeId === null || (!!me && me.id === employeeId);
  if (self && !me) throw notFound("Your Root account isn't linked to your employee record");
  const id = self ? me!.id : employeeId!;
  if (!mongoose.isValidObjectId(id)) throw notFound();
  const permission = self ? VIEW : HISTORY;
  if (!self && !acc.has(HISTORY)) { await denied(acc, HISTORY, { employee: id }).catch(() => undefined); throw httpError("You do not have permission to see other employees' history", 403); }
  // Someone never within the reader's scope is "not found", like an id that doesn't exist.
  if (!self && !(await acc.employeeEver(HISTORY, id))) { await denied(acc, HISTORY, { employee: id }).catch(() => undefined); throw notFound(); }
  return { id, self, permission, prefilter: self ? {} : await scopeFilter(acc, HISTORY) };
}

type KpiPoint = { kpi: string; name: string; kpiVersionId: string; target: string | null; actual: string | null; achievementPercent: string | null; weight: string; unit?: string };

/**
 * One person's performance history: every period with a calculated result, by kind of period, oldest first, with the
 * change from the previous period only where the two are comparable, gaps marked (never zero), KPI trends, and what
 * changed in targets, weights, KPI versions, templates and policies.
 */
export async function employeeHistory(acc: Access, employeeId: string | null, q: Record<string, unknown>) {
  const who = await historyAccess(acc, employeeId);
  const extra: Record<string, unknown> = { ...who.prefilter };
  if (q.periodType) extra.periodType = String(q.periodType).toUpperCase();
  if (q.mode) extra.mode = String(q.mode).toUpperCase();
  if (q.from) extra.periodTo = { $gte: String(q.from) };
  if (q.to) extra.periodFrom = { ...(extra.periodFrom as object), $lte: String(q.to) };
  const all = await currentResults(who.id, extra);
  const vis = new Map<string, boolean[]>();
  for (const r of all) vis.set(String(r._id), await visibleSegments(acc, r, who.permission));
  const visible = all.filter((r) => vis.get(String(r._id))!.some(Boolean));
  if (!visible.length && !who.self) {
    const exists = await DpmsEmployee.exists({ tenant: tenant(), _id: oidOf(who.id) });
    if (!exists || all.length) { await denied(acc, who.permission, { history: who.id }).catch(() => undefined); throw notFound(); }
  }
  const emp = await DpmsEmployee.findOne({ tenant: tenant(), _id: oidOf(who.id) }).select("name employeeCode").lean();
  const kpiUnits = await kpiUnitsOf(visible);

  const byType = new Map<string, Res[]>();
  for (const r of visible) byType.set(`${r.periodType}|${r.mode}`, [...(byType.get(`${r.periodType}|${r.mode}`) ?? []), r]);
  const series = [];
  for (const [key, list] of byType) {
    const [periodType, mode] = key.split("|");
    list.sort((a, b) => (a.periodFrom < b.periodFrom ? -1 : 1));
    const points = [];
    const kpiTrends = new Map<string, { kpi: string; name: string; unit: string; points: (KpiPoint & { period: string; comparable: boolean; gapBefore: boolean; changed: boolean })[] }>();
    for (let i = 0; i < list.length; i++) {
      const r = list[i], prev = i ? list[i - 1] : null;
      const v = vis.get(String(r._id))!, whole = v.every(Boolean);
      const pv = prev ? vis.get(String(prev._id))!.every(Boolean) : false;
      const gap = prev && periodType !== "CUSTOM" && periodType !== "YTD" && prev.periodTo !== dayBefore(r.periodFrom) ? { from: prev.periodTo, to: r.periodFrom } : null;
      const s = summaryOf(r, whole);
      let change: { points: string; percent: string | null; direction: "IMPROVING" | "DECLINING" | "STEADY"; warnings: string[] } | null = null;
      let why: string[] = [];
      if (!prev) why = ["No earlier result to compare with"];
      else if (gap) why = [`No calculated result between ${prev.periodTo} and ${r.periodFrom}: the previous period is missing, not zero`];
      else if (!whole || !pv) why = ["Part of one of these periods is outside your scope"];
      else why = notComparable(r, prev);
      if (!why.length && prev) {
        const d = Number(r.score.unrounded) - Number(prev.score.unrounded);
        const base = Number(prev.score.unrounded);
        change = { points: d.toFixed(2), percent: base > 0 ? ((d / base) * 100).toFixed(1) : null, direction: Math.abs(d) < STEADY_POINTS ? "STEADY" : d > 0 ? "IMPROVING" : "DECLINING", warnings: warningsOf(r, prev) };
      }
      const kpis = kpiPoints(r, v, kpiUnits);
      const prevKpis = prev ? new Map(kpiPoints(prev, vis.get(String(prev._id))!, kpiUnits).map((k) => [k.kpi, k])) : new Map<string, KpiPoint>();
      for (const k of kpis) {
        const t = kpiTrends.get(k.kpi) ?? { kpi: k.kpi, name: k.name, unit: k.unit ?? "", points: [] };
        const pk = prevKpis.get(k.kpi);
        const changed = !!pk && (pk.kpiVersionId !== k.kpiVersionId || pk.weight !== k.weight || pk.target !== k.target);
        t.points.push({ ...k, period: r.periodFrom, comparable: !!pk && !gap && !changed, gapBefore: !!gap, changed });
        kpiTrends.set(k.kpi, t);
      }
      points.push({
        ...s, calculatedAt: r.createdAt, previous: prev && !gap ? { resultId: String(prev._id), period: { from: prev.periodFrom, to: prev.periodTo }, score: summaryOf(prev, pv).score } : null,
        gapBefore: gap, comparable: !why.length, notComparableBecause: why, change,
        changes: prev && !gap ? planChanges(prev, r, vis.get(String(prev._id))!, v) : [],
        kpis,
      });
    }
    series.push({ periodType, mode, points, kpiTrends: [...kpiTrends.values()] });
  }
  series.sort((a, b) => (a.mode === b.mode ? (a.periodType === "MONTHLY" ? -1 : b.periodType === "MONTHLY" ? 1 : a.periodType.localeCompare(b.periodType)) : a.mode === "PERIOD_END" ? -1 : 1));
  return {
    employee: { id: who.id, name: emp?.name ?? null, code: emp?.employeeCode ?? null, self: who.self },
    series,
    rules: {
      comparable: "Two periods are compared only if they are next to each other, of the same kind, scored, wholly within your scope, on the same template versions, policy and score range. Otherwise no change is shown, with the reason.",
      steady: `A change smaller than ${STEADY_POINTS} points is shown as steady.`,
      missing: "A period without a calculated result is shown as missing, never as zero.",
    },
  };
}

async function kpiUnitsOf(rs: Res[]) {
  const ids = [...new Set(rs.flatMap((r) => r.segments.flatMap((s) => s.plans.flatMap((p) => p.items.map((i) => i.kpiVersionId)))))];
  const { DpmsKpiVersion } = await import("../../../models/dpms/kpiModels.js");
  return new Map((await DpmsKpiVersion.find({ tenant: tenant(), versionId: { $in: ids } }).select("versionId unit").lean()).map((k) => [k.versionId, k.unit]));
}

/** A period's KPI values for trends: only from visible segments, and only KPIs measured in one segment (a split KPI isn't a single value). */
function kpiPoints(r: Res, v: boolean[], units: Map<string, string>): KpiPoint[] {
  const where = new Map<string, number>();
  r.segments.forEach((s) => s.plans.forEach((p) => p.items.forEach((i) => where.set(i.kpi, (where.get(i.kpi) ?? 0) + 1))));
  const out: KpiPoint[] = [];
  r.segments.forEach((s, si) => {
    if (!v[si]) return;
    for (const p of s.plans) for (const i of p.items) {
      if (where.get(i.kpi) !== 1) continue;
      out.push({ kpi: i.kpi, name: i.name, kpiVersionId: i.kpiVersionId, target: i.target.value, actual: i.result.value, achievementPercent: i.achievement === null ? null : (Number(i.achievement) * 100).toFixed(2), weight: i.weight, unit: units.get(i.kpiVersionId) ?? "" });
    }
  });
  return out;
}

/** What changed in the plan from one period to the next: templates, policies, KPIs added or removed, weights, targets, KPI versions. */
function planChanges(a: Res, b: Res, va: boolean[], vb: boolean[]) {
  const out: { kind: string; text: string }[] = [];
  const wholeA = va.every(Boolean), wholeB = vb.every(Boolean);
  if (wholeA && wholeB) {
    if (!setEq(a.references.templateVersions, b.references.templateVersions)) out.push({ kind: "TEMPLATE", text: `Template changed: ${a.references.templateVersions.join(", ") || "none"} → ${b.references.templateVersions.join(", ") || "none"}` });
    if (!setEq(a.references.policies, b.references.policies)) out.push({ kind: "POLICY", text: "Grading policy changed" });
  }
  const ka = new Map(a.segments.flatMap((s, i) => (va[i] ? s.plans.flatMap((p) => p.items) : [])).map((i) => [i.kpi, i]));
  const kb = new Map(b.segments.flatMap((s, i) => (vb[i] ? s.plans.flatMap((p) => p.items) : [])).map((i) => [i.kpi, i]));
  for (const [k, i] of kb) {
    const o = ka.get(k);
    if (!o) { out.push({ kind: "KPI_ADDED", text: `${i.name} added` }); continue; }
    if (o.kpiVersionId !== i.kpiVersionId) out.push({ kind: "KPI_VERSION", text: `${i.name}: definition changed (${o.kpiVersionId} → ${i.kpiVersionId})` });
    if (o.weight !== i.weight) out.push({ kind: "WEIGHT", text: `${i.name}: weight ${o.weight}% → ${i.weight}%` });
    if (o.target.value !== i.target.value) out.push({ kind: "TARGET", text: `${i.name}: target ${o.target.value ?? "none"} → ${i.target.value ?? "none"}` });
  }
  for (const [k, o] of ka) if (!kb.has(k)) out.push({ kind: "KPI_REMOVED", text: `${o.name} removed` });
  return out;
}

/* ── Calculation revisions ─────────────────────────────────────────────────── */

/**
 * Every calculation of one person's period, newest first: completed revisions (the current one and those it
 * superseded) and failed attempts (no figures). Each keeps its own stored result id; opening one shows exactly it.
 */
export async function revisions(acc: Access, resultId: string, opts: { self?: boolean } = {}) {
  if (!mongoose.isValidObjectId(resultId)) throw notFound();
  const me = acc.principal.employee;
  const base = await DpmsCalcResult.findOne({ tenant: tenant(), _id: oidOf(resultId), entityType: "EMPLOYEE" }).select({ "segments.plans": 0 }).lean();
  if (!base) throw notFound();
  const self = !!me && String(base.entity) === me.id;
  if (opts.self && !self) { await denied(acc, VIEW, { revisions: resultId }).catch(() => undefined); throw notFound(); }
  const permission = self ? VIEW : HISTORY;
  if (!self && !acc.has(HISTORY)) { await denied(acc, HISTORY, { revisions: resultId }).catch(() => undefined); throw notFound(); }
  const prefilter = self ? {} : await scopeFilter(acc, HISTORY);
  const rows = await DpmsCalcResult.find({ tenant: tenant(), entityType: "EMPLOYEE", entity: base.entity, periodFrom: base.periodFrom, periodTo: base.periodTo, mode: base.mode, ...prefilter }).select({ "segments.plans": 0 }).sort({ runSeq: -1 }).lean();
  const runs = new Map((await DpmsCalcRun.find({ tenant: tenant(), runId: { $in: rows.map((r) => r.runId) } }).select("runId status kind reason completedAt causes").lean()).map((r) => [r.runId, r]));
  const out = [];
  let any = false;
  const valid = rows.filter((r) => r.state !== "FAILED" && runs.get(r.runId)?.status === "COMPLETED");
  for (const r of rows) {
    const run = runs.get(r.runId);
    if (!run || (run.status !== "COMPLETED" && run.status !== "FAILED")) continue;
    const v = await visibleSegments(acc, r as Res, permission);
    if (!v.some(Boolean)) continue;
    any = true;
    const whole = v.every(Boolean);
    const isValid = r.state !== "FAILED" && run.status === "COMPLETED";
    const idx = valid.findIndex((x) => String(x._id) === String(r._id));
    const s = isValid ? summaryOf(r as Res, whole) : null;
    out.push({
      resultId: isValid ? String(r._id) : null, runId: r.runId, runSeq: r.runSeq, kind: run.kind,
      reason: self ? null : run.reason, causes: self ? [] : (run.causes ?? []).map((c: { kind: string; detail: string }) => ({ kind: c.kind, detail: c.detail })),
      revision: isValid ? valid.length - idx : null, current: idx === 0, superseded: idx > 0,
      failed: !isValid, status: s ? (whole ? s.status : "PARTIAL") : "FAILED",
      statusLabel: s ? (whole ? s.statusLabel : "Partly in your scope") : "Calculation failed (kept for the record; never shown as a result)",
      score: s?.score ?? null, grade: s?.grade ?? null, calculatedAt: run.completedAt ?? r.createdAt, opened: String(r._id) === resultId,
    });
  }
  if (!any) { await denied(acc, permission, { revisions: resultId }).catch(() => undefined); throw notFound(); }
  return { period: { type: base.periodType, from: base.periodFrom, to: base.periodTo, mode: base.mode }, items: out, note: "Each revision is kept exactly as calculated. Opening one never changes it, and a newer one never replaces what you opened." };
}

/* ── Comparison ────────────────────────────────────────────────────────────── */

/**
 * Two to six employees' results side by side, for a reader holding perf.compare over every one of them in full.
 * Refused unless all are comparable (same period, template versions, policy and score range, all scored). No ranks:
 * results stay in the order asked for.
 */
export async function compare(acc: Access, ids: string[]) {
  if (!acc.has(COMPARE)) { await denied(acc, COMPARE, { ids }).catch(() => undefined); throw httpError("You do not have permission to compare employees", 403); }
  const uniq = [...new Set(ids)].filter(Boolean);
  if (uniq.length < 2 || uniq.length > 6) throw httpError("Choose two to six results to compare", 422);
  if (!uniq.every((x) => mongoose.isValidObjectId(x))) throw notFound();
  const prefilter = await scopeFilter(acc, COMPARE);
  const rs = await DpmsCalcResult.find({ tenant: tenant(), _id: { $in: uniq.map(oidOf) }, entityType: "EMPLOYEE", state: { $ne: "FAILED" }, ...prefilter }).lean();
  const done = new Set(await completedRunIds({ runId: { $in: rs.map((r) => r.runId) } }));
  const ok: Res[] = [];
  for (const id of uniq) {
    const r = rs.find((x) => String(x._id) === id);
    if (!r || !done.has(r.runId) || !(await visibleSegments(acc, r, COMPARE)).every(Boolean)) {
      await denied(acc, COMPARE, { result: id }).catch(() => undefined);
      throw httpError("One of these results isn't available to compare: it is outside your scope (or only partly within it), or doesn't exist", 404);
    }
    ok.push(r);
  }
  if (new Set(ok.map((r) => String(r.entity))).size !== ok.length) throw httpError("Choose results of different employees", 422);
  const why = [...new Set(ok.slice(1).flatMap((r) => notComparable(ok[0], r, { samePeriod: true })))];
  if (why.length) throw httpError("These results can't be compared", 422, { reasons: why });
  const kpiNames = new Map<string, string>();
  const cols = ok.map((r) => {
    const items = r.segments.flatMap((s) => s.plans.flatMap((p) => p.items));
    for (const i of items) kpiNames.set(i.kpi, i.name);
    return { r, items: new Map(items.map((i) => [i.kpi, i])) };
  });
  const kpis = [...kpiNames.keys()].map((k) => ({
    kpi: k, name: kpiNames.get(k),
    values: cols.map((c) => {
      const i = c.items.get(k);
      return i ? { target: i.target.value, actual: i.result.value, achievementPercent: i.achievement === null ? null : (Number(i.achievement) * 100).toFixed(2), points: i.points, maxPoints: i.maxPoints, weight: i.weight, included: i.included } : null;
    }),
  }));
  return {
    period: { type: ok[0].periodType, from: ok[0].periodFrom, to: ok[0].periodTo, mode: ok[0].mode },
    employees: ok.map((r) => ({ ...summaryOf(r, true), employee: { id: String(r.entity), name: r.entityLabel, code: r.employeeCode }, segments: r.segments.length })),
    kpis,
    warnings: [...new Set(ok.slice(1).flatMap((r) => warningsOf(ok[0], r)))],
    note: "For a manager's review only: no ranking, and nothing here is an approved assessment.",
  };
}

/* ── Scorecard sections: responsibilities, lifecycle, insights ──────────────── */

/** Each responsibility (a plan and its role) in the visible part of a result, with its contribution when whole. */
export async function responsibilities(r: Res, vis: boolean[], whole: boolean) {
  const keys = new Map<string, { template: string; templateVersionIds: Set<string>; role: string; allocations: Set<string>; kpis: Map<string, string>; parts: { from: string; to: string; score: string | null; allocation: string; share: string | null }[]; contribution: number | null }>();
  r.segments.forEach((s, si) => {
    if (!vis[si]) return;
    for (const p of s.plans) {
      const k = `${p.templateCode}|${p.role}`;
      const e = keys.get(k) ?? { template: p.templateCode, templateVersionIds: new Set<string>(), role: p.role, allocations: new Set<string>(), kpis: new Map<string, string>(), parts: [], contribution: whole ? 0 : null };
      if (p.templateVersionId) e.templateVersionIds.add(p.templateVersionId);
      e.allocations.add(p.allocationPercent);
      for (const i of p.items) e.kpis.set(i.kpi, i.name);
      e.parts.push({ from: s.from, to: s.to, score: p.score, allocation: p.allocationPercent, share: whole ? s.share : null });
      if (e.contribution !== null && p.score !== null) e.contribution += Number(p.score) * (Number(p.allocationPercent) / 100) * (r.segments.length > 1 ? Number(s.share ?? 1) : 1);
      keys.set(k, e);
    }
  });
  const tv = await DpmsTemplateVersion.find({ tenant: tenant(), versionId: { $in: [...keys.values()].flatMap((e) => [...e.templateVersionIds]) } }).select("versionId name").lean();
  const names = new Map(tv.map((t) => [t.versionId, t.name]));
  return [...keys.values()].map((e) => ({
    template: e.template, name: [...e.templateVersionIds].map((v) => names.get(v)).find(Boolean) ?? e.template.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase()),
    role: e.role, primary: e.role === "PRIMARY", allocationPercent: e.allocations.size === 1 ? [...e.allocations][0] : null, allocations: [...e.allocations],
    kpis: [...e.kpis.entries()].map(([kpi, name]) => ({ kpi, name })),
    score: e.parts.length === 1 ? e.parts[0].score : null, parts: e.parts,
    contribution: e.contribution === null ? null : e.contribution.toFixed(4),
  }));
}

/**
 * The period's segments explained: joining, leaving, transfers, designation, template and target changes, and how
 * targets were prorated. Only from visible segments; a change across a hidden segment isn't described.
 */
export async function lifecycle(r: Res, vis: boolean[]) {
  const emp = await DpmsEmployee.findOne({ tenant: tenant(), _id: r.entity }).select("joiningDate employmentStatus").lean();
  const ids = r.segments.flatMap((s, i) => (vis[i] ? [((s.org ?? {}) as { company?: string }).company, ((s.org ?? {}) as { department?: string }).department, ((s.org ?? {}) as { team?: string }).team] : []));
  const names = await unitNames(ids);
  const dIds = r.segments.flatMap((s, i) => (vis[i] && (s.org as { designation?: string } | null)?.designation ? [String((s.org as { designation: string }).designation)] : []));
  const desig = new Map((await DpmsDesignation.find({ tenant: tenant(), _id: { $in: dIds.filter((x) => mongoose.isValidObjectId(x)).map(oidOf) } }).select("name").lean()).map((d) => [String(d._id), d.name]));
  const total = Math.round((Date.parse(r.periodTo) - Date.parse(r.periodFrom)) / 86_400_000) + 1;
  const joined = emp?.joiningDate ? new Date(emp.joiningDate).toISOString().slice(0, 10) : null;
  return r.segments.map((s, i) => {
    if (!vis[i]) return { from: s.from, to: s.to, hidden: true, events: [], prorating: [] };
    const o = (s.org ?? {}) as { company?: string; department?: string; team?: string; designation?: string };
    const events: { kind: string; text: string }[] = [];
    if (i === 0 && s.from > r.periodFrom) events.push(joined && joined >= r.periodFrom && joined <= s.from ? { kind: "JOINED", text: `Joined on ${s.from}: the period is counted from that day` } : { kind: "STARTED", text: `HRMS has no record for this employee before ${s.from}: earlier days aren't assessed` });
    const prevI = i - 1;
    if (prevI >= 0 && vis[prevI]) {
      const p = (r.segments[prevI].org ?? {}) as typeof o;
      const nm = (x?: string) => (x ? names.get(String(x)) ?? "another unit" : "none");
      if (p.company !== o.company) events.push({ kind: "TRANSFER_COMPANY", text: `Moved from ${nm(p.company)} to ${nm(o.company)} on ${s.from}` });
      else if (p.department !== o.department) events.push({ kind: "TRANSFER_DEPARTMENT", text: `Moved from ${nm(p.department)} to ${nm(o.department)} on ${s.from}` });
      else if (p.team !== o.team) events.push({ kind: "TRANSFER_TEAM", text: `Moved to team ${nm(o.team)} on ${s.from}` });
      if (p.designation !== o.designation) events.push({ kind: "DESIGNATION", text: `Designation changed to ${desig.get(String(o.designation)) ?? "another designation"} on ${s.from}` });
      const pt = new Set(r.segments[prevI].plans.map((x) => x.templateVersionId)), ct = new Set(s.plans.map((x) => x.templateVersionId));
      if (pt.size !== ct.size || [...ct].some((x) => !pt.has(x))) events.push({ kind: "TEMPLATE", text: `Scorecard changed on ${s.from}: ${s.plans.map((x) => x.templateCode).join(", ") || "no plan"}` });
      const prevTargets = new Map(r.segments[prevI].plans.flatMap((x) => x.items).map((it) => [it.kpi, it.target.value]));
      for (const it of s.plans.flatMap((x) => x.items)) if (prevTargets.has(it.kpi) && prevTargets.get(it.kpi) !== it.target.value && !it.target.prorated) events.push({ kind: "TARGET", text: `${it.name}: target changed from ${prevTargets.get(it.kpi)} to ${it.target.value} on ${s.from}` });
    }
    if (i === r.segments.length - 1 && s.to < r.periodTo) {
      const st = (emp?.employmentStatus ?? "").toLowerCase();
      events.push(["resigned", "terminated", "inactive", "left", "exited"].includes(st) ? { kind: "LEFT", text: `Left on ${s.to} (HRMS status: ${st}): later days aren't assessed` } : { kind: "ENDED", text: `HRMS has no record for this employee after ${s.to}: later days aren't assessed` });
    }
    const prorating = s.plans.flatMap((p) => p.items).filter((it) => it.target.prorated).map((it) => ({ kpi: it.kpi, name: it.name, text: `${it.name}: target ${it.target.prorated} for ${s.days} of ${total} days (from a full-period target recorded as ${it.target.value ?? "—"})`, reasons: it.target.reasons }));
    return {
      from: s.from, to: s.to, hidden: false, days: s.days, ofDays: total, sharePercent: s.share ? (Number(s.share) * 100).toFixed(1) : null,
      company: names.get(String(o.company)) ?? null, department: names.get(String(o.department)) ?? null, team: o.team ? names.get(String(o.team)) ?? null : null, designation: desig.get(String(o.designation)) ?? null,
      templates: s.plans.map((p) => ({ template: p.templateCode, versionId: p.templateVersionId, role: p.role, allocationPercent: p.allocationPercent })),
      events, prorating,
    };
  });
}

/**
 * Automated indicators: deterministic, each with its evidence. They describe the stored figures only; they are not
 * feedback, and missing data says nothing about the person.
 */
export async function insights(acc: Access, r: Res, vis: boolean[], whole: boolean, permission: string) {
  const items = r.segments.flatMap((s, i) => (vis[i] ? s.plans.flatMap((p) => p.items) : []));
  const out: { kind: string; tone: "good" | "attention" | "info"; title: string; evidence: string[] }[] = [];
  const pct = (x: string | null) => (x === null ? "—" : `${Number((Number(x) * 100).toFixed(2))}%`);
  const met = items.filter((i) => i.included === "SCORED" && i.achievement !== null && Number(i.achievement) >= 1);
  const below = items.filter((i) => i.included === "SCORED" && i.achievement !== null && Number(i.achievement) < 1);
  if (met.length) out.push({ kind: "TARGETS_MET", tone: "good", title: `${met.length} KPI${met.length === 1 ? "" : "s"} met target`, evidence: met.map((i) => `${i.name}: ${pct(i.achievement)} of target`) });
  if (below.length) out.push({ kind: "BELOW_TARGET", tone: "attention", title: `${below.length} KPI${below.length === 1 ? "" : "s"} below target`, evidence: below.map((i) => `${i.name}: ${pct(i.achievement)} of target`) });
  const missing = items.filter((i) => i.included === "MISSING" || i.included === "BLOCKED");
  if (missing.length) out.push({ kind: "MISSING_DATA", tone: "info", title: `${missing.length} KPI${missing.length === 1 ? "" : "s"} without usable data`, evidence: missing.map((i) => `${i.name}: ${[...i.result.reasons, ...i.target.reasons][0] ?? "no data received"}`) });
  const status = statusOf(r);
  if (whole && (status === "INCOMPLETE" || status === "BLOCKED")) out.push({ kind: "INCOMPLETE", tone: "info", title: status === "BLOCKED" ? "The assessment can't be calculated" : "The assessment is incomplete", evidence: r.reasons.slice(0, 5) });
  // Stale: a period-end result whose data was captured before the period ended; a live one whose data is over 3 days old.
  const known = r.references.knownAt ? new Date(r.references.knownAt) : null;
  if (known) {
    const endIso = new Date(Date.parse(`${r.periodTo}T23:59:59Z`));
    if (r.mode === "PERIOD_END" && known < endIso) out.push({ kind: "STALE_DATA", tone: "info", title: "Data was captured before the period ended", evidence: [`Data as of ${known.toISOString().slice(0, 16).replace("T", " ")} UTC; the period ended on ${r.periodTo}`] });
    if (r.mode === "LIVE" && Date.now() - known.getTime() > 3 * 86_400_000) out.push({ kind: "STALE_DATA", tone: "info", title: "Live data is more than 3 days old", evidence: [`Data as of ${known.toISOString().slice(0, 10)}`] });
  }
  // The trend: against the previous period of the same kind, only if it exists, is next to this one, and is comparable.
  if (whole && r.mode === "PERIOD_END") {
    const prevRes = (await currentResults(String(r.entity), { periodType: r.periodType, mode: r.mode, periodTo: dayBefore(r.periodFrom) }))[0];
    if (prevRes && (await visibleSegments(acc, prevRes, permission)).every(Boolean)) {
      const why = notComparable(r, prevRes);
      if (!why.length) {
        const d = Number(r.score.unrounded) - Number(prevRes.score.unrounded);
        const dir = Math.abs(d) < STEADY_POINTS ? "STEADY" : d > 0 ? "IMPROVING" : "DECLINING";
        out.push({ kind: dir, tone: dir === "IMPROVING" ? "good" : dir === "DECLINING" ? "attention" : "info", title: dir === "IMPROVING" ? `Improving: up ${d.toFixed(2)} points on the previous period` : dir === "DECLINING" ? `Declining: down ${Math.abs(d).toFixed(2)} points on the previous period` : "Steady compared with the previous period", evidence: [`${prevRes.periodFrom} to ${prevRes.periodTo}: ${Number(prevRes.score.rounded)}`, `${r.periodFrom} to ${r.periodTo}: ${Number(r.score.rounded)}`, ...warningsOf(r, prevRes)] });
      } else out.push({ kind: "NOT_COMPARABLE", tone: "info", title: "No trend: the previous period isn't comparable", evidence: why });
    } else if (!prevRes) out.push({ kind: "NO_PREVIOUS", tone: "info", title: "No trend: there's no calculated result for the previous period", evidence: ["A missing period is never counted as zero"] });
  }
  return { items: out, note: "Automated indicators from the stored figures. They aren't feedback or a review, and missing data says nothing about the person." };
}

export type { ScorecardStatus };
