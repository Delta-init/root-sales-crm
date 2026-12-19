/**
 * DPMS Task 07: calculation runs and results for the API. Creating a run checks the permission (calc.run, or
 * calc.recalculate for a recalculation) over every entity it would calculate, in the database; the requester's own
 * result is never part of a run they start. Reads are scoped in the database by the companies and departments a
 * run or result covers, historically (a transferred person's result stays visible to both sides, each seeing only
 * its own days). Only completed runs' results are ever read.
 */
import { createHash, randomBytes } from "node:crypto";
import mongoose, { type PipelineStage } from "mongoose";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";
import { DpmsAudit } from "../../../models/dpms/syncModels.js";
import { DpmsAssignment } from "../../../models/dpms/peopleModels.js";
import { DpmsObservation } from "../../../models/dpms/dataModels.js";
import { DpmsAssignmentBatch } from "../../../models/dpms/scorecardModels.js";
import {
  CALC_ENGINE_VERSION, CALC_LEVELS, CALC_MODES, CALC_RUN_KINDS, DpmsCalcResult, DpmsCalcRun, DpmsCalcSchedule, PRORATE_BASES, SCHEDULE_FREQUENCIES,
  type CalcLevel, type CalcMode, type CalcRunKind, type IDpmsCalcResult, type IDpmsCalcRun, type ProrateBasis,
} from "../../../models/dpms/calcModels.js";
import { httpError, tenant } from "../data/common.js";
import { visibleSeq } from "../data/commit.js";
import { resolveFor } from "../policy/service.js";
import { periodAt, livePeriod, type Period } from "../policy/periods.js";
import { PERIOD_TYPES, type PeriodType } from "../policy/types.js";
import { OrgAt, audit, covers, oidOf, pageOf, paged, scopeQuery, selfEmployee } from "../scorecard/common.js";
import { resolveMany } from "../scorecard/resolve.js";
import { checkOrganization } from "../scorecard/orgSnapshot.js";
import { dayIn, validTimeZone } from "../data/normalize.js";
import { startOfDayIn, zoneOf } from "./engine.js";

const oid = (s: string) => new mongoose.Types.ObjectId(s);
const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const RUN_FIELDS_LIST = "runId runSeq kind mode level periodType periodFrom periodTo periodKey status progress requestedByEmail reason queuedAt startedAt completedAt finishedAt durationMs recalcOf causes scheduleId attempts cancelRequested error dataSeq orgSnapshotId engineVersion options";

/* ── Global blockers ──────────────────────────────────────────────────────── */

/**
 * What keeps every result monitoring-only, whatever its data. DEP-06: a run's organization snapshot supports official
 * results only once evidence of a verified HRMS sync is recorded against it and approved by a second person
 * (Task 07 A5). No environment variable establishes that.
 */
export async function globalBlockers(orgWarnings: string[] = [], snapshotId: string | null = null): Promise<string[]> {
  const out: string[] = [];
  // Task 07 A5: only persisted, approved evidence on the run's own snapshot lifts DEP-06; no environment variable does.
  const { orgEvidenceBlockers } = await import("../scorecard/orgSnapshot.js");
  out.push(...(snapshotId ? await orgEvidenceBlockers(snapshotId) : ["DEP-06: results are monitoring-only until the run's organization snapshot has evidence of a verified HRMS sync, approved by a second person"]));
  for (const w of orgWarnings) out.push(`Organization snapshot: ${w}`);
  return out;
}

/* ── Periods ──────────────────────────────────────────────────────────────── */

async function periodContext() {
  const p = await resolveFor(null, new Date());
  return { timeZone: p.config.general.timeZone ?? "Asia/Dubai", financialYearStart: p.config.general.financialYearStart, weekStartsOn: p.config.general.weekStartsOn };
}

/** The period a run calculates: the period of a type containing a day (or a custom range); live runs stop at today. */
export async function runPeriod(input: { periodType?: unknown; date?: unknown; from?: unknown; to?: unknown; mode?: unknown }, now = new Date()) {
  const type = String(input.periodType ?? "MONTHLY").toUpperCase() as PeriodType;
  if (!PERIOD_TYPES.includes(type)) throw httpError(`The period type is one of ${PERIOD_TYPES.join(", ")}`);
  const ctx = await periodContext();
  const at = input.date ? new Date(`${String(input.date)}T12:00:00Z`) : now;
  if (Number.isNaN(at.getTime())) throw httpError("The date is YYYY-MM-DD");
  const p: Period = periodAt(type, at, ctx, type === "CUSTOM" ? { from: String(input.from ?? ""), to: String(input.to ?? "") } : undefined);
  const mode = String(input.mode ?? "PERIOD_END") as CalcMode;
  if (mode === "LIVE") {
    const live = livePeriod(p, now);
    const last = new Date(Math.min(Date.parse(p.end), now.getTime()) - 1);
    const lastDay = new Intl.DateTimeFormat("en-CA", { timeZone: p.timeZone }).format(last);
    if (lastDay < p.firstDay) throw httpError("The period hasn't started: there is nothing to monitor yet");
    return { type, key: p.key, label: p.label, from: p.firstDay, to: lastDay < p.lastDay ? lastDay : p.lastDay, complete: !!live.complete, timeZone: p.timeZone };
  }
  return { type, key: p.key, label: p.label, from: p.firstDay, to: p.lastDay, complete: Date.parse(p.end) <= now.getTime(), timeZone: p.timeZone };
}

/* ── Entities ─────────────────────────────────────────────────────────────── */

type ScopeIn = { company?: unknown; department?: unknown; entities?: unknown };

/** The entities a run would calculate, restricted in the database to what the requester may calculate. */
export async function runEntities(acc: Access | null, permission: string, level: CalcLevel, period: { from: string; to: string; timeZone: string }, scope: ScopeIn) {
  const org = await new OrgAt().load();
  const from = startOfDayIn(period.from, period.timeZone), to = new Date(startOfDayIn(period.to, period.timeZone).getTime() + 86_399_000);
  const company = scope.company ? String(scope.company) : null, department = scope.department ? String(scope.department) : null;
  const explicit = Array.isArray(scope.entities) && scope.entities.length ? [...new Set(scope.entities.map(String))] : null;
  for (const x of [company, department, ...(explicit ?? [])]) if (x && !mongoose.isValidObjectId(x)) throw httpError(`${x} isn't an id`);
  const self = acc ? selfEmployee(acc) : null;
  let ids: string[] = [];
  const companies = new Set<string>(), departments = new Set<string>();
  if (level === "EMPLOYEE") {
    const q: Record<string, unknown> = { tenant: tenant(), supersededAt: null, validFrom: { $lte: to }, $or: [{ validTo: null }, { validTo: { $gt: from } }] };
    const and: Record<string, unknown>[] = [];
    if (company) and.push({ company: oid(company) });
    if (department) and.push({ department: { $in: org.descendants(department).map(oidOf) } });
    if (explicit) and.push({ employee: { $in: explicit.map(oid) } });
    if (acc) and.push(await scopeQuery(acc, permission, org, { selfField: "employee", noGroupWide: true }));
    const rows = await DpmsAssignment.find(and.length ? { ...q, $and: and } : q).select("employee company department").lean();
    for (const r of rows) { ids.push(String(r.employee)); companies.add(String(r.company)); if (r.department) departments.add(String(r.department)); }
    ids = [...new Set(ids)];
    if (explicit) {
      const missing = explicit.filter((e) => !ids.includes(e));
      if (missing.length && acc) await denied(acc, permission, { entities: missing.length }).catch(() => undefined);
      if (missing.length) throw httpError(`${missing.length} of the people asked for can't be calculated by you for this period (outside your scope, or no organization record in it)`, 403);
    }
  } else {
    const types: Record<string, string[]> = { TEAM: ["TEAM"], DEPARTMENT: ["DEPARTMENT", "SUBDEPARTMENT"], COMPANY: ["COMPANY"], GROUP: ["GROUP"] };
    let units = org.allUnits().filter((u) => types[level].includes(u.type) && !org.derivedTeam(String(u._id)));
    if (explicit) units = units.filter((u) => explicit.includes(String(u._id)));
    if (company) units = units.filter((u) => String(u._id) === company || org.companyOf(String(u._id), from) === company);
    if (department) units = units.filter((u) => org.chain(String(u._id), from).includes(department));
    for (const u of units) {
      const id = String(u._id);
      const c = u.type === "GROUP" ? null : u.type === "COMPANY" ? id : org.companyOf(id, from);
      const d = ["DEPARTMENT", "SUBDEPARTMENT", "TEAM"].includes(u.type) ? id : null;
      if (acc && !(await covers(acc, permission, { company: c, department: d }))) {
        if (explicit) { await denied(acc, permission, { unit: u.name }).catch(() => undefined); throw httpError(`You can't calculate ${u.name}`, 403); }
        continue;
      }
      ids.push(id);
      if (c) companies.add(c);
      if (d) departments.add(d);
    }
  }
  let excludedSelf: string | null = null;
  if (self && ids.includes(self)) {
    ids = ids.filter((x) => x !== self);
    excludedSelf = self;
    if (!ids.length) { if (acc) await denied(acc, permission, { entity: "own result" }).catch(() => undefined); throw httpError("Nobody calculates their own result: ask someone else to run it", 403); }
  }
  return { ids, excludedSelf, companies: [...companies], departments: [...departments] };
}

/**
 * Task 07 A4: a queued run is authorized again just before it executes. The requester must still be an active Root
 * user holding the permission over each entity (grants revoked or expired since queuing take effect); entities they no
 * longer cover are dropped. A scheduled run needs its schedule still enabled. Returns what may still be calculated.
 */
export async function revalidateRun(run: Pick<IDpmsCalcRun, "runId" | "kind" | "level" | "periodFrom" | "periodTo" | "scope" | "entities" | "requestedById" | "requestedByEmail" | "scheduleId" | "options">): Promise<{ ok: string[]; dropped: string[]; reason: string }> {
  const all = run.entities.map(String);
  if (run.scheduleId) {
    const sch = await DpmsCalcSchedule.findOne({ tenant: tenant(), scheduleId: run.scheduleId }).select("enabled").lean();
    return sch?.enabled ? { ok: all, dropped: [], reason: "" } : { ok: [], dropped: all, reason: `Schedule ${run.scheduleId} was disabled after the run was queued` };
  }
  if (!run.requestedById) return { ok: [], dropped: all, reason: "The run has no requester to authorize it" };
  const { AdminUser } = await import("../../../models/AdminUser.js");
  const u = await AdminUser.findById(run.requestedById).select("email role status").lean();
  if (!u || u.status !== "active") return { ok: [], dropped: all, reason: `${run.requestedByEmail} is no longer an active Root user` };
  const { accessFor, resolveMode } = await import("../authz/engine.js");
  const mode = (await resolveMode()).mode;
  if (!mode) return { ok: [], dropped: all, reason: "DPMS's authorization mode is misconfigured: nothing runs until it is fixed" };
  const acc = await accessFor({ adminId: run.requestedById, email: u.email, role: u.role }, mode);
  const permission = ["HISTORICAL", "AFFECTED"].includes(run.kind) ? "calc.recalculate" : "calc.run";
  if (!acc.has(permission)) return { ok: [], dropped: all, reason: `${run.requestedByEmail} no longer holds ${permission}` };
  let allowed: Set<string>;
  try {
    const r = await runEntities(acc, permission, run.level, { from: run.periodFrom, to: run.periodTo, timeZone: zoneOf(run) }, { company: run.scope?.company ?? undefined, department: run.scope?.department ?? undefined });
    allowed = new Set(r.ids);
  } catch { allowed = new Set(); }
  const ok = all.filter((e) => allowed.has(e));
  const dropped = all.filter((e) => !allowed.has(e));
  return { ok, dropped, reason: dropped.length ? `${run.requestedByEmail} no longer covers ${dropped.length} of the run's entities (grants revoked or expired since it was queued)` : "" };
}

/* ── Creating, cancelling, retrying ───────────────────────────────────────── */

export interface RunInput extends ScopeIn {
  kind?: unknown; mode?: unknown; level?: unknown; periodType?: unknown; date?: unknown; from?: unknown; to?: unknown;
  idempotencyKey?: unknown; reason?: unknown; prorateBasis?: unknown; recalcOf?: unknown; causes?: unknown; scheduleId?: unknown;
  /** Task 07 A5: calculate on this validated snapshot of exactly the run's period (how a run can become official). */
  orgSnapshotId?: unknown;
}

async function nextSeq() {
  const last = await DpmsCalcRun.findOne({ tenant: tenant() }).sort({ runSeq: -1 }).select("runSeq").lean();
  return (last?.runSeq ?? 0) + 1;
}

/** Queues a run. Idempotent by key: the same key and request return the same run; a different request is refused. */
export async function createRun(acc: Access | null, input: RunInput, system: { email: string } | null = null) {
  const kind = String(input.kind ?? "MANUAL").toUpperCase() as CalcRunKind;
  if (!CALC_RUN_KINDS.includes(kind)) throw httpError(`The run kind is one of ${CALC_RUN_KINDS.join(", ")}`);
  const mode = String(input.mode ?? "PERIOD_END").toUpperCase() as CalcMode;
  if (!CALC_MODES.includes(mode)) throw httpError(`The mode is LIVE or PERIOD_END`);
  const level = String(input.level ?? "EMPLOYEE").toUpperCase() as CalcLevel;
  if (!CALC_LEVELS.includes(level)) throw httpError(`The level is one of ${CALC_LEVELS.join(", ")}`);
  const prorateBasis = String(input.prorateBasis ?? "CALENDAR_DAYS").toUpperCase() as ProrateBasis;
  if (!PRORATE_BASES.includes(prorateBasis)) throw httpError("Prorating is by CALENDAR_DAYS or WORKING_DAYS");
  const reason = String(input.reason ?? "").trim();
  if (reason.length < 5) throw httpError("Give a reason for the run (5+ characters)");
  const recalc = kind === "HISTORICAL" || kind === "AFFECTED" || !!input.recalcOf;
  const permission = recalc ? "calc.recalculate" : "calc.run";
  if (acc && !acc.has(permission)) { await denied(acc, permission, { kind }).catch(() => undefined); throw httpError(`Starting this run needs ${permission}`, 403); }
  const period = await runPeriod({ ...input, mode });
  if (kind === "HISTORICAL" && period.to >= dayIn(new Date(), period.timeZone)) throw httpError("A historical recalculation is for a period that has ended");
  const ent = await runEntities(acc, permission, level, period, input);
  if (!ent.ids.length) throw httpError("Nothing to calculate: no one in this scope and period", 422);
  const scope = { company: input.company ? oid(String(input.company)) : null, department: input.department ? oid(String(input.department)) : null, entities: Array.isArray(input.entities) && input.entities.length ? ent.ids.map(oid) : null };
  // Task 07 A5: a run is calculated on a chosen, validated snapshot of exactly its period only when asked to
  // (that is how a run can become official); otherwise the worker freezes a new one, which has no evidence.
  let pinnedSnapshot: string | null = null;
  if (input.orgSnapshotId) {
    const { DpmsOrgSnapshot } = await import("../../../models/dpms/orgSnapshotModels.js");
    const snap = await DpmsOrgSnapshot.findOne({ tenant: tenant(), snapshotId: String(input.orgSnapshotId) }).select("snapshotId status periodFrom periodTo").lean();
    if (!snap) throw httpError(`Organization snapshot ${input.orgSnapshotId} not found`, 404);
    if (snap.status !== "VALIDATED") throw httpError(`Organization snapshot ${snap.snapshotId} isn't validated (${snap.status})`, 422);
    if (snap.periodFrom !== period.from || snap.periodTo !== period.to) throw httpError(`Organization snapshot ${snap.snapshotId} covers ${snap.periodFrom} to ${snap.periodTo}, not this run's period`, 422);
    pinnedSnapshot = snap.snapshotId;
  }
  const request = { kind, mode, level, period: [period.type, period.from, period.to], scope: { c: scope.company && String(scope.company), d: scope.department && String(scope.department), e: [...ent.ids].sort() }, prorateBasis, recalcOf: input.recalcOf ?? null, ...(pinnedSnapshot ? { orgSnapshotId: pinnedSnapshot } : {}) };
  const requestHash = sha(request);
  const idem = input.idempotencyKey ? String(input.idempotencyKey).slice(0, 200) : null;
  if (idem) {
    const existing = await DpmsCalcRun.findOne({ tenant: tenant(), idempotencyKey: idem }).lean();
    if (existing) {
      if (existing.requestHash !== requestHash) throw httpError(`The idempotency key ${idem} was used for a different run (${existing.runId})`, 409);
      return { run: existing, replayed: true };
    }
  }
  const activeLock = sha({ level, mode, from: period.from, to: period.to, scope: request.scope });
  const email = acc?.principal.email ?? system?.email ?? "calculation scheduler";
  for (let attempt = 0; attempt < 5; attempt++) {
    const runSeq = await nextSeq();
    try {
      const run = await DpmsCalcRun.create({
        tenant: tenant(), runId: `CR-${String(runSeq).padStart(6, "0")}-${randomBytes(2).toString("hex").toUpperCase()}`, runSeq, kind, mode, level,
        periodType: period.type, periodFrom: period.from, periodTo: period.to, periodKey: period.key,
        scope, entities: ent.ids.map(oid), excludedSelf: ent.excludedSelf ? oid(ent.excludedSelf) : null,
        scopeCompanies: ent.companies.map(oid), scopeDepartments: ent.departments.map(oid),
        options: { prorateBasis, timeZone: period.timeZone }, status: "QUEUED", activeLock, idempotencyKey: idem, requestHash,
        dataSeq: await visibleSeq(), knownAt: new Date(), orgSnapshotId: pinnedSnapshot, engineVersion: CALC_ENGINE_VERSION,
        progress: { total: ent.ids.length, done: 0, skipped: 0, failed: 0, byState: {}, skippedByReason: {} },
        recalcOf: input.recalcOf ? String(input.recalcOf) : null, causes: Array.isArray(input.causes) ? input.causes : [],
        scheduleId: input.scheduleId ? String(input.scheduleId) : null,
        requestedByEmail: email, requestedById: acc?.principal.adminId ?? null, reason, queuedAt: new Date(),
      });
      await audit(acc, "calc_run.queued", "calc_run", run.runId, null, { run: run.runId, kind, mode, level, period: `${period.from} to ${period.to}`, entities: ent.ids.length, ownResultExcluded: !!ent.excludedSelf, dataSeq: run.dataSeq, recalcOf: run.recalcOf }, reason, run.runId);
      return { run: run.toObject(), replayed: false };
    } catch (e) {
      const err = e as { code?: number; keyPattern?: Record<string, number> };
      if (err.code !== 11000) throw e;
      if (err.keyPattern?.activeLock) {
        const busy = await DpmsCalcRun.findOne({ tenant: tenant(), activeLock }).select("runId status").lean();
        throw httpError(`A run for this level, period and scope is already ${busy?.status.toLowerCase() ?? "active"} (${busy?.runId ?? "?"}): cancel it or wait`, 409);
      }
      if (err.keyPattern?.idempotencyKey) return createRun(acc, input, system);
      // runSeq taken by a concurrent request: take the next.
    }
  }
  throw httpError("Couldn't queue the run: try again", 503);
}

/** Who may act on a run: whoever started it (still holding the permission), or someone covering everything it covers. */
async function mayAct(acc: Access, permission: string, run: Pick<IDpmsCalcRun, "requestedByEmail" | "scopeCompanies" | "scopeDepartments">) {
  if (!acc.has(permission)) return false;
  if (acc.bypass || acc.hasGroup(permission)) return true;
  if (run.requestedByEmail.toLowerCase() === acc.principal.email.toLowerCase()) return true;
  if (!run.scopeCompanies.length) return false;
  for (const c of run.scopeCompanies) if (!(await acc.coversCompany(permission, String(c)))) return false;
  return true;
}
async function mayRead(acc: Access, permission: string, run: Pick<IDpmsCalcRun, "requestedByEmail" | "scopeCompanies" | "scopeDepartments">) {
  if (acc.bypass || acc.hasGroup(permission)) return true;
  if (!acc.has(permission)) return false;
  if (run.requestedByEmail.toLowerCase() === acc.principal.email.toLowerCase()) return true;
  for (const c of run.scopeCompanies) if (await acc.coversCompany(permission, String(c))) return true;
  for (const d of run.scopeDepartments) if ((await acc.unitAt(permission, String(d), new Date())).allowed) return true;
  return false;
}
async function loadRun(acc: Access, runId: string, permission: string, act = false) {
  const run = await DpmsCalcRun.findOne({ tenant: tenant(), runId }).lean();
  const ok = run && (act ? await mayAct(acc, permission, run) : await mayRead(acc, permission, run));
  if (!run || !ok) { await denied(acc, permission, { run: runId }).catch(() => undefined); throw httpError("Not found", 404); }
  return run;
}

export async function cancelRun(acc: Access, runId: string, reason: unknown) {
  const run = await loadRun(acc, runId, "calc.cancel", true);
  const why = String(reason ?? "").trim();
  if (why.length < 5) throw httpError("Give a reason for cancelling (5+ characters)");
  if (run.status === "QUEUED") {
    const r = await DpmsCalcRun.updateOne({ tenant: tenant(), runId, status: "QUEUED" }, { $set: { status: "CANCELLED", activeLock: null, cancelRequested: true, cancelledByEmail: acc.principal.email, cancelReason: why, finishedAt: new Date() } });
    if (!r.modifiedCount) return cancelRun(acc, runId, reason);
  } else if (run.status === "RUNNING") {
    // The worker stops at its next chunk; nothing it wrote ever becomes visible.
    await DpmsCalcRun.updateOne({ tenant: tenant(), runId, status: "RUNNING" }, { $set: { cancelRequested: true, cancelledByEmail: acc.principal.email, cancelReason: why } });
  } else throw httpError(`The run is ${run.status.toLowerCase()}: there is nothing to cancel`, 409);
  await audit(acc, "calc_run.cancel_requested", "calc_run", runId, { status: run.status }, { cancelRequested: true }, why, runId);
  return DpmsCalcRun.findOne({ tenant: tenant(), runId }).select(RUN_FIELDS_LIST).lean();
}

/** A failed run goes back to the queue; it resumes where it stopped (entities already calculated aren't redone). */
export async function retryRun(acc: Access, runId: string, reason: unknown) {
  const run = await loadRun(acc, runId, "calc.run", true);
  if (run.status !== "FAILED") throw httpError(`Only a failed run is retried; this one is ${run.status.toLowerCase()}`, 409);
  const why = String(reason ?? "").trim() || "Retry";
  const activeLock = sha({ level: run.level, mode: run.mode, from: run.periodFrom, to: run.periodTo, scope: { c: run.scope.company && String(run.scope.company), d: run.scope.department && String(run.scope.department), e: run.entities.map(String).sort() } });
  try {
    await DpmsCalcRun.updateOne({ tenant: tenant(), runId, status: "FAILED" }, { $set: { status: "QUEUED", activeLock, attempts: 0, lease: { owner: null, until: null }, finishedAt: null, queuedAt: new Date() } });
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("Another run for this level, period and scope is active", 409);
    throw e;
  }
  await audit(acc, "calc_run.retried", "calc_run", runId, { status: "FAILED", error: run.error }, { status: "QUEUED" }, why, runId);
  return DpmsCalcRun.findOne({ tenant: tenant(), runId }).select(RUN_FIELDS_LIST).lean();
}

/* ── Reading runs ─────────────────────────────────────────────────────────── */

async function runScope(acc: Access, permission = "calc.view") {
  if (acc.bypass || acc.hasGroup(permission)) return {};
  const org = await new OrgAt().load();
  const s = await scopeQuery(acc, permission, org, { companyField: "scopeCompanies", departmentField: "scopeDepartments", noGroupWide: true });
  return { $or: [{ requestedByEmail: acc.principal.email }, s] };
}

export async function listRuns(acc: Access, q: Record<string, unknown>) {
  const p = pageOf(q, 25);
  const f: Record<string, unknown> = { tenant: tenant(), ...(await runScope(acc)) };
  if (q.status) f.status = { $in: String(q.status).split(",") };
  if (q.kind) f.kind = String(q.kind);
  if (q.level) f.level = String(q.level);
  if (q.periodFrom) f.periodFrom = String(q.periodFrom);
  if (q.periodTo) f.periodTo = String(q.periodTo);
  const [items, total] = await Promise.all([
    DpmsCalcRun.find(f).sort({ runSeq: -1 }).skip(p.skip).limit(p.pageSize).select(RUN_FIELDS_LIST).lean(),
    DpmsCalcRun.countDocuments(f),
  ]);
  return paged(items, total, p);
}

export async function getRun(acc: Access, runId: string) {
  const run = await loadRun(acc, runId, "calc.view");
  const { entities, ...rest } = run;
  return { ...rest, entityCount: entities.length, ownResultExcluded: !!run.excludedSelf, resultsVisible: run.status === "COMPLETED" };
}

/** Overview: queue, recent runs and the current results' states in the reader's scope. */
export async function overview(acc: Access) {
  const s = await runScope(acc);
  const [byStatus, recent, scheduled] = await Promise.all([
    DpmsCalcRun.aggregate([{ $match: { tenant: tenant(), ...s } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
    DpmsCalcRun.find({ tenant: tenant(), ...s }).sort({ runSeq: -1 }).limit(8).select(RUN_FIELDS_LIST).lean(),
    DpmsCalcSchedule.countDocuments({ tenant: tenant(), enabled: true }),
  ]);
  return {
    runs: Object.fromEntries(byStatus.map((x) => [x._id, x.n])), recent, enabledSchedules: scheduled,
    worker: { enabled: process.env.DPMS_CALC_WORKER === "on", note: process.env.DPMS_CALC_WORKER === "on" ? "The worker processes queued runs" : "The worker is off in this environment: queued runs wait (DPMS_CALC_WORKER)" },
    scheduler: { enabled: process.env.DPMS_CALC_SCHEDULER === "on", note: process.env.DPMS_CALC_SCHEDULER === "on" ? "Enabled schedules queue runs" : "The scheduler is off in this environment: no schedule queues anything (DPMS_CALC_SCHEDULER)" },
    engineVersion: CALC_ENGINE_VERSION, blockers: await globalBlockers(),
  };
}

/* ── Results ──────────────────────────────────────────────────────────────── */

async function resultScope(acc: Access) {
  const org = await new OrgAt().load();
  return scopeQuery(acc, "calc.view", org, { companyField: "scopeCompanies", departmentField: "scopeDepartments", selfField: "entity", noGroupWide: true });
}
const LIST_PROJECTION = { segments: 0, references: 0 } as const;

/**
 * Results of one completed run, or the current results for a period (the latest completed run per entity). Only
 * completed runs are read: a running, failed or cancelled run's results never show.
 */
export async function listResults(acc: Access, q: Record<string, unknown>) {
  const p = pageOf(q, 50);
  const scope = await resultScope(acc);
  const match: Record<string, unknown> = { tenant: tenant(), ...scope };
  let current = false;
  if (q.runId) {
    const run = await loadRun(acc, String(q.runId), "calc.view");
    if (run.status !== "COMPLETED") return { ...paged([], 0, p), run: run.runId, status: run.status, note: `The run is ${run.status.toLowerCase()}: its results are visible only once it completes` };
    match.runId = run.runId;
  } else {
    const level = String(q.level ?? "EMPLOYEE"), mode = String(q.mode ?? "PERIOD_END");
    if (!q.periodFrom || !q.periodTo) throw httpError("Give a run, or a period (periodFrom, periodTo)");
    const runs = await DpmsCalcRun.find({ tenant: tenant(), status: "COMPLETED", level, mode, periodFrom: String(q.periodFrom), periodTo: String(q.periodTo) }).select("runId").lean();
    Object.assign(match, { runId: { $in: runs.map((r) => r.runId) }, entityType: level, mode, periodFrom: String(q.periodFrom), periodTo: String(q.periodTo) });
    current = true;
  }
  if (q.company && mongoose.isValidObjectId(String(q.company))) match.scopeCompanies = oid(String(q.company));
  if (q.department && mongoose.isValidObjectId(String(q.department))) match.scopeDepartments = oid(String(q.department));
  if (q.search) match.entityLabel = { $regex: String(q.search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  const after: Record<string, unknown> = {};
  if (q.state) after.state = { $in: String(q.state).split(",") };
  if (q.official === "1") after["official.eligible"] = true;
  if (q.official === "0") after["official.eligible"] = false;
  const pipeline: PipelineStage[] = [{ $match: match }];
  // Task 07 A3: the current result is the latest completed, valid one. A recalculation that failed for an entity
  // never replaces its previous result; it shows as the latest attempt instead.
  if (current) pipeline.push(
    { $sort: { entity: 1, runSeq: -1 } },
    { $group: { _id: "$entity", latestAttempt: { $first: { runId: "$runId", state: "$state", runSeq: "$runSeq" } }, any: { $first: "$$ROOT" }, valid: { $push: { $cond: [{ $ne: ["$state", "FAILED"] }, "$$ROOT", "$$REMOVE"] } }, revisions: { $sum: 1 } } },
    // The latest valid result; only an entity that never had one shows its (failed) latest attempt.
    { $replaceRoot: { newRoot: { $mergeObjects: [{ $ifNull: [{ $first: "$valid" }, "$any"] }, { revisions: "$revisions", latestAttempt: "$latestAttempt" }] } } },
  );
  if (Object.keys(after).length) pipeline.push({ $match: after });
  pipeline.push({ $facet: {
    items: [{ $sort: { entityLabel: 1, entity: 1 } }, { $skip: p.skip }, { $limit: p.pageSize }, { $project: LIST_PROJECTION }],
    total: [{ $count: "n" }],
    byState: [{ $group: { _id: "$state", n: { $sum: 1 } } }],
    official: [{ $group: { _id: "$official.eligible", n: { $sum: 1 } } }],
  } });
  const [r] = await DpmsCalcResult.aggregate(pipeline).allowDiskUse(true);
  return {
    ...paged(r.items as IDpmsCalcResult[], r.total[0]?.n ?? 0, p),
    byState: Object.fromEntries((r.byState as { _id: string; n: number }[]).map((x) => [x._id, x.n])),
    officiallyEligible: (r.official as { _id: boolean; n: number }[]).find((x) => x._id === true)?.n ?? 0,
    current,
  };
}

/** A result with its explanation; segments outside the reader's scope are hidden (a transferred person's other side). */
export async function getResult(acc: Access, id: string) {
  if (!mongoose.isValidObjectId(id)) throw httpError("Not found", 404);
  const r = await DpmsCalcResult.findOne({ tenant: tenant(), _id: oid(id) }).lean();
  const run = r ? await DpmsCalcRun.findOne({ tenant: tenant(), runId: r.runId }).select("status runSeq kind recalcOf causes requestedByEmail reason completedAt").lean() : null;
  if (!r || !run || run.status !== "COMPLETED") throw httpError("Not found", 404);
  const visible = await segmentsVisible(acc, r);
  if (!visible.some(Boolean)) { await denied(acc, "calc.view", { result: id }).catch(() => undefined); throw httpError("Not found", 404); }
  // A3: only a newer valid result supersedes this one; a failed recalculation doesn't.
  const newer = await DpmsCalcResult.find({ tenant: tenant(), entity: r.entity, entityType: r.entityType, periodFrom: r.periodFrom, periodTo: r.periodTo, mode: r.mode, runSeq: { $gt: r.runSeq }, state: { $ne: "FAILED" } }).select("runId").lean();
  const committedNewer = newer.length ? await DpmsCalcRun.countDocuments({ tenant: tenant(), runId: { $in: newer.map((x) => x.runId) }, status: "COMPLETED" }) : 0;
  const segments = r.segments.map((s, i) => (visible[i] ? s : { from: s.from, to: s.to, days: s.days, eligibleDays: s.eligibleDays, share: s.share, redacted: true, plans: [], score: null, reasons: ["Outside your scope"], planState: "", org: null, policyKey: null, scored: s.scored }));
  // A reader who sees only part of the period sees only the references of that part (which templates, KPI versions
  // and rules applied in the hidden days is itself outside their scope).
  let references = r.references;
  if (visible.some((v) => !v)) {
    const shown = r.segments.filter((_, i) => visible[i]);
    const plans = shown.flatMap((s) => s.plans);
    const kpis = new Set(plans.flatMap((p) => p.items.map((i) => i.kpiVersionId)));
    const tpls = new Set(plans.map((p) => p.templateVersionId).filter(Boolean));
    const rules = new Set(plans.map((p) => p.ruleVersionId));
    const pols = new Set(shown.map((s) => s.policyKey).filter(Boolean));
    references = { ...r.references, frozenPlanHash: null, kpiVersions: r.references.kpiVersions.filter((x) => kpis.has(x)), templateVersions: r.references.templateVersions.filter((x) => tpls.has(x)), assignmentRules: r.references.assignmentRules.filter((x) => rules.has(x)), policies: r.references.policies.filter((x) => pols.has(x)), overrides: [] };
  }
  const versions = await resultVersions({ entity: String(r.entity), entityType: r.entityType, periodFrom: r.periodFrom, periodTo: r.periodTo, mode: r.mode });
  // Task 08A: a reader who sees only part of the period never sees the whole period's score, grade or coverage.
  if (visible.some((v) => !v)) {
    const score = { ...r.score, unrounded: null, rounded: null, grade: null, gradeLabel: null, clamped: null, coverage: null };
    return { ...r, score, dayCoverage: null, reasons: [], limitations: [], official: { eligible: false, reasons: ["Part of this period is outside your scope: its overall result isn't shown"] }, segments, references, redactedSegments: visible.filter((v) => !v).length, superseded: committedNewer > 0, run, versions };
  }
  return { ...r, segments, references, redactedSegments: 0, superseded: committedNewer > 0, run, versions };
}

async function segmentsVisible(acc: Access, r: Pick<IDpmsCalcResult, "segments" | "company" | "department" | "entity" | "entityType"> & { references?: { timeZone?: string } }) {
  if (acc.bypass || acc.hasGroup("calc.view")) return r.segments.length ? r.segments.map(() => true) : [true];
  // Task 08A: an employee's segment is visible by that segment's own days (Access.employeeAt), never because of where
  // the person is now: a department head doesn't see the days before someone joined their department.
  if (r.entityType === "EMPLOYEE" && r.segments.length) {
    const { startOfDayInZone } = await import("../scorecard/common.js");
    const zone = r.references?.timeZone ?? "Asia/Dubai";
    const out: boolean[] = [];
    for (const s of r.segments) out.push((await acc.employeeAt("calc.view", String(r.entity), startOfDayInZone(s.from, zone))).allowed);
    return out;
  }
  const of = async (company: string | null, department: string | null) =>
    (r.entityType === "EMPLOYEE" && (await covers(acc, "calc.view", { company: null, department: null, employee: String(r.entity) }))) ||
    (company ? await covers(acc, "calc.view", { company, department }) : false);
  if (!r.segments.length) return [await of(r.company ? String(r.company) : null, r.department ? String(r.department) : null)];
  const out: boolean[] = [];
  for (const s of r.segments) {
    const o = (s.org ?? {}) as { company?: string; department?: string };
    out.push(await of(o.company ?? (r.company ? String(r.company) : null), o.department ?? (r.department ? String(r.department) : null)));
  }
  return out;
}

/** Every revision of an entity's result for a period, newest first: the current one and those it superseded. */
export async function resultHistory(acc: Access, entity: string, q: Record<string, unknown>) {
  if (!mongoose.isValidObjectId(entity)) throw httpError("Not found", 404);
  const f: Record<string, unknown> = { tenant: tenant(), entity: oid(entity) };
  if (q.periodFrom) f.periodFrom = String(q.periodFrom);
  if (q.periodTo) f.periodTo = String(q.periodTo);
  if (q.mode) f.mode = String(q.mode);
  // Each segment's organization decides who may see the revision; the plans themselves aren't needed here.
  const all = await DpmsCalcResult.find(f).sort({ runSeq: -1 }).select({ "segments.plans": 0 }).lean();
  const runs = new Map((await DpmsCalcRun.find({ tenant: tenant(), runId: { $in: [...new Set(all.map((r) => r.runId))] } }).select("runId status kind recalcOf causes reason requestedByEmail completedAt dataSeq").lean()).map((r) => [r.runId, r]));
  const committed = all.filter((r) => runs.get(r.runId)?.status === "COMPLETED");
  const visible: typeof committed = [];
  for (const r of committed) if ((await segmentsVisible(acc, r)).some(Boolean)) visible.push(r);
  if (!visible.length && committed.length) { await denied(acc, "calc.history", { entity }).catch(() => undefined); throw httpError("Not found", 404); }
  const seen = new Set<string>();
  const items = visible.map((r) => {
    const key = `${r.entityType}|${r.periodFrom}|${r.periodTo}|${r.mode}`;
    const current = !seen.has(key);
    seen.add(key);
    return { ...r, segments: undefined, current, superseded: !current, runInfo: runs.get(r.runId) };
  });
  const p = pageOf(q, 25);
  return paged(items.slice(p.skip, p.skip + p.pageSize), items.length, p);
}

/** Two completed runs side by side, per entity: unchanged, changed, or only in one. */
export async function compareRuns(acc: Access, a: string, b: string, q: Record<string, unknown>) {
  const [ra, rb] = [await loadRun(acc, a, "calc.history"), await loadRun(acc, b, "calc.history")];
  for (const r of [ra, rb]) if (r.status !== "COMPLETED") throw httpError(`${r.runId} is ${r.status.toLowerCase()}: only completed runs are compared`, 409);
  const p = pageOf(q, 50);
  const scope = await resultScope(acc);
  const [r] = await DpmsCalcResult.aggregate([
    { $match: { tenant: tenant(), runId: { $in: [a, b] }, ...scope } },
    { $sort: { runId: a < b ? 1 : -1 } },
    { $group: { _id: "$entity", label: { $first: "$entityLabel" }, a: { $push: { $cond: [{ $eq: ["$runId", a] }, { id: "$_id", state: "$state", score: "$score.unrounded", rounded: "$score.rounded", grade: "$score.grade", hash: "$hash", official: "$official.eligible" }, "$$REMOVE"] } }, b: { $push: { $cond: [{ $eq: ["$runId", b] }, { id: "$_id", state: "$state", score: "$score.unrounded", rounded: "$score.rounded", grade: "$score.grade", hash: "$hash", official: "$official.eligible" }, "$$REMOVE"] } } } },
    { $project: { label: 1, a: { $first: "$a" }, b: { $first: "$b" } } },
    // SAME when the outcome is: state, unrounded score, grade and official eligibility. (The hashes always differ
    // between runs, since each pins its own data sequence and organization snapshot.)
    { $addFields: { change: { $cond: [{ $not: ["$a"] }, "ONLY_B", { $cond: [{ $not: ["$b"] }, "ONLY_A", { $cond: [{ $and: [{ $eq: ["$a.state", "$b.state"] }, { $eq: ["$a.score", "$b.score"] }, { $eq: ["$a.grade", "$b.grade"] }, { $eq: ["$a.official", "$b.official"] }] }, "SAME", "CHANGED"] }] }] } } },
    ...(q.change ? [{ $match: { change: { $in: String(q.change).split(",") } } }] : []),
    { $facet: { items: [{ $sort: { change: 1, label: 1 } }, { $skip: p.skip }, { $limit: p.pageSize }], total: [{ $count: "n" }], byChange: [{ $group: { _id: "$change", n: { $sum: 1 } } }] } },
  ] as PipelineStage[]).allowDiskUse(true);
  return { a: { runId: ra.runId, dataSeq: ra.dataSeq, completedAt: ra.completedAt }, b: { runId: rb.runId, dataSeq: rb.dataSeq, completedAt: rb.completedAt }, ...paged(r.items, r.total[0]?.n ?? 0, p), byChange: Object.fromEntries((r.byChange as { _id: string; n: number }[]).map((x) => [x._id, x.n])) };
}

/* ── Readiness ────────────────────────────────────────────────────────────── */

/** What a run would meet, before it is queued: plans, organization, data, policy and blockers. Nothing is written. */
export async function readiness(acc: Access, input: RunInput) {
  const mode = String(input.mode ?? "PERIOD_END").toUpperCase() as CalcMode;
  const level = String(input.level ?? "EMPLOYEE").toUpperCase() as CalcLevel;
  const period = await runPeriod({ ...input, mode });
  const ent = await runEntities(acc, "calc.run", level, period, input);
  const checks: { key: string; ok: boolean; severity: "BLOCKER" | "WARNING" | "INFO"; message: string }[] = [];
  const org = await checkOrganization(period);
  checks.push({ key: "organization", ok: org.valid, severity: org.valid ? (org.warnings.length ? "WARNING" : "INFO") : "BLOCKER", message: org.valid ? `The organization would validate (${org.people} people, ${org.records} records)${org.warnings.length ? `; ${org.warnings.join("; ")}` : ""}` : org.problems.join("; ") });
  const policy = await resolveFor(null, startOfDayIn(period.from, period.timeZone));
  checks.push({ key: "policy", ok: !policy.unconfigured, severity: policy.unconfigured ? "WARNING" : "INFO", message: policy.unconfigured ? "No group policy is published: results use the built-in defaults and are monitoring-only" : `Policy ${policy.policyKey}` });
  const staged = await DpmsAssignmentBatch.countDocuments({ tenant: tenant(), status: "STAGED" });
  checks.push({ key: "assignments", ok: !staged, severity: staged ? "WARNING" : "INFO", message: staged ? `${staged} bulk assignment batch(es) are staged and not committed: they don't apply` : "No bulk assignment is half-written" });
  const seq = await visibleSeq();
  const rows = await DpmsObservation.countDocuments({ tenant: tenant(), day: { $gte: period.from, $lte: period.to }, commitSeq: { $ne: null, $lte: seq } });
  checks.push({ key: "data", ok: rows > 0, severity: rows ? "INFO" : "WARNING", message: `${rows.toLocaleString()} committed observations in the period at data sequence ${seq}` });
  if (ent.excludedSelf) checks.push({ key: "self", ok: true, severity: "INFO", message: "Your own result is left out: someone else calculates it" });
  if (mode === "PERIOD_END" && !period.complete) checks.push({ key: "period", ok: false, severity: "WARNING", message: "The period hasn't ended: results will be calculated but not official" });
  for (const b of await globalBlockers()) checks.push({ key: "official", ok: false, severity: "WARNING", message: b });
  let plans: Record<string, number> = {};
  if (level === "EMPLOYEE") {
    const sample = ent.ids.slice(0, 2000);
    const resolved = await resolveMany({ from: period.from, to: period.to }, sample);
    plans = resolved.reduce((a, p) => ({ ...a, [p.state]: (a[p.state] ?? 0) + 1 }), {} as Record<string, number>);
    const bad = (plans.BLOCKED ?? 0) + (plans.CONFLICT ?? 0) + (plans.UNASSIGNED ?? 0);
    checks.push({ key: "plans", ok: !bad, severity: bad ? "WARNING" : "INFO", message: `${sample.length < ent.ids.length ? `First ${sample.length} of ${ent.ids.length}: ` : ""}${Object.entries(plans).map(([k, v]) => `${v} ${k.toLowerCase().replace(/_/g, " ")}`).join(", ")}${bad ? ": those will be blocked" : ""}` });
  }
  const busy = await DpmsCalcRun.findOne({ tenant: tenant(), status: { $in: ["QUEUED", "RUNNING"] }, level, mode, periodFrom: period.from, periodTo: period.to }).select("runId status").lean();
  if (busy) checks.push({ key: "busy", ok: false, severity: "WARNING", message: `${busy.runId} for this period is ${busy.status.toLowerCase()}` });
  return { period, level, mode, entities: ent.ids.length, plans, dataSeq: seq, checks, ready: !checks.some((c) => c.severity === "BLOCKER") };
}

/* ── Affected-entity recalculation ────────────────────────────────────────── */

/**
 * What changed since a completed run, per entity: its plan (organization, templates, assignments, overrides, KPI or
 * policy versions: the resolved plan's hash differs from the frozen one) or its data (rows committed or corrected
 * after the run's data sequence). Only those entities need recalculating.
 */
export async function affected(acc: Access, runId: string) {
  const run = await loadRun(acc, runId, "calc.recalculate");
  if (run.status !== "COMPLETED") throw httpError("Only a completed run is compared with what changed since", 409);
  const results = await DpmsCalcResult.find({ tenant: tenant(), runId }).select("entity entityType references.frozenPlanHash state").lean();
  const byEntity = new Map(results.map((r) => [String(r.entity), r]));
  const causes: { kind: string; detail: string; entities: number }[] = [];
  const out = new Set<string>();
  if (run.level === "EMPLOYEE") {
    const ids = [...byEntity.keys()];
    const plans = await resolveMany({ from: run.periodFrom, to: run.periodTo }, ids);
    const changed = plans.filter((p) => byEntity.get(p.subject)?.references.frozenPlanHash !== p.hash).map((p) => p.subject);
    changed.forEach((x) => out.add(x));
    if (changed.length) causes.push({ kind: "PLAN", detail: "Organization, assignment, template, override, KPI or policy versions changed what applies", entities: changed.length });
    const data = await DpmsObservation.distinct("entity", {
      tenant: tenant(), day: { $gte: run.periodFrom, $lte: run.periodTo }, entity: { $in: ids.map(oid) },
      $or: [{ commitSeq: { $gt: run.dataSeq } }, { supersededAtSeq: { $gt: run.dataSeq } }],
    });
    data.map(String).forEach((x) => out.add(x));
    if (data.length) causes.push({ kind: "DATA", detail: `Rows committed or corrected after data sequence ${run.dataSeq}`, entities: data.length });
  } else {
    const changedData = await DpmsObservation.countDocuments({ tenant: tenant(), day: { $gte: run.periodFrom, $lte: run.periodTo }, $or: [{ commitSeq: { $gt: run.dataSeq } }, { supersededAtSeq: { $gt: run.dataSeq } }] });
    if (changedData) { byEntity.forEach((_, k) => out.add(k)); causes.push({ kind: "DATA", detail: `${changedData} rows committed or corrected after data sequence ${run.dataSeq}`, entities: byEntity.size }); }
  }
  const failed = results.filter((r) => r.state === "FAILED").map((r) => String(r.entity));
  failed.forEach((x) => out.add(x));
  if (failed.length) causes.push({ kind: "FAILED", detail: "Entities whose calculation failed", entities: failed.length });
  return { runId, entities: [...out], causes };
}

/** Recalculates a completed run: only the affected entities (incremental), or all of them. A new revision; nothing is overwritten. */
export async function recalculate(acc: Access, runId: string, input: { all?: unknown; reason?: unknown; idempotencyKey?: unknown }) {
  const run = await loadRun(acc, runId, "calc.recalculate");
  const all = input.all === true || input.all === "1";
  const aff = all ? { entities: run.entities.map(String), causes: [{ kind: "FULL", detail: "Full recalculation", entities: run.entities.length }] } : await affected(acc, runId);
  if (!aff.entities.length) return { run: null, nothingChanged: true, causes: aff.causes };
  return createRun(acc, {
    kind: all && run.periodTo < dayIn(new Date(), zoneOf(run)) ? "HISTORICAL" : "AFFECTED",
    mode: run.mode, level: run.level, periodType: "CUSTOM", from: run.periodFrom, to: run.periodTo,
    entities: aff.entities, reason: input.reason, recalcOf: runId, causes: aff.causes, prorateBasis: run.options.prorateBasis, idempotencyKey: input.idempotencyKey,
  });
}

/* ── Schedules ────────────────────────────────────────────────────────────── */

export async function listSchedules(acc: Access) {
  if (!acc.has("calc.view")) throw httpError("Not found", 404);
  return DpmsCalcSchedule.find({ tenant: tenant() }).sort({ name: 1 }).lean();
}

export async function saveSchedule(acc: Access, id: string | null, input: Record<string, unknown>) {
  if (!acc.hasGroup("calc.schedule")) { await denied(acc, "calc.schedule", { schedule: id ?? "(new)" }).catch(() => undefined); throw httpError("Managing schedules needs calc.schedule across the group", 403); }
  const frequency = String(input.frequency ?? "MONTHLY").toUpperCase();
  if (!SCHEDULE_FREQUENCIES.includes(frequency as never)) throw httpError(`The frequency is one of ${SCHEDULE_FREQUENCIES.join(", ")}`);
  const periodType = String(input.periodType ?? "MONTHLY").toUpperCase();
  if (!PERIOD_TYPES.includes(periodType as PeriodType) || periodType === "CUSTOM") throw httpError("A schedule's period is a standard period type");
  const mode = String(input.mode ?? "PERIOD_END").toUpperCase(), level = String(input.level ?? "EMPLOYEE").toUpperCase();
  if (!CALC_MODES.includes(mode as CalcMode) || !CALC_LEVELS.includes(level as CalcLevel)) throw httpError("Check the mode and level");
  const atHour = Number(input.atHour ?? 2);
  if (!Number.isInteger(atHour) || atHour < 0 || atHour > 23) throw httpError("The hour is 0–23");
  const name = String(input.name ?? "").trim();
  if (name.length < 3) throw httpError("Name the schedule");
  const enabled = input.enabled === true;
  const timeZone = String(input.timeZone ?? "Asia/Dubai");
  if (!validTimeZone(timeZone)) throw httpError(`${timeZone} isn't an IANA time zone`);
  const fields = { name, frequency, periodType, mode, level, atHour, timeZone, scope: { company: input.company ? oid(String(input.company)) : null, department: input.department ? oid(String(input.department)) : null } };
  if (!id) {
    const s = await DpmsCalcSchedule.create({ tenant: tenant(), scheduleId: `CS-${randomBytes(3).toString("hex").toUpperCase()}`, ...fields, enabled: false, createdByEmail: acc.principal.email });
    await audit(acc, "calc_schedule.created", "calc_schedule", s.scheduleId, null, { ...fields, enabled: false }, "Created disabled", s.scheduleId);
    return s.toObject();
  }
  const before = await DpmsCalcSchedule.findOne({ tenant: tenant(), scheduleId: id }).lean();
  if (!before) throw httpError("Not found", 404);
  if (input.revision !== undefined && Number(input.revision) !== before.revision) throw httpError("The schedule changed since you opened it", 409);
  await DpmsCalcSchedule.updateOne({ tenant: tenant(), scheduleId: id, revision: before.revision }, { $set: { ...fields, enabled, updatedByEmail: acc.principal.email }, $inc: { revision: 1 } });
  await audit(acc, enabled !== before.enabled ? (enabled ? "calc_schedule.enabled" : "calc_schedule.disabled") : "calc_schedule.updated", "calc_schedule", id, { enabled: before.enabled, frequency: before.frequency, periodType: before.periodType }, { enabled, frequency, periodType }, String(input.reason ?? ""), id);
  return DpmsCalcSchedule.findOne({ tenant: tenant(), scheduleId: id }).lean();
}

/* ── Audit ────────────────────────────────────────────────────────────────── */

export async function calcAudit(acc: Access, q: Record<string, unknown>) {
  const p = pageOf(q, 50);
  const f: Record<string, unknown> = { tenant: tenant(), entityType: { $in: ["calc_run", "calc_result", "calc_schedule", "org_snapshot"] } };
  if (!(acc.bypass || acc.hasGroup("calc.audit"))) {
    if (!acc.has("calc.audit")) throw httpError("Not found", 404);
    const runs = await DpmsCalcRun.find({ tenant: tenant(), ...(await runScope(acc, "calc.audit")) }).select("runId").lean();
    f.entityId = { $in: runs.map((r) => r.runId) };
  }
  if (q.runId) f.correlationId = String(q.runId);
  const [items, total] = await Promise.all([DpmsAudit.find(f).sort({ at: -1, _id: -1 }).skip(p.skip).limit(p.pageSize).lean(), DpmsAudit.countDocuments(f)]);
  return paged(items, total, p);
}

export const CALC_OPTIONS = { levels: CALC_LEVELS, modes: CALC_MODES, kinds: CALC_RUN_KINDS, periodTypes: PERIOD_TYPES, prorateBases: PRORATE_BASES, frequencies: SCHEDULE_FREQUENCIES };

/** The options, with the companies and departments the reader may see calculations for (for the pickers). */
export async function calcOptions(acc: Access) {
  const org = await new OrgAt().load();
  const now = new Date();
  const units: { id: string; name: string; type: string; company: string | null }[] = [];
  for (const u of org.allUnits()) {
    if (u.type !== "COMPANY" && u.type !== "DEPARTMENT") continue;
    const id = String(u._id), company = u.type === "COMPANY" ? id : org.companyOf(id, now);
    if (acc.bypass || acc.hasGroup("calc.view") || (await covers(acc, "calc.view", u.type === "COMPANY" ? { company: id, department: null } : { company, department: id }))) units.push({ id, name: u.name, type: u.type, company });
  }
  // The company of a department one may see is named too (for display; the server still scopes every list).
  for (const c of new Set(units.filter((u) => u.type === "DEPARTMENT" && u.company).map((u) => u.company!))) {
    const cu = org.unit(c);
    if (cu && !units.some((u) => u.id === c)) units.push({ id: c, name: cu.name, type: "COMPANY", company: c });
  }
  units.sort((x, y) => x.type.localeCompare(y.type) || x.name.localeCompare(y.name));
  return { ...CALC_OPTIONS, units };
}

/* ── Reproduction ─────────────────────────────────────────────────────────── */

/**
 * Recalculates one stored result in memory with exactly what it was pinned to (organization snapshot, data
 * sequence, "known at", prorating) and compares hashes. Nothing is written: the stored result stands either way.
 */
export async function reproduceResult(acc: Access, id: string) {
  const r = await getResult(acc, id);
  if (r.redactedSegments) throw httpError("Reproducing a result needs access to all of it", 403);
  const { newRunContext, calculateEmployees, calculateUnits } = await import("./engine.js");
  const { loadOrgSnapshot } = await import("../scorecard/orgSnapshot.js");
  const run = await DpmsCalcRun.findOne({ tenant: tenant(), runId: r.runId }).lean();
  if (!run) throw httpError("Not found", 404);
  const snap = r.references.orgSnapshotId ? await loadOrgSnapshot(r.references.orgSnapshotId) : null;
  const rejected = !!snap && snap.header.status !== "VALIDATED";
  const rc = newRunContext(run, rejected ? null : snap, rejected ? snap!.header.problems : [], await globalBlockers(snap?.header.warnings ?? [], run.orgSnapshotId ?? null));
  const out = run.level === "EMPLOYEE" ? await calculateEmployees(rc, [String(r.entity)], { persistPlan: false }) : await calculateUnits(rc, [String(r.entity)], { persistPlan: false });
  const o = out[0]?.outcome;
  const again = o && "result" in o ? o.result : null;
  const reproduces = !!again && again.hash === r.hash;
  await audit(acc, reproduces ? "calc_result.reproduced" : "calc_result.differs", "calc_result", id, null, { run: r.runId, stored: r.hash, recalculated: again?.hash ?? null }, "", r.runId);
  return { reproduces, stored: { hash: r.hash, score: r.score.unrounded, state: r.state }, recalculated: again ? { hash: again.hash, score: again.score.unrounded, state: again.state } : null, pinned: { orgSnapshotId: r.references.orgSnapshotId, dataSeq: r.references.dataSeq, knownAt: r.references.knownAt } };
}

/**
 * Task 07 A3: for one entity and period, the latest attempt (any run, whatever its outcome), the latest completed
 * result (a completed run's valid result) and the latest result eligible for official review.
 */
export async function resultVersions(q: { entity: string; entityType: string; periodFrom: string; periodTo: string; mode: string }) {
  const base = { tenant: tenant(), entity: oid(q.entity), entityType: q.entityType, periodFrom: q.periodFrom, periodTo: q.periodTo, mode: q.mode };
  const results = await DpmsCalcResult.find(base).sort({ runSeq: -1 }).select("runId runSeq state official.eligible createdAt").lean();
  const runs = new Map((await DpmsCalcRun.find({ tenant: tenant(), runId: { $in: results.map((r) => r.runId) } }).select("runId status completedAt").lean()).map((r) => [r.runId, r]));
  const pending = await DpmsCalcRun.findOne({ tenant: tenant(), entities: oid(q.entity), level: q.entityType, periodFrom: q.periodFrom, periodTo: q.periodTo, mode: q.mode, status: { $in: ["QUEUED", "RUNNING", "FAILED", "CANCELLED"] } }).sort({ runSeq: -1 }).select("runId runSeq status error").lean();
  const done = results.filter((r) => runs.get(r.runId)?.status === "COMPLETED");
  const latestResult = done[0] ?? null;
  const attempt = pending && (!latestResult || pending.runSeq > latestResult.runSeq)
    ? { runId: pending.runId, status: pending.status, state: null as string | null, error: pending.error ?? "" }
    : latestResult ? { runId: latestResult.runId, status: "COMPLETED", state: latestResult.state, error: "" } : null;
  const completed = done.find((r) => r.state !== "FAILED") ?? null;
  const eligible = done.find((r) => r.state !== "FAILED" && r.official?.eligible) ?? null;
  const ref = (r: typeof completed) => (r ? { resultId: String(r._id), runId: r.runId, runSeq: r.runSeq, state: r.state, at: r.createdAt } : null);
  return { latestAttempt: attempt, latestCompleted: ref(completed), latestEligible: ref(eligible), revisions: done.length };
}
