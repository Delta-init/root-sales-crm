/**
 * DPMS Task 06: the scorecard template registry. A template is data: which published KPIs make up a plan, in which
 * categories, with which weights, points and targets, for which level, departments and designations. Nothing here
 * knows any department's template, and nothing here scores.
 *
 * Workflow, like KPIs: draft → in review → approved (by one or two reviewers who neither wrote nor edited it) →
 * published (by someone else, with a management approval reference; a past start needs a verified historical-change
 * approval) → retired. A published version never changes; a change is a new version, or a clone into a new template.
 */
import mongoose from "mongoose";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";
import { DpmsAudit } from "../../../models/dpms/syncModels.js";
import { DpmsDesignation } from "../../../models/dpms/peopleModels.js";
import { DpmsCollectionBatch, DpmsDataSource } from "../../../models/dpms/dataModels.js";
import { DpmsKpiVersion, KPI_LEVELS, type IDpmsKpiVersion } from "../../../models/dpms/kpiModels.js";
import {
  ASSESSMENT_LEVELS, DpmsTemplateVersion, TEMPLATE_DEFINITION_FIELDS, TEMPLATE_FREQUENCIES,
  type IDpmsTemplateVersion, type PeriodRules, type TemplateCategory, type TemplateItem, type TemplateRequirements, type TemplateReview,
} from "../../../models/dpms/scorecardModels.js";
import { DAY, httpError, isId, reasonOf, startOfDubaiDay, tenant } from "../data/common.js";
import { consumeHistorical, releaseHistorical } from "../approvals.js";
import { resolveFor } from "../policy/service.js";
import { kpiAt } from "../kpi/service.js";
import { scoringProblems } from "../kpi/scoring.js";
import { targetProblems, type TargetConfig } from "../kpi/targets.js";
import * as D from "../kpi/decimal.js";
import { OrgAt, audit as auditOf, covers, dayOf, oidOf, pageOf, paged, sumDec, todayStart, weightOf, within } from "./common.js";

type Def = Pick<IDpmsTemplateVersion, (typeof TEMPLATE_DEFINITION_FIELDS)[number]>;
export interface Problem { path: string; message: string }

export const DEFAULT_REQUIREMENTS: TemplateRequirements = { minWeightWithDataPercent: 100, mandatoryNeedData: true, allowProvisionalHistory: false };
export const DEFAULT_REVIEW: TemplateReview = { approvalsRequired: 1, assignmentApproval: false };
export const DEFAULT_PERIOD_RULES: PeriodRules = { minDaysInPeriod: 1, prorate: "NONE", midPeriodChange: "SPLIT" };

const audit = (acc: Access, action: string, id: string, before: Record<string, unknown> | null, after: Record<string, unknown> | null, reason = "") =>
  auditOf(acc, action, "template", id, before, after, reason);

/* ── Scope ────────────────────────────────────────────────────────────────── */

async function ownerCompany(t: { ownerScopeType: string; ownerScope: unknown }) {
  if (t.ownerScopeType === "GROUP" || !t.ownerScope) return null;
  if (t.ownerScopeType === "COMPANY") return String(t.ownerScope);
  return (await new OrgAt().load()).companyOf(String(t.ownerScope), new Date());
}
const scopeOf = (t: { ownerScopeType: string; ownerScope: unknown }) =>
  t.ownerScopeType === "GROUP" || !t.ownerScope ? { company: null, department: null }
    : t.ownerScopeType === "COMPANY" ? { company: String(t.ownerScope), department: null } : { company: null, department: String(t.ownerScope) };
async function requireTemplate(acc: Access, permission: string, t: { ownerScopeType: string; ownerScope: unknown; code?: string }) {
  if (await covers(acc, permission, scopeOf(t))) return;
  await denied(acc, permission, { template: t.code ?? "(new)", scope: t.ownerScopeType }).catch(() => undefined);
  throw httpError("You do not have permission to do this for this template", 403);
}
export const templateCovers = (acc: Access, permission: string, t: { ownerScopeType: string; ownerScope: unknown }) => covers(acc, permission, scopeOf(t));

/* ── Validation ───────────────────────────────────────────────────────────── */

/**
 * Category and KPI weights against the policy: categories add up to the policy's total (normally 100) within its
 * tolerance; each category's KPIs add up to the category's weight; nothing negative; at most 4 decimal places.
 * Exact decimals throughout.
 */
export function weightProblems(categories: { key: string; weight: unknown }[], items: { kpi: string; category: string; weight: unknown; mandatory?: boolean }[], policy: { total: number; tolerance: number }, path = ""): Problem[] {
  const out: Problem[] = [];
  const cw = new Map<string, D.Dec>();
  for (const c of categories) {
    const w = weightOf(c.weight);
    if (!w) { out.push({ path: `${path}categories.${c.key}.weight`, message: `The weight of category ${c.key} is a number of 0 or more with at most 4 decimal places` }); continue; }
    cw.set(c.key, w);
  }
  const iw = new Map<string, D.Dec[]>();
  for (const i of items) {
    const w = weightOf(i.weight);
    if (!w) { out.push({ path: `${path}items.${i.kpi}.weight`, message: `The weight of ${i.kpi} is a number of 0 or more with at most 4 decimal places` }); continue; }
    if (i.mandatory && D.isZeroDec(w)) out.push({ path: `${path}items.${i.kpi}.weight`, message: `${i.kpi} is mandatory: its weight can't be 0` });
    iw.set(i.category, [...(iw.get(i.category) ?? []), w]);
  }
  if (out.length) return out;
  const total = sumDec([...cw.values()]);
  if (!within(total, D.dec(String(policy.total)), policy.tolerance)) out.push({ path: `${path}categories`, message: `The category weights add up to ${D.str(total)}; the policy requires ${policy.total} (tolerance ${policy.tolerance})` });
  for (const [key, w] of cw) {
    const s = sumDec(iw.get(key) ?? []);
    if (!(iw.get(key) ?? []).length && !D.isZeroDec(w)) out.push({ path: `${path}categories.${key}`, message: `Category ${key} has weight ${D.str(w)} but no KPI` });
    else if (D.cmp(s, w) !== 0) out.push({ path: `${path}categories.${key}`, message: `The KPIs in category ${key} add up to ${D.str(s)}; the category's weight is ${D.str(w)}` });
  }
  return out;
}

const metricsOf = (k: IDpmsKpiVersion) => [...new Set((k.dependencies ?? []).filter((d) => d.kind === "METRIC").map((d) => d.code))];

/** Data readiness: each metric a KPI reads has counted in at least one complete (or accepted) collection from an active source. */
async function readinessOf(kpis: IDpmsKpiVersion[]) {
  const metrics = [...new Set(kpis.flatMap(metricsOf))];
  const active = (await DpmsDataSource.find({ tenant: tenant(), status: "active" }).select("_id").lean()).map((s) => s._id);
  const ready = new Set<string>();
  if (metrics.length && active.length) {
    const rows = await DpmsCollectionBatch.aggregate<{ _id: string }>([
      { $match: { tenant: tenant(), source: { $in: active }, commitSeq: { $ne: null }, readiness: { $ne: "REJECTED" } } },
      { $unwind: "$metricCoverage" },
      { $match: { "metricCoverage.metric": { $in: metrics }, "metricCoverage.status": { $in: ["COMPLETE", "ACCEPTED"] } } },
      { $group: { _id: "$metricCoverage.metric" } },
    ]);
    for (const r of rows) ready.add(r._id);
  }
  return kpis.flatMap((k) => metricsOf(k).map((m) => ({ kpi: k.code, metric: m, ready: ready.has(m), note: ready.has(m) ? "Counted in a complete collection" : "No complete collection of this metric from an active source yet" })));
}

/**
 * Everything wrong with a definition (blocking publication) and everything worth knowing (warnings). A draft is
 * saved whatever its problems: they are shown, never silently fixed. The KPI versions checked are those in force on
 * the template's first day (or today, before one is chosen).
 */
export async function templateProblems(def: Partial<Def>, at: Date = new Date(), strict = false) {
  const problems: Problem[] = [];
  const warnings: Problem[] = [];
  const bad = (path: string, message: string) => problems.push({ path, message });
  const warn = (path: string, message: string) => warnings.push({ path, message });
  if (!def.name?.trim()) bad("name", "Give the template a name");
  if (!ASSESSMENT_LEVELS.includes(def.level as never)) bad("level", `The assessment level is one of ${ASSESSMENT_LEVELS.join(", ")}`);
  if (!TEMPLATE_FREQUENCIES.includes(def.frequency as never)) bad("frequency", `The frequency is one of ${TEMPLATE_FREQUENCIES.join(", ")}`);
  if (def.cadres?.length) bad("cadres", "Cadres can't be used: no cadre master exists yet (DEP-04)");
  const org = await new OrgAt().load();
  for (const d of def.departments ?? []) {
    const u = org.unit(String(d));
    if (!u || !["DEPARTMENT", "SUBDEPARTMENT"].includes(u.type)) bad("departments", `${String(d)} isn't a department`);
  }
  if ((def.departments?.length || def.designations?.length) && def.level !== "EMPLOYEE" && def.level !== "DEPARTMENT") bad("departments", "Departments and designations narrow employee and department templates only");
  if (def.designations?.length) {
    const known = new Set((await DpmsDesignation.find({ tenant: tenant(), code: { $in: def.designations } }).select("code").lean()).map((x) => x.code));
    for (const d of def.designations) if (!known.has(d)) bad("designations", `${d} isn't in the HRMS designation master`);
  }
  const cats = def.categories ?? [];
  const items = def.items ?? [];
  if (!cats.length) bad("categories", "Add at least one category");
  if (!items.length) bad("items", "Add at least one KPI");
  const keys = new Set<string>();
  for (const c of cats) {
    if (!/^[A-Z][A-Z0-9_]{0,30}$/.test(c.key ?? "")) bad("categories", `Category key "${c.key}" is capital letters, digits and _`);
    if (keys.has(c.key)) bad("categories", `Category ${c.key} appears twice`);
    keys.add(c.key);
    if (!c.name?.trim()) bad(`categories.${c.key}.name`, `Name category ${c.key}`);
  }
  const seen = new Set<string>();
  const kpis: IDpmsKpiVersion[] = [];
  for (const i of items) {
    if (seen.has(i.kpi)) bad(`items.${i.kpi}`, `${i.kpi} appears twice: a KPI is in a template once`);
    seen.add(i.kpi);
    if (!keys.has(i.category)) bad(`items.${i.kpi}.category`, `${i.kpi} is in category ${i.category}, which doesn't exist`);
    const mp = weightOf(i.maxPoints);
    if (!mp || D.isZeroDec(mp)) bad(`items.${i.kpi}.maxPoints`, `The maximum points of ${i.kpi} are a number above 0 with at most 4 decimal places`);
    // A draft may be built on a KPI whose published version starts later; publication checks the template's own first day.
    let k = await kpiAt(i.kpi, at);
    if (!k && !strict) {
      k = await DpmsKpiVersion.findOne({ tenant: tenant(), code: i.kpi, status: { $in: ["published", "retired"] }, effectiveFrom: { $gt: at }, "demonstration.is": { $ne: true } }).sort({ effectiveFrom: 1 }).lean();
      if (k) warn(`items.${i.kpi}`, `${k.versionId} starts on ${dayOf(k.effectiveFrom)}: the template can't start before that`);
    }
    if (!k) {
      const any = await DpmsKpiVersion.findOne({ tenant: tenant(), code: i.kpi }).select("status demonstration").lean();
      bad(`items.${i.kpi}`, !any ? `KPI ${i.kpi} doesn't exist` : any.demonstration?.is ? `${i.kpi} is a demonstration KPI: it is never published, so it can't be used for real (dependency shown)` : `No published version of KPI ${i.kpi} is in force on ${dayOf(at)}`);
      continue;
    }
    kpis.push(k);
    if (def.level && !k.levels.includes(def.level as (typeof KPI_LEVELS)[number])) bad(`items.${i.kpi}`, `${i.kpi} isn't assessed at ${String(def.level).toLowerCase()} level (it is for ${k.levels.join(", ").toLowerCase()})`);
    if (i.target) {
      for (const p of targetProblems(i.target, k.direction)) bad(`items.${i.kpi}.${p.path}`, `${i.kpi} target: ${p.message}`);
      const t = i.target as TargetConfig;
      const zero = ["FIXED", "PERCENTAGE", "MIN_THRESHOLD", "MAX_THRESHOLD"].includes(t.type) && !!D.tryDec(t.value) && D.isZeroDec(D.tryDec(t.value)!);
      for (const p of scoringProblems(k.scoring, { direction: k.direction, targetType: t.type, targetIsZero: zero })) bad(`items.${i.kpi}.target`, `With this target, ${i.kpi}'s scoring is invalid: ${p.message}`);
      if ((k.target as TargetConfig | null)?.type && (k.target as TargetConfig).type !== t.type) warn(`items.${i.kpi}.target`, `The template changes ${i.kpi}'s target type from ${(k.target as TargetConfig).type} to ${t.type}`);
    }
  }
  if (items.length && !items.some((i) => i.mandatory)) bad("items", "At least one KPI must be mandatory");
  // Weights against the policy of the template's owner, on its first day.
  const company = await ownerCompany({ ownerScopeType: def.ownerScopeType ?? "GROUP", ownerScope: def.ownerScope ?? null });
  const policy = await resolveFor(company ? org.unit(company) : null, at);
  problems.push(...weightProblems(cats, items, policy.config.weightage));
  if (def.totalPoints) {
    const tp = weightOf(def.totalPoints);
    const sum = sumDec(items.map((i) => weightOf(i.maxPoints) ?? D.ZERO));
    if (!tp) bad("totalPoints", "Total points are a number with at most 4 decimal places");
    else if (D.cmp(tp, sum) !== 0) bad("totalPoints", `The KPIs' maximum points add up to ${D.str(sum)}, not ${D.str(tp)}`);
  }
  if (policy.unconfigured) warn("policy", "No group policy is published: weights are checked against the built-in defaults");
  if (policy.config.missingData.missing === "REDISTRIBUTE") warn("policy", "The policy allows redistributing missing KPIs' weight under its approval. Plans never redistribute: that is decided when scoring (Task 07), under the policy.");
  const r = def.requirements ?? DEFAULT_REQUIREMENTS;
  if (!(r.minWeightWithDataPercent >= 0 && r.minWeightWithDataPercent <= 100)) bad("requirements.minWeightWithDataPercent", "A percentage from 0 to 100");
  const rv = def.review ?? DEFAULT_REVIEW;
  if (![1, 2].includes(rv.approvalsRequired)) bad("review.approvalsRequired", "One or two independent reviewers");
  const pr = def.periodRules ?? DEFAULT_PERIOD_RULES;
  if (!Number.isInteger(pr.minDaysInPeriod) || pr.minDaysInPeriod < 1 || pr.minDaysInPeriod > 366) bad("periodRules.minDaysInPeriod", "A whole number of days from 1 to 366");
  if (!["NONE", "BY_DAYS"].includes(pr.prorate)) bad("periodRules.prorate", "Pro-rating is NONE or BY_DAYS");
  if (!["SPLIT", "BLOCK"].includes(pr.midPeriodChange)) bad("periodRules.midPeriodChange", "A mid-period change is SPLIT or BLOCK");
  const readiness = await readinessOf(kpis);
  for (const x of readiness.filter((x) => !x.ready)) warn(`items.${x.kpi}`, `${x.kpi} reads ${x.metric}: ${x.note.toLowerCase()}`);
  return { problems, warnings, readiness, kpis, policy };
}

/* ── Reading ──────────────────────────────────────────────────────────────── */

const view = (t: IDpmsTemplateVersion) => ({ ...t, _id: String(t._id) });
export async function listTemplates(acc: Access, q: Record<string, unknown> = {}) {
  const filter: Record<string, unknown> = { tenant: tenant() };
  if (q.level) filter.level = String(q.level);
  const all = await DpmsTemplateVersion.find(filter).sort({ code: 1, version: -1 }).lean();
  const out = new Map<string, { code: string; current: ReturnType<typeof view>; live: ReturnType<typeof view> | null; open: ReturnType<typeof view> | null; versions: number }>();
  for (const t of all) {
    if (!(await templateCovers(acc, "template.view", t))) continue;
    const e = out.get(t.code) ?? { code: t.code, current: view(t), live: null, open: null, versions: 0 };
    e.versions++;
    if (t.live) e.live = view(t);
    if (t.open) e.open = view(t);
    out.set(t.code, e);
  }
  return [...out.values()];
}
async function load(acc: Access, id: string, permission: string) {
  if (!isId(id)) throw httpError("Template not found", 404);
  const t = await DpmsTemplateVersion.findOne({ _id: id, tenant: tenant() }).lean();
  if (!t || !(await templateCovers(acc, "template.view", t))) throw httpError("Template not found", 404);
  await requireTemplate(acc, permission, t);
  return t;
}
export async function getTemplate(acc: Access, id: string) {
  const t = await load(acc, id, "template.view");
  const versions = (await templateCovers(acc, "template.history", t)) ? await DpmsTemplateVersion.find({ tenant: tenant(), code: t.code }).sort({ version: -1 }).lean() : [t];
  const checked = t.open ? await templateProblems(t, t.effectiveFrom ?? new Date()) : null;
  return {
    template: view(t), versions: versions.map(view),
    problems: checked ? checked.problems : t.problems, warnings: checked ? checked.warnings : t.warnings,
    readiness: checked ? checked.readiness : t.readiness,
    kpis: checked ? checked.kpis.map((k) => ({ code: k.code, versionId: k.versionId, name: k.name, unit: k.unit, direction: k.direction, target: k.target, scoring: k.scoring, levels: k.levels })) : await pinnedKpis(t),
    policy: checked ? { policyKey: checked.policy.policyKey, weightage: checked.policy.config.weightage } : { policyKey: t.policyKey, weightage: null },
  };
}
async function pinnedKpis(t: IDpmsTemplateVersion) {
  const ks = await DpmsKpiVersion.find({ tenant: tenant(), versionId: { $in: t.kpiPins.map((p) => p.versionId) } }).lean();
  return ks.map((k) => ({ code: k.code, versionId: k.versionId, name: k.name, unit: k.unit, direction: k.direction, target: k.target, scoring: k.scoring, levels: k.levels }));
}
/** Two versions of a template, field by field. */
export async function compareTemplates(acc: Access, a: string, b: string) {
  const x = await load(acc, a, "template.history"), y = await load(acc, b, "template.history");
  if (x.code !== y.code && !(y.clonedFrom?.code === x.code || x.clonedFrom?.code === y.code)) throw httpError("Compare two versions of one template (or a clone with its source)", 422);
  const changes: { field: string; from: unknown; to: unknown }[] = [];
  for (const f of TEMPLATE_DEFINITION_FIELDS) if (f !== "items" && JSON.stringify(x[f] ?? null) !== JSON.stringify(y[f] ?? null)) changes.push({ field: f, from: x[f], to: y[f] });
  const xi = new Map(x.items.map((i) => [i.kpi, i])), yi = new Map(y.items.map((i) => [i.kpi, i]));
  for (const k of new Set([...xi.keys(), ...yi.keys()])) {
    const l = xi.get(k), r = yi.get(k);
    if (!l) changes.push({ field: `items.${k}`, from: null, to: r });
    else if (!r) changes.push({ field: `items.${k}`, from: l, to: null });
    else for (const f of ["category", "weight", "maxPoints", "mandatory", "target", "order"] as const) if (JSON.stringify(l[f] ?? null) !== JSON.stringify(r[f] ?? null)) changes.push({ field: `items.${k}.${f}`, from: l[f], to: r[f] });
  }
  const pins = (t: IDpmsTemplateVersion) => Object.fromEntries(t.kpiPins.map((p) => [p.kpi, p.versionId]));
  if (JSON.stringify(pins(x)) !== JSON.stringify(pins(y))) changes.push({ field: "kpiPins", from: pins(x), to: pins(y) });
  return { from: x.versionId, to: y.versionId, changes };
}
export async function templateAudit(acc: Access, id: string, q: Record<string, unknown> = {}) {
  const t = await load(acc, id, "template.history");
  const ids = (await DpmsTemplateVersion.find({ tenant: tenant(), code: t.code }).select("_id").lean()).map((v) => String(v._id));
  const filter = { tenant: tenant(), entityType: "template", entityId: { $in: ids } };
  const pg = pageOf(q);
  const [items, total] = await Promise.all([DpmsAudit.find(filter).sort({ at: -1, _id: -1 }).skip(pg.skip).limit(pg.pageSize).lean(), DpmsAudit.countDocuments(filter)]);
  return paged(items, total, pg);
}

/**
 * The published version of a template in force at an instant. With `knownAt`, as DPMS knew it then: versions
 * published later, or retired before, are ignored (for reproducing a frozen plan).
 */
export async function templateAt(code: string, at: Date, knownAt?: Date | null) {
  if (!knownAt) return DpmsTemplateVersion.findOne({ tenant: tenant(), code, status: { $in: ["published", "retired"] }, effectiveFrom: { $lte: at }, $or: [{ effectiveTo: null }, { effectiveTo: { $gt: at } }] }).lean();
  const vs = await DpmsTemplateVersion.find({ tenant: tenant(), code, publishedAt: { $ne: null, $lte: knownAt }, effectiveFrom: { $lte: at } }).sort({ effectiveFrom: -1 }).lean();
  const v = vs.find((x) => !(x.retiredAt && x.retiredAt <= knownAt && (!x.effectiveTo || x.effectiveTo <= at)));
  return v ?? null;
}

/* ── Drafts ───────────────────────────────────────────────────────────────── */

const s = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
function pickDef(input: Record<string, unknown>, base: Partial<Def>): Partial<Def> {
  const out: Record<string, unknown> = { ...base };
  for (const f of TEMPLATE_DEFINITION_FIELDS) if (input[f] !== undefined) out[f] = input[f];
  if (out.ownerScope === "" || out.ownerScopeType === "GROUP") out.ownerScope = null;
  if (out.ownerScope && isId(out.ownerScope)) out.ownerScope = oidOf(String(out.ownerScope));
  out.departments = ((out.departments as unknown[]) ?? []).filter(isId).map((x) => oidOf(String(x)));
  out.designations = [...new Set(((out.designations as unknown[]) ?? []).map((x) => s(x, 80)).filter(Boolean))];
  out.cadres = ((out.cadres as unknown[]) ?? []).map((x) => s(x, 80)).filter(Boolean);
  out.categories = ((out.categories as Partial<TemplateCategory>[]) ?? []).map((c, i) => ({ key: s(c.key, 31).toUpperCase(), name: s(c.name, 80), order: Number.isInteger(c.order) ? c.order : i + 1, weight: s(c.weight, 20) }));
  out.items = ((out.items as Partial<TemplateItem>[]) ?? []).map((x, i) => ({
    kpi: s(x.kpi, 51).toUpperCase(), category: s(x.category, 31).toUpperCase(), order: Number.isInteger(x.order) ? x.order : i + 1,
    weight: s(x.weight, 20), maxPoints: s(x.maxPoints ?? x.weight, 20), mandatory: x.mandatory !== false, target: x.target ?? null, note: s(x.note, 500),
  }));
  out.totalPoints = out.totalPoints ? s(out.totalPoints, 20) : null;
  out.requirements = { ...DEFAULT_REQUIREMENTS, ...((out.requirements as object) ?? {}) };
  out.review = { ...DEFAULT_REVIEW, ...((out.review as object) ?? {}) };
  out.periodRules = { ...DEFAULT_PERIOD_RULES, ...((out.periodRules as object) ?? {}) };
  out.demonstration = { is: false, department: "", note: "", dependencies: [], ...((out.demonstration as object) ?? {}) };
  return out as Partial<Def>;
}
async function checkOwnerScope(def: Partial<Def>) {
  if (def.ownerScopeType === "GROUP") { def.ownerScope = null; return; }
  if (!def.ownerScope) throw httpError("Pick the company or department the template belongs to");
  const u = await new OrgAt().load().then((o) => o.unit(String(def.ownerScope)));
  const want = def.ownerScopeType === "COMPANY" ? ["COMPANY"] : ["DEPARTMENT", "SUBDEPARTMENT"];
  if (!u || !want.includes(u.type)) throw httpError(`That isn't a ${String(def.ownerScopeType).toLowerCase()}`);
}
const DEFAULTS: Partial<Def> = { ownerScopeType: "GROUP", ownerScope: null, level: "EMPLOYEE", departments: [], designations: [], cadres: [], frequency: "MONTHLY", categories: [], items: [] };

export async function createTemplate(acc: Access, input: Record<string, unknown>, opts: { clonedFrom?: { code: string; versionId: string } } = {}) {
  const code = String(input.code ?? "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,50}$/.test(code)) throw httpError("A template code is capital letters, digits and _, e.g. TPL_SALES_EXEC. It is permanent.");
  const def = pickDef(input, DEFAULTS);
  await checkOwnerScope(def);
  await requireTemplate(acc, "template.create", { ...def, ownerScopeType: def.ownerScopeType!, ownerScope: def.ownerScope ?? null, code });
  if (await DpmsTemplateVersion.exists({ tenant: tenant(), code })) throw httpError(`${code} already exists. Codes are permanent: make a new version, or clone it under a new code.`, 409);
  const { problems, warnings } = await templateProblems(def);
  try {
    const t = await DpmsTemplateVersion.create({
      tenant: tenant(), code, version: 1, versionId: `${code}-V1`, status: "draft", open: true, live: false, ...def, problems, warnings,
      clonedFrom: opts.clonedFrom ?? null, createdByEmail: acc.principal.email, createdById: acc.principal.adminId, editors: [acc.principal.email],
    });
    await audit(acc, opts.clonedFrom ? "template.cloned" : "template.drafted", String(t._id), opts.clonedFrom ? { from: opts.clonedFrom.versionId } : null, { code, version: t.versionId, problems: problems.length });
    return { template: view(t.toObject()), problems, warnings };
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("Somebody created this template at the same moment", 409);
    throw e;
  }
}

/** A new version of a template (same code), or a clone into a new template (new code): either way a new draft. */
export async function cloneTemplate(acc: Access, id: string, input: { code?: unknown; name?: unknown }) {
  const src = await load(acc, id, "template.view");
  const def = Object.fromEntries(TEMPLATE_DEFINITION_FIELDS.map((f) => [f, src[f]])) as Record<string, unknown>;
  const newCode = String(input.code ?? "").trim().toUpperCase();
  if (newCode && newCode !== src.code) {
    return createTemplate(acc, { ...def, code: newCode, name: input.name ? String(input.name) : `${src.name} (copy)`, demonstration: { is: false, department: "", note: "", dependencies: [] } }, { clonedFrom: { code: src.code, versionId: src.versionId } });
  }
  const latest = (await DpmsTemplateVersion.findOne({ tenant: tenant(), code: src.code }).sort({ version: -1 }).lean())!;
  await requireTemplate(acc, "template.create", latest);
  if (latest.open) throw httpError(`${latest.versionId} is still open (${latest.status.replace("_", " ")}): finish or discard it first`, 409);
  const version = latest.version + 1;
  const { problems, warnings } = await templateProblems(def as Partial<Def>);
  try {
    const t = await DpmsTemplateVersion.create({
      tenant: tenant(), code: src.code, version, versionId: `${src.code}-V${version}`, status: "draft", open: true, live: false, ...def, problems, warnings,
      clonedFrom: { code: src.code, versionId: src.versionId }, createdByEmail: acc.principal.email, createdById: acc.principal.adminId, editors: [acc.principal.email],
    });
    await audit(acc, "template.version_started", String(t._id), { from: src.versionId }, { version: t.versionId });
    return { template: view(t.toObject()), problems, warnings };
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("Somebody started a new version at the same moment", 409);
    throw e;
  }
}

export async function updateTemplate(acc: Access, id: string, input: Record<string, unknown>) {
  const t = await load(acc, id, "template.edit");
  if (t.status !== "draft") throw httpError("Only a draft can be edited. A version in review goes back to draft when a reviewer asks for changes.", 409);
  if (Number(input.expectedRevision) !== t.revision) throw httpError("Somebody changed this draft since you opened it. Reload it.", 409);
  if (t.demonstration?.is && input.demonstration && !(input.demonstration as { is?: boolean }).is) throw httpError("A demonstration stays a demonstration: clone it under a new code to make a real template", 409);
  const def = pickDef(input, Object.fromEntries(TEMPLATE_DEFINITION_FIELDS.map((f) => [f, t[f]])) as Partial<Def>);
  await checkOwnerScope(def);
  await requireTemplate(acc, "template.edit", { ...def, ownerScopeType: def.ownerScopeType!, ownerScope: def.ownerScope ?? null, code: t.code });
  const { problems, warnings } = await templateProblems(def);
  const r = await DpmsTemplateVersion.updateOne({ _id: t._id, revision: t.revision, status: "draft" }, { $set: { ...def, problems, warnings, revision: t.revision + 1, editors: [...new Set([...t.editors, acc.principal.email])] } });
  if (!r.modifiedCount) throw httpError("Somebody changed this draft at the same moment. Reload it.", 409);
  const changed = TEMPLATE_DEFINITION_FIELDS.filter((f) => JSON.stringify(t[f] ?? null) !== JSON.stringify((def as Record<string, unknown>)[f] ?? null));
  await audit(acc, "template.edited", id, { revision: t.revision }, { revision: t.revision + 1, fields: changed.join(", "), problems: problems.length });
  return { template: view((await DpmsTemplateVersion.findById(t._id).lean())!), problems, warnings };
}

export async function discardTemplate(acc: Access, id: string) {
  const t = await load(acc, id, "template.edit");
  if (!t.open || t.publishedAt) throw httpError("Only a version that was never published can be discarded", 409);
  const r = await DpmsTemplateVersion.collection.deleteOne({ _id: t._id, open: true, publishedAt: null });
  if (!r.deletedCount) throw httpError("It changed at the same moment", 409);
  await audit(acc, "template.draft_discarded", id, { version: t.versionId, status: t.status }, null);
  return { discarded: t.versionId };
}

/* ── Review and publication ───────────────────────────────────────────────── */

const authors = (t: IDpmsTemplateVersion) => new Set([t.createdByEmail, t.submittedByEmail, ...t.editors].filter(Boolean).map((e) => e.toLowerCase()));

export async function submitTemplate(acc: Access, id: string, note: unknown) {
  const t = await load(acc, id, "template.edit");
  if (t.status !== "draft") throw httpError("Only a draft can be submitted", 409);
  const { problems } = await templateProblems(t, t.effectiveFrom ?? new Date());
  if (problems.length) throw httpError("The template has problems to fix before review", 422, { problems });
  const r = await DpmsTemplateVersion.updateOne({ _id: t._id, status: "draft", revision: t.revision }, { $set: { status: "in_review", submittedByEmail: acc.principal.email, submittedAt: new Date(), reviews: [], problems: [], revision: t.revision + 1 } });
  if (!r.modifiedCount) throw httpError("It changed at the same moment. Reload it.", 409);
  await audit(acc, "template.submitted", id, { status: "draft" }, { status: "in_review" }, String(note ?? ""));
  return { submitted: t.versionId };
}

export async function reviewTemplate(acc: Access, id: string, input: { decision?: unknown; note?: unknown }) {
  const t = await load(acc, id, "template.review");
  if (t.status !== "in_review") throw httpError("Only a version in review can be reviewed", 409);
  const note = reasonOf(input.note, 10);
  const me = acc.principal.email.toLowerCase();
  if (authors(t).has(me)) {
    await denied(acc, "template.self_review", { template: t.versionId });
    throw httpError("Whoever wrote or edited a template can't review it. Another person must.", 403);
  }
  if (t.reviews.some((r) => r.email.toLowerCase() === me)) throw httpError("You have already approved it: a second approval must come from another person", 409);
  if (input.decision !== "approve" && input.decision !== "changes") throw httpError("The decision is approve or changes");
  const reviews = input.decision === "approve" ? [...t.reviews, { email: acc.principal.email, at: new Date(), note }] : [];
  const status = input.decision === "changes" ? "draft" : reviews.length >= (t.review?.approvalsRequired ?? 1) ? "approved" : "in_review";
  const r = await DpmsTemplateVersion.updateOne({ _id: t._id, status: "in_review", revision: t.revision }, { $set: { status, reviews, reviewNote: note, revision: t.revision + 1 } });
  if (!r.modifiedCount) throw httpError("It changed at the same moment. Reload it.", 409);
  await audit(acc, input.decision === "approve" ? "template.approved" : "template.changes_requested", id, { status: "in_review" }, { status, approvals: reviews.length, required: t.review?.approvalsRequired ?? 1 }, note);
  return { status, approvals: reviews.length };
}

export async function publishTemplate(acc: Access, id: string, input: { effectiveFrom?: unknown; reason?: unknown; approvalRef?: unknown; historicalApprovalId?: unknown; readinessAck?: unknown }) {
  const t = await load(acc, id, "template.publish");
  if (t.status !== "approved") throw httpError("Only a reviewed and approved version can be published", 409);
  if (t.demonstration?.is) throw httpError("A demonstration template is never published: it isn't an approved department policy", 409);
  const excluded = new Set([...authors(t), ...t.reviews.map((r) => r.email.toLowerCase())]);
  if (authors(t).has(acc.principal.email.toLowerCase())) {
    await denied(acc, "template.self_publish", { template: t.versionId });
    throw httpError("Whoever wrote or edited a template can't publish it. Another person must.", 403);
  }
  const reason = reasonOf(input.reason, 10);
  const approvalRef = String(input.approvalRef ?? "").trim();
  if (approvalRef.length < 5) throw httpError("Publishing a template needs the reference of the management approval");
  const day = String(input.effectiveFrom ?? "");
  if (!DAY.test(day)) throw httpError("Give the first day it applies, YYYY-MM-DD");
  const from = startOfDubaiDay(day);
  const live = await DpmsTemplateVersion.findOne({ tenant: tenant(), code: t.code, live: true }).lean();
  if (live?.effectiveFrom && from <= live.effectiveFrom) throw httpError(`${live.versionId} starts on or after that day; versions can't overlap, so a new version must start later`, 409);
  // Checked against the KPIs and policy in force on its first day, and pinned to them.
  const checked = await templateProblems(t, from, true);
  if (checked.problems.length) throw httpError("The template has problems on that day: send it back to draft", 422, { problems: checked.problems });
  const unready = checked.readiness.filter((r) => !r.ready);
  const readinessAck = String(input.readinessAck ?? "").trim();
  if (unready.length && readinessAck.length < 10) throw httpError(`Data for ${[...new Set(unready.map((r) => r.kpi))].join(", ")} isn't ready yet. Publishing anyway needs a recorded acknowledgement (10+ characters).`, 422, { readiness: unready });
  const kpiPins = checked.kpis.map((k) => ({ kpi: k.code, versionId: k.versionId }));
  let historicalApprovalId = "";
  if (from < todayStart()) {
    const used = acc.hasGroup("template.publish")
      ? await consumeHistorical(acc, { approvalId: input.historicalApprovalId, subjectType: "template", subjectCode: t.code, subjectVersionId: t.versionId, day, usedFor: `publish ${t.versionId} from ${day}`, excluded: [...excluded] })
      : { ok: false as const, reason: "Backdating needs group-wide publication rights" };
    if (!used.ok) {
      await denied(acc, "template.backdate", { template: t.versionId, from: day, why: used.reason });
      throw httpError(`A start date in the past changes history: it needs group-wide publication rights and a verified historical-change approval for this version. ${used.reason}.`, 403);
    }
    historicalApprovalId = used.approvalId;
  }
  if (live) {
    const r = await DpmsTemplateVersion.updateOne({ _id: live._id, live: true }, { $set: { live: false, effectiveTo: from, revision: live.revision + 1 } });
    if (!r.modifiedCount) { if (historicalApprovalId) await releaseHistorical(historicalApprovalId); throw httpError("Somebody published this template at the same moment", 409); }
  }
  try {
    const r = await DpmsTemplateVersion.updateOne({ _id: t._id, status: "approved" }, {
      $set: {
        status: "published", open: false, live: true, effectiveFrom: from, effectiveTo: null, changeReason: reason, approvalRef,
        publishedByEmail: acc.principal.email, publishedAt: new Date(), kpiPins, policyKey: checked.policy.policyKey, policyCitation: checked.policy.citation,
        readiness: checked.readiness, readinessAck: unready.length ? readinessAck : "", historicalApprovalId, warnings: checked.warnings, problems: [], revision: t.revision + 1,
      },
    });
    if (!r.modifiedCount) throw httpError("Somebody published this version at the same moment", 409);
  } catch (e) {
    if (live) await DpmsTemplateVersion.updateOne({ _id: live._id }, { $set: { live: true, effectiveTo: live.effectiveTo } });
    if (historicalApprovalId) await releaseHistorical(historicalApprovalId);
    if ((e as { code?: number }).code === 11000) throw httpError("Somebody published this template at the same moment", 409);
    throw e;
  }
  await audit(acc, "template.published", id, live ? { replaces: live.versionId } : null, { version: t.versionId, effectiveFrom: day, approvalRef, historicalApproval: historicalApprovalId || null, policy: checked.policy.policyKey, kpis: kpiPins.map((p) => p.versionId).join(", "), unreadyData: unready.length ? readinessAck : null }, reason);
  return view((await DpmsTemplateVersion.findById(t._id).lean())!);
}

/** Retires the live version: it stops applying from a day (today or later). Plans already resolved keep citing it. */
export async function retireTemplate(acc: Access, id: string, input: { reason?: unknown; effectiveTo?: unknown }) {
  const t = await load(acc, id, "template.publish");
  if (!t.live) throw httpError("Only the live version can be retired", 409);
  const reason = reasonOf(input.reason, 10);
  const day = String(input.effectiveTo ?? dayOf(todayStart()));
  if (!DAY.test(day)) throw httpError("Give the day it stops applying, YYYY-MM-DD");
  const to = startOfDubaiDay(day);
  if (to < todayStart()) throw httpError("A retirement can't start in the past: earlier periods keep the plan they had", 409);
  if (t.effectiveFrom && to <= t.effectiveFrom) throw httpError("It can't stop before it starts", 409);
  const r = await DpmsTemplateVersion.updateOne({ _id: t._id, live: true }, { $set: { status: "retired", live: false, effectiveTo: to, retiredByEmail: acc.principal.email, retiredAt: new Date(), retireReason: reason, revision: t.revision + 1 } });
  if (!r.modifiedCount) throw httpError("It changed at the same moment", 409);
  await audit(acc, "template.retired", id, { status: "published" }, { status: "retired", effectiveTo: day }, reason);
  return { retired: t.versionId, effectiveTo: day };
}

export { load as loadTemplate };
export const templateId = (v: unknown) => (mongoose.isValidObjectId(v) ? String(v) : null);
