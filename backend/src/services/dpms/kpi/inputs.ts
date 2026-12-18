/**
 * DPMS Task 05: KPI inputs from the Task 04 data engine, never from another portal. One database aggregation per
 * metric reads the official rows for a level and period at a commit sequence (the snapshot contract): visible,
 * official quality, coverage not incomplete, one row per business event. It also reads what was excluded and why,
 * so a KPI can tell missing from zero, and calculable from officially eligible. Results can be grouped by entity
 * for many people at once (reusable by later calculation tasks).
 */
import mongoose, { type PipelineStage } from "mongoose";
import type { Access } from "../authz/engine.js";
import { DpmsCollectionBatch, DpmsCurrency, DpmsMetricVersion, DpmsObservation, OFFICIAL_QUALITIES } from "../../../models/dpms/dataModels.js";
import { visibleAt, visibleSeq } from "../data/commit.js";
import { tenant } from "../data/common.js";
import { ineligibleBatches, precedenceStages, scopeFilter } from "../data/query.js";
import { dataSettings } from "../data/registry.js";
import * as D from "./decimal.js";
import { noValue, valueOf, type MetricAgg, type Operand } from "./formula.js";
import type { InputInfo } from "./eligibility.js";
import { verifiedGapBatches } from "../approvals.js";
import { zeroEvidence, ZERO_AGGS, type ZeroEvidence } from "./zero.js";

export const LEVELS = ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"] as const;
export type Level = (typeof LEVELS)[number];
const LEVEL_FIELD: Record<Level, string | null> = { EMPLOYEE: "entity", TEAM: "team", DEPARTMENT: "department", COMPANY: "company", GROUP: null };

export interface InputQuery {
  level: Level; entityId?: string | null; from: string; to: string; asOfSeq?: number; maxAgeHours?: number | null; now?: Date;
  /** Group the rows by this level's entity (bulk), inside the level/entity filter. Default: by `level` when no entityId. */
  groupBy?: Level | null;
  /** Task 05 review (A3): the exact metric version to read per code (a published KPI's pinned versions). */
  pins?: Record<string, string | null>;
}
export interface MetricInput { operand: Operand; info: InputInfo }
/** Inputs per group key (an entity id, or "ALL"), per metric reference ("CODE|AGG"). */
export type InputSet = Map<string, Map<string, MetricInput>>;
export const refKey = (metric: string, agg: MetricAgg) => `${metric}|${agg}`;

const oid = (s: string) => new mongoose.Types.ObjectId(s);

/**
 * Reads every metric reference for a level, period and snapshot. With entityId: one group ("ALL"). Without, at a
 * level below GROUP: one group per entity of that level (bulk).
 */
export async function readInputs(acc: Access | null, refs: { metric: string; agg: MetricAgg }[], q: InputQuery): Promise<{ seq: number; groups: InputSet }> {
  const seq = q.asOfSeq ?? (await visibleSeq());
  const field = LEVEL_FIELD[q.level];
  const groupField = q.groupBy !== undefined ? (q.groupBy ? LEVEL_FIELD[q.groupBy] : null) : q.entityId ? null : field;
  const bulk = !!groupField;
  const scope = acc ? await scopeFilter(acc) : {};
  const settings = await dataSettings();
  const baseExp = (await DpmsCurrency.findOne({ tenant: tenant(), code: settings.baseCurrency }).lean())?.exponent ?? 2;
  const groups: InputSet = new Map();
  const byMetric = new Map<string, MetricAgg[]>();
  for (const r of refs) byMetric.set(r.metric, [...new Set([...(byMetric.get(r.metric) ?? []), r.agg])]);

  for (const [code, aggs] of byMetric) {
    const pinned = q.pins?.[code];
    const metric = pinned
      ? await DpmsMetricVersion.findOne({ tenant: tenant(), code, versionId: pinned, status: { $in: ["published", "retired"] } }).lean()
      : await DpmsMetricVersion.findOne({ tenant: tenant(), code, status: { $in: ["published", "retired"] } }).sort({ version: -1 }).lean();
    const base: Record<string, unknown> = { tenant: tenant(), metric: code, day: { $gte: q.from, $lte: q.to } };
    if (field && q.entityId) base[field] = oid(q.entityId);
    const parts = [base, ...(Object.keys(scope).length ? [scope] : [])];
    const match = parts.length > 1 ? { $and: parts } : base;
    const groupKey = groupField ? `$${groupField}` : null;

    // Official rows, one per business event.
    const official: PipelineStage[] = [
      { $match: { ...visibleAtMatch(seq), $and: [match, { quality: { $in: OFFICIAL_QUALITIES }, batch: { $nin: await ineligibleBatches(code) } }] } },
      ...precedenceStages(metric?.sourcePrecedence ?? []),
    ];
    const num = (f: string) => ({ $convert: { input: f, to: "decimal", onError: null, onNull: null } });
    official.push({
      $group: {
        _id: groupKey, rows: { $sum: 1 }, distinct: { $sum: { $cond: [{ $ifNull: ["$businessKey", false] }, 1, 0] } },
        sum: { $sum: num("$value") }, avg: { $avg: num("$value") }, min: { $min: num("$value") }, max: { $max: num("$value") },
        latest: { $top: { sortBy: { observedAt: -1, commitSeq: -1 }, output: { v: "$value", b: "$base.amountMinor" } } },
        numerator: { $sum: num("$numerator") }, denominator: { $sum: num("$denominator") },
        baseSum: { $sum: "$base.amountMinor" }, baseAvg: { $avg: "$base.amountMinor" }, baseMin: { $min: "$base.amountMinor" }, baseMax: { $max: "$base.amountMinor" },
        batches: { $addToSet: "$batch" }, lastCollectedAt: { $max: "$collectedAt" },
      },
    });
    const excluded: PipelineStage[] = [
      { $match: { ...visibleAtMatch(seq), $and: [match, { $or: [{ quality: { $nin: OFFICIAL_QUALITIES } }, { batch: { $in: await ineligibleBatches(code) } }] }] } },
      { $group: { _id: { g: groupKey, q: "$quality" }, n: { $sum: 1 } } },
    ];
    const staged: PipelineStage[] = [{ $match: { $and: [match, { state: "STAGED" }] } }, { $group: { _id: groupKey, n: { $sum: 1 } } }];
    const [off, exc, stg] = await Promise.all([
      DpmsObservation.aggregate(official).allowDiskUse(true),
      DpmsObservation.aggregate(excluded).allowDiskUse(true),
      DpmsObservation.aggregate(staged).allowDiskUse(true),
    ]);
    // Coverage of the batches behind the rows: received and placed for this metric, and accepted gaps.
    const batchIds = [...new Set(off.flatMap((o) => o.batches.map(String)))];
    const batches = batchIds.length ? await DpmsCollectionBatch.find({ _id: { $in: batchIds.map(oid) } }).select("metricCoverage").lean() : [];
    const cov = new Map(batches.map((b) => [String(b._id), (b.metricCoverage ?? []).find((c) => c.metric === code)]));

    const keys = new Set<string>([...off.map((o) => String(o._id ?? "ALL")), ...exc.map((e) => String(e._id.g ?? "ALL")), ...stg.map((s) => String(s._id ?? "ALL"))]);
    if (!bulk) keys.add("ALL");
    for (const k of keys) {
      const o = off.find((x) => String(x._id ?? "ALL") === k);
      const excludedByQuality: Record<string, number> = {};
      for (const e of exc.filter((x) => String(x._id.g ?? "ALL") === k)) excludedByQuality[e._id.q] = e.n;
      const awaiting = stg.find((x) => String(x._id ?? "ALL") === k)?.n ?? 0;
      let received = 0, placed = 0;
      const acceptedGapBatches: string[] = [];
      for (const b of (o?.batches ?? []).map(String)) {
        const c = cov.get(b);
        if (!c) continue;
        received += c.received; placed += c.placed;
        if (c.status === "ACCEPTED") acceptedGapBatches.push(b);
      }
      // A4: an accepted gap counts officially only with an independently verified eligibility approval.
      const gapApproved = [...(await verifiedGapBatches(acceptedGapBatches, code))];
      const last: Date | null = o?.lastCollectedAt ?? null;
      const maxAge = q.maxAgeHours ?? metric?.freshnessHours ?? 26;
      const now = q.now ?? new Date();
      const periodOpen = q.to >= (last ? last.toISOString().slice(0, 10) : q.to);
      const stale = !!last && periodOpen && now.getTime() - last.getTime() > maxAge * 3_600_000;
      const info: InputInfo = { metric: code, metricVersionId: metric?.versionId ?? null, rows: o?.rows ?? 0, distinct: o?.distinct ?? 0, excludedByQuality, awaiting, received, placed, fromAcceptedGaps: acceptedGapBatches.length, acceptedGapBatches, gapApproved, lastCollectedAt: last ? last.toISOString() : null, stale };
      const g = groups.get(k) ?? new Map<string, MetricInput>();
      for (const agg of aggs) {
        // A1: no official rows, nothing excluded or waiting: a zero only with authoritative coverage evidence.
        let zero: ZeroEvidence | null = null;
        if (metric && !o?.rows && !awaiting && !Object.values(excludedByQuality).some(Boolean) && ZERO_AGGS.includes(agg) && k === "ALL") {
          zero = await zeroEvidence(acc, metric, agg, { level: q.level, entityId: q.entityId ?? null, from: q.from, to: q.to, seq });
          if (zero.ok) info.zeroEvidence = zero.batches;
        }
        g.set(refKey(code, agg), { operand: operandFor(metric, agg, o, info, baseExp, zero), info });
      }
      groups.set(k, g);
    }
  }
  return { seq, groups };
}

const visibleAtMatch = (seq: number) => visibleAt(seq);

type Row = { rows: number; distinct: number; sum: unknown; avg: unknown; min: unknown; max: unknown; latest: { v: string | null; b: number | null } | null; numerator: unknown; denominator: unknown; baseSum: number; baseAvg: number | null; baseMin: number | null; baseMax: number | null };

/** One metric reference as a formula operand: a value, or why there is none. Missing never becomes zero. */
function operandFor(metric: { dataType: string; aggregation: string } | null, agg: MetricAgg, o: Row | undefined, info: InputInfo, baseExp: number, zero: ZeroEvidence | null = null): Operand {
  if (!metric) return noValue("BLOCKED", "The metric isn't published");
  if (!o || !o.rows) {
    if (info.excludedByQuality.INVALID) return noValue("INVALID", `${info.metric}: only invalid records in the period`);
    if (info.excludedByQuality.INCOMPLETE) return noValue("INCOMPLETE", `${info.metric}: only incomplete records in the period`);
    if (info.excludedByQuality.STALE) return noValue("STALE", `${info.metric}: only stale records in the period`);
    if (info.awaiting) return noValue("AWAITING_VERIFICATION", `${info.metric}: records wait for verification or readiness`);
    if (zero?.ok) return valueOf(D.ZERO, [zero.reason]);
    return noValue("MISSING", zero ? zero.reason : `${info.metric}: no official records in the period`);
  }
  const d = (x: unknown) => (x === null || x === undefined ? null : D.tryDec(String(x)));
  const money = metric.dataType === "MONEY";
  const fromMinor = (m: number | null) => (m === null ? null : D.div(D.dec(Math.round(m)), D.dec(10 ** baseExp), baseExp + 6));
  let v: D.Dec | null = null;
  const a = agg === "DEFAULT" ? ({ SUM: "SUM", AVERAGE: "AVG", MIN: "MIN", MAX: "MAX", LATEST: "LATEST", RATIO_OF_SUMS: "RATIO" } as Record<string, string>)[metric.aggregation] ?? "SUM" : agg;
  switch (a) {
    case "SUM": v = money ? fromMinor(o.baseSum) : d(o.sum); break;
    case "AVG": v = money ? (o.baseAvg === null ? null : D.div(D.dec(String(o.baseAvg)), D.dec(10 ** baseExp), baseExp + 6)) : d(o.avg); break;
    case "MIN": v = money ? fromMinor(o.baseMin) : d(o.min); break;
    case "MAX": v = money ? fromMinor(o.baseMax) : d(o.max); break;
    case "LATEST": v = money ? fromMinor(o.latest?.b ?? null) : d(o.latest?.v); break;
    case "COUNT": v = D.dec(o.rows); break;
    case "DISTINCT_COUNT": v = D.dec(o.distinct); break;
    case "NUMERATOR": v = d(o.numerator); break;
    case "DENOMINATOR": v = d(o.denominator); break;
    case "RATIO": {
      const n = d(o.numerator), den = d(o.denominator);
      if (!n || !den) return noValue("MISSING", `${info.metric}: no numerator or denominator`);
      if (D.isZeroDec(den)) return noValue("NOT_APPLICABLE", `${info.metric}: the summed denominator is zero`);
      v = D.div(n, den);
      break;
    }
  }
  if (v === null) return noValue("MISSING", `${info.metric}: no value`);
  const op = valueOf(v);
  if (info.stale) return { ...op, state: "STALE", flags: ["STALE"], reasons: [`${info.metric}: stale`] };
  return op;
}
