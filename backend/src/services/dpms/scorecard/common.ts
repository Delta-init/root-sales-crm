/**
 * DPMS Task 06: shared helpers for templates, assignments, overrides and plans: organization walks at a date,
 * permission checks over a scope, database scope filters, and exact weights.
 */
import mongoose from "mongoose";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";
import { DpmsOrgLink, DpmsOrgUnit, type IDpmsOrgUnit } from "../../../models/dpms/orgModels.js";
import { DpmsAssignment } from "../../../models/dpms/peopleModels.js";
import { dataAudit, httpError, tenant, type DataEntity } from "../data/common.js";
import * as D from "../kpi/decimal.js";

export const oidOf = (s: string | mongoose.Types.ObjectId) => new mongoose.Types.ObjectId(String(s));
export const dayOf = (d: Date | null) => (d ? new Date(d.getTime() + 4 * 3_600_000).toISOString().slice(0, 10) : null);
export const todayStart = () => new Date(`${new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date())}T00:00:00+04:00`);
export const audit = (acc: Access | null, action: string, entity: DataEntity, id: string, before: Record<string, unknown> | null, after: Record<string, unknown> | null, reason = "", correlation = "") =>
  dataAudit(acc, action, entity, id, before, after, reason, correlation);

/* ── Exact weights ────────────────────────────────────────────────────────── */

/** A weight or points value: a non-negative decimal with at most 4 places, as an exact decimal; null when invalid. */
export function weightOf(v: unknown): D.Dec | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  if (!/^\d+(\.\d{1,4})?$/.test(s)) return null;
  return D.dec(s);
}
export const sumDec = (xs: D.Dec[]) => xs.reduce((a, b) => D.add(a, b), D.ZERO);
/** |a − b| ≤ tolerance, exactly. */
export const within = (a: D.Dec, b: D.Dec, tolerance: number) => D.cmp(D.max(D.sub(a, b), D.sub(b, a)), D.dec(String(tolerance))) <= 0;

/* ── Organization at a date ───────────────────────────────────────────────── */

export class OrgAt {
  private parents = new Map<string, { parent: string; from: number; to: number }[]>();
  private units = new Map<string, IDpmsOrgUnit>();
  async load() {
    const [links, units] = await Promise.all([
      DpmsOrgLink.find({ tenant: tenant(), primary: true }).select("parent child validFrom validTo").lean(),
      DpmsOrgUnit.find({ tenant: tenant() }).lean(),
    ]);
    for (const l of links) {
      const k = String(l.child);
      this.parents.set(k, [...(this.parents.get(k) ?? []), { parent: String(l.parent), from: l.validFrom.getTime(), to: l.validTo ? l.validTo.getTime() : Infinity }]);
    }
    for (const u of units) this.units.set(String(u._id), u);
    return this;
  }
  unit(id: string | null | undefined) { return id ? this.units.get(String(id)) ?? null : null; }
  parentAt(id: string, at: Date) {
    const t = at.getTime();
    return this.parents.get(id)?.find((l) => l.from <= t && t < l.to)?.parent ?? null;
  }
  /** The unit and everything above it at a date, nearest first. */
  chain(id: string, at: Date): string[] {
    const out: string[] = [];
    let cur: string | null = id;
    while (cur && !out.includes(cur)) { out.push(cur); cur = this.parentAt(cur, at); }
    return out;
  }
  companyOf(id: string, at: Date) { return this.chain(id, at).find((u) => this.units.get(u)?.type === "COMPANY") ?? null; }
  /** Every unit below a unit (any date), the unit included. */
  descendants(id: string): string[] {
    const kids = new Map<string, string[]>();
    for (const [child, ls] of this.parents) for (const l of ls) kids.set(l.parent, [...(kids.get(l.parent) ?? []), child]);
    const out = new Set([id]);
    const todo = [id];
    while (todo.length) for (const k of kids.get(todo.pop()!) ?? []) if (!out.has(k)) { out.add(k); todo.push(k); }
    return [...out];
  }
  /** A team DPMS built from HRMS team names (DEP-02): never a permanent identity, so never eligible for plans. */
  derivedTeam(id: string | null) { return !!id && this.units.get(id)?.sourceSystem === "hrms-team"; }
}

/* ── Scope ────────────────────────────────────────────────────────────────── */

export interface ScopeRef { company: string | null; department: string | null; employee?: string | null }

/**
 * Holds a permission over a scope: the group (no company), a company, a department (or a unit above it), or one
 * employee. Refusals are audited.
 */
export async function covers(acc: Access, permission: string, s: ScopeRef, at = new Date()): Promise<boolean> {
  if (acc.bypass) return true;
  if (s.employee) return (await acc.employeeAt(permission, s.employee, at)).allowed;
  if (s.department) return (await acc.unitAt(permission, s.department, at)).allowed;
  if (s.company) return acc.coversCompany(permission, s.company);
  return acc.hasGroup(permission);
}
export async function requireScope(acc: Access, permission: string, s: ScopeRef, what: Record<string, unknown>, at = new Date()) {
  if (await covers(acc, permission, s, at)) return;
  await denied(acc, permission, what).catch(() => undefined);
  throw httpError("You do not have permission to do this there", 403);
}

/**
 * The reader's scope for a permission as a database filter over records carrying `company` and `department`
 * (denormalized when written). Group-wide records (no company) are visible to anyone holding the permission
 * anywhere, because they apply to everyone; a filter that matches nothing is returned for no grant at all.
 */
export async function scopeQuery(acc: Access, permission: string, org: OrgAt, opts: { selfField?: string } = {}): Promise<Record<string, unknown>> {
  if (acc.bypass || acc.hasGroup(permission)) return {};
  const grants = acc.grantsFor(permission);
  if (!grants.length) return { _id: { $exists: false } };
  const or: Record<string, unknown>[] = [{ company: null }];
  for (const g of grants) {
    if (g.scopeType === "COMPANY" && g.scope) or.push({ company: oidOf(g.scope) });
    else if (g.scopeType === "DEPARTMENT" && g.scope) or.push({ department: { $in: org.descendants(g.scope).map(oidOf) } });
    else if (g.scopeType === "EMPLOYEE" && g.scope && opts.selfField) or.push({ [opts.selfField]: oidOf(g.scope) });
    else if (g.scopeType === "SELF" && acc.principal.employee && opts.selfField) or.push({ [opts.selfField]: oidOf(acc.principal.employee.id) });
  }
  return { $or: or };
}

/** The employee's company and department on a day, from HRMS history. */
export async function employeeOrgAt(employee: string, at: Date) {
  const a = await DpmsAssignment.findOne({ tenant: tenant(), employee: oidOf(employee), supersededAt: null, validFrom: { $lte: at }, $or: [{ validTo: null }, { validTo: { $gt: at } }] }).sort({ primary: -1, validFrom: -1 }).lean();
  return a ? { company: String(a.company), department: a.department ? String(a.department) : null, designation: a.designation ? String(a.designation) : null } : null;
}

/** The DPMS employee record behind the person acting, if any. */
export const selfEmployee = (acc: Access) => acc.principal.employee?.id ?? null;
