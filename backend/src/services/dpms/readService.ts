import mongoose, { type Types } from "mongoose";
import { env } from "../../config/env.js";
import { DpmsOrgUnit, DpmsOrgLink, type IDpmsOrgUnit, type UnitType } from "../../models/dpms/orgModels.js";
import { DpmsEmployee, DpmsAssignment, DpmsDesignation, type IDpmsAssignment, type IDpmsEmployee } from "../../models/dpms/peopleModels.js";
import { DpmsSubject } from "../../models/dpms/configModels.js";
import { DpmsAudit } from "../../models/dpms/syncModels.js";
import { DpmsSettingsVersion } from "../../models/dpms/configModels.js";
import { DpmsAssignment as Assignments } from "../../models/dpms/peopleModels.js";
import type { Access } from "./authz/engine.js";

/*
 * Task 03 (2026-12-17): every reader takes the user's Access and returns only what it reaches: units, people,
 * counts, filter values, history periods and audit entries alike. Nothing outside the user's scopes is counted
 * or named. Undefined access (scripts, checks) reads everything.
 */
const ORG = "org.view";
async function keepUnits<T extends { id: string }>(acc: Access | undefined, nodes: T[], t: Date): Promise<T[]> {
  if (!acc || acc.bypass) return nodes;
  const out: T[] = [];
  for (const n of nodes) if ((await acc.unitAt(ORG, n.id, t)).allowed) out.push(n);
  return out;
}
async function seesEmployee(acc: Access | undefined, id: string, t: Date): Promise<boolean> {
  return !acc || acc.bypass || (await acc.employeeAt(ORG, id, t)).allowed;
}

/**
 * What the Performance Org's screens read (DPMS Task 001, 2026-12-17).
 *
 * Everything is "as of" a day: the structure and the assignments in force at
 * the end of that day. The data is small (hundreds of people, dozens of
 * units), so each answer is worked out in memory from a few queries rather
 * than by aggregation — easier to get right, and to read.
 *
 * Structure before DPMS first recorded it: a unit's earliest known parent is
 * taken to have held before then too, and the answer says so (`assumedBefore`).
 * Assignments are never assumed: before a person's first record there is none.
 */

const tenant = () => env.DPMS_TENANT;
const LEFT = new Set(["terminated", "resigned"]);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const httpError = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });

/** "YYYY-MM-DD" → the end of that day (UTC); nothing → now. */
export function parseAsOf(raw: unknown): Date {
  if (raw === undefined || raw === null || raw === "") return new Date();
  const s = String(raw);
  if (!DAY.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw httpError("as_of is a date, YYYY-MM-DD", 400);
  const end = new Date(Date.parse(`${s}T00:00:00Z`) + 86_400_000 - 1);
  return end.getTime() > Date.now() ? new Date() : end;
}

const objectId = (raw: unknown, field: string): Types.ObjectId | null => {
  if (raw === undefined || raw === null || raw === "") return null;
  if (!mongoose.isValidObjectId(String(raw))) throw httpError(`${field} is not a valid id`, 400);
  return new mongoose.Types.ObjectId(String(raw));
};

const inForce = (t: Date) => ({
  tenant: tenant(),
  supersededAt: null,
  validFrom: { $lte: t },
  $or: [{ validTo: null }, { validTo: { $gt: t } }],
});

export interface StructureNode {
  id: string;
  /** The record's id in HRMS: the organization or department id. Teams have none in HRMS (see hrmsIdKind). */
  hrmsId: string;
  /** "hrms": HRMS's own id. "derived": a team, which HRMS keeps only as a name, identified by its department's HRMS id and that name. "dpms": the Group. */
  hrmsIdKind: "hrms" | "derived" | "dpms";
  type: UnitType;
  name: string;
  code: string;
  status: "active" | "inactive";
  missing: boolean;
  parentId: string | null;
  /** The parent is the first one DPMS recorded, taken to hold before it was recorded. */
  assumed: boolean;
  counts: { employees: number; active: number; departments: number; teams: number };
}

interface Structure {
  asOf: Date;
  nodes: StructureNode[];
  byId: Map<string, StructureNode>;
  units: Map<string, IDpmsOrgUnit>;
  /** Unit → every unit above it. */
  ancestors: (id: string) => string[];
  assignments: IDpmsAssignment[];
  employees: Map<string, IDpmsEmployee>;
  /** When DPMS recorded its first structure; earlier "as of" days lean on it. */
  firstRecorded: Date | null;
}

/** The structure and the people in it, on one day. */
async function structureAt(t: Date): Promise<Structure> {
  const [units, links, assignments, people] = await Promise.all([
    DpmsOrgUnit.find({ tenant: tenant() }).lean(),
    DpmsOrgLink.find({ tenant: tenant(), primary: true }).sort({ validFrom: 1 }).lean(),
    DpmsAssignment.find(inForce(t)).lean(),
    DpmsEmployee.find({ tenant: tenant() }).lean(),
  ]);
  const unitMap = new Map(units.map((u) => [String(u._id), u]));
  const byChild = new Map<string, typeof links>();
  for (const l of links) {
    const k = String(l.child);
    byChild.set(k, [...(byChild.get(k) ?? []), l]);
  }

  const parentOf = new Map<string, { parent: string; assumed: boolean }>();
  for (const [child, ls] of byChild) {
    const now = ls.find((l) => l.validFrom <= t && (l.validTo === null || l.validTo > t));
    if (now) parentOf.set(child, { parent: String(now.parent), assumed: false });
    else if (t < ls[0].validFrom) parentOf.set(child, { parent: String(ls[0].parent), assumed: true });
    // Otherwise the unit had left the structure by then.
  }

  const ancestors = (id: string): string[] => {
    const out: string[] = [];
    let cur = parentOf.get(id)?.parent;
    for (let i = 0; cur && i < 20; i++) {
      out.push(cur);
      cur = parentOf.get(cur)?.parent;
    }
    return out;
  };

  /** A team's id is "<parent's DPMS id>:<name>"; shown with the parent's HRMS id instead, which people can look up. */
  const teamDept = (u: IDpmsOrgUnit) => unitMap.get(u.sourceId.split(":")[0])?.sourceId ?? "?";

  // A unit is in the structure on the day if it is the Group or has a parent then.
  const present = units.filter((u) => u.type === "GROUP" || parentOf.has(String(u._id)));
  const nodes: StructureNode[] = present.map((u) => ({
    id: String(u._id),
    hrmsId: u.sourceSystem === "hrms-team" ? `${teamDept(u)}:${u.sourceId.split(":").slice(1).join(":")}` : u.sourceId,
    hrmsIdKind: u.sourceSystem === "hrms" ? "hrms" : u.sourceSystem === "hrms-team" ? "derived" : "dpms",
    type: u.type,
    name: u.name,
    code: u.code,
    status: u.status,
    missing: !!u.missingSince && u.missingSince <= t,
    parentId: parentOf.get(String(u._id))?.parent ?? null,
    assumed: parentOf.get(String(u._id))?.assumed ?? false,
    counts: { employees: 0, active: 0, departments: 0, teams: 0 },
  }));
  const byId = new Map(nodes.map((n) => [n.id, n]));

  // Unique people under each unit: somebody counted once however many of their units sit beneath it.
  const peopleUnder = new Map<string, Set<string>>();
  const employees = new Map(people.map((p) => [String(p._id), p]));
  for (const a of assignments) {
    const own = [a.company, a.department, a.team].filter(Boolean).map(String);
    const all = new Set(own.flatMap((u) => [u, ...ancestors(u)]));
    for (const u of all) {
      if (!peopleUnder.has(u)) peopleUnder.set(u, new Set());
      peopleUnder.get(u)!.add(String(a.employee));
    }
  }
  for (const n of nodes) {
    const set = peopleUnder.get(n.id) ?? new Set<string>();
    n.counts.employees = set.size;
    n.counts.active = [...set].filter((id) => !LEFT.has(employees.get(id)?.employmentStatus ?? "")).length;
  }
  for (const n of nodes) {
    if (n.type !== "DEPARTMENT" && n.type !== "SUBDEPARTMENT" && n.type !== "TEAM") continue;
    for (const up of ancestors(n.id)) {
      const node = byId.get(up);
      if (!node) continue;
      if (n.type === "TEAM") node.counts.teams += 1;
      else node.counts.departments += 1;
    }
  }

  return {
    asOf: t, nodes, byId, units: unitMap, ancestors, assignments, employees,
    firstRecorded: links.length ? links[0].validFrom : null,
  };
}

const TYPE_ORDER: Record<string, number> = { GROUP: 0, COMPANY: 1, BRANCH: 2, BUSINESS_UNIT: 3, DEPARTMENT: 4, SUBDEPARTMENT: 5, TEAM: 6 };

/** GET /dpms/overview */
export async function overview(t: Date, acc?: Access) {
  const s = await structureAt(t);
  const all = !acc || acc.bypass || acc.hasGroup(ORG);
  const nodes = await keepUnits(acc, s.nodes, t);
  const group = nodes.find((n) => n.type === "GROUP") ?? null;
  const companies = nodes.filter((n) => n.type === "COMPANY").sort((a, b) => a.name.localeCompare(b.name));
  // People counted once each, and only those the user reaches on that day.
  const seen = new Set<string>();
  for (const a of s.assignments) {
    const id = String(a.employee);
    if (!seen.has(id) && (await seesEmployee(acc, id, t))) seen.add(id);
  }
  const assigned = new Set(s.assignments.map((a) => String(a.employee)));
  const unassigned = all ? [...s.employees.values()].filter(
    (p) => !assigned.has(String(p._id)) && !LEFT.has(p.employmentStatus) && p.firstSeenAt <= t,
  ).length : 0;
  // Assessment subjects are counted group-wide: only for those who see the whole group.
  const subjects = all ? await DpmsSubject.aggregate<{ _id: string; n: number }>([
    { $match: { tenant: tenant(), status: "active" } },
    { $group: { _id: "$level", n: { $sum: 1 } } },
  ]) : [];
  return {
    as_of: t.toISOString(),
    /** True when the day asked is before today: the counts are that day's, the assessment subjects today's. */
    historical: t.getTime() < Date.now() - 60_000,
    assumedBefore: s.firstRecorded && t < s.firstRecorded ? s.firstRecorded.toISOString() : null,
    group,
    /** Whether the user sees the whole group, or only part of it: the screens say which. */
    scope: all ? "GROUP" : "PARTIAL",
    totals: {
      companies: companies.length,
      departments: nodes.filter((n) => n.type === "DEPARTMENT" || n.type === "SUBDEPARTMENT").length,
      teams: nodes.filter((n) => n.type === "TEAM").length,
      employees: seen.size,
      active: [...seen].filter((id) => !LEFT.has(s.employees.get(id)?.employmentStatus ?? "")).length,
      unassigned,
      missing: nodes.filter((n) => n.missing).length + [...s.employees.values()].filter((p) => p.missingSince && p.missingSince <= t && seen.has(String(p._id))).length,
    },
    companies,
    subjects: Object.fromEntries(subjects.map((x) => [x._id, x.n])),
  };
}

/** GET /dpms/organizations — the tree, filtered to a company and status if asked. */
export async function organizations(t: Date, q: { company?: unknown; status?: unknown }, acc?: Access) {
  const s = await structureAt(t);
  const company = objectId(q.company, "company");
  const status = String(q.status ?? "all");
  if (!["active", "inactive", "all"].includes(status)) throw httpError("status is active, inactive or all", 400);
  let nodes = s.nodes;
  if (company) {
    const id = String(company);
    if (!s.byId.has(id) || s.byId.get(id)!.type !== "COMPANY" || (acc && !acc.bypass && !(await acc.unitAt(ORG, id, t)).allowed)) throw httpError("No such company on that date", 404);
    nodes = nodes.filter((n) => n.id === id || s.ancestors(n.id).includes(id) || (n.type === "GROUP"));
  }
  if (status !== "all") nodes = nodes.filter((n) => n.type === "GROUP" || n.type === "COMPANY" || n.status === status);
  nodes = await keepUnits(acc, nodes, t);
  nodes = [...nodes].sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || a.name.localeCompare(b.name));
  return {
    as_of: t.toISOString(),
    assumedBefore: s.firstRecorded && t < s.firstRecorded ? s.firstRecorded.toISOString() : null,
    items: nodes,
  };
}

/** What every filter on the Employees screen can be set to. */
export async function facets(t: Date, acc?: Access) {
  const s = await structureAt(t);
  const visible = await keepUnits(acc, s.nodes, t);
  const pick = (type: UnitType[]) =>
    visible.filter((n) => type.includes(n.type)).map((n) => {
      const companyId = s.ancestors(n.id).find((a) => s.byId.get(a)?.type === "COMPANY") ?? null;
      const departmentId = n.type === "TEAM" ? s.ancestors(n.id).find((a) => s.byId.get(a)?.type === "DEPARTMENT") ?? null : null;
      return {
        id: n.id, hrmsId: n.hrmsId, name: n.name, companyId, departmentId,
        // Names repeat (a Sales department in each company, a Team North in two departments); the label says which.
        companyName: companyId ? s.byId.get(companyId)?.name ?? null : null,
        departmentName: departmentId ? s.byId.get(departmentId)?.name ?? null : null,
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
  // Only the designations of people the user can see: titles elsewhere are none of their business.
  const used = new Set<string>();
  for (const a of s.assignments) if (a.designation && (await seesEmployee(acc, String(a.employee), t))) used.add(String(a.designation));
  const designations = (await DpmsDesignation.find({ tenant: tenant() }).sort({ name: 1 }).select("name").lean())
    .filter((d) => !acc || acc.bypass || used.has(String(d._id)));
  return {
    companies: pick(["COMPANY"]),
    departments: pick(["DEPARTMENT", "SUBDEPARTMENT"]),
    teams: pick(["TEAM"]),
    designations: designations.map((d) => ({ id: String(d._id), name: d.name })),
  };
}

export interface EmployeeRow {
  id: string;
  /** The employee's id in HRMS: what DPMS matches them on. */
  hrmsId: string;
  employeeCode: string;
  name: string;
  status: string;
  left: boolean;
  missing: boolean;
  company: { id: string; name: string } | null;
  department: { id: string; name: string } | null;
  team: { id: string; name: string } | null;
  designation: string | null;
  manager: { id: string; name: string } | null;
  /** False when DPMS has no assignment for them on the day. */
  assigned: boolean;
  coverageFrom: string | null;
}

/** GET /dpms/employees */
export async function employees(t: Date, q: Record<string, unknown>, acc?: Access) {
  const company = objectId(q.company, "company");
  const department = objectId(q.department, "department");
  const team = objectId(q.team, "team");
  const designation = objectId(q.designation, "designation");
  const status = String(q.status ?? "current");
  if (!["current", "left", "all"].includes(status)) throw httpError("status is current, left or all", 400);
  const text = String(q.q ?? "").trim().toLowerCase().slice(0, 80);
  const limit = Math.min(q.export === true ? 10_000 : 200, Math.max(1, Number(q.limit) || 50));
  const offset = Math.max(0, Number(q.cursor) || 0);

  const s = await structureAt(t);
  const byEmployee = new Map(s.assignments.map((a) => [String(a.employee), a]));
  const designationNames = new Map(
    (await DpmsDesignation.find({ tenant: tenant() }).select("name").lean()).map((d) => [String(d._id), d.name]),
  );
  const unitRef = (id: unknown) => {
    if (!id) return null;
    const u = s.units.get(String(id));
    return u ? { id: String(u._id), name: u.name } : null;
  };

  const rows: EmployeeRow[] = [];
  for (const p of s.employees.values()) {
    if (p.firstSeenAt > t && !byEmployee.has(String(p._id))) continue; // not known yet on that day
    // Outside the user's scopes on that day: not listed, not counted, not searchable.
    if (!(await seesEmployee(acc, String(p._id), t))) continue;
    const a = byEmployee.get(String(p._id)) ?? null;
    const left = LEFT.has(p.employmentStatus);
    if (status === "current" && left) continue;
    if (status === "left" && !left) continue;
    const companyId = String(a?.company ?? p.company);
    if (company && companyId !== String(company)) continue;
    // A department filter takes in its teams: a team's people are the department's people.
    if (department && String(a?.department ?? "") !== String(department)) continue;
    if (team && String(a?.team ?? "") !== String(team)) continue;
    if (designation && String(a?.designation ?? "") !== String(designation)) continue;
    // A manager outside the user's reach isn't named.
    const mgr = a?.manager && (await seesEmployee(acc, String(a.manager), t)) ? s.employees.get(String(a.manager)) : null;
    const row: EmployeeRow = {
      id: String(p._id),
      hrmsId: p.sourceId,
      employeeCode: p.employeeCode,
      name: p.name,
      status: p.employmentStatus,
      left,
      missing: !!p.missingSince && p.missingSince <= t,
      company: unitRef(companyId),
      department: unitRef(a?.department),
      team: unitRef(a?.team),
      designation: a?.designation ? designationNames.get(String(a.designation)) ?? null : null,
      manager: mgr ? { id: String(mgr._id), name: mgr.name } : null,
      assigned: !!a,
      coverageFrom: p.coverageFrom ? p.coverageFrom.toISOString() : null,
    };
    if (text && ![row.name, row.employeeCode, row.designation ?? "", row.department?.name ?? ""].some((v) => v.toLowerCase().includes(text))) continue;
    rows.push(row);
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  const page = rows.slice(offset, offset + limit);
  return {
    as_of: t.toISOString(),
    total: rows.length,
    items: page,
    cursor: offset + limit < rows.length ? String(offset + limit) : null,
  };
}

/** GET /dpms/employees/:id — the person and every dated assignment, and what changed in DPMS about them. */
export async function employee(id: string, acc?: Access) {
  const _id = objectId(id, "id");
  const p = await DpmsEmployee.findOne({ _id, tenant: tenant() }).lean();
  if (!p) throw httpError("Employee not found", 404);
  // Somebody the user never reaches is "not found": a 403 would confirm the id exists.
  if (acc && !acc.bypass && !(await acc.employeeEver(ORG, String(p._id)))) throw httpError("Employee not found", 404);
  const every = await DpmsAssignment.find({ tenant: tenant(), employee: p._id }).sort({ validFrom: 1, recordedAt: 1 }).lean();
  // Only the periods the user's scopes reach (all of them under an approved full-history grant).
  const keep = acc && !acc.bypass ? await acc.visiblePeriods(ORG, String(p._id), every.filter((a) => !a.supersededAt)) : null;
  const all = keep ? every.filter((a) => keep.has(String(a._id))) : every;
  const hidden = every.filter((a) => !a.supersededAt).length - all.filter((a) => !a.supersededAt).length;
  const seesNow = !acc || acc.bypass || (await acc.employeeAt(ORG, String(p._id), new Date())).allowed;
  const unitIds = [p.company, ...all.flatMap((a) => [a.company, a.department, a.team])].filter(Boolean).map(String);
  const units = new Map((await DpmsOrgUnit.find({ _id: { $in: unitIds } }).select("name type").lean()).map((u) => [String(u._id), u.name]));
  const designations = new Map(
    (await DpmsDesignation.find({ _id: { $in: all.map((a) => a.designation).filter(Boolean) } }).select("name").lean()).map((d) => [String(d._id), d.name]),
  );
  const managers = new Map(
    (await DpmsEmployee.find({ _id: { $in: all.map((a) => a.manager).filter(Boolean) } }).select("name").lean()).map((m) => [String(m._id), m.name]),
  );
  // A manager the user never reaches isn't named, as in the employee list.
  if (acc && !acc.bypass) {
    for (const m of Array.from(managers.keys())) if (!(await acc.employeeEver(ORG, m))) managers.delete(m);
  }
  const name = (m: Map<string, string>, v: unknown) => (v ? m.get(String(v)) ?? null : null);
  const companyNow = String(p.company);
  // The audit of a person is shown entry by entry, each only if the reader's audit scope held the person then (A7).
  const see = seerFor(acc);
  const auditAllowed = !acc || acc.bypass || (acc.has("audit.view") && (!see || (await acc.employeeEver("audit.view", String(p._id)))));
  let entries = auditAllowed ? await DpmsAudit.find({ tenant: tenant(), entityType: "employee", entityId: String(p._id) }).sort({ at: -1 }).limit(200).lean() : [];
  if (see && acc) {
    const kept = [];
    for (const a of entries) if (await auditEntryVisible(acc, a)) kept.push(a);
    entries = kept;
  }
  const audit = await humanise(entries.slice(0, 50), see);
  return {
    employee: {
      id: String(p._id),
      hrmsId: p.sourceId,
      employeeCode: p.employeeCode,
      name: p.name,
      status: p.employmentStatus,
      left: LEFT.has(p.employmentStatus),
      missingSince: p.missingSince?.toISOString() ?? null,
      // Their company today, only if the user reaches them today: a former team's manager doesn't learn where they went.
      company: seesNow ? name(units, p.company) : null,
      joiningDate: p.joiningDate?.toISOString() ?? null,
      coverageFrom: p.coverageFrom?.toISOString() ?? null,
      firstSeenAt: p.firstSeenAt.toISOString(),
      lastSeenAt: p.lastSeenAt.toISOString(),
    },
    assignments: all.map((a) => ({
      id: String(a._id),
      validFrom: a.validFrom.toISOString(),
      validTo: a.validTo?.toISOString() ?? null,
      company: name(units, a.company),
      department: name(units, a.department),
      team: name(units, a.team),
      designation: name(designations, a.designation),
      manager: name(managers, a.manager),
      recordedAt: a.recordedAt.toISOString(),
      superseded: !!a.supersededAt,
    })),
    audit,
    /** Periods left out because they are outside the user's scopes. */
    hiddenPeriods: hidden,
    auditShown: auditAllowed,
  };
}

/** One field of an audit entry, with ids turned into the names people know. */
export interface AuditChange { field: string; before: unknown; after: unknown }

const ID_FIELDS: Record<string, "unitById" | "deptByHrms" | "empByHrms"> = {
  company: "unitById", parent: "unitById", department: "unitById", departmentSourceId: "deptByHrms", managerSourceId: "empByHrms",
};

/** Before and after as a list of changes, with DPMS and HRMS ids replaced by names wherever the record is known. */
/** Whether the reader may see a unit or employee as it was on a day (A7). Absent: they see everything. */
type Seer = (kind: "unit" | "employee", id: string, at: Date) => Promise<boolean>;
const OUTSIDE = "(outside your access)";

/** The Seer for somebody whose audit.view doesn't cover the whole group; null for those who see everything. */
function seerFor(acc?: Access): Seer | null {
  if (!acc || acc.bypass || acc.hasGroup("audit.view")) return null;
  return async (kind, id, at) => (kind === "unit" ? await acc.unitAt("audit.view", id, at) : await acc.employeeAt("audit.view", id, at)).allowed;
}

/**
 * Whether an entry is about something the reader's scope covered when it was recorded (Task 03 review, A7): a person
 * by where they were that day, not where they are now; a unit by where it sat that day; a period or a settings
 * version by its own company.
 */
async function auditEntryVisible(acc: Access, a: { entityType: string; entityId: string; at: Date }): Promise<boolean> {
  if (!mongoose.isValidObjectId(a.entityId)) return false;
  switch (a.entityType) {
    case "employee": return (await acc.employeeAt("audit.view", a.entityId, a.at)).allowed;
    case "org_unit": return (await acc.unitAt("audit.view", a.entityId, a.at)).allowed;
    case "assignment": {
      const as = await Assignments.findOne({ _id: a.entityId, tenant: tenant() }).select("company").lean();
      return !!as && (await acc.coversCompany("audit.view", String(as.company)));
    }
    case "settings_version": {
      const v = await DpmsSettingsVersion.findOne({ _id: a.entityId, tenant: tenant() }).select("scope").lean();
      return !!v?.scope && (await acc.coversCompany("audit.view", String(v.scope)));
    }
    default: return false;
  }
}

async function humanise<T extends { before: Record<string, unknown> | null; after: Record<string, unknown> | null; at?: Date }>(items: T[], see: Seer | null = null): Promise<(T & { changes: AuditChange[] })[]> {
  const want = { unitById: new Set<string>(), deptByHrms: new Set<string>(), empByHrms: new Set<string>() };
  for (const a of items) {
    for (const side of [a.before, a.after]) {
      for (const [k, raw] of Object.entries(side ?? {})) {
        const kind = ID_FIELDS[k];
        const v = raw instanceof mongoose.Types.ObjectId ? String(raw) : raw;
        if (kind && typeof v === "string" && v) want[kind].add(v);
      }
    }
  }
  const units = await DpmsOrgUnit.find({ _id: { $in: [...want.unitById].filter((i) => mongoose.isValidObjectId(i)) } }).select("name").lean();
  const depts = await DpmsOrgUnit.find({ tenant: tenant(), sourceSystem: "hrms", type: { $in: ["DEPARTMENT", "SUBDEPARTMENT"] }, sourceId: { $in: [...want.deptByHrms] } }).select("name sourceId").lean();
  const emps = await DpmsEmployee.find({ tenant: tenant(), sourceId: { $in: [...want.empByHrms] } }).select("name sourceId").lean();
  // Department names repeat across companies (each has its Sales), so a department is named with its company.
  const deptLinks = await DpmsOrgLink.find({ tenant: tenant(), child: { $in: depts.map((d) => d._id) }, primary: true }).sort({ validFrom: -1 }).lean();
  const parentOf = new Map<string, string>();
  for (const l of deptLinks) if (!parentOf.has(String(l.child))) parentOf.set(String(l.child), String(l.parent));
  const parents = new Map((await DpmsOrgUnit.find({ _id: { $in: [...new Set(parentOf.values())] } }).select("name").lean()).map((u) => [String(u._id), u.name]));
  const names = {
    unitById: new Map(units.map((u) => [String(u._id), u.name])),
    deptByHrms: new Map(depts.map((d) => {
      const company = parents.get(parentOf.get(String(d._id)) ?? "");
      return [d.sourceId, company ? `${d.name} (${company})` : d.name];
    })),
    empByHrms: new Map(emps.map((e) => [e.sourceId, e.name])),
  };
  // For a scoped reader, which record each reference is, to ask whether it was theirs to see.
  const deptId = new Map(depts.map((d) => [d.sourceId, String(d._id)]));
  const empId = new Map(emps.map((e) => [e.sourceId, String(e._id)]));
  const show = async (k: string, raw: unknown, at: Date) => {
    // Entries written before ids were stored as text hold database ids; they read the same.
    const v = raw instanceof mongoose.Types.ObjectId ? String(raw) : raw;
    const kind = ID_FIELDS[k];
    if (!kind || typeof v !== "string" || !v) return v;
    if (see) {
      const ref = kind === "unitById" ? { k: "unit" as const, id: v } : kind === "deptByHrms" ? { k: "unit" as const, id: deptId.get(v) } : { k: "employee" as const, id: empId.get(v) };
      if (!ref.id || !(await see(ref.k, ref.id, at))) return OUTSIDE;
    }
    return names[kind].get(v) ?? `Unknown (${v})`;
  };
  const out: (T & { changes: AuditChange[] })[] = [];
  for (const a of items) {
    const fields = [...new Set([...Object.keys(a.before ?? {}), ...Object.keys(a.after ?? {})])];
    const at = a.at ?? new Date();
    const changes: AuditChange[] = [];
    for (const f of fields) changes.push({ field: f, before: await show(f, a.before?.[f] ?? null, at), after: await show(f, a.after?.[f] ?? null, at) });
    out.push({ ...a, changes });
  }
  return out;
}

/** GET /dpms/audit-events */
export async function auditEvents(q: Record<string, unknown>, acc?: Access) {
  const filter: Record<string, unknown> = { tenant: tenant() };
  /*
   * Auditors over the whole group see every entry. An auditor over one company sees only entries about that
   * company: its people, units and their periods, and its settings versions. Sync runs, roles, grants and refused
   * attempts are group-wide matters and stay with group auditors.
   */
  if (acc && !acc.bypass && !acc.hasGroup("audit.view")) {
    const companies = acc.grantsFor("audit.view").filter((g) => g.scopeType === "COMPANY" && g.scope).map((g) => g.scope!);
    const ids = (xs: { _id: unknown }[]) => xs.map((x) => String(x._id));
    // Everybody who was ever in these companies: each entry is then judged by where the person was when it was made.
    const people = (await Assignments.distinct("employee", { tenant: tenant(), company: { $in: companies } })).map(String);
    const units: string[] = [];
    for (const u of await DpmsOrgUnit.find({ tenant: tenant() }).select("_id").lean()) {
      const c = await acc.companyOf(String(u._id), new Date());
      if (c && companies.includes(c)) units.push(String(u._id));
    }
    const periods = ids(await Assignments.find({ tenant: tenant(), employee: { $in: people } }).select("_id").lean());
    const versions = ids(await DpmsSettingsVersion.find({ tenant: tenant(), scope: { $in: companies } }).select("_id").lean());
    filter.$and = [{ $or: [
      { entityType: "employee", entityId: { $in: people } },
      { entityType: "org_unit", entityId: { $in: units } },
      { entityType: "assignment", entityId: { $in: periods } },
      { entityType: "settings_version", entityId: { $in: versions } },
    ] }];
  }
  const action = String(q.action ?? "").trim();
  if (action) {
    if (!/^[a-z_.]{1,60}$/.test(action)) throw httpError("Unknown action", 400);
    // "sync" matches sync.started and sync.finished.
    filter.action = action.includes(".") ? action : { $regex: `^${action.replace(/\./g, "\\.")}\\.` };
  }
  const entity = String(q.entity_type ?? "").trim();
  if (entity) {
    if (!["org_unit", "employee", "assignment", "history", "sync_run", "settings_version", "role", "grant", "security", "data_source", "metric", "mapping", "currency", "batch", "data_exception"].includes(entity)) throw httpError("Unknown entity type", 400);
    filter.entityType = entity;
  }
  const actor = String(q.actor ?? "").trim();
  if (actor === "system") filter.actor = null;
  else if (actor) filter.actor = objectId(actor, "actor");
  const range: Record<string, Date> = {};
  if (q.from) range.$gte = new Date(parseAsOf(q.from).getTime() - 86_400_000 + 1);
  if (q.to) range.$lte = parseAsOf(q.to);
  if (Object.keys(range).length) filter.at = range;
  const cursor = objectId(q.cursor, "cursor");
  if (cursor) filter._id = { $lt: cursor };
  const limit = Math.min(200, Math.max(1, Number(q.limit) || 50));
  const see = seerFor(acc);
  const findAudit = (f: Record<string, unknown>, n: number) => DpmsAudit.find(f).sort({ _id: -1 }).limit(n).lean();
  let items: Awaited<ReturnType<typeof findAudit>> = [];
  if (!see || !acc) {
    items = await findAudit(filter, limit + 1);
  } else {
    // A scoped auditor's page is filled entry by entry, each judged as of when it was recorded (A7).
    let before = cursor;
    for (let scanned = 0; items.length <= limit && scanned < 5000;) {
      const batch = await findAudit({ ...filter, ...(before ? { _id: { $lt: before } } : {}) }, 200);
      if (!batch.length) break;
      for (const a of batch) {
        scanned++;
        before = a._id as mongoose.Types.ObjectId;
        if (await auditEntryVisible(acc, a)) items.push(a);
        if (items.length > limit) break;
      }
      if (batch.length < 200) break;
    }
  }
  const more = items.length > limit;
  const page = items.slice(0, limit);

  // Readable names for the things the entries point at.
  const unitIds = page.filter((a) => a.entityType === "org_unit").map((a) => a.entityId);
  const empIds = page.filter((a) => a.entityType === "employee").map((a) => a.entityId);
  const names = new Map<string, string>([
    ...(await DpmsOrgUnit.find({ _id: { $in: unitIds.filter((i) => mongoose.isValidObjectId(i)) } }).select("name").lean()).map((u) => [String(u._id), u.name] as [string, string]),
    ...(await DpmsEmployee.find({ _id: { $in: empIds.filter((i) => mongoose.isValidObjectId(i)) } }).select("name").lean()).map((e) => [String(e._id), e.name] as [string, string]),
  ]);
  // A settings version is named by its version ID; a discarded draft is gone, and its entries carry the ID instead.
  for (const a of page) if (a.entityType === "settings_version" && a.correlationId) names.set(a.entityId, a.correlationId);
  return {
    items: await humanise(page.map((a) => ({ ...a, entityName: names.get(a.entityId) ?? null })), see),
    cursor: more ? String(page[page.length - 1]._id) : null,
    as_of: new Date().toISOString(),
  };
}
