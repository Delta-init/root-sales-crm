import mongoose from "mongoose";
import { env } from "../../../config/env.js";
import { AdminUser } from "../../../models/AdminUser.js";
import { DpmsOrgUnit } from "../../../models/dpms/orgModels.js";
import { DpmsEmployee } from "../../../models/dpms/peopleModels.js";
import { DpmsAudit } from "../../../models/dpms/syncModels.js";
import { DpmsRole, DpmsGrant, DpmsIdentityLink, DpmsSystemState, HISTORY_ACCESS, type IDpmsGrant } from "../../../models/dpms/accessModels.js";
import { PERMISSION_KEYS, ROLE_TEMPLATES, SCOPE_TYPES, permissionDef, type ScopeType } from "./permissions.js";
import { activeGrants, derivedTeamsAllowed, resolveIdentity, type Access, type EffectiveGrant } from "./engine.js";

/**
 * Role and grant management (Task 03, 2026-12-17), with the separation-of-duties rules:
 *  - nobody grants themselves anything, and nobody edits a role they hold to give it more;
 *  - a grant reaches no further than the granter's own security scope, and carries no permission the granter
 *    doesn't hold there (no escalation);
 *  - the last DPMS security administrator over the group can't be removed, by revocation or by a role edit;
 *  - every grant, revocation, role change, and every refused privileged attempt is audited.
 */

const tenant = () => env.DPMS_TENANT;
const httpError = (message: string, statusCode: number, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), { statusCode, ...extra });
const oid = (s: string) => new mongoose.Types.ObjectId(s);

async function audit(acc: Access | null, action: string, entityType: "role" | "grant" | "security", entityId: string, before: Record<string, unknown> | null, after: Record<string, unknown> | null, reason = "") {
  await DpmsAudit.create({
    tenant: tenant(), actor: acc ? oid(acc.principal.adminId) : null, actorLabel: acc?.principal.email ?? "migration",
    action, entityType, entityId, before, after, reason, correlationId: "", at: new Date(),
  });
}

/** Refused privileged attempts are recorded too: who tried what. */
export async function denied(acc: Access, what: string, detail: Record<string, unknown>) {
  await audit(acc, "security.denied", "security", "", null, { attempted: what, ...detail });
}

/**
 * Every DPMS request made while somebody views the portal as another person is recorded (Task 03 review, A2). The
 * actor is the person really at the keyboard; the entry says whose access was used.
 */
export async function impersonatedAccess(acc: Access, by: { id: string; email: string }, detail: { method: string; path: string; refused: boolean }) {
  await DpmsAudit.create({
    tenant: tenant(), actor: mongoose.isValidObjectId(by.id) ? oid(by.id) : null, actorLabel: `${by.email} (viewing as ${acc.principal.email})`,
    action: detail.refused ? "security.impersonation_refused" : "security.impersonated_access", entityType: "security", entityId: "",
    before: null, after: { viewingAs: acc.principal.email, impersonatedBy: by.email, method: detail.method, path: detail.path },
    reason: "", correlationId: "", at: new Date(),
  });
}

/* ── Roles ────────────────────────────────────────────────────────────────── */

/** Creates the starting roles that don't exist yet. Never overwrites a role somebody has edited. */
export async function seedRoleTemplates(): Promise<number> {
  let made = 0;
  for (const t of ROLE_TEMPLATES) {
    if (await DpmsRole.exists({ tenant: tenant(), key: t.key })) continue;
    await DpmsRole.create({ tenant: tenant(), ...t, template: true, createdByEmail: "migration", updatedByEmail: "migration" });
    made++;
  }
  return made;
}

/**
 * Task 04A added permissions to some starting roles. A starting role nobody has edited (still revision 1, last
 * changed by the migration) gains them; an edited role is left as its editors made it and reported instead, so a
 * person decides. Only additions, each audited.
 */
export async function upgradeRoleTemplates(): Promise<{ upgraded: string[]; edited: string[] }> {
  const upgraded: string[] = [];
  const edited: string[] = [];
  for (const t of ROLE_TEMPLATES) {
    const r = await DpmsRole.findOne({ tenant: tenant(), key: t.key }).lean();
    if (!r) continue;
    const missing = t.permissions.filter((p) => !r.permissions.includes(p));
    if (!missing.length) continue;
    if (r.revision !== 1 || r.updatedByEmail !== "migration") { edited.push(`${t.key} (missing ${missing.join(", ")})`); continue; }
    const res = await DpmsRole.updateOne({ _id: r._id, revision: 1 }, { $set: { permissions: [...r.permissions, ...missing] } });
    if (!res.modifiedCount) continue;
    await audit(null, "role.updated", "role", String(r._id), { permissions: r.permissions.join(", ") }, { permissions: [...r.permissions, ...missing].join(", ") }, "New permissions (Task 04A data sources, Task 05 KPIs, Task 06 scorecards, Task 07 calculations) for an unedited starting role");
    upgraded.push(`${t.key} (+${missing.join(", ")})`);
  }
  return { upgraded, edited };
}

export const listRoles = () => DpmsRole.find({ tenant: tenant() }).sort({ status: 1, name: 1 }).lean();

function checkRoleShape(input: { name?: unknown; permissions?: unknown; scopes?: unknown }) {
  if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 80) throw httpError("A role needs a name of up to 80 characters", 422);
  if (!Array.isArray(input.permissions) || !input.permissions.length) throw httpError("Pick at least one permission", 422);
  const unknown = (input.permissions as unknown[]).filter((p) => typeof p !== "string" || !PERMISSION_KEYS.includes(p));
  if (unknown.length) throw httpError(`Unknown permission: ${unknown.join(", ")}`, 422);
  if (!Array.isArray(input.scopes) || !input.scopes.length) throw httpError("Pick at least one scope the role can be granted at", 422);
  const badScope = (input.scopes as unknown[]).filter((s) => !(SCOPE_TYPES as readonly unknown[]).includes(s));
  if (badScope.length) throw httpError(`Unknown scope: ${badScope.join(", ")}`, 422);
}

/** Distinct people who hold security.manage over the whole group right now, leaving out what a change would remove. */
/**
 * The people who will still be able to manage DPMS security over the group for good (Task 03 review, A3): a grant
 * in force now, with no end date (one that expires can't be the safeguard), over the group, of an active role that
 * carries security.manage, held by a Root account that is still active. Scheduled grants don't count either.
 */
async function groupSecurityAdmins(opts: { withoutGrant?: string; roleOverride?: { id: string; permissions: string[]; scopes: ScopeType[]; active: boolean } } = {}): Promise<Set<string>> {
  const now = new Date();
  const all = await DpmsGrant.find({ tenant: tenant(), revokedAt: null, scopeType: "GROUP", validFrom: { $lte: now }, validTo: null }).lean();
  const activeUsers = new Set((await AdminUser.find({ _id: { $in: all.map((g) => g.principal) }, status: "active" }).select("_id").lean()).map((u) => String(u._id)));
  const grants = all.filter((g) => activeUsers.has(String(g.principal)));
  const roles = new Map((await DpmsRole.find({ _id: { $in: grants.map((g) => g.role) } }).lean()).map((r) => [String(r._id), r]));
  const out = new Set<string>();
  for (const g of grants) {
    if (opts.withoutGrant && String(g._id) === opts.withoutGrant) continue;
    let r: { permissions: string[]; scopes: ScopeType[]; active: boolean } | undefined;
    const stored = roles.get(String(g.role));
    if (opts.roleOverride && String(g.role) === opts.roleOverride.id) r = opts.roleOverride;
    else if (stored) r = { permissions: stored.permissions, scopes: stored.scopes, active: stored.status === "active" };
    if (r && r.active && r.scopes.includes("GROUP") && r.permissions.includes("security.manage")) out.add(String(g.principal));
  }
  return out;
}

const LAST_ADMIN = "This would leave nobody able to manage DPMS security over the group for good. First grant another security administrator, with no end date.";

/** A role that makes its holders security administrators over the group. */
const isSecurityRole = (r: { permissions: string[]; scopes: string[]; status?: string }) =>
  r.permissions.includes("security.manage") && r.scopes.includes("GROUP") && (r.status ?? "active") === "active";

export async function createRole(acc: Access, input: { key?: unknown; name?: unknown; description?: unknown; permissions?: unknown; scopes?: unknown }) {
  checkRoleShape(input);
  const lacking = [...new Set(input.permissions as string[])].filter((p) => !acc.hasGroup(p));
  if (lacking.length) {
    await denied(acc, "role.indirect_escalation", { role: String(input.name ?? ""), missing: lacking.join(", ") });
    throw httpError(`You can't create a role with permissions you don't hold over the whole group yourself: ${lacking.join(", ")}`, 403);
  }
  const key = String(input.key ?? "").trim() || String(input.name).trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!/^[a-z][a-z0-9_]{1,59}$/.test(key)) throw httpError("A role key is lower-case letters, digits and _, starting with a letter", 422);
  try {
    const r = await DpmsRole.create({
      tenant: tenant(), key, name: String(input.name).trim(), description: String(input.description ?? "").trim(),
      permissions: [...new Set(input.permissions as string[])], scopes: [...new Set(input.scopes as ScopeType[])],
      template: false, createdByEmail: acc.principal.email, updatedByEmail: acc.principal.email,
    });
    await audit(acc, "role.created", "role", String(r._id), null, { name: r.name, permissions: r.permissions.join(", "), scopes: r.scopes.join(", ") });
    return r.toObject();
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("A role with that key or name already exists", 409);
    throw e;
  }
}

export async function updateRole(acc: Access, id: string, input: { name?: unknown; description?: unknown; permissions?: unknown; scopes?: unknown; expectedRevision: number }) {
  const r = await DpmsRole.findOne({ _id: id, tenant: tenant() });
  if (!r) throw httpError("Role not found", 404);
  if (r.status !== "active") throw httpError("An archived role can't be edited", 409);
  if (r.revision !== input.expectedRevision) throw httpError("Somebody changed this role since you opened it. Reload it.", 409, { currentRevision: r.revision });
  checkRoleShape(input);
  const permissions = [...new Set(input.permissions as string[])];
  const scopes = [...new Set(input.scopes as ScopeType[])];
  // Editing a role you hold so that it gives more is granting yourself privileges.
  const added = permissions.filter((p) => !r.permissions.includes(p));
  // A role is shared: what it gains, every holder gains. Nobody adds a permission they don't hold over the group
  // themselves (Task 03 review, A5), or a role edit would hand others more than the editor could grant directly.
  const lacking = added.filter((p) => !acc.hasGroup(p));
  if (lacking.length) {
    await denied(acc, "role.indirect_escalation", { role: r.key, missing: lacking.join(", ") });
    throw httpError(`You can't add permissions to a role that you don't hold over the whole group yourself: ${lacking.join(", ")}`, 403);
  }
  const holdsIt = (await activeGrants(acc.principal.adminId)).some((g) => g.roleKey === r.key);
  if (holdsIt && (added.length || scopes.some((s) => !r.scopes.includes(s)))) {
    await denied(acc, "role.self_escalation", { role: r.key, added: added.join(", ") });
    throw httpError("You hold this role, so you can't widen it. Another security administrator must.", 403);
  }
  const remaining = await groupSecurityAdmins({ roleOverride: { id: String(r._id), permissions, scopes, active: true } });
  if (isSecurityRole(r) && remaining.size === 0) {
    await denied(acc, "role.remove_last_admin", { role: r.key });
    throw httpError(LAST_ADMIN, 409);
  }
  const before = { name: r.name, description: r.description, permissions: r.permissions.join(", "), scopes: r.scopes.join(", ") };
  r.name = String(input.name).trim();
  r.description = String(input.description ?? "").trim();
  r.permissions = permissions;
  r.scopes = scopes;
  r.revision += 1;
  r.updatedByEmail = acc.principal.email;
  try {
    // The revision in the filter makes two simultaneous edits impossible: the second matches nothing.
    const res = await DpmsRole.updateOne({ _id: r._id, revision: input.expectedRevision }, {
      $set: { name: r.name, description: r.description, permissions, scopes, revision: r.revision, updatedByEmail: r.updatedByEmail },
    });
    if (!res.modifiedCount) throw httpError("Somebody changed this role at the same moment. Reload it.", 409);
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("Another active role already has that name", 409);
    throw e;
  }
  const after = { name: r.name, description: r.description, permissions: permissions.join(", "), scopes: scopes.join(", ") };
  const changed = Object.keys(after).filter((k) => (before as Record<string, string>)[k] !== (after as Record<string, string>)[k]);
  await audit(acc, "role.updated", "role", String(r._id),
    Object.fromEntries(changed.map((k) => [k, (before as Record<string, string>)[k]])),
    Object.fromEntries(changed.map((k) => [k, (after as Record<string, string>)[k]])));
  return (await DpmsRole.findById(r._id).lean())!;
}

export async function archiveRole(acc: Access, id: string, reason: string) {
  const r = await DpmsRole.findOne({ _id: id, tenant: tenant() });
  if (!r) throw httpError("Role not found", 404);
  if (r.status === "archived") throw httpError("Already archived", 409);
  if (String(reason ?? "").trim().length < 5) throw httpError("Say why the role is being archived (at least 5 characters)", 422);
  const remaining = await groupSecurityAdmins({ roleOverride: { id: String(r._id), permissions: r.permissions, scopes: r.scopes, active: false } });
  if (isSecurityRole(r) && remaining.size === 0) {
    await denied(acc, "role.archive_last_admin", { role: r.key });
    throw httpError(LAST_ADMIN, 409);
  }
  const res = await DpmsRole.updateOne({ _id: r._id, revision: r.revision }, { $set: { status: "archived", revision: r.revision + 1, updatedByEmail: acc.principal.email } });
  if (!res.modifiedCount) throw httpError("Somebody changed this role at the same moment. Reload it.", 409);
  await audit(acc, "role.archived", "role", String(r._id), { status: "active" }, { status: "archived" }, reason);
  return { archived: r.key };
}

/* ── Grants ───────────────────────────────────────────────────────────────── */

/** The company a grant's scope sits in (null: the whole group). */
async function scopeCompany(scopeType: ScopeType, scope: string | null, principalEmployee: string | null, acc: Access): Promise<string | null | "GROUP"> {
  if (scopeType === "GROUP") return "GROUP";
  if (scopeType === "SELF") return principalEmployee ? acc.employeeCompanyNow(principalEmployee) : null;
  if (scopeType === "EMPLOYEE") return scope ? acc.employeeCompanyNow(scope) : null;
  return scope ? acc.companyOf(scope, new Date()) : null;
}

/**
 * Does one of the granter's grants for this permission reach the target scope? A group grant reaches everything;
 * a company grant, anything inside that company; a department or team grant, only units and people inside it.
 */
async function reaches(acc: Access, perm: string, targetCompany: string | null | "GROUP", scopeType: ScopeType, scope: string | null, targetEmployee: string | null): Promise<boolean> {
  if (acc.bypass) return true;
  const now = new Date();
  for (const g of acc.grantsFor(perm)) {
    if (g.scopeType === "GROUP") return true;
    if (targetCompany === "GROUP" || targetCompany === null || !g.scope) continue;
    if (g.scopeType === "COMPANY") {
      if (g.scope === targetCompany) return true;
      continue;
    }
    if (g.scopeType === "DEPARTMENT" || g.scopeType === "TEAM") {
      if ((scopeType === "DEPARTMENT" || scopeType === "TEAM") && scope && (await acc.isWithin(scope, g.scope, now))) return true;
      if (targetEmployee && (await acc.employeeInUnitNow(targetEmployee, g.scope))) return true;
    }
  }
  return false;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const startOfDubaiDay = (s: string) => new Date(`${s}T00:00:00+04:00`);

export interface GrantInput {
  principal: string; role: string; scopeType: string; scope?: string | null;
  validFrom?: string | null; validTo?: string | null; historyAccess?: string; historyApprovalRef?: string; reason: string;
}

export async function createGrant(acc: Access, input: GrantInput) {
  if (!mongoose.isValidObjectId(input.principal)) throw httpError("Pick a person", 422);
  const person = await AdminUser.findById(input.principal).select("email name status role").lean();
  if (!person || person.status !== "active") throw httpError("That person isn't an active Root user", 422);
  if (String(person._id) === acc.principal.adminId) {
    await denied(acc, "grant.self", { role: input.role });
    throw httpError("You can't grant yourself access. Another security administrator must.", 403);
  }
  if (!mongoose.isValidObjectId(input.role)) throw httpError("Pick a role", 422);
  const role = await DpmsRole.findOne({ _id: input.role, tenant: tenant(), status: "active" }).lean();
  if (!role) throw httpError("That role doesn't exist or is archived", 422);
  if (!(SCOPE_TYPES as readonly string[]).includes(input.scopeType)) throw httpError("Pick a scope", 422);
  const scopeType = input.scopeType as ScopeType;
  if (!role.scopes.includes(scopeType)) throw httpError(`${role.name} can't be granted at ${scopeType.toLowerCase()} scope`, 422);

  // The scope, checked against what DPMS actually holds.
  let scope: string | null = null;
  let scopeName = "Their own record";
  const identity = await resolveIdentity({ adminId: String(person._id), email: person.email, role: person.role });
  if (scopeType === "SELF") {
    if (!identity.employee) throw httpError(`${person.email} isn't linked to an HRMS employee (${identity.identityNote}), so a self-scoped role would grant nothing`, 422);
  } else if (scopeType === "GROUP") {
    scope = String((await DpmsOrgUnit.findOne({ tenant: tenant(), type: "GROUP" }).select("_id").lean())?._id ?? "");
    if (!scope) throw httpError("DPMS has no Group yet", 409);
    scopeName = "The whole group";
  } else {
    if (!input.scope || !mongoose.isValidObjectId(input.scope)) throw httpError("Pick what the grant covers", 422);
    scope = input.scope;
    if (scopeType === "EMPLOYEE") {
      const emp = await DpmsEmployee.findOne({ _id: scope, tenant: tenant() }).select("name").lean();
      if (!emp) throw httpError("No such employee", 422);
      scopeName = emp.name;
    } else {
      const u = await DpmsOrgUnit.findOne({ _id: scope, tenant: tenant() }).lean();
      const want = { COMPANY: ["COMPANY"], DEPARTMENT: ["DEPARTMENT", "SUBDEPARTMENT"], TEAM: ["TEAM"] }[scopeType as "COMPANY" | "DEPARTMENT" | "TEAM"];
      if (!u || !want.includes(u.type)) throw httpError(`That isn't a ${scopeType.toLowerCase()}`, 422);
      scopeName = u.name;
      if (u.type === "TEAM" && u.sourceSystem === "hrms-team" && !derivedTeamsAllowed()) {
        throw httpError("This team's id is derived from its HRMS name and not yet verified as stable (DEP-02), so it can't be used for access. Grant at department scope instead.", 422);
      }
    }
  }

  const historyAccess = input.historyAccess ?? "IN_SCOPE_PERIODS";
  if (!(HISTORY_ACCESS as readonly string[]).includes(historyAccess)) throw httpError("History access is IN_SCOPE_PERIODS or FULL_HISTORY", 422);
  if (historyAccess === "FULL_HISTORY" && String(input.historyApprovalRef ?? "").trim().length < 5) {
    throw httpError("Say why full-history access is needed (at least 5 characters). A second security administrator must then approve it.", 422);
  }
  const reason = String(input.reason ?? "").trim();
  if (reason.length < 5) throw httpError("Say why this access is being granted (at least 5 characters)", 422);
  if (input.validFrom && !DAY.test(input.validFrom)) throw httpError("validFrom is YYYY-MM-DD", 422);
  if (input.validTo && !DAY.test(input.validTo)) throw httpError("validTo is YYYY-MM-DD", 422);
  const validFrom = input.validFrom ? startOfDubaiDay(input.validFrom) : new Date();
  const validTo = input.validTo ? startOfDubaiDay(input.validTo) : null;
  if (validTo && validTo <= validFrom) throw httpError("The end date must be after the start", 422);

  // The granter's own reach: security.manage over the target, and every one of the role's permissions there too.
  const targetCompany = await scopeCompany(scopeType, scope, identity.employee?.id ?? null, acc);
  const targetEmployee = scopeType === "EMPLOYEE" ? scope : scopeType === "SELF" ? identity.employee?.id ?? null : null;
  if (!(await reaches(acc, "security.manage", targetCompany, scopeType, scope, targetEmployee))) {
    await denied(acc, "grant.outside_scope", { principal: person.email, role: role.key, scopeType, scope });
    throw httpError("You can only grant access inside the scope you manage", 403);
  }
  const missing: string[] = [];
  for (const p of role.permissions) {
    if (!permissionDef(p)?.scopes.includes(scopeType)) continue;
    if (!(await reaches(acc, p, targetCompany, scopeType, scope, targetEmployee))) missing.push(p);
  }
  if (missing.length) {
    await denied(acc, "grant.escalation", { principal: person.email, role: role.key, missing: missing.join(", ") });
    throw httpError(`You can't grant permissions you don't hold there yourself: ${missing.join(", ")}`, 403);
  }

  // Overlapping the same role over the same scope is one grant too many.
  const overlap = await DpmsGrant.findOne({
    tenant: tenant(), principal: person._id, role: role._id, scopeType, scope: scope ? oid(scope) : null, revokedAt: null,
    $and: [{ $or: [{ validTo: null }, { validTo: { $gt: validFrom } }] }, ...(validTo ? [{ validFrom: { $lt: validTo } }] : [])],
  }).lean();
  if (overlap) throw httpError(`${person.email} already holds ${role.name} over that scope for those dates`, 409);

  try {
    const g = await DpmsGrant.create({
      tenant: tenant(), principal: person._id, principalEmail: person.email, role: role._id, roleKey: role.key,
      scopeType, scope: scope ? oid(scope) : null, validFrom, validTo, historyAccess,
      historyApprovalRef: String(input.historyApprovalRef ?? "").trim(), reason,
      grantedBy: oid(acc.principal.adminId), grantedByEmail: acc.principal.email,
    });
    await audit(acc, "grant.created", "grant", String(g._id), null, {
      principal: person.email, role: role.name, scopeType, scope: scopeName, scopeId: scope, validFrom: validFrom.toISOString(), validTo: validTo?.toISOString() ?? null,
      historyAccess: historyAccess === "FULL_HISTORY" ? "FULL_HISTORY (waiting for a second administrator's approval)" : historyAccess,
    }, reason);
    return g.toObject();
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("That grant was just made by somebody else", 409);
    throw e;
  }
}

export async function revokeGrant(acc: Access, id: string, reason: string) {
  if (!mongoose.isValidObjectId(id)) throw httpError("Grant not found", 404);
  const g = await DpmsGrant.findOne({ _id: id, tenant: tenant() }).lean();
  if (!g) throw httpError("Grant not found", 404);
  if (g.revokedAt) throw httpError("Already revoked", 409);
  if (String(reason ?? "").trim().length < 5) throw httpError("Say why the access is being revoked (at least 5 characters)", 422);
  const principalEmployee = (await resolveIdentity({ adminId: String(g.principal), email: g.principalEmail, role: "" })).employee?.id ?? null;
  const targetCompany = await scopeCompany(g.scopeType, g.scope ? String(g.scope) : null, principalEmployee, acc);
  const targetEmployee = g.scopeType === "EMPLOYEE" ? String(g.scope) : g.scopeType === "SELF" ? principalEmployee : null;
  if (!(await reaches(acc, "security.manage", targetCompany, g.scopeType, g.scope ? String(g.scope) : null, targetEmployee))) {
    await denied(acc, "revoke.outside_scope", { grant: id });
    throw httpError("You can only revoke access inside the scope you manage", 403);
  }
  // Any security-admin grant over the group, temporary or not, can only go while a lasting one remains.
  const role = await DpmsRole.findById(g.role).select("permissions scopes status").lean();
  const securityGrant = g.scopeType === "GROUP" && !!role && isSecurityRole(role);
  if (securityGrant && (await groupSecurityAdmins({ withoutGrant: id })).size === 0) {
    await denied(acc, "revoke.last_admin", { grant: id });
    throw httpError(LAST_ADMIN, 409);
  }
  // Conditional on still being active, so two people revoking at once can't both succeed.
  const now = new Date();
  const res = await DpmsGrant.updateOne({ _id: g._id, revokedAt: null }, {
    $set: { revokedAt: now, revokedBy: oid(acc.principal.adminId), revokedByEmail: acc.principal.email, revokeReason: String(reason).trim() },
  });
  if (!res.modifiedCount) throw httpError("Already revoked", 409);
  // Two last admins revoked at the same moment: both see one left before, none after. Undo and refuse.
  if (securityGrant && (await groupSecurityAdmins()).size === 0) {
    await DpmsGrant.updateOne({ _id: g._id, revokedAt: now }, { $set: { revokedAt: null, revokedBy: null, revokedByEmail: "", revokeReason: "" } });
    await denied(acc, "revoke.last_admin_race", { grant: id });
    throw httpError(LAST_ADMIN, 409);
  }
  await audit(acc, "grant.revoked", "grant", id, { status: "active" }, { status: "revoked", principal: g.principalEmail, role: g.roleKey }, String(reason).trim());
  return { revoked: id };
}

/**
 * Approves a grant's full-history access (Task 03 review, A4). Independent: never by whoever made the grant, nor by
 * the person it is for; the approver must manage security over the grant's scope. Until this, the grant shows only
 * in-scope periods.
 */
export async function approveHistory(acc: Access, id: string, note: string) {
  if (!mongoose.isValidObjectId(id)) throw httpError("Grant not found", 404);
  const g = await DpmsGrant.findOne({ _id: id, tenant: tenant() }).lean();
  if (!g) throw httpError("Grant not found", 404);
  if (g.revokedAt) throw httpError("This grant is revoked", 409);
  if (g.historyAccess !== "FULL_HISTORY") throw httpError("This grant doesn't ask for full-history access", 409);
  if (g.historyApprovedAt) throw httpError("Already approved", 409);
  if (String(note ?? "").trim().length < 5) throw httpError("Record the approval: who decided, and on what basis (at least 5 characters)", 422);
  const me = acc.principal.adminId;
  if (String(g.grantedBy) === me || String(g.principal) === me) {
    await denied(acc, "history.self_approval", { grant: id });
    throw httpError("Full-history access must be approved by somebody other than whoever granted it and whoever receives it", 403);
  }
  const principalEmployee = (await resolveIdentity({ adminId: String(g.principal), email: g.principalEmail, role: "" })).employee?.id ?? null;
  const targetCompany = await scopeCompany(g.scopeType, g.scope ? String(g.scope) : null, principalEmployee, acc);
  const targetEmployee = g.scopeType === "EMPLOYEE" ? String(g.scope) : g.scopeType === "SELF" ? principalEmployee : null;
  if (!(await reaches(acc, "security.manage", targetCompany, g.scopeType, g.scope ? String(g.scope) : null, targetEmployee))) {
    await denied(acc, "history.outside_scope", { grant: id });
    throw httpError("You can only approve access inside the scope you manage", 403);
  }
  const res = await DpmsGrant.updateOne({ _id: g._id, revokedAt: null, historyApprovedAt: null }, {
    $set: { historyApprovedAt: new Date(), historyApprovedBy: oid(me), historyApprovedByEmail: acc.principal.email, historyApprovalNote: String(note).trim() },
  });
  if (!res.modifiedCount) throw httpError("Already approved or revoked", 409);
  await audit(acc, "grant.history_approved", "grant", id, { historyAccess: "FULL_HISTORY (waiting)" }, { historyAccess: "FULL_HISTORY (approved)", principal: g.principalEmail, role: g.roleKey }, String(note).trim());
  return { approved: id };
}

/* ── Reading access ───────────────────────────────────────────────────────── */

export type GrantStatus = "active" | "scheduled" | "expired" | "revoked";
export const grantStatus = (g: Pick<IDpmsGrant, "revokedAt" | "validFrom" | "validTo">, at = new Date()): GrantStatus =>
  g.revokedAt ? "revoked" : g.validFrom > at ? "scheduled" : g.validTo && g.validTo <= at ? "expired" : "active";

/** Every grant (or one person's), with its status and readable scope. */
export async function listGrants(opts: { principal?: string | null } = {}) {
  const filter: Record<string, unknown> = { tenant: tenant() };
  if (opts.principal) {
    if (!mongoose.isValidObjectId(opts.principal)) throw httpError("Unknown person", 400);
    filter.principal = oid(opts.principal);
  }
  const grants = await DpmsGrant.find(filter).sort({ createdAt: -1 }).limit(1000).lean();
  const roles = new Map((await DpmsRole.find({ tenant: tenant() }).select("name key status").lean()).map((r) => [String(r._id), r]));
  const unitIds = grants.filter((g) => g.scope && g.scopeType !== "EMPLOYEE").map((g) => g.scope!);
  const empIds = grants.filter((g) => g.scope && g.scopeType === "EMPLOYEE").map((g) => g.scope!);
  const names = new Map<string, string>([
    ...(await DpmsOrgUnit.find({ _id: { $in: unitIds } }).select("name sourceSystem").lean()).map((u) => [String(u._id), u.name] as [string, string]),
    ...(await DpmsEmployee.find({ _id: { $in: empIds } }).select("name").lean()).map((e) => [String(e._id), e.name] as [string, string]),
  ]);
  return grants.map((g) => ({
    ...g,
    roleName: roles.get(String(g.role))?.name ?? g.roleKey,
    roleArchived: roles.get(String(g.role))?.status === "archived",
    scopeName: g.scopeType === "SELF" ? "Their own record" : g.scope ? names.get(String(g.scope)) ?? "(unknown)" : "—",
    status: grantStatus(g),
  }));
}

/** Root users DPMS can grant to, each with the HRMS employee their work email matches. */
export async function listPrincipals(q = "") {
  const filter: Record<string, unknown> = { status: "active" };
  if (q.trim()) filter.$or = [{ name: { $regex: q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }, { email: { $regex: q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }];
  const users = await AdminUser.find(filter).select("name email role").sort({ name: 1 }).limit(200).lean();
  return Promise.all(users.map(async (u) => {
    const id = await resolveIdentity({ adminId: String(u._id), email: u.email, role: u.role });
    return { id: String(u._id), name: u.name, email: u.email, rootRole: u.role, employee: id.employee, suggested: id.suggested, linkId: id.linkId, identityNote: id.identityNote };
  }));
}

/* ── Identity links (Task 03 review, A1) ──────────────────────────────────── */

/**
 * Verifies that a Root user is a given HRMS employee. Group-wide security administrators only, and never for
 * themselves. Linked by the two records' ids; the Root email is kept so a later change of it suspends the link.
 */
export async function verifyIdentityLink(acc: Access, input: { principal: string; employee: string; reason: string }) {
  if (!acc.hasGroup("security.manage")) {
    await denied(acc, "identity.without_group_scope", { principal: input.principal });
    throw httpError("Identity links are verified by security administrators over the whole group", 403);
  }
  if (!mongoose.isValidObjectId(input.principal) || !mongoose.isValidObjectId(input.employee)) throw httpError("Pick a Root user and an employee", 422);
  if (input.principal === acc.principal.adminId) {
    await denied(acc, "identity.self_verify", { employee: input.employee });
    throw httpError("Nobody verifies their own identity link. Another security administrator must.", 403);
  }
  const reason = String(input.reason ?? "").trim();
  if (reason.length < 5) throw httpError("Say how the identity was checked (at least 5 characters)", 422);
  const person = await AdminUser.findById(input.principal).select("email status").lean();
  if (!person || person.status !== "active") throw httpError("That Root user doesn't exist or isn't active", 422);
  const emp = await DpmsEmployee.findOne({ _id: input.employee, tenant: tenant() }).select("sourceId name email missingSince").lean();
  if (!emp || emp.missingSince) throw httpError("That employee isn't in DPMS", 422);
  if (await DpmsIdentityLink.exists({ tenant: tenant(), adminUser: person._id, removedAt: null })) throw httpError("This Root user already has an identity link. Remove it first.", 409);
  if (await DpmsIdentityLink.exists({ tenant: tenant(), employee: emp._id, removedAt: null })) throw httpError("This employee is already linked to another Root user. Remove that link first.", 409);
  try {
    const l = await DpmsIdentityLink.create({
      tenant: tenant(), adminUser: person._id, employee: emp._id, hrmsId: emp.sourceId,
      rootEmailAtVerification: person.email, hrmsEmailAtVerification: emp.email ?? "",
      verifiedBy: oid(acc.principal.adminId), verifiedByEmail: acc.principal.email, reason,
    });
    await audit(acc, "identity.verified", "security", String(l._id), null, { person: person.email, employee: `${emp.name} (HRMS ${emp.sourceId})` }, reason);
    return l.toObject();
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("That link was just made by somebody else", 409);
    throw e;
  }
}

export async function removeIdentityLink(acc: Access, id: string, reason: string) {
  if (!acc.hasGroup("security.manage")) throw httpError("Identity links are managed by security administrators over the whole group", 403);
  if (!mongoose.isValidObjectId(id)) throw httpError("Link not found", 404);
  if (String(reason ?? "").trim().length < 5) throw httpError("Say why the link is being removed (at least 5 characters)", 422);
  const l = await DpmsIdentityLink.findOne({ _id: id, tenant: tenant() }).lean();
  if (!l) throw httpError("Link not found", 404);
  const res = await DpmsIdentityLink.collection.updateOne({ _id: l._id, removedAt: null }, {
    $set: { removedAt: new Date(), removedBy: oid(acc.principal.adminId), removedByEmail: acc.principal.email, removeReason: String(reason).trim() },
  });
  if (!res.modifiedCount) throw httpError("Already removed", 409);
  await audit(acc, "identity.removed", "security", id, { status: "verified" }, { status: "removed", employee: `HRMS ${l.hrmsId}` }, String(reason).trim());
  return { removed: id };
}

export async function listIdentityLinks() {
  const links = await DpmsIdentityLink.find({ tenant: tenant() }).sort({ createdAt: -1 }).lean();
  const users = new Map((await AdminUser.find({ _id: { $in: links.map((l) => l.adminUser) } }).select("email name").lean()).map((u) => [String(u._id), u]));
  const emps = new Map((await DpmsEmployee.find({ _id: { $in: links.map((l) => l.employee) } }).select("name sourceId").lean()).map((e) => [String(e._id), e]));
  return links.map((l) => {
    const u = users.get(String(l.adminUser));
    const holds = !l.removedAt && !!u && u.email === l.rootEmailAtVerification;
    return {
      ...l,
      personEmail: u?.email ?? "(deleted Root user)",
      employeeName: emps.get(String(l.employee))?.name ?? "(not in DPMS)",
      status: l.removedAt ? "removed" : holds ? "verified" : "suspended",
    };
  });
}

/* ── The authorization mode (Task 03 review, A6) ──────────────────────────── */

/** Records the mode DPMS must run in. Only the dpms:set-authz-mode script calls this; it is audited. */
export async function setAuthzMode(mode: "root_only" | "grants", by: string, reason: string) {
  if (mode !== "root_only" && mode !== "grants") throw httpError("The mode is root_only or grants", 422);
  if (String(reason ?? "").trim().length < 10) throw httpError("Say who approved the change, and when (at least 10 characters)", 422);
  if (mode === "grants" && (await groupSecurityAdmins()).size === 0) {
    throw httpError("Grants mode needs at least one lasting DPMS security administrator first (dpms:bootstrap-admin)", 409);
  }
  const before = (await DpmsSystemState.findOne({ tenant: tenant() }).lean())?.authzMode ?? "root_only (never set)";
  await DpmsSystemState.updateOne({ tenant: tenant() }, { $set: { authzMode: mode, changedAt: new Date(), changedByEmail: by, reason: String(reason).trim() } }, { upsert: true });
  await DpmsAudit.create({
    tenant: tenant(), actor: null, actorLabel: by, action: "security.mode_changed", entityType: "security", entityId: "",
    before: { authzMode: before }, after: { authzMode: mode }, reason: String(reason).trim(), correlationId: "", at: new Date(),
  });
  return { mode, before };
}

/**
 * Whether a security admin may see a grant over this scope: group-wide security sees every grant; a company's security
 * admin sees grants over their companies' units and people only. Self and group grants aren't any one company's.
 */
export async function grantVisibleTo(acc: Access, scopeType: ScopeType, scope: string | null): Promise<boolean> {
  if (acc.bypass || acc.hasGroup("security.manage")) return true;
  const companies = acc.grantsFor("security.manage").filter((g) => g.scopeType === "COMPANY").map((g) => g.scope);
  if (scopeType === "GROUP" || scopeType === "SELF" || !scope) return false;
  const c = scopeType === "EMPLOYEE" ? await acc.employeeCompanyNow(scope) : await acc.companyOf(scope, new Date());
  return !!c && companies.includes(c);
}

/** The company security admins' view of a target: inside one of their companies, or "not found". */
async function targetVisibleTo(acc: Access, target: { employee?: string; unit?: string }): Promise<boolean> {
  if (acc.bypass || acc.hasGroup("security.manage")) return true;
  if (target.employee) return grantVisibleTo(acc, "EMPLOYEE", target.employee);
  if (target.unit) return grantVisibleTo(acc, "COMPANY", target.unit).then((ok) => ok || grantVisibleTo(acc, "DEPARTMENT", target.unit!));
  return true;
}

/** What a person can do in DPMS right now, grant by grant; and, if a target is given, whether they can reach it. */
export async function effectiveAccess(caller: Access, principalId: string, target?: { permission: string; employee?: string; unit?: string; date?: Date }) {
  if (!mongoose.isValidObjectId(principalId)) throw httpError("Unknown person", 400);
  const person = await AdminUser.findById(principalId).select("email name role status").lean();
  if (!person) throw httpError("Unknown person", 404);
  const { Access: AccessClass, resolveIdentity: ri } = await import("./engine.js");
  const principal = await ri({ adminId: String(person._id), email: person.email, role: person.role });
  // A company's security admin previews only what lies in their companies: other companies' grants aren't theirs to see.
  if (target && !(await targetVisibleTo(caller, target))) throw httpError("Not found", 404);
  const all: EffectiveGrant[] = await activeGrants(String(person._id));
  const grants: EffectiveGrant[] = [];
  for (const g of all) if (await grantVisibleTo(caller, g.scopeType, g.scope)) grants.push(g);
  const theirs = new AccessClass(principal, grants, false, caller.mode);
  const byPermission = new Map<string, { scopeType: ScopeType; scope: string | null; role: string }[]>();
  for (const g of grants) for (const p of g.permissions) byPermission.set(p, [...(byPermission.get(p) ?? []), { scopeType: g.scopeType, scope: g.scope, role: g.roleName }]);
  let decision = null;
  if (target?.permission) {
    const at = target.date ?? new Date();
    decision = target.employee
      ? await theirs.employeeAt(target.permission, target.employee, at)
      : target.unit ? await theirs.unitAt(target.permission, target.unit, at) : { allowed: theirs.has(target.permission), via: null, reason: "Holds it at some scope" };
  }
  return {
    person: { id: String(person._id), name: person.name, email: person.email, rootRole: person.role, status: person.status },
    identity: principal,
    mode: caller.mode,
    note: person.role === "root_admin" && caller.mode === "root_only" ? "In root_only mode this root admin passes every DPMS check; the grants below are what applies once grants mode is on." : null,
    grants,
    permissions: Object.fromEntries(byPermission),
    decision,
  };
}

