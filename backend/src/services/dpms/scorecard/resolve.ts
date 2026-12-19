/**
 * DPMS Task 06: plan resolution. For a person (or a unit) and a period, which template applies, with which KPI
 * versions, weights and targets, from which records, and whether the period is usable. Nothing is scored.
 *
 * Deterministic and explicit:
 * - Precedence for a person's primary plan: EMPLOYEE, then TEAM (permanent team IDs only), then DESIGNATION, then
 *   DEPARTMENT (the deepest department wins), then COMPANY, then GROUP. Two rules at the winning level are a CONFLICT:
 *   never combined, never picked at random. Rules lower down are reported as shadowed.
 * - A template whose departments or designations don't include the person EXCLUDES them, visibly; it never falls
 *   through to a lower rule.
 * - Additional responsibilities are explicitly approved ADDITIONAL plans with an allocation; the primary plan keeps
 *   the rest. A KPI in two of a person's plans is double counting: BLOCKED.
 * - Overrides: COMPANY, then DEPARTMENT (deepest), then TEAM, then EMPLOYEE, the most specific winning. Two at one
 *   layer are ambiguous: BLOCKED. An invalid result is BLOCKED. Overrides never change the published KPI or template.
 * - Lifecycle from HRMS history: a joiner starts on the joining day; a change mid-period splits the period into
 *   segments (or blocks it, if the template says so); a leaver is BLOCKED (no leaving date, DEP-05); a gap in the
 *   organization record is BLOCKED; history before DPMS's records, or a change dated by the sync day (DEP-01), is
 *   PROVISIONAL. Nothing is guessed. Derived team IDs never count (DEP-02).
 * - Missing data never redistributes weight: the plan carries the template's weights; scoring (Task 07) decides.
 *
 * Reproducible: with `knownAt`, records are read as DPMS knew them at that instant (bitemporal), so a frozen plan
 * can be rebuilt after templates, KPIs, policies or the organization change.
 */
import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { DpmsAssignment, DpmsDesignation, DpmsEmployee, DpmsHistoryRaw, type IDpmsAssignment, type IDpmsEmployee } from "../../../models/dpms/peopleModels.js";
import { DpmsKpiVersion, type IDpmsKpiVersion } from "../../../models/dpms/kpiModels.js";
import { DpmsSettingsVersion } from "../../../models/dpms/configModels.js";
import {
  DpmsPlanAssignment, DpmsPlanOverride, DpmsTemplateVersion,
  type IDpmsPlanAssignment, type IDpmsPlanOverride, type IDpmsTemplateVersion,
} from "../../../models/dpms/scorecardModels.js";
import { tenant } from "../data/common.js";
import { resolveFor } from "../policy/service.js";
import { targetProblems, type TargetConfig } from "../kpi/targets.js";
import * as D from "../kpi/decimal.js";
import { OrgAt, dayInZone, oidOf, startOfDayInZone } from "./common.js";
import { DEFAULT_PERIOD_RULES, DEFAULT_REQUIREMENTS, weightProblems } from "./templates.js";
import { knownRules } from "./visibility.js";
import type { OrgSnapshotData } from "./orgSnapshot.js";

export const PLAN_STATES = ["RESOLVED", "PROVISIONAL", "EXCLUDED", "UNASSIGNED", "CONFLICT", "BLOCKED", "NOT_IN_PERIOD"] as const;
export type PlanState = (typeof PLAN_STATES)[number];
/** Worst first: the plan's state is its worst segment's. */
const SEVERITY: PlanState[] = ["BLOCKED", "CONFLICT", "UNASSIGNED", "EXCLUDED", "PROVISIONAL", "RESOLVED", "NOT_IN_PERIOD"];
const worst = (xs: PlanState[]) => SEVERITY.find((s) => xs.includes(s)) ?? "RESOLVED";

export const PRECEDENCE = ["EMPLOYEE", "TEAM", "DESIGNATION", "DEPARTMENT", "COMPANY", "GROUP"] as const;
export const OVERRIDE_ORDER = ["COMPANY", "DEPARTMENT", "TEAM", "EMPLOYEE"] as const;
const ACTIVE_STATUSES = new Set(["active", "probation", "confirmed"]);

export interface Period { from: string; to: string }

/* ── Context: everything a batch of resolutions reads, loaded once ────────── */

export interface ExtraRecords { assignments?: Partial<IDpmsPlanAssignment>[]; overrides?: Partial<IDpmsPlanOverride>[] }

export class PlanContext {
  org!: OrgAt;
  from: Date; to: Date; knownAt: Date; asOf: boolean;
  hrms = new Map<string, IDpmsAssignment[]>();
  observed = new Map<string, Date[]>();
  rules: IDpmsPlanAssignment[] = [];
  overrides: IDpmsPlanOverride[] = [];
  designations = new Map<string, string>();
  private templateVersions = new Map<string, IDpmsTemplateVersion[]>();
  private kpis = new Map<string, IDpmsKpiVersion>();
  private kpiVersions = new Map<string, IDpmsKpiVersion[]>();
  private policyStarts = new Map<string, Date[]>();
  private policies = new Map<string, Promise<Awaited<ReturnType<typeof resolveFor>>>>();

  /** A frozen organization snapshot (A3): when set, the organization and HRMS history come from it, never live. */
  readonly snapshot: OrgSnapshotData | null;
  /** The time zone the period's days are cut in (Task 07 A1): the company's own; Dubai by default. */
  readonly zone: string;
  constructor(readonly period: Period, opts: { knownAt?: Date | null; orgSnapshot?: OrgSnapshotData | null; timeZone?: string | null } = {}) {
    this.zone = opts.timeZone || "Asia/Dubai";
    this.from = this.start(period.from);
    this.to = this.start(period.to, 1);
    this.asOf = !!opts.knownAt;
    this.knownAt = opts.knownAt ?? new Date();
    this.snapshot = opts.orgSnapshot ?? null;
  }

  /** The instant a day starts in this context's zone (plus whole days). */
  start(day: string, plusDays = 0) { return startOfDayInZone(plusDays ? new Date(Date.parse(`${day}T00:00:00Z`) + plusDays * 86_400_000).toISOString().slice(0, 10) : day, this.zone); }
  /** The day an instant falls on in this context's zone. */
  day(d: Date | null) { return dayInZone(d, this.zone); }
  /** The last day of an end-exclusive interval. */
  lastDay(to: Date) { return dayInZone(new Date(to.getTime() - 1), this.zone)!; }

  /** Loads for the given employees (or units only, with an empty list). */
  async load(employeeIds: string[], extra: ExtraRecords = {}) {
    const k = this.knownAt;
    const overlap = { validFrom: { $lt: this.to }, $or: [{ validTo: null }, { validTo: { $gt: this.from } }] };
    const known = { activeFrom: { $ne: null, $lte: k }, $and: [{ $or: [{ inactiveFrom: null }, { inactiveFrom: { $gt: k } }] }] };
    const rulesKnown = await knownRules(k);
    const snap = this.snapshot;
    const wanted = new Set(employeeIds);
    const [org, hrms, rules, overrides, designations, observed] = await Promise.all([
      snap ? snap.org : new OrgAt().load(),
      snap ? snap.assignments.filter((a) => wanted.has(String(a.employee)) && a.validFrom < this.to && (!a.validTo || a.validTo > this.from)) : employeeIds.length ? DpmsAssignment.find({ tenant: tenant(), employee: { $in: employeeIds.map(oidOf) }, recordedAt: { $lte: k }, $and: [{ $or: [{ supersededAt: null }, { supersededAt: { $gt: k } }] }, overlap] }).sort({ validFrom: 1 }).lean() : [],
      DpmsPlanAssignment.find({ tenant: tenant(), $and: [rulesKnown, overlap] }).lean(),
      DpmsPlanOverride.find({ tenant: tenant(), ...known, validFrom: { $lt: this.to }, validTo: { $gt: this.from } }).lean(),
      snap ? snap.designations : DpmsDesignation.find({ tenant: tenant() }).select("code").lean(),
      snap ? snap.observed.filter((o) => o.from > this.from && o.from < this.to) : employeeIds.length ? DpmsHistoryRaw.find({ tenant: tenant(), sourceSystem: "dpms-observed", from: { $gt: this.from, $lt: this.to } }).select("employeeSourceId from").lean() : [],
    ]);
    this.org = org;
    for (const a of hrms) this.hrms.set(String(a.employee), [...(this.hrms.get(String(a.employee)) ?? []), a]);
    for (const o of observed) this.observed.set(o.employeeSourceId, [...(this.observed.get(o.employeeSourceId) ?? []), o.from]);
    this.rules = [...rules, ...((extra.assignments ?? []) as IDpmsPlanAssignment[])];
    this.overrides = [...overrides, ...((extra.overrides ?? []) as IDpmsPlanOverride[])];
    for (const d of designations) this.designations.set(String(d._id), d.code);
    const codes = [...new Set(this.rules.map((r) => r.templateCode))];
    const versions = codes.length ? await DpmsTemplateVersion.find({ tenant: tenant(), code: { $in: codes }, publishedAt: { $ne: null, $lte: k } }).sort({ effectiveFrom: -1 }).lean() : [];
    for (const v of versions) this.templateVersions.set(v.code, [...(this.templateVersions.get(v.code) ?? []), v]);
    const pins = [...new Set(versions.flatMap((v) => v.kpiPins.map((p) => p.versionId)))];
    for (const kv of pins.length ? await DpmsKpiVersion.find({ tenant: tenant(), versionId: { $in: pins } }).lean() : []) this.kpis.set(kv.versionId, kv);
    // Every version of those KPIs DPMS knew at knownAt, and every policy version: plans split at their dates (A2).
    const kpiCodes = [...new Set(versions.flatMap((v) => v.items.map((i) => i.kpi)))];
    for (const kv of kpiCodes.length ? await DpmsKpiVersion.find({ tenant: tenant(), code: { $in: kpiCodes }, status: { $in: ["published", "retired"] }, publishedAt: { $ne: null, $lte: k } }).sort({ effectiveFrom: 1 }).lean() : []) {
      this.kpis.set(kv.versionId, kv);
      this.kpiVersions.set(kv.code, [...(this.kpiVersions.get(kv.code) ?? []), kv]);
    }
    for (const pv of await DpmsSettingsVersion.find({ tenant: tenant(), status: { $in: ["published", "retired"] }, publishedAt: { $ne: null, $lte: k } }).select("scope effectiveFrom effectiveTo retiredAt").lean()) {
      const key = String(pv.scope);
      const ends = [pv.effectiveFrom, pv.retiredAt && pv.retiredAt <= k ? pv.effectiveTo : null].filter((d): d is Date => !!d);
      this.policyStarts.set(key, [...(this.policyStarts.get(key) ?? []), ...ends]);
    }
    return this;
  }

  /**
   * A version's end as DPMS knew it at `knownAt`: an end set later (by a retirement or a successor published after
   * knownAt) wasn't known then, so the version still applied as far as DPMS knew.
   */
  private endOf(v: IDpmsTemplateVersion, all: IDpmsTemplateVersion[]) {
    if (!v.effectiveTo || !this.asOf) return v.effectiveTo;
    const byRetire = !!v.retiredAt && v.retiredAt <= this.knownAt;
    const bySuccessor = all.some((n) => n !== v && n.effectiveFrom?.getTime() === v.effectiveTo!.getTime());
    return byRetire || bySuccessor ? v.effectiveTo : null;
  }
  /** The template version in force at an instant, as known at `knownAt`. */
  templateAt(code: string, at: Date) {
    const t = at.getTime();
    const vs = this.templateVersions.get(code) ?? [];
    return vs.find((v) => {
      if (!v.effectiveFrom || v.effectiveFrom.getTime() > t) return false;
      const end = this.endOf(v, vs);
      return !end || end.getTime() > t;
    }) ?? null;
  }
  templateBounds(code: string) { const vs = this.templateVersions.get(code) ?? []; return vs.flatMap((v) => [v.effectiveFrom, this.endOf(v, vs)]).filter((d): d is Date => !!d); }
  kpi(versionId: string) { return this.kpis.get(versionId) ?? null; }
  /** A KPI version's end as known at knownAt: a retirement or a successor DPMS didn't know of yet doesn't end it. */
  private kpiEnd(v: IDpmsKpiVersion, all: IDpmsKpiVersion[]) {
    if (!v.effectiveTo || !this.asOf) return v.effectiveTo;
    const byRetire = !!v.retiredAt && v.retiredAt <= this.knownAt;
    const bySuccessor = all.some((n) => n !== v && n.effectiveFrom?.getTime() === v.effectiveTo!.getTime());
    return byRetire || bySuccessor ? v.effectiveTo : null;
  }
  /** The version of a KPI in force at an instant, as known at knownAt. */
  kpiAt(code: string, at: Date) {
    const t = at.getTime(), vs = this.kpiVersions.get(code) ?? [];
    return [...vs].reverse().find((v) => { if (!v.effectiveFrom || v.effectiveFrom.getTime() > t) return false; const e = this.kpiEnd(v, vs); return !e || e.getTime() > t; }) ?? null;
  }
  /** Where the KPIs of these templates change version. */
  kpiBounds(templateCodes: string[]) {
    const codes = new Set(templateCodes.flatMap((c) => (this.templateVersions.get(c) ?? []).flatMap((v) => v.items.map((i) => i.kpi))));
    return [...codes].flatMap((c) => { const vs = this.kpiVersions.get(c) ?? []; return vs.flatMap((v) => [v.effectiveFrom, this.kpiEnd(v, vs)]); }).filter((d): d is Date => !!d);
  }
  /** Where the policy that applies to a company (its own or the group's) changes version. */
  policyBounds(company: string | null) {
    const group = [...this.org.unitsOfType("GROUP")];
    return [...group, ...(company ? [company] : [])].flatMap((u) => this.policyStarts.get(u) ?? []);
  }
  policy(company: string | null, at: Date) {
    const key = `${company ?? "G"}|${at.getTime()}`;
    if (!this.policies.has(key)) this.policies.set(key, resolveFor(company ? this.org.unit(company) : null, at));
    return this.policies.get(key)!;
  }
}

/* ── Shapes ───────────────────────────────────────────────────────────────── */

export interface OrgSlice { company: string; department: string | null; designation: string | null; designationCode: string | null; team: string | null; teamDerived: boolean; hrmsIds: string[] }
interface Layered<T> { template: T; inherited: T | null; override: T | null; final: T | null; source: string; overrideIds: string[] }
export interface PlanItem {
  kpi: string; kpiVersionId: string;
  /** The version the template was published against; differs from kpiVersionId when a later version is in force. */
  pinnedVersionId: string;
  name: string; category: string; order: number; mandatory: boolean; maxPoints: string;
  weight: Layered<string>; target: Layered<unknown> & { kpiDefault: unknown; problems: string[] };
}
export interface ResolvedTemplatePlan {
  role: "PRIMARY" | "ADDITIONAL"; ruleVersionId: string; level: string; allocationPercent: string;
  templateCode: string; templateVersionId: string | null; templateName: string;
  categories: { key: string; name: string; weight: Layered<string> }[];
  items: PlanItem[];
  state: PlanState; reasons: string[];
}
export interface Segment {
  from: string; to: string; days: number; share: string | null; belowMinimumDays: boolean;
  org: OrgSlice | null; policyKey: string | null;
  candidates: { level: string; ruleVersionId: string; templateCode: string; depth?: number }[];
  shadowed: { level: string; ruleVersionId: string; templateCode: string }[];
  plans: ResolvedTemplatePlan[];
  state: PlanState; reasons: string[];
}
export interface ResolvedPlan {
  subjectType: "EMPLOYEE" | "UNIT"; subject: string; subjectLabel: string; employeeCode?: string;
  company: string | null; department: string | null;
  period: Period; knownAt: string;
  lifecycle: { joiningDate: string | null; employmentStatus: string | null; coverageFrom: string | null; flags: string[] };
  segments: Segment[];
  state: PlanState; reasons: string[];
  references: { templateVersions: string[]; kpiVersions: string[]; policies: string[]; assignmentRules: string[]; overrides: string[]; orgAssignments: string[]; period: Period };
  hash: string;
}

/* ── Helpers ──────────────────────────────────────────────────────────────── */

const covering = <T extends { validFrom: Date; validTo: Date | null }>(xs: T[], from: Date, to: Date) =>
  xs.filter((x) => x.validFrom <= from && (!x.validTo || x.validTo >= to));
function split(from: Date, to: Date, bounds: (Date | null | undefined)[]) {
  const pts = [...new Set([from.getTime(), to.getTime(), ...bounds.filter((b): b is Date => !!b).map((b) => b.getTime()).filter((t) => t > from.getTime() && t < to.getTime())])].sort((a, b) => a - b);
  const out: [Date, Date][] = [];
  for (let i = 0; i + 1 < pts.length; i++) out.push([new Date(pts[i]), new Date(pts[i + 1])]);
  return out;
}
const days = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 86_400_000);
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v instanceof Date) return v.toISOString();
  if (v && typeof v === "object" && !(v instanceof mongoose.Types.ObjectId)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]));
  return v instanceof mongoose.Types.ObjectId ? String(v) : v;
}
export const planHash = (p: Omit<ResolvedPlan, "hash" | "knownAt">) => createHash("sha256").update(JSON.stringify(canonical({ ...p, knownAt: undefined }))).digest("hex");

/** Which rule layer a rule is for this slice, if it matches; DEPARTMENT rules carry their depth (0 = the person's own). */
function matchRule(ctx: PlanContext, r: IDpmsPlanAssignment, o: OrgSlice, at: Date, employee: string | null): { level: string; depth?: number } | null {
  const id = r.target ? String(r.target) : null;
  switch (r.targetType) {
    case "EMPLOYEE": return employee && id === employee ? { level: "EMPLOYEE" } : null;
    case "TEAM": return o.team && !o.teamDerived && id === o.team ? { level: "TEAM" } : null;
    case "DESIGNATION": return o.designation && id === o.designation && (!r.company || String(r.company) === o.company) ? { level: "DESIGNATION" } : null;
    case "DEPARTMENT": {
      if (!o.department) return null;
      const depth = ctx.org.chain(o.department, at).indexOf(id ?? "");
      return depth >= 0 ? { level: "DEPARTMENT", depth } : null;
    }
    case "COMPANY": return id === o.company ? { level: "COMPANY" } : null;
    case "GROUP": return { level: "GROUP" };
    default: return null; // CADRE: no cadre master (DEP-04)
  }
}
/** Which override layer an override is for this slice; DEPARTMENT ones carry their depth. */
function matchOverride(ctx: PlanContext, v: IDpmsPlanOverride, o: OrgSlice, at: Date, subject: string): { layer: string; depth: number } | null {
  const id = String(v.target);
  switch (v.layer) {
    case "EMPLOYEE": return id === subject ? { layer: "EMPLOYEE", depth: 0 } : null;
    case "TEAM": return o.team && !o.teamDerived && id === o.team ? { layer: "TEAM", depth: 0 } : null;
    case "DEPARTMENT": { if (!o.department) return null; const d = ctx.org.chain(o.department, at).indexOf(id); return d >= 0 ? { layer: "DEPARTMENT", depth: d } : null; }
    case "COMPANY": return id === o.company ? { layer: "COMPANY", depth: 0 } : null;
    default: return null;
  }
}

/** Overrides applying to a template in a segment, by layer, the deepest department only; more than one at a layer is ambiguous. */
function overridesFor(ctx: PlanContext, o: OrgSlice, from: Date, to: Date, subject: string, templateCode: string, kind: "TARGET" | "WEIGHT", kpi?: string) {
  const byLayer = new Map<string, { v: IDpmsPlanOverride; depth: number }[]>();
  for (const v of ctx.overrides) {
    if (v.templateCode !== templateCode || v.kind !== kind || (kpi && v.kpi !== kpi)) continue;
    if (!(v.validFrom <= from && v.validTo >= to)) continue;
    const m = matchOverride(ctx, v, o, from, subject);
    if (m) byLayer.set(m.layer, [...(byLayer.get(m.layer) ?? []), { v, depth: m.depth }]);
  }
  const out = new Map<string, IDpmsPlanOverride[]>();
  for (const [layer, xs] of byLayer) {
    const d = Math.min(...xs.map((x) => x.depth));
    out.set(layer, xs.filter((x) => x.depth === d).map((x) => x.v));
  }
  return out;
}
function layered<T>(template: T, layers: Map<string, IDpmsPlanOverride[]>, pick: (v: IDpmsPlanOverride) => T, label: string, reasons: string[]): Layered<T> & { ambiguous: boolean } {
  let inherited: T | null = null, override: T | null = null, source = "TEMPLATE";
  const ids: string[] = [];
  let ambiguous = false;
  for (const layer of OVERRIDE_ORDER) {
    const xs = layers.get(layer) ?? [];
    if (!xs.length) continue;
    if (xs.length > 1) { ambiguous = true; reasons.push(`${label}: ${xs.length} overrides at ${layer.toLowerCase()} level (${xs.map((x) => x.versionId).join(", ")}) are ambiguous`); ids.push(...xs.map((x) => x.versionId)); continue; }
    const val = pick(xs[0]);
    if (layer === "EMPLOYEE") override = val; else inherited = val;
    source = `OVERRIDE_${layer}`;
    ids.push(xs[0].versionId);
  }
  return { template, inherited, override, final: ambiguous ? null : override ?? inherited ?? template, source, overrideIds: ids, ambiguous };
}

/** The plan for one template rule in one segment: KPI versions, weights and targets, layered. */
async function planFor(ctx: PlanContext, rule: IDpmsPlanAssignment, o: OrgSlice, from: Date, to: Date, subject: string, allocation: string): Promise<ResolvedTemplatePlan> {
  const reasons: string[] = [];
  const base = { role: rule.role, ruleVersionId: rule.versionId, level: rule.targetType, allocationPercent: allocation, templateCode: rule.templateCode, categories: [], items: [] };
  const tv = ctx.templateAt(rule.templateCode, from);
  if (!tv) return { ...base, templateVersionId: null, templateName: "", state: "BLOCKED", reasons: [`Template ${rule.templateCode} has no published version in force on ${ctx.day(from)}`] };
  const result: ResolvedTemplatePlan = { ...base, templateVersionId: tv.versionId, templateName: tv.name, state: "RESOLVED", reasons };
  // Who the template is for.
  if (tv.departments.length && !(o.department && ctx.org.chain(o.department, from).some((u) => tv.departments.some((d) => String(d) === u)))) {
    return { ...result, state: "EXCLUDED", reasons: [`${tv.versionId} is for named departments only, and this person's department isn't one of them`] };
  }
  if (tv.designations.length && !(o.designationCode && tv.designations.includes(o.designationCode))) {
    return { ...result, state: "EXCLUDED", reasons: [`${tv.versionId} is for designations ${tv.designations.join(", ")}; this person's is ${o.designationCode ?? "not recorded"}`] };
  }
  const policy = await ctx.policy(o.company, from);
  // Weights.
  const wLayers = overridesFor(ctx, o, from, to, subject, rule.templateCode, "WEIGHT");
  const wl = layered<{ categories: Record<string, string>; items: Record<string, string> }>(
    { categories: Object.fromEntries(tv.categories.map((c) => [c.key, c.weight])), items: Object.fromEntries(tv.items.map((i) => [i.kpi, i.weight])) },
    wLayers, (v) => ({ categories: Object.fromEntries(v.categoryWeights.map((c) => [c.key, c.weight])), items: Object.fromEntries(v.itemWeights.map((i) => [i.kpi, i.weight])) }), "Weights", reasons);
  const fw = wl.final;
  if (fw) {
    const sameShape = Object.keys(fw.categories).sort().join() === tv.categories.map((c) => c.key).sort().join() && Object.keys(fw.items).sort().join() === tv.items.map((i) => i.kpi).sort().join();
    if (!sameShape) { reasons.push(`The weight override ${wl.overrideIds.at(-1)} was made for a different structure than ${tv.versionId}`); result.state = "BLOCKED"; }
    else for (const p of weightProblems(tv.categories.map((c) => ({ key: c.key, weight: fw.categories[c.key] })), tv.items.map((i) => ({ kpi: i.kpi, category: i.category, weight: fw.items[i.kpi], mandatory: i.mandatory })), policy.config.weightage)) {
      reasons.push(`Weights after overrides: ${p.message}`); result.state = "BLOCKED";
    }
  } else result.state = "BLOCKED";
  const pick = (l: typeof wl, f: (x: { categories: Record<string, string>; items: Record<string, string> }) => string): Layered<string> => ({
    template: f(l.template), inherited: l.inherited ? f(l.inherited) : null, override: l.override ? f(l.override) : null, final: l.final ? f(l.final) : null, source: l.source, overrideIds: l.overrideIds,
  });
  result.categories = [...tv.categories].sort((a, b) => a.order - b.order).map((c) => ({ key: c.key, name: c.name, weight: pick(wl, (x) => x.categories[c.key]) }));
  // KPIs: the exact versions the template pinned; targets layered.
  for (const i of [...tv.items].sort((a, b) => a.order - b.order)) {
    const pin = tv.kpiPins.find((p) => p.kpi === i.kpi);
    const pinned = pin ? ctx.kpi(pin.versionId) : null;
    if (!pinned) { reasons.push(`${i.kpi}: the KPI version pinned by ${tv.versionId} wasn't found`); result.state = "BLOCKED"; continue; }
    // The plan splits where the KPI changes version (A2); each segment uses the version in force in it.
    const inForce = ctx.kpiAt(i.kpi, from);
    const k = inForce ?? pinned;
    if (!inForce) { reasons.push(`${i.kpi}: no version is in force on ${ctx.day(from)}`); result.state = "BLOCKED"; }
    else if (inForce.versionId !== pinned.versionId) {
      reasons.push(`${i.kpi}: ${inForce.versionId} is in force from ${ctx.day(inForce.effectiveFrom)}, but ${tv.versionId} was approved against ${pinned.versionId}. Provisional until the template is published again against it.`);
      if (result.state === "RESOLVED") result.state = "PROVISIONAL";
    }
    const tReasons: string[] = [];
    const tl = layered<unknown>(i.target ?? k.target, overridesFor(ctx, o, from, to, subject, rule.templateCode, "TARGET", i.kpi), (v) => v.targetConfig, `${i.kpi} target`, tReasons);
    const problems = tl.final ? targetProblems(tl.final, k.direction).map((p) => p.message) : [];
    if (tl.ambiguous || problems.length) { result.state = "BLOCKED"; reasons.push(...tReasons, ...problems.map((p) => `${i.kpi} target: ${p}`)); }
    const { ambiguous: _a, ...target } = tl;
    result.items.push({
      kpi: i.kpi, kpiVersionId: k.versionId, pinnedVersionId: pinned.versionId, name: k.name, category: i.category, order: i.order, mandatory: i.mandatory, maxPoints: i.maxPoints,
      weight: pick(wl, (x) => x.items[i.kpi]), target: { ...target, kpiDefault: k.target, problems },
    });
  }
  if (wl.ambiguous) result.state = "BLOCKED";
  return result;
}

/* ── People ───────────────────────────────────────────────────────────────── */

export async function resolveEmployee(ctx: PlanContext, emp: IDpmsEmployee): Promise<ResolvedPlan> {
  const subject = String(emp._id);
  const reasons: string[] = [];
  const flags: string[] = [];
  const hrms = ctx.hrms.get(subject) ?? [];
  const base = {
    subjectType: "EMPLOYEE" as const, subject, subjectLabel: emp.name, employeeCode: emp.employeeCode,
    company: hrms.at(-1) ? String(hrms.at(-1)!.company) : String(emp.company), department: hrms.at(-1)?.department ? String(hrms.at(-1)!.department) : null,
    period: ctx.period, knownAt: ctx.knownAt.toISOString(),
    lifecycle: { joiningDate: ctx.day(emp.joiningDate), employmentStatus: emp.employmentStatus ?? null, coverageFrom: ctx.day(emp.coverageFrom), flags },
  };
  const finish = (segments: Segment[], state: PlanState): ResolvedPlan => {
    const refs = {
      templateVersions: [...new Set(segments.flatMap((s) => s.plans.map((p) => p.templateVersionId).filter((x): x is string => !!x)))],
      kpiVersions: [...new Set(segments.flatMap((s) => s.plans.flatMap((p) => p.items.map((i) => i.kpiVersionId))))],
      policies: [...new Set(segments.map((s) => s.policyKey).filter((x): x is string => !!x))],
      assignmentRules: [...new Set(segments.flatMap((s) => s.plans.map((p) => p.ruleVersionId)))],
      overrides: [...new Set(segments.flatMap((s) => s.plans.flatMap((p) => [...p.categories.flatMap((c) => c.weight.overrideIds), ...p.items.flatMap((i) => i.target.overrideIds)])))],
      orgAssignments: [...new Set(segments.flatMap((s) => s.org?.hrmsIds ?? []))],
      period: ctx.period,
    };
    const p = { ...base, segments, state, reasons, references: refs };
    return { ...p, hash: planHash(p) };
  };
  // Who they were in the period, from HRMS; nothing is guessed.
  let start = ctx.from;
  if (emp.joiningDate) {
    if (emp.joiningDate >= ctx.to) { reasons.push(`Joins on ${ctx.day(emp.joiningDate)}, after the period`); return finish([], "NOT_IN_PERIOD"); }
    if (emp.joiningDate > ctx.from) { start = ctx.start(ctx.day(emp.joiningDate)!); flags.push(`JOINER: joined on ${ctx.day(emp.joiningDate)}, mid-period`); }
  } else flags.push("NO_JOINING_DATE: HRMS has no joining date");
  const status = (emp.employmentStatus ?? "").toLowerCase();
  if (emp.missingSince) { reasons.push(`HRMS no longer lists this person (since ${ctx.day(emp.missingSince)})`); return finish([], "BLOCKED"); }
  if (!ACTIVE_STATUSES.has(status) && !status.includes("notice")) {
    reasons.push(`Employment status is "${emp.employmentStatus}". HRMS gives no leaving date, so the periods they worked can't be told apart (DEP-05)`);
    return finish([], "BLOCKED");
  }
  if (status.includes("notice")) flags.push("NOTICE: serving notice; the leaving date isn't in HRMS (DEP-05)");
  let provisional = false;
  if (!emp.coverageFrom || emp.coverageFrom > start) { provisional = true; flags.push(`HISTORY_BEFORE_RECORDS: DPMS's organization history starts ${emp.coverageFrom ? `on ${ctx.day(emp.coverageFrom)}` : "nowhere"} (DEP-01, DEP-22)`); }
  const synced = (ctx.observed.get(emp.sourceId) ?? []).filter((d) => d > start && d < ctx.to);
  if (synced.length) { provisional = true; flags.push(`SYNC_DATED_CHANGE: an organization change on ${synced.map((d) => ctx.day(d)).join(", ")} is dated by the sync day, not the real day (DEP-01)`); }
  const concurrent = hrms.filter((a) => !a.primary);
  if (concurrent.length) flags.push("HRMS_MULTIPLE: HRMS shows more than one responsibility; only explicitly approved additional plans count");
  // Slices with one organization each, then segments by plan rules, overrides and template versions.
  const segments: Segment[] = [];
  const bounds: Date[] = [...hrms.flatMap((a) => [a.validFrom, a.validTo].filter((d): d is Date => !!d))];
  for (const [sFrom, sTo] of split(start, ctx.to, bounds)) {
    const at = covering(hrms.filter((a) => a.primary), sFrom, sTo);
    if (!at.length) {
      segments.push({ from: ctx.day(sFrom)!, to: ctx.lastDay(sTo), days: days(sFrom, sTo), share: null, belowMinimumDays: false, org: null, policyKey: null, candidates: [], shadowed: [], plans: [], state: "BLOCKED", reasons: ["No organization record in HRMS for these days: the plan can't be determined (DEP-22)"] });
      continue;
    }
    const a = at[at.length - 1];
    const o: OrgSlice = {
      company: String(a.company), department: a.department ? String(a.department) : null, designation: a.designation ? String(a.designation) : null,
      designationCode: a.designation ? ctx.designations.get(String(a.designation)) ?? null : null,
      team: a.team ? String(a.team) : null, teamDerived: ctx.org.derivedTeam(a.team ? String(a.team) : null), hrmsIds: at.map((x) => String(x._id)),
    };
    const relevant = ctx.rules.filter((r) => r.templateLevel === "EMPLOYEE" && matchRule(ctx, r, o, sFrom, subject));
    const inner = [
      ...relevant.flatMap((r) => [r.validFrom, r.validTo]), ...relevant.flatMap((r) => ctx.templateBounds(r.templateCode)),
      ...ctx.kpiBounds(relevant.map((r) => r.templateCode)), ...ctx.policyBounds(o.company),
      ...ctx.overrides.filter((v) => matchOverride(ctx, v, o, sFrom, subject)).flatMap((v) => [v.validFrom, v.validTo]),
    ];
    for (const [from, to] of split(sFrom, sTo, inner)) segments.push(await segmentFor(ctx, o, from, to, subject, relevant, provisional));
  }
  // Template period rules: a change inside the period that the template says to block on.
  if (segments.length > 1) {
    for (const s of segments) for (const p of s.plans) {
      const tv = p.templateVersionId ? ctx.templateAt(p.templateCode, ctx.start(s.from)) : null;
      if (tv && (tv.periodRules ?? DEFAULT_PERIOD_RULES).midPeriodChange === "BLOCK") { s.state = "BLOCKED"; s.reasons.push(`${tv.versionId} blocks a period with a change inside it: review it`); }
    }
  }
  const state = segments.length ? worst(segments.map((s) => s.state)) : "BLOCKED";
  if (!segments.length) reasons.push("No days of the period could be resolved");
  return finish(segments, state);
}

async function segmentFor(ctx: PlanContext, o: OrgSlice, from: Date, to: Date, subject: string, relevant: IDpmsPlanAssignment[], provisional: boolean): Promise<Segment> {
  const reasons: string[] = [];
  const total = days(ctx.from, ctx.to);
  const policy = await ctx.policy(o.company, from);
  const seg: Segment = { from: ctx.day(from)!, to: ctx.lastDay(to), days: days(from, to), share: null, belowMinimumDays: false, org: o, policyKey: policy.policyKey, candidates: [], shadowed: [], plans: [], state: "RESOLVED", reasons };
  if (o.teamDerived) reasons.push("The team is derived from HRMS names (DEP-02): team rules and overrides don't apply");
  const live = relevant.filter((r) => r.validFrom <= from && (!r.validTo || r.validTo >= to));
  // Primary: precedence, then depth for departments.
  const primary = live.filter((r) => r.role === "PRIMARY").map((r) => ({ r, m: matchRule(ctx, r, o, from, subject)! }));
  let winners: typeof primary = [];
  for (const level of PRECEDENCE) {
    const at = primary.filter((x) => x.m.level === level);
    if (!at.length) continue;
    const d = Math.min(...at.map((x) => x.m.depth ?? 0));
    winners = at.filter((x) => (x.m.depth ?? 0) === d);
    break;
  }
  seg.candidates = winners.map((x) => ({ level: x.m.level, ruleVersionId: x.r.versionId, templateCode: x.r.templateCode, depth: x.m.depth }));
  seg.shadowed = primary.filter((x) => !winners.includes(x)).map((x) => ({ level: x.m.level, ruleVersionId: x.r.versionId, templateCode: x.r.templateCode }));
  const additional = live.filter((r) => r.role === "ADDITIONAL" && r.targetType === "EMPLOYEE");
  const addShare = additional.reduce((s, r) => D.add(s, D.tryDec(r.allocationPercent) ?? D.ZERO), D.ZERO);
  const primaryShare = D.sub(D.HUNDRED, addShare);
  if (!winners.length) { seg.state = "UNASSIGNED"; reasons.push("No template is assigned for these days"); }
  else if (winners.length > 1) {
    seg.state = "CONFLICT";
    reasons.push(`${winners.length} rules at ${winners[0].m.level.toLowerCase()} level apply (${winners.map((x) => `${x.r.versionId}: ${x.r.templateCode}`).join("; ")}): they are never combined or picked between. Resolve the conflict.`);
  } else seg.plans.push(await planFor(ctx, winners[0].r, o, from, to, subject, D.str(primaryShare)));
  if (additional.length) {
    if (D.cmp(addShare, D.HUNDRED) >= 0) { seg.state = "BLOCKED"; reasons.push(`Additional responsibilities take ${D.str(addShare)}% of the assessment: the primary plan must keep some`); }
    for (const r of additional) seg.plans.push(await planFor(ctx, r, o, from, to, subject, r.allocationPercent ?? "0"));
    const seen = new Map<string, string>();
    for (const p of seg.plans) for (const i of p.items) {
      if (seen.has(i.kpi)) { seg.state = "BLOCKED"; reasons.push(`${i.kpi} is in two of this person's plans (${seen.get(i.kpi)} and ${p.templateCode}): that would count it twice`); }
      seen.set(i.kpi, p.templateCode);
    }
    // The same business result under different KPI codes (A4): two responsibilities reading one metric.
    const metricsOf = (p: ResolvedTemplatePlan) => new Map(p.items.flatMap((i) => (ctx.kpi(i.kpiVersionId)?.metricRefs ?? []).map((m) => [m.metric, i.kpi] as const)));
    const allowed = (r: string) => new Set(live.find((x) => x.versionId === r)?.sharedMetrics ?? []);
    for (let a = 0; a < seg.plans.length; a++) for (let b = a + 1; b < seg.plans.length; b++) {
      const pa = seg.plans[a], pb = seg.plans[b];
      const ma = metricsOf(pa), mb = metricsOf(pb);
      const ok = new Set([...allowed(pa.ruleVersionId), ...allowed(pb.ruleVersionId)]);
      for (const [metric, kpiA] of ma) {
        const kpiB = mb.get(metric);
        if (!kpiB) continue;
        if (ok.has(metric)) { reasons.push(`${metric} counts in ${pa.templateCode} (${kpiA}) and ${pb.templateCode} (${kpiB}): shared by approval with the additional responsibility`); continue; }
        seg.state = "BLOCKED";
        reasons.push(`${kpiA} (${pa.templateCode}) and ${kpiB} (${pb.templateCode}) both measure ${metric}: the same business result would be credited twice. Approve the sharing with the additional responsibility, or change a plan.`);
      }
    }
  }
  const tv = seg.plans[0]?.templateVersionId ? ctx.templateAt(seg.plans[0].templateCode, from) : null;
  const rules = tv?.periodRules ?? DEFAULT_PERIOD_RULES;
  if (rules.prorate === "BY_DAYS") seg.share = D.fixed(D.div(D.dec(String(seg.days)), D.dec(String(total))), 6);
  seg.belowMinimumDays = seg.days < rules.minDaysInPeriod;
  if (seg.belowMinimumDays) reasons.push(`${seg.days} day(s): fewer than the template's minimum of ${rules.minDaysInPeriod}`);
  const planStates = seg.plans.map((p) => p.state);
  for (const p of seg.plans) reasons.push(...p.reasons.map((r) => `${p.templateCode}: ${r}`));
  let state = worst([seg.state, ...planStates]);
  if (state === "RESOLVED" && provisional) {
    state = "PROVISIONAL";
    reasons.push((tv?.requirements ?? DEFAULT_REQUIREMENTS).allowProvisionalHistory ? "Organization history is provisional; the template allows provisional history" : "Organization history is provisional: confirm it before the period is official");
  }
  seg.state = state;
  return seg;
}

/* ── Units ────────────────────────────────────────────────────────────────── */

const UNIT_LEVEL: Record<string, string> = { GROUP: "GROUP", COMPANY: "COMPANY", DEPARTMENT: "DEPARTMENT", SUBDEPARTMENT: "DEPARTMENT", TEAM: "TEAM" };

/** A unit's own plan (team, department, company or group level templates): the unit's rule, else its nearest ancestor's, else the group's. */
export async function resolveUnit(ctx: PlanContext, unitId: string): Promise<ResolvedPlan> {
  const u = ctx.org.unit(unitId);
  const reasons: string[] = [];
  const level = u ? UNIT_LEVEL[u.type] : undefined;
  const company = u ? (u.type === "GROUP" ? null : ctx.org.companyOf(unitId, ctx.from)) : null;
  const base = {
    subjectType: "UNIT" as const, subject: unitId, subjectLabel: u?.name ?? "?", company, department: u && ["DEPARTMENT", "SUBDEPARTMENT"].includes(u.type) ? unitId : null,
    period: ctx.period, knownAt: ctx.knownAt.toISOString(), lifecycle: { joiningDate: null, employmentStatus: null, coverageFrom: null, flags: [] as string[] },
  };
  const finish = (segments: Segment[], state: PlanState): ResolvedPlan => {
    const refs = {
      templateVersions: [...new Set(segments.flatMap((s) => s.plans.map((p) => p.templateVersionId).filter((x): x is string => !!x)))],
      kpiVersions: [...new Set(segments.flatMap((s) => s.plans.flatMap((p) => p.items.map((i) => i.kpiVersionId))))],
      policies: [...new Set(segments.map((s) => s.policyKey).filter((x): x is string => !!x))],
      assignmentRules: [...new Set(segments.flatMap((s) => s.plans.map((p) => p.ruleVersionId)))],
      overrides: [...new Set(segments.flatMap((s) => s.plans.flatMap((p) => [...p.categories.flatMap((c) => c.weight.overrideIds), ...p.items.flatMap((i) => i.target.overrideIds)])))],
      orgAssignments: [], period: ctx.period,
    };
    const p = { ...base, segments, state, reasons, references: refs };
    return { ...p, hash: planHash(p) };
  };
  if (!u || !level) { reasons.push("Not an organization unit with plans"); return finish([], "BLOCKED"); }
  if (ctx.org.derivedTeam(unitId)) { reasons.push("This team is derived from HRMS names (DEP-02): it can't have a plan until it has a permanent ID"); return finish([], "BLOCKED"); }
  const chain = ctx.org.chain(unitId, ctx.from);
  const o: OrgSlice = { company: company ?? "", department: base.department, designation: null, designationCode: null, team: u.type === "TEAM" ? unitId : null, teamDerived: false, hrmsIds: [] };
  const rank = (r: IDpmsPlanAssignment) => (r.targetType === "GROUP" ? chain.length : chain.indexOf(String(r.target)));
  const relevant = ctx.rules.filter((r) => r.templateLevel === level && r.role === "PRIMARY" && rank(r) >= 0);
  const segments: Segment[] = [];
  const unitBounds = [
    ...relevant.flatMap((r) => [r.validFrom, r.validTo]), ...relevant.flatMap((r) => ctx.templateBounds(r.templateCode)),
    ...ctx.kpiBounds(relevant.map((r) => r.templateCode)), ...ctx.policyBounds(company),
    ...ctx.overrides.filter((v) => matchOverride(ctx, v, o, ctx.from, unitId)).flatMap((v) => [v.validFrom, v.validTo]),
  ];
  for (const [from, to] of split(ctx.from, ctx.to, unitBounds)) {
    const live = relevant.filter((r) => r.validFrom <= from && (!r.validTo || r.validTo >= to));
    const best = live.length ? Math.min(...live.map(rank)) : -1;
    const winners = live.filter((r) => rank(r) === best);
    const policy = await ctx.policy(company, from);
    const seg: Segment = { from: ctx.day(from)!, to: ctx.lastDay(to), days: days(from, to), share: null, belowMinimumDays: false, org: o, policyKey: policy.policyKey, candidates: winners.map((r) => ({ level: r.targetType, ruleVersionId: r.versionId, templateCode: r.templateCode })), shadowed: live.filter((r) => !winners.includes(r)).map((r) => ({ level: r.targetType, ruleVersionId: r.versionId, templateCode: r.templateCode })), plans: [], state: "RESOLVED", reasons: [] };
    if (!winners.length) { seg.state = "UNASSIGNED"; seg.reasons.push(`No ${level.toLowerCase()}-level template is assigned`); }
    else if (winners.length > 1) { seg.state = "CONFLICT"; seg.reasons.push(`${winners.length} rules apply at the same level (${winners.map((r) => r.versionId).join(", ")})`); }
    else {
      const p = await planFor(ctx, winners[0], o, from, to, unitId, "100");
      seg.plans.push(p);
      seg.state = p.state;
      seg.reasons.push(...p.reasons);
    }
    segments.push(seg);
  }
  return finish(segments, worst(segments.map((s) => s.state)));
}

/* ── Many people at once ──────────────────────────────────────────────────── */

/** Resolves every person in a list for a period with one shared context: the coverage and bulk-preview path. */
export async function resolveMany(period: Period, employeeIds: string[], opts: { knownAt?: Date | null; extra?: ExtraRecords; orgSnapshot?: OrgSnapshotData | null } = {}) {
  const ctx = await new PlanContext(period, { knownAt: opts.knownAt, orgSnapshot: opts.orgSnapshot }).load(employeeIds, opts.extra);
  const wanted = new Set(employeeIds);
  const emps = opts.orgSnapshot ? opts.orgSnapshot.employees.filter((e) => wanted.has(String(e._id))) : await DpmsEmployee.find({ tenant: tenant(), _id: { $in: employeeIds.map(oidOf) } }).lean();
  const out: ResolvedPlan[] = [];
  for (const e of emps) out.push(await resolveEmployee(ctx, e));
  return out;
}
