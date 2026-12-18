import { env } from "../../../config/env.js";
import { DpmsOrgUnit, DpmsOrgLink, type IDpmsOrgUnit } from "../../../models/dpms/orgModels.js";
import { DpmsEmployee, DpmsAssignment, type IDpmsAssignment } from "../../../models/dpms/peopleModels.js";
import { DpmsRole, DpmsGrant, DpmsIdentityLink, DpmsSystemState, type IDpmsGrant } from "../../../models/dpms/accessModels.js";
import { permissionDef, type ScopeType } from "./permissions.js";

/**
 * DPMS authorization (Task 03, 2026-12-17): who a signed-in Root user is in DPMS, which grants they hold, and
 * whether one of them reaches a given employee or unit on a given day. Deny by default: no grant, no access.
 *
 * Identity: the Root session says who the user is. Their HRMS employee comes from a verified identity link between
 * the two records' ids (Task 03 review, A1), never from anything in the request and never from an email alone.
 *
 * Scope is checked against the organization on the day of the record being read. A manager sees an employee's
 * periods inside their scope, not the employee's earlier company or department (unless a grant records an
 * approved FULL_HISTORY policy). A reporting line grants nothing by itself.
 *
 * Modes: root_only (the default, and production's until this is approved) keeps DPMS to Root's root admins, who
 * pass every check, exactly as before Task 03. grants turns on the grant-based engine for everybody, root admins
 * included. The mode in force is the one recorded by `dpms:set-authz-mode`; the server's DPMS_AUTHZ_MODE must agree
 * with it or be unset. A disagreement or a misspelling makes DPMS refuse every request: it never falls back.
 */

const tenant = () => env.DPMS_TENANT;
export type AuthzMode = "root_only" | "grants";
export interface ModeState { mode: AuthzMode | null; recorded: AuthzMode | null; problem: string | null }

/** The authorization mode in force, or the reason there is none (then DPMS refuses everything). */
export async function resolveMode(): Promise<ModeState> {
  const raw = process.env.DPMS_AUTHZ_MODE;
  const fromEnv = raw === undefined || raw === "" ? null : raw;
  if (fromEnv !== null && fromEnv !== "root_only" && fromEnv !== "grants") {
    return { mode: null, recorded: null, problem: `DPMS_AUTHZ_MODE is "${fromEnv}", which isn't root_only or grants` };
  }
  const recorded = (await DpmsSystemState.findOne({ tenant: tenant() }).select("authzMode").lean())?.authzMode ?? null;
  if (recorded === null) {
    if (fromEnv === "grants") return { mode: null, recorded, problem: "DPMS_AUTHZ_MODE is grants, but grants mode was never switched on with dpms:set-authz-mode" };
    return { mode: "root_only", recorded, problem: null };
  }
  if (fromEnv !== null && fromEnv !== recorded) {
    return { mode: null, recorded, problem: `DPMS_AUTHZ_MODE is ${fromEnv}, but DPMS was switched to ${recorded} with dpms:set-authz-mode` };
  }
  return { mode: recorded, recorded, problem: null };
}

/**
 * Team ids DPMS derives from HRMS team names aren't verified as stable (DEP-02), so they are never used for access.
 * There is deliberately no switch: allowing them is a code change, made only once HRMS has permanent team ids.
 */
export const derivedTeamsAllowed = () => false;

type EmployeeRef = { id: string; hrmsId: string; name: string };

export interface Principal {
  adminId: string;
  email: string;
  rootRole: string;
  /** The HRMS employee this Root user is, by a verified identity link that still holds; null otherwise. */
  employee: EmployeeRef | null;
  /** The live identity link, when there is one (even if it has stopped holding). */
  linkId: string | null;
  /** An employee with the same work email, for a security administrator to verify. Grants nothing. */
  suggested: EmployeeRef | null;
  identityNote: string;
}

/**
 * The Root user → HRMS employee link (Task 03 review, A1). Only a verified link counts, and only while the Root
 * account's email is the one it was verified with: an email changed or handed to somebody else can't carry the
 * employee's access with it. A matching email is shown as a suggestion and grants nothing.
 */
export async function resolveIdentity(admin: { adminId: string; email: string; role: string }): Promise<Principal> {
  const email = admin.email.trim().toLowerCase();
  const base = { adminId: admin.adminId, email, rootRole: admin.role };
  const ref = (e: { _id: unknown; sourceId: string; name: string }): EmployeeRef => ({ id: String(e._id), hrmsId: e.sourceId, name: e.name });
  const link = await DpmsIdentityLink.findOne({ tenant: tenant(), adminUser: admin.adminId, removedAt: null }).lean();
  if (link) {
    const emp = await DpmsEmployee.findOne({ _id: link.employee, tenant: tenant() }).select("sourceId name missingSince").lean();
    if (link.rootEmailAtVerification !== email) {
      return { ...base, employee: null, linkId: String(link._id), suggested: null, identityNote: `This Root account's email changed after its HRMS link was verified (it was ${link.rootEmailAtVerification}). The link doesn't count until it is verified again.` };
    }
    if (!emp) return { ...base, employee: null, linkId: String(link._id), suggested: null, identityNote: "The linked HRMS employee is no longer in DPMS" };
    return { ...base, employee: ref(emp), linkId: String(link._id), suggested: null, identityNote: `Verified link to HRMS employee ${emp.sourceId}` };
  }
  const matches = email ? await DpmsEmployee.find({ tenant: tenant(), email, missingSince: null }).select("sourceId name").lean() : [];
  const free = matches.length === 1 && !(await DpmsIdentityLink.exists({ tenant: tenant(), employee: matches[0]._id, removedAt: null }));
  return {
    ...base, employee: null, linkId: null,
    suggested: free ? ref(matches[0]) : null,
    identityNote: free ? `Not verified. Suggested by work email: HRMS employee ${matches[0].sourceId}` : matches.length > 1 ? "Not verified. More than one HRMS employee has this email" : matches.length ? "Not verified. The employee with this email is linked to another Root account" : "Not verified. No HRMS employee has this email",
  };
}

export interface EffectiveGrant {
  grantId: string;
  roleKey: string;
  roleName: string;
  permissions: string[];
  scopeType: ScopeType;
  scope: string | null;
  validFrom: Date;
  validTo: Date | null;
  /** What the grant shows of the past: FULL_HISTORY only once independently approved. */
  historyAccess: IDpmsGrant["historyAccess"];
  /** Full history was asked for and is still waiting for its approval. */
  historyPending: boolean;
}

/** A user's grants in force at a moment, each with only the permissions that mean something at its scope. */
export async function activeGrants(principalId: string, at = new Date()): Promise<EffectiveGrant[]> {
  const grants = await DpmsGrant.find({
    tenant: tenant(), principal: principalId, revokedAt: null, validFrom: { $lte: at },
    $or: [{ validTo: null }, { validTo: { $gt: at } }],
  }).lean();
  if (!grants.length) return [];
  const roles = new Map((await DpmsRole.find({ _id: { $in: grants.map((g) => g.role) }, status: "active" }).lean()).map((r) => [String(r._id), r]));
  const teamIds = grants.filter((g) => g.scopeType === "TEAM" && g.scope).map((g) => g.scope!);
  const derived = new Set((await DpmsOrgUnit.find({ _id: { $in: teamIds }, sourceSystem: "hrms-team" }).select("_id").lean()).map((u) => String(u._id)));
  const out: EffectiveGrant[] = [];
  for (const g of grants) {
    const role = roles.get(String(g.role));
    if (!role) continue; // archived role: its grants grant nothing
    if (!role.scopes.includes(g.scopeType)) continue;
    if (g.scopeType === "TEAM" && g.scope && derived.has(String(g.scope)) && !derivedTeamsAllowed()) continue;
    out.push({
      grantId: String(g._id), roleKey: role.key, roleName: role.name,
      permissions: role.permissions.filter((p) => permissionDef(p)?.scopes.includes(g.scopeType)),
      scopeType: g.scopeType, scope: g.scope ? String(g.scope) : null,
      validFrom: g.validFrom, validTo: g.validTo,
      historyAccess: g.historyAccess === "FULL_HISTORY" && g.historyApprovedAt ? "FULL_HISTORY" : "IN_SCOPE_PERIODS",
      historyPending: g.historyAccess === "FULL_HISTORY" && !g.historyApprovedAt,
    });
  }
  return out;
}

/* ── The organization, loaded once per request ───────────────────────────── */

interface World {
  units: Map<string, IDpmsOrgUnit>;
  links: { parent: string; child: string; validFrom: Date; validTo: Date | null }[];
  assignmentsByEmployee: Map<string, IDpmsAssignment[]>;
  employeeCompany: Map<string, string>;
}

async function loadWorld(): Promise<World> {
  const [units, links, assignments, employees] = await Promise.all([
    DpmsOrgUnit.find({ tenant: tenant() }).lean(),
    DpmsOrgLink.find({ tenant: tenant(), primary: true }).select("parent child validFrom validTo").sort({ validFrom: 1 }).lean(),
    DpmsAssignment.find({ tenant: tenant(), supersededAt: null }).lean(),
    DpmsEmployee.find({ tenant: tenant() }).select("company").lean(),
  ]);
  const byEmp = new Map<string, IDpmsAssignment[]>();
  for (const a of assignments) {
    const k = String(a.employee);
    byEmp.set(k, [...(byEmp.get(k) ?? []), a]);
  }
  return {
    units: new Map(units.map((u) => [String(u._id), u])),
    links: links.map((l) => ({ parent: String(l.parent), child: String(l.child), validFrom: l.validFrom, validTo: l.validTo })),
    assignmentsByEmployee: byEmp,
    employeeCompany: new Map(employees.map((e) => [String(e._id), String(e.company)])),
  };
}

/** The units above a unit on a day (before DPMS recorded the structure, where it was first recorded). */
function ancestorsAt(w: World, unitId: string, at: Date): string[] {
  const out: string[] = [];
  let cur: string | undefined = unitId;
  for (let i = 0; cur && i < 15; i++) {
    const ls = w.links.filter((l) => l.child === cur);
    const l = ls.find((x) => x.validFrom <= at && (x.validTo === null || x.validTo > at)) ?? (ls[0] && at < ls[0].validFrom ? ls[0] : undefined);
    if (!l) break;
    out.push(l.parent);
    cur = l.parent;
  }
  return out;
}

const inForce = (a: { validFrom: Date; validTo: Date | null }, at: Date) => a.validFrom <= at && (a.validTo === null || a.validTo > at);

/** Whether an assignment period sits inside a unit scope: by the period's own company, department and team. */
function periodInScope(w: World, a: IDpmsAssignment, scopeType: ScopeType, scope: string, at: Date): boolean {
  if (scopeType === "COMPANY") return String(a.company) === scope;
  if (scopeType === "TEAM") return a.team !== null && String(a.team) === scope;
  if (scopeType === "DEPARTMENT") {
    for (const u of [a.department, a.team].filter(Boolean).map(String)) {
      if (u === scope || ancestorsAt(w, u, at).includes(scope)) return true;
    }
    return false;
  }
  return false;
}

export interface Decision { allowed: boolean; via: string | null; reason: string }

/**
 * The checks every DPMS API makes. Built once per request for the signed-in user. In root_only mode, a root admin
 * passes everything (the pre-Task 03 rule); nobody else gets this far.
 */
export class Access {
  private world: World | null = null;
  constructor(readonly principal: Principal, readonly grants: EffectiveGrant[], readonly bypass: boolean, readonly mode: AuthzMode) {}

  private async w() {
    if (!this.world) this.world = await loadWorld();
    return this.world;
  }

  /** The user holds this permission at some scope (what an endpoint checks before looking at the resource). */
  has(permission: string): boolean {
    return this.bypass || this.grants.some((g) => g.permissions.includes(permission));
  }

  /** Grants carrying the permission. */
  grantsFor(permission: string): EffectiveGrant[] {
    return this.grants.filter((g) => g.permissions.includes(permission));
  }

  /** Holds the permission over the whole group. */
  hasGroup(permission: string): boolean {
    return this.bypass || this.grantsFor(permission).some((g) => g.scopeType === "GROUP");
  }

  /**
   * May the user see this employee's record as it stood on a day? The employee must be inside one of the user's
   * scopes on that day, by that day's assignment; FULL_HISTORY grants also reach a person who is in scope now.
   */
  async employeeAt(permission: string, employeeId: string, at: Date): Promise<Decision> {
    if (this.bypass) return { allowed: true, via: "root admin", reason: "Root admin (root_only mode)" };
    const w = await this.w();
    const periods = w.assignmentsByEmployee.get(employeeId) ?? [];
    const then = periods.find((a) => inForce(a, at)) ?? null;
    const now = periods.find((a) => inForce(a, new Date())) ?? null;
    for (const g of this.grantsFor(permission)) {
      const tag = `${g.roleName} (${g.scopeType.toLowerCase()})`;
      if (g.scopeType === "GROUP") return { allowed: true, via: tag, reason: "Group-wide grant" };
      if (g.scopeType === "SELF") {
        if (this.principal.employee?.id === employeeId) return { allowed: true, via: tag, reason: "Their own record" };
        continue;
      }
      if (g.scopeType === "EMPLOYEE") {
        if (g.scope === employeeId) return { allowed: true, via: tag, reason: "Granted for this employee" };
        continue;
      }
      if (then && periodInScope(w, then, g.scopeType, g.scope!, at)) return { allowed: true, via: tag, reason: "In scope on that day" };
      if (g.historyAccess === "FULL_HISTORY" && now && periodInScope(w, now, g.scopeType, g.scope!, new Date())) {
        return { allowed: true, via: tag, reason: "In scope now, with approved full-history access" };
      }
    }
    return { allowed: false, via: null, reason: then ? "Outside every scope the user holds on that day" : "No assignment on that day inside the user's scopes" };
  }

  /** May the user see this employee at all: in scope on some day of their history, or now. */
  async employeeEver(permission: string, employeeId: string): Promise<boolean> {
    if (this.bypass) return true;
    if ((await this.employeeAt(permission, employeeId, new Date())).allowed) return true;
    const w = await this.w();
    for (const a of w.assignmentsByEmployee.get(employeeId) ?? []) {
      if ((await this.employeeAt(permission, employeeId, a.validFrom)).allowed) return true;
    }
    return false;
  }

  /** Which of a person's periods the user may see: each by its own company, department and team. */
  async visiblePeriods(permission: string, employeeId: string, periods: IDpmsAssignment[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (const a of periods) {
      if (this.bypass || (await this.employeeAt(permission, employeeId, a.validFrom)).allowed) out.add(String(a._id));
    }
    return out;
  }

  /** May the user see this unit (and what is under it) on a day? */
  async unitAt(permission: string, unitId: string, at: Date): Promise<Decision> {
    if (this.bypass) return { allowed: true, via: "root admin", reason: "Root admin (root_only mode)" };
    const w = await this.w();
    const ups = ancestorsAt(w, unitId, at);
    for (const g of this.grantsFor(permission)) {
      const tag = `${g.roleName} (${g.scopeType.toLowerCase()})`;
      if (g.scopeType === "GROUP") return { allowed: true, via: tag, reason: "Group-wide grant" };
      if (!g.scope || g.scopeType === "SELF" || g.scopeType === "EMPLOYEE") continue;
      if (unitId === g.scope || ups.includes(g.scope)) return { allowed: true, via: tag, reason: "Inside the granted unit" };
    }
    return { allowed: false, via: null, reason: "Outside every unit the user holds" };
  }

  /** The company of a unit on a day (itself, for a company). */
  async companyOf(unitId: string, at: Date): Promise<string | null> {
    const w = await this.w();
    const u = w.units.get(unitId);
    if (!u) return null;
    if (u.type === "COMPANY") return unitId;
    return ancestorsAt(w, unitId, at).find((id) => w.units.get(id)?.type === "COMPANY") ?? null;
  }

  /** Holds the permission over this company (a company or group grant; a department's doesn't cover its company). */
  async coversCompany(permission: string, companyId: string): Promise<boolean> {
    if (this.bypass) return true;
    return this.grantsFor(permission).some((g) => g.scopeType === "GROUP" || (g.scopeType === "COMPANY" && g.scope === companyId));
  }

  /** Is this unit the given one, or inside it, on a day? */
  async isWithin(unitId: string, ancestorId: string, at: Date): Promise<boolean> {
    const w = await this.w();
    return unitId === ancestorId || ancestorsAt(w, unitId, at).includes(ancestorId);
  }

  /** Is this employee, by today's assignment, inside the given unit? */
  async employeeInUnitNow(employeeId: string, unitId: string): Promise<boolean> {
    const w = await this.w();
    const now = new Date();
    const a = (w.assignmentsByEmployee.get(employeeId) ?? []).find((x) => inForce(x, now));
    if (!a) return false;
    return [a.company, a.department, a.team].filter(Boolean).map(String).some((u) => u === unitId || ancestorsAt(w, u, now).includes(unitId));
  }

  async employeeCompanyNow(employeeId: string): Promise<string | null> {
    const w = await this.w();
    const a = (w.assignmentsByEmployee.get(employeeId) ?? []).find((x) => inForce(x, new Date()));
    return a ? String(a.company) : w.employeeCompany.get(employeeId) ?? null;
  }
}

/** The Access for a signed-in Root user, in the mode in force (resolveMode). */
export async function accessFor(admin: { adminId: string; email: string; role: string }, mode: AuthzMode): Promise<Access> {
  const principal = await resolveIdentity(admin);
  const bypass = mode === "root_only" && admin.role === "root_admin";
  const grants = mode === "grants" || bypass ? await activeGrants(admin.adminId) : [];
  return new Access(principal, grants, bypass, mode);
}

/* ── Separation of duties ─────────────────────────────────────────────────── */

export interface AssessmentLike {
  /** The DPMS employee being assessed. */
  employeeId: string;
  submittedBy: string;
  /** Everybody who adjusted it by hand. */
  adjustedBy: string[];
  /** Approvals already given. */
  approvedBy: string[];
  /** Approvals required in total. */
  approvalsRequired: number;
  at: Date;
}

/**
 * Whether this user may approve this assessment. Used by the assessment module when it is built; enforced here so
 * the rules exist once:
 *  - the approver needs assessment.approve over the assessed employee;
 *  - nobody approves their own assessment;
 *  - whoever submitted or adjusted it may not approve it (so they can never be its only approver);
 *  - nobody approves twice;
 *  - an approver needs a verified identity link, so "is this their own?" can always be answered.
 */
export async function approvalDecision(acc: Access, a: AssessmentLike): Promise<Decision> {
  const me = acc.principal.adminId;
  if (acc.principal.employee?.id === a.employeeId || acc.principal.suggested?.id === a.employeeId) return { allowed: false, via: null, reason: "Nobody approves their own assessment" };
  if (a.submittedBy === me) return { allowed: false, via: null, reason: "The submitter can't approve the assessment they submitted" };
  if (a.adjustedBy.includes(me)) return { allowed: false, via: null, reason: "Someone who adjusted the assessment can't approve it" };
  if (a.approvedBy.includes(me)) return { allowed: false, via: null, reason: "Already approved by this person" };
  if (acc.bypass) return { allowed: false, via: null, reason: "Approvals need a DPMS grant: root admins don't approve by default" };
  if (!acc.principal.employee) return { allowed: false, via: null, reason: "Approvers need a verified link to their HRMS employee record" };
  const d = await acc.employeeAt("assessment.approve", a.employeeId, a.at);
  return d.allowed ? d : { allowed: false, via: null, reason: "No approval permission over this employee" };
}

