import mongoose, { Schema, type Types } from "mongoose";
import { SCOPE_TYPES, type ScopeType } from "../../services/dpms/authz/permissions.js";

/**
 * DPMS roles and scoped access grants (Task 03, 2026-12-17).
 *
 * A role is a named set of permissions and the scopes it may be granted at. A grant gives one Root user one role
 * over one scope (themselves, one employee, a team, a department, a company or the whole group) for a dated
 * period. Nothing here is a password store: people are Root users, signed in through Root.
 *
 * Grants are never edited or deleted. Revoking one closes it, with who, when and why; a change is a revocation
 * and a new grant. Every grant, revocation and role change is in the DPMS audit trail.
 */

export interface IDpmsRole {
  _id: Types.ObjectId;
  tenant: string;
  /** Stable identifier, such as "department_hod". */
  key: string;
  name: string;
  description: string;
  permissions: string[];
  /** The scopes this role may be granted at. */
  scopes: ScopeType[];
  /** Seeded from a starting template (still editable). */
  template: boolean;
  status: "active" | "archived";
  /** Optimistic concurrency: an edit names the revision it was made on. */
  revision: number;
  createdByEmail: string;
  updatedByEmail: string;
  createdAt: Date;
  updatedAt: Date;
}

const roleSchema = new Schema<IDpmsRole>(
  {
    tenant: { type: String, required: true },
    key: { type: String, required: true, trim: true, maxlength: 60, match: /^[a-z][a-z0-9_]*$/ },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, trim: true, maxlength: 300, default: "" },
    permissions: { type: [String], default: [] },
    scopes: { type: [{ type: String, enum: SCOPE_TYPES }], default: [] },
    template: { type: Boolean, default: false },
    status: { type: String, enum: ["active", "archived"], default: "active" },
    revision: { type: Number, default: 1 },
    createdByEmail: { type: String, default: "" },
    updatedByEmail: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false, collection: "dpms_roles" }
);
roleSchema.index({ tenant: 1, key: 1 }, { unique: true });
roleSchema.index({ tenant: 1, name: 1 }, { unique: true, partialFilterExpression: { status: "active" }, name: "one_active_name" });
for (const op of ["updateMany", "replaceOne", "deleteOne", "deleteMany", "findOneAndDelete"] as const) {
  roleSchema.pre(op, function (next) {
    next(Object.assign(new Error("Roles are changed through the role service, which audits them; they are archived, not deleted."), { statusCode: 409 }));
  });
}

export const DpmsRole = mongoose.model<IDpmsRole>("DpmsRole", roleSchema);

export const HISTORY_ACCESS = ["IN_SCOPE_PERIODS", "FULL_HISTORY"] as const;
export type HistoryAccess = (typeof HISTORY_ACCESS)[number];

export interface IDpmsGrant {
  _id: Types.ObjectId;
  tenant: string;
  /** The Root user (AdminUser) the grant is for. */
  principal: Types.ObjectId;
  principalEmail: string;
  role: Types.ObjectId;
  /** The role's key when granted, so history reads even if the role is later renamed or archived. */
  roleKey: string;
  scopeType: ScopeType;
  /** The unit (team, department, company, group) or the employee; null for SELF. */
  scope: Types.ObjectId | null;
  /** Half-open [validFrom, validTo). */
  validFrom: Date;
  validTo: Date | null;
  /**
   * What the grant shows of somebody's past. IN_SCOPE_PERIODS: only the periods in which the person was inside
   * the grant's scope. FULL_HISTORY: all of a person's history once they are in scope — only after a second security
   * administrator, neither the granter nor the grantee, approves it. Until then the grant shows in-scope periods only.
   */
  historyAccess: HistoryAccess;
  historyApprovalRef: string;
  historyApprovedAt: Date | null;
  historyApprovedBy: Types.ObjectId | null;
  historyApprovedByEmail: string;
  historyApprovalNote: string;
  reason: string;
  grantedBy: Types.ObjectId | null;
  grantedByEmail: string;
  revokedAt: Date | null;
  revokedBy: Types.ObjectId | null;
  revokedByEmail: string;
  revokeReason: string;
  createdAt: Date;
}

const grantSchema = new Schema<IDpmsGrant>(
  {
    tenant: { type: String, required: true },
    principal: { type: Schema.Types.ObjectId, ref: "AdminUser", required: true },
    principalEmail: { type: String, required: true, lowercase: true, trim: true },
    role: { type: Schema.Types.ObjectId, ref: "DpmsRole", required: true },
    roleKey: { type: String, required: true },
    scopeType: { type: String, enum: SCOPE_TYPES, required: true },
    scope: { type: Schema.Types.ObjectId, default: null },
    validFrom: { type: Date, required: true },
    validTo: { type: Date, default: null },
    historyAccess: { type: String, enum: HISTORY_ACCESS, default: "IN_SCOPE_PERIODS" },
    historyApprovalRef: { type: String, trim: true, maxlength: 300, default: "" },
    historyApprovedAt: { type: Date, default: null },
    historyApprovedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    historyApprovedByEmail: { type: String, default: "" },
    historyApprovalNote: { type: String, trim: true, maxlength: 300, default: "" },
    reason: { type: String, trim: true, maxlength: 500, required: true },
    grantedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    grantedByEmail: { type: String, default: "" },
    revokedAt: { type: Date, default: null },
    revokedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    revokedByEmail: { type: String, default: "" },
    revokeReason: { type: String, trim: true, maxlength: 500, default: "" },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: "dpms_grants" }
);
grantSchema.index({ tenant: 1, principal: 1, revokedAt: 1 });
grantSchema.index({ tenant: 1, role: 1, revokedAt: 1 });
grantSchema.index({ tenant: 1, scopeType: 1, scope: 1 });
// The same role over the same scope from the same moment twice, even in a race, fails here.
grantSchema.index(
  { tenant: 1, principal: 1, role: 1, scopeType: 1, scope: 1, validFrom: 1 },
  { unique: true, partialFilterExpression: { revokedAt: null }, name: "one_grant_per_start" }
);

/** A grant's terms never change: only revoking it, or approving its full-history access, may touch it. */
const REVOKE_FIELDS = new Set([
  "revokedAt", "revokedBy", "revokedByEmail", "revokeReason",
  "historyApprovedAt", "historyApprovedBy", "historyApprovedByEmail", "historyApprovalNote",
]);
grantSchema.pre("save", async function (next) {
  if (this.isNew) return next();
  const changed = this.modifiedPaths().filter((p) => !REVOKE_FIELDS.has(p));
  if (changed.length) return next(Object.assign(new Error("A grant can't be changed. Revoke it and grant again."), { statusCode: 409 }));
  const stored = await (this.constructor as mongoose.Model<IDpmsGrant>).findById(this._id).select("revokedAt").lean();
  if (stored?.revokedAt) return next(Object.assign(new Error("This grant is already revoked."), { statusCode: 409 }));
  next();
});
for (const op of ["updateMany", "replaceOne", "deleteOne", "deleteMany", "findOneAndDelete"] as const) {
  grantSchema.pre(op, function (next) {
    next(Object.assign(new Error("Grants are revoked through the access service, never deleted."), { statusCode: 409 }));
  });
}

export const DpmsGrant = mongoose.model<IDpmsGrant>("DpmsGrant", grantSchema);

/* ── Identity links (Task 03 review, A1) ──────────────────────────────────── */

/**
 * A verified link between a Root user and the HRMS employee they are. Keyed by both records' ids, never by email:
 * an email that changes or is reused can't carry the link (or the employee's self-access) to somebody else.
 *
 * A security administrator who isn't the person themselves verifies it. Email matching only suggests a link. The
 * Root email at verification is kept: if the Root account's email changes later, the link stops counting until it is
 * verified again. Links are removed, not deleted, and never edited.
 */
export interface IDpmsIdentityLink {
  _id: Types.ObjectId;
  tenant: string;
  adminUser: Types.ObjectId;
  employee: Types.ObjectId;
  /** The employee's stable HRMS id, kept for reading history. */
  hrmsId: string;
  rootEmailAtVerification: string;
  hrmsEmailAtVerification: string;
  verifiedBy: Types.ObjectId | null;
  verifiedByEmail: string;
  reason: string;
  removedAt: Date | null;
  removedBy: Types.ObjectId | null;
  removedByEmail: string;
  removeReason: string;
  createdAt: Date;
}

const identityLinkSchema = new Schema<IDpmsIdentityLink>(
  {
    tenant: { type: String, required: true },
    adminUser: { type: Schema.Types.ObjectId, ref: "AdminUser", required: true },
    employee: { type: Schema.Types.ObjectId, ref: "DpmsEmployee", required: true },
    hrmsId: { type: String, required: true },
    rootEmailAtVerification: { type: String, required: true, lowercase: true, trim: true },
    hrmsEmailAtVerification: { type: String, default: "", lowercase: true, trim: true },
    verifiedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    verifiedByEmail: { type: String, default: "" },
    reason: { type: String, trim: true, maxlength: 500, required: true },
    removedAt: { type: Date, default: null },
    removedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    removedByEmail: { type: String, default: "" },
    removeReason: { type: String, trim: true, maxlength: 500, default: "" },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: "dpms_identity_links" }
);
// One live link per Root user and one per employee, even in a race.
identityLinkSchema.index({ tenant: 1, adminUser: 1 }, { unique: true, partialFilterExpression: { removedAt: null }, name: "one_link_per_user" });
identityLinkSchema.index({ tenant: 1, employee: 1 }, { unique: true, partialFilterExpression: { removedAt: null }, name: "one_link_per_employee" });
identityLinkSchema.pre("save", function (next) {
  if (this.isNew) return next();
  next(Object.assign(new Error("An identity link can't be changed. Remove it and verify a new one."), { statusCode: 409 }));
});
for (const op of ["updateMany", "replaceOne", "deleteOne", "deleteMany", "findOneAndDelete", "findOneAndUpdate"] as const) {
  identityLinkSchema.pre(op, function (next) {
    next(Object.assign(new Error("Identity links are removed through the access service, never deleted or rewritten."), { statusCode: 409 }));
  });
}

export const DpmsIdentityLink = mongoose.model<IDpmsIdentityLink>("DpmsIdentityLink", identityLinkSchema);

/* ── The authorization mode, recorded (Task 03 review, A6) ────────────────── */

/**
 * Which authorization mode DPMS is in, as last set deliberately by `dpms:set-authz-mode`. The server's
 * DPMS_AUTHZ_MODE must agree with it; if it doesn't, or names no mode, DPMS refuses every request rather than fall
 * back to another mode. One record per tenant; each change is audited.
 */
export interface IDpmsSystemState {
  _id: Types.ObjectId;
  tenant: string;
  authzMode: "root_only" | "grants";
  changedAt: Date;
  changedByEmail: string;
  reason: string;
}

const systemStateSchema = new Schema<IDpmsSystemState>(
  {
    tenant: { type: String, required: true },
    authzMode: { type: String, enum: ["root_only", "grants"], required: true },
    changedAt: { type: Date, required: true },
    changedByEmail: { type: String, required: true },
    reason: { type: String, trim: true, maxlength: 500, required: true },
  },
  { versionKey: false, collection: "dpms_system_state" }
);
systemStateSchema.index({ tenant: 1 }, { unique: true });
for (const op of ["deleteOne", "deleteMany", "findOneAndDelete"] as const) {
  systemStateSchema.pre(op, function (next) {
    next(Object.assign(new Error("The recorded authorization mode is changed with dpms:set-authz-mode, never deleted."), { statusCode: 409 }));
  });
}

export const DpmsSystemState = mongoose.model<IDpmsSystemState>("DpmsSystemState", systemStateSchema);
