import mongoose, { Schema, type Types } from "mongoose";
import { settingsProblems } from "../../services/dpms/settingsRules.js";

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

export interface IDpmsGradeBand {
  grade: string;
  /** Inclusive. The band runs up to the next band's lower bound (exclusive), the top one up to maxScore. */
  lowerBound: number;
}

export interface IDpmsSettingsVersion {
  _id: Types.ObjectId;
  tenant: string;
  /** The org unit these settings apply to: the Group, or a company overriding it. */
  scope: Types.ObjectId;
  version: number;
  status: "draft" | "published" | "superseded";
  effectiveFrom: Date;
  effectiveTo: Date | null;
  maxScore: number;
  precision: number;
  period: "MONTHLY" | "QUARTERLY" | "HALF_YEARLY" | "YEARLY";
  calculationFrequency: "DAILY" | "WEEKLY" | "MONTHLY";
  /** MM-DD. */
  fiscalYearStart: string;
  timeZone: string;
  currency: string;
  missingDataPolicy: "PENDING" | "ZERO" | "EXCLUDE";
  approvalRequired: boolean;
  lockingEnabled: boolean;
  gradeBands: IDpmsGradeBand[];
  createdBy: Types.ObjectId | null;
  publishedBy: Types.ObjectId | null;
  publishedAt: Date | null;
  publishReason: string;
}

const settingsVersionSchema = new Schema<IDpmsSettingsVersion>(
  {
    tenant: { type: String, required: true },
    scope: { type: Schema.Types.ObjectId, ref: "DpmsOrgUnit", required: true },
    version: { type: Number, required: true, min: 1 },
    status: { type: String, enum: ["draft", "published", "superseded"], default: "draft" },
    effectiveFrom: { type: Date, required: true },
    effectiveTo: { type: Date, default: null },
    maxScore: { type: Number, default: 100 },
    precision: { type: Number, default: 2 },
    period: { type: String, enum: ["MONTHLY", "QUARTERLY", "HALF_YEARLY", "YEARLY"], default: "MONTHLY" },
    calculationFrequency: { type: String, enum: ["DAILY", "WEEKLY", "MONTHLY"], default: "DAILY" },
    fiscalYearStart: { type: String, default: "01-01" },
    timeZone: { type: String, default: "Asia/Dubai" },
    currency: { type: String, default: "AED" },
    missingDataPolicy: { type: String, enum: ["PENDING", "ZERO", "EXCLUDE"], default: "PENDING" },
    approvalRequired: { type: Boolean, default: true },
    lockingEnabled: { type: Boolean, default: true },
    gradeBands: {
      type: [{ _id: false, grade: { type: String, required: true, trim: true, maxlength: 4 }, lowerBound: { type: Number, required: true } }],
      default: [],
    },
    createdBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    publishedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    publishedAt: { type: Date, default: null },
    publishReason: { type: String, trim: true, maxlength: 500, default: "" },
  },
  { timestamps: true, collection: "dpms_settings_versions" }
);
settingsVersionSchema.index({ tenant: 1, scope: 1, version: 1 }, { unique: true });
settingsVersionSchema.index({ tenant: 1, scope: 1, status: 1, effectiveFrom: -1 });

/** Every rule in one place (settingsRules.ts), so the API answers the same thing the database refuses. */
settingsVersionSchema.pre("validate", function (next) {
  const problems = settingsProblems(this);
  if (problems.length) {
    for (const p of problems) this.invalidate(p.field, p.message);
  }
  next();
});

/**
 * A published version is a record of what was in force. Only closing it off
 * (superseded, with an end date) may change it; anything else is a new version.
 */
const CLOSING_FIELDS = new Set(["status", "effectiveTo", "updatedAt"]);
settingsVersionSchema.pre("save", async function (next) {
  if (this.isNew) return next();
  const stored = await (this.constructor as mongoose.Model<IDpmsSettingsVersion>)
    .findById(this._id).select("status").lean();
  if (stored && stored.status !== "draft") {
    const changed = this.modifiedPaths().filter((p) => !CLOSING_FIELDS.has(p));
    if (changed.length) {
      return next(Object.assign(new Error("A published settings version can't be changed. Create a new version."), { statusCode: 409 }));
    }
  }
  next();
});
for (const op of ["updateOne", "updateMany", "findOneAndUpdate", "replaceOne"] as const) {
  settingsVersionSchema.pre(op, function (next) {
    next(Object.assign(new Error("Settings versions are changed through save(), which keeps published ones fixed."), { statusCode: 409 }));
  });
}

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
