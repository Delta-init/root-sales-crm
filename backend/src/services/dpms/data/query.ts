/**
 * DPMS Task 04B: reading what the engine holds — scoped, paginated and aggregated in the database (A1).
 *
 * Scope is a database filter built from the reader's grants (no row limit, no in-memory filtering): a value is in a
 * reader's scope if its company, department (or one below it), team or person — as attributed on the value's own
 * day — is covered by one of their data.view grants. Approved full-history grants also reach the whole past of
 * people in scope today.
 *
 * Visibility is by commit sequence (A3): readers see the rows committed at or before the watermark and not
 * superseded by it. Official use (later tasks) adds: official qualities only (VALID, ZERO); batches whose coverage
 * for the metric is COMPLETE or ACCEPTED (A5); one row per business event, from the most trusted source (A9).
 * Results carry the sequence they were read at: reading at the same sequence again gives the same answer (A6).
 */
import mongoose, { type PipelineStage } from "mongoose";
import { DpmsOrgLink, DpmsOrgUnit } from "../../../models/dpms/orgModels.js";
import { DpmsAssignment, DpmsEmployee } from "../../../models/dpms/peopleModels.js";
import {
  OFFICIAL_QUALITIES, DpmsCollectionBatch, DpmsCommitState, DpmsCurrency, DpmsDataException, DpmsDataSource, DpmsDataSourceVersion, DpmsExchangeRate,
  DpmsMetricVersion, DpmsObservation, DpmsSourceIdentity, type IDpmsObservation,
} from "../../../models/dpms/dataModels.js";
import type { Access } from "../authz/engine.js";
import { listAdapters, credentialIsSet } from "./adapters.js";
import { DAY, coversSource, httpError, isId, tenant } from "./common.js";
import { visibleAt, visibleSeq } from "./commit.js";
import { canonicalDecimal, moneyText, ratioDecimal } from "./normalize.js";
import { listSources } from "./registry.js";

const oidOf = (s: string) => new mongoose.Types.ObjectId(s);

/* ── Scope as a database filter ───────────────────────────────────────────── */

/** Units below a unit (its sub-departments and teams), by the organization's links. */
async function descendants(unit: string): Promise<string[]> {
  const links = await DpmsOrgLink.find({ tenant: tenant(), primary: true }).select("parent child").lean();
  const kids = new Map<string, string[]>();
  for (const l of links) kids.set(String(l.parent), [...(kids.get(String(l.parent)) ?? []), String(l.child)]);
  const out = new Set<string>([unit]);
  const todo = [unit];
  while (todo.length) for (const k of kids.get(todo.pop()!) ?? []) if (!out.has(k)) { out.add(k); todo.push(k); }
  return [...out];
}

/** The reader's data.view scope as a filter; {} for the whole group; a filter matching nothing for no scope. */
export async function scopeFilter(acc: Access, permission = "data.view"): Promise<Record<string, unknown>> {
  if (acc.bypass || acc.hasGroup(permission)) return {};
  const or: Record<string, unknown>[] = [];
  for (const g of acc.grantsFor(permission)) {
    if (g.scopeType === "COMPANY" && g.scope) or.push({ company: oidOf(g.scope) });
    else if (g.scopeType === "DEPARTMENT" && g.scope) or.push({ department: { $in: (await descendants(g.scope)).map(oidOf) } });
    else if (g.scopeType === "TEAM" && g.scope) or.push({ team: oidOf(g.scope) });
    else if (g.scopeType === "EMPLOYEE" && g.scope) or.push({ entityType: "EMPLOYEE", entity: oidOf(g.scope) });
    else if (g.scopeType === "SELF" && acc.principal.employee) or.push({ entityType: "EMPLOYEE", entity: oidOf(acc.principal.employee.id) });
    // Approved full history: the whole past of the people in this scope today.
    if (g.historyAccess === "FULL_HISTORY" && g.scope && ["COMPANY", "DEPARTMENT", "TEAM"].includes(g.scopeType)) {
      const now = new Date();
      const field = g.scopeType === "COMPANY" ? "company" : g.scopeType === "TEAM" ? "team" : "department";
      const units = g.scopeType === "DEPARTMENT" ? (await descendants(g.scope)).map(oidOf) : [oidOf(g.scope)];
      const people = await DpmsAssignment.distinct("employee", { tenant: tenant(), supersededAt: null, [field]: { $in: units }, validFrom: { $lte: now }, $or: [{ validTo: null }, { validTo: { $gt: now } }] });
      if (people.length) or.push({ entityType: "EMPLOYEE", entity: { $in: people } });
    }
  }
  return or.length ? { $or: or } : { _id: { $exists: false } };
}

/* ── Eligibility: coverage and precedence ─────────────────────────────────── */

/** Batches whose coverage for a metric is INCOMPLETE: their values for it aren't official (A5). */
export async function ineligibleBatches(metric: string): Promise<mongoose.Types.ObjectId[]> {
  return (await DpmsCollectionBatch.find({ tenant: tenant(), metricCoverage: { $elemMatch: { metric, status: "INCOMPLETE" } } }).select("_id").lean()).map((b) => b._id);
}

/** Stages that keep one row per business event: the most trusted source's (A9). Rows without a key pass through. */
export function precedenceStages(precedence: string[]): PipelineStage[] {
  return [
    { $addFields: { _key: { $ifNull: ["$businessKey", { $toString: "$_id" }] }, _rank: { $let: { vars: { i: { $indexOfArray: [precedence, "$sourceCode"] } }, in: { $cond: [{ $lt: ["$$i", 0] }, 999, "$$i"] } } } } },
    { $sort: { _key: 1, _rank: 1, commitSeq: -1, _id: 1 } },
    { $group: { _id: "$_key", doc: { $first: "$$ROOT" }, copies: { $sum: 1 } } },
    { $replaceRoot: { newRoot: { $mergeObjects: ["$doc", { _copies: "$copies" }] } } },
  ];
}

async function baseMatch(acc: Access | null, q: { metric?: string; source?: string; company?: string; from?: string; to?: string }, seq: number) {
  const m: Record<string, unknown> = { tenant: tenant(), ...visibleAt(seq) };
  if (q.metric) m.metric = q.metric;
  if (q.source && isId(q.source)) m.source = oidOf(q.source);
  if (q.company && isId(q.company)) m.company = oidOf(q.company);
  const day: Record<string, string> = {};
  if (q.from && DAY.test(q.from)) day.$gte = q.from;
  if (q.to && DAY.test(q.to)) day.$lte = q.to;
  if (Object.keys(day).length) m.day = day;
  // No user: a server-side read (later tasks, the checks) over everything, with the same filters.
  const scope = acc ? await scopeFilter(acc) : {};
  return Object.keys(scope).length ? { $and: [m, scope] } : m;
}

/* ── Aggregation (A1) ─────────────────────────────────────────────────────── */

const GROUPS: Record<string, unknown> = {
  none: null, day: "$day", month: { $substrCP: ["$day", 0, 7] }, company: "$company", department: "$department", entity: "$entity",
  campaign: "$dimensions.campaignId", account: "$dimensions.adAccountId", source: "$sourceCode", quality: "$quality",
  // Account and campaign together (the marketing adapters use the platform as the account, and the campaign name).
  platform: "$dimensions.platform", platformCampaign: { $concat: [{ $ifNull: ["$dimensions.adAccountId", ""] }, "|", { $ifNull: ["$dimensions.campaignId", ""] }] },
};

/**
 * Totals of one metric by a dimension, computed in the database with the metric's own rule (sum, average, min, max,
 * latest, ratio of sums; money in reporting-currency minor units). official=true applies every official rule. The
 * answer says how many rows it read and the sequence it read at: nothing is truncated.
 */
export async function aggregate(acc: Access | null, q: { metric: string; groupBy?: string; official?: boolean; from?: string; to?: string; company?: string; source?: string; asOfSeq?: number }) {
  const metric = await DpmsMetricVersion.findOne({ tenant: tenant(), code: q.metric, status: { $in: ["published", "retired"] } }).sort({ version: -1 }).lean();
  if (!metric) throw httpError("Unknown metric", 404);
  const seq = q.asOfSeq ?? (await visibleSeq());
  const group = GROUPS[q.groupBy ?? "none"];
  if (group === undefined) throw httpError(`Group by one of ${Object.keys(GROUPS).join(", ")}`, 400);
  const match = await baseMatch(acc, { ...q, metric: q.metric }, seq);
  const pipeline: PipelineStage[] = [{ $match: match }];
  if (q.official) {
    pipeline.push({ $match: { quality: { $in: OFFICIAL_QUALITIES }, batch: { $nin: await ineligibleBatches(q.metric) } } });
    pipeline.push(...precedenceStages(metric.sourcePrecedence ?? []));
  }
  const num = (f: string) => ({ $convert: { input: f, to: "decimal", onError: null, onNull: null } });
  pipeline.push({
    $group: {
      _id: group, rows: { $sum: 1 }, copiesRemoved: { $sum: { $subtract: [{ $ifNull: ["$_copies", 1] }, 1] } },
      sum: { $sum: num("$value") }, avg: { $avg: num("$value") }, min: { $min: num("$value") }, max: { $max: num("$value") },
      latest: { $top: { sortBy: { observedAt: -1 }, output: "$value" } },
      numerator: { $sum: num("$numerator") }, denominator: { $sum: num("$denominator") },
      baseMinor: { $sum: "$base.amountMinor" }, withValue: { $sum: { $cond: [{ $ne: ["$value", null] }, 1, 0] } },
      missing: { $sum: { $cond: [{ $eq: ["$quality", "MISSING"] }, 1, 0] } },
    },
  });
  pipeline.push({ $sort: { _id: 1 } });
  const rows = await DpmsObservation.aggregate(pipeline).allowDiskUse(true);
  const exp = (await DpmsCurrency.findOne({ tenant: tenant(), code: (await (await import("./registry.js")).dataSettings()).baseCurrency }).lean())?.exponent ?? 2;
  const dec = (d: unknown) => (d == null ? null : canonicalDecimal(String(d)));
  const result = rows.map((r) => {
    let value: string | null;
    if (metric.aggregation === "RATIO_OF_SUMS") value = dec(r.denominator) && dec(r.numerator) ? ratioDecimal(dec(r.numerator)!, dec(r.denominator)!, 6) : null;
    else if (metric.dataType === "MONEY") value = moneyText(r.baseMinor, exp);
    else value = dec({ SUM: r.sum, AVERAGE: r.avg, MIN: r.min, MAX: r.max, LATEST: r.latest }[metric.aggregation as "SUM"] ?? r.sum);
    return { key: r._id == null ? null : String(r._id), value, rows: r.rows, withValue: r.withValue, missing: r.missing, numerator: dec(r.numerator), denominator: dec(r.denominator), baseMinor: metric.dataType === "MONEY" ? r.baseMinor : undefined, copiesRemoved: r.copiesRemoved };
  });
  return { metric: metric.code, aggregation: metric.aggregation, unit: metric.dataType === "MONEY" ? "money (reporting currency)" : metric.unit, official: !!q.official, asOfSeq: seq, rowsRead: result.reduce((s, r) => s + r.rows, 0), groups: result };
}

/**
 * For later tasks (KPIs, scorecards): the official rows of a metric in a date range, at a sequence. No limit: the
 * caller gets every row (as an async stream) and the count it should have received.
 */
export async function officialObservations(filter: { metric: string; from: string; to: string; company?: string; asOfSeq?: number }) {
  const metric = await DpmsMetricVersion.findOne({ tenant: tenant(), code: filter.metric }).sort({ version: -1 }).lean();
  const seq = filter.asOfSeq ?? (await visibleSeq());
  const pipeline: PipelineStage[] = [
    { $match: { tenant: tenant(), metric: filter.metric, ...visibleAt(seq), quality: { $in: OFFICIAL_QUALITIES }, day: { $gte: filter.from, $lte: filter.to }, batch: { $nin: await ineligibleBatches(filter.metric) }, ...(filter.company ? { company: oidOf(filter.company) } : {}) } },
    ...precedenceStages(metric?.sourcePrecedence ?? []),
  ];
  return DpmsObservation.aggregate<IDpmsObservation & { _copies: number }>(pipeline).allowDiskUse(true);
}

/* ── Lists, paginated ─────────────────────────────────────────────────────── */

const money = (m: { currency: string; amountMinor: number } | null, exps: Map<string, number>) => (m ? `${moneyText(m.amountMinor, exps.get(m.currency) ?? 2)} ${m.currency}` : null);

async function describe(rows: IDpmsObservation[], seq: number) {
  const emps = new Map((await DpmsEmployee.find({ _id: { $in: rows.filter((r) => r.entityType === "EMPLOYEE").map((r) => r.entity) } }).select("name").lean()).map((e) => [String(e._id), e.name]));
  const units = new Map((await DpmsOrgUnit.find({ _id: { $in: rows.flatMap((r) => [r.entity, r.company, r.department, r.team]).filter(Boolean) } }).select("name").lean()).map((u) => [String(u._id), u.name]));
  const exps = new Map((await DpmsCurrency.find({ tenant: tenant() }).lean()).map((c) => [c.code, c.exponent]));
  const batches = new Map((await DpmsCollectionBatch.find({ _id: { $in: rows.map((r) => r.batch) } }).select("batchId readiness metricCoverage commitSeq").lean()).map((b) => [String(b._id), b]));
  // A9: is a row shadowed by a more trusted source's report of the same event?
  const keyed = rows.filter((r) => r.businessKey);
  const peers = keyed.length ? await DpmsObservation.find({ tenant: tenant(), businessKey: { $in: keyed.map((r) => r.businessKey) }, ...visibleAt(seq) }).select("businessKey metric sourceCode commitSeq").lean() : [];
  const precedence = new Map((await DpmsMetricVersion.find({ tenant: tenant(), code: { $in: [...new Set(rows.map((r) => r.metric))] } }).sort({ version: 1 }).lean()).map((m) => [m.code, m.sourcePrecedence ?? []]));
  const rank = (metric: string, code: string) => { const i = (precedence.get(metric) ?? []).indexOf(code); return i < 0 ? 999 : i; };
  return rows.map((r) => {
    const b = batches.get(String(r.batch));
    const visible = r.commitSeq != null && r.commitSeq <= seq && (r.supersededAtSeq == null || r.supersededAtSeq > seq);
    const coverage = b?.metricCoverage?.find((c) => c.metric === r.metric)?.status ?? "COMPLETE";
    // The same rule as the official totals: most trusted source, then the latest commit, then the earliest row.
    const beats = (p: { sourceCode: string; commitSeq?: number | null; _id: unknown }) => {
      const a = rank(r.metric, p.sourceCode), b2 = rank(r.metric, r.sourceCode);
      if (a !== b2) return a < b2;
      const pc = p.commitSeq ?? -1, rc = r.commitSeq ?? -1;
      if (pc !== rc) return pc > rc;
      return String(p._id) < String(r._id);
    };
    const shadowedBy = r.businessKey ? peers.find((p) => p.businessKey === r.businessKey && p.metric === r.metric && p._id.toString() !== String(r._id) && beats(p))?.sourceCode ?? null : null;
    return {
      ...r, subject: undefined,
      entityName: r.entityType === "EMPLOYEE" ? emps.get(String(r.entity)) ?? null : units.get(String(r.entity)) ?? null,
      companyName: r.company ? units.get(String(r.company)) ?? null : null,
      departmentName: r.department ? units.get(String(r.department)) ?? null : null,
      teamName: r.team ? units.get(String(r.team)) ?? null : null,
      nativeText: money(r.native, exps), baseText: money(r.base, exps),
      batchId: b?.batchId ?? null, batchReadiness: b?.readiness ?? null, coverage, visible, shadowedBy,
      official: visible && OFFICIAL_QUALITIES.includes(r.quality) && coverage !== "INCOMPLETE" && !shadowedBy,
      whyNotOfficial: !visible ? (r.commitSeq == null ? "Its batch hasn't counted (not committed)" : "Replaced by a later revision") : !OFFICIAL_QUALITIES.includes(r.quality) ? `Quality ${r.quality.toLowerCase().replace(/_/g, " ")}` : coverage === "INCOMPLETE" ? "Its batch excluded records for this metric and nobody accepted the gap" : shadowedBy ? `The same business event is counted once, from ${shadowedBy}` : null,
    };
  });
}

/** Collected values the reader may see, a page at a time (cursor), with the total. */
export async function listObservations(acc: Access, q: Record<string, unknown>) {
  const seq = q.asOfSeq !== undefined && /^\d+$/.test(String(q.asOfSeq)) ? Number(q.asOfSeq) : await visibleSeq();
  const view = String(q.view ?? "visible");
  const m: Record<string, unknown> = { tenant: tenant() };
  if (view === "visible") Object.assign(m, visibleAt(seq));
  else if (view === "staged") m.state = "STAGED";
  if (q.metric) m.metric = String(q.metric).toUpperCase();
  if (isId(q.source)) m.source = oidOf(String(q.source));
  if (isId(q.company)) m.company = oidOf(String(q.company));
  if (isId(q.batch)) m.batch = oidOf(String(q.batch));
  if (q.quality) m.quality = String(q.quality).toUpperCase();
  if (q.campaign) m["dimensions.campaignId"] = String(q.campaign);
  const day: Record<string, string> = {};
  if (typeof q.from === "string" && DAY.test(q.from)) day.$gte = q.from;
  if (typeof q.to === "string" && DAY.test(q.to)) day.$lte = q.to;
  if (Object.keys(day).length) m.day = day;
  const official = q.official === "true" || q.official === true;
  const extra: Record<string, unknown>[] = [];
  if (official) {
    // Official rows: visible, of an official quality, and not from a batch whose coverage of that metric is incomplete.
    if (view !== "visible") throw httpError("Only visible rows can be official", 400);
    m.quality = q.quality ? (OFFICIAL_QUALITIES.includes(String(q.quality).toUpperCase() as never) ? String(q.quality).toUpperCase() : "__none__") : { $in: OFFICIAL_QUALITIES };
    const gaps = await DpmsCollectionBatch.find({ tenant: tenant(), "metricCoverage.status": "INCOMPLETE" }).select("metricCoverage").lean();
    const pairs = gaps.flatMap((b) => b.metricCoverage.filter((c) => c.status === "INCOMPLETE").map((c) => ({ batch: b._id, metric: c.metric })));
    if (pairs.length) extra.push({ $nor: pairs });
  }
  const scope = await scopeFilter(acc);
  const parts = [m, ...(Object.keys(scope).length ? [scope] : []), ...extra];
  const filter = parts.length > 1 ? { $and: parts } : m;
  const limit = Math.min(500, Math.max(1, Number(q.limit) || 100));
  const page = isId(q.cursor) ? { $and: [filter, { _id: { $lt: oidOf(String(q.cursor)) } }] } : filter;
  const [rows, total] = await Promise.all([
    DpmsObservation.find(page).sort({ _id: -1 }).limit(limit + 1).lean(),
    q.cursor ? Promise.resolve(null) : DpmsObservation.countDocuments(filter),
  ]);
  const more = rows.length > limit;
  let items = await describe(rows.slice(0, limit), seq);
  // A row another source's copy of the same business event outranks (A9) isn't official: dropped from the page and
  // counted, so the reader sees how many.
  const shadowed = official ? items.filter((i) => !i.official).length : 0;
  if (official) items = items.filter((i) => i.official);
  return { items, total, shadowedOnPage: shadowed, nextCursor: more ? String(rows[limit - 1]._id) : null, asOfSeq: seq };
}

/** Every revision of one observation's record, oldest first, with when each was visible. */
export async function observationHistory(acc: Access, id: string) {
  if (!isId(id)) throw httpError("Observation not found", 404);
  const scope = await scopeFilter(acc);
  const o = await DpmsObservation.findOne({ _id: oidOf(id), tenant: tenant(), ...scope }).lean();
  if (!o) throw httpError("Observation not found", 404);
  const all = await DpmsObservation.find({ tenant: tenant(), source: o.source, metric: o.metric, sourceRecordId: o.sourceRecordId, ...scope }).sort({ revision: 1 }).lean();
  return describe(all, await visibleSeq());
}

/** Everything one value came from (lineage): source version, metric version, mapping, assignment, rate, batch, revisions, peers. */
export async function lineage(acc: Access, id: string) {
  if (!isId(id)) throw httpError("Observation not found", 404);
  const scope = await scopeFilter(acc);
  const o = await DpmsObservation.findOne({ _id: oidOf(id), tenant: tenant(), ...scope }).lean();
  if (!o) throw httpError("Observation not found", 404);
  const seq = await visibleSeq();
  const [desc] = await describe([o], seq);
  const batch = await DpmsCollectionBatch.findById(o.batch).select("batchId mode trigger startedByEmail startedAt verifiedByEmail verifiedAt readiness commitSeq committedAt metricCoverage reconciliation").lean();
  const sourceVersion = await DpmsDataSourceVersion.findOne({ tenant: tenant(), source: o.source, version: o.sourceVersion }).lean();
  const metricVersion = await DpmsMetricVersion.findOne({ tenant: tenant(), code: o.metric, version: o.metricVersion }).lean();
  const sub = (o.subject as { subject?: { kind?: string; externalId?: string } } | null)?.subject;
  const src = await DpmsDataSource.findById(o.source).select("sourceSystem code name").lean();
  const mapping = sub?.kind === "USER" && src ? await DpmsSourceIdentity.findOne({ tenant: tenant(), sourceSystem: src.sourceSystem, externalId: sub.externalId, status: "VERIFIED", validFrom: { $lte: o.observedAt }, $or: [{ validTo: null }, { validTo: { $gt: o.observedAt } }] }).lean() : null;
  const assignment = o.assignment ? await DpmsAssignment.findById(o.assignment).select("validFrom validTo company department team").lean() : null;
  const rate = o.base?.rateId ? await DpmsExchangeRate.findById(o.base.rateId).lean() : null;
  const revisions = await observationHistory(acc, id);
  const peers = o.businessKey ? await DpmsObservation.find({ tenant: tenant(), businessKey: o.businessKey, metric: o.metric, _id: { $ne: o._id }, ...visibleAt(seq) }).select("sourceCode sourceRecordId day quality").lean() : [];
  return {
    observation: desc, batch, source: src, sourceVersion: sourceVersion ? { version: sourceVersion.version, changedByEmail: sourceVersion.changedByEmail, reason: sourceVersion.reason, at: sourceVersion.at } : null,
    metricVersion, mapping: mapping ? { externalId: mapping.externalId, hrmsId: mapping.hrmsId, verifiedByEmail: mapping.verifiedByEmail, validFrom: mapping.validFrom, validTo: mapping.validTo } : null,
    assignment, rate, revisions, sameEventElsewhere: peers, asOfSeq: seq,
  };
}

/* ── Overview, batches, exceptions, coverage ──────────────────────────────── */

/** The sources the reader may see, by id. */
async function visibleSourceIds(acc: Access): Promise<Set<string>> {
  const out = new Set<string>();
  for (const s of await DpmsDataSource.find({ tenant: tenant() }).select("authorizedScopeType authorizedScope").lean()) {
    if (await coversSource(acc, "datasource.view", s)) out.add(String(s._id));
  }
  return out;
}

export async function overview(acc: Access) {
  const sources = await listSources(acc);
  const ids = sources.map((s) => s._id);
  const since = new Date(Date.now() - 7 * 86_400_000);
  const seq = await visibleSeq();
  const [batches, exceptions, metrics, pendingIdentities, observations, staged, incomplete] = await Promise.all([
    DpmsCollectionBatch.aggregate<{ _id: string; n: number }>([{ $match: { tenant: tenant(), source: { $in: ids }, startedAt: { $gte: since } } }, { $group: { _id: "$readiness", n: { $sum: 1 } } }]),
    DpmsDataException.aggregate<{ _id: string; n: number }>([{ $match: { tenant: tenant(), source: { $in: ids }, status: "OPEN" } }, { $group: { _id: "$kind", n: { $sum: 1 } } }]),
    DpmsMetricVersion.countDocuments({ tenant: tenant(), live: true }),
    DpmsSourceIdentity.countDocuments({ tenant: tenant(), status: "PROPOSED", live: true }),
    DpmsObservation.aggregate<{ _id: string; n: number }>([{ $match: { tenant: tenant(), source: { $in: ids }, ...visibleAt(seq) } }, { $group: { _id: "$quality", n: { $sum: 1 } } }]),
    DpmsObservation.countDocuments({ tenant: tenant(), source: { $in: ids }, state: "STAGED" }),
    DpmsCollectionBatch.countDocuments({ tenant: tenant(), source: { $in: ids }, metricCoverage: { $elemMatch: { status: "INCOMPLETE" } } }),
  ]);
  const by = (xs: { _id: string; n: number }[]) => Object.fromEntries(xs.map((x) => [x._id, x.n]));
  const q = by(observations);
  return {
    sources: {
      total: sources.length,
      byStatus: sources.reduce<Record<string, number>>((m, s) => ({ ...m, [s.status]: (m[s.status] ?? 0) + 1 }), {}),
      fresh: sources.filter((s) => s.freshness === "fresh").length,
      stale: sources.filter((s) => s.freshness === "stale" || s.freshness === "never").map((s) => ({ code: s.code, name: s.name, freshness: s.freshness, lastReadyAt: s.lastReadyAt })),
    },
    batchesLast7Days: by(batches),
    openExceptions: by(exceptions),
    metricsInForce: metrics,
    identitiesWaiting: pendingIdentities,
    batchesWithCoverageGaps: incomplete,
    observations: { visible: Object.values(q).reduce((a, b) => a + b, 0), officialQuality: OFFICIAL_QUALITIES.reduce((s, k) => s + (q[k] ?? 0), 0), staged, byQuality: q },
    asOfSeq: seq,
    adapters: listAdapters().map((a) => ({ key: a.key, label: a.label, description: a.description, connectionTypes: a.connectionTypes, pullable: a.pullable, reconcilable: a.reconcilable, productionAllowed: a.productionAllowed, configFields: a.configFields, contractVersion: a.contractVersion, authoritativeSnapshot: !!a.authoritativeSnapshot })),
  };
}

export async function listBatches(acc: Access, q: Record<string, unknown>) {
  const visible = await visibleSourceIds(acc);
  const filter: Record<string, unknown> = { tenant: tenant(), source: { $in: [...visible].map(oidOf) } };
  if (isId(q.source)) {
    if (!visible.has(String(q.source))) return [];
    filter.source = oidOf(String(q.source));
  }
  if (q.readiness) filter.readiness = String(q.readiness).toUpperCase();
  if (q.mode) filter.mode = { $in: String(q.mode).toUpperCase().split(",") };
  return DpmsCollectionBatch.find(filter).sort({ startedAt: -1 }).limit(Math.min(200, Number(q.limit) || 100)).lean();
}

export async function getBatch(acc: Access, id: string) {
  if (!isId(id)) throw httpError("Batch not found", 404);
  const b = await DpmsCollectionBatch.findOne({ _id: id, tenant: tenant() }).lean();
  if (!b || !(await visibleSourceIds(acc)).has(String(b.source))) throw httpError("Batch not found", 404);
  const exceptions = await DpmsDataException.find({ tenant: tenant(), batch: b._id }).sort({ createdAt: 1 }).limit(500).lean();
  const canRead = acc.bypass || acc.has("data.view");
  const values = canRead ? await listObservations(acc, { batch: id, view: "all", limit: 200 }) : null;
  const all = await DpmsObservation.countDocuments({ tenant: tenant(), batch: b._id });
  return { batch: b, exceptions, observations: values?.items ?? [], observationTotal: values?.total ?? 0, hiddenObservations: all - (values?.total ?? 0) };
}

export async function listExceptions(acc: Access, q: Record<string, unknown>) {
  const visible = await visibleSourceIds(acc);
  const filter: Record<string, unknown> = { tenant: tenant(), source: { $in: [...visible].map(oidOf) } };
  filter.status = q.status ? String(q.status).toUpperCase() : "OPEN";
  if (q.kind) filter.kind = String(q.kind).toUpperCase();
  if (isId(q.batch)) filter.batch = oidOf(String(q.batch));
  const rows = await DpmsDataException.find(filter).sort({ createdAt: -1 }).limit(500).lean();
  const batches = new Map((await DpmsCollectionBatch.find({ _id: { $in: rows.map((r) => r.batch) } }).select("batchId readiness").lean()).map((b) => [String(b._id), b]));
  const out = [];
  for (const r of rows) {
    const theirs = acc.bypass || acc.hasGroup("datasource.view") || !r.company || (await acc.coversCompany("datasource.view", String(r.company)));
    out.push({ ...r, record: theirs ? r.record : null, batchId: batches.get(String(r.batch))?.batchId ?? null, batchReadiness: batches.get(String(r.batch))?.readiness ?? null });
  }
  return out;
}

/**
 * Source coverage (A5): per source and metric — what arrived, what was placed, what was excluded and why, what is
 * waiting, how fresh it is, and whether it can be used for official assessment.
 */
export async function coverage(acc: Access) {
  const visible = await visibleSourceIds(acc);
  const sources = await DpmsDataSource.find({ tenant: tenant(), _id: { $in: [...visible].map(oidOf) } }).select("code name status sync").lean();
  const out = [];
  for (const s of sources) {
    const batches = await DpmsCollectionBatch.find({ tenant: tenant(), source: s._id }).sort({ startedAt: -1 }).limit(50).select("batchId readiness commitSeq committedAt metricCoverage startedAt").lean();
    // Only batches that counted (committed) describe what is official; waiting batches are reported apart, and
    // rejected ones never count for anything.
    type Row = { metric: string; received: number; placed: number; excluded: number; reasons: Record<string, number>; batches: number; incomplete: string[]; accepted: number; waiting: number; rejected: number };
    const metrics = new Map<string, Row>();
    for (const b of batches) for (const c of b.metricCoverage ?? []) {
      const m = metrics.get(c.metric) ?? { metric: c.metric, received: 0, placed: 0, excluded: 0, reasons: {}, batches: 0, incomplete: [], accepted: 0, waiting: 0, rejected: 0 };
      if (b.readiness === "REJECTED") m.rejected++;
      else if (b.commitSeq == null) m.waiting++;
      else {
        m.batches++;
        m.received += c.received; m.placed += c.placed; m.excluded += c.excluded;
        for (const [k, v] of Object.entries(c.reasons ?? {})) m.reasons[k] = (m.reasons[k] ?? 0) + v;
        if (c.status === "INCOMPLETE") m.incomplete.push(b.batchId);
        if (c.status === "ACCEPTED") m.accepted++;
      }
      metrics.set(c.metric, m);
    }
    const lastReady = batches.find((b) => b.commitSeq != null);
    const eligibility = (m: Row) =>
      !m.batches ? "NOT_ELIGIBLE: nothing has counted yet"
        : m.incomplete.length ? "NOT_ELIGIBLE: coverage gaps not accepted"
          : m.accepted ? "ELIGIBLE: gaps accepted by an approver"
            : "ELIGIBLE";
    out.push({
      source: { _id: s._id, code: s.code, name: s.name, status: s.status }, lastCommittedAt: lastReady?.committedAt ?? null,
      fresh: !!lastReady?.committedAt && Date.now() - new Date(lastReady.committedAt).getTime() <= s.sync.freshnessHours * 3_600_000,
      metrics: [...metrics.values()].map((m) => ({ ...m, eligibility: eligibility(m) })),
    });
  }
  return out;
}

/** The commit watermark: what official reads see now, and anything committed but not yet visible. */
export async function snapshot() {
  const st = await DpmsCommitState.findOne({ tenant: tenant() }).lean();
  const pending = await DpmsCollectionBatch.countDocuments({ tenant: tenant(), commitSeq: { $ne: null }, promotedAt: null });
  return { visibleSeq: st?.visibleSeq ?? 0, lastSeq: st?.lastSeq ?? 0, pendingCommits: pending, contract: "A published result records visibleSeq; reading at it again (asOfSeq) returns exactly the same rows, whatever is corrected later." };
}

export { credentialIsSet };
