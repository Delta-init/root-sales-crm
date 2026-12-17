import crypto from "node:crypto";
import mongoose from "mongoose";
import type { Types } from "mongoose";
import { env } from "../../config/env.js";
import { dpmsHrms, hrmsSigningConfigured, type HrmsEmployee, type HrmsHistoryRow } from "../../lib/hrmsClient.js";
import {
  DpmsOrgUnit, DpmsOrgLink, ALLOWED_PARENTS, type IDpmsOrgUnit, type UnitType,
} from "../../models/dpms/orgModels.js";
import {
  DpmsEmployee, DpmsDesignation, DpmsHistoryRaw, DpmsAssignment, type IDpmsEmployee, type IDpmsHistoryRaw,
} from "../../models/dpms/peopleModels.js";
import { DpmsSubject, type SubjectLevel } from "../../models/dpms/configModels.js";
import {
  DpmsSyncRun, DpmsSyncItem, DpmsSyncCheckpoint, DpmsAudit, outcomeOf, warningsOf, type IDpmsSyncRun, type IDpmsSyncItem, type ReconciliationRow,
} from "../../models/dpms/syncModels.js";
import { buildTimeline, overlapping, type TimelineKind, type TimelineRow, type TimelineSlot } from "./timeline.js";

/**
 * The DPMS sync: HRMS → DPMS, read-only (Task 001, 2026-12-17).
 *
 * One run reads every HRMS organization in turn, parents before children:
 * the company, its departments, its employees, then their employment history.
 * Each step upserts by HRMS id, so a second run finds the rows the first one
 * made instead of making more. A row that can't be taken is set aside with a
 * reason (a sync item) and the rest carry on. A record HRMS stops returning is
 * flagged as missing and left as it was; nothing is switched off or deleted
 * without a person deciding to.
 *
 * Each company has its own checkpoint. It moves only once that company's rows
 * are all saved, so a run that fails halfway reads the same rows again next
 * time rather than skipping them.
 */

const SOURCE = "hrms";
const OBSERVED = "dpms-observed";
const LEFT = new Set(["terminated", "resigned"]);
const STALE_AFTER_MS = 30 * 60 * 1000;
/** Incremental reads start this far before the last run began, to cover clocks that disagree a little. */
const CURSOR_OVERLAP_MS = 5 * 60 * 1000;

const tenant = () => env.DPMS_TENANT;

type Entity = IDpmsSyncItem["entity"];

interface Ctx {
  run: IDpmsSyncRun;
  now: Date;
  full: boolean;
  counts: { created: number; updated: number; unchanged: number; quarantined: number; review: number };
  reconciliation: ReconciliationRow[];
  failedScopes: { company: string; message: string }[];
  /* What every company returned, so "gone" is decided once all have been read (a move between companies isn't a loss). */
  seenDepts: Set<string>;
  seenEmployees: Set<string>;
  /* Every id HRMS returned, taken or not: a set-aside row it no longer returns has nothing left to retry. */
  listedDepts: Set<string>;
  listedHistory: Set<string>;
  /** Companies whose employees were read in full this run, and so can tell who is missing. */
  fullEmployeeCompanies: Set<string>;
  /** Per company, what HRMS said it has, compared with DPMS once the run is done. */
  sourceTotals: { company: IDpmsOrgUnit; departments: number; employees: number }[];
}

const httpError = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });

const slug = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 80);

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function parseDate(s: string | null | undefined): Date | null {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/* ── Retrying HRMS ─────────────────────────────────────────────────────────── */

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  const base = Math.max(0, Number(process.env.DPMS_RETRY_BASE_MS ?? 1000));
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      // Only "HRMS didn't answer properly" is worth another try; "not configured" won't change in a second.
      if ((err as { statusCode?: number }).statusCode !== 502) throw err;
      if (attempt < 2) await new Promise((r) => setTimeout(r, base * (attempt + 1) ** 2));
    }
  }
  throw last;
}

/* ── Audit and sync items ──────────────────────────────────────────────────── */

async function audit(
  ctx: Ctx | null,
  action: string,
  entityType: string,
  entityId: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  extra: { actor?: Types.ObjectId | null; actorLabel?: string; reason?: string } = {},
) {
  await DpmsAudit.create({
    tenant: tenant(),
    actor: extra.actor ?? null,
    actorLabel: extra.actorLabel ?? "system",
    action,
    entityType,
    entityId,
    before,
    after,
    reason: extra.reason ?? "",
    correlationId: ctx?.run.correlationId ?? "",
    at: new Date(),
  });
}

async function setAside(
  ctx: Ctx,
  entity: Entity,
  sourceId: string,
  errorCode: string,
  message: string,
  kind: "quarantine" | "review" = "quarantine",
) {
  const existing = await DpmsSyncItem.findOne({ tenant: tenant(), source: SOURCE, entity, sourceId, errorCode });
  if (existing) {
    if (existing.status === "open") existing.retryCount += 1;
    existing.status = "open";
    existing.kind = kind;
    existing.message = message;
    existing.lastRun = ctx.run._id;
    existing.lastSeenAt = ctx.now;
    existing.resolvedAt = null;
    await existing.save();
  } else {
    await DpmsSyncItem.create({
      tenant: tenant(), source: SOURCE, entity, sourceId, errorCode, message, kind, status: "open",
      retryCount: 0, firstRun: ctx.run._id, lastRun: ctx.run._id, firstSeenAt: ctx.now, lastSeenAt: ctx.now,
    });
  }
  if (kind === "quarantine") ctx.counts.quarantined += 1;
  else ctx.counts.review += 1;
}

/** A row taken this time clears what was open against it. `codes` narrows which. */
async function clearItems(ctx: Ctx, entity: Entity, sourceId: string, codes?: string[]) {
  await DpmsSyncItem.updateMany(
    { tenant: tenant(), source: SOURCE, entity, sourceId, status: "open", ...(codes ? { errorCode: { $in: codes } } : {}) },
    { $set: { status: "resolved", resolvedAt: ctx.now, lastRun: ctx.run._id } },
  );
}

/* ── Org units and links ───────────────────────────────────────────────────── */

interface UnitInput {
  sourceSystem: string;
  sourceId: string;
  type: UnitType;
  name: string;
  code?: string;
  status: "active" | "inactive";
  currency?: string;
  timeZone?: string;
}

const UNIT_FIELDS = ["name", "code", "status", "currency", "timeZone"] as const;

async function upsertUnit(ctx: Ctx, input: UnitInput): Promise<IDpmsOrgUnit> {
  const key = { tenant: tenant(), sourceSystem: input.sourceSystem, type: input.type, sourceId: input.sourceId };
  const existing = await DpmsOrgUnit.findOne(key);
  const wanted = {
    name: input.name.trim(),
    code: (input.code ?? "").trim(),
    status: input.status,
    ...(input.currency !== undefined ? { currency: input.currency } : {}),
    ...(input.timeZone !== undefined ? { timeZone: input.timeZone } : {}),
  };
  if (!existing) {
    const made = await DpmsOrgUnit.create({ ...key, ...wanted, firstSeenAt: ctx.now, lastSeenAt: ctx.now });
    ctx.counts.created += 1;
    return made.toObject();
  }
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const f of UNIT_FIELDS) {
    if (!(f in wanted)) continue;
    const next = (wanted as Record<string, unknown>)[f];
    if ((existing.get(f) ?? "") !== (next ?? "")) {
      before[f] = existing.get(f);
      after[f] = next;
      existing.set(f, next);
    }
  }
  const returned = existing.missingSince !== null;
  if (returned) {
    before.missingSince = iso(existing.missingSince);
    after.missingSince = null;
    existing.missingSince = null;
  }
  existing.lastSeenAt = ctx.now;
  await existing.save();
  if (Object.keys(after).length) {
    ctx.counts.updated += 1;
    await audit(ctx, returned ? "unit.returned" : "unit.updated", "org_unit", String(existing._id), before, after);
  } else {
    ctx.counts.unchanged += 1;
  }
  if (returned) await clearItems(ctx, input.type === "COMPANY" ? "organization" : "department", input.sourceId, ["NOT_SEEN_IN_SOURCE"]);
  return existing.toObject();
}

async function openParent(child: Types.ObjectId) {
  return DpmsOrgLink.findOne({ tenant: tenant(), child, isOpen: true, primary: true }).lean();
}

/**
 * Puts `child` under `parent` from now on. Refuses a parent of the wrong type
 * or one that would make a loop, reporting why; closes the old link rather than
 * deleting it, so "where was this department in March" still has an answer.
 */
async function ensureParent(ctx: Ctx, child: IDpmsOrgUnit, parent: IDpmsOrgUnit, entity: Entity): Promise<boolean> {
  const current = await openParent(child._id);
  if (current && String(current.parent) === String(parent._id)) return true;

  if (!ALLOWED_PARENTS[child.type].includes(parent.type)) {
    await setAside(ctx, entity, child.sourceId, "INVALID_PARENT", `A ${child.type.toLowerCase()} can't sit under a ${parent.type.toLowerCase()}`);
    return false;
  }
  let cursor: Types.ObjectId | null = parent._id;
  for (let depth = 0; cursor && depth < 20; depth++) {
    if (String(cursor) === String(child._id)) {
      await setAside(ctx, entity, child.sourceId, "CYCLE", "This parent would put the unit under itself");
      return false;
    }
    const up: { parent: Types.ObjectId } | null = await openParent(cursor);
    cursor = up?.parent ?? null;
  }

  if (current) {
    await DpmsOrgLink.updateOne({ _id: current._id }, { $set: { validTo: ctx.now, isOpen: false } });
    await audit(ctx, "unit.moved", "org_unit", String(child._id), { parent: String(current.parent) }, { parent: String(parent._id) });
  }
  await DpmsOrgLink.create({
    tenant: tenant(), parent: parent._id, child: child._id, validFrom: ctx.now, validTo: null, isOpen: true, primary: true, recordedAt: ctx.now,
  });
  return true;
}

async function markMissing(ctx: Ctx, kind: "unit" | "employee", id: Types.ObjectId, entity: Entity, sourceId: string, label: string) {
  const Model = (kind === "unit" ? DpmsOrgUnit : DpmsEmployee) as unknown as typeof DpmsOrgUnit;
  const res = await Model.updateOne({ _id: id, missingSince: null }, { $set: { missingSince: ctx.now } });
  if (res.modifiedCount) {
    await audit(ctx, "record.missing_in_source", kind === "unit" ? "org_unit" : "employee", String(id), { missingSince: null }, { missingSince: iso(ctx.now) });
  }
  await setAside(ctx, entity, sourceId, "NOT_SEEN_IN_SOURCE", `${label} is no longer returned by HRMS. It has been kept as it was; confirm what happened to it.`, "review");
}

/* ── Employees ─────────────────────────────────────────────────────────────── */

async function upsertEmployee(ctx: Ctx, company: IDpmsOrgUnit, e: HrmsEmployee): Promise<IDpmsEmployee> {
  const key = { tenant: tenant(), sourceSystem: SOURCE, sourceId: e.id };
  const wanted = {
    company: company._id,
    employeeCode: (e.employeeCode ?? "").trim(),
    name: e.name.trim(),
    email: (e.email ?? "").trim().toLowerCase(),
    employmentStatus: e.status || "active",
    joiningDate: parseDate(e.joiningDate),
    current: {
      departmentSourceId: e.departmentId ?? null,
      designation: (e.designation ?? "").trim(),
      managerSourceId: e.reportingToId ?? null,
    },
    sourceUpdatedAt: parseDate(e.updatedAt),
  };
  const existing = await DpmsEmployee.findOne(key);
  if (!existing) {
    const made = await DpmsEmployee.create({ ...key, ...wanted, firstSeenAt: ctx.now, lastSeenAt: ctx.now });
    ctx.counts.created += 1;
    return made.toObject();
  }

  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  const compare = (field: string, prev: unknown, next: unknown) => {
    // Plain values only in the audit: dates as ISO text, database ids as their text.
    const plain = (v: unknown) => (v instanceof Date ? v.toISOString() : v instanceof mongoose.Types.ObjectId ? String(v) : v ?? null);
    const a = plain(prev);
    const b = plain(next);
    if (String(a) !== String(b)) { before[field] = a; after[field] = b; }
  };
  compare("company", existing.company, wanted.company);
  compare("employeeCode", existing.employeeCode, wanted.employeeCode);
  compare("name", existing.name, wanted.name);
  compare("employmentStatus", existing.employmentStatus, wanted.employmentStatus);
  compare("joiningDate", existing.joiningDate, wanted.joiningDate);
  compare("departmentSourceId", existing.current?.departmentSourceId, wanted.current.departmentSourceId);
  compare("designation", existing.current?.designation, wanted.current.designation);
  compare("managerSourceId", existing.current?.managerSourceId, wanted.current.managerSourceId);
  // A changed work email is worth knowing about; the addresses themselves stay out of the audit.
  if (existing.email !== wanted.email) { before.email = "(previous)"; after.email = "(changed)"; }
  const returned = existing.missingSince !== null;
  if (returned) { before.missingSince = iso(existing.missingSince); after.missingSince = null; }

  existing.set({ ...wanted, lastSeenAt: ctx.now, missingSince: null });
  await existing.save();
  if (Object.keys(after).length) {
    ctx.counts.updated += 1;
    await audit(ctx, returned ? "employee.returned" : "employee.updated", "employee", String(existing._id), before, after);
  } else {
    ctx.counts.unchanged += 1;
  }
  if (returned) await clearItems(ctx, "employee", e.id, ["NOT_SEEN_IN_SOURCE"]);
  return existing.toObject();
}

/* ── History, observations and assignments ─────────────────────────────────── */

const HISTORY_KINDS = new Set(["company", "department", "designation", "team", "manager"]);

async function stageHistory(ctx: Ctx, companySourceId: string, h: HrmsHistoryRow): Promise<"saved" | "set-aside"> {
  if (!h.id || !h.employeeId || !HISTORY_KINDS.has(h.kind)) {
    await setAside(ctx, "history", h.id || "(no id)", "INVALID_ROW", "The history row has no id, no employee or an unknown kind");
    return "set-aside";
  }
  const from = parseDate(h.from);
  const to = h.to === null ? null : parseDate(h.to);
  if (!from || (h.to !== null && (!to || to <= from))) {
    await setAside(ctx, "history", h.id, "INVALID_DATES", "The row ends on or before it starts, or has no valid start date");
    return "set-aside";
  }
  const known = await DpmsEmployee.exists({ tenant: tenant(), sourceSystem: SOURCE, sourceId: h.employeeId });
  if (!known) {
    await setAside(ctx, "history", h.id, "EMPLOYEE_NOT_FOUND", `History for HRMS employee ${h.employeeId}, who isn't in DPMS`);
    return "set-aside";
  }
  const key = { tenant: tenant(), sourceSystem: SOURCE, sourceId: h.id };
  const wanted = {
    companySourceId,
    employeeSourceId: h.employeeId,
    kind: h.kind,
    value: (h.value ?? "").trim(),
    departmentSourceId: h.departmentId ?? null,
    managerSourceId: h.managerId ?? null,
    from,
    to,
    sourceUpdatedAt: parseDate(h.updatedAt),
  };
  const existing = await DpmsHistoryRaw.findOne(key).lean();
  if (!existing) {
    await DpmsHistoryRaw.create({ ...key, ...wanted });
    ctx.counts.created += 1;
  } else {
    const changed = existing.value !== wanted.value || iso(existing.from) !== iso(from) || iso(existing.to) !== iso(to)
      || existing.departmentSourceId !== wanted.departmentSourceId || existing.managerSourceId !== wanted.managerSourceId;
    if (changed) {
      await DpmsHistoryRaw.updateOne({ _id: existing._id }, { $set: wanted });
      ctx.counts.updated += 1;
      await audit(ctx, "history.corrected", "history", h.id,
        { value: existing.value, from: iso(existing.from), to: iso(existing.to) },
        { value: wanted.value, from: iso(from), to: iso(to) });
    } else {
      ctx.counts.unchanged += 1;
    }
  }
  await clearItems(ctx, "history", h.id);
  return "saved";
}

interface Lookups {
  deptBySourceId: Map<string, IDpmsOrgUnit>;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Where HRMS changed somebody's department, designation or manager without
 * writing a history row, the change would vanish at the next change. So the
 * sync writes its own row, starting the day it saw the new value: no earlier.
 */
async function observe(ctx: Ctx, emp: IDpmsEmployee, look: Lookups, company: IDpmsOrgUnit) {
  const rows = await DpmsHistoryRaw.find({ tenant: tenant(), employeeSourceId: emp.sourceId }).lean();
  const t = ctx.now.getTime();
  const inForce = (kind: string) =>
    rows
      .filter((r) => r.kind === kind && r.from.getTime() <= t && (r.to === null || r.to.getTime() > t))
      .sort((a, b) => b.from.getTime() - a.from.getTime())[0] ?? null;
  const inForceObserved = (kind: string) =>
    rows
      .filter((r) => r.kind === kind && r.sourceSystem === OBSERVED && r.from.getTime() <= t && (r.to === null || r.to.getTime() > t))
      .sort((a, b) => b.from.getTime() - a.from.getTime())[0] ?? null;

  const dept = emp.current.departmentSourceId ? look.deptBySourceId.get(emp.current.departmentSourceId) : undefined;
  const managerName = emp.current.managerSourceId
    ? (await DpmsEmployee.findOne({ tenant: tenant(), sourceSystem: SOURCE, sourceId: emp.current.managerSourceId }).select("name").lean())?.name ?? ""
    : "";

  const snapshot: Record<"company" | "department" | "designation" | "manager", { value: string; ref: string | null } | null> = {
    company: { value: company.name, ref: company.sourceId },
    department: emp.current.departmentSourceId ? { value: dept?.name ?? "", ref: emp.current.departmentSourceId } : null,
    designation: emp.current.designation ? { value: emp.current.designation, ref: null } : null,
    manager: emp.current.managerSourceId ? { value: managerName, ref: emp.current.managerSourceId } : null,
  };

  for (const kind of ["company", "department", "designation", "manager"] as const) {
    const want = snapshot[kind];
    // Company rows from HRMS carry only the company's name, so only DPMS's own (which carry the HRMS id) count.
    const row = kind === "company" ? inForceObserved("company") : inForce(kind);
    // Compared by HRMS id, never by name: a department row without an id doesn't match, and gets a dated row of ours.
    let same: boolean;
    if (!want) same = row === null;
    else if (!row) same = false;
    else if (kind === "company") same = row.companySourceId === want.ref;
    else if (kind === "department") same = !!row.departmentSourceId && row.departmentSourceId === want.ref;
    else if (kind === "manager") same = row.managerSourceId === want.ref;
    else same = norm(row.value) === norm(want.value);
    if (same) continue;

    await DpmsHistoryRaw.updateMany(
      { tenant: tenant(), sourceSystem: OBSERVED, employeeSourceId: emp.sourceId, kind, to: null },
      { $set: { to: ctx.now } },
    );
    if (want) {
      await DpmsHistoryRaw.create({
        tenant: tenant(),
        sourceSystem: OBSERVED,
        sourceId: `${emp.sourceId}:${kind}:${ctx.now.toISOString()}`,
        companySourceId: kind === "company" ? want.ref ?? "" : "",
        employeeSourceId: emp.sourceId,
        kind,
        value: want.value || want.ref || "",
        departmentSourceId: kind === "department" ? want.ref : null,
        managerSourceId: kind === "manager" ? want.ref : null,
        from: ctx.now,
        to: null,
        sourceUpdatedAt: null,
      });
    }
  }
}

async function teamUnit(ctx: Ctx, name: string, parent: IDpmsOrgUnit): Promise<IDpmsOrgUnit | null> {
  const unit = await upsertUnit(ctx, {
    sourceSystem: "hrms-team", sourceId: `${parent._id}:${slug(name)}`, type: "TEAM", name, status: "active",
  });
  return (await ensureParent(ctx, unit, parent, "history")) ? unit : null;
}

async function designationRef(name: string): Promise<Types.ObjectId | null> {
  const code = slug(name);
  if (!code) return null;
  const doc = await DpmsDesignation.findOneAndUpdate(
    { tenant: tenant(), code },
    { $setOnInsert: { tenant: tenant(), code, name: name.trim(), status: "active", sourceSystem: SOURCE }, $addToSet: { aliases: name.trim() } },
    { upsert: true, new: true },
  ).lean();
  return doc?._id ?? null;
}

type AssignmentFields = {
  company: string;
  department: string | null; team: string | null; designation: string | null; manager: string | null;
};

/** Rebuilds one person's dated assignments from every staged row, writing only what changed. */
async function rebuildAssignments(ctx: Ctx, emp: IDpmsEmployee, look: Lookups) {
  // HRMS's own company rows name the company but carry no id, so the company comes from DPMS's dated rows alone.
  const raw: IDpmsHistoryRaw[] = (await DpmsHistoryRaw.find({ tenant: tenant(), employeeSourceId: emp.sourceId }).lean())
    .filter((r) => r.kind !== "company" || r.sourceSystem === OBSERVED);
  const rows: TimelineRow[] = raw.map((r) => ({
    id: r.sourceId,
    kind: r.kind as TimelineKind,
    value: r.value,
    refId: r.kind === "company" ? r.companySourceId || null : r.kind === "department" ? r.departmentSourceId : r.kind === "manager" ? r.managerSourceId : null,
    from: r.from,
    to: r.to,
  }));
  const { periods, coverageFrom, problems } = buildTimeline(rows);
  for (const p of problems) {
    if (p.code === "OVERLAPPING_HISTORY") await setAside(ctx, "history", p.rowId, p.code, p.message, "review");
  }
  if (overlapping(periods)) throw new Error(`Assignments for ${emp.sourceId} would overlap`);

  const company = await DpmsOrgUnit.findById(emp.company).lean();
  if (!company) throw new Error(`Company of ${emp.sourceId} is missing`);
  /*
   * The company of each period, by HRMS organization id. Before DPMS first recorded somebody's company, the
   * earliest one it recorded is taken: HRMS has no dated company history to say otherwise, and taking today's
   * company instead would rewrite the past the day somebody moved.
   */
  const companies = new Map(
    (await DpmsOrgUnit.find({ tenant: tenant(), sourceSystem: SOURCE, type: "COMPANY" }).lean()).map((u) => [u.sourceId, u]),
  );
  const earliestCompanyRow = raw.filter((r) => r.kind === "company").sort((a, b) => a.from.getTime() - b.from.getTime())[0];
  const fallbackCompany = (earliestCompanyRow && companies.get(earliestCompanyRow.companySourceId)) || company;
  const companyOf = (slot: TimelineSlot | null) => (slot?.refId && companies.get(slot.refId)) || fallbackCompany;

  /* Review notes raised for this person this time; ones from earlier runs that no longer apply are closed below. */
  const raised: string[] = [];
  const resolveDept = async (slot: TimelineSlot | null): Promise<IDpmsOrgUnit | null> => {
    if (!slot) return null;
    // By HRMS id only. A history row HRMS saved without one is reported, not matched by its name.
    const byId = slot.refId ? look.deptBySourceId.get(slot.refId) : undefined;
    if (byId) return byId;
    raised.push(`${emp.sourceId}:department:${slot.refId ?? norm(slot.value)}`);
    await setAside(ctx, "history", `${emp.sourceId}:department:${slot.refId ?? norm(slot.value)}`, "DEPARTMENT_UNRESOLVED",
      slot.refId
        ? `${emp.name}'s history names department ${slot.refId}, which isn't in HRMS's department list`
        : `${emp.name}'s history names department "${slot.value}" without its HRMS id, so it isn't matched by name`, "review");
    return null;
  };

  const desired: (AssignmentFields & { validFrom: Date; validTo: Date | null })[] = [];
  for (const p of periods) {
    const periodCompany = companyOf(p.company);
    const dept = await resolveDept(p.department);
    const team = p.team?.value ? await teamUnit(ctx, p.team.value, dept ?? periodCompany) : null;
    const designation = p.designation?.value ? await designationRef(p.designation.value) : null;
    let manager: Types.ObjectId | null = null;
    if (p.manager?.refId) {
      const m = await DpmsEmployee.findOne({ tenant: tenant(), sourceSystem: SOURCE, sourceId: p.manager.refId }).select("_id").lean();
      if (m) manager = m._id;
      else {
        raised.push(`${emp.sourceId}:manager:${p.manager.refId}`);
        await setAside(ctx, "history", `${emp.sourceId}:manager:${p.manager.refId}`, "MANAGER_NOT_FOUND",
          `${emp.name}'s manager (HRMS ${p.manager.refId}) isn't in DPMS`, "review");
      }
    }
    desired.push({
      validFrom: p.validFrom,
      validTo: p.validTo,
      company: String(periodCompany._id),
      department: dept ? String(dept._id) : null,
      team: team ? String(team._id) : null,
      designation: designation ? String(designation) : null,
      manager: manager ? String(manager) : null,
    });
  }

  await DpmsSyncItem.updateMany(
    {
      tenant: tenant(), source: SOURCE, entity: "history", status: "open",
      errorCode: { $in: ["DEPARTMENT_UNRESOLVED", "MANAGER_NOT_FOUND"] },
      sourceId: { $regex: `^${emp.sourceId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:`, $nin: raised },
    },
    { $set: { status: "resolved", resolvedAt: ctx.now, lastRun: ctx.run._id } },
  );

  // Neighbouring periods that came out the same once resolved (the company before DPMS recorded it is the one it
  // first recorded) are one period.
  for (let i = desired.length - 1; i > 0; i--) {
    const [prev, cur] = [desired[i - 1], desired[i]];
    const same = prev.validTo?.getTime() === cur.validFrom.getTime()
      && prev.company === cur.company && prev.department === cur.department && prev.team === cur.team
      && prev.designation === cur.designation && prev.manager === cur.manager;
    if (same) {
      prev.validTo = cur.validTo;
      desired.splice(i, 1);
    }
  }

  const existing = await DpmsAssignment.find({ tenant: tenant(), employee: emp._id, supersededAt: null }).lean();
  const byStart = new Map(existing.map((a) => [a.validFrom.getTime(), a]));
  const kept = new Set<string>();
  const sameFields = (a: (typeof existing)[number], d: AssignmentFields) =>
    String(a.department ?? null) === String(d.department) && String(a.team ?? null) === String(d.team)
    && String(a.designation ?? null) === String(d.designation) && String(a.manager ?? null) === String(d.manager)
    && String(a.company) === d.company;

  for (const d of desired) {
    const a = byStart.get(d.validFrom.getTime());
    if (a && sameFields(a, d)) {
      kept.add(String(a._id));
      if (iso(a.validTo) !== iso(d.validTo)) {
        // The period was closed (or reopened) by a later change: the same assignment, a known end.
        await DpmsAssignment.updateOne({ _id: a._id }, { $set: { validTo: d.validTo } });
        ctx.counts.updated += 1;
      } else {
        ctx.counts.unchanged += 1;
      }
      continue;
    }
    await DpmsAssignment.create({
      tenant: tenant(), employee: emp._id, company: d.company,
      branch: null, businessUnit: null,
      department: d.department, team: d.team, designation: d.designation, cadre: null, manager: d.manager,
      validFrom: d.validFrom, validTo: d.validTo, primary: true, allocation: null,
      recordedAt: ctx.now, supersededAt: null, source: SOURCE,
    });
    ctx.counts.created += 1;
  }
  const stale = existing.filter((a) => !kept.has(String(a._id)));
  if (stale.length) {
    await DpmsAssignment.updateMany({ _id: { $in: stale.map((a) => a._id) } }, { $set: { supersededAt: ctx.now } });
    for (const a of stale) {
      await audit(ctx, "assignment.superseded", "assignment", String(a._id),
        { validFrom: iso(a.validFrom), validTo: iso(a.validTo), department: a.department ? String(a.department) : null },
        { supersededAt: iso(ctx.now) });
    }
  }
  if (iso(emp.coverageFrom) !== iso(coverageFrom)) {
    await DpmsEmployee.updateOne({ _id: emp._id }, { $set: { coverageFrom } });
  }
}

/* ── One company ───────────────────────────────────────────────────────────── */

async function cursorFor(scope: string, entity: "employees" | "history"): Promise<Date | undefined> {
  const cp = await DpmsSyncCheckpoint.findOne({ tenant: tenant(), source: SOURCE, scope, entity }).lean();
  return cp?.cursor;
}

type HrmsOrg = { id: string; name: string; code: string; status: string; currency: string; timeZone: string };

interface CompanyPass {
  org: HrmsOrg;
  company: IDpmsOrgUnit;
  /** Whether this company's people and history are read whole this run, or only what changed. */
  full: boolean;
  /** People whose record or history changed this run, whose assignments are rebuilt. */
  touched: Map<string, IDpmsEmployee>;
  sourceDepartments: number;
  sourceEmployees: number;
}

/**
 * First pass for one company: the company itself, its departments and its
 * people. History waits for the second pass, when every company's people
 * exist, because a manager may sit in a different company from their report.
 */
async function readCompany(ctx: Ctx, group: IDpmsOrgUnit, org: HrmsOrg, look: Lookups): Promise<CompanyPass> {
  const company = await upsertUnit(ctx, {
    sourceSystem: SOURCE, sourceId: org.id, type: "COMPANY", name: org.name, code: org.code,
    status: org.status === "inactive" ? "inactive" : "active", currency: org.currency, timeZone: org.timeZone,
  });
  await ensureParent(ctx, company, group, "organization");
  await clearItems(ctx, "organization", org.id, ["INVALID_ROW"]);

  // Departments: always the whole list. It's short, and it's what tells us one has gone.
  const depts = await withRetry(() => dpmsHrms.departments(org.id));
  for (const d of depts) {
    if (d.id) ctx.listedDepts.add(d.id);
    if (!d.id || !d.name?.trim() || (d.organizationId && d.organizationId !== org.id)) {
      await setAside(ctx, "department", d.id || `(${org.code}: no id)`, "INVALID_ROW",
        d.organizationId && d.organizationId !== org.id ? "Belongs to a different organization" : "No id or no name");
      continue;
    }
    const unit = await upsertUnit(ctx, {
      sourceSystem: SOURCE, sourceId: d.id, type: "DEPARTMENT", name: d.name, code: d.code,
      status: d.status === "inactive" ? "inactive" : "active",
    });
    if (await ensureParent(ctx, unit, company, "department")) await clearItems(ctx, "department", d.id, ["INVALID_ROW", "INVALID_PARENT", "CYCLE"]);
    ctx.seenDepts.add(d.id);
    look.deptBySourceId.set(d.id, unit);
  }

  // People: only what changed since the checkpoint, unless this is a full run or a row is waiting to be retried.
  const openAside = await DpmsSyncItem.exists({ tenant: tenant(), source: SOURCE, entity: { $in: ["employee", "history"] }, status: "open", kind: "quarantine" });
  const full = ctx.full || !!openAside || !(await cursorFor(org.id, "employees"));
  const empSince = full ? undefined : await cursorFor(org.id, "employees");

  const { rows: employees } = await withRetry(() => dpmsHrms.employees(org.id, empSince));
  const touched = new Map<string, IDpmsEmployee>();
  for (const e of employees) {
    if (e.id) ctx.seenEmployees.add(e.id);
    if (!e.id || !e.name?.trim() || (e.organizationId && e.organizationId !== org.id)) {
      await setAside(ctx, "employee", e.id || `(${org.code}: no id)`, "INVALID_ROW",
        e.organizationId && e.organizationId !== org.id ? "Belongs to a different organization" : "No id or no name");
      continue;
    }
    const emp = await upsertEmployee(ctx, company, e);
    await clearItems(ctx, "employee", e.id, ["INVALID_ROW"]);
    touched.set(e.id, emp);
  }
  if (full) ctx.fullEmployeeCompanies.add(String(company._id));

  return {
    org, company, full, touched,
    sourceDepartments: depts.length,
    sourceEmployees: full ? employees.length : await withRetry(() => dpmsHrms.employeeTotal(org.id)),
  };
}

/** Second pass: the company's employment history, then each changed person's dated assignments. */
async function historyForCompany(ctx: Ctx, pass: CompanyPass, look: Lookups) {
  const { org, company, touched } = pass;
  const histSince = pass.full ? undefined : await cursorFor(org.id, "history");
  const { rows: history } = await withRetry(() => dpmsHrms.employmentHistory(org.id, histSince));
  for (const h of history) {
    if (h.id) ctx.listedHistory.add(h.id);
    if ((await stageHistory(ctx, org.id, h)) === "saved" && !touched.has(h.employeeId)) {
      const emp = await DpmsEmployee.findOne({ tenant: tenant(), sourceSystem: SOURCE, sourceId: h.employeeId }).lean();
      if (emp) touched.set(h.employeeId, emp);
    }
  }

  for (const emp of touched.values()) {
    if (String(emp.company) === String(company._id)) await observe(ctx, emp, look, company);
  }
  for (const emp of touched.values()) await rebuildAssignments(ctx, emp, look);

  // Saved: the next incremental read can start from here.
  const cursor = new Date(ctx.run.startedAt.getTime() - CURSOR_OVERLAP_MS);
  for (const entity of ["employees", "history"] as const) {
    await DpmsSyncCheckpoint.updateOne(
      { tenant: tenant(), source: SOURCE, scope: org.id, entity },
      { $set: { cursor, run: ctx.run._id } },
      { upsert: true },
    );
  }
  ctx.sourceTotals.push({ company, departments: pass.sourceDepartments, employees: pass.sourceEmployees });
}

/* ── Subjects ──────────────────────────────────────────────────────────────── */

const LEVEL_OF: Partial<Record<UnitType, SubjectLevel>> = {
  GROUP: "GROUP", COMPANY: "COMPANY", DEPARTMENT: "DEPARTMENT", SUBDEPARTMENT: "DEPARTMENT", TEAM: "TEAM",
};

/** One assessable subject for every unit and person, made here so no level depends on a hardcoded list. */
async function ensureSubjects() {
  const units = await DpmsOrgUnit.find({ tenant: tenant() }).select("type status").lean();
  const people = await DpmsEmployee.find({ tenant: tenant() }).select("employmentStatus").lean();
  const ops = [
    ...units.filter((u) => LEVEL_OF[u.type]).map((u) => ({
      updateOne: {
        filter: { tenant: tenant(), level: LEVEL_OF[u.type]!, ref: u._id },
        update: { $set: { status: u.status }, $setOnInsert: { tenant: tenant(), level: LEVEL_OF[u.type]!, refModel: "DpmsOrgUnit", ref: u._id } },
        upsert: true,
      },
    })),
    ...people.map((p) => ({
      updateOne: {
        filter: { tenant: tenant(), level: "EMPLOYEE" as SubjectLevel, ref: p._id },
        update: {
          $set: { status: LEFT.has(p.employmentStatus) ? "inactive" : "active" },
          $setOnInsert: { tenant: tenant(), level: "EMPLOYEE", refModel: "DpmsEmployee", ref: p._id },
        },
        upsert: true,
      },
    })),
  ];
  if (ops.length) await DpmsSubject.bulkWrite(ops as Parameters<typeof DpmsSubject.bulkWrite>[0], { ordered: false });
}

/* ── Runs ──────────────────────────────────────────────────────────────────── */

export async function ensureGroup(now = new Date()): Promise<IDpmsOrgUnit> {
  const key = { tenant: tenant(), sourceSystem: "dpms", type: "GROUP" as const, sourceId: "group" };
  const doc = await DpmsOrgUnit.findOneAndUpdate(
    key,
    { $set: { name: env.DPMS_GROUP_NAME, status: "active", lastSeenAt: now }, $setOnInsert: { ...key, code: "GROUP", firstSeenAt: now, missingSince: null } },
    { upsert: true, new: true },
  ).lean();
  return doc as IDpmsOrgUnit;
}

/** Closes runs whose process stopped mid-way, so the one-at-a-time lock frees itself. */
export async function settleStaleRuns(now = new Date()) {
  const stale = await DpmsSyncRun.find({ tenant: tenant(), source: SOURCE, status: "running", heartbeatAt: { $lt: new Date(now.getTime() - STALE_AFTER_MS) } });
  for (const r of stale) {
    r.status = "failed";
    r.outcome = "failed";
    r.finishedAt = now;
    r.message = "Stopped without finishing (the server may have restarted). Nothing was lost; run it again.";
    await r.save();
  }
  return stale.length;
}

export interface StartOptions {
  mode?: "full" | "incremental";
  trigger: IDpmsSyncRun["trigger"];
  requestedBy?: Types.ObjectId | null;
  requestedByEmail?: string;
  idempotencyKey?: string | null;
}

async function createRun(opts: StartOptions): Promise<{ run: IDpmsSyncRun; reused: boolean }> {
  if (!hrmsSigningConfigured()) throw httpError("HRMS isn't linked to Root yet, so there is nothing to sync from.", 503);
  if (opts.idempotencyKey) {
    const prior = await DpmsSyncRun.findOne({ tenant: tenant(), idempotencyKey: opts.idempotencyKey }).lean();
    if (prior) return { run: prior, reused: true };
  }
  await settleStaleRuns();
  const now = new Date();
  // The very first run reads everything, whatever was asked.
  const everSucceeded = await DpmsSyncRun.exists({ tenant: tenant(), source: SOURCE, status: { $in: ["succeeded", "partial"] } });
  try {
    const run = await DpmsSyncRun.create({
      tenant: tenant(), source: SOURCE,
      mode: everSucceeded ? opts.mode ?? "incremental" : "full",
      trigger: opts.trigger,
      requestedBy: opts.requestedBy ?? null,
      requestedByEmail: opts.requestedByEmail ?? "",
      idempotencyKey: opts.idempotencyKey ?? null,
      status: "running", startedAt: now, heartbeatAt: now,
      counts: { created: 0, updated: 0, unchanged: 0, quarantined: 0, review: 0, missing: 0 },
      outcome: "in_progress", warnings: [],
      correlationId: crypto.randomUUID(),
    });
    return { run: run.toObject(), reused: false };
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw httpError("A sync is already running. Wait for it to finish.", 409);
    throw err;
  }
}

async function execute(run: IDpmsSyncRun): Promise<IDpmsSyncRun> {
  const ctx: Ctx = {
    run, now: run.startedAt, full: run.mode === "full",
    counts: { created: 0, updated: 0, unchanged: 0, quarantined: 0, review: 0 },
    reconciliation: [], failedScopes: [],
    seenDepts: new Set(), seenEmployees: new Set(), listedDepts: new Set(), listedHistory: new Set(),
    fullEmployeeCompanies: new Set(), sourceTotals: [],
  };
  let status: IDpmsSyncRun["status"] = "succeeded";
  let message = "";
  try {
    await audit(ctx, "sync.started", "sync_run", String(run._id), null, { mode: run.mode, trigger: run.trigger },
      { actor: run.requestedBy, actorLabel: run.requestedByEmail || "system" });
    const group = await ensureGroup(ctx.now);
    const wanted = env.DPMS_HRMS_ORG_IDS.split(",").map((s) => s.trim()).filter(Boolean);
    const orgs = (await withRetry(() => dpmsHrms.organizations())).filter((o) => !wanted.length || wanted.includes(o.id));
    const look: Lookups = { deptBySourceId: new Map() };
    const failedOrgIds = new Set<string>();
    const passes: CompanyPass[] = [];
    // Departments already known, from every company, so history naming another company's department still resolves.
    for (const d of await DpmsOrgUnit.find({ tenant: tenant(), sourceSystem: SOURCE, type: "DEPARTMENT" }).lean()) {
      look.deptBySourceId.set(d.sourceId, d);
    }

    for (const org of orgs) {
      if (!org.id || !org.name?.trim()) {
        await setAside(ctx, "organization", org.id || "(no id)", "INVALID_ROW", "No id or no name");
        continue;
      }
      try {
        passes.push(await readCompany(ctx, group, org, look));
      } catch (err) {
        ctx.failedScopes.push({ company: org.name, message: (err as Error).message });
        failedOrgIds.add(org.id);
      }
      await DpmsSyncRun.updateOne({ _id: run._id }, { $set: { heartbeatAt: new Date() } });
    }
    for (const pass of passes) {
      try {
        await historyForCompany(ctx, pass, look);
      } catch (err) {
        ctx.failedScopes.push({ company: pass.org.name, message: (err as Error).message });
        failedOrgIds.add(pass.org.id);
      }
      await DpmsSyncRun.updateOne({ _id: run._id }, { $set: { heartbeatAt: new Date() } });
    }

    // Companies HRMS no longer lists. Only on a full list, which the organization list always is.
    const seenOrgs = new Set(orgs.map((o) => o.id));
    if (!wanted.length) {
      const companies = await DpmsOrgUnit.find({ tenant: tenant(), sourceSystem: SOURCE, type: "COMPANY" }).lean();
      for (const c of companies) if (!seenOrgs.has(c.sourceId)) await markMissing(ctx, "unit", c._id, "organization", c.sourceId, `Company "${c.name}"`);
    }

    // Departments no company returned, among companies that were read without error.
    const readCompanies = await DpmsOrgUnit.find({
      tenant: tenant(), sourceSystem: SOURCE, type: "COMPANY",
      sourceId: { $in: orgs.map((o) => o.id).filter((id) => !failedOrgIds.has(id)) },
    }).select("_id").lean();
    const deptLinks = await DpmsOrgLink.find({ tenant: tenant(), parent: { $in: readCompanies.map((c) => c._id) }, isOpen: true }).select("child").lean();
    const depts = await DpmsOrgUnit.find({ _id: { $in: deptLinks.map((l) => l.child) }, type: "DEPARTMENT", sourceSystem: SOURCE }).lean();
    for (const d of depts) {
      if (!ctx.seenDepts.has(d.sourceId)) await markMissing(ctx, "unit", d._id, "department", d.sourceId, `Department "${d.name}"`);
    }
    // People no company returned, among companies whose whole roster was read.
    const people = await DpmsEmployee.find({
      tenant: tenant(), sourceSystem: SOURCE, company: { $in: [...ctx.fullEmployeeCompanies] },
    }).select("sourceId name").lean();
    for (const p of people) {
      if (!ctx.seenEmployees.has(p.sourceId)) await markMissing(ctx, "employee", p._id, "employee", p.sourceId, p.name);
    }

    // Rows set aside earlier that HRMS has since withdrawn: only knowable when everything was read, and read whole.
    if (!ctx.failedScopes.length && passes.length > 0 && passes.every((p) => p.full)) {
      const gone: [Entity, Set<string>][] = [["department", ctx.listedDepts], ["employee", ctx.seenEmployees], ["history", ctx.listedHistory]];
      for (const [entity, listed] of gone) {
        await DpmsSyncItem.updateMany(
          { tenant: tenant(), source: SOURCE, entity, status: "open", kind: "quarantine", sourceId: { $nin: [...listed] } },
          { $set: { status: "resolved", resolvedAt: ctx.now, lastRun: run._id, message: "HRMS no longer returns this row, so there is nothing left to take." } },
        );
      }
    }

    // Reconcile what HRMS said against what DPMS now holds.
    for (const t of ctx.sourceTotals) {
      const links = await DpmsOrgLink.find({ tenant: tenant(), parent: t.company._id, isOpen: true }).select("child").lean();
      const localDepts = await DpmsOrgUnit.countDocuments({ _id: { $in: links.map((l) => l.child) }, type: "DEPARTMENT", sourceSystem: SOURCE, missingSince: null });
      const localEmployees = await DpmsEmployee.countDocuments({ tenant: tenant(), sourceSystem: SOURCE, company: t.company._id, missingSince: null });
      ctx.reconciliation.push(
        { company: t.company.name, entity: "departments", source: t.departments, local: localDepts, ok: t.departments === localDepts },
        { company: t.company.name, entity: "employees", source: t.employees, local: localEmployees, ok: t.employees === localEmployees },
      );
    }

    await ensureSubjects();
    if (ctx.failedScopes.length) {
      status = ctx.failedScopes.length === orgs.length && orgs.length > 0 ? "failed" : "partial";
      message = `${ctx.failedScopes.length} of ${orgs.length} companies didn't finish; their data is as it was after the last run.`;
    }
  } catch (err) {
    status = "failed";
    message = (err as Error).message;
  }

  const missing =
    (await DpmsOrgUnit.countDocuments({ tenant: tenant(), missingSince: { $ne: null } })) +
    (await DpmsEmployee.countDocuments({ tenant: tenant(), missingSince: { $ne: null } }));
  const summary = { status, counts: { ...ctx.counts, missing }, reconciliation: ctx.reconciliation, failedScopes: ctx.failedScopes };
  const outcome = outcomeOf(summary);
  const warnings = warningsOf(summary);
  const finished = await DpmsSyncRun.findOneAndUpdate(
    { _id: run._id },
    {
      $set: {
        status, outcome, warnings, message, finishedAt: new Date(), heartbeatAt: new Date(),
        counts: { ...ctx.counts, missing },
        reconciliation: ctx.reconciliation, failedScopes: ctx.failedScopes,
      },
    },
    { new: true },
  ).lean();
  await audit(ctx, "sync.finished", "sync_run", String(run._id), null, { outcome, counts: { ...ctx.counts, missing }, warnings: warnings.length, message });
  return finished as IDpmsSyncRun;
}

/** Starts a run and returns at once; the run carries on in the background. 202 territory. */
export async function startSync(opts: StartOptions): Promise<{ run: IDpmsSyncRun; reused: boolean }> {
  const made = await createRun(opts);
  if (!made.reused) {
    execute(made.run).catch((e) => console.error("📊 DPMS sync failed:", e instanceof Error ? e.message : e));
  }
  return made;
}

/** Starts a run and waits for it: the schedule and the checks use this. */
export async function runSync(opts: StartOptions): Promise<IDpmsSyncRun> {
  const made = await createRun(opts);
  if (made.reused) return made.run;
  return execute(made.run);
}

/* ── The daily schedule ────────────────────────────────────────────────────── */

const DUBAI_OFFSET_MS = 4 * 60 * 60 * 1000; // Asia/Dubai has no daylight saving.

export function nextDailySlot(hhmm: string, from = new Date()): Date | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  const local = new Date(from.getTime() + DUBAI_OFFSET_MS);
  const slot = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), Number(m[1]), Number(m[2])) - DUBAI_OFFSET_MS;
  return new Date(slot > from.getTime() ? slot : slot + 24 * 60 * 60 * 1000);
}

/**
 * Once a day at DPMS_SYNC_TIME (Dubai), a full run: a few hundred people is a
 * small read, and only a full read can tell that somebody has gone missing.
 * On start, a run if the last good one is over 26 hours old.
 */
export function startDpmsWorker() {
  if (env.DPMS_WORKER === "false") return;
  // Not in the check suites' test servers: a start-up sync would call their stand-in HRMS behind their backs and
  // throw off what they count (the Class TV check counts its HRMS calls). The DPMS check drives the sync itself.
  if (env.NODE_ENV === "test") return;
  if (!hrmsSigningConfigured()) {
    console.log("📊 DPMS sync off — HRMS isn't configured");
    return;
  }
  if (!nextDailySlot(env.DPMS_SYNC_TIME)) {
    console.error(`📊 DPMS sync off — DPMS_SYNC_TIME "${env.DPMS_SYNC_TIME}" isn't HH:MM`);
    return;
  }
  console.log(`📊 DPMS sync daily at ${env.DPMS_SYNC_TIME} Dubai time`);
  const fire = (trigger: "schedule" | "startup") =>
    runSync({ mode: "full", trigger }).then(
      (r) => console.log(`📊 DPMS sync ${r.status}: ${r.counts.created} new, ${r.counts.updated} changed, ${r.counts.quarantined} set aside`),
      (e) => console.error("📊 DPMS sync didn't start:", e instanceof Error ? e.message : e),
    );
  const scheduleNext = () => {
    const next = nextDailySlot(env.DPMS_SYNC_TIME)!;
    const wait = Math.min(next.getTime() - Date.now(), 2 ** 31 - 1);
    setTimeout(async () => {
      if (Date.now() < next.getTime()) return scheduleNext();
      await fire("schedule");
      scheduleNext();
    }, Math.max(1000, wait)).unref?.();
  };
  scheduleNext();
  setTimeout(async () => {
    try {
      await settleStaleRuns();
      const recent = await DpmsSyncRun.exists({
        tenant: tenant(), source: SOURCE, status: { $in: ["succeeded", "partial"] },
        finishedAt: { $gte: new Date(Date.now() - 26 * 60 * 60 * 1000) },
      });
      if (!recent) await fire("startup");
    } catch (e) {
      console.error("📊 DPMS startup check failed:", e instanceof Error ? e.message : e);
    }
  }, 60_000).unref?.();
}
