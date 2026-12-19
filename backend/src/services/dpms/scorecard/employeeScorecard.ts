/**
 * DPMS Task 08A: the employee scorecard and "My Performance".
 *
 * Read-only. Everything shown comes from a stored calculation result (dpms_calc_results) of a COMPLETED run, cited by
 * its result id, run and revision; nothing is ever recalculated on open, and a newer KPI version or a newer run never
 * replaces what a scorecard shows. A newer calculation is announced, not switched to.
 *
 * Who sees what (Task 03 permissions, enforced again on every request):
 * - perf.employee.view decides access. The "employee" role holds it at SELF scope, which reaches only the HRMS employee
 *   the Root user is linked to by a verified identity link. No link, no self-service.
 * - The database query itself is limited to the reader's scope (their own employee id, or the companies, departments
 *   and employees their grants cover); then each segment of the period is checked by its own day's organization
 *   (Access.employeeAt), so a transferred person's other side stays hidden.
 * - A reader who may see only part of a period (one historical segment) never sees the full-period score, grade,
 *   coverage or other segments' contributions: only the KPIs of the segments they may see, without totals.
 *
 * What a result may be called (never an official grade: official assessment approval is a later task):
 * - ELIGIBLE_FOR_REVIEW: calculated, every official blocker cleared; the grade is shown, marked "not yet approved".
 * - MONITORING: calculated, but not eligible (live monitoring, organization evidence missing, period open…).
 * - PROVISIONAL: calculated on provisional inputs. INCOMPLETE: required data is missing. BLOCKED: can't be calculated.
 * Only ELIGIBLE_FOR_REVIEW shows a grade; INCOMPLETE and BLOCKED show no score at all.
 */
import mongoose from "mongoose";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";
import { env } from "../../../config/env.js";
import { DpmsCalcResult, DpmsCalcRun, type CalcItem, type IDpmsCalcResult } from "../../../models/dpms/calcModels.js";
import { DpmsEmployee, DpmsAssignment } from "../../../models/dpms/peopleModels.js";
import { DpmsOrgUnit } from "../../../models/dpms/orgModels.js";
import { DpmsKpiVersion } from "../../../models/dpms/kpiModels.js";
import { DpmsSettingsVersion } from "../../../models/dpms/configModels.js";
import { OrgAt, oidOf } from "./common.js";
import { resultVersions } from "../calc/runs.js";

const tenant = () => env.DPMS_TENANT;
const PERMISSION = "perf.employee.view";
const httpError = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const notFound = () => httpError("Scorecard not found", 404);

export const SCORECARD_STATUSES = ["ELIGIBLE_FOR_REVIEW", "MONITORING", "PROVISIONAL", "INCOMPLETE", "BLOCKED"] as const;
export type ScorecardStatus = (typeof SCORECARD_STATUSES)[number];

export const STATUS_TEXT: Record<ScorecardStatus, { label: string; meaning: string }> = {
  ELIGIBLE_FOR_REVIEW: { label: "Eligible for review", meaning: "Fully calculated and eligible for a future official review. It is not an approved assessment yet." },
  MONITORING: { label: "Monitoring only", meaning: "Fully calculated, for tracking progress. It is not an official result." },
  PROVISIONAL: { label: "Provisional", meaning: "Calculated on inputs that may still change. It is not an official result." },
  INCOMPLETE: { label: "Incomplete", meaning: "Some required data is missing, so no score is given yet." },
  BLOCKED: { label: "Can't be calculated", meaning: "Something needed for the calculation is missing or blocked, so no score is given." },
};

export function statusOf(r: Pick<IDpmsCalcResult, "state" | "official">): ScorecardStatus | null {
  if (r.state === "FAILED") return null;
  if (r.state === "BLOCKED") return "BLOCKED";
  if (r.state === "INCOMPLETE") return "INCOMPLETE";
  if (r.state === "PROVISIONAL") return "PROVISIONAL";
  return r.official?.eligible ? "ELIGIBLE_FOR_REVIEW" : "MONITORING";
}

/* ── Scope ─────────────────────────────────────────────────────────────────── */

/** The reader's scope as a database filter on results (who could possibly be shown); segments are checked after. */
export async function scopeFilter(acc: Access, permission = PERMISSION): Promise<Record<string, unknown>> {
  if (acc.bypass || acc.hasGroup(permission)) return {};
  const or: Record<string, unknown>[] = [];
  let org: OrgAt | null = null;
  for (const g of acc.grantsFor(permission)) {
    if (g.scopeType === "SELF") { if (acc.principal.employee) or.push({ entity: oidOf(acc.principal.employee.id) }); continue; }
    if (!g.scope) continue;
    if (g.scopeType === "EMPLOYEE") { or.push({ entity: oidOf(g.scope) }); continue; }
    if (g.scopeType === "COMPANY") { or.push({ scopeCompanies: oidOf(g.scope) }); continue; }
    org ??= await new OrgAt().load();
    if (g.scopeType === "DEPARTMENT") or.push({ scopeDepartments: { $in: org.descendants(g.scope).map(oidOf) } });
    // A team: the departments it has belonged to narrow the query; each segment's team is checked exactly after.
    if (g.scopeType === "TEAM") {
      const parents = (org.allLinks().filter((l) => l.child === g.scope).map((l) => l.parent));
      if (parents.length) or.push({ scopeDepartments: { $in: parents.map(oidOf) } });
    }
  }
  return or.length ? { $or: or } : { _id: { $exists: false } };
}

/** Which segments of a result the reader may see, each by its own first day (the organization it was cut on). */
export async function visibleSegments(acc: Access, r: Pick<IDpmsCalcResult, "entity" | "segments" | "references">, permission = PERMISSION): Promise<boolean[]> {
  const emp = String(r.entity);
  const zone = r.references?.timeZone ?? "Asia/Dubai";
  const { startOfDayInZone } = await import("./common.js");
  if (!r.segments.length) return [(await acc.employeeAt(permission, emp, new Date())).allowed];
  const out: boolean[] = [];
  for (const s of r.segments) out.push((await acc.employeeAt(permission, emp, startOfDayInZone(s.from, zone))).allowed);
  return out;
}

/* ── Shared lookups ────────────────────────────────────────────────────────── */

export const unitNames = async (ids: (string | null | undefined)[]) => {
  const want = [...new Set(ids.filter((x): x is string => !!x && mongoose.isValidObjectId(x)))];
  const rows = want.length ? await DpmsOrgUnit.find({ tenant: tenant(), _id: { $in: want.map(oidOf) } }).select("name type code").lean() : [];
  return new Map(rows.map((u) => [String(u._id), u.name]));
};

async function gradeDescription(r: IDpmsCalcResult): Promise<string | null> {
  if (!r.score.grade) return null;
  const keys = [...new Set((r.references.policies ?? []).flatMap((k) => k.split("+")))].filter((k) => k && k !== "DEFAULTS");
  const versions = keys.length ? await DpmsSettingsVersion.find({ tenant: tenant(), versionId: { $in: keys } }).select("versionId scopeType config").lean() : [];
  // The company's own bands win over the group's, as in grading.
  versions.sort((a, b) => (a.scopeType === "COMPANY" ? -1 : 0) - (b.scopeType === "COMPANY" ? -1 : 0));
  for (const v of versions) {
    const bands = (v.config as { grading?: { bands?: { code: string; label: string; description: string }[] } })?.grading?.bands;
    const band = bands?.find((b) => b.code === r.score.grade);
    if (band) return band.description || band.label;
  }
  const { DEFAULT_POLICY } = await import("../policy/defaults.js");
  const d = DEFAULT_POLICY.grading.bands.find((b) => b.code === r.score.grade);
  return d ? d.description || d.label : null;
}

/** Plain words for how a KPI is measured, from its published version (never the source records themselves). */
function measurementMethod(v: { aggregation?: { method: string }; measurementFrequency?: string; direction?: string; formulaText?: string; unit?: string } | undefined) {
  if (!v) return "";
  const dir = v.direction === "LOWER" ? "Lower is better" : v.direction === "RANGE" ? "Best within a range" : "Higher is better";
  const freq = (v.measurementFrequency ?? "").toLowerCase();
  const agg = ({ SUM: "added up", AVERAGE: "averaged", RECOMPUTE: "worked out over the whole period", LAST: "the latest value", MAX: "the highest value", MIN: "the lowest value", WEIGHTED_AVERAGE: "a weighted average" } as Record<string, string>)[v.aggregation?.method ?? ""] ?? "combined";
  return `${dir}. Measured ${freq || "each period"}, ${agg} for the assessment period${v.formulaText ? `: ${v.formulaText}` : ""}.`;
}

const pct = (x: string | null) => (x === null ? null : String(Number((Number(x) * 100).toFixed(2))));

/** A designation is its own record (DpmsDesignation), not an organization unit. */
export async function designationName(id: string | null | undefined) {
  if (!id || !mongoose.isValidObjectId(id)) return null;
  const { DpmsDesignation } = await import("../../../models/dpms/index.js");
  return (await DpmsDesignation.findOne({ tenant: tenant(), _id: oidOf(id) }).select("name").lean())?.name ?? null;
}

/* ── My Performance ────────────────────────────────────────────────────────── */

/**
 * The signed-in employee's own scorecards: the current (latest valid, completed) result of each assessment period,
 * newest first. Explains, rather than errors, when there is nothing to show.
 */
export async function myPerformance(acc: Access) {
  const me = acc.principal.employee;
  const canSelf = acc.grantsFor(PERMISSION).some((g) => g.scopeType === "SELF") || acc.hasGroup(PERMISSION) || acc.bypass;
  const base = { identity: { linked: !!me, note: acc.principal.identityNote ?? null, employee: me ? { id: me.id, name: me.name } : null } };
  if (!me) return { ...base, state: "NO_LINK" as const, message: "Your Root account isn't linked to your HRMS employee record yet, so DPMS can't show your scorecards. Ask your DPMS security administrator to verify the link.", items: [] };
  if (!canSelf && !(await acc.employeeAt(PERMISSION, me.id, new Date())).allowed) return { ...base, state: "NO_PERMISSION" as const, message: "Your access doesn't include viewing your own performance yet. Ask your DPMS administrator for the Employee role.", items: [] };
  const rows = await DpmsCalcResult.find({ tenant: tenant(), entityType: "EMPLOYEE", entity: oidOf(me.id) })
    .sort({ runSeq: -1 }).select({ "segments.plans": 0 }).lean();
  const runs = new Map((await DpmsCalcRun.find({ tenant: tenant(), runId: { $in: [...new Set(rows.map((r) => r.runId))] } }).select("runId status completedAt").lean()).map((r) => [r.runId, r]));
  const seen = new Set<string>();
  const items = [];
  for (const r of rows) {
    if (runs.get(r.runId)?.status !== "COMPLETED" || r.state === "FAILED") continue;
    const key = `${r.periodFrom}|${r.periodTo}|${r.mode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const vis = await visibleSegments(acc, r);
    if (!vis.some(Boolean)) continue;
    items.push({ ...summaryOf(r, vis.every(Boolean)), calculatedAt: runs.get(r.runId)?.completedAt ?? r.createdAt });
  }
  items.sort((a, b) => (a.period.to < b.period.to ? 1 : a.period.to > b.period.to ? -1 : a.mode === "PERIOD_END" ? -1 : 1));
  if (!items.length) return { ...base, state: "NO_RESULTS" as const, message: "No scorecard has been calculated for you yet. Scorecards appear here once your KPIs have been calculated for an assessment period.", items: [] };
  return { ...base, state: "OK" as const, message: "", items };
}

/** What a list shows of one result: never a grade unless eligible for review, never a score unless it has one to give. */
export function summaryOf(r: IDpmsCalcResult, whole: boolean) {
  const status = statusOf(r)!;
  const scoreShown = whole && (status === "ELIGIBLE_FOR_REVIEW" || status === "MONITORING" || status === "PROVISIONAL") && r.score.rounded !== null;
  return {
    resultId: String(r._id), runId: r.runId, runSeq: r.runSeq, mode: r.mode,
    period: { type: r.periodType, from: r.periodFrom, to: r.periodTo, key: r.periodKey },
    status, statusLabel: STATUS_TEXT[status].label, statusMeaning: STATUS_TEXT[status].meaning,
    score: scoreShown ? { value: r.score.rounded, max: r.score.maxScore, min: r.score.minScore, official: false } : null,
    grade: whole && status === "ELIGIBLE_FOR_REVIEW" && r.score.grade ? { code: r.score.grade, label: r.score.gradeLabel, approved: false } : null,
    coverage: whole ? r.score.coverage : null,
    partial: !whole,
  };
}

/* ── One scorecard ─────────────────────────────────────────────────────────── */

/**
 * One stored result as an employee scorecard. `self` limits it to the reader's own (the My Performance route): another
 * employee's id is "not found", exactly like one that doesn't exist.
 */
export async function getScorecard(acc: Access, resultId: string, opts: { self?: boolean } = {}) {
  if (!mongoose.isValidObjectId(resultId)) throw notFound();
  const me = acc.principal.employee;
  if (opts.self && !me) throw notFound();
  const filter: Record<string, unknown> = { tenant: tenant(), _id: oidOf(resultId), entityType: "EMPLOYEE", state: { $ne: "FAILED" } };
  Object.assign(filter, opts.self ? { entity: oidOf(me!.id) } : await scopeFilter(acc));
  const r = await DpmsCalcResult.findOne(filter).lean();
  const run = r ? await DpmsCalcRun.findOne({ tenant: tenant(), runId: r.runId }).select("runId runSeq status kind completedAt knownAt dataSeq orgSnapshotId").lean() : null;
  if (!r || !run || run.status !== "COMPLETED") { await denied(acc, PERMISSION, { scorecard: resultId }).catch(() => undefined); throw notFound(); }
  const vis = await visibleSegments(acc, r);
  if (!vis.some(Boolean)) { await denied(acc, PERMISSION, { scorecard: resultId }).catch(() => undefined); throw notFound(); }
  const whole = vis.every(Boolean);
  const status = statusOf(r)!;

  // Header: the person, and their organization at the end of the part of the period the reader may see.
  const lastSeen = [...r.segments.keys()].filter((i) => vis[i]).pop();
  const seg = lastSeen === undefined ? null : r.segments[lastSeen];
  const org = (seg?.org ?? {}) as { company?: string; department?: string | null; team?: string | null; designation?: string | null };
  const emp = await DpmsEmployee.findOne({ tenant: tenant(), _id: r.entity }).select("name employeeCode").lean();
  const zone = r.references.timeZone ?? "Asia/Dubai";
  const { startOfDayInZone } = await import("./common.js");
  const at = seg ? startOfDayInZone(seg.to, zone) : new Date();
  const asg = await DpmsAssignment.findOne({ tenant: tenant(), employee: r.entity, supersededAt: null, validFrom: { $lte: at }, $or: [{ validTo: null }, { validTo: { $gt: at } }] }).sort({ primary: -1, validFrom: -1 }).select("manager designation").lean();
  let manager: string | null = null;
  if (asg?.manager) {
    const m = await DpmsEmployee.findOne({ tenant: tenant(), _id: asg.manager }).select("name").lean();
    manager = m?.name ?? null;
  }
  const names = await unitNames([org.company ?? (r.company ? String(r.company) : null), org.department ?? null, org.team ?? null, org.designation ?? (asg?.designation ? String(asg.designation) : null)]);
  const nameOf = (id: string | null | undefined) => (id ? names.get(String(id)) ?? null : null);

  // KPI breakdown: each visible segment's plans, each plan's KPIs. KPI descriptions from their exact stored versions.
  const kpiIds = [...new Set(r.segments.filter((_, i) => vis[i]).flatMap((s) => s.plans.flatMap((p) => p.items.map((it) => it.kpiVersionId))))];
  const kv = new Map((await DpmsKpiVersion.find({ tenant: tenant(), versionId: { $in: kpiIds } }).select("versionId name description objective category unit direction measurementFrequency aggregation formulaText").lean()).map((k) => [k.versionId, k]));
  const multiSeg = r.segments.length > 1;
  const segments = r.segments.map((s, i) => {
    if (!vis[i]) return { from: s.from, to: s.to, days: s.days, hidden: true as const, reason: "This part of the period is outside what you may see" };
    const o = (s.org ?? {}) as { company?: string; department?: string | null };
    return {
      from: s.from, to: s.to, days: s.days, hidden: false as const,
      share: whole ? s.share : null, score: whole ? s.score : null, scored: s.scored, reasons: s.reasons,
      plans: s.plans.map((p) => ({
        template: p.templateCode, templateVersionId: p.templateVersionId, role: p.role, allocationPercent: p.allocationPercent,
        score: p.score, state: p.state, reasons: p.reasons, weightWithData: p.weightWithData, weightTotal: p.weightTotal, redistributed: p.redistributed,
        kpis: p.items.map((it) => kpiRow(it, kv.get(it.kpiVersionId), whole, multiSeg, s.share, p.allocationPercent)),
      })),
      company: o.company ?? null, department: o.department ?? null,
    };
  });
  const segNames = await unitNames(segments.flatMap((s) => ("company" in s ? [s.company, s.department] : [])));
  for (const s of segments) if (!s.hidden) Object.assign(s, { companyName: segNames.get(String(s.company)) ?? null, departmentName: s.department ? segNames.get(String(s.department)) ?? null : null });

  const items = r.segments.filter((_, i) => vis[i]).flatMap((s) => s.plans.flatMap((p) => p.items));
  const assigned = new Set(items.map((i) => i.kpi)).size;
  const measured = new Set(items.filter((i) => i.included === "SCORED").map((i) => i.kpi)).size;
  const versions = await resultVersions({ entity: String(r.entity), entityType: r.entityType, periodFrom: r.periodFrom, periodTo: r.periodTo, mode: r.mode });
  const newer = versions.latestCompleted && versions.latestCompleted.resultId !== String(r._id) && versions.latestCompleted.runSeq > r.runSeq ? versions.latestCompleted : null;

  // Missing data and eligibility, in plain words: why there's no score, why it isn't eligible for review.
  const missing = items.filter((i) => i.included !== "SCORED" && i.included !== "NOT_APPLICABLE").map((i) => ({ kpi: i.kpi, name: i.name, included: i.included, reasons: [...i.result.reasons, ...i.target.reasons].filter(Boolean) }));

  const summary = summaryOf(r, whole);
  const rev = await revisionOf(r);
  return {
    reference: {
      resultId: String(r._id), runId: r.runId, runSeq: r.runSeq, revision: rev.revision, revisions: rev.of,
      engineVersion: r.engineVersion, hash: r.hash, kpiVersions: whole ? r.references.kpiVersions : kpiIds,
      templateVersions: whole ? r.references.templateVersions : [...new Set(segments.flatMap((s) => (s.hidden ? [] : s.plans.map((p) => p.templateVersionId))).filter(Boolean))],
      orgSnapshotId: whole ? r.references.orgSnapshotId : null, timeZone: zone,
      newerCalculation: newer ? { resultId: newer.resultId, runId: newer.runId, at: newer.at, note: "A newer calculation exists. This scorecard still shows the one you opened; nothing switches by itself." } : null,
      readOnly: true,
    },
    employee: {
      id: String(r.entity), name: emp?.name ?? r.entityLabel, code: emp?.employeeCode ?? r.employeeCode,
      photo: null, photoNote: "Employee photos aren't available in DPMS yet (HRMS doesn't share them)",
      designation: await designationName(org.designation ?? (asg?.designation ? String(asg.designation) : null)),
      company: nameOf(org.company ?? (r.company ? String(r.company) : null)), department: nameOf(org.department), team: nameOf(org.team), manager,
      self: !!me && me.id === String(r.entity),
    },
    ...summary,
    period: { type: r.periodType, from: r.periodFrom, to: r.periodTo, key: r.periodKey, mode: r.mode, live: r.mode === "LIVE" },
    gradeDescription: summary.grade ? await gradeDescription(r) : null,
    counts: { assigned, measured, missing: missing.length },
    coverage: whole ? { weightWithData: r.score.coverage, days: r.dayCoverage ?? null } : null,
    calculation: {
      state: r.state, status, calculatedAt: run.completedAt ?? r.createdAt, dataAsOf: r.references.knownAt, dataSeq: r.references.dataSeq,
      officialEligible: whole ? r.official.eligible : false,
      officialReasons: whole ? r.official.reasons : ["You may see only part of this period, so its overall result isn't shown"],
      reasons: whole ? r.reasons : [], limitations: whole ? r.limitations : [],
      grading: whole ? r.grading ?? null : null,
    },
    partial: whole ? null : { hiddenSegments: vis.filter((v) => !v).length, note: "Part of this period is outside what you may see, so the overall score, grade and coverage are hidden. Only the KPIs of the part you may see are listed, without totals." },
    segments, missing,
    // Task 08B: each responsibility, the period's segments explained, and automated indicators.
    ...(await (async () => {
      const P = await import("./performance.js");
      return { responsibilities: await P.responsibilities(r, vis, whole), lifecycle: await P.lifecycle(r, vis), insights: await P.insights(acc, r, vis, whole, PERMISSION) };
    })()),
    permissions: { canEdit: false, canApprove: false, note: "Scorecards are read-only: results, targets, weights and grades can't be changed here, and nobody approves their own performance." },
  };
}

/** This result's revision: its place, oldest first, among the completed calculations of the same person and period. */
export async function revisionOf(r: Pick<IDpmsCalcResult, "entity" | "entityType" | "periodFrom" | "periodTo" | "mode" | "runSeq">) {
  const all = await DpmsCalcResult.find({ tenant: tenant(), entity: r.entity, entityType: r.entityType, periodFrom: r.periodFrom, periodTo: r.periodTo, mode: r.mode, state: { $ne: "FAILED" } }).select("runId runSeq").lean();
  const done = new Set((await DpmsCalcRun.find({ tenant: tenant(), runId: { $in: all.map((e) => e.runId) }, status: "COMPLETED" }).select("runId").lean()).map((x) => x.runId));
  const valid = all.filter((x) => done.has(x.runId));
  // A failed calculation is never a revision of a scorecard.
  return { revision: valid.filter((x) => x.runSeq <= r.runSeq).length, of: valid.length };
}

function kpiRow(it: CalcItem, v: Awaited<ReturnType<typeof DpmsKpiVersion.findOne>> | undefined, whole: boolean, multiSeg: boolean, share: string | null, allocation: string) {
  const kv = v as unknown as { name?: string; description?: string; objective?: string; category?: string; unit?: string; direction?: string; measurementFrequency?: string; aggregation?: { method: string }; formulaText?: string } | undefined;
  const achieved = it.achievement;
  const status = it.included !== "SCORED" ? (it.included === "NOT_APPLICABLE" ? "NOT_APPLICABLE" : "NO_DATA")
    : achieved === null ? "NO_TARGET" : Number(achieved) >= 1 ? "MET" : Number(achieved) >= 0.8 ? "CLOSE" : "BELOW";
  const quality = it.included === "SCORED" ? (it.state === "ZERO" ? "GENUINE_ZERO" : it.target.state === "PROVISIONAL" || it.result.state === "PROVISIONAL" ? "PROVISIONAL" : "COMPLETE") : it.included === "MISSING" ? "MISSING" : it.included === "BLOCKED" ? "BLOCKED" : "NOT_APPLICABLE";
  // The weighted contribution to the whole period exists only for a reader who sees the whole period.
  let periodContribution: string | null = null;
  if (whole && it.contribution !== null) {
    const f = Number(it.contribution) * (Number(allocation) / 100) * (multiSeg && share !== null ? Number(share) : 1);
    periodContribution = String(Number(f.toFixed(4)));
  }
  return {
    kpi: it.kpi, kpiVersionId: it.kpiVersionId, name: kv?.name ?? it.name, category: kv?.category ?? it.category, mandatory: it.mandatory,
    description: kv?.description || kv?.objective || "", measurement: measurementMethod(kv), unit: kv?.unit ?? "",
    target: it.target.value, targetProrated: it.target.prorated, actual: it.result.value, achievementPercent: pct(achieved),
    weight: it.weight, maxPoints: it.maxPoints, earnedPoints: it.points, cappedAt: it.capped,
    planContribution: it.contribution, periodContribution,
    targetStatus: status, dataQuality: quality, included: it.included,
    explanation: it.explanation, missingReasons: it.included === "SCORED" ? [] : [...it.result.reasons, ...it.target.reasons].filter(Boolean),
    eligibility: it.official,
  };
}
