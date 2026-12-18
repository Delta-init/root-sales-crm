import mongoose, { type Types } from "mongoose";
import { env } from "../../../config/env.js";
import { DpmsOrgUnit, DpmsOrgLink, type IDpmsOrgUnit } from "../../../models/dpms/orgModels.js";
import { DpmsEmployee, DpmsAssignment } from "../../../models/dpms/peopleModels.js";
import { DpmsSubject, DpmsSettingsVersion, type IDpmsSettingsVersion } from "../../../models/dpms/configModels.js";
import { DpmsAudit } from "../../../models/dpms/syncModels.js";
import { DEFAULT_POLICY, SYSTEM_CURRENCY, SYSTEM_TIME_ZONE, clone, emptyOverride } from "./defaults.js";
import { applyOverride, overrideProblems, policyProblems } from "./validation.js";
import { composite, grade, type WeightedItem } from "./scoring.js";
import { assessmentPeriods, localDate, localMidnight, parseDay, periodAt } from "./periods.js";
import { ACTIVE_SCOPE_TYPES, PERIOD_TYPES, type PeriodType, type PolicyConfig, type PolicyOverride, type Problem, type ScopeType } from "./types.js";

/**
 * Policy versions and their resolution (Task 02, 2026-12-17).
 *
 * Version management: drafts are made, edited and published here, published versions closed off or retired here,
 * and every one of those acts goes to the DPMS audit trail.
 *
 * Resolution: which policy applies to an assessment entity (a company, department, team or person) on a day.
 * The group's version in force that day, with the company's override in force that day on top, and for time zone
 * and currency, the company's own HRMS record where neither version sets them. Every resolved field says where
 * it came from.
 */

const tenant = () => env.DPMS_TENANT;
const httpError = (message: string, statusCode: number, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), { statusCode, ...extra });

export interface Actor { id: Types.ObjectId | null; email: string }

/* ── Scopes ───────────────────────────────────────────────────────────────── */

async function groupUnit(): Promise<IDpmsOrgUnit> {
  const g = await DpmsOrgUnit.findOne({ tenant: tenant(), type: "GROUP" }).lean();
  if (!g) throw httpError("DPMS has no Group yet. Run the DPMS migration.", 409);
  return g;
}

/** The scope a version belongs to, checked: GROUP is the Group; COMPANY is a company DPMS has from HRMS. */
async function scopeUnit(scopeType: ScopeType, scopeId?: string | null): Promise<IDpmsOrgUnit> {
  if (!ACTIVE_SCOPE_TYPES.includes(scopeType)) throw httpError(`${scopeType} policies come in a later task`, 422);
  if (scopeType === "GROUP") return groupUnit();
  if (!scopeId || !mongoose.isValidObjectId(scopeId)) throw httpError("Pick a company", 422);
  const u = await DpmsOrgUnit.findOne({ _id: scopeId, tenant: tenant(), type: "COMPANY" }).lean();
  if (!u) throw httpError("No such company", 404);
  return u;
}

const scopeCode = (u: IDpmsOrgUnit) => (u.type === "GROUP" ? "GROUP" : (u.code || u.sourceId).toUpperCase().replace(/[^A-Z0-9]+/g, "-"));

/* ── Which version is in force ────────────────────────────────────────────── */

/** The version of a scope in force at an instant: published or retired, started, not ended. The latest start wins. */
async function inForce(scope: Types.ObjectId, at: Date) {
  return DpmsSettingsVersion.findOne({
    tenant: tenant(), scope, live: true, effectiveFrom: { $lte: at },
    $or: [{ effectiveTo: null }, { effectiveTo: { $gt: at } }],
  }).sort({ effectiveFrom: -1 }).lean();
}

/** The company of an assessment entity on a day, or null for the Group. */
async function companyOfEntity(entityId: string, at: Date): Promise<{ company: IDpmsOrgUnit | null; label: string; kind: string }> {
  if (!mongoose.isValidObjectId(entityId)) throw httpError("entity is not a valid id", 400);
  const id = new mongoose.Types.ObjectId(entityId);
  const subject = await DpmsSubject.findOne({ _id: id, tenant: tenant() }).lean();
  const refId = subject ? subject.ref : id;

  const unit = await DpmsOrgUnit.findOne({ _id: refId, tenant: tenant() }).lean();
  if (unit) {
    if (unit.type === "GROUP") return { company: null, label: unit.name, kind: "GROUP" };
    if (unit.type === "COMPANY") return { company: unit, label: unit.name, kind: "COMPANY" };
    // Up the structure as it was that day; before DPMS recorded it, where it was first recorded.
    let cur: Types.ObjectId | null = unit._id;
    for (let i = 0; cur && i < 10; i++) {
      const links: { parent: Types.ObjectId; validFrom: Date; validTo: Date | null }[] = await DpmsOrgLink.find({ tenant: tenant(), child: cur, primary: true }).sort({ validFrom: 1 }).lean();
      const link = links.find((l) => l.validFrom <= at && (l.validTo === null || l.validTo > at)) ?? (links[0] && at < links[0].validFrom ? links[0] : null);
      if (!link) break;
      const parent: IDpmsOrgUnit | null = await DpmsOrgUnit.findById(link.parent).lean();
      if (parent?.type === "COMPANY") return { company: parent, label: unit.name, kind: unit.type };
      cur = parent?._id ?? null;
    }
    throw httpError(`${unit.name} isn't under a company on that day`, 404);
  }
  const emp = await DpmsEmployee.findOne({ _id: refId, tenant: tenant() }).lean();
  if (emp) {
    const a = await DpmsAssignment.findOne({
      tenant: tenant(), employee: emp._id, supersededAt: null, validFrom: { $lte: at },
      $or: [{ validTo: null }, { validTo: { $gt: at } }],
    }).lean();
    const company = await DpmsOrgUnit.findById(a?.company ?? emp.company).lean();
    return { company, label: emp.name, kind: "EMPLOYEE" };
  }
  throw httpError("No such company, unit, person or assessment subject", 404);
}

export type Source = "COMPANY" | "GROUP" | "HRMS_COMPANY" | "SYSTEM_DEFAULT";

export interface Resolved {
  at: string;
  entity: { id: string; label: string; kind: string } | null;
  company: { id: string; name: string } | null;
  /** The versions the answer came from: what a scorecard will cite. */
  versions: { group: string | null; company: string | null };
  /** True when the group has no version in force that day: the answer is the built-in defaults, for preview only. */
  unconfigured: boolean;
  /**
   * Every version the answer was built from, base first: what a scorecard stores to cite exactly the policy it was
   * assessed under, inherited and overridden alike. Retired versions are cited too, for the days they applied.
   */
  citation: { role: "BASE" | "OVERRIDE"; scopeType: string; scopeName: string; versionId: string; status: string; effectiveFrom: string | null; effectiveTo: string | null }[];
  /** The citation in one stable string, such as "GROUP-V1+BLR-V2", or "DEFAULTS" before anything is published. */
  policyKey: string;
  config: PolicyConfig;
  /** Per field ("scoring.maxScore", "grading.bands"): where its value came from. */
  sources: Record<string, { source: Source; versionId: string | null }>;
}

/** The policy for a company (or the Group, when null) at an instant, with where each value came from. */
export async function resolveFor(company: IDpmsOrgUnit | null, at: Date): Promise<Omit<Resolved, "entity" | "at">> {
  const group = await groupUnit();
  const gv = await inForce(group._id, at);
  const cv = company ? await inForce(company._id, at) : null;
  const base = gv ? (gv.config as PolicyConfig) : DEFAULT_POLICY;
  const override = (cv?.config as PolicyOverride | undefined) ?? null;
  const config = applyOverride(base, override);
  const sources: Resolved["sources"] = {};
  const gsrc = { source: (gv ? "GROUP" : "SYSTEM_DEFAULT") as Source, versionId: gv?.versionId ?? null };
  for (const section of ["general", "scoring", "weightage", "missingData"] as const) {
    for (const k of Object.keys(DEFAULT_POLICY[section])) {
      const set = override ? (override[section] as Record<string, unknown>)[k] : null;
      sources[`${section}.${k}`] = set !== null && set !== undefined ? { source: "COMPANY", versionId: cv!.versionId } : gsrc;
    }
  }
  sources["grading.bands"] = override?.grading?.bands ? { source: "COMPANY", versionId: cv!.versionId } : gsrc;
  // Time zone and currency: a version's own value, else the company's HRMS record, else the group's home.
  for (const [k, hrms, fallback] of [["timeZone", company?.timeZone, SYSTEM_TIME_ZONE], ["currency", company?.currency, SYSTEM_CURRENCY]] as const) {
    if (config.general[k] === null) {
      (config.general as Record<string, unknown>)[k] = hrms || fallback;
      sources[`general.${k}`] = { source: hrms ? "HRMS_COMPANY" : "SYSTEM_DEFAULT", versionId: null };
    }
  }
  const cite = (v: typeof gv, role: "BASE" | "OVERRIDE", scopeName: string) => v ? [{
    role, scopeType: v.scopeType, scopeName, versionId: v.versionId, status: v.status,
    effectiveFrom: v.effectiveFrom ? v.effectiveFrom.toISOString() : null, effectiveTo: v.effectiveTo ? v.effectiveTo.toISOString() : null,
  }] : [];
  const citation = [...cite(gv, "BASE", group.name), ...cite(cv, "OVERRIDE", company?.name ?? "")];
  return {
    company: company ? { id: String(company._id), name: company.name } : null,
    versions: { group: gv?.versionId ?? null, company: cv?.versionId ?? null },
    unconfigured: !gv,
    citation,
    policyKey: citation.length ? citation.map((c) => c.versionId).join("+") : "DEFAULTS",
    config,
    sources,
  };
}

/** GET /dpms/settings/resolve — the policy for an entity on a day. */
export async function resolve(entityId: string | null, at: Date): Promise<Resolved> {
  if (!entityId) {
    const r = await resolveFor(null, at);
    return { ...r, at: at.toISOString(), entity: null };
  }
  const e = await companyOfEntity(entityId, at);
  const r = await resolveFor(e.company, at);
  return { ...r, at: at.toISOString(), entity: { id: entityId, label: e.label, kind: e.kind } };
}

/* ── Audit ────────────────────────────────────────────────────────────────── */

const bandsText = (bands: unknown) =>
  Array.isArray(bands) ? (bands as { code: string; minScore: number; label: string }[]).map((b) => `${b.code} ${b.minScore}+ ${b.label}`).join(" · ") : null;

/** A config as "section.field" → value, with bands as one line, for before/after in the audit. */
function flat(c: PolicyConfig | PolicyOverride | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!c) return out;
  for (const section of ["general", "scoring", "weightage", "missingData"] as const) {
    for (const [k, v] of Object.entries((c as PolicyConfig)[section] ?? {})) out[`${section}.${k}`] = v;
  }
  out["grading.bands"] = bandsText((c as PolicyConfig).grading?.bands);
  return out;
}

function diff(before: PolicyConfig | PolicyOverride | null, after: PolicyConfig | PolicyOverride | null) {
  const a = flat(before), b = flat(after);
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  const changed = keys.filter((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null));
  return {
    before: Object.fromEntries(changed.map((k) => [k, a[k] ?? null])),
    after: Object.fromEntries(changed.map((k) => [k, b[k] ?? null])),
  };
}

async function audit(actor: Actor, action: string, v: IDpmsSettingsVersion, before: Record<string, unknown> | null, after: Record<string, unknown> | null, reason = "") {
  await DpmsAudit.create({
    tenant: tenant(), actor: actor.id, actorLabel: actor.email || "unknown", action,
    entityType: "settings_version", entityId: String(v._id), before, after, reason,
    correlationId: v.versionId, at: new Date(),
  });
}

/* ── Validation of a version ─────────────────────────────────────────────── */

/** The time zone a scope's dates are read in. */
async function scopeTimeZone(unit: IDpmsOrgUnit, config?: PolicyConfig | PolicyOverride | null): Promise<string> {
  const own = (config as PolicyConfig | undefined)?.general?.timeZone;
  if (own) return own;
  if (unit.type === "COMPANY") return (await resolveFor(unit, new Date())).config.general.timeZone ?? SYSTEM_TIME_ZONE;
  return SYSTEM_TIME_ZONE;
}

/** What is wrong with a version as it stands: for a company, also with the group's policy it would sit on. */
export async function versionProblems(v: Pick<IDpmsSettingsVersion, "scopeType" | "config" | "scope">, at = new Date()): Promise<Problem[]> {
  if (v.scopeType === "GROUP") return policyProblems(v.config as PolicyConfig);
  const own = overrideProblems(v.config as PolicyOverride);
  if (own.length) return own;
  const group = await groupUnit();
  const gv = (await inForce(group._id, at)) ?? (await DpmsSettingsVersion.findOne({ tenant: tenant(), scope: group._id, live: true }).sort({ effectiveFrom: -1 }).lean());
  if (!gv) return [{ field: "scope", message: "Publish the group's policy before a company's override" }];
  return policyProblems(applyOverride(gv.config as PolicyConfig, v.config as PolicyOverride));
}

function checkShape(scopeType: ScopeType, config: unknown): asserts config is PolicyConfig | PolicyOverride {
  const c = config as Record<string, unknown> | null;
  const sections = ["general", "scoring", "weightage", "missingData", "grading"];
  if (!c || typeof c !== "object" || sections.some((s) => typeof c[s] !== "object" || c[s] === null)) {
    throw httpError(`config needs ${sections.join(", ")}`, 422);
  }
  // Only known fields: a typo isn't quietly stored as a setting nobody reads.
  for (const s of sections.slice(0, 4)) {
    for (const k of Object.keys(c[s] as object)) {
      if (!(k in (DEFAULT_POLICY as unknown as Record<string, Record<string, unknown>>)[s])) throw httpError(`Unknown setting ${s}.${k}`, 422);
    }
  }
  const bands = (c.grading as { bands?: unknown }).bands;
  if (scopeType === "GROUP" && !Array.isArray(bands)) throw httpError("The group's policy needs grade bands", 422);
}

/* ── Drafts ───────────────────────────────────────────────────────────────── */

const ymd = (t: Date | null, tz: string) => (t ? new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(t) : null);

/** A version as the screens get it: its dates also as local days in the scope's own time zone, and a draft's problems. */
const view = async (v: IDpmsSettingsVersion, withProblems = true) => {
  const unit = await DpmsOrgUnit.findById(v.scope).lean();
  const tz = unit ? await scopeTimeZone(unit, v.config) : SYSTEM_TIME_ZONE;
  return {
    ...v,
    timeZone: tz,
    effectiveFromDay: ymd(v.effectiveFrom, tz),
    // The last day it applies on, since effectiveTo is the first moment it no longer does.
    effectiveToDay: v.effectiveTo ? ymd(new Date(v.effectiveTo.getTime() - 1), tz) : null,
    problems: withProblems && v.status === "draft" ? await versionProblems(v) : [],
  };
};

export async function listVersions(scopeType: ScopeType, scopeId?: string | null) {
  const unit = await scopeUnit(scopeType, scopeId);
  const items = await DpmsSettingsVersion.find({ tenant: tenant(), scope: unit._id }).sort({ version: -1 }).lean();
  const now = new Date();
  return {
    scope: { id: String(unit._id), type: scopeType, name: unit.name, code: scopeCode(unit) },
    items: await Promise.all(items.map(async (v) => ({
      ...(await view(v)),
      inForce: v.live && v.effectiveFrom! <= now && (v.effectiveTo === null || v.effectiveTo > now),
    }))),
  };
}

export async function getVersion(id: string) {
  if (!mongoose.isValidObjectId(id)) throw httpError("Version not found", 404);
  const v = await DpmsSettingsVersion.findOne({ _id: id, tenant: tenant() }).lean();
  if (!v) throw httpError("Version not found", 404);
  const unit = await DpmsOrgUnit.findById(v.scope).lean();
  const history = await DpmsAudit.find({ tenant: tenant(), entityType: "settings_version", entityId: String(v._id) }).sort({ at: -1 }).lean();
  return { ...(await view(v)), scopeName: unit?.name ?? "", history };
}

export async function createDraft(actor: Actor, input: { scopeType: ScopeType; scopeId?: string | null; from?: string | null }) {
  const unit = await scopeUnit(input.scopeType, input.scopeId);
  if (await DpmsSettingsVersion.exists({ tenant: tenant(), scope: unit._id, status: "draft" })) {
    throw httpError("This scope already has a draft. Edit or discard it first.", 409);
  }
  const source = input.from
    ? await DpmsSettingsVersion.findOne({ tenant: tenant(), scope: unit._id, versionId: input.from }).lean()
    : await DpmsSettingsVersion.findOne({ tenant: tenant(), scope: unit._id, live: true }).sort({ effectiveFrom: -1 }).lean();
  if (input.from && !source) throw httpError(`No version ${input.from} in this scope`, 404);
  const config = source ? clone(source.config) : input.scopeType === "GROUP" ? clone(DEFAULT_POLICY) : emptyOverride();
  // Numbers are never reused, not even a discarded draft's: the audit trail names versions by them.
  const last = await DpmsSettingsVersion.findOne({ tenant: tenant(), scope: unit._id }).sort({ version: -1 }).lean();
  const code = scopeCode(unit);
  const named = await DpmsAudit.find({ tenant: tenant(), entityType: "settings_version", correlationId: { $regex: `^${code}-V\\d+$` } }).select("correlationId").lean();
  const usedBefore = Math.max(0, ...named.map((a) => Number(a.correlationId.slice(code.length + 2)) || 0));
  const version = Math.max(last?.version ?? 0, usedBefore) + 1;
  const made = await DpmsSettingsVersion.create({
    tenant: tenant(), scopeType: input.scopeType, scope: unit._id, version,
    versionId: `${scopeCode(unit)}-V${version}`, status: "draft", revision: 1, config, live: false,
    basedOn: source?.versionId ?? null, createdBy: actor.id, createdByEmail: actor.email,
  });
  await audit(actor, "settings.draft_created", made.toObject(), null, { versionId: made.versionId, basedOn: made.basedOn ?? "the defaults" });
  return view(made.toObject());
}

export async function updateDraft(actor: Actor, id: string, input: { config: unknown; expectedRevision: number }) {
  const v = await DpmsSettingsVersion.findOne({ _id: id, tenant: tenant() });
  if (!v) throw httpError("Version not found", 404);
  if (v.status !== "draft") throw httpError("Only a draft can be edited. Create a new draft to change a published policy.", 409);
  if (v.revision !== input.expectedRevision) throw httpError("Somebody else saved this draft since you opened it. Reload it.", 409, { currentRevision: v.revision });
  checkShape(v.scopeType, input.config);
  const before = v.config;
  v.config = input.config;
  v.revision += 1;
  v.markModified("config");
  await v.save();
  const d = diff(before, v.config);
  if (Object.keys(d.after).length) await audit(actor, "settings.draft_updated", v.toObject(), d.before, d.after);
  return view(v.toObject());
}

export async function discardDraft(actor: Actor, id: string) {
  const v = await DpmsSettingsVersion.findOne({ _id: id, tenant: tenant() });
  if (!v) throw httpError("Version not found", 404);
  if (v.status !== "draft") throw httpError("Only a draft can be discarded. A published version is retired instead.", 409);
  // Straight to the collection, and only while it is still a draft: the model refuses every other delete.
  const gone = await DpmsSettingsVersion.collection.deleteOne({ _id: v._id, status: "draft" });
  if (!gone.deletedCount) throw httpError("This draft was published or discarded meanwhile", 409);
  await audit(actor, "settings.draft_discarded", v.toObject(), { versionId: v.versionId }, null);
  return { discarded: v.versionId };
}

/* ── Publishing and retiring ──────────────────────────────────────────────── */

export async function publish(actor: Actor, id: string, input: { effectiveFrom: string; effectiveTo?: string | null; reason: string; expectedRevision: number }) {
  const v = await DpmsSettingsVersion.findOne({ _id: id, tenant: tenant() });
  if (!v) throw httpError("Version not found", 404);
  if (v.status !== "draft") throw httpError("This version is already published", 409);
  if (v.revision !== input.expectedRevision) throw httpError("The draft changed since you opened it. Review it again before publishing.", 409, { currentRevision: v.revision });
  const reason = String(input.reason ?? "").trim();
  if (reason.length < 5) throw httpError("Say why this is being published (at least 5 characters)", 422);
  const unit = await DpmsOrgUnit.findById(v.scope).lean();
  if (!unit) throw httpError("The version's scope no longer exists", 409);

  const tz = await scopeTimeZone(unit, v.config);
  const fromDay = parseDay(String(input.effectiveFrom ?? ""));
  const from = new Date(localMidnight(fromDay, tz));
  let to: Date | null = null;
  if (input.effectiveTo) {
    if (v.scopeType === "GROUP") throw httpError("The group's policy has no end date: a later version replaces it", 422);
    to = new Date(localMidnight(parseDay(input.effectiveTo), tz));
    if (to <= from) throw httpError("The end date must be after the start date", 422);
  }

  const problems = await versionProblems(v.toObject(), from);
  if (problems.length) throw httpError("Fix the problems in this draft before publishing it", 422, { problems });

  const live = await DpmsSettingsVersion.find({ tenant: tenant(), scope: v.scope, live: true }).sort({ effectiveFrom: -1 }).lean();
  const clash = live.find((x) => x.effectiveFrom! >= from);
  if (clash) {
    throw httpError(`${clash.versionId} already starts on or after that day. Versions can't overlap or be inserted before a later one.`, 409, { conflict: clash.versionId });
  }
  // History stays as it was used: once a scope has a version, a new one can't start in the past.
  const today = localDate(Date.now(), tz);
  const todayStart = localMidnight(today, tz);
  if (live.length && from.getTime() < todayStart) {
    throw httpError("A new version can't start before today: earlier days already have the policy they were assessed under", 409);
  }

  const previous = live.find((x) => x.effectiveTo === null || x.effectiveTo > from) ?? null;
  v.status = "published";
  v.live = true;
  v.effectiveFrom = from;
  v.effectiveTo = to;
  v.publishedBy = actor.id;
  v.publishedByEmail = actor.email;
  v.publishedAt = new Date();
  v.changeReason = reason;
  try {
    await v.save();
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw httpError("Another version of this scope starts that day", 409);
    throw err;
  }
  if (previous) {
    const p = await DpmsSettingsVersion.findById(previous._id);
    if (p) {
      p.effectiveTo = from;
      await p.save();
      await audit(actor, "settings.version_closed", p.toObject(), { effectiveTo: previous.effectiveTo ? previous.effectiveTo.toISOString() : null }, { effectiveTo: from.toISOString(), closedBy: v.versionId });
    }
  }
  const d = diff(previous ? (previous.config as PolicyConfig) : null, v.config as PolicyConfig);
  await audit(actor, "settings.published", v.toObject(),
    { ...d.before, previousVersion: previous?.versionId ?? null },
    { ...d.after, effectiveFrom: `${input.effectiveFrom} (${tz})`, effectiveTo: input.effectiveTo ? `until ${input.effectiveTo} (${tz})` : null }, reason);
  return view(v.toObject(), false);
}

export async function retire(actor: Actor, id: string, input: { reason: string }) {
  const v = await DpmsSettingsVersion.findOne({ _id: id, tenant: tenant() });
  if (!v) throw httpError("Version not found", 404);
  if (v.status !== "published") throw httpError(v.status === "draft" ? "A draft is discarded, not retired" : "This version is already retired", 409);
  const reason = String(input.reason ?? "").trim();
  if (reason.length < 5) throw httpError("Say why this is being retired (at least 5 characters)", 422);
  const now = new Date();
  const started = v.effectiveFrom! <= now;
  if (v.scopeType === "GROUP" && started) {
    throw httpError("The group's policy in force can't be retired, or nothing would apply. Publish a new version instead.", 409);
  }
  const before = { status: v.status, effectiveTo: v.effectiveTo ? v.effectiveTo.toISOString() : null };
  const originalTo = v.effectiveTo;
  v.status = "retired";
  // Never started: it never applied, and stops counting as a live version, so it blocks no later start.
  // Started (a company's): it applied until now, and stays on record for those days.
  v.effectiveTo = started ? (v.effectiveTo && v.effectiveTo < now ? v.effectiveTo : now) : v.effectiveFrom;
  if (!started) v.live = false;
  v.retiredBy = actor.id;
  v.retiredByEmail = actor.email;
  v.retiredAt = now;
  v.retireReason = reason;
  await v.save();
  // A version that never started had closed the one before it: that one runs on again, as it did.
  if (!started) {
    const prev = await DpmsSettingsVersion.findOne({ tenant: tenant(), scope: v.scope, live: true, status: "published", effectiveTo: v.effectiveFrom });
    if (prev) {
      prev.effectiveTo = originalTo;
      await prev.save();
      await audit(actor, "settings.version_reopened", prev.toObject(), { effectiveTo: v.effectiveFrom!.toISOString() }, { effectiveTo: originalTo ? originalTo.toISOString() : null, because: `${v.versionId} was retired` });
    }
  }
  await audit(actor, "settings.retired", v.toObject(), before, { status: "retired", effectiveTo: v.effectiveTo!.toISOString() }, reason);
  return view(v.toObject(), false);
}

/* ── Preview and periods ──────────────────────────────────────────────────── */

/** The full policy a version would apply: the group's own, or a company's override on the group's. */
async function configOfVersion(v: IDpmsSettingsVersion): Promise<{ config: PolicyConfig; problems: Problem[] }> {
  const problems = await versionProblems(v);
  if (v.scopeType === "GROUP") return { config: v.config as PolicyConfig, problems };
  const unit = await DpmsOrgUnit.findById(v.scope).lean();
  const at = v.effectiveFrom ?? new Date();
  const base = await resolveFor(unit, at);
  const groupConfig = base.versions.group
    ? ((await DpmsSettingsVersion.findOne({ tenant: tenant(), versionId: base.versions.group }).lean())!.config as PolicyConfig)
    : DEFAULT_POLICY;
  return { config: applyOverride(groupConfig, v.config as PolicyOverride), problems };
}

/** One KPI of a preview: its weight and its value; "NA" in the request is the not-applicable marker. */
export interface PreviewItem { id: string; weight: number; value: unknown }

/** POST /dpms/settings/preview — scores and KPI sets through a version (draft included), the backend's own engine. */
export async function preview(input: { versionId?: string; scores?: unknown[]; items?: WeightedItem[] }) {
  if (!input.versionId || !mongoose.isValidObjectId(input.versionId)) throw httpError("Pick a version to preview", 400);
  const v = await DpmsSettingsVersion.findOne({ _id: input.versionId, tenant: tenant() }).lean();
  if (!v) throw httpError("Version not found", 404);
  const { config, problems } = await configOfVersion(v);
  if (problems.length) throw httpError("This version has problems, so it can't grade anything yet", 422, { problems });
  const scores = (input.scores ?? []).slice(0, 200).map((raw) => {
    const x = typeof raw === "number" ? raw : Number(raw);
    try {
      return { ok: true as const, ...grade(x, config) };
    } catch (e) {
      return { ok: false as const, input: raw, error: (e as Error).message };
    }
  });
  let set: unknown = null;
  if (input.items?.length) {
    try {
      set = { ok: true, ...composite(input.items.slice(0, 100), config) };
    } catch (e) {
      set = { ok: false, error: (e as Error).message, problems: (e as { problems?: Problem[] }).problems ?? [] };
    }
  }
  return { versionId: v.versionId, config, scores, set };
}

/** GET /dpms/settings/periods — the periods of an entity's policy around a day. */
export async function periods(input: { entity?: string | null; date?: string; type?: string; from?: string; to?: string }) {
  const tzProbe = input.date ? parseDay(input.date) : null;
  const at = tzProbe ? new Date(Date.UTC(tzProbe.y, tzProbe.m - 1, tzProbe.d, 12)) : new Date();
  const r = await resolve(input.entity || null, at);
  const ctx = { timeZone: r.config.general.timeZone!, financialYearStart: r.config.general.financialYearStart, weekStartsOn: r.config.general.weekStartsOn };
  // The day asked for, in the entity's own time zone.
  const day = tzProbe ? new Date(localMidnight(tzProbe, ctx.timeZone) + 12 * 3_600_000) : new Date();
  const type = (input.type || r.config.general.assessmentFrequency) as PeriodType;
  if (!(PERIOD_TYPES as readonly string[]).includes(type)) throw httpError("Unknown period type", 400);
  const asked = periodAt(type, day, ctx, input.from && input.to ? { from: input.from, to: input.to } : undefined);
  return {
    context: ctx,
    policy: r.versions,
    asked,
    assessment: assessmentPeriods(r.config.general.assessmentFrequency, day, ctx),
    calculationFrequency: r.config.general.calculationFrequency,
  };
}
