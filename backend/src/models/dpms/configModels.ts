import mongoose, { Schema, type Types } from "mongoose";
import { SCOPE_TYPES, type PolicyConfig, type PolicyOverride, type ScopeType } from "../../services/dpms/policy/types.js";

/**
 * DPMS configuration (Task 001, 2026-12-17): what gets assessed, the settings
 * and grade bands in force on a given day, and who may do what where.
 */

export const SUBJECT_LEVELS = ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"] as const;
export type SubjectLevel = (typeof SUBJECT_LEVELS)[number];

/**
 * Something that can be assessed. One per org unit or employee, made by the
 * sync, so no level is hardcoded to particular companies or departments.
 */
export interface IDpmsSubject {
  _id: Types.ObjectId;
  tenant: string;
  level: SubjectLevel;
  refModel: "DpmsOrgUnit" | "DpmsEmployee";
  ref: Types.ObjectId;
  status: "active" | "inactive";
}

const subjectSchema = new Schema<IDpmsSubject>(
  {
    tenant: { type: String, required: true },
    level: { type: String, enum: SUBJECT_LEVELS, required: true },
    refModel: { type: String, enum: ["DpmsOrgUnit", "DpmsEmployee"], required: true },
    ref: { type: Schema.Types.ObjectId, required: true, refPath: "refModel" },
    status: { type: String, enum: ["active", "inactive"], default: "active" },
  },
  { timestamps: true, versionKey: false, collection: "dpms_subjects" }
);
subjectSchema.index({ tenant: 1, level: 1, ref: 1 }, { unique: true });

export const DpmsSubject = mongoose.model<IDpmsSubject>("DpmsSubject", subjectSchema);

/**
 * A version of the performance policy (Task 02, 2026-12-17), for the group or one company.
 *
 * DRAFT: being edited, applies to nothing. PUBLISHED: applies from effectiveFrom to effectiveTo (open-ended while
 * null); a later version publishing for the same scope closes it, and it stays published, because scorecards of
 * that time used it. RETIRED: withdrawn by somebody, with a reason; it still answers for the dates it was in
 * force, and applies to nothing after.
 *
 * Published and retired versions are never rewritten: the model refuses every change except closing them off.
 * Publishing a change means publishing a new version.
 */
export const POLICY_STATUSES = ["draft", "published", "retired"] as const;
export type PolicyStatus = (typeof POLICY_STATUSES)[number];

export interface IDpmsSettingsVersion {
  _id: Types.ObjectId;
  tenant: string;
  scopeType: ScopeType;
  /** The org unit: the Group or a company (later a department or a scorecard template). */
  scope: Types.ObjectId;
  /** "GROUP-V3", "ACAD-V1": unique, and what scorecards will cite. */
  versionId: string;
  version: number;
  status: PolicyStatus;
  /** Optimistic concurrency for drafts: an edit names the revision it was made on. */
  revision: number;
  /** For the group, the whole policy. For a company, an override where null means inherit. */
  config: PolicyConfig | PolicyOverride;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  /** True once published or retired: what the one-start-per-scope rule applies to. */
  live: boolean;
  basedOn: string | null;
  createdBy: Types.ObjectId | null;
  createdByEmail: string;
  createdAt: Date;
  updatedAt: Date;
  publishedBy: Types.ObjectId | null;
  publishedByEmail: string;
  publishedAt: Date | null;
  changeReason: string;
  retiredBy: Types.ObjectId | null;
  retiredByEmail: string;
  retiredAt: Date | null;
  retireReason: string;
}

const settingsVersionSchema = new Schema<IDpmsSettingsVersion>(
  {
    tenant: { type: String, required: true },
    scopeType: { type: String, enum: SCOPE_TYPES, required: true },
    scope: { type: Schema.Types.ObjectId, ref: "DpmsOrgUnit", required: true },
    versionId: { type: String, required: true },
    version: { type: Number, required: true, min: 1 },
    status: { type: String, enum: POLICY_STATUSES, default: "draft" },
    revision: { type: Number, default: 1 },
    config: { type: Schema.Types.Mixed, required: true },
    effectiveFrom: { type: Date, default: null },
    effectiveTo: { type: Date, default: null },
    live: { type: Boolean, default: false },
    basedOn: { type: String, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    createdByEmail: { type: String, default: "" },
    publishedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    publishedByEmail: { type: String, default: "" },
    publishedAt: { type: Date, default: null },
    changeReason: { type: String, trim: true, maxlength: 1000, default: "" },
    retiredBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    retiredByEmail: { type: String, default: "" },
    retiredAt: { type: Date, default: null },
    retireReason: { type: String, trim: true, maxlength: 1000, default: "" },
  },
  { timestamps: true, minimize: false, collection: "dpms_settings_versions" }
);
settingsVersionSchema.index({ tenant: 1, versionId: 1 }, { unique: true });
settingsVersionSchema.index({ tenant: 1, scope: 1, version: 1 }, { unique: true });
settingsVersionSchema.index({ tenant: 1, scope: 1, status: 1, effectiveFrom: -1 });
// Two versions of one scope can't start on the same day: the second publish fails here even in a race.
settingsVersionSchema.index(
  { tenant: 1, scope: 1, effectiveFrom: 1 },
  { unique: true, partialFilterExpression: { live: true }, name: "one_start_per_scope" }
);

/** A published version's config, scope and start are fixed: only closing it off may change it. */
const CLOSING_FIELDS = new Set(["status", "live", "effectiveTo", "retiredBy", "retiredByEmail", "retiredAt", "retireReason", "updatedAt"]);
settingsVersionSchema.pre("save", async function (next) {
  if (this.isNew) return next();
  const stored = await (this.constructor as mongoose.Model<IDpmsSettingsVersion>).findById(this._id).select("status").lean();
  if (stored && stored.status !== "draft") {
    const changed = this.modifiedPaths().filter((p) => !CLOSING_FIELDS.has(p));
    if (changed.length) {
      return next(Object.assign(new Error("A published version can't be changed. Create a new version."), { statusCode: 409 }));
    }
    if (stored.status === "retired" && this.isModified("status")) {
      return next(Object.assign(new Error("A retired version stays retired."), { statusCode: 409 }));
    }
  }
  next();
});
for (const op of ["updateOne", "updateMany", "findOneAndUpdate", "replaceOne", "deleteMany", "findOneAndDelete"] as const) {
  settingsVersionSchema.pre(op, function (next) {
    next(Object.assign(new Error("Policy versions are changed through the version service, which keeps published ones fixed."), { statusCode: 409 }));
  });
}
// Nothing is deleted through the model. A draft is discarded by the version service, which deletes it only while
// it is still a draft.
settingsVersionSchema.pre("deleteOne", { document: false, query: true }, function (next) {
  next(Object.assign(new Error("Policy versions are deleted through the version service."), { statusCode: 409 }));
});

export const DpmsSettingsVersion = mongoose.model<IDpmsSettingsVersion>("DpmsSettingsVersion", settingsVersionSchema);

export const DPMS_ROLES = [
  "SUPER_ADMIN", "COMPANY_ADMIN", "KPI_ADMIN", "HR_ADMIN", "HOD",
  "TEAM_MANAGER", "EMPLOYEE", "REVIEWER", "APPROVER", "AUDITOR",
] as const;
export type DpmsRole = (typeof DPMS_ROLES)[number];

/**
 * A DPMS role held over one org unit (and so everything under it), for a
 * dated period. Revoking closes the grant rather than deleting it.
 */
export interface IDpmsGrant {
  _id: Types.ObjectId;
  tenant: string;
  principal: Types.ObjectId;
  role: DpmsRole;
  scope: Types.ObjectId;
  validFrom: Date;
  validTo: Date | null;
  revokedAt: Date | null;
  revokedBy: Types.ObjectId | null;
  grantedBy: Types.ObjectId | null;
  reason: string;
  revokeReason: string;
}

const grantSchema = new Schema<IDpmsGrant>(
  {
    tenant: { type: String, required: true },
    principal: { type: Schema.Types.ObjectId, ref: "AdminUser", required: true },
    role: { type: String, enum: DPMS_ROLES, required: true },
    scope: { type: Schema.Types.ObjectId, ref: "DpmsOrgUnit", required: true },
    validFrom: { type: Date, required: true },
    validTo: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    revokedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    grantedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    reason: { type: String, trim: true, maxlength: 500, required: true },
    revokeReason: { type: String, trim: true, maxlength: 500, default: "" },
  },
  { timestamps: true, collection: "dpms_grants" }
);
grantSchema.index({ tenant: 1, principal: 1, revokedAt: 1 });
grantSchema.index({ tenant: 1, scope: 1, role: 1 });

export const DpmsGrant = mongoose.model<IDpmsGrant>("DpmsGrant", grantSchema);
