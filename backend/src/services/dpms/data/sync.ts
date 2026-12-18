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
import { createHash } from "node:crypto";
import { DpmsOrgUnit, DpmsOrgLink } from "../../../models/dpms/orgModels.js";
import { DpmsAssignment } from "../../../models/dpms/peopleModels.js";
import {
  DpmsCollectionBatch, DpmsCurrency, DpmsDataException, DpmsDataSource, DpmsObservation,
  type ExceptionKind, type IDpmsCollectionBatch, type IDpmsDataSource, type IDpmsObservation, type Quality,
} from "../../../models/dpms/dataModels.js";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";
import { resolveFor } from "../policy/service.js";
import { adapterAllowedHere, adapterFor, cleanError, csvToRecords, resolveCredential, type PageRequest, type RawRecord, type SourceAdapter } from "./adapters.js";
import { DAY, dataAudit, httpError, isId, oid, reasonOf, requireSource, startOfDubaiDay, tenant } from "./common.js";
import { resolveCampaign, resolveIdentity, resolveOrg, suggestIdentity } from "./mappings.js";
import { canonicalDecimal, compareDecimal, convertToBaseMinor, dayIn, decimalPlaces, isBusinessDay, isNegative, isZero, monthBounds, ratioDecimal, toMinorUnits } from "./normalize.js";
import { dataSettings, metricAt, rateOn } from "./registry.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const STALE_LOCK_MS = 15 * 60 * 1000;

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
}

async function makeCtx(source: IDpmsDataSource, batch: IDpmsCollectionBatch, pending: boolean): Promise<Ctx> {
  const s = await dataSettings();
  const weekends = new Map(s.companyWeekends.map((c) => [String(c.company), c.weekend]));
  const currencies = await DpmsCurrency.find({ tenant: tenant(), active: true }).lean();
  return {
    source, batch, collectedAt: new Date(), base: s.baseCurrency,
    weekendOf: (c) => weekends.get(c) ?? s.defaultWeekend,
    tz: new Map(), links: null, units: new Map(),
    exponents: new Map(currencies.map((c) => [c.code, c.exponent])),
    seen: new Map(), pending,
  };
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
  const metric = await metricAt(String(rec.metric ?? "").toUpperCase(), at);
  if (!metric) {
    const exists = await (await import("../../../models/dpms/dataModels.js")).DpmsMetricVersion.exists({ tenant: tenant(), code: String(rec.metric ?? "").toUpperCase(), status: { $ne: "draft" } });
    return exists ? fail("METRIC_NOT_IN_FORCE", `No version of ${rec.metric} was in force on that date`) : fail("UNKNOWN_METRIC", `${rec.metric || "(no metric)"} isn't a published metric`);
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
  const dimensions = { branch: "", brand: "", businessUnit: "", adAccountId: "", campaignId: "" };
  const employeeAt = async (employee: string): Promise<Normalised | null> => {
    const a = await DpmsAssignment.findOne({ tenant: tenant(), employee, supersededAt: null, validFrom: { $lte: at }, $or: [{ validTo: null }, { validTo: { $gt: at } }] }).lean();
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
    const r = await resolveIdentity(ctx.source.sourceSystem, rec.subject.externalId, at);
    if (r.status === "VERIFIED") {
      hrmsId = r.hrmsId;
      const f = await employeeAt(r.employee);
      if (f) return f;
    } else if (r.status === "PROPOSED") {
      return fail("IDENTITY_AWAITING_VERIFICATION", `${ctx.source.sourceSystem} user ${rec.subject.externalId} has a proposed mapping waiting for a person to verify it`);
    } else {
      const s = await suggestIdentity(ctx.source.sourceSystem, rec.subject);
      if (s === "PROPOSED") return fail("IDENTITY_AWAITING_VERIFICATION", `${ctx.source.sourceSystem} user ${rec.subject.externalId} matches an employee by email; the mapping is proposed and waits for a person to verify it`);
      if (s === "AMBIGUOUS") return fail("AMBIGUOUS_EMPLOYEE", `More than one employee has the email of ${ctx.source.sourceSystem} user ${rec.subject.externalId}`);
      return fail("UNMATCHED_EMPLOYEE", `${ctx.source.sourceSystem} user ${rec.subject.externalId} isn't mapped to an HRMS employee`);
    }
  } else if (metric.attribution === "CAMPAIGN") {
    if (rec.subject?.kind !== "CAMPAIGN" || !rec.subject.adAccountId) return fail("UNMAPPED_CAMPAIGN", "The record doesn't name its advertising account");
    dimensions.adAccountId = rec.subject.adAccountId;
    dimensions.campaignId = rec.subject.campaignId ?? "";
    const owner = await resolveCampaign(ctx.source.sourceSystem, rec.subject.adAccountId, rec.subject.campaignId ?? "", at);
    if (!owner) return fail("UNMAPPED_CAMPAIGN", `Account ${rec.subject.adAccountId}${rec.subject.campaignId ? `, campaign ${rec.subject.campaignId}` : ""} has no owner on that date`);
    const f = owner.ownerType === "EMPLOYEE" ? await employeeAt(String(owner.owner)) : await unitOwner(String(owner.owner));
    if (f) return f;
  } else {
    if (rec.subject?.kind !== "ORG" || !rec.subject.value) return fail("UNMAPPED_ORG", "The record doesn't name its unit");
    const m = await resolveOrg(ctx.source.sourceSystem, rec.subject.orgKind, rec.subject.value, at);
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
    const m = await resolveOrg(ctx.source.sourceSystem, kind, v, at);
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
        const exp = ctx.exponents.get(cur);
        const baseExp = ctx.exponents.get(ctx.base);
        if (exp === undefined || baseExp === undefined) return fail("UNKNOWN_CURRENCY", `${cur} isn't a currency DPMS is set up for`, company);
        let minor: number;
        try { minor = toMinorUnits(value, exp); } catch { invalid(`More precision than ${cur} has (${exp} decimal places)`); minor = 0; }
        if ((quality as Quality) !== "INVALID") {
          native = { currency: cur, amountMinor: minor };
          if (cur === ctx.base) base = { currency: cur, amountMinor: minor, rate: "1", rateId: null, rateDay: day, direction: "SAME_CURRENCY" };
          else {
            const r = await rateOn(cur, ctx.base, day);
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
    contentHash: "",
  };
  obs.contentHash = createHash("sha256").update(JSON.stringify([
    obs.metricVersion, obs.entityType, String(obs.entity), obs.day, obs.periodEnd, obs.value, obs.numerator, obs.denominator, obs.unit,
    native, base ? [base.currency, base.amountMinor, base.rate] : null, obs.quality, obs.dimensions,
  ])).digest("hex");
  if (obs.sourceTimestamp && Number.isNaN(obs.sourceTimestamp.getTime())) obs.sourceTimestamp = null;
  return { ok: true, obs: obs as never };
}

/* ── Taking records into a batch ──────────────────────────────────────────── */

const MIN_RECORD_KEYS = (r: RawRecord) => ({
  sourceRecordId: r.sourceRecordId, metric: r.metric, eventAt: r.eventAt, subject: r.subject, value: r.value ?? null,
  numerator: r.numerator ?? null, denominator: r.denominator ?? null, currency: r.currency ?? null, unit: r.unit ?? null,
  status: r.status ?? null, dimensions: r.dimensions ?? null, sourceUpdatedAt: r.sourceUpdatedAt ?? null, asOf: r.asOf ?? null, evidence: r.evidence ?? "",
});

async function bump(batchId: mongoose.Types.ObjectId, inc: Partial<Record<keyof IDpmsCollectionBatch["counts"], number>>, extra: Record<string, unknown> = {}) {
  const $inc = Object.fromEntries(Object.entries(inc).map(([k, v]) => [`counts.${k}`, v]));
  await DpmsCollectionBatch.updateOne({ _id: batchId }, { $inc, $set: { heartbeatAt: new Date(), ...extra } });
}

async function setAside(ctx: Ctx, rec: RawRecord | null, n: { kind: ExceptionKind; message: string; company?: string | null; metric?: string }) {
  await DpmsDataException.create({
    tenant: tenant(), batch: ctx.batch._id, source: ctx.source._id, sourceCode: ctx.source.code, company: n.company ? oid(n.company) : null,
    sourceRecordId: rec?.sourceRecordId ?? "", metric: String(n.metric ?? rec?.metric ?? ""), kind: n.kind, message: n.message,
    record: rec ? MIN_RECORD_KEYS(rec) : null, status: "OPEN",
  });
}

/** Stages one normalised record: unchanged if it equals the current value, a new revision otherwise. */
async function stage(ctx: Ctx, rec: RawRecord, n: Extract<Normalised, { ok: true }>): Promise<"staged" | "corrected" | "unchanged" | "duplicate" | "conflict"> {
  const key = `${n.obs.metric}|${rec.sourceRecordId}`;
  const prior = ctx.seen.get(key);
  if (prior !== undefined) return prior === n.obs.contentHash ? "duplicate" : "conflict";
  ctx.seen.set(key, n.obs.contentHash);
  const where = { tenant: tenant(), source: ctx.source._id, metric: n.obs.metric, sourceRecordId: rec.sourceRecordId };
  const current = await DpmsObservation.findOne({ ...where, state: "CURRENT" }).lean();
  if (current && current.contentHash === n.obs.contentHash) return "unchanged";
  const last = await DpmsObservation.findOne(where).sort({ revision: -1 }).select("revision").lean();
  const quality = ctx.pending ? "AWAITING_VERIFICATION" : n.obs.quality;
  const qualityNote = ctx.pending ? `then:${n.obs.quality}|${n.obs.qualityNote}` : n.obs.qualityNote;
  await DpmsObservation.create({
    ...n.obs, quality, qualityNote, batch: ctx.batch._id, collectedAt: ctx.collectedAt,
    revision: (last?.revision ?? 0) + 1, state: "STAGED", supersedes: current?._id ?? null,
  });
  return current ? "corrected" : "staged";
}

async function takeRecords(ctx: Ctx, records: RawRecord[]) {
  const inc = { fetched: 0, staged: 0, unchanged: 0, corrected: 0, duplicates: 0, quarantined: 0, missing: 0, invalid: 0 };
  let maxUpdated: Date | null = null;
  for (const rec of records) {
    inc.fetched++;
    const u = rec?.sourceUpdatedAt ? new Date(rec.sourceUpdatedAt) : null;
    if (u && !Number.isNaN(u.getTime()) && (!maxUpdated || u > maxUpdated)) maxUpdated = u;
    let n: Normalised;
    try { n = await normaliseRecord(ctx, rec); }
    catch (e) { n = { ok: false, kind: "INVALID_VALUE", message: cleanError(e).slice(0, 300) }; }
    if (!n.ok) { await setAside(ctx, rec, n); inc.quarantined++; continue; }
    const r = await stage(ctx, rec, n);
    if (r === "duplicate") { inc.duplicates++; continue; }
    if (r === "conflict") { await setAside(ctx, rec, { kind: "DUPLICATE_CONFLICT", message: "The batch holds two different versions of this record", company: recordCompany(n), metric: n.obs.metric }); inc.quarantined++; continue; }
    if (r === "unchanged") { inc.unchanged++; continue; }
    if (r === "corrected") inc.corrected++; else inc.staged++;
    if (n.obs.quality === "MISSING") inc.missing++;
    if (n.obs.quality === "INVALID") {
      inc.invalid++;
      await setAside(ctx, rec, { kind: "INVALID_VALUE", message: n.obs.qualityNote || "The value isn't valid", company: recordCompany(n), metric: n.obs.metric });
    }
  }
  return { inc, maxUpdated };
}

/* ── Opening and finishing batches ────────────────────────────────────────── */

let batchSeq = 0;
const newBatchId = () => `B-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${(++batchSeq % 1000).toString().padStart(3, "0")}${Math.floor(Math.random() * 1000).toString().padStart(3, "0")}`;

async function openBatch(source: IDpmsDataSource, fields: Partial<IDpmsCollectionBatch>, by: { id: string | null; email: string }) {
  const doc = () => ({
    tenant: tenant(), batchId: newBatchId(), source: source._id, sourceCode: source.code, sourceVersion: source.version,
    status: "RUNNING" as const, readiness: "NOT_READY" as const, startedAt: new Date(), heartbeatAt: new Date(),
    startedBy: by.id && mongoose.isValidObjectId(by.id) ? oid(by.id) : null, startedByEmail: by.email, ...fields,
  });
  try {
    return (await DpmsCollectionBatch.create(doc())).toObject();
  } catch (e) {
    if ((e as { code?: number }).code !== 11000) throw e;
    // Another collection holds the lock. One abandoned for 15 minutes (a crashed server) is closed as failed.
    const running = await DpmsCollectionBatch.findOne({ tenant: tenant(), source: source._id, status: "RUNNING" }).lean();
    if (running && Date.now() - running.heartbeatAt.getTime() > STALE_LOCK_MS) {
      await DpmsCollectionBatch.updateOne({ _id: running._id, status: "RUNNING" }, { $set: { status: "FAILED", readiness: "REJECTED", error: "Abandoned: no progress for 15 minutes", finishedAt: new Date(), readinessReasons: ["The collection stopped without finishing"] } });
      // Its staged rows stay STAGED: they never count.
      return (await DpmsCollectionBatch.create(doc())).toObject();
    }
    throw httpError(`${source.code} is already collecting (batch ${running?.batchId ?? "?"}). One collection at a time.`, 409);
  }
}

/**
 * Decides a finished batch's readiness, and promotes it if READY. Reasons are kept, so a person can see why a
 * batch doesn't count.
 */
export async function evaluateBatch(batchId: mongoose.Types.ObjectId): Promise<IDpmsCollectionBatch> {
  const b = (await DpmsCollectionBatch.findById(batchId).lean())!;
  if (b.readiness === "READY" || b.readiness === "REJECTED") return b;
  const reasons: string[] = [];
  let readiness: IDpmsCollectionBatch["readiness"];
  if (b.status === "RUNNING") return b;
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
  await DpmsCollectionBatch.updateOne({ _id: b._id }, { $set: { readiness, readinessReasons: reasons } });
  if (readiness === "READY") await promote(b._id);
  return (await DpmsCollectionBatch.findById(b._id).lean())!;
}

/**
 * Makes a READY batch's staged rows current, each replacing the current revision of its record. A row collected
 * earlier than the current one (a slow verification overtaken by a later collection) doesn't overwrite newer data:
 * it is kept as superseded.
 */
async function promote(batchId: mongoose.Types.ObjectId) {
  const staged = await DpmsObservation.find({ tenant: tenant(), batch: batchId, state: "STAGED" }).lean();
  for (const s of staged) {
    const current = await DpmsObservation.findOne({ tenant: tenant(), source: s.source, metric: s.metric, sourceRecordId: s.sourceRecordId, state: "CURRENT" }).lean();
    if (current && current.collectedAt > s.collectedAt) {
      await DpmsObservation.updateOne({ _id: s._id, state: "STAGED" }, { $set: { state: "SUPERSEDED", supersededBy: current._id, supersededAt: new Date() } });
      continue;
    }
    if (current) await DpmsObservation.updateOne({ _id: current._id, state: "CURRENT" }, { $set: { state: "SUPERSEDED", supersededBy: s._id, supersededAt: new Date() } });
    try {
      await DpmsObservation.updateOne({ _id: s._id, state: "STAGED" }, { $set: { state: "CURRENT" } });
    } catch (e) {
      if ((e as { code?: number }).code !== 11000) throw e;
      // Somebody else's row became current between the two steps: this one stays history.
      await DpmsObservation.updateOne({ _id: s._id, state: "STAGED" }, { $set: { state: "SUPERSEDED", supersededAt: new Date() } });
    }
  }
  await DpmsCollectionBatch.updateOne({ _id: batchId }, { $set: { promotedAt: new Date() } });
}

/* ── Pulling from a source ────────────────────────────────────────────────── */

export interface CollectOptions { mode?: "INCREMENTAL" | "FULL" | "BACKFILL"; from?: string; to?: string; trigger?: "MANUAL" | "SCHEDULE" }

async function prepareCollection(source: IDpmsDataSource, opts: CollectOptions) {
  const adapter = adapterFor(source.adapterKey);
  if (!adapter) throw httpError("The source's adapter isn't available", 409);
  if (!adapterAllowedHere(adapter)) throw httpError(`${adapter.label} can't run on a production server`, 409);
  if (!adapter.pullable || !adapter.fetchPage) throw httpError("This source's data is uploaded or entered by people, not collected", 409);
  if (source.status !== "active") throw httpError(`The source is ${source.status}; only an active source collects`, 409);
  const mode = opts.mode ?? source.sync.defaultMode;
  let from: Date | null = null, to: Date | null = null;
  if (mode === "BACKFILL") {
    if (!opts.from || !opts.to || !DAY.test(opts.from) || !DAY.test(opts.to)) throw httpError("A backfill needs from and to dates, YYYY-MM-DD");
    from = startOfDubaiDay(opts.from); to = startOfDubaiDay(opts.to);
    if (to <= from) throw httpError("The backfill's end must be after its start");
    if ((to.getTime() - from.getTime()) / 86_400_000 > source.sync.backfillMaxDays) throw httpError(`A backfill covers at most ${source.sync.backfillMaxDays} days`);
  }
  const since = mode === "INCREMENTAL" ? source.cursor.since : null;
  return { adapter, req: { mode, since, from, to, cursor: null, pageSize: source.sync.pageSize } as PageRequest };
}

/** Opens a batch and collects in the background; returns the batch at once. */
export async function startCollection(acc: Access | null, sourceId: string, opts: CollectOptions) {
  const { source, adapter, req, batch } = await beginCollection(acc, sourceId, opts);
  void runPull(source, adapter, req, batch).catch((e) => console.error("📥 DPMS collection crashed:", cleanError(e)));
  return batch;
}

/** The same, waiting for the collection to finish (the checks and the scheduler). */
export async function collect(acc: Access | null, sourceId: string, opts: CollectOptions) {
  const { source, adapter, req, batch } = await beginCollection(acc, sourceId, opts);
  return runPull(source, adapter, req, batch);
}

async function beginCollection(acc: Access | null, sourceId: string, opts: CollectOptions) {
  if (!isId(sourceId)) throw httpError("Source not found", 404);
  const source = await DpmsDataSource.findOne({ _id: sourceId, tenant: tenant() }).lean();
  if (!source) throw httpError("Source not found", 404);
  if (acc) await requireSource(acc, "datasource.sync", source);
  const { adapter, req } = await prepareCollection(source, opts);
  const batch = await openBatch(source, {
    mode: req.mode, trigger: opts.trigger ?? "MANUAL", window: { since: req.since, from: req.from, to: req.to },
    reconciliation: { supported: adapter.reconcilable, sourceCount: null, collectedCount: null, matched: null, detail: "" },
  }, { id: acc?.principal.adminId ?? null, email: acc?.principal.email ?? "schedule" });
  await dataAudit(acc, "batch.started", "batch", String(batch._id), null, { source: source.code, mode: req.mode, trigger: batch.trigger }, "", batch.batchId);
  return { source, adapter, req, batch };
}

async function runPull(source: IDpmsDataSource, adapter: SourceAdapter, req: PageRequest, batch: IDpmsCollectionBatch): Promise<IDpmsCollectionBatch> {
  const ctx = await makeCtx(source, batch, false);
  const credential = () => resolveCredential(source.credentialRef);
  const actx = { source, credential };
  const gap = 60_000 / source.sync.rateLimitPerMinute;
  let lastCall = 0, pages = 0, cursor: string | null = null;
  let maxUpdated: Date | null = null;
  let status: IDpmsCollectionBatch["status"] = "COMPLETE";
  let error = "";
  try {
    do {
      // Rate limit: no two page requests closer than the source allows.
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
          await bump(batch._id, { retries: 1 });
          await sleep(source.sync.retryBaseMs * 2 ** attempt);
        }
      }
      pages++;
      const { inc, maxUpdated: m } = await takeRecords(ctx, page.records);
      if (m && (!maxUpdated || m > maxUpdated)) maxUpdated = m;
      await bump(batch._id, { ...inc, pages: 1 });
      cursor = page.nextCursor;
      if (pages > 10_000) throw httpError("More than 10,000 pages: stopped", 502);
    } while (cursor);
  } catch (e) {
    status = pages > 0 ? "PARTIAL" : "FAILED";
    error = cleanError(e, [credential()]);
  }
  const set: Record<string, unknown> = { status, error, finishedAt: new Date(), maxSourceUpdatedAt: maxUpdated };
  if (status === "COMPLETE" && adapter.reconcilable && adapter.count) {
    try {
      const sourceCount = await adapter.count(actx, req);
      const fresh = (await DpmsCollectionBatch.findById(batch._id).lean())!;
      const collected = fresh.counts.fetched - fresh.counts.duplicates;
      set.reconciliation = { supported: true, sourceCount, collectedCount: collected, matched: sourceCount === collected, detail: sourceCount === collected ? "The source's count matches what was collected" : "The source's count differs from what was collected" };
    } catch (e) {
      set.reconciliation = { supported: true, sourceCount: null, collectedCount: null, matched: false, detail: `The source couldn't be counted: ${cleanError(e, [credential()])}` };
    }
  }
  await DpmsCollectionBatch.updateOne({ _id: batch._id }, { $set: set });
  // Incremental collection resumes after what a complete batch saw; a partial or failed one doesn't move it.
  if (status === "COMPLETE" && req.mode !== "BACKFILL" && maxUpdated) {
    await DpmsDataSource.updateOne({ _id: source._id, $or: [{ "cursor.since": null }, { "cursor.since": { $lt: maxUpdated } }] }, { $set: { "cursor.since": maxUpdated } });
  }
  const done = await evaluateBatch(batch._id);
  await dataAudit(null, "batch.finished", "batch", String(batch._id), null, { source: source.code, status: done.status, readiness: done.readiness, fetched: done.counts.fetched, staged: done.counts.staged, quarantined: done.counts.quarantined }, done.readinessReasons.join("; "), done.batchId);
  return done;
}

/* ── Uploads and hand entry ───────────────────────────────────────────────── */

async function pushBatch(acc: Access, sourceId: string, adapterKey: string, records: RawRecord[], mode: "IMPORT" | "MANUAL", fileName = "") {
  if (!isId(sourceId)) throw httpError("Source not found", 404);
  const source = await DpmsDataSource.findOne({ _id: sourceId, tenant: tenant() }).lean();
  if (!source) throw httpError("Source not found", 404);
  await requireSource(acc, "datasource.sync", source);
  if (source.adapterKey !== adapterKey) throw httpError(mode === "IMPORT" ? "This source doesn't take file uploads" : "This source doesn't take hand entry", 409);
  if (source.status !== "active") throw httpError(`The source is ${source.status}; only an active source takes data`, 409);
  const batch = await openBatch(source, { mode, trigger: mode === "IMPORT" ? "UPLOAD" : "ENTRY", needsVerification: true, fileName, reconciliation: { supported: false, sourceCount: null, collectedCount: null, matched: null, detail: "Uploaded and typed-in data can't be counted at a source: a second person verifies it instead" } }, { id: acc.principal.adminId, email: acc.principal.email });
  try {
    const ctx = await makeCtx(source, batch, true);
    const { inc } = await takeRecords(ctx, records);
    await bump(batch._id, { ...inc, pages: 1 }, { status: "COMPLETE", finishedAt: new Date() });
  } catch (e) {
    await DpmsCollectionBatch.updateOne({ _id: batch._id }, { $set: { status: "FAILED", error: cleanError(e), finishedAt: new Date() } });
  }
  const done = await evaluateBatch(batch._id);
  await dataAudit(acc, mode === "IMPORT" ? "batch.uploaded" : "batch.entered", "batch", String(batch._id), null, { source: source.code, records: done.counts.fetched, readiness: done.readiness, file: fileName || undefined }, "", done.batchId);
  return done;
}

export async function importCsv(acc: Access, sourceId: string, input: { fileName?: unknown; csv?: unknown }) {
  const text = String(input.csv ?? "");
  const { records, problems } = csvToRecords(text);
  if (problems.length) throw httpError("The file can't be imported", 422, { problems });
  return pushBatch(acc, sourceId, "csv-file", records, "IMPORT", String(input.fileName ?? "upload.csv").slice(0, 200));
}

export async function enterManual(acc: Access, sourceId: string, input: { records?: unknown }) {
  if (!Array.isArray(input.records) || !input.records.length || input.records.length > 500) throw httpError("Send 1 to 500 records");
  const records = (input.records as Record<string, unknown>[]).map((r, i) => ({
    sourceRecordId: String(r.sourceRecordId ?? `manual-${Date.now()}-${i}`), metric: String(r.metric ?? "").toUpperCase(), eventAt: r.eventAt ? String(r.eventAt) : null,
    subject: r.subject as RawRecord["subject"], value: r.value, numerator: r.numerator, denominator: r.denominator,
    currency: r.currency ? String(r.currency) : null, unit: r.unit ? String(r.unit) : null, status: r.status ? String(r.status) : null,
    evidence: String(r.evidence ?? `entered by ${acc.principal.email}`),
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
  await DpmsCollectionBatch.updateOne({ _id: b._id }, { $set: { readiness: "REJECTED", readinessReasons: [`Rejected by ${acc.principal.email}: ${why}`] } });
  for (const o of await DpmsObservation.find({ tenant: tenant(), batch: b._id, state: "STAGED" }).select("_id").lean()) {
    await DpmsObservation.updateOne({ _id: o._id, state: "STAGED" }, { $set: { state: "DISCARDED", supersededAt: new Date() } });
  }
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
  // What this batch already staged counts as seen, so a reprocessed record can't duplicate it.
  for (const o of await DpmsObservation.find({ tenant: tenant(), batch: b._id }).select("metric sourceRecordId contentHash").lean()) ctx.seen.set(`${o.metric}|${o.sourceRecordId}`, o.contentHash);
  let resolved = 0;
  for (const x of await DpmsDataException.find({ tenant: tenant(), batch: b._id, status: "OPEN", record: { $ne: null } }).lean()) {
    if (x.kind === "INVALID_VALUE" || x.kind === "DUPLICATE_CONFLICT") continue; // a person decides these: ignore, or correct at the source
    const rec = x.record as unknown as RawRecord;
    const n = await normaliseRecord(ctx, rec);
    if (!n.ok) {
      // Still can't be placed, but for another reason now (e.g. identity verified, yet no assignment that day): the
      // exception says the new reason, and the old one is closed with a note, so nobody chases a fixed cause.
      if (n.kind !== x.kind) {
        await DpmsDataException.updateOne({ _id: x._id, status: "OPEN" }, { $set: { status: "RESOLVED", resolvedByEmail: acc.principal.email, resolvedAt: new Date(), resolution: `Reprocessed: now set aside as ${n.kind}` } });
        await setAside(ctx, rec, n);
      }
      continue;
    }
    const r = await stage(ctx, rec, n);
    await DpmsDataException.updateOne({ _id: x._id, status: "OPEN" }, { $set: { status: "RESOLVED", resolvedByEmail: acc.principal.email, resolvedAt: new Date(), resolution: r === "unchanged" ? "Reprocessed: the same value already counts" : "Reprocessed after the cause was fixed" } });
    await bump(b._id, { quarantined: -1, ...(r === "corrected" ? { corrected: 1 } : r === "staged" ? { staged: 1 } : { unchanged: 1 }) });
    resolved++;
  }
  const done = await evaluateBatch(b._id);
  await dataAudit(acc, "batch.reprocessed", "batch", id, null, { resolved, readiness: done.readiness }, "", b.batchId);
  return { batch: done, resolved };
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
  if (process.env.DPMS_DATA_WORKER !== "true" || process.env.NODE_ENV === "test") return;
  console.log("📥 DPMS data collection on schedule is on");
  const tick = async () => {
    try {
      for (const s of await dueSources()) await collect(null, String(s._id), { trigger: "SCHEDULE" }).catch((e) => console.error(`📥 ${s.code}:`, cleanError(e)));
    } catch (e) { console.error("📥 DPMS data schedule:", cleanError(e)); }
  };
  setInterval(tick, 5 * 60 * 1000).unref?.();
}
