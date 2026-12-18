/**
 * Gives one person the first DPMS Super Admin grant (Task 03, 2026-12-17).
 *
 *   cd backend && bun src/scripts/dpms-grant-bootstrap.ts person@company.com "Approved by management on …"
 *
 * Nobody may grant themselves access through the API, so the very first security administrator is made here, on
 * the server, by somebody with server access. It refuses once any active DPMS security administrator over the
 * group exists: from then on, access is granted in the Permissions screen by another administrator.
 */
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { AdminUser } from "../models/AdminUser.js";
import { DpmsOrgUnit } from "../models/dpms/orgModels.js";
import { DpmsRole, DpmsGrant } from "../models/dpms/accessModels.js";
import { DpmsAudit } from "../models/dpms/syncModels.js";
import { seedRoleTemplates } from "../services/dpms/authz/admin.js";

const [email, ...reasonParts] = process.argv.slice(2);
const reason = reasonParts.join(" ").trim();
if (!email || reason.length < 10) {
  console.error('Usage: bun src/scripts/dpms-grant-bootstrap.ts <root-user-email> "<who approved this, and when>"');
  process.exit(1);
}

await mongoose.connect(env.MONGODB_URI);
const tenant = env.DPMS_TENANT;
await seedRoleTemplates();
const user = await AdminUser.findOne({ email: email.trim().toLowerCase(), status: "active" }).lean();
if (!user) { console.error("No active Root user has that email."); process.exit(1); }
const group = await DpmsOrgUnit.findOne({ tenant, type: "GROUP" }).lean();
if (!group) { console.error("DPMS has no Group yet: run the DPMS migration first."); process.exit(1); }
const role = await DpmsRole.findOne({ tenant, key: "dpms_super_admin", status: "active" }).lean();
if (!role) { console.error("The DPMS Super Admin role is missing or archived."); process.exit(1); }

const now = new Date();
const live = await DpmsGrant.find({ tenant, revokedAt: null, scopeType: "GROUP", validFrom: { $lte: now }, $or: [{ validTo: null }, { validTo: { $gt: now } }] }).lean();
const adminRoles = new Set((await DpmsRole.find({ tenant, status: "active", permissions: "security.manage", scopes: "GROUP" }).select("_id").lean()).map((r) => String(r._id)));
if (live.some((g) => adminRoles.has(String(g.role)))) {
  console.error("A DPMS security administrator already exists. Grant access in DPMS → Permissions instead.");
  process.exit(1);
}

const g = await DpmsGrant.create({
  tenant, principal: user._id, principalEmail: user.email, role: role._id, roleKey: role.key,
  scopeType: "GROUP", scope: group._id, validFrom: now, validTo: null, historyAccess: "IN_SCOPE_PERIODS",
  reason, grantedBy: null, grantedByEmail: "bootstrap script",
});
await DpmsAudit.create({
  tenant, actor: null, actorLabel: "bootstrap script", action: "grant.created", entityType: "grant", entityId: String(g._id),
  before: null, after: { principal: user.email, role: role.name, scopeType: "GROUP", bootstrap: true }, reason, correlationId: "", at: now,
});
console.log(`Granted DPMS Super Admin over the group to ${user.email}. Recorded in the DPMS audit trail.`);
await mongoose.disconnect();
