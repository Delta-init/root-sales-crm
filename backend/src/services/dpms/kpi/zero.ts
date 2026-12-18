/**
 * DPMS Task 05 review (A1): a genuine zero for a count or sum. "No records" proves nothing by itself: the source may
 * not have been read, may have failed, may not know the person. A period with no official records is ZERO only when
 * authoritative source coverage confirms the whole period was read and had no events:
 *
 * 1. the metric version names the source among its `zeroCoverageSources` (a reviewed, published declaration);
 * 2. a batch from that source is COMPLETE and READY, committed at or before the snapshot being read, and its count
 *    was reconciled with the source (matched);
 * 3. the batch covers the whole period: a FULL collection from an adapter that promises complete snapshots, or a
 *    window that starts on or before the period's first day and ends on or after its last; and it started after the
 *    period ended, so no event of the period could still arrive;
 * 4. its coverage for the metric is COMPLETE (an INCOMPLETE or merely ACCEPTED gap is never proof of absence);
 * 5. the source is authorized for the entity: a group source for anything, a company source only inside that company
 *    for the whole period;
 * 6. for a person, a verified identity mapping in the source's system covers the whole period (otherwise the source
 *    may simply not know them);
 * 7. the reader's own scope covers the entity, so a zero is never the product of rows the reader can't see.
 *
 * Anything else stays MISSING. Only SUM, COUNT and DISTINCT_COUNT (and DEFAULT of a summed metric) can be zero.
 */
import { DpmsCollectionBatch, DpmsDataSource, DpmsSourceIdentity, type IDpmsMetricVersion } from "../../../models/dpms/dataModels.js";
import { DpmsAssignment } from "../../../models/dpms/peopleModels.js";
import { DpmsOrgLink, DpmsOrgUnit } from "../../../models/dpms/orgModels.js";
import type { Access } from "../authz/engine.js";
import { listAdapters } from "../data/adapters.js";
import { oid, startOfDubaiDay, tenant } from "../data/common.js";
import type { MetricAgg } from "./formula.js";

export const ZERO_AGGS: MetricAgg[] = ["SUM", "COUNT", "DISTINCT_COUNT", "DEFAULT"];
export type ZeroEvidence = { ok: true; batches: string[]; reason: string } | { ok: false; reason: string };

/** The company a unit belongs to on a day (itself, for a company); null for the group or when unknown. */
async function companyOfUnit(unitId: string, at: Date): Promise<string | null> {
  let id = unitId;
  for (let i = 0; i < 8; i++) {
    const u = await DpmsOrgUnit.findOne({ _id: id, tenant: tenant() }).select("type").lean();
    if (!u) return null;
    if (u.type === "COMPANY") return String(u._id);
    if (u.type === "GROUP") return null;
    const link = await DpmsOrgLink.findOne({ tenant: tenant(), child: oid(id), primary: true, validFrom: { $lte: at }, $or: [{ validTo: null }, { validTo: { $gt: at } }] }).select("parent").lean();
    if (!link) return null;
    id = String(link.parent);
  }
  return null;
}

export async function zeroEvidence(
  acc: Access | null,
  metric: Pick<IDpmsMetricVersion, "code" | "aggregation" | "dateBasis"> & { zeroCoverageSources?: string[] },
  agg: MetricAgg,
  q: { level: string; entityId: string | null; from: string; to: string; seq: number },
): Promise<ZeroEvidence> {
  const no = (reason: string): ZeroEvidence => ({ ok: false, reason: `${metric.code}: no official records, and ${reason}: missing, never zero` });
  const sources = metric.zeroCoverageSources ?? [];
  if (!sources.length) return no("no source is declared able to prove a zero");
  if (!ZERO_AGGS.includes(agg) || metric.aggregation !== "SUM" || metric.dateBasis === "PERIOD") return no("only counted or summed events can be zero");
  if (q.level !== "GROUP" && !q.entityId) return no("the entity isn't named");
  const start = startOfDubaiDay(q.from), end = new Date(startOfDubaiDay(q.to).getTime() + 86_400_000);

  // 7. The reader's scope must cover the entity for the whole period.
  if (acc && !acc.bypass && !acc.hasGroup("data.view")) {
    if (q.level === "GROUP") return no("the reader's scope doesn't cover the whole group");
    const last = new Date(end.getTime() - 1);
    const ok = q.level === "EMPLOYEE"
      ? (await acc.employeeAt("data.view", q.entityId!, start)).allowed && (await acc.employeeAt("data.view", q.entityId!, last)).allowed
      : (await acc.unitAt("data.view", q.entityId!, start)).allowed && (await acc.unitAt("data.view", q.entityId!, last)).allowed;
    if (!ok) return no("the reader's scope doesn't cover the entity for the whole period");
  }

  // 5. Which company the entity sat in, all period long (null: group level, or more than one company).
  let companies: Set<string | null>;
  if (q.level === "GROUP") companies = new Set([null]);
  else if (q.level === "EMPLOYEE") {
    const rows = await DpmsAssignment.find({ tenant: tenant(), employee: oid(q.entityId!), supersededAt: null, validFrom: { $lt: end }, $or: [{ validTo: null }, { validTo: { $gt: start } }] }).select("company validFrom validTo").sort({ validFrom: 1 }).lean();
    if (!rows.length || rows[0].validFrom > start) return no("the person's HRMS history doesn't cover the whole period");
    for (let i = 1; i < rows.length; i++) if (rows[i - 1].validTo && rows[i].validFrom > rows[i - 1].validTo!) return no("the person's HRMS history has a gap in the period");
    companies = new Set(rows.map((r) => String(r.company)));
  } else if (q.level === "COMPANY") companies = new Set([q.entityId]);
  else companies = new Set([await companyOfUnit(q.entityId!, start), await companyOfUnit(q.entityId!, new Date(end.getTime() - 1))]);

  const srcs = await DpmsDataSource.find({ tenant: tenant(), code: { $in: sources } }).lean();
  const adapters = new Map(listAdapters().map((a) => [a.key, a]));
  const reasons: string[] = [];
  for (const src of srcs) {
    if (src.authorizedScopeType === "COMPANY" && [...companies].some((c) => c !== String(src.authorizedScope))) { reasons.push(`${src.code} is authorized for another company`); continue; }
    // 6. A person must be known to the source for the whole period.
    if (q.level === "EMPLOYEE") {
      const id = await DpmsSourceIdentity.exists({ tenant: tenant(), employee: oid(q.entityId!), sourceSystem: src.sourceSystem, status: "VERIFIED", live: true, validFrom: { $lte: start }, $or: [{ validTo: null }, { validTo: { $gte: end } }] });
      if (!id) { reasons.push(`${src.code} has no verified identity for the person over the whole period`); continue; }
    }
    const authoritative = !!adapters.get(src.adapterKey)?.authoritativeSnapshot;
    const batches = await DpmsCollectionBatch.find({
      tenant: tenant(), source: src._id, status: "COMPLETE", readiness: "READY", commitSeq: { $type: "number", $lte: q.seq },
      "reconciliation.supported": true, "reconciliation.matched": true, startedAt: { $gte: end },
    }).select("batchId mode window metricCoverage").sort({ commitSeq: -1 }).limit(50).lean();
    for (const b of batches) {
      const whole = (b.mode === "FULL" && authoritative) || (!!b.window?.from && !!b.window?.to && b.window.from <= start && b.window.to >= end);
      if (!whole) continue;
      const cov = (b.metricCoverage ?? []).find((c) => c.metric === metric.code);
      if (cov && cov.status !== "COMPLETE") continue;
      return { ok: true, batches: [b.batchId], reason: `${metric.code}: zero events, confirmed by ${src.code}'s complete, reconciled collection ${b.batchId} covering ${q.from} to ${q.to}` };
    }
    reasons.push(`${src.code} has no complete, reconciled collection covering the whole period`);
  }
  if (!srcs.length) reasons.push("the declared sources don't exist");
  return no(reasons.join("; "));
}
