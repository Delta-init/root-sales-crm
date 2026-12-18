/**
 * DPMS Task 04A: reading what the engine holds, cut to the reader's access.
 *
 * Sources, batches and exceptions: datasource.view over the source's scope (a company source to that company's
 * holders; a group source to group holders). Collected values: data.view, and each observation is checked against
 * the reader's scope on the observation's own day (an employee's figure by where they were that day; a unit's by
 * the unit) so a department reader sees their department's figures and no other company's.
 *
 * officialObservations is the only way later tasks may read data for official KPIs: current revisions of READY
 * batches, VALID or genuine ZERO.
 */
import mongoose from "mongoose";
import { DpmsOrgUnit } from "../../../models/dpms/orgModels.js";
import { DpmsEmployee } from "../../../models/dpms/peopleModels.js";
import {
  OFFICIAL_QUALITIES, DpmsCollectionBatch, DpmsDataException, DpmsDataSource, DpmsMetricVersion, DpmsObservation, DpmsSourceIdentity,
  type IDpmsObservation,
} from "../../../models/dpms/dataModels.js";
import type { Access } from "../authz/engine.js";
import { listAdapters, credentialIsSet } from "./adapters.js";
import { DAY, coversSource, httpError, isId, tenant } from "./common.js";
import { moneyText } from "./normalize.js";
import { listSources } from "./registry.js";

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
  const [batches, exceptions, metrics, pendingIdentities, observations] = await Promise.all([
    DpmsCollectionBatch.aggregate<{ _id: string; n: number }>([{ $match: { tenant: tenant(), source: { $in: ids }, startedAt: { $gte: since } } }, { $group: { _id: "$readiness", n: { $sum: 1 } } }]),
    DpmsDataException.aggregate<{ _id: string; n: number }>([{ $match: { tenant: tenant(), source: { $in: ids }, status: "OPEN" } }, { $group: { _id: "$kind", n: { $sum: 1 } } }]),
    DpmsMetricVersion.countDocuments({ tenant: tenant(), live: true }),
    DpmsSourceIdentity.countDocuments({ tenant: tenant(), status: "PROPOSED", live: true }),
    DpmsObservation.aggregate<{ _id: string; n: number }>([{ $match: { tenant: tenant(), source: { $in: ids }, state: { $in: ["CURRENT", "STAGED"] } } }, { $group: { _id: { $concat: ["$state", ":", "$quality"] }, n: { $sum: 1 } } }]),
  ]);
  const by = (xs: { _id: string; n: number }[]) => Object.fromEntries(xs.map((x) => [x._id, x.n]));
  const obs = by(observations);
  const official = Object.entries(obs).filter(([k]) => k.startsWith("CURRENT:") && OFFICIAL_QUALITIES.includes(k.split(":")[1] as never)).reduce((s, [, n]) => s + n, 0);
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
    observations: { official, staged: Object.entries(obs).filter(([k]) => k.startsWith("STAGED:")).reduce((s, [, n]) => s + n, 0), byQuality: obs },
    adapters: listAdapters().map((a) => ({ key: a.key, label: a.label, description: a.description, connectionTypes: a.connectionTypes, pullable: a.pullable, reconcilable: a.reconcilable, productionAllowed: a.productionAllowed, configFields: a.configFields })),
  };
}

export async function listBatches(acc: Access, q: Record<string, unknown>) {
  const visible = await visibleSourceIds(acc);
  const filter: Record<string, unknown> = { tenant: tenant(), source: { $in: [...visible].map((s) => new mongoose.Types.ObjectId(s)) } };
  if (isId(q.source)) {
    if (!visible.has(String(q.source))) return [];
    filter.source = new mongoose.Types.ObjectId(String(q.source));
  }
  if (q.readiness) filter.readiness = String(q.readiness).toUpperCase();
  return DpmsCollectionBatch.find(filter).sort({ startedAt: -1 }).limit(Math.min(200, Number(q.limit) || 100)).lean();
}

/** May the reader see this observation's value? By its own day and entity. */
async function seesObservation(acc: Access, o: Pick<IDpmsObservation, "entityType" | "entity" | "observedAt" | "company">): Promise<boolean> {
  if (acc.bypass || acc.hasGroup("data.view")) return true;
  if (!o.entity) return false;
  if (o.entityType === "EMPLOYEE") return (await acc.employeeAt("data.view", String(o.entity), o.observedAt)).allowed;
  return (await acc.unitAt("data.view", String(o.entity), o.observedAt)).allowed;
}

const money = (m: { currency: string; amountMinor: number } | null, exps: Map<string, number>) => (m ? `${moneyText(m.amountMinor, exps.get(m.currency) ?? 2)} ${m.currency}` : null);

async function describe(rows: IDpmsObservation[]) {
  const emps = new Map((await DpmsEmployee.find({ _id: { $in: rows.filter((r) => r.entityType === "EMPLOYEE").map((r) => r.entity) } }).select("name").lean()).map((e) => [String(e._id), e.name]));
  const units = new Map((await DpmsOrgUnit.find({ _id: { $in: rows.flatMap((r) => [r.entity, r.company, r.department, r.team]).filter(Boolean) } }).select("name").lean()).map((u) => [String(u._id), u.name]));
  const { DpmsCurrency } = await import("../../../models/dpms/dataModels.js");
  const exps = new Map((await DpmsCurrency.find({ tenant: tenant() }).lean()).map((c) => [c.code, c.exponent]));
  const batches = new Map((await DpmsCollectionBatch.find({ _id: { $in: rows.map((r) => r.batch) } }).select("batchId readiness").lean()).map((b) => [String(b._id), b]));
  return rows.map((r) => ({
    ...r,
    entityName: r.entityType === "EMPLOYEE" ? emps.get(String(r.entity)) ?? null : units.get(String(r.entity)) ?? null,
    companyName: r.company ? units.get(String(r.company)) ?? null : null,
    departmentName: r.department ? units.get(String(r.department)) ?? null : null,
    teamName: r.team ? units.get(String(r.team)) ?? null : null,
    nativeText: money(r.native, exps),
    baseText: money(r.base, exps),
    batchId: batches.get(String(r.batch))?.batchId ?? null,
    batchReadiness: batches.get(String(r.batch))?.readiness ?? null,
    official: r.state === "CURRENT" && OFFICIAL_QUALITIES.includes(r.quality) && batches.get(String(r.batch))?.readiness === "READY",
  }));
}

export async function getBatch(acc: Access, id: string) {
  if (!isId(id)) throw httpError("Batch not found", 404);
  const b = await DpmsCollectionBatch.findOne({ _id: id, tenant: tenant() }).lean();
  if (!b || !(await visibleSourceIds(acc)).has(String(b.source))) throw httpError("Batch not found", 404);
  const exceptions = await DpmsDataException.find({ tenant: tenant(), batch: b._id }).sort({ createdAt: 1 }).limit(500).lean();
  let observations: Awaited<ReturnType<typeof describe>> = [];
  let hidden = 0;
  if (acc.bypass || acc.has("data.view")) {
    const rows = await DpmsObservation.find({ tenant: tenant(), batch: b._id }).sort({ day: 1 }).limit(500).lean();
    const kept = [];
    for (const r of rows) if (await seesObservation(acc, r)) kept.push(r); else hidden++;
    observations = await describe(kept);
  }
  return { batch: b, exceptions, observations, hiddenObservations: hidden };
}

export async function listExceptions(acc: Access, q: Record<string, unknown>) {
  const visible = await visibleSourceIds(acc);
  const filter: Record<string, unknown> = { tenant: tenant(), source: { $in: [...visible].map((s) => new mongoose.Types.ObjectId(s)) } };
  filter.status = q.status ? String(q.status).toUpperCase() : "OPEN";
  if (q.kind) filter.kind = String(q.kind).toUpperCase();
  if (isId(q.batch)) filter.batch = new mongoose.Types.ObjectId(String(q.batch));
  const rows = await DpmsDataException.find(filter).sort({ createdAt: -1 }).limit(500).lean();
  const batches = new Map((await DpmsCollectionBatch.find({ _id: { $in: rows.map((r) => r.batch) } }).select("batchId readiness").lean()).map((b) => [String(b._id), b]));
  // A company holder sees an exception about another company only as "elsewhere": the record itself stays hidden.
  const out = [];
  for (const r of rows) {
    const theirs = acc.bypass || acc.hasGroup("datasource.view") || !r.company || (await acc.coversCompany("datasource.view", String(r.company)));
    out.push({ ...r, record: theirs ? r.record : null, batchId: batches.get(String(r.batch))?.batchId ?? null, batchReadiness: batches.get(String(r.batch))?.readiness ?? null });
  }
  return out;
}

/** Collected values the reader may see. official=true: only what may feed official KPIs. */
export async function listObservations(acc: Access, q: Record<string, unknown>) {
  const filter: Record<string, unknown> = { tenant: tenant() };
  filter.state = q.state ? String(q.state).toUpperCase() : "CURRENT";
  if (q.metric) filter.metric = String(q.metric).toUpperCase();
  if (isId(q.source)) filter.source = new mongoose.Types.ObjectId(String(q.source));
  if (isId(q.company)) filter.company = new mongoose.Types.ObjectId(String(q.company));
  if (q.quality) filter.quality = String(q.quality).toUpperCase();
  const day: Record<string, string> = {};
  if (typeof q.from === "string" && DAY.test(q.from)) day.$gte = q.from;
  if (typeof q.to === "string" && DAY.test(q.to)) day.$lte = q.to;
  if (Object.keys(day).length) filter.day = day;
  if (q.official === "true") Object.assign(filter, { state: "CURRENT", quality: { $in: OFFICIAL_QUALITIES } });
  const rows = await DpmsObservation.find(filter).sort({ day: -1, metric: 1 }).limit(2000).lean();
  const kept = [];
  let hidden = 0;
  for (const r of rows) {
    if (kept.length >= 500) break;
    if (await seesObservation(acc, r)) kept.push(r); else hidden++;
  }
  const described = await describe(kept);
  return { items: q.official === "true" ? described.filter((d) => d.official) : described, hidden };
}

/** Every revision of one observation's record, oldest first: its correction history. */
export async function observationHistory(acc: Access, id: string) {
  if (!isId(id)) throw httpError("Observation not found", 404);
  const o = await DpmsObservation.findOne({ _id: id, tenant: tenant() }).lean();
  if (!o || !(await seesObservation(acc, o))) throw httpError("Observation not found", 404);
  const all = await DpmsObservation.find({ tenant: tenant(), source: o.source, metric: o.metric, sourceRecordId: o.sourceRecordId }).sort({ revision: 1 }).lean();
  const kept = [];
  for (const r of all) if (await seesObservation(acc, r)) kept.push(r);
  return describe(kept);
}

/**
 * For later tasks (KPIs, scorecards): the only data they may use. Current revisions, from READY batches, VALID or a
 * genuine ZERO. Missing, invalid, stale, incomplete, not-applicable and unverified data never appear here.
 */
export async function officialObservations(filter: { metric: string; from: string; to: string; company?: string }) {
  const ready = await DpmsCollectionBatch.find({ tenant: tenant(), readiness: "READY" }).select("_id").lean();
  return DpmsObservation.find({
    tenant: tenant(), metric: filter.metric, state: "CURRENT", quality: { $in: OFFICIAL_QUALITIES }, day: { $gte: filter.from, $lte: filter.to },
    batch: { $in: ready.map((b) => b._id) }, ...(filter.company ? { company: new mongoose.Types.ObjectId(filter.company) } : {}),
  }).lean();
}

export { credentialIsSet };
