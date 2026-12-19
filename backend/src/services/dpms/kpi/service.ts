/**
 * DPMS Task 05: the KPI registry, its validation, the review and publication workflow, versions and comparison,
 * the simulator, and evaluation at a level and period over Task 04 data. Nothing here knows any department's KPI:
 * a KPI is data (a definition), checked and evaluated by the generic engine.
 *
 * Workflow: draft → in review (submitted) → approved (reviewed by someone who neither wrote nor edited it) →
 * published (by someone who didn't write it, with a management approval reference) → retired. Every step is audited.
 */
import { createHash } from "node:crypto";
import mongoose from "mongoose";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";
import { DpmsAudit } from "../../../models/dpms/syncModels.js";
import { DpmsDesignation } from "../../../models/dpms/peopleModels.js";
import { DpmsOrgUnit } from "../../../models/dpms/orgModels.js";
import { DpmsMetricVersion } from "../../../models/dpms/dataModels.js";
import {
  DpmsKpiVersion, KPI_AGGREGATIONS, KPI_DEFINITION_FIELDS, KPI_FREQUENCIES, KPI_LEVELS, OPEN_STATUSES, type IDpmsKpiVersion,
} from "../../../models/dpms/kpiModels.js";
import { DAY, dataAudit, httpError, isId, reasonOf, startOfDubaiDay, tenant } from "../data/common.js";
import { dataSettings, metricAt } from "../data/registry.js";
import { consumeHistorical, releaseHistorical } from "../approvals.js";
import { isBusinessDay } from "../data/normalize.js";
import { resolveFor } from "../policy/service.js";
import * as D from "./decimal.js";
import { DEFAULT_REQUIREMENTS, MISSING_BEHAVIOURS, eligibility, type DataRequirements, type InputInfo } from "./eligibility.js";
import {
  collectKpiRefs, collectMetricRefs, evaluate, noValue, render, unitOf, unitText, validateFormula, valueOf,
  type MetricAgg, type MetricInfo, type Node, type Operand, type Problem, type State, type ValidationEnv,
} from "./formula.js";
import { readInputs, refKey, type Level } from "./inputs.js";
import { score, scoringProblems, type ScoringConfig } from "./scoring.js";
import { resolveTarget, targetProblems, type PeriodInfo, type TargetConfig, type TargetContext } from "./targets.js";

type Def = Pick<IDpmsKpiVersion, (typeof KPI_DEFINITION_FIELDS)[number]>;
const oid = (s: string) => new mongoose.Types.ObjectId(s);

/* ── Scope and audit ──────────────────────────────────────────────────────── */

/** Holds a KPI permission over where the KPI belongs: the group, a company, or a department (and what is above it). */
async function covers(acc: Access, permission: string, k: { ownerScopeType: string; ownerScope: unknown }): Promise<boolean> {
  if (acc.bypass) return true;
  if (k.ownerScopeType === "GROUP" || !k.ownerScope) return acc.hasGroup(permission);
  if (k.ownerScopeType === "COMPANY") return acc.coversCompany(permission, String(k.ownerScope));
  return (await acc.unitAt(permission, String(k.ownerScope), new Date())).allowed;
}
async function requireKpi(acc: Access, permission: string, k: { ownerScopeType: string; ownerScope: unknown; code?: string }) {
  if (await covers(acc, permission, k)) return;
  await denied(acc, permission, { kpi: k.code ?? "(new)", scope: k.ownerScopeType }).catch(() => undefined);
  throw httpError("You do not have permission to do this for this KPI", 403);
}
const audit = (acc: Access, action: string, id: string, before: Record<string, unknown> | null, after: Record<string, unknown> | null, reason = "", correlation = "") =>
  dataAudit(acc, action, "kpi", id, before, after, reason, correlation);

/* ── Validation ───────────────────────────────────────────────────────────── */

async function metricInfos(): Promise<Map<string, MetricInfo & { levels: string[]; versionId: string; live: boolean }>> {
  const all = await DpmsMetricVersion.find({ tenant: tenant(), status: { $in: ["published", "retired"] } }).sort({ code: 1, version: -1 }).lean();
  const out = new Map<string, MetricInfo & { levels: string[]; versionId: string; live: boolean }>();
  for (const m of all) if (!out.has(m.code)) out.set(m.code, { code: m.code, dataType: m.dataType, unit: m.unit, aggregation: m.aggregation, additive: m.additive, businessKeyed: !!m.businessKeyed, levels: m.levels, versionId: m.versionId, live: m.live });
  return out;
}
/** The formula another KPI would use: its open version's, else its live one's. */
async function kpiFormulas(): Promise<Map<string, Node>> {
  const out = new Map<string, Node>();
  for (const k of await DpmsKpiVersion.find({ tenant: tenant(), $or: [{ open: true }, { live: true }] }).select("code formula open").lean()) {
    if (k.formula && (k.open || !out.has(k.code))) out.set(k.code, k.formula as Node);
  }
  return out;
}
async function env(selfCode?: string): Promise<ValidationEnv & { metricsFull: Awaited<ReturnType<typeof metricInfos>> }> {
  const [metrics, formulas, settings] = await Promise.all([metricInfos(), kpiFormulas(), dataSettings()]);
  return { metrics, metricsFull: metrics, reportingCurrency: settings.baseCurrency, kpiFormula: (c) => (c === selfCode ? null : formulas.get(c) ?? null), selfCode };
}

const ADDITIVE_ONLY = new Set(["metric", "const", "op", "fn", "kpi"]);
/** A formula that can be summed across people: sums, counts and their sums and differences, nothing divided. */
function additiveFormula(n: unknown): boolean {
  if (!n || typeof n !== "object") return false;
  const x = n as Node;
  if (!ADDITIVE_ONLY.has(x.type)) return false;
  if (x.type === "metric") return ["SUM", "COUNT", "DISTINCT_COUNT", "DEFAULT", "NUMERATOR", "DENOMINATOR"].includes(x.agg ?? "DEFAULT");
  if (x.type === "op") return (x.op === "add" || x.op === "sub") && additiveFormula(x.left) && additiveFormula(x.right);
  if (x.type === "fn") return x.fn === "sum" && x.args.every(additiveFormula);
  return x.type === "const";
}

/** A target that is, or can be, exactly zero: it has no achievement percentage (A6). */
function targetIsZero(t: unknown): boolean {
  const x = t as TargetConfig | null;
  if (!x) return false;
  const zero = (v: unknown) => { const d = D.tryDec(v); return !!d && D.isZeroDec(d); };
  if (["FIXED", "PERCENTAGE", "MIN_THRESHOLD", "MAX_THRESHOLD"].includes(x.type)) return zero(x.value);
  if (x.type === "PERIOD_BASED") return zero(x.value) || (x.periods ?? []).some((p) => zero(p?.value));
  if (x.type === "WORKING_DAY_ADJUSTED") return zero(x.perWorkingDay);
  return false;
}

/**
 * Pins every published dependency of a KPI to the version in force on a day (A3): metrics in the formula and in a
 * target formula, KPIs its formula refers to, and composite components. A dependency with no published version in
 * force that day is a problem: the KPI can't be published against it.
 */
export async function pinDependencies(k: Pick<Def, "formula" | "target" | "scoring">, at: Date) {
  const deps: IDpmsKpiVersion["dependencies"] = [];
  const problems: Problem[] = [];
  const day = new Date(at.getTime() + 4 * 3_600_000).toISOString().slice(0, 10);
  const metric = async (code: string, via: "formula" | "target") => {
    if (deps.some((d) => d.kind === "METRIC" && d.code === code && d.via === via)) return;
    const m = await metricAt(code, at);
    if (!m) problems.push({ path: via, message: `No published version of metric ${code} is in force on ${day}` });
    else deps.push({ kind: "METRIC", code, versionId: m.versionId, via });
  };
  const kpi = async (code: string, via: "formula" | "composite") => {
    if (deps.some((d) => d.kind === "KPI" && d.code === code && d.via === via)) return;
    const v = await kpiAt(code, at);
    if (!v) problems.push({ path: via === "composite" ? "scoring.components" : "formula", message: `No published version of KPI ${code} is in force on ${day}` });
    else deps.push({ kind: "KPI", code, versionId: v.versionId, via });
  };
  for (const r of collectMetricRefs(k.formula)) await metric(r.metric, "formula");
  const t = k.target as TargetConfig | null;
  if (t?.type === "FORMULA" && t.formula) for (const r of collectMetricRefs(t.formula)) await metric(r.metric, "target");
  for (const c of collectKpiRefs(k.formula)) await kpi(c, "formula");
  const sc = k.scoring as ScoringConfig | null;
  if (sc?.method === "COMPOSITE") for (const c of sc.components ?? []) await kpi(String(c.kpi).toUpperCase(), "composite");
  return { deps, problems };
}

export async function definitionProblems(def: Partial<Def>, selfCode?: string): Promise<Problem[]> {
  const p: Problem[] = [];
  const bad = (path: string, message: string) => p.push({ path, message });
  if (!def.name || def.name.trim().length < 3) bad("name", "Name the KPI");
  if (!def.category) bad("category", "Pick a category");
  if (!def.owner) bad("owner", "Name the KPI's owner (a role or person responsible for it)");
  if (!def.levels?.length) bad("levels", "Pick the assessment levels it applies to");
  if (!KPI_FREQUENCIES.includes(def.measurementFrequency as never)) bad("measurementFrequency", "Pick how often it is measured");
  if (!KPI_FREQUENCIES.includes(def.assessmentFrequency as never)) bad("assessmentFrequency", "Pick how often it is assessed");
  if (def.cadres?.length) bad("cadres", "There is no authoritative cadre master yet (DEP-04): cadres can't be used");
  if (def.designations?.length) {
    const known = new Set((await DpmsDesignation.find({ tenant: tenant() }).select("name").lean()).map((d) => d.name));
    for (const d of def.designations) if (!known.has(d)) bad("designations", `"${d}" isn't a designation in the HRMS master data`);
  }
  const e = await env(selfCode);
  // An ACHIEVEMENT formula measures its actual against a target in the actual's own unit; otherwise the target is in
  // the KPI's unit.
  const rootIsAchievement = (def.formula as Node | null)?.type === "achievement";
  const v = validateFormula(def.formula, { ...e, targetUnit: def.unit && !rootIsAchievement ? unitOf(def.unit, e.reportingCurrency) : null });
  p.push(...v.problems);
  // Every metric must be readable at every level the KPI is assessed at.
  for (const code of v.metrics) {
    const m = e.metricsFull.get(code);
    for (const l of def.levels ?? []) if (m && !m.levels.includes(l)) bad("levels", `${code} can't be read at ${l.toLowerCase()} level (the metric's levels: ${m.levels.join(", ").toLowerCase()})`);
    if (m && !m.live) bad("formula", `${code} is retired: a new KPI version can't use it`);
  }
  if (v.unit && def.unit) {
    const declared = unitOf(def.unit, e.reportingCurrency);
    const sameDims = JSON.stringify(Object.entries(declared.dims).sort()) === JSON.stringify(Object.entries(v.unit.dims).sort());
    if (!sameDims || !!declared.percent !== !!v.unit.percent) bad("unit", `The formula gives ${unitText(v.unit)}, but the KPI is measured in ${def.unit}`);
  }
  p.push(...targetProblems(def.target, def.direction));
  if (def.target && (def.target as TargetConfig).type === "FORMULA" && (def.target as TargetConfig).formula) {
    p.push(...validateFormula((def.target as TargetConfig).formula, e).problems.map((x) => ({ ...x, path: `target.${x.path}` })));
  }
  const published = new Set((await DpmsKpiVersion.find({ tenant: tenant(), live: true }).select("code").lean()).map((k) => k.code));
  p.push(...scoringProblems(def.scoring, { direction: (def.direction ?? "HIGHER") as "HIGHER", targetType: (def.target as TargetConfig | null)?.type, targetIsZero: targetIsZero(def.target), componentKpis: (c) => published.has(c) && c !== selfCode }));
  const agg = def.aggregation?.method ?? "RECOMPUTE";
  if (!KPI_AGGREGATIONS.includes(agg)) bad("aggregation.method", "Unknown aggregation rule");
  if (agg === "SUM_OF_RESULTS" && (!additiveFormula(def.formula) || v.unit?.percent)) bad("aggregation.method", "Only sums and counts can be added up across people. Ratios, percentages and averages are recomputed from the combined numerator and denominator (RECOMPUTE)");
  if (agg === "WEIGHTED_AVERAGE") {
    const w = def.aggregation?.weightMetric ? e.metricsFull.get(def.aggregation.weightMetric) : null;
    if (!w) bad("aggregation.weightMetric", "A weighted average needs a weight metric");
    else if (!w.additive) bad("aggregation.weightMetric", `${w.code} isn't additive, so it can't weight`);
  }
  const r = (def.requirements ?? DEFAULT_REQUIREMENTS) as DataRequirements;
  if (!Number.isInteger(r.minSample) || r.minSample < 0) bad("requirements.minSample", "A whole number from 0");
  if (!(r.minCompletenessPercent >= 0 && r.minCompletenessPercent <= 100)) bad("requirements.minCompletenessPercent", "0 to 100");
  if (r.maxAgeHours !== null && r.maxAgeHours !== undefined && !(r.maxAgeHours > 0)) bad("requirements.maxAgeHours", "Hours above zero, or empty for each metric's own freshness");
  if (!MISSING_BEHAVIOURS.includes(r.missingBehaviour)) bad("requirements.missingBehaviour", "PENDING, NOT_APPLICABLE or BLOCK (a missing input is never zero)");
  if (r.allowAcceptedGaps && (!r.allowAcceptedGapsReason || r.allowAcceptedGapsReason.trim().length < 10)) bad("requirements.allowAcceptedGapsReason", "Allowing accepted coverage gaps needs a reason");
  if (r.evidence?.required && !r.evidence.description?.trim()) bad("requirements.evidence", "Describe the evidence required");
  return p;
}

/* ── Reading ──────────────────────────────────────────────────────────────── */

function view(k: IDpmsKpiVersion) {
  return { ...k, formulaText: k.formula ? render(k.formula) : "" };
}
export async function listKpis(acc: Access, q: Record<string, unknown>) {
  const filter: Record<string, unknown> = { tenant: tenant() };
  if (q.category) filter.category = String(q.category);
  if (q.status) filter.status = String(q.status);
  const all = await DpmsKpiVersion.find(filter).sort({ code: 1, version: -1 }).lean();
  const out = new Map<string, { code: string; current: ReturnType<typeof view>; live: ReturnType<typeof view> | null; open: ReturnType<typeof view> | null; versions: number }>();
  for (const k of all) {
    if (!(await covers(acc, "kpi.view", k))) continue;
    const e = out.get(k.code) ?? { code: k.code, current: view(k), live: null, open: null, versions: 0 };
    e.versions++;
    if (k.live) e.live = view(k);
    if (k.open) e.open = view(k);
    out.set(k.code, e);
  }
  return [...out.values()];
}
async function load(acc: Access, id: string, permission: string) {
  if (!isId(id)) throw httpError("KPI not found", 404);
  const k = await DpmsKpiVersion.findOne({ _id: id, tenant: tenant() }).lean();
  if (!k || !(await covers(acc, "kpi.view", k))) throw httpError("KPI not found", 404);
  await requireKpi(acc, permission, k);
  return k;
}
export async function getKpi(acc: Access, id: string) {
  const k = await load(acc, id, "kpi.view");
  const versions = (await covers(acc, "kpi.history", k)) ? await DpmsKpiVersion.find({ tenant: tenant(), code: k.code }).sort({ version: -1 }).lean() : [k];
  return { kpi: view(k), versions: versions.map(view), problems: k.open ? await definitionProblems(k, k.code) : k.problems };
}
/** The differences between two versions of a KPI, field by field. */
export async function compareVersions(acc: Access, a: string, b: string) {
  const x = await load(acc, a, "kpi.history"), y = await load(acc, b, "kpi.history");
  if (x.code !== y.code) throw httpError("Compare two versions of the same KPI", 422);
  const changes = [];
  for (const f of KPI_DEFINITION_FIELDS) {
    const l = JSON.stringify(x[f] ?? null), r = JSON.stringify(y[f] ?? null);
    if (l !== r) changes.push({ field: f, from: f === "formula" ? render(x.formula) : x[f], to: f === "formula" ? render(y.formula) : y[f] });
  }
  return { from: x.versionId, to: y.versionId, changes };
}
export async function kpiAudit(acc: Access, id: string) {
  const k = await load(acc, id, "kpi.audit");
  const ids = (await DpmsKpiVersion.find({ tenant: tenant(), code: k.code }).select("_id").lean()).map((v) => String(v._id));
  return DpmsAudit.find({ tenant: tenant(), entityType: "kpi", entityId: { $in: ids } }).sort({ at: -1 }).limit(500).lean();
}

/* ── Drafts ───────────────────────────────────────────────────────────────── */

const pickDef = (input: Record<string, unknown>, base: Partial<Def> = {}): Partial<Def> => {
  const out: Record<string, unknown> = { ...base };
  for (const f of KPI_DEFINITION_FIELDS) if (input[f] !== undefined) out[f] = input[f];
  if (out.ownerScope === "" ) out.ownerScope = null;
  if (out.ownerScope && isId(out.ownerScope)) out.ownerScope = oid(String(out.ownerScope));
  out.responsibleUnits = ((out.responsibleUnits as unknown[]) ?? []).filter(isId).map((x) => oid(String(x)));
  out.levels = [...new Set(((out.levels as string[]) ?? []).filter((l) => KPI_LEVELS.includes(l as never)))];
  if (!out.requirements) out.requirements = DEFAULT_REQUIREMENTS;
  else out.requirements = { ...DEFAULT_REQUIREMENTS, ...(out.requirements as object) };
  return out as Partial<Def>;
};
async function checkOwnerScope(def: Partial<Def>) {
  if (def.ownerScopeType === "GROUP") { def.ownerScope = null; return; }
  if (!def.ownerScope) throw httpError("Pick the company or department the KPI belongs to");
  const u = await DpmsOrgUnit.findOne({ _id: def.ownerScope, tenant: tenant() }).lean();
  const want = def.ownerScopeType === "COMPANY" ? ["COMPANY"] : ["DEPARTMENT", "SUBDEPARTMENT"];
  if (!u || !want.includes(u.type)) throw httpError(`That isn't a ${String(def.ownerScopeType).toLowerCase()}`);
}
const formulaVersion = (f: unknown) => createHash("sha256").update(JSON.stringify(f ?? null)).digest("hex").slice(0, 12);

export async function createKpi(acc: Access, input: Record<string, unknown>) {
  const code = String(input.code ?? "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,50}$/.test(code)) throw httpError("A KPI code is capital letters, digits and _, e.g. MKT_CPL. It is permanent.");
  const def = pickDef(input, { ownerScopeType: "GROUP", ownerScope: null, levels: [], designations: [], cadres: [], unit: "number", measurementFrequency: "MONTHLY", assessmentFrequency: "MONTHLY", direction: "HIGHER", aggregation: { method: "RECOMPUTE", weightMetric: null } } as Partial<Def>);
  await checkOwnerScope(def);
  await requireKpi(acc, "kpi.create", { ...def, ownerScopeType: def.ownerScopeType!, ownerScope: def.ownerScope ?? null, code });
  if (await DpmsKpiVersion.exists({ tenant: tenant(), code })) throw httpError(`${code} already exists. Codes are permanent: make a new version of it instead.`, 409);
  const problems = await definitionProblems(def, code);
  try {
    const k = await DpmsKpiVersion.create({
      tenant: tenant(), code, version: 1, versionId: `${code}-V1`, status: "draft", open: true, live: false, ...def,
      formulaText: def.formula ? render(def.formula) : "", formulaVersion: formulaVersion(def.formula), problems,
      createdByEmail: acc.principal.email, createdById: acc.principal.adminId, editors: [acc.principal.email],
    });
    await audit(acc, "kpi.drafted", String(k._id), null, { code, version: k.versionId, problems: problems.length });
    return { kpi: view(k.toObject()), problems };
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("Somebody created this KPI at the same moment", 409);
    throw e;
  }
}

/** A new version of an existing KPI: a draft copied from its latest version. */
export async function newVersion(acc: Access, code: string) {
  const latest = await DpmsKpiVersion.findOne({ tenant: tenant(), code: code.toUpperCase() }).sort({ version: -1 }).lean();
  if (!latest) throw httpError("KPI not found", 404);
  await requireKpi(acc, "kpi.create", latest);
  if (latest.open) throw httpError(`${latest.versionId} is still open (${latest.status.replace("_", " ")}): finish or discard it first`, 409);
  const def = Object.fromEntries(KPI_DEFINITION_FIELDS.map((f) => [f, latest[f]])) as Partial<Def>;
  const version = latest.version + 1;
  try {
    const k = await DpmsKpiVersion.create({
      tenant: tenant(), code: latest.code, version, versionId: `${latest.code}-V${version}`, status: "draft", open: true, live: false, ...def,
      formulaText: latest.formulaText, formulaVersion: latest.formulaVersion, problems: await definitionProblems(def, latest.code),
      createdByEmail: acc.principal.email, createdById: acc.principal.adminId, editors: [acc.principal.email],
    });
    await audit(acc, "kpi.version_started", String(k._id), { from: latest.versionId }, { version: k.versionId });
    return view(k.toObject());
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("Somebody started a new version at the same moment", 409);
    throw e;
  }
}

export async function updateDraft(acc: Access, id: string, input: Record<string, unknown>) {
  const k = await load(acc, id, "kpi.edit");
  if (k.status !== "draft") throw httpError("Only a draft can be edited. A version in review goes back to draft when the reviewer asks for changes.", 409);
  if (Number(input.expectedRevision) !== k.revision) throw httpError("Somebody changed this draft since you opened it. Reload it.", 409);
  const def = pickDef(input, Object.fromEntries(KPI_DEFINITION_FIELDS.map((f) => [f, k[f]])) as Partial<Def>);
  await checkOwnerScope(def);
  // Moving a KPI to another scope needs the permission there too.
  await requireKpi(acc, "kpi.edit", { ...def, ownerScopeType: def.ownerScopeType!, ownerScope: def.ownerScope ?? null, code: k.code });
  const problems = await definitionProblems(def, k.code);
  const res = await DpmsKpiVersion.updateOne({ _id: k._id, revision: k.revision, status: "draft" }, {
    $set: { ...def, formulaText: def.formula ? render(def.formula) : "", formulaVersion: formulaVersion(def.formula), problems, revision: k.revision + 1, editors: [...new Set([...k.editors, acc.principal.email])] },
  });
  if (!res.modifiedCount) throw httpError("Somebody changed this draft at the same moment. Reload it.", 409);
  const changed = KPI_DEFINITION_FIELDS.filter((f) => JSON.stringify(k[f] ?? null) !== JSON.stringify((def as Record<string, unknown>)[f] ?? null));
  await audit(acc, "kpi.edited", id, { revision: k.revision }, { revision: k.revision + 1, fields: changed.join(", "), problems: problems.length });
  return { kpi: view((await DpmsKpiVersion.findById(k._id).lean())!), problems };
}

export async function discardDraft(acc: Access, id: string) {
  const k = await load(acc, id, "kpi.edit");
  if (!k.open || k.publishedAt) throw httpError("Only a version that was never published can be discarded", 409);
  const r = await DpmsKpiVersion.collection.deleteOne({ _id: k._id, open: true, publishedAt: null });
  if (!r.deletedCount) throw httpError("It changed at the same moment", 409);
  await audit(acc, "kpi.draft_discarded", id, { version: k.versionId, status: k.status }, null);
  return { discarded: k.versionId };
}

/* ── Review and publication ───────────────────────────────────────────────── */

export async function submitForReview(acc: Access, id: string, note: unknown) {
  const k = await load(acc, id, "kpi.edit");
  if (k.status !== "draft") throw httpError("Only a draft can be submitted", 409);
  const problems = await definitionProblems(k, k.code);
  if (problems.length) throw httpError("The definition has problems to fix before review", 422, { problems });
  const r = await DpmsKpiVersion.updateOne({ _id: k._id, status: "draft", revision: k.revision }, { $set: { status: "in_review", submittedByEmail: acc.principal.email, submittedAt: new Date(), problems: [], revision: k.revision + 1 } });
  if (!r.modifiedCount) throw httpError("It changed at the same moment. Reload it.", 409);
  await audit(acc, "kpi.submitted", id, { status: "draft" }, { status: "in_review" }, String(note ?? ""));
  return { submitted: k.versionId };
}

/** The people who shaped a version: none of them may approve or publish it. */
const authors = (k: IDpmsKpiVersion) => new Set([k.createdByEmail, k.submittedByEmail, ...k.editors].filter(Boolean).map((e) => e.toLowerCase()));

export async function review(acc: Access, id: string, input: { decision?: unknown; note?: unknown }) {
  const k = await load(acc, id, "kpi.review");
  if (k.status !== "in_review") throw httpError("Only a version in review can be reviewed", 409);
  const note = reasonOf(input.note, 10);
  if (authors(k).has(acc.principal.email.toLowerCase())) {
    await denied(acc, "kpi.self_review", { kpi: k.versionId });
    throw httpError("Whoever wrote or edited a KPI can't review it. Another person must.", 403);
  }
  const approve = input.decision === "approve";
  if (input.decision !== "approve" && input.decision !== "changes") throw httpError("The decision is approve or changes");
  const r = await DpmsKpiVersion.updateOne({ _id: k._id, status: "in_review" }, { $set: { status: approve ? "approved" : "draft", reviewedByEmail: acc.principal.email, reviewedAt: new Date(), reviewNote: note, revision: k.revision + 1 } });
  if (!r.modifiedCount) throw httpError("It changed at the same moment. Reload it.", 409);
  await audit(acc, approve ? "kpi.approved" : "kpi.changes_requested", id, { status: "in_review" }, { status: approve ? "approved" : "draft" }, note);
  return { status: approve ? "approved" : "draft" };
}

export async function publish(acc: Access, id: string, input: { effectiveFrom?: unknown; reason?: unknown; approvalRef?: unknown; historicalApprovalRef?: unknown; historicalApprovalId?: unknown }) {
  const k = await load(acc, id, "kpi.publish");
  if (k.status !== "approved") throw httpError("Only a reviewed and approved version can be published", 409);
  if (k.demonstration?.is) throw httpError("A demonstration KPI is never published: it isn't an approved department policy", 409);
  if (authors(k).has(acc.principal.email.toLowerCase())) {
    await denied(acc, "kpi.self_publish", { kpi: k.versionId });
    throw httpError("Whoever wrote or edited a KPI can't publish it. Another person must.", 403);
  }
  const reason = reasonOf(input.reason, 10);
  const approvalRef = String(input.approvalRef ?? "").trim();
  if (approvalRef.length < 5) throw httpError("Publishing a KPI needs the reference of the management approval (e.g. a decision or meeting number)");
  const day = String(input.effectiveFrom ?? "");
  if (!DAY.test(day)) throw httpError("Give the first day it applies, YYYY-MM-DD");
  const from = startOfDubaiDay(day);
  const today = startOfDubaiDay(new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 10));
  const problems = await definitionProblems(k, k.code);
  if (problems.length) throw httpError("The definition has problems: send it back to draft", 422, { problems });
  const live = await DpmsKpiVersion.findOne({ tenant: tenant(), code: k.code, live: true }).lean();
  if (live?.effectiveFrom && from <= live.effectiveFrom) throw httpError(`${live.versionId} starts on or after that day; versions can't overlap, so a new version must start later`, 409);
  // A3: freeze the exact versions of everything it depends on, as in force on its first day.
  const pinned = await pinDependencies(k, from);
  if (pinned.problems.length) throw httpError("A dependency has no published version in force on that day", 422, { problems: pinned.problems });
  const byMetric = new Map(pinned.deps.filter((d) => d.kind === "METRIC").map((d) => [d.code, d.versionId]));
  const refs = collectMetricRefs(k.formula);
  const metricRefs = [...new Map(refs.map((r) => [refKey(r.metric, r.agg), { metric: r.metric, agg: r.agg, metricVersionId: byMetric.get(r.metric) ?? null }])).values()];
  const policy = await resolveFor(null, from);
  // A2: a start in the past changes history. It needs group-wide publication rights and a historical-change approval
  // that was recorded and then verified by somebody independent of this version's authors and of the publisher. A
  // typed reference alone is refused. The approval is used once.
  let historicalApprovalId = "";
  if (from < today) {
    const used = acc.hasGroup("kpi.publish")
      ? await consumeHistorical(acc, { approvalId: input.historicalApprovalId ?? input.historicalApprovalRef, subjectType: "kpi", subjectCode: k.code, subjectVersionId: k.versionId, day, usedFor: `publish ${k.versionId} from ${day}`, excluded: [...authors(k)] })
      : { ok: false as const, reason: "Backdating needs group-wide publication rights" };
    if (!used.ok) {
      await denied(acc, "kpi.backdate", { kpi: k.versionId, from: day, why: used.reason });
      throw httpError(`A start date in the past changes history: it needs group-wide publication rights and a verified historical-change approval for this version. ${used.reason}.`, 403);
    }
    historicalApprovalId = used.approvalId;
  }
  if (live) {
    const r = await DpmsKpiVersion.updateOne({ _id: live._id, live: true }, { $set: { live: false, effectiveTo: from, revision: live.revision + 1 } });
    if (!r.modifiedCount) { if (historicalApprovalId) await releaseHistorical(historicalApprovalId); throw httpError("Somebody published this KPI at the same moment", 409); }
  }
  try {
    const r = await DpmsKpiVersion.updateOne({ _id: k._id, status: "approved" }, {
      $set: {
        status: "published", open: false, live: true, effectiveFrom: from, effectiveTo: null, changeReason: reason, approvalRef,
        publishedByEmail: acc.principal.email, publishedAt: new Date(), metricRefs, dependencies: pinned.deps, historicalApprovalId,
        formulaVersion: formulaVersion(k.formula), policyVersionId: policy.policyKey, revision: k.revision + 1,
      },
    });
    if (!r.modifiedCount) throw httpError("Somebody published this version at the same moment", 409);
  } catch (e) {
    if (live) await DpmsKpiVersion.updateOne({ _id: live._id }, { $set: { live: true, effectiveTo: live.effectiveTo } });
    if (historicalApprovalId) await releaseHistorical(historicalApprovalId);
    if ((e as { code?: number }).code === 11000) throw httpError("Somebody published this KPI at the same moment", 409);
    throw e;
  }
  await audit(acc, "kpi.published", id, live ? { replaces: live.versionId } : null, { version: k.versionId, effectiveFrom: day, approvalRef, historicalApproval: historicalApprovalId || null, policy: policy.policyKey, dependencies: pinned.deps.map((d) => `${d.versionId} (${d.via})`).join(", ") }, reason);
  return view((await DpmsKpiVersion.findById(k._id).lean())!);
}

export async function retire(acc: Access, id: string, reason: unknown) {
  const k = await load(acc, id, "kpi.retire");
  if (!k.live) throw httpError("Only the version in force can be retired", 409);
  const why = reasonOf(reason, 10);
  const r = await DpmsKpiVersion.updateOne({ _id: k._id, live: true }, { $set: { status: "retired", live: false, effectiveTo: new Date(), retiredByEmail: acc.principal.email, retiredAt: new Date(), retireReason: why, revision: k.revision + 1 } });
  if (!r.modifiedCount) throw httpError("It changed at the same moment", 409);
  await audit(acc, "kpi.retired", id, { status: "published" }, { status: "retired", version: k.versionId }, why);
  return { retired: k.versionId };
}

/** The version of a KPI in force at an instant (a retired version still answers for its own dates). */
export async function kpiAt(code: string, at: Date) {
  return DpmsKpiVersion.findOne({ tenant: tenant(), code, status: { $in: ["published", "retired"] }, effectiveFrom: { $lte: at }, $or: [{ effectiveTo: null }, { effectiveTo: { $gt: at } }] }).lean();
}

/* ── Evaluation and simulation ────────────────────────────────────────────── */

export interface SimInput {
  /** "SIMULATED": hand-entered values. "SNAPSHOT": real collected data at a commit sequence (read only). */
  mode: "SIMULATED" | "SNAPSHOT";
  values?: Record<string, { value?: string | null; state?: State; rows?: number; distinct?: number; awaiting?: number; received?: number; placed?: number; fromAcceptedGaps?: number; gapApproved?: number; stale?: boolean }>;
  target?: TargetConfig | null;
  period?: { from: string; to: string; key?: string };
  level?: Level;
  entityId?: string | null;
  asOfSeq?: number;
  manual?: { points: string; enteredBy: string; verifiedBy?: string | null } | null;
  checked?: string[];
  components?: Record<string, { points: string | null; maxPoints: string; state?: State }>;
  workingDays?: { count: number; authoritative: boolean } | null;
  /** Task 07: inputs the calculation engine already read in bulk at its pinned sequence (SNAPSHOT mode only). */
  preread?: { seq: number; inputs: Map<string, { operand: Operand; info: InputInfo }> } | null;
  /** Task 07: the policy in force for the entity's company on the day, resolved once by the engine. */
  policy?: Awaited<ReturnType<typeof resolveFor>> | null;
}

/** Working days in a period from the configured weekends; never authoritative while holidays are unavailable. */
async function workingDaysIn(p: PeriodInfo) {
  const s = await dataSettings();
  let n = 0;
  for (let t = Date.parse(`${p.from}T00:00:00Z`); t <= Date.parse(`${p.to}T00:00:00Z`); t += 86_400_000) if (isBusinessDay(new Date(t).toISOString().slice(0, 10), s.defaultWeekend)) n++;
  return { count: n, authoritative: false, note: "Working days count weekends only: no authoritative holiday calendar exists (DEP-27)" };
}

export async function evaluateDefinition(acc: Access | null, def: Def & { code: string; versionId?: string }, input: SimInput) {
  const period: PeriodInfo = { from: input.period?.from ?? "2026-09-01", to: input.period?.to ?? "2026-09-30", key: input.period?.key ?? (input.period?.from ?? "2026-09-01").slice(0, 7) };
  if (!DAY.test(period.from) || !DAY.test(period.to) || period.from > period.to) throw httpError("The period is two days, YYYY-MM-DD, in order");
  const level = (input.level ?? def.levels?.[0] ?? "COMPANY") as Level;
  const refs = collectMetricRefs(def.formula);
  const req = { ...DEFAULT_REQUIREMENTS, ...(def.requirements as DataRequirements | null ?? {}) };
  let seq: number | null = null;
  const inputs = new Map<string, { operand: Operand; info: InputInfo }>();
  // A published version reads exactly the metric versions it was published against (A3).
  const dependencies = (def as { dependencies?: IDpmsKpiVersion["dependencies"] }).dependencies ?? [];
  const pins = Object.fromEntries(dependencies.filter((d) => d.kind === "METRIC").map((d) => [d.code, d.versionId]));
  if (input.mode === "SNAPSHOT" && input.preread) {
    seq = input.preread.seq;
    for (const r of refs) { const k = refKey(r.metric, r.agg); const v = input.preread.inputs.get(k); if (v) inputs.set(k, v); }
  } else if (input.mode === "SNAPSHOT") {
    const r = await readInputs(acc, refs, { level, entityId: input.entityId ?? null, from: period.from, to: period.to, asOfSeq: input.asOfSeq, maxAgeHours: req.maxAgeHours, groupBy: null, pins });
    seq = r.seq;
    for (const [k, v] of r.groups.get("ALL") ?? new Map()) inputs.set(k, v);
  } else {
    for (const r of refs) {
      const key = refKey(r.metric, r.agg);
      const v = input.values?.[key] ?? input.values?.[r.metric];
      const info: InputInfo = { metric: r.metric, rows: v?.rows ?? (v?.value != null ? 1 : 0), distinct: v?.distinct ?? 0, excludedByQuality: {}, awaiting: v?.awaiting ?? 0, received: v?.received ?? 0, placed: v?.placed ?? 0, fromAcceptedGaps: v?.fromAcceptedGaps ?? 0, acceptedGapBatches: Array.from({ length: v?.fromAcceptedGaps ?? 0 }, (_, i) => `simulated-${i + 1}`), gapApproved: Array.from({ length: Math.min(v?.gapApproved ?? 0, v?.fromAcceptedGaps ?? 0) }, (_, i) => `simulated-${i + 1}`), lastCollectedAt: null, stale: !!v?.stale, simulated: true };
      let op: Operand;
      const st = v?.state ?? (v?.value === null || v?.value === undefined || v?.value === "" ? "MISSING" : "VALID");
      if (["MISSING", "INVALID", "NOT_APPLICABLE", "BLOCKED"].includes(st) || v?.value === null || v?.value === undefined || v?.value === "") op = noValue(st === "VALID" ? "MISSING" : st, `${r.metric}: ${st.toLowerCase().replace(/_/g, " ")} (simulated)`);
      else {
        const d = D.tryDec(v.value);
        if (!d) op = noValue("INVALID", `${r.metric}: "${v.value}" isn't a number`);
        else if (["INCOMPLETE", "STALE", "AWAITING_VERIFICATION", "INSUFFICIENT_SAMPLE", "PROVISIONAL"].includes(st)) op = { value: d, state: st, flags: [st], reasons: [`${r.metric}: ${st.toLowerCase().replace(/_/g, " ")} (simulated)`] };
        else op = valueOf(d);
      }
      if (info.stale && op.value) op = { ...op, state: "STALE", flags: ["STALE"] };
      inputs.set(key, { operand: op, info });
    }
  }
  const metricEnv = (ref: { metric: string; agg: MetricAgg }) => inputs.get(refKey(ref.metric, ref.agg))?.operand ?? noValue("MISSING", `${ref.metric}: no input`);
  const ctx: TargetContext = { period, level, entityId: input.entityId ?? null, workingDays: input.workingDays ? { ...input.workingDays, note: input.workingDays.authoritative ? "" : "Working days without an authoritative holiday calendar" } : await workingDaysIn(period), direction: def.direction, formulaEnv: { metric: metricEnv, direction: def.direction } };
  const target = await resolveTarget(def.code, (input.target ?? def.target) as TargetConfig, ctx);
  const result = evaluate(def.formula as Node, { metric: metricEnv, target: () => target.target, direction: def.direction });
  const policy = input.policy ?? (await resolveFor(null, startOfDubaiDay(period.from)));
  const components = new Map(Object.entries(input.components ?? {}).map(([k, v]) => [k.toUpperCase(), { points: v.points === null ? null : D.dec(v.points), maxPoints: D.dec(v.maxPoints), state: (v.state ?? "VALID") as State }]));
  const sc = score(def.scoring as ScoringConfig, { result, target, direction: def.direction, policy: { precision: policy.config.scoring.precision, rounding: policy.config.scoring.rounding as D.Rounding, policyVersionId: policy.unconfigured ? null : policy.policyKey }, manual: input.manual ?? null, checked: input.checked, components, resultIsAchievement: (def.formula as Node)?.type === "achievement" });
  const elig = eligibility(result, [...inputs.values()].map((i) => i.info), req, { targetState: target.target.state, scoreState: sc.state, simulated: input.mode === "SIMULATED" });
  return {
    simulated: input.mode === "SIMULATED",
    notice: input.mode === "SIMULATED" ? "Simulated values: nothing here is collected data, and nothing was saved as an assessment." : "Read-only evaluation of collected data at a snapshot: nothing was saved as an assessment.",
    contract: { kpi: def.code, version: def.versionId ?? "draft", formulaVersion: formulaVersion(def.formula), dependencies: dependencies.map((d) => ({ ...d })), metricVersionsRead: Object.fromEntries([...inputs.values()].map((i) => [i.info.metric, i.info.metricVersionId ?? null])), asOfSeq: seq, policy: policy.policyKey, policyUnconfigured: policy.unconfigured, period, level, entityId: input.entityId ?? null },
    formula: render(def.formula),
    inputs: Object.fromEntries([...inputs.entries()].map(([k, v]) => [k, { value: v.operand.value ? D.str(v.operand.value) : null, state: v.operand.state, reasons: v.operand.reasons, rows: v.info.rows, distinct: v.info.distinct, awaiting: v.info.awaiting, fromAcceptedGaps: v.info.fromAcceptedGaps, acceptedGapBatches: v.info.acceptedGapBatches ?? [], gapApproved: v.info.gapApproved ?? [], zeroEvidence: v.info.zeroEvidence ?? null, stale: v.info.stale, excluded: v.info.excludedByQuality }])),
    target: { ...target, target: { value: target.target.value ? D.str(target.target.value) : null, state: target.target.state, reasons: target.target.reasons } },
    result: { value: result.value ? D.str(result.value) : null, state: result.state, reasons: result.reasons },
    steps: result.steps,
    score: sc,
    eligibility: elig,
  };
}

/** The simulator: a saved version or an unsaved definition, with simulated values or a snapshot of collected data. */
export async function simulate(acc: Access, input: { kpiId?: unknown; definition?: Record<string, unknown>; sim?: SimInput }) {
  let def: Def & { code: string; versionId?: string };
  if (isId(input.kpiId)) {
    const k = await load(acc, String(input.kpiId), "kpi.test");
    def = k;
  } else {
    const d = pickDef(input.definition ?? {}, { ownerScopeType: "GROUP", levels: ["COMPANY"], direction: "HIGHER", aggregation: { method: "RECOMPUTE", weightMetric: null } } as Partial<Def>);
    await requireKpi(acc, "kpi.test", { ownerScopeType: d.ownerScopeType ?? "GROUP", ownerScope: d.ownerScope ?? null });
    const problems = (await definitionProblems(d)).filter((p) => /^(formula|target|scoring)/.test(p.path));
    if (problems.length) throw httpError("The formula, target or scoring has problems", 422, { problems });
    def = { ...(d as Def), code: String(input.definition?.code ?? "UNSAVED").toUpperCase() };
  }
  const sim = (input.sim ?? { mode: "SIMULATED" }) as SimInput;
  if (sim.mode !== "SIMULATED" && sim.mode !== "SNAPSHOT") throw httpError("The simulation mode is SIMULATED or SNAPSHOT");
  if (sim.mode === "SNAPSHOT" && !acc.has("data.view")) throw httpError("Reading collected data needs the data.view permission", 403);
  return evaluateDefinition(sim.mode === "SNAPSHOT" ? acc : null, def, sim);
}

/**
 * A KPI at a level for a period, over collected data, by its aggregation rule (reusable by Task 07):
 * RECOMPUTE evaluates the formula on the level's combined inputs (ratio of sums, never an average of ratios);
 * SUM_OF_RESULTS adds per-employee results (allowed only for additive formulas); WEIGHTED_AVERAGE weights them.
 */
export async function evaluateAtLevel(acc: Access | null, k: Def & { code: string; versionId?: string }, q: { level: Level; entityId?: string | null; from: string; to: string; asOfSeq?: number }) {
  const method = k.aggregation?.method ?? "RECOMPUTE";
  if (method === "RECOMPUTE" || q.level === "EMPLOYEE") return evaluateDefinition(acc, k, { mode: "SNAPSHOT", level: q.level, entityId: q.entityId, period: { from: q.from, to: q.to }, asOfSeq: q.asOfSeq });
  if (method === "NOT_AGGREGATABLE" || method === "LATEST") throw httpError(`${k.code} isn't aggregated above employee level (${method.toLowerCase().replace("_", " ")})`, 409);
  const refs = collectMetricRefs(k.formula);
  const weightRef = method === "WEIGHTED_AVERAGE" ? [{ metric: k.aggregation.weightMetric!, agg: "SUM" as MetricAgg }] : [];
  // Per employee, inside the unit being assessed.
  const pins = Object.fromEntries(((k as { dependencies?: IDpmsKpiVersion["dependencies"] }).dependencies ?? []).filter((d) => d.kind === "METRIC").map((d) => [d.code, d.versionId]));
  const r = await readInputs(acc, [...refs, ...weightRef], { level: q.level, entityId: q.entityId ?? null, from: q.from, to: q.to, asOfSeq: q.asOfSeq, groupBy: "EMPLOYEE", pins });
  let total = D.ZERO, weights = D.ZERO, people = 0;
  const states = new Set<State>();
  for (const [entity, ins] of r.groups) {
    const res = evaluate(k.formula as Node, { metric: (ref) => ins.get(refKey(ref.metric, ref.agg))?.operand ?? noValue("MISSING", "no input"), target: () => noValue("NOT_APPLICABLE", "no target"), direction: k.direction });
    if (res.value === null) { states.add(res.state); continue; }
    people++;
    if (method === "SUM_OF_RESULTS") total = D.add(total, res.value);
    else {
      const w = ins.get(refKey(k.aggregation.weightMetric!, "SUM"))?.operand.value;
      if (!w) { states.add("MISSING"); continue; }
      total = D.add(total, D.mul(res.value, w)); weights = D.add(weights, w);
    }
    void entity;
  }
  const value = method === "SUM_OF_RESULTS" ? total : D.isZeroDec(weights) ? null : D.div(total, weights);
  return { method, people, asOfSeq: r.seq, value: value ? D.str(value) : null, excludedStates: [...states] };
}

/**
 * Task 07: scores a KPI value that was aggregated above employee level (SUM_OF_RESULTS, WEIGHTED_AVERAGE) the same
 * way evaluateDefinition scores a formula result: target, scoring and the policy's precision. Nothing is stored.
 */
export async function scoreValue(k: Def & { code: string; versionId?: string }, value: { value: string | null; state: State; reasons: string[] }, q: { period: PeriodInfo; level: Level; entityId: string | null; target?: TargetConfig | null; policy: Awaited<ReturnType<typeof resolveFor>>; workingDays: { count: number; authoritative: boolean; note: string } }) {
  const result: Operand = value.value === null ? noValue(value.state, value.reasons[0] ?? "No value") : { ...valueOf(D.dec(value.value)), reasons: value.reasons };
  const ctx: TargetContext = { period: q.period, level: q.level, entityId: q.entityId, workingDays: q.workingDays, direction: k.direction, formulaEnv: null };
  const target = await resolveTarget(k.code, (q.target ?? k.target) as TargetConfig, ctx);
  const sc = score(k.scoring as ScoringConfig, { result, target, direction: k.direction, policy: { precision: q.policy.config.scoring.precision, rounding: q.policy.config.scoring.rounding as D.Rounding, policyVersionId: q.policy.unconfigured ? null : q.policy.policyKey } });
  const req = { ...DEFAULT_REQUIREMENTS, ...(k.requirements as DataRequirements | null ?? {}) };
  const elig = eligibility(result, [], req, { targetState: target.target.state, scoreState: sc.state });
  return {
    target: { ...target, target: { value: target.target.value ? D.str(target.target.value) : null, state: target.target.state, reasons: target.target.reasons } },
    result: { value: result.value ? D.str(result.value) : null, state: result.state, reasons: result.reasons },
    steps: [] as unknown[], score: sc, eligibility: elig, inputs: {} as Record<string, unknown>,
  };
}

/* ── Demonstration KPIs ───────────────────────────────────────────────────── */

/** Creates the demonstration drafts (data, not code) that don't exist yet. They can never be published. */
export async function seedDemonstrations(acc: Access) {
  const { DEMO_KPIS } = await import("./demonstrations.js");
  const made: string[] = [], skipped: string[] = [];
  for (const d of DEMO_KPIS) {
    if (await DpmsKpiVersion.exists({ tenant: tenant(), code: d.code })) { skipped.push(d.code); continue; }
    await createKpi(acc, d as unknown as Record<string, unknown>);
    made.push(d.code);
  }
  return { made, skipped };
}
