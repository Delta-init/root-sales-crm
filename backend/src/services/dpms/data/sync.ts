/**
 * DPMS Task 04A: collection. Every source, whatever its adapter, goes through the same steps:
 *
 *  1. A batch is opened. One per source at a time: a unique index refuses a second (concurrency protection).
 *  2. Records arrive: paged from an API (rate-limited, each page retried with backoff), or uploaded, or typed in.
 *  3. Each record is normalised: its metric version on the event day, who or what it belongs to (verified mappings
 *     only, never a name), the organization on that day, the company's time zone and working week, exact values,
 *     money in minor units converted by the rate in force, and a data-quality status. What can't be placed is set
 *     aside as an exception, never guessed and never turned into zero.
 *  4. Duplicates are recognised by source record id and content: a repeat changes nothing; a changed record is a
 *     new revision (a correction); two different versions in one batch are set aside.
 *  5. New and corrected rows are STAGED. The batch's readiness is decided: READY only if every page came, the count
 *     reconciles with the source (where it can be counted), nothing is left set aside, and (for uploads and hand
 *     entry) a second person has verified it. Only then are its rows promoted to CURRENT. A failed or incomplete
 *     batch changes nothing that counts.
 */
import mongoose from "mongoose";
import { createHash, randomUUID } from "node:crypto";
import { DpmsOrgUnit, DpmsOrgLink } from "../../../models/dpms/orgModels.js";
import { DpmsAssignment, type IDpmsAssignment } from "../../../models/dpms/peopleModels.js";
import {
  DpmsCollectionBatch, DpmsCurrency, DpmsDataException, DpmsDataSource, DpmsObservation,
  DpmsMetricVersion, DpmsSourceIdentity,
  type ExceptionKind, type IDpmsCollectionBatch, type IDpmsDataSource, type IDpmsMetricVersion, type IDpmsObservation, type MetricCoverage, type Quality,
} from "../../../models/dpms/dataModels.js";
import { commitBatch, recoverCommits } from "./commit.js";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";
import { resolveFor } from "../policy/service.js";
import "./adapters04b.js";
import { adapterAllowedHere, adapterFor, cleanError, csvToRecords, resolveCredential, type PageRequest, type RawRecord, type SourceAdapter } from "./adapters.js";
import { DAY, dataAudit, httpError, isId, oid, reasonOf, requireSource, startOfDubaiDay, tenant } from "./common.js";
import { resolveCampaign, resolveIdentity, resolveOrg, suggestIdentity } from "./mappings.js";
import { canonicalDecimal, compareDecimal, convertToBaseMinor, dayIn, decimalPlaces, isBusinessDay, isNegative, isZero, monthBounds, ratioDecimal, toMinorUnits } from "./normalize.js";
import { dataSettings, loadSource, rateOn } from "./registry.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * Leases (A7): a running collection renews its heartbeat every DPMS_HEARTBEAT_MS (30 s) whatever it is doing, so a
 * long but alive collection keeps its lock however long it runs. Only a lock with no heartbeat for
 * DPMS_LOCK_STALE_MS (5 min) is taken over, and the old worker is fenced off: its writes need its lock token.
 */
const STALE_LOCK_MS = () => Number(process.env.DPMS_LOCK_STALE_MS) || 5 * 60 * 1000;
const HEARTBEAT_MS = () => Number(process.env.DPMS_HEARTBEAT_MS) || 30_000;
export class FencedError extends Error { constructor() { super("This collection lost its lock: another worker took it over. Its writes were refused."); } }

/* ── Per-batch context: caches so a large batch doesn't repeat lookups ─────── */

interface Ctx {
  source: IDpmsDataSource;
  batch: IDpmsCollectionBatch;
  collectedAt: Date;
  base: string;
  weekendOf: (company: string) => number[];
  tz: Map<string, string>;
  links: { parent: string; child: string; validFrom: Date; validTo: Date | null }[] | null;
  units: Map<string, { type: string; sourceSystem: string }>;
  exponents: Map<string, number>;
  /** sourceRecordId|metric → content hash seen in this batch. */
  seen: Map<string, string>;
  pending: boolean;
  /** Fencing token of the batch (A7); empty for none. */
  lockToken: string;
  /** Lookups cached for the batch: metric versions, identities, assignments, campaigns, organization values, rates. */
  metrics: Map<string, IDpmsMetricVersion[]>;
  idents: Map<string, { status: string; employee: string; hrmsId: string; validFrom: Date; validTo: Date | null }[]>;
  assignments: Map<string, IDpmsAssignment[]>;
  memo: Map<string, unknown>;
  metricCounts: Map<string, { received: number; placed: number }>;
}

async function makeCtx(source: IDpmsDataSource, batch: IDpmsCollectionBatch, pending: boolean): Promise<Ctx> {
  const s = await dataSettings();
  const weekends = new Map(s.companyWeekends.map((c) => [String(c.company), c.weekend]));
  const currencies = await DpmsCurrency.find({ tenant: tenant(), active: true }).lean();
  return {
    source, batch, collectedAt: new Date(), base: s.baseCurrency,
    weekendOf: (c) => weekends.get(c) ?? s.defaultWeekend,
    tz: new Map(), links: null, units: new Map(),
    // Only verified currencies count (Task 04B, C): an unverified one is set aside like an unknown one.
    exponents: new Map(currencies.filter((c) => c.verified !== false).map((c) => [c.code, c.exponent])),
    seen: new Map(), pending, lockToken: batch.lockToken ?? "",
    metrics: new Map(), idents: new Map(), assignments: new Map(), memo: new Map(), metricCounts: new Map(),
  };
}

/* ── Cached lookups ───────────────────────────────────────────────────────── */

const inForce = (x: { validFrom?: Date | null; validTo?: Date | null; effectiveFrom?: Date | null; effectiveTo?: Date | null }, at: Date) => {
  const from = x.effectiveFrom ?? x.validFrom, to = x.effectiveTo ?? x.validTo ?? null;
  return !!from && from <= at && (to === null || to > at);
};

async function metricOn(ctx: Ctx, code: string, at: Date) {
  if (!ctx.metrics.has(code)) ctx.metrics.set(code, await DpmsMetricVersion.find({ tenant: tenant(), code, status: { $in: ["published", "retired"] } }).lean());
  const all = ctx.metrics.get(code)!;
  return { version: all.find((v) => inForce(v, at)) ?? null, exists: all.length > 0 };
}

async function identityOn(ctx: Ctx, externalId: string, at: Date) {
  const key = externalId;
  if (!ctx.idents.has(key)) {
    ctx.idents.set(key, (await DpmsSourceIdentity.find({ tenant: tenant(), sourceSystem: ctx.source.sourceSystem, externalId, live: true }).lean())
      .map((r) => ({ status: r.status, employee: String(r.employee), hrmsId: r.hrmsId, validFrom: r.validFrom, validTo: r.validTo })));
  }
  const rows = ctx.idents.get(key)!.filter((r) => inForce(r, at));
  const v = rows.find((r) => r.status === "VERIFIED");
  if (v) return { status: "VERIFIED" as const, employee: v.employee, hrmsId: v.hrmsId };
  return { status: rows.length ? ("PROPOSED" as const) : ("NONE" as const) };
}

async function assignmentOn(ctx: Ctx, employee: string, at: Date) {
  if (!ctx.assignments.has(employee)) ctx.assignments.set(employee, await DpmsAssignment.find({ tenant: tenant(), employee, supersededAt: null }).lean());
  return ctx.assignments.get(employee)!.find((a) => inForce(a, at)) ?? null;
}

async function memo<T>(ctx: Ctx, key: string, fn: () => Promise<T>): Promise<T> {
  if (!ctx.memo.has(key)) ctx.memo.set(key, await fn());
  return ctx.memo.get(key) as T;
}

async function unitInfo(ctx: Ctx, id: string) {
  if (!ctx.units.has(id)) {
    const u = await DpmsOrgUnit.findById(id).select("type sourceSystem").lean();
    ctx.units.set(id, { type: u?.type ?? "?", sourceSystem: u?.sourceSystem ?? "" });
  }
  return ctx.units.get(id)!;
}

/** The company above a unit on a day, by the dated parent links. */
async function companyAt(ctx: Ctx, unitId: string, at: Date): Promise<string | null> {
  if (!ctx.links) {
    ctx.links = (await DpmsOrgLink.find({ tenant: tenant(), primary: true }).select("parent child validFrom validTo").lean())
      .map((l) => ({ parent: String(l.parent), child: String(l.child), validFrom: l.validFrom, validTo: l.validTo }));
  }
  let cur: string | undefined = unitId;
  for (let i = 0; cur && i < 15; i++) {
    if ((await unitInfo(ctx, cur)).type === "COMPANY") return cur;
    const c: string = cur;
    const l = ctx.links.find((x) => x.child === c && x.validFrom <= at && (x.validTo === null || x.validTo > at)) ?? ctx.links.find((x) => x.child === c);
    cur = l?.parent;
  }
  return null;
}

async function timeZoneOf(ctx: Ctx, company: string | null): Promise<string> {
  const key = company ?? "group";
  if (!ctx.tz.has(key)) {
    const unit = company ? await DpmsOrgUnit.findById(company).lean() : null;
    ctx.tz.set(key, (await resolveFor(unit, ctx.collectedAt)).config.general.timeZone ?? "Asia/Dubai");
  }
  return ctx.tz.get(key)!;
}

/* ── Normalising one record ───────────────────────────────────────────────── */

type Normalised = { ok: true; obs: Omit<IDpmsObservation, "_id" | "state" | "revision" | "supersedes" | "supersededBy" | "supersededAt" | "batch" | "collectedAt"> & { company: mongoose.Types.ObjectId | null } } | { ok: false; kind: ExceptionKind; message: string; company?: string | null; metric?: string };

const recordCompany = (n: Normalised) => (n.ok ? (n.obs.company ? String(n.obs.company) : null) : n.company ?? null);

export async function normaliseRecord(ctx: Ctx, rec: RawRecord): Promise<Normalised> {
  const fail = (kind: ExceptionKind, message: string, company: string | null = null): Normalised => ({ ok: false, kind, message, company, metric: rec.metric });
  if (!rec.sourceRecordId || typeof rec.sourceRecordId !== "string") return fail("INVALID_VALUE", "The record has no id in the source");
  // The event's moment. A date alone is read as midday, so it lands on that day in any time zone DPMS uses.
  const dateOnly = typeof rec.eventAt === "string" && DAY.test(rec.eventAt);
  const at = rec.eventAt ? new Date(dateOnly ? `${rec.eventAt}T12:00:00Z` : rec.eventAt) : null;
  if (!at || Number.isNaN(at.getTime())) return fail("MISSING_DATE", "The record has no valid date");
  const found = await metricOn(ctx, String(rec.metric ?? "").toUpperCase(), at);
  const metric = found.version;
  if (!metric) {
    return found.exists ? fail("METRIC_NOT_IN_FORCE", `No version of ${rec.metric} was in force on that date`) : fail("UNKNOWN_METRIC", `${rec.metric || "(no metric)"} isn't a published metric`);
  }
  if (metric.sourceSystem !== ctx.source.sourceSystem) return fail("UNKNOWN_METRIC", `${metric.code} comes from ${metric.sourceSystem}, not ${ctx.source.sourceSystem}`);

  // Who or what it belongs to.
  let entityType: IDpmsObservation["entityType"] = "EMPLOYEE";
  let entity: string | null = null;
  let hrmsId: string | null = null;
  let company: string | null = null;
  let department: string | null = null;
  let team: string | null = null;
  let assignment: string | null = null;
  const dimensions = { branch: "", brand: "", businessUnit: "", adAccountId: "", campaignId: "", platform: String(rec.dimensions?.platform ?? "").slice(0, 60), salesOwner: String(rec.dimensions?.salesOwner ?? "").slice(0, 120) };
  const employeeAt = async (employee: string): Promise<Normalised | null> => {
    const a = await assignmentOn(ctx, employee, at);
    if (!a) return fail("NO_ASSIGNMENT", "The employee had no assignment in HRMS on that date, so the figure can't be placed in the organization");
    assignment = String(a._id);
    company = String(a.company);
    department = a.department ? String(a.department) : null;
    // A derived team is never used for official attribution (DEP-02): the department carries it.
    team = a.team && (await unitInfo(ctx, String(a.team))).sourceSystem !== "hrms-team" ? String(a.team) : null;
    entity = employee;
    entityType = "EMPLOYEE";
    return null;
  };
  const unitOwner = async (unit: string): Promise<Normalised | null> => {
    const info = await unitInfo(ctx, unit);
    entity = unit;
    entityType = info.type === "COMPANY" ? "COMPANY" : info.type === "TEAM" ? "TEAM" : info.type === "GROUP" ? "GROUP" : "DEPARTMENT";
    company = await companyAt(ctx, unit, at);
    if (entityType === "DEPARTMENT") department = unit;
    if (entityType === "TEAM") team = unit;
    return company || entityType === "GROUP" ? null : fail("UNMAPPED_ORG", "The unit isn't under a company");
  };

  if (metric.attribution === "EMPLOYEE") {
    if (rec.subject?.kind !== "USER" || !rec.subject.externalId) return fail("UNMATCHED_EMPLOYEE", "The record doesn't say whose figure it is");
    const r = await identityOn(ctx, rec.subject.externalId, at);
    if (r.status === "VERIFIED") {
      hrmsId = r.hrmsId;
      const f = await employeeAt(r.employee);
      if (f) return f;
    } else if (r.status === "PROPOSED") {
      return fail("IDENTITY_AWAITING_VERIFICATION", `${ctx.source.sourceSystem} user ${rec.subject.externalId} has a proposed mapping waiting for a person to verify it`);
    } else {
      const s = await memo(ctx, `suggest|${rec.subject.externalId}`, () => suggestIdentity(ctx.source.sourceSystem, rec.subject as { externalId: string; email?: string; label?: string }));
      if (s === "PROPOSED") return fail("IDENTITY_AWAITING_VERIFICATION", `${ctx.source.sourceSystem} user ${rec.subject.externalId} matches an employee by email; the mapping is proposed and waits for a person to verify it`);
      if (s === "AMBIGUOUS") return fail("AMBIGUOUS_EMPLOYEE", `More than one employee has the email of ${ctx.source.sourceSystem} user ${rec.subject.externalId}`);
      return fail("UNMATCHED_EMPLOYEE", `${ctx.source.sourceSystem} user ${rec.subject.externalId} isn't mapped to an HRMS employee`);
    }
  } else if (metric.attribution === "CAMPAIGN") {
    if (rec.subject?.kind !== "CAMPAIGN" || !rec.subject.adAccountId) return fail("UNMAPPED_CAMPAIGN", "The record doesn't name its advertising account");
    dimensions.adAccountId = rec.subject.adAccountId;
    dimensions.campaignId = rec.subject.campaignId ?? "";
    const sub = rec.subject;
    const owner = await memo(ctx, `camp|${sub.adAccountId}|${sub.campaignId ?? ""}|${at.toISOString().slice(0, 10)}`, () => resolveCampaign(ctx.source.sourceSystem, sub.adAccountId, sub.campaignId ?? "", at));
    if (!owner) return fail("UNMAPPED_CAMPAIGN", `Account ${rec.subject.adAccountId}${rec.subject.campaignId ? `, campaign ${rec.subject.campaignId}` : ""} has no owner on that date`);
    const f = owner.ownerType === "EMPLOYEE" ? await employeeAt(String(owner.owner)) : await unitOwner(String(owner.owner));
    if (f) return f;
  } else {
    if (rec.subject?.kind !== "ORG" || !rec.subject.value) return fail("UNMAPPED_ORG", "The record doesn't name its unit");
    const sub = rec.subject;
    const m = await memo(ctx, `org|${sub.orgKind}|${sub.value}|${at.toISOString().slice(0, 10)}`, () => resolveOrg(ctx.source.sourceSystem, sub.orgKind, sub.value, at));
    if (!m) return fail("UNMAPPED_ORG", `${rec.subject.orgKind.toLowerCase()} "${rec.subject.value}" isn't mapped`);
    if (m.unit) { const f = await unitOwner(String(m.unit)); if (f) return f; }
    else {
      entity = String(m.company); entityType = "COMPANY"; company = String(m.company);
      if (m.kind === "BRANCH") dimensions.branch = m.dimensionValue;
      if (m.kind === "BRAND") dimensions.brand = m.dimensionValue;
      if (m.kind === "BUSINESS_UNIT") dimensions.businessUnit = m.dimensionValue;
    }
  }
  for (const [k, kind] of [["branch", "BRANCH"], ["brand", "BRAND"], ["businessUnit", "BUSINESS_UNIT"]] as const) {
    const v = rec.dimensions?.[k];
    if (!v) continue;
    const m = await memo(ctx, `org|${kind}|${v}|${at.toISOString().slice(0, 10)}`, () => resolveOrg(ctx.source.sourceSystem, kind, v, at));
    if (!m) return fail("UNMAPPED_ORG", `${kind.toLowerCase().replace("_", " ")} "${v}" isn't mapped`, company);
    dimensions[k] = m.dimensionValue;
  }
  // A company source may only feed its company: anything else is set aside, never stored against another company.
  if (ctx.source.authorizedScopeType === "COMPANY" && company !== String(ctx.source.authorizedScope)) {
    return fail("OUT_OF_SCOPE", "The figure belongs to a company this source isn't authorized for", company);
  }

  // The day, in the company's own time zone.
  const timeZone = await timeZoneOf(ctx, company);
  let day = dateOnly ? rec.eventAt! : dayIn(at, timeZone);
  let periodEnd: string | null = null;
  if (metric.dateBasis === "PERIOD" && metric.periodGranularity === "MONTH") ({ start: day, end: periodEnd } = monthBounds(day));
  const businessDay = isBusinessDay(day, company ? ctx.weekendOf(company) : ctx.weekendOf(""));

  // The value. Missing stays missing; nonsense is INVALID; nothing becomes zero that wasn't zero.
  let quality: Quality = "VALID";
  let note = "";
  let value: string | null = null, numerator: string | null = null, denominator: string | null = null;
  let native: IDpmsObservation["native"] = null, base: IDpmsObservation["base"] = null;
  const unit = metric.unit;
  if (rec.unit && metric.dataType !== "MONEY" && rec.unit !== metric.unit) {
    return fail("UNIT_MISMATCH", `The source gives ${rec.unit}; ${metric.code} is measured in ${metric.unit}. Units are never combined silently.`, company);
  }
  const invalid = (why: string) => { quality = "INVALID"; note = why; value = null; };
  if (rec.status === "not_applicable") { quality = "NOT_APPLICABLE"; note = "The source says this doesn't apply"; }
  else if (metric.dataType === "RATIO") {
    const n = rec.numerator === null || rec.numerator === undefined || rec.numerator === "" ? null : canonicalDecimal(rec.numerator);
    const d = rec.denominator === null || rec.denominator === undefined || rec.denominator === "" ? null : canonicalDecimal(rec.denominator);
    if ((rec.numerator === null || rec.numerator === undefined || rec.numerator === "") || (rec.denominator === null || rec.denominator === undefined || rec.denominator === "")) { quality = "MISSING"; note = "The numerator or the denominator is missing"; }
    else if (n === null || d === null) invalid("The numerator or the denominator isn't a number");
    else if (isNegative(n) || isNegative(d)) invalid("A ratio's parts can't be negative");
    else {
      numerator = n; denominator = d;
      if (isZero(d)) { quality = "NOT_APPLICABLE"; note = "The denominator is zero: there is no ratio"; }
      else value = ratioDecimal(n, d, 6);
    }
  } else if (rec.value === null || rec.value === undefined || rec.value === "") { quality = "MISSING"; note = "The source has no value"; }
  else {
    const v = canonicalDecimal(rec.value);
    if (v === null) invalid(`"${String(rec.value).slice(0, 40)}" isn't a number`);
    else {
      const rule = metric.validation;
      if (metric.dataType !== "MONEY" && decimalPlaces(v) > rule.maxDecimals) invalid(`More than ${rule.maxDecimals} decimal places`);
      else if (isNegative(v) && !rule.allowNegative) invalid("Negative values aren't allowed");
      else if (rule.min !== null && compareDecimal(v, rule.min) < 0) invalid(`Below the minimum ${rule.min}`);
      else if (rule.max !== null && compareDecimal(v, rule.max) > 0) invalid(`Above the maximum ${rule.max}`);
      else value = v;
      if (value !== null && metric.dataType === "MONEY") {
        const cur = String(rec.currency ?? "").toUpperCase();
        if (!cur) return fail("UNKNOWN_CURRENCY", "A money figure without a currency", company);
        if (rec.currencyUnverified) return fail("UNKNOWN_CURRENCY", `The source labels this amount ${cur} but can't vouch for the currency: set aside until verified`, company);
        const exp = ctx.exponents.get(cur);
        const baseExp = ctx.exponents.get(ctx.base);
        if (exp === undefined || baseExp === undefined) return fail("UNKNOWN_CURRENCY", `${cur} isn't a currency DPMS is set up for`, company);
        let minor: number;
        try { minor = toMinorUnits(value, exp); } catch { invalid(`More precision than ${cur} has (${exp} decimal places)`); minor = 0; }
        if ((quality as Quality) !== "INVALID") {
          native = { currency: cur, amountMinor: minor };
          if (cur === ctx.base) base = { currency: cur, amountMinor: minor, rate: "1", rateId: null, rateDay: day, direction: "SAME_CURRENCY" };
          else {
            const r = await memo(ctx, `rate|${cur}|${day}`, () => rateOn(cur, ctx.base, day));
            if (!r) return fail("NO_EXCHANGE_RATE", `No ${cur} → ${ctx.base} rate is in force on ${day}`, company);
            base = { currency: ctx.base, amountMinor: convertToBaseMinor(minor, exp, r.basePerUnit, baseExp), rate: r.basePerUnit, rateId: r._id, rateDay: r.effectiveFrom, direction: "MULTIPLY_BY_BASE_PER_UNIT" };
          }
        }
      }
    }
  }
  if ((quality as Quality) === "VALID") {
    const asOf = rec.asOf ? new Date(rec.asOf) : null;
    if (rec.status === "incomplete") { quality = "INCOMPLETE"; note = "The source says the figure isn't final"; }
    else if (asOf && !Number.isNaN(asOf.getTime()) && ctx.collectedAt.getTime() - asOf.getTime() > metric.freshnessHours * 3_600_000) { quality = "STALE"; note = `The source computed it more than ${metric.freshnessHours} hours before collection`; }
    else if (value !== null && isZero(value)) quality = "ZERO";
  }
  const obs = {
    tenant: tenant(), source: ctx.source._id, sourceCode: ctx.source.code, sourceVersion: ctx.source.version,
    metric: metric.code, metricVersion: metric.version, sourceRecordId: rec.sourceRecordId,
    entityType, entity: entity ? oid(entity) : null, hrmsId,
    assignment: assignment ? oid(assignment) : null, company: company ? oid(company) : null,
    department: department ? oid(department) : null, team: team ? oid(team) : null, dimensions,
    observedAt: at, day, periodEnd, timeZone, businessDay,
    value, numerator, denominator, unit, native, base, quality, qualityNote: note,
    sourceTimestamp: rec.sourceUpdatedAt ? new Date(rec.sourceUpdatedAt) : null,
    evidence: String(rec.evidence ?? "").slice(0, 500),
    businessKey: rec.businessKey ? String(rec.businessKey).slice(0, 120) : null,
    // The reduced record, for re-attribution after a mapping correction (A10). The person's email and label aren't kept.
    subject: { ...MIN_RECORD_KEYS(rec), subject: rec.subject?.kind === "USER" ? { kind: "USER", externalId: rec.subject.externalId } : rec.subject, evidence: undefined } as Record<string, unknown>,
    contentHash: "",
  };
  obs.contentHash = createHash("sha256").update(JSON.stringify([
    obs.metricVersion, obs.entityType, String(obs.entity), obs.day, obs.periodEnd, obs.value, obs.numerator, obs.denominator, obs.unit,
    native, base ? [base.currency, base.amountMinor, base.rate] : null, obs.quality, obs.dimensions, obs.businessKey,
  ])).digest("hex");
  if (obs.sourceTimestamp && Number.isNaN(obs.sourceTimestamp.getTime())) obs.sourceTimestamp = null;
  return { ok: true, obs: obs as never };
}

/* ── Taking records into a batch ──────────────────────────────────────────── */

const MIN_RECORD_KEYS = (r: RawRecord) => ({
  sourceRecordId: r.sourceRecordId, metric: r.metric, eventAt: r.eventAt, subject: r.subject, value: r.value ?? null,
  numerator: r.numerator ?? null, denominator: r.denominator ?? null, currency: r.currency ?? null, unit: r.unit ?? null,
  status: r.status ?? null, dimensions: r.dimensions ?? null, sourceUpdatedAt: r.sourceUpdatedAt ?? null, asOf: r.asOf ?? null,
  evidence: r.evidence ?? "", businessKey: r.businessKey ?? null,
});

type Counts = IDpmsCollectionBatch["counts"];

/** Every write to a running batch carries its lock token (A7): a worker that lost its lock can't write. */
async function bump(ctx: Ctx | null, batchId: mongoose.Types.ObjectId, inc: Partial<Record<keyof Counts, number>>, extra: Record<string, unknown> = {}) {
  const $inc = Object.fromEntries(Object.entries(inc).filter(([, v]) => v).map(([k, v]) => [`counts.${k}`, v]));
  const filter = ctx?.lockToken ? { _id: batchId, status: "RUNNING", lockToken: ctx.lockToken } : { _id: batchId };
  const r = await DpmsCollectionBatch.updateOne(filter, { ...(Object.keys($inc).length ? { $inc } : {}), $set: { heartbeatAt: new Date(), ...extra } });
  if (ctx?.lockToken && !r.matchedCount) throw new FencedError();
}

function exceptionDoc(ctx: Ctx, rec: RawRecord | null, n: { kind: ExceptionKind; message: string; company?: string | null; metric?: string }) {
  return {
    tenant: tenant(), batch: ctx.batch._id, source: ctx.source._id, sourceCode: ctx.source.code, company: n.company ? oid(n.company) : null,
    sourceRecordId: rec?.sourceRecordId ?? "", metric: String(n.metric ?? rec?.metric ?? "").toUpperCase(), kind: n.kind, message: n.message,
    record: rec ? MIN_RECORD_KEYS(rec) : null, status: "OPEN" as const,
  };
}

type Placed = { rec: RawRecord; n: Extract<Normalised, { ok: true }> };
type Outcome = "staged" | "corrected" | "unchanged" | "duplicate" | "conflict";

/** The latest committed row of each record (what counts now), and each record's highest revision so far. */
async function priorsFor(ctx: Ctx, keys: { metric: string; sourceRecordId: string }[]) {
  const ids = [...new Set(keys.map((k) => k.sourceRecordId))];
  const metrics = [...new Set(keys.map((k) => k.metric))];
  const base = { tenant: tenant(), source: ctx.source._id, metric: { $in: metrics }, sourceRecordId: { $in: ids } };
  const latest = await DpmsObservation.find({ ...base, state: { $in: ["COMMITTED", "CURRENT"] }, supersededAtSeq: null }).lean();
  const revs = await DpmsObservation.aggregate<{ _id: { m: string; r: string }; rev: number }>([{ $match: base }, { $group: { _id: { m: "$metric", r: "$sourceRecordId" }, rev: { $max: "$revision" } } }]);
  return {
    current: new Map(latest.map((o) => [`${o.metric}|${o.sourceRecordId}`, o])),
    revisions: new Map(revs.map((r) => [`${r._id.m}|${r._id.r}`, r.rev])),
  };
}

/** Stages a page of placed records in one write: unchanged ones are skipped, changed ones become new revisions. */
async function stagePage(ctx: Ctx, items: Placed[]): Promise<Outcome[]> {
  if (!items.length) return [];
  const { current, revisions } = await priorsFor(ctx, items.map((i) => ({ metric: i.n.obs.metric, sourceRecordId: i.rec.sourceRecordId })));
  const out: Outcome[] = [];
  const docs: Record<string, unknown>[] = [];
  for (const { rec, n } of items) {
    const key = `${n.obs.metric}|${rec.sourceRecordId}`;
    const seen = ctx.seen.get(key);
    if (seen !== undefined) { out.push(seen === n.obs.contentHash ? "duplicate" : "conflict"); continue; }
    ctx.seen.set(key, n.obs.contentHash);
    const c = current.get(key);
    if (c && c.contentHash === n.obs.contentHash) { out.push("unchanged"); continue; }
    const revision = (revisions.get(key) ?? 0) + 1;
    revisions.set(key, revision);
    docs.push({
      ...n.obs, quality: ctx.pending ? "AWAITING_VERIFICATION" : n.obs.quality, qualityNote: ctx.pending ? `then:${n.obs.quality}|${n.obs.qualityNote}` : n.obs.qualityNote,
      batch: ctx.batch._id, collectedAt: ctx.collectedAt, revision, state: "STAGED", supersedes: c?._id ?? null, commitSeq: null, supersededAtSeq: null,
    });
    out.push(c ? "corrected" : "staged");
  }
  if (docs.length) {
    await bump(ctx, ctx.batch._id, {});
    await DpmsObservation.insertMany(docs, { ordered: true });
  }
  return out;
}

/**
 * Withdraws records (A2): a WITHDRAWN revision of each record's current value, keeping every earlier revision. Used
 * for a source's tombstones and for records absent from a complete, reconciled, authoritative full collection.
 */
async function withdraw(ctx: Ctx, keys: { metric: string; sourceRecordId: string }[], note: string): Promise<number> {
  let n = 0;
  for (let i = 0; i < keys.length; i += 1000) {
    const part = keys.slice(i, i + 1000);
    const { current, revisions } = await priorsFor(ctx, part);
    const docs: Record<string, unknown>[] = [];
    for (const k of part) {
      const key = `${k.metric}|${k.sourceRecordId}`;
      const c = current.get(key);
      if (!c || c.quality === "WITHDRAWN" || ctx.seen.has(key)) continue;
      ctx.seen.set(key, "withdrawn");
      const { _id, state, commitSeq, supersededAtSeq, supersededBy, supersededAt, batch, collectedAt, revision, ...facts } = c as Record<string, unknown>;
      void state; void commitSeq; void supersededAtSeq; void supersededBy; void supersededAt; void batch; void collectedAt; void revision;
      docs.push({
        ...facts, value: null, numerator: null, denominator: null, native: null, base: null, quality: ctx.pending ? "AWAITING_VERIFICATION" : "WITHDRAWN",
        qualityNote: ctx.pending ? `then:WITHDRAWN|${note}` : note, evidence: note, contentHash: createHash("sha256").update(`withdrawn|${c.contentHash}`).digest("hex"),
        batch: ctx.batch._id, collectedAt: ctx.collectedAt, revision: (revisions.get(key) ?? 0) + 1, state: "STAGED", supersedes: _id, commitSeq: null, supersededAtSeq: null,
      });
    }
    if (docs.length) { await bump(ctx, ctx.batch._id, {}); await DpmsObservation.insertMany(docs, { ordered: true }); n += docs.length; }
  }
  return n;
}

function countMetric(ctx: Ctx, metric: string, field: "received" | "placed") {
  const m = String(metric ?? "").toUpperCase() || "(none)";
  const c = ctx.metricCounts.get(m) ?? { received: 0, placed: 0 };
  c[field]++;
  ctx.metricCounts.set(m, c);
}

async function takeRecords(ctx: Ctx, records: RawRecord[]) {
  const inc: Partial<Counts> = { fetched: 0, staged: 0, unchanged: 0, corrected: 0, duplicates: 0, quarantined: 0, missing: 0, invalid: 0, withdrawn: 0 };
  let maxUpdated: Date | null = null;
  const placed: Placed[] = [];
  const exceptions: Record<string, unknown>[] = [];
  const tombstones: { metric: string; sourceRecordId: string }[] = [];
  for (const rec of records) {
    inc.fetched!++;
    countMetric(ctx, rec?.metric, "received");
    const u = rec?.sourceUpdatedAt ? new Date(rec.sourceUpdatedAt) : null;
    if (u && !Number.isNaN(u.getTime()) && (!maxUpdated || u > maxUpdated)) maxUpdated = u;
    if (rec?.status === "deleted" && rec.sourceRecordId) { tombstones.push({ metric: String(rec.metric ?? "").toUpperCase(), sourceRecordId: rec.sourceRecordId }); continue; }
    let n: Normalised;
    try { n = await normaliseRecord(ctx, rec); }
    catch (e) { n = { ok: false, kind: "INVALID_VALUE", message: cleanError(e).slice(0, 300) }; }
    if (!n.ok) { exceptions.push(exceptionDoc(ctx, rec, n)); continue; }
    placed.push({ rec, n });
  }
  const outcomes = await stagePage(ctx, placed);
  outcomes.forEach((o, i) => {
    const { rec, n } = placed[i];
    if (o === "conflict") { exceptions.push(exceptionDoc(ctx, rec, { kind: "DUPLICATE_CONFLICT", message: "The batch holds two different versions of this record", company: recordCompany(n), metric: n.obs.metric })); return; }
    countMetric(ctx, n.obs.metric, "placed");
    if (o === "duplicate") { inc.duplicates!++; return; }
    if (o === "unchanged") { inc.unchanged!++; return; }
    if (o === "corrected") inc.corrected!++; else inc.staged!++;
    if (n.obs.quality === "MISSING") inc.missing!++;
    if (n.obs.quality === "INVALID") {
      inc.invalid!++;
      exceptions.push(exceptionDoc(ctx, rec, { kind: "INVALID_VALUE", message: n.obs.qualityNote || "The value isn't valid", company: recordCompany(n), metric: n.obs.metric }));
    }
  });
  if (tombstones.length) inc.withdrawn = await withdraw(ctx, tombstones, "The source deleted or withdrew this record");
  inc.quarantined = exceptions.filter((e) => e.kind !== "INVALID_VALUE").length;
  if (exceptions.length) { await bump(ctx, ctx.batch._id, {}); await DpmsDataException.insertMany(exceptions, { ordered: true }); }
  return { inc, maxUpdated };
}

/** Saves the batch's per-metric counts (received, placed). */
async function saveMetricCounts(ctx: Ctx) {
  const set: Record<string, number> = {};
  for (const [m, c] of ctx.metricCounts) { set[`metricCounts.${m}.received`] = c.received; set[`metricCounts.${m}.placed`] = c.placed; }
  if (Object.keys(set).length) await DpmsCollectionBatch.updateOne({ _id: ctx.batch._id }, { $inc: set });
  ctx.metricCounts.clear();
}

/* ── Opening and finishing batches ────────────────────────────────────────── */

let batchSeq = 0;
const newBatchId = () => `B-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${(++batchSeq % 1000).toString().padStart(3, "0")}${Math.floor(Math.random() * 1000).toString().padStart(3, "0")}`;

async function openBatch(source: IDpmsDataSource, fields: Partial<IDpmsCollectionBatch>, by: { id: string | null; email: string }) {
  const doc = () => ({
    tenant: tenant(), batchId: newBatchId(), source: source._id, sourceCode: source.code, sourceVersion: source.version,
    status: "RUNNING" as const, readiness: "NOT_READY" as const, startedAt: new Date(), heartbeatAt: new Date(), lockToken: randomUUID(),
    startedBy: by.id && mongoose.isValidObjectId(by.id) ? oid(by.id) : null, startedByEmail: by.email, ...fields,
  });
  try {
    return (await DpmsCollectionBatch.create(doc())).toObject();
  } catch (e) {
    if ((e as { code?: number }).code !== 11000) throw e;
    // Another collection holds the lock. Only one whose heartbeat stopped (a crashed worker) is taken over; a long
    // but living collection keeps renewing its heartbeat and keeps its lock however long it runs.
    const running = await DpmsCollectionBatch.findOne({ tenant: tenant(), source: source._id, status: "RUNNING" }).lean();
    if (running && Date.now() - running.heartbeatAt.getTime() > STALE_LOCK_MS()) {
      const r = await DpmsCollectionBatch.updateOne({ _id: running._id, status: "RUNNING", heartbeatAt: running.heartbeatAt }, {
        $set: { status: "FAILED", readiness: "REJECTED", error: `Abandoned: no heartbeat for ${Math.round(STALE_LOCK_MS() / 60000)} minutes`, finishedAt: new Date(), readinessReasons: ["The collection stopped without finishing; its worker was fenced off"], lockToken: `fenced-${randomUUID()}` },
      });
      if (r.modifiedCount) {
        await DpmsObservation.collection.updateMany({ tenant: tenant(), batch: running._id, state: "STAGED" }, { $set: { state: "DISCARDED", supersededAt: new Date() } });
        await closeExceptionsOf(running._id, "The collection stopped without finishing; nothing from it counts");
        return (await DpmsCollectionBatch.create(doc())).toObject();
      }
    }
    throw httpError(`${source.code} is already collecting (batch ${running?.batchId ?? "?"}). One collection at a time.`, 409);
  }
}

/** Keeps a running batch's lease alive while it works (A7). Returns a stop function. */
function keepAlive(ctx: Ctx, onFenced: () => void) {
  const t = setInterval(() => {
    DpmsCollectionBatch.updateOne({ _id: ctx.batch._id, status: "RUNNING", lockToken: ctx.lockToken }, { $set: { heartbeatAt: new Date() } })
      .then((r) => { if (!r.matchedCount) onFenced(); }, () => undefined);
  }, HEARTBEAT_MS());
  return () => clearInterval(t);
}

/**
 * A batch's coverage per metric (A5): received, placed, excluded and why. Readiness and coverage are separate: a
 * batch with exceptions set aside for good can be READY (it is complete as a collection), but each metric with
 * exclusions is INCOMPLETE and doesn't count for official assessment until a person accepts the gap.
 */
async function coverageOf(b: IDpmsCollectionBatch): Promise<MetricCoverage[]> {
  const ex = await DpmsDataException.aggregate<{ _id: { m: string; s: string; k: string }; n: number }>([
    { $match: { tenant: tenant(), batch: b._id } }, { $group: { _id: { m: "$metric", s: "$status", k: "$kind" }, n: { $sum: 1 } } },
  ]);
  const metrics = new Set([...Object.keys(b.metricCounts ?? {}), ...ex.map((e) => e._id.m)].filter((m) => m && m !== "(NONE)" && m !== "(none)"));
  const prev = new Map((b.metricCoverage ?? []).map((c) => [c.metric, c]));
  return [...metrics].sort().map((metric) => {
    const c = b.metricCounts?.[metric] ?? { received: 0, placed: 0 };
    const ignored = ex.filter((e) => e._id.m === metric && e._id.s === "IGNORED");
    const excluded = ignored.reduce((s, e) => s + e.n, 0) + ex.filter((e) => e._id.m === metric && e._id.s === "OPEN").reduce((s, e) => s + e.n, 0);
    const reasons: Record<string, number> = {};
    for (const e of ignored) reasons[e._id.k] = (reasons[e._id.k] ?? 0) + e.n;
    const was = prev.get(metric);
    const status = excluded === 0 ? "COMPLETE" : was?.status === "ACCEPTED" && was.excluded === excluded ? "ACCEPTED" : "INCOMPLETE";
    return { metric, received: c.received, placed: c.placed, excluded, reasons, status, acceptedByEmail: status === "ACCEPTED" ? was!.acceptedByEmail : "", acceptReason: status === "ACCEPTED" ? was!.acceptReason : "" };
  });
}

/**
 * Decides a finished batch's readiness and, if READY, commits it (A3: atomically visible by commit sequence).
 * Reasons are kept, so a person can see why a batch doesn't count.
 */
export async function evaluateBatch(batchId: mongoose.Types.ObjectId): Promise<IDpmsCollectionBatch> {
  const b = (await DpmsCollectionBatch.findById(batchId).lean())!;
  if (b.readiness === "READY") { await commitBatch(b._id); return (await DpmsCollectionBatch.findById(b._id).lean())!; }
  if (b.readiness === "REJECTED" || b.status === "RUNNING") return b;
  const reasons: string[] = [];
  let readiness: IDpmsCollectionBatch["readiness"];
  if (b.status === "FAILED") { readiness = "REJECTED"; reasons.push("The collection failed: nothing from it counts"); }
  else {
    if (b.status === "PARTIAL") reasons.push("Not every page was fetched");
    if (b.reconciliation.supported && b.reconciliation.matched === false) reasons.push(`The source counts ${b.reconciliation.sourceCount} records; ${b.reconciliation.collectedCount} were collected`);
    const open = await DpmsDataException.countDocuments({ tenant: tenant(), batch: b._id, status: "OPEN" });
    if (open) reasons.push(`${open} record${open === 1 ? " is" : "s are"} set aside and must be resolved or ignored`);
    if (reasons.length) readiness = "NOT_READY";
    else if (b.needsVerification && !b.verifiedAt) { readiness = "AWAITING_VERIFICATION"; reasons.push("A second person must verify this batch"); }
    else readiness = "READY";
  }
  const metricCoverage = await coverageOf(b);
  const incomplete = metricCoverage.filter((c) => c.status === "INCOMPLETE");
  if (readiness === "READY" && incomplete.length) reasons.push(`Collected, but ${incomplete.map((c) => `${c.metric} (${c.excluded} excluded)`).join(", ")} ${incomplete.length === 1 ? "isn't" : "aren't"} complete enough for official assessment until a person accepts the gap`);
  await DpmsCollectionBatch.updateOne({ _id: b._id }, { $set: { readiness, readinessReasons: reasons, metricCoverage } });
  if (readiness === "REJECTED") {
    await DpmsObservation.collection.updateMany({ tenant: tenant(), batch: b._id, state: "STAGED" }, { $set: { state: "DISCARDED", supersededAt: new Date() } });
    await closeExceptionsOf(b._id, "The collection failed: nothing from it counts");
  }
  if (readiness === "READY") await commitBatch(b._id);
  return (await DpmsCollectionBatch.findById(b._id).lean())!;
}

/** A rejected batch's open exceptions are closed with it: nothing in it will ever count, so nothing is left to decide. */
async function closeExceptionsOf(batchId: mongoose.Types.ObjectId, resolution: string, by = "data engine") {
  // Only OPEN → RESOLVED with a resolution: the model refuses bulk rewrites, so this narrow transition goes direct.
  await DpmsDataException.collection.updateMany({ tenant: tenant(), batch: batchId, status: "OPEN" }, { $set: { status: "RESOLVED", resolution: resolution.slice(0, 300), resolvedByEmail: by, resolvedAt: new Date() } });
}

/** Finishes what an interruption left: stale RUNNING batches, READY batches not yet committed, unfinished commits. */
export async function recoverCollections() {
  // A collection whose worker stopped heart-beating is closed and fenced, as a new collection would on takeover.
  for (const running of await DpmsCollectionBatch.find({ tenant: tenant(), status: "RUNNING", heartbeatAt: { $lt: new Date(Date.now() - STALE_LOCK_MS()) } }).lean()) {
    const r = await DpmsCollectionBatch.updateOne({ _id: running._id, status: "RUNNING", heartbeatAt: running.heartbeatAt }, {
      $set: { status: "FAILED", readiness: "REJECTED", error: `Abandoned: no heartbeat for ${Math.round(STALE_LOCK_MS() / 60000)} minutes`, finishedAt: new Date(), readinessReasons: ["The collection stopped without finishing; its worker was fenced off"], lockToken: `fenced-${randomUUID()}` },
    });
    if (r.modifiedCount) {
      await DpmsObservation.collection.updateMany({ tenant: tenant(), batch: running._id, state: "STAGED" }, { $set: { state: "DISCARDED", supersededAt: new Date() } });
      await closeExceptionsOf(running._id, "The collection stopped without finishing; nothing from it counts");
    }
  }
  for (const b of await DpmsCollectionBatch.find({ tenant: tenant(), readiness: "READY", commitSeq: null }).select("_id").lean()) await commitBatch(b._id);
  return recoverCommits();
}

export interface CollectOptions { mode?: "INCREMENTAL" | "FULL" | "BACKFILL" | "REPLAY"; from?: string; to?: string; trigger?: "MANUAL" | "SCHEDULE" }

/**
 * Whether the source's credential may be sent where its settings now point (A8): only while it is bound to this
 * source, this adapter and contract version, and exactly these destinations.
 */
export function credentialUsable(source: IDpmsDataSource, adapter: SourceAdapter): { ok: boolean; reason: string } {
  if (!source.credentialRef) return { ok: true, reason: "" };
  const b = source.credentialBinding;
  if (!b || b.status !== "BOUND") return { ok: false, reason: "The credential isn't bound to this source's destination. The credentials holder must bind it again." };
  if (b.adapterKey !== adapter.key || b.contractVersion !== adapter.contractVersion) return { ok: false, reason: "The credential was bound to another adapter contract. The credentials holder must bind it again." };
  const now = (adapter.destinations?.(source.config) ?? []).slice().sort();
  if (JSON.stringify(now) !== JSON.stringify([...b.origins].sort())) return { ok: false, reason: "The source's settings point somewhere other than where the credential was approved. The credentials holder must bind it again." };
  return { ok: true, reason: "" };
}

async function prepareCollection(source: IDpmsDataSource, opts: CollectOptions) {
  const adapter = adapterFor(source.adapterKey);
  if (!adapter) throw httpError("The source's adapter isn't available", 409);
  if (!adapterAllowedHere(adapter)) throw httpError(`${adapter.label} can't run on a production server`, 409);
  if (!adapter.pullable || !adapter.fetchPage) throw httpError("This source's data is uploaded or entered by people, not collected", 409);
  if (source.status !== "active") throw httpError(`The source is ${source.status}; only an active source collects`, 409);
  const cred = credentialUsable(source, adapter);
  if (!cred.ok) throw httpError(cred.reason, 409);
  const mode = opts.mode ?? source.sync.defaultMode;
  let from: Date | null = null, to: Date | null = null, since: Date | null = null;
  if (mode === "BACKFILL") {
    if (!opts.from || !opts.to || !DAY.test(opts.from) || !DAY.test(opts.to)) throw httpError("A backfill needs from and to dates, YYYY-MM-DD");
    from = startOfDubaiDay(opts.from); to = startOfDubaiDay(opts.to);
    if (to <= from) throw httpError("The backfill's end must be after its start");
    if ((to.getTime() - from.getTime()) / 86_400_000 > source.sync.backfillMaxDays) throw httpError(`A backfill covers at most ${source.sync.backfillMaxDays} days`);
  } else if (mode === "REPLAY") {
    // Safe replay (A4): read again everything changed since a day, whatever the cursor says; duplicates are recognised.
    if (!opts.from || !DAY.test(opts.from)) throw httpError("A replay needs the day to read again from, YYYY-MM-DD");
    since = startOfDubaiDay(opts.from);
  } else if (mode === "INCREMENTAL" && source.cursor.since) {
    // Re-read a little before the cursor: records sharing its timestamp, and clocks that disagree, aren't missed.
    since = new Date(source.cursor.since.getTime() - (source.sync.lookbackMinutes ?? 60) * 60_000);
  }
  const adapterMode = mode === "REPLAY" ? "INCREMENTAL" : mode;
  return { adapter, mode, req: { mode: adapterMode, since, from, to, cursor: null, pageSize: source.sync.pageSize } as PageRequest };
}

/** Opens a batch and collects in the background; returns the batch at once. */
export async function startCollection(acc: Access | null, sourceId: string, opts: CollectOptions) {
  const { source, adapter, req, batch, mode } = await beginCollection(acc, sourceId, opts);
  void runPull(source, adapter, req, batch, mode).catch((e) => console.error("📥 DPMS collection crashed:", cleanError(e)));
  return batch;
}

/** The same, waiting for the collection to finish (the checks and the scheduler). */
export async function collect(acc: Access | null, sourceId: string, opts: CollectOptions) {
  const { source, adapter, req, batch, mode } = await beginCollection(acc, sourceId, opts);
  return runPull(source, adapter, req, batch, mode);
}

async function beginCollection(acc: Access | null, sourceId: string, opts: CollectOptions) {
  if (!isId(sourceId)) throw httpError("Source not found", 404);
  const source = await DpmsDataSource.findOne({ _id: sourceId, tenant: tenant() }).lean();
  if (!source) throw httpError("Source not found", 404);
  if (acc) await requireSource(acc, "datasource.sync", source);
  const { adapter, req, mode } = await prepareCollection(source, opts);
  const batch = await openBatch(source, {
    mode, trigger: opts.trigger ?? "MANUAL", window: { since: req.since, from: req.from, to: req.to },
    reconciliation: { supported: adapter.reconcilable, sourceCount: null, collectedCount: null, matched: null, detail: "" },
  }, { id: acc?.principal.adminId ?? null, email: acc?.principal.email ?? "schedule" });
  await dataAudit(acc, "batch.started", "batch", String(batch._id), null, { source: source.code, mode, trigger: batch.trigger }, "", batch.batchId);
  return { source, adapter, req, batch, mode };
}

async function runPull(source: IDpmsDataSource, adapter: SourceAdapter, req: PageRequest, batch: IDpmsCollectionBatch, mode: string): Promise<IDpmsCollectionBatch> {
  const ctx = await makeCtx(source, batch, false);
  const credential = () => resolveCredential(source.credentialRef);
  const actx = { source, credential };
  const gap = 60_000 / source.sync.rateLimitPerMinute;
  let lastCall = 0, pages = 0, cursor: string | null = null;
  let maxUpdated: Date | null = null;
  let status: IDpmsCollectionBatch["status"] = "COMPLETE";
  let error = "";
  let fenced = false;
  const stop = keepAlive(ctx, () => { fenced = true; });
  try {
    do {
      if (fenced) throw new FencedError();
      const wait = lastCall + gap - Date.now();
      if (wait > 0) await sleep(wait);
      let page = null;
      for (let attempt = 0; ; attempt++) {
        try {
          lastCall = Date.now();
          page = await adapter.fetchPage!(actx, { ...req, cursor });
          break;
        } catch (e) {
          if (attempt >= source.sync.maxRetries) throw e;
          await bump(ctx, batch._id, { retries: 1 });
          await sleep(source.sync.retryBaseMs * 2 ** attempt);
        }
      }
      pages++;
      const { inc, maxUpdated: m } = await takeRecords(ctx, page.records);
      if (m && (!maxUpdated || m > maxUpdated)) maxUpdated = m;
      await bump(ctx, batch._id, { ...inc, pages: 1 });
      await saveMetricCounts(ctx);
      cursor = page.nextCursor;
      if (pages > 100_000) throw httpError("More than 100,000 pages: stopped", 502);
    } while (cursor);
  } catch (e) {
    if (e instanceof FencedError) { stop(); return (await DpmsCollectionBatch.findById(batch._id).lean())!; }
    status = pages > 0 ? "PARTIAL" : "FAILED";
    error = cleanError(e, [credential()]);
  }
  stop();
  const set: Record<string, unknown> = { status, error, finishedAt: new Date(), maxSourceUpdatedAt: maxUpdated };
  let reconciled = false;
  if (status === "COMPLETE" && adapter.reconcilable && adapter.count) {
    try {
      const sourceCount = await adapter.count(actx, req);
      const fresh = (await DpmsCollectionBatch.findById(batch._id).lean())!;
      const collected = fresh.counts.fetched - fresh.counts.duplicates;
      reconciled = sourceCount === collected;
      set.reconciliation = { supported: true, sourceCount, collectedCount: collected, matched: reconciled, detail: reconciled ? "The source's count matches what was collected" : "The source's count differs from what was collected" };
    } catch (e) {
      set.reconciliation = { supported: true, sourceCount: null, collectedCount: null, matched: false, detail: `The source couldn't be counted: ${cleanError(e, [credential()])}` };
    }
  }
  // A2: absence means deletion only in a COMPLETE, reconciled FULL collection from a source that promises full
  // snapshots. A partial, failed, unreconciled or windowed collection is never evidence of deletion.
  if (status === "COMPLETE" && mode === "FULL" && adapter.authoritativeSnapshot && reconciled) {
    const missing: { metric: string; sourceRecordId: string }[] = [];
    const rows = DpmsObservation.find({ tenant: tenant(), source: source._id, state: { $in: ["COMMITTED", "CURRENT"] }, supersededAtSeq: null, quality: { $ne: "WITHDRAWN" } }).select("metric sourceRecordId").lean().cursor({ batchSize: 2000 });
    for await (const r of rows) if (!ctx.seen.has(`${r.metric}|${r.sourceRecordId}`)) missing.push({ metric: r.metric, sourceRecordId: r.sourceRecordId });
    if (missing.length) {
      try { set["counts.withdrawn"] = await withdraw(ctx, missing, "Absent from a complete, reconciled full collection: deleted at the source"); }
      catch (e) { if (e instanceof FencedError) return (await DpmsCollectionBatch.findById(batch._id).lean())!; throw e; }
    }
  }
  // A4: the cursor this batch earned moves onto the source only when the batch commits (commit.ts).
  if (status === "COMPLETE" && mode !== "BACKFILL" && maxUpdated) set.cursorCandidate = maxUpdated;
  const fin = await DpmsCollectionBatch.updateOne({ _id: batch._id, status: "RUNNING", lockToken: ctx.lockToken }, { $set: set });
  if (!fin.matchedCount) return (await DpmsCollectionBatch.findById(batch._id).lean())!; // fenced off at the last moment
  const done = await evaluateBatch(batch._id);
  await dataAudit(null, "batch.finished", "batch", String(batch._id), null, { source: source.code, status: done.status, readiness: done.readiness, fetched: done.counts.fetched, staged: done.counts.staged, withdrawn: done.counts.withdrawn, quarantined: done.counts.quarantined }, done.readinessReasons.join("; "), done.batchId);
  return done;
}

/* ── Uploads and hand entry ───────────────────────────────────────────────── */

async function pushBatch(acc: Access, sourceId: string, adapterKey: string, records: RawRecord[], mode: "IMPORT" | "MANUAL", fileName = "") {
  if (!isId(sourceId)) throw httpError("Source not found", 404);
  const source = await DpmsDataSource.findOne({ _id: sourceId, tenant: tenant() }).lean();
  if (!source) throw httpError("Source not found", 404);
  await requireSource(acc, "datasource.sync", source);
  if (source.adapterKey !== adapterKey) throw httpError(mode === "IMPORT" ? "This source doesn't take this kind of file" : "This source doesn't take hand entry", 409);
  if (source.status !== "active") throw httpError(`The source is ${source.status}; only an active source takes data`, 409);
  const batch = await openBatch(source, { mode, trigger: mode === "IMPORT" ? "UPLOAD" : "ENTRY", needsVerification: true, fileName, reconciliation: { supported: false, sourceCount: null, collectedCount: null, matched: null, detail: "Uploaded and typed-in data can't be counted at a source: a second person verifies it instead" } }, { id: acc.principal.adminId, email: acc.principal.email });
  const ctx = await makeCtx(source, batch, true);
  try {
    for (let i = 0; i < records.length; i += 1000) {
      const { inc } = await takeRecords(ctx, records.slice(i, i + 1000));
      await bump(ctx, batch._id, { ...inc, pages: 1 });
    }
    await saveMetricCounts(ctx);
    await DpmsCollectionBatch.updateOne({ _id: batch._id, lockToken: ctx.lockToken }, { $set: { status: "COMPLETE", finishedAt: new Date() } });
  } catch (e) {
    await DpmsCollectionBatch.updateOne({ _id: batch._id, lockToken: ctx.lockToken }, { $set: { status: "FAILED", error: cleanError(e), finishedAt: new Date() } });
  }
  const done = await evaluateBatch(batch._id);
  await dataAudit(acc, mode === "IMPORT" ? "batch.uploaded" : "batch.entered", "batch", String(batch._id), null, { source: source.code, records: done.counts.fetched, readiness: done.readiness, file: fileName || undefined }, "", done.batchId);
  return done;
}

/** The file source's column mapping (Task 04B field mapping). */
async function columnMapOf(sourceId: string) {
  const { parseColumnMap } = await import("./adapters.js");
  const src = isId(sourceId) ? await DpmsDataSource.findOne({ _id: sourceId, tenant: tenant() }).select("config").lean() : null;
  return parseColumnMap((src?.config as Record<string, unknown> | undefined)?.columnMap).map;
}

/**
 * Data preview (Task 04B): reads a file, or the first page of a pull, and shows what each record would become,
 * without storing anything or opening a batch. At most 50 records.
 */
export async function previewSource(acc: Access, sourceId: string, input: { csv?: unknown; xlsxBase64?: unknown }) {
  const source = await loadSource(acc, sourceId, "datasource.sync");
  const adapter = adapterFor(source.adapterKey);
  if (!adapter) throw httpError("The source's adapter isn't available", 409);
  let records: RawRecord[] = [];
  const map = await columnMapOf(sourceId);
  if (input.csv != null || input.xlsxBase64 != null) {
    const { xlsxToRows, rowsToRecords, applyColumnMap, excelSerialDates } = await import("./adapters.js");
    let r: { records: RawRecord[]; problems: string[] };
    try { r = input.csv != null ? csvToRecords(String(input.csv), map) : rowsToRecords(excelSerialDates(applyColumnMap(xlsxToRows(Buffer.from(String(input.xlsxBase64), "base64")), map))); }
    catch (e) { return { records: [], problems: [(e as Error).message] }; }
    if (r.problems.length) return { records: [], problems: r.problems };
    records = r.records.slice(0, 50);
  } else {
    if (!adapter.pullable || !adapter.fetchPage) throw httpError("Preview a file source by sending the file", 422);
    if (!adapterAllowedHere(adapter)) throw httpError("This adapter isn't allowed on this server", 403);
    const usable = credentialUsable(source, adapter);
    if (!usable.ok) throw httpError(usable.reason, 409);
    const page = await adapter.fetchPage({ source, credential: () => resolveCredential(source.credentialRef) }, { mode: "FULL", cursor: null, pageSize: Math.min(50, source.sync?.pageSize ?? 50), since: null, from: null, to: null });
    records = page.records.slice(0, 50);
  }
  // A context for a batch that is never saved: nothing is written while normalising.
  const ctx = await makeCtx(source, new DpmsCollectionBatch({ tenant: tenant(), source: source._id, batchId: "PREVIEW" }) as unknown as IDpmsCollectionBatch, false);
  const rows = [];
  for (const rec of records) {
    const n = await normaliseRecord(ctx, rec);
    rows.push({ sourceRecordId: rec.sourceRecordId, metric: rec.metric, eventAt: rec.eventAt ?? null, outcome: n.ok ? { quality: n.obs.quality, value: n.obs.value, entity: n.obs.entity, company: n.obs.company, businessKey: n.obs.businessKey } : { problem: n.message, kind: n.kind } });
  }
  return { records: rows, problems: [], note: "Nothing was stored. At most 50 records are shown." };
}

export async function importCsv(acc: Access, sourceId: string, input: { fileName?: unknown; csv?: unknown }) {
  const text = String(input.csv ?? "");
  const { records, problems } = csvToRecords(text, await columnMapOf(sourceId));
  if (problems.length) throw httpError("The file can't be imported", 422, { problems });
  return pushBatch(acc, sourceId, "csv-file", records, "IMPORT", String(input.fileName ?? "upload.csv").slice(0, 200));
}

/** An Excel workbook (.xlsx, base64) in the same template as CSV: its first sheet is read as rows. */
export async function importExcel(acc: Access, sourceId: string, input: { fileName?: unknown; xlsxBase64?: unknown }) {
  const { xlsxToRows, rowsToRecords, applyColumnMap, excelSerialDates } = await import("./adapters.js");
  let rows: string[][];
  try { rows = excelSerialDates(applyColumnMap(xlsxToRows(Buffer.from(String(input.xlsxBase64 ?? ""), "base64")), await columnMapOf(sourceId))); }
  catch (e) { throw httpError(`The workbook can't be read: ${(e as Error).message}`, 422, { problems: [(e as Error).message] }); }
  const { records, problems } = rowsToRecords(rows);
  if (problems.length) throw httpError("The workbook can't be imported", 422, { problems });
  return pushBatch(acc, sourceId, "excel-file", records, "IMPORT", String(input.fileName ?? "upload.xlsx").slice(0, 200));
}

export async function enterManual(acc: Access, sourceId: string, input: { records?: unknown }) {
  if (!Array.isArray(input.records) || !input.records.length || input.records.length > 500) throw httpError("Send 1 to 500 records");
  const records = (input.records as Record<string, unknown>[]).map((r, i) => ({
    sourceRecordId: String(r.sourceRecordId ?? `manual-${Date.now()}-${i}`), metric: String(r.metric ?? "").toUpperCase(), eventAt: r.eventAt ? String(r.eventAt) : null,
    subject: r.subject as RawRecord["subject"], value: r.value, numerator: r.numerator, denominator: r.denominator,
    currency: r.currency ? String(r.currency) : null, unit: r.unit ? String(r.unit) : null, status: r.status ? String(r.status) : null,
    evidence: String(r.evidence ?? `entered by ${acc.principal.email}`), businessKey: r.businessKey ? String(r.businessKey) : null,
  }));
  return pushBatch(acc, sourceId, "manual-entry", records, "MANUAL");
}

/* ── People deciding about batches and exceptions ─────────────────────────── */

async function loadBatch(acc: Access, id: string, permission: string) {
  if (!isId(id)) throw httpError("Batch not found", 404);
  const b = await DpmsCollectionBatch.findOne({ _id: id, tenant: tenant() }).lean();
  if (!b) throw httpError("Batch not found", 404);
  const source = (await DpmsDataSource.findById(b.source).lean())!;
  await requireSource(acc, permission, source);
  return { b, source };
}

/**
 * A second person confirms an uploaded or typed-in batch: never whoever brought it in, and never somebody whose own
 * figures are in it.
 */
export async function verifyBatch(acc: Access, id: string, reason: unknown) {
  const { b } = await loadBatch(acc, id, "data.approve");
  if (!b.needsVerification) throw httpError("This batch doesn't need a person's verification", 409);
  if (b.readiness !== "AWAITING_VERIFICATION") throw httpError(b.readiness === "NOT_READY" ? `It isn't ready to verify: ${b.readinessReasons.join("; ")}` : `The batch is ${b.readiness.toLowerCase().replace("_", " ")}`, 409);
  if (String(b.startedBy) === acc.principal.adminId) {
    await denied(acc, "data.self_verify", { batch: b.batchId });
    throw httpError("Whoever brought data in can't verify it. Another person must.", 403);
  }
  const me = acc.principal.employee?.id ?? acc.principal.suggested?.id ?? null;
  if (me && (await DpmsObservation.exists({ tenant: tenant(), batch: b._id, entity: me }))) {
    await denied(acc, "data.verify_own_figures", { batch: b.batchId });
    throw httpError("The batch holds figures about you: somebody else must verify it", 403);
  }
  const why = reasonOf(reason);
  const res = await DpmsCollectionBatch.updateOne({ _id: b._id, verifiedAt: null }, { $set: { verifiedAt: new Date(), verifiedByEmail: acc.principal.email } });
  if (!res.modifiedCount) throw httpError("Somebody verified it at the same moment", 409);
  // The rows take the quality they were given before they waited for verification.
  for (const o of await DpmsObservation.find({ tenant: tenant(), batch: b._id, state: "STAGED", quality: "AWAITING_VERIFICATION" }).lean()) {
    const m = /^then:([A-Z_]+)\|(.*)$/s.exec(o.qualityNote);
    await DpmsObservation.updateOne({ _id: o._id, state: "STAGED" }, { $set: { quality: (m?.[1] ?? "VALID") as Quality, qualityNote: m?.[2] ?? "" } });
  }
  const done = await evaluateBatch(b._id);
  await dataAudit(acc, "batch.verified", "batch", id, { readiness: "AWAITING_VERIFICATION" }, { readiness: done.readiness }, why, b.batchId);
  return done;
}

/** Rejects a batch that hasn't counted yet: its staged rows are discarded and it never counts. */
export async function rejectBatch(acc: Access, id: string, reason: unknown) {
  const { b } = await loadBatch(acc, id, "data.approve");
  if (b.readiness === "READY") throw httpError("A batch that already counts can't be rejected; a correction comes as a new batch", 409);
  if (b.readiness === "REJECTED") throw httpError("Already rejected", 409);
  if (b.status === "RUNNING") throw httpError("The batch is still collecting", 409);
  const why = reasonOf(reason);
  // Conditional: a verification or commit at the same moment wins, and this rejection is refused.
  const r = await DpmsCollectionBatch.updateOne({ _id: b._id, readiness: b.readiness, commitSeq: null }, { $set: { readiness: "REJECTED", readinessReasons: [`Rejected by ${acc.principal.email}: ${why}`] } });
  if (!r.modifiedCount) throw httpError("The batch changed at the same moment. Reload it.", 409);
  await DpmsObservation.collection.updateMany({ tenant: tenant(), batch: b._id, state: "STAGED" }, { $set: { state: "DISCARDED", supersededAt: new Date() } });
  await closeExceptionsOf(b._id, `Batch rejected by ${acc.principal.email}: ${why}`, acc.principal.email);
  await dataAudit(acc, "batch.rejected", "batch", id, { readiness: b.readiness }, { readiness: "REJECTED" }, why, b.batchId);
  return { rejected: b.batchId };
}

/** Sets a record aside for good (it won't count), with a reason; the batch is then judged again. */
export async function ignoreException(acc: Access, id: string, reason: unknown) {
  if (!isId(id)) throw httpError("Exception not found", 404);
  const x = await DpmsDataException.findOne({ _id: id, tenant: tenant() }).lean();
  if (!x) throw httpError("Exception not found", 404);
  const source = (await DpmsDataSource.findById(x.source).lean())!;
  await requireSource(acc, "data.approve", source);
  const why = reasonOf(reason);
  const res = await DpmsDataException.updateOne({ _id: x._id, status: "OPEN" }, { $set: { status: "IGNORED", resolvedByEmail: acc.principal.email, resolvedAt: new Date(), resolution: why } });
  if (!res.modifiedCount) throw httpError("It isn't open any more", 409);
  await dataAudit(acc, "exception.ignored", "data_exception", id, { status: "OPEN" }, { status: "IGNORED", kind: x.kind, record: x.sourceRecordId }, why);
  return evaluateBatch(x.batch);
}

/**
 * Processes a batch's set-aside records again, after the cause is fixed (a mapping verified, a rate added). Those
 * that now normalise are staged and their exceptions resolved; the batch is judged again.
 */
export async function reprocessBatch(acc: Access, id: string) {
  const { b, source } = await loadBatch(acc, id, "datasource.sync");
  if (b.readiness === "READY" || b.readiness === "REJECTED") throw httpError(`A ${b.readiness.toLowerCase()} batch isn't reprocessed; collect again instead`, 409);
  const ctx = await makeCtx(source, b, b.needsVerification && !b.verifiedAt);
  ctx.lockToken = ""; // the batch has finished collecting; reprocessing is a person's action on it
  // What this batch already staged counts as seen, so a reprocessed record can't duplicate it.
  for (const o of await DpmsObservation.find({ tenant: tenant(), batch: b._id }).select("metric sourceRecordId contentHash").lean()) ctx.seen.set(`${o.metric}|${o.sourceRecordId}`, o.contentHash);
  let resolved = 0;
  const open = await DpmsDataException.find({ tenant: tenant(), batch: b._id, status: "OPEN", record: { $ne: null } }).lean();
  const placed: { x: (typeof open)[number]; rec: RawRecord; n: Extract<Normalised, { ok: true }> }[] = [];
  for (const x of open) {
    if (x.kind === "INVALID_VALUE" || x.kind === "DUPLICATE_CONFLICT") continue; // a person decides these: ignore, or correct at the source
    const rec = x.record as unknown as RawRecord;
    const n = await normaliseRecord(ctx, rec);
    if (!n.ok) {
      // Still can't be placed, but for another reason now (e.g. identity verified, yet no assignment that day): the
      // exception says the new reason, and the old one is closed with a note, so nobody chases a fixed cause.
      if (n.kind !== x.kind) {
        await DpmsDataException.updateOne({ _id: x._id, status: "OPEN" }, { $set: { status: "RESOLVED", resolvedByEmail: acc.principal.email, resolvedAt: new Date(), resolution: `Reprocessed: now set aside as ${n.kind}` } });
        await DpmsDataException.create(exceptionDoc(ctx, rec, n));
      }
      continue;
    }
    placed.push({ x, rec, n });
  }
  const outcomes = await stagePage(ctx, placed.map(({ rec, n }) => ({ rec, n })));
  const inc: Partial<Counts> = { quarantined: 0, staged: 0, corrected: 0, unchanged: 0 };
  for (let i = 0; i < placed.length; i++) {
    const o = outcomes[i];
    if (o === "duplicate" || o === "conflict") continue;
    await DpmsDataException.updateOne({ _id: placed[i].x._id, status: "OPEN" }, { $set: { status: "RESOLVED", resolvedByEmail: acc.principal.email, resolvedAt: new Date(), resolution: o === "unchanged" ? "Reprocessed: the same value already counts" : "Reprocessed after the cause was fixed" } });
    inc.quarantined!--;
    if (o === "corrected") inc.corrected!++; else if (o === "staged") inc.staged!++; else inc.unchanged!++;
    countMetric(ctx, placed[i].n.obs.metric, "placed");
    resolved++;
  }
  await bump(null, b._id, inc);
  await saveMetricCounts(ctx);
  const done = await evaluateBatch(b._id);
  await dataAudit(acc, "batch.reprocessed", "batch", id, null, { resolved, readiness: done.readiness }, "", b.batchId);
  return { batch: done, resolved };
}

/**
 * Accepts a metric's coverage gap in a READY batch (A5): records were excluded (exceptions set aside for good), and a
 * person with data.approve, not whoever collected it, decides the metric is still fit for official assessment.
 * Without this, the batch's values for that metric are visible but never official.
 */
export async function acceptCoverage(acc: Access, id: string, metric: string, reason: unknown) {
  const { b } = await loadBatch(acc, id, "data.approve");
  if (String(b.startedBy) === acc.principal.adminId) {
    await denied(acc, "data.self_accept_coverage", { batch: b.batchId, metric });
    throw httpError("Whoever collected the data can't accept its gaps. Another person must.", 403);
  }
  const c = (b.metricCoverage ?? []).find((x) => x.metric === metric);
  if (!c) throw httpError("That metric isn't in this batch", 404);
  if (c.status !== "INCOMPLETE") throw httpError(`Its coverage is ${c.status.toLowerCase()}`, 409);
  const why = reasonOf(reason, 10);
  // $elemMatch: both conditions on the same element, so the positional $ is that metric's entry and no other.
  const r = await DpmsCollectionBatch.updateOne({ _id: b._id, metricCoverage: { $elemMatch: { metric, status: "INCOMPLETE" } } }, {
    $set: { "metricCoverage.$.status": "ACCEPTED", "metricCoverage.$.acceptedByEmail": acc.principal.email, "metricCoverage.$.acceptReason": why },
  });
  if (!r.modifiedCount) throw httpError("Somebody changed it at the same moment", 409);
  await dataAudit(acc, "coverage.accepted", "batch", id, { metric, status: "INCOMPLETE", excluded: c.excluded }, { metric, status: "ACCEPTED", reasons: JSON.stringify(c.reasons) }, why, b.batchId);
  return { accepted: metric, excluded: c.excluded };
}

/* ── Schedule ─────────────────────────────────────────────────────────────── */

const DUBAI = 4 * 3_600_000;
/** Active pullable sources whose daily time (Dubai) has passed today with no scheduled batch since. */
export async function dueSources(now = new Date()) {
  const local = new Date(now.getTime() + DUBAI);
  const out: IDpmsDataSource[] = [];
  for (const s of await DpmsDataSource.find({ tenant: tenant(), status: "active", "sync.schedule": "daily" }).lean()) {
    const a = adapterFor(s.adapterKey);
    if (!a?.pullable || !adapterAllowedHere(a)) continue;
    const [h, m] = s.sync.time.split(":").map(Number);
    const slot = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), h, m) - DUBAI);
    if (now < slot) continue;
    if (await DpmsCollectionBatch.exists({ tenant: tenant(), source: s._id, trigger: "SCHEDULE", startedAt: { $gte: slot } })) continue;
    out.push(s);
  }
  return out;
}

/** Collection on schedule. Off unless DPMS_DATA_WORKER=true: nothing is collected automatically until approved. */
export function startDataWorker() {
  if (process.env.NODE_ENV === "test") return;
  // Recovery runs on every start, worker or not (A3, A4, A7): finishes interrupted commits, opens the watermark over
  // them, and closes collections whose worker stopped heart-beating.
  void (async () => {
    try { await recoverCommits(); await recoverCollections(); } catch (e) { console.error("📥 DPMS data recovery:", cleanError(e)); }
  })();
  if (process.env.DPMS_DATA_WORKER !== "true") return;
  console.log("📥 DPMS data collection on schedule is on");
  const tick = async () => {
    try {
      await recoverCommits();
      await recoverCollections();
      for (const s of await dueSources()) await collect(null, String(s._id), { trigger: "SCHEDULE" }).catch((e) => console.error(`📥 ${s.code}:`, cleanError(e)));
      const { evaluateAlerts } = await import("./alerts.js");
      await evaluateAlerts();
    } catch (e) { console.error("📥 DPMS data schedule:", cleanError(e)); }
  };
  setInterval(tick, 5 * 60 * 1000).unref?.();
}

/* ── Re-attribution after a mapping correction (A10) ──────────────────────── */

/**
 * After a historical mapping correction, re-places a source's committed values for a range of days with the mappings
 * in force now. Values whose person, unit or company changes become new revisions (corrections) in one batch, judged
 * and committed like any other; nothing else changes. Earlier snapshots keep the old attribution (A6).
 */
export async function reattribute(acc: Access, sourceId: string, input: { from?: unknown; to?: unknown; reason?: unknown }) {
  if (!isId(sourceId)) throw httpError("Source not found", 404);
  const source = await DpmsDataSource.findOne({ _id: sourceId, tenant: tenant() }).lean();
  if (!source) throw httpError("Source not found", 404);
  await requireSource(acc, "datasource.sync", source);
  const from = String(input.from ?? ""), to = String(input.to ?? "");
  if (!DAY.test(from) || !DAY.test(to) || to < from) throw httpError("Give the days to re-attribute: from and to, YYYY-MM-DD");
  const why = reasonOf(input.reason);
  const batch = await openBatch(source, { mode: "REATTRIBUTE", trigger: "MANUAL", window: { since: null, from: startOfDubaiDay(from), to: startOfDubaiDay(to) }, reconciliation: { supported: false, sourceCount: null, collectedCount: null, matched: null, detail: "Re-attribution of values already collected" } }, { id: acc.principal.adminId, email: acc.principal.email });
  const ctx = await makeCtx(source, batch, false);
  try {
    const cursor = DpmsObservation.find({ tenant: tenant(), source: source._id, state: { $in: ["COMMITTED", "CURRENT"] }, supersededAtSeq: null, quality: { $ne: "WITHDRAWN" }, day: { $gte: from, $lte: to }, subject: { $ne: null } }).select("subject").lean().cursor({ batchSize: 1000 });
    let page: RawRecord[] = [];
    const flush = async () => { if (!page.length) return; const { inc } = await takeRecords(ctx, page); await bump(ctx, batch._id, { ...inc, pages: 1 }); page = []; };
    for await (const o of cursor) {
      const r = o.subject as unknown as RawRecord;
      page.push({ ...r, evidence: `re-attributed: ${why}`.slice(0, 200) });
      if (page.length >= 1000) await flush();
    }
    await flush();
    await saveMetricCounts(ctx);
    await DpmsCollectionBatch.updateOne({ _id: batch._id, lockToken: ctx.lockToken }, { $set: { status: "COMPLETE", finishedAt: new Date() } });
  } catch (e) {
    await DpmsCollectionBatch.updateOne({ _id: batch._id, lockToken: ctx.lockToken }, { $set: { status: "FAILED", error: cleanError(e), finishedAt: new Date() } });
  }
  const done = await evaluateBatch(batch._id);
  await dataAudit(acc, "batch.reattributed", "batch", String(batch._id), null, { source: source.code, from, to, corrected: done.counts.corrected, readiness: done.readiness }, why, done.batchId);
  return done;
}
