/**
 * DPMS Task 06 correction A3 (DEP-06): frozen, validated organization snapshots for calculation periods.
 *
 * takeOrgSnapshot copies what DPMS knows of the organization for a period, as known at one instant, validates it and
 * hashes it. A calculation (Task 07) resolves plans against a VALIDATED snapshot only, never the live organization:
 * a sync running meanwhile, or one that failed half-way, can't change or corrupt what the calculation sees. A rejected
 * snapshot is kept, with its problems, for audit.
 *
 * Isolated-test evidence only: whether production HRMS syncs give a clean snapshot has to be verified there (DEP-06
 * stays open until it is).
 */
import { createHash, randomBytes } from "node:crypto";
import type { Access } from "../authz/engine.js";
import { DpmsOrgLink, DpmsOrgUnit } from "../../../models/dpms/orgModels.js";
import { DpmsAssignment, DpmsDesignation, DpmsEmployee, DpmsHistoryRaw, type IDpmsAssignment, type IDpmsEmployee } from "../../../models/dpms/peopleModels.js";
import { DpmsSyncRun } from "../../../models/dpms/syncModels.js";
import { DpmsOrgSnapshot, DpmsOrgSnapshotPart, ORG_SNAPSHOT_KINDS, PART_ROWS, type IDpmsOrgSnapshot, type OrgSnapshotKind } from "../../../models/dpms/orgSnapshotModels.js";
import { httpError, startOfDubaiDay, tenant } from "../data/common.js";
import { OrgAt, audit, dayOf } from "./common.js";

export interface OrgSnapshotData {
  header: IDpmsOrgSnapshot;
  org: OrgAt;
  employees: IDpmsEmployee[];
  assignments: IDpmsAssignment[];
  designations: { _id: string; code: string }[];
  observed: { employeeSourceId: string; from: Date }[];
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v instanceof Date) return v.toISOString();
  if (v && typeof v === "object" && typeof (v as { toHexString?: unknown }).toHexString === "function") return String(v);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]));
  return v;
}
const hashOf = (rows: Record<OrgSnapshotKind, unknown[]>, period: { from: string; to: string }) =>
  createHash("sha256").update(JSON.stringify(canonical({ period, ...rows }))).digest("hex");

/** Reads the organization for a period as known at `at`, in a stable order. */
async function readOrganization(period: { from: string; to: string }, at: Date) {
  const from = startOfDubaiDay(period.from), to = new Date(startOfDubaiDay(period.to).getTime() + 86_400_000);
  const overlap = { validFrom: { $lt: to }, $or: [{ validTo: null }, { validTo: { $gt: from } }] };
  const known = { recordedAt: { $lte: at }, $and: [{ $or: [{ supersededAt: null }, { supersededAt: { $gt: at } }] }, overlap] };
  const [units, links, designations, assignments, observed] = await Promise.all([
    DpmsOrgUnit.find({ tenant: tenant(), firstSeenAt: { $lte: at } }).select("sourceSystem sourceId type name code status timeZone currency missingSince").sort({ _id: 1 }).lean(),
    DpmsOrgLink.find({ tenant: tenant(), primary: true, recordedAt: { $lte: at } }).select("parent child validFrom validTo primary").sort({ _id: 1 }).lean(),
    DpmsDesignation.find({ tenant: tenant() }).select("code").sort({ _id: 1 }).lean(),
    DpmsAssignment.find({ tenant: tenant(), ...known }).select("employee company department team designation validFrom validTo primary recordedAt").sort({ employee: 1, validFrom: 1, _id: 1 }).lean(),
    DpmsHistoryRaw.find({ tenant: tenant(), sourceSystem: "dpms-observed", from: { $gt: from, $lt: to } }).select("employeeSourceId from").sort({ _id: 1 }).lean(),
  ]);
  const people = [...new Set(assignments.map((a) => String(a.employee)))];
  const employees = await DpmsEmployee.find({ tenant: tenant(), firstSeenAt: { $lte: at }, $or: [{ _id: { $in: people } }, { joiningDate: { $gte: from, $lt: to } }] })
    .select("sourceSystem sourceId company employeeCode name employmentStatus joiningDate coverageFrom missingSince firstSeenAt").sort({ _id: 1 }).lean();
  return { units, links, designations, assignments, observed: observed.map((o) => ({ employeeSourceId: o.employeeSourceId, from: o.from })), employees };
}

/** The checks a snapshot must pass before a calculation may use it. */
async function validate(r: Awaited<ReturnType<typeof readOrganization>>, period: { from: string }) {
  const problems: string[] = [], warnings: string[] = [];
  const last = await DpmsSyncRun.findOne({ tenant: tenant() }).sort({ startedAt: -1 }).lean();
  const running = await DpmsSyncRun.countDocuments({ tenant: tenant(), status: "running", startedAt: { $gt: new Date(Date.now() - 6 * 3_600_000) } });
  const failedCompanies = (last?.failedScopes ?? []).map((f: { company: string }) => f.company);
  if (running) problems.push("An HRMS sync is running: the organization may be half-updated. Take the snapshot after it finishes.");
  if (last && (last.status === "failed" || last.status === "partial")) problems.push(`The latest HRMS sync ${last.status === "failed" ? "failed" : "finished partially"}${failedCompanies.length ? ` (${failedCompanies.join(", ")})` : ""}: the organization may be incomplete`);
  if (!last) warnings.push("No HRMS sync is recorded: this organization was loaded directly (isolated test data). Production snapshots must be verified against a real sync (DEP-06).");
  const unit = new Map(r.units.map((u) => [String(u._id), u]));
  const desig = new Set(r.designations.map((d) => String(d._id)));
  const bad = { company: 0, department: 0, team: 0, designation: 0 };
  for (const a of r.assignments) {
    if (unit.get(String(a.company))?.type !== "COMPANY") bad.company++;
    if (a.department && !unit.has(String(a.department))) bad.department++;
    if (a.team && !unit.has(String(a.team))) bad.team++;
    if (a.designation && !desig.has(String(a.designation))) bad.designation++;
  }
  for (const [k, n] of Object.entries(bad)) if (n) problems.push(`${n} organization record(s) name a ${k} DPMS doesn't have`);
  // Overlapping primary records for one person: the person would be in two places at once.
  let overlaps = 0;
  const byEmp = new Map<string, IDpmsAssignment[]>();
  for (const a of r.assignments) if (a.primary) byEmp.set(String(a.employee), [...(byEmp.get(String(a.employee)) ?? []), a as IDpmsAssignment]);
  for (const xs of byEmp.values()) for (let i = 1; i < xs.length; i++) if (!xs[i - 1].validTo || xs[i - 1].validTo! > xs[i].validFrom) overlaps++;
  if (overlaps) problems.push(`${overlaps} person(s) have overlapping primary organization records`);
  // The hierarchy at the period start: every unit's chain must end without a cycle.
  const org = OrgAt.fromData(r.units as never, r.links as never);
  const at = startOfDubaiDay(period.from);
  let cycles = 0;
  for (const u of r.units) { const c = org.chain(String(u._id), at); const top = c.at(-1)!; if (org.parentAt(top, at) && c.includes(org.parentAt(top, at)!)) cycles++; }
  if (cycles) problems.push(`${cycles} unit(s) sit in a cycle in the hierarchy`);
  const missing = r.units.filter((u) => u.missingSince).length;
  if (missing) warnings.push(`${missing} unit(s) are no longer listed by HRMS`);
  const noRecord = r.employees.filter((e) => !byEmp.has(String(e._id))).length;
  if (noRecord) warnings.push(`${noRecord} person(s) join in the period without an organization record yet`);
  return { problems, warnings, sync: { lastRunId: last ? String(last._id) : null, lastStatus: last?.status ?? null, lastFinishedAt: last?.finishedAt ?? null, running: !!running, failedCompanies } };
}

/** Takes, validates, hashes and stores a snapshot. A rejected one is stored too, and says why. */
export async function takeOrgSnapshot(acc: Access | null, period: { from: string; to: string }, reason = "") {
  const takenAt = new Date();
  const r = await readOrganization(period, takenAt);
  const v = await validate(r, period);
  const rows: Record<OrgSnapshotKind, unknown[]> = { units: r.units, links: r.links, designations: r.designations, employees: r.employees, assignments: r.assignments, observed: r.observed };
  const hash = hashOf(rows, period);
  const snapshotId = `OS-${randomBytes(5).toString("hex").toUpperCase()}`;
  let parts = 0;
  // Parts first, the header last: without its header a snapshot is never read.
  for (const kind of ORG_SNAPSHOT_KINDS) {
    const xs = rows[kind];
    const docs = [];
    for (let i = 0, seq = 0; i < Math.max(xs.length, 1); i += PART_ROWS, seq++) docs.push({ tenant: tenant(), snapshotId, kind, seq, rows: xs.slice(i, i + PART_ROWS) });
    await DpmsOrgSnapshotPart.insertMany(docs, { ordered: true });
    parts += docs.length;
  }
  const header = await DpmsOrgSnapshot.create({
    tenant: tenant(), snapshotId, periodFrom: period.from, periodTo: period.to, takenAt, status: v.problems.length ? "REJECTED" : "VALIDATED",
    problems: v.problems, warnings: v.warnings, counts: Object.fromEntries(ORG_SNAPSHOT_KINDS.map((k) => [k, rows[k].length])) as Record<OrgSnapshotKind, number>,
    parts, sync: v.sync, hash, reason, takenByEmail: acc?.principal.email ?? "calculation engine",
  });
  await audit(acc, header.status === "VALIDATED" ? "org_snapshot.validated" : "org_snapshot.rejected", "org_snapshot", snapshotId, null, { snapshot: snapshotId, period: `${period.from} to ${period.to}`, status: header.status, people: header.counts.employees, records: header.counts.assignments, problems: v.problems.join("; ") || null, hash }, reason, snapshotId);
  return header.toObject();
}

const cache = new Map<string, OrgSnapshotData>();
/** A stored snapshot, rebuilt in memory; its hash is checked against its rows on every load. */
export async function loadOrgSnapshot(snapshotId: string): Promise<OrgSnapshotData> {
  const hit = cache.get(`${tenant()}|${snapshotId}`);
  if (hit) return hit;
  const header = await DpmsOrgSnapshot.findOne({ tenant: tenant(), snapshotId }).lean();
  if (!header) throw httpError(`Organization snapshot ${snapshotId} not found`, 404);
  const parts = await DpmsOrgSnapshotPart.find({ tenant: tenant(), snapshotId }).sort({ kind: 1, seq: 1 }).lean();
  if (parts.length !== header.parts) throw httpError(`Organization snapshot ${snapshotId} is incomplete (${parts.length} of ${header.parts} parts)`, 409);
  const rows = Object.fromEntries(ORG_SNAPSHOT_KINDS.map((k) => [k, parts.filter((p) => p.kind === k).flatMap((p) => p.rows)])) as Record<OrgSnapshotKind, unknown[]>;
  // Mixed fields come back with ObjectIds and Dates intact; the hash must match what was stored.
  if (hashOf(rows, { from: header.periodFrom, to: header.periodTo }) !== header.hash) throw httpError(`Organization snapshot ${snapshotId} doesn't match its hash: it can't be used`, 409);
  const data: OrgSnapshotData = {
    header, org: OrgAt.fromData(rows.units as never, rows.links as never),
    employees: rows.employees as IDpmsEmployee[], assignments: rows.assignments as IDpmsAssignment[],
    designations: (rows.designations as { _id: unknown; code: string }[]).map((d) => ({ _id: String(d._id), code: d.code })),
    observed: rows.observed as { employeeSourceId: string; from: Date }[],
  };
  if (cache.size > 20) cache.delete(cache.keys().next().value!);
  cache.set(`${tenant()}|${snapshotId}`, data);
  return data;
}

/** Task 07 readiness: would a snapshot of the organization for this period validate now? Reads only; stores nothing. */
export async function checkOrganization(period: { from: string; to: string }) {
  const r = await readOrganization(period, new Date());
  const v = await validate(r, period);
  return { valid: !v.problems.length, problems: v.problems, warnings: v.warnings, people: r.employees.length, records: r.assignments.length };
}

/** The latest VALIDATED snapshot for exactly this period, if any. */
export async function latestValidated(period: { from: string; to: string }) {
  return DpmsOrgSnapshot.findOne({ tenant: tenant(), periodFrom: period.from, periodTo: period.to, status: "VALIDATED" }).sort({ takenAt: -1 }).lean();
}

export function describeSnapshot(s: IDpmsOrgSnapshot) {
  return { snapshotId: s.snapshotId, period: { from: s.periodFrom, to: s.periodTo }, takenAt: s.takenAt, takenDay: dayOf(s.takenAt), status: s.status, problems: s.problems, warnings: s.warnings, counts: s.counts, sync: s.sync, hash: s.hash, takenByEmail: s.takenByEmail, reason: s.reason };
}
