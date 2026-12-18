import mongoose, { Schema, type Types } from "mongoose";

/*
 * DPMS Task 06: scorecard templates, plan assignments, target and weight overrides, and frozen plan snapshots.
 *
 * Nothing here computes a score. A template says which published KPIs make up a plan, in which categories, with which
 * weights and targets. An assignment says who a template applies to and when. An override changes a target or the
 * weights for an organizational unit or one person, for a while, with approval. A snapshot freezes the plan resolved
 * for a person and a period, citing every version it came from, so it can be reproduced later.
 *
 * History is never rewritten:
 * - a published or retired template version never changes (only its closing fields may);
 * - an assignment or override is a record that is never edited: a change is a new revision, and the old one is closed
 *   with the time it stopped applying (bitemporal: what applied when, as known when);
 * - a snapshot is never replaced: a re-freeze supersedes it explicitly, and both stay.
 */

export const TEMPLATE_STATUSES = ["draft", "in_review", "approved", "published", "retired"] as const;
export type TemplateStatus = (typeof TEMPLATE_STATUSES)[number];
export const ASSESSMENT_LEVELS = ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"] as const;
export type AssessmentLevel = (typeof ASSESSMENT_LEVELS)[number];
export const TEMPLATE_FREQUENCIES = ["MONTHLY", "QUARTERLY", "HALF_YEARLY", "ANNUAL"] as const;

/** The definition: everything a template version freezes when published. */
export const TEMPLATE_DEFINITION_FIELDS = [
  "name", "description", "ownerScopeType", "ownerScope", "level", "departments", "designations", "cadres", "frequency",
  "categories", "items", "totalPoints", "requirements", "review", "periodRules", "demonstration",
] as const;
const TEMPLATE_WORKFLOW_FIELDS = new Set([
  "status", "open", "live", "effectiveFrom", "effectiveTo", "submittedByEmail", "submittedAt", "reviews", "reviewNote",
  "publishedByEmail", "publishedAt", "changeReason", "approvalRef", "retiredByEmail", "retiredAt", "retireReason",
  "kpiPins", "policyKey", "policyCitation", "readiness", "readinessAck", "historicalApprovalId", "revision", "updatedAt", "problems", "warnings",
]);

export interface TemplateCategory { key: string; name: string; order: number; weight: string }
export interface TemplateItem {
  kpi: string; category: string; order: number; weight: string; maxPoints: string; mandatory: boolean;
  /** The template's own target for the KPI; null keeps the KPI's published target. */
  target: unknown; note: string;
}
export interface TemplateRequirements {
  /** Share of the plan's weight that must have usable data for the period to be eligible (prepared for Task 07). */
  minWeightWithDataPercent: number;
  /** Every mandatory KPI must have usable data (prepared for Task 07). */
  mandatoryNeedData: boolean;
  /** A provisional organization history (sync-dated changes, history before DPMS's records) may still be used. */
  allowProvisionalHistory: boolean;
}
export interface TemplateReview {
  /** How many independent reviewers must approve before publication: 1 or 2. */
  approvalsRequired: number;
  /** Every assignment of this template needs a second person's approval, not only additional responsibilities. */
  assignmentApproval: boolean;
}
export interface PeriodRules {
  /** Fewer days than this in a period: the segment is marked below the minimum (prepared, never scored here). */
  minDaysInPeriod: number;
  /** NONE: no pro-rating; BY_DAYS: each segment carries its share of the period's days. */
  prorate: "NONE" | "BY_DAYS";
  /** A plan or organization change inside a period: SPLIT into segments, or BLOCK the period for review. */
  midPeriodChange: "SPLIT" | "BLOCK";
}

export interface IDpmsTemplateVersion {
  _id: Types.ObjectId; tenant: string; code: string; version: number; versionId: string;
  status: TemplateStatus; open: boolean; live: boolean; effectiveFrom: Date | null; effectiveTo: Date | null;
  name: string; description: string;
  ownerScopeType: "GROUP" | "COMPANY" | "DEPARTMENT"; ownerScope: Types.ObjectId | null;
  level: AssessmentLevel; departments: Types.ObjectId[]; designations: string[]; cadres: string[];
  frequency: (typeof TEMPLATE_FREQUENCIES)[number];
  categories: TemplateCategory[]; items: TemplateItem[]; totalPoints: string | null;
  requirements: TemplateRequirements; review: TemplateReview; periodRules: PeriodRules;
  demonstration: { is: boolean; department: string; note: string; dependencies: string[] };
  /** Pinned at publication: the exact KPI version of every item, in force on the template's first day. */
  kpiPins: { kpi: string; versionId: string }[];
  /** Pinned at publication: the policy versions the weights were checked against. */
  policyKey: string | null; policyCitation: unknown[];
  /** Data readiness when published, and the publisher's acknowledgement if some KPI's data wasn't ready. */
  readiness: { kpi: string; metric: string; ready: boolean; note: string }[]; readinessAck: string;
  historicalApprovalId: string;
  clonedFrom: { code: string; versionId: string } | null;
  problems: { path: string; message: string }[]; warnings: { path: string; message: string }[];
  createdByEmail: string; createdById: string | null; editors: string[];
  submittedByEmail: string; submittedAt: Date | null;
  reviews: { email: string; at: Date; note: string }[];
  publishedByEmail: string; publishedAt: Date | null; changeReason: string; approvalRef: string;
  retiredByEmail: string; retiredAt: Date | null; retireReason: string;
  revision: number; createdAt: Date; updatedAt: Date;
}

const templateSchema = new Schema<IDpmsTemplateVersion>(
  {
    tenant: { type: String, required: true },
    code: { type: String, required: true, match: /^[A-Z][A-Z0-9_]{1,50}$/ },
    version: { type: Number, required: true, min: 1 },
    versionId: { type: String, required: true },
    status: { type: String, enum: TEMPLATE_STATUSES, default: "draft" },
    open: { type: Boolean, default: true },
    live: { type: Boolean, default: false },
    effectiveFrom: { type: Date, default: null },
    effectiveTo: { type: Date, default: null },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, default: "", maxlength: 1000 },
    ownerScopeType: { type: String, enum: ["GROUP", "COMPANY", "DEPARTMENT"], default: "GROUP" },
    ownerScope: { type: Schema.Types.ObjectId, default: null },
    level: { type: String, enum: ASSESSMENT_LEVELS, default: "EMPLOYEE" },
    departments: { type: [Schema.Types.ObjectId], default: [] },
    designations: { type: [String], default: [] },
    cadres: { type: [String], default: [] },
    frequency: { type: String, enum: TEMPLATE_FREQUENCIES, default: "MONTHLY" },
    categories: { type: [{ _id: false, key: String, name: String, order: Number, weight: String }], default: [] },
    items: { type: [{ _id: false, kpi: String, category: String, order: Number, weight: String, maxPoints: String, mandatory: Boolean, target: { type: Schema.Types.Mixed, default: null }, note: { type: String, default: "" } }], default: [] },
    totalPoints: { type: String, default: null },
    requirements: { type: Schema.Types.Mixed, default: null },
    review: { type: Schema.Types.Mixed, default: null },
    periodRules: { type: Schema.Types.Mixed, default: null },
    demonstration: {
      is: { type: Boolean, default: false }, department: { type: String, default: "" }, note: { type: String, default: "" },
      dependencies: { type: [String], default: [] },
    },
    kpiPins: { type: [{ _id: false, kpi: String, versionId: String }], default: [] },
    policyKey: { type: String, default: null },
    policyCitation: { type: [Schema.Types.Mixed], default: [] },
    readiness: { type: [{ _id: false, kpi: String, metric: String, ready: Boolean, note: String }], default: [] },
    readinessAck: { type: String, default: "" },
    historicalApprovalId: { type: String, default: "" },
    clonedFrom: { type: new Schema({ code: String, versionId: String }, { _id: false }), default: null },
    problems: { type: [{ _id: false, path: String, message: String }], default: [] },
    warnings: { type: [{ _id: false, path: String, message: String }], default: [] },
    createdByEmail: { type: String, default: "" },
    createdById: { type: String, default: null },
    editors: { type: [String], default: [] },
    submittedByEmail: { type: String, default: "" }, submittedAt: { type: Date, default: null },
    reviews: { type: [{ _id: false, email: String, at: Date, note: String }], default: [] },
    publishedByEmail: { type: String, default: "" }, publishedAt: { type: Date, default: null },
    changeReason: { type: String, default: "", maxlength: 1000 }, approvalRef: { type: String, default: "", maxlength: 200 },
    retiredByEmail: { type: String, default: "" }, retiredAt: { type: Date, default: null }, retireReason: { type: String, default: "", maxlength: 1000 },
    revision: { type: Number, default: 1 },
  },
  { timestamps: true, versionKey: false, collection: "dpms_template_versions", minimize: false }
);
templateSchema.index({ tenant: 1, code: 1, version: 1 }, { unique: true });
templateSchema.index({ tenant: 1, code: 1 }, { unique: true, partialFilterExpression: { open: true }, name: "one_open_version_per_template" });
templateSchema.index({ tenant: 1, code: 1 }, { unique: true, partialFilterExpression: { live: true }, name: "one_live_version_per_template" });
templateSchema.index({ tenant: 1, status: 1, level: 1 });
templateSchema.index({ tenant: 1, ownerScope: 1 });
templateSchema.index({ tenant: 1, "items.kpi": 1 });

const refuse = (what: string) => Object.assign(new Error(what), { statusCode: 409 });
// Mongoose's timestamps add { $setOnInsert: { createdAt } } to every update; with no upsert it writes nothing.
const onlyTimestampInsert = (u: Record<string, unknown> | null) => {
  const soi = (u?.$setOnInsert ?? {}) as Record<string, unknown>;
  return Object.keys(soi).every((k) => k === "createdAt");
};
for (const op of ["deleteOne", "deleteMany", "findOneAndDelete", "replaceOne", "updateMany", "findOneAndUpdate"] as const) {
  templateSchema.pre(op as "deleteOne", function (next) { next(refuse("Template versions are retired, never deleted or rewritten in bulk (a draft is discarded through the service).")); });
}
templateSchema.pre("updateOne", function (next) {
  const u = this.getUpdate() as Record<string, Record<string, unknown>> | null;
  const touched = Object.keys({ ...(u?.$set ?? {}), ...(u?.$unset ?? {}) }).filter((k) => !TEMPLATE_WORKFLOW_FIELDS.has(k.split(".")[0]));
  if (!touched.length) return next();
  const f = this.getFilter() as Record<string, unknown>;
  if (f.open === true || f.status === "draft") return next();
  next(refuse(`A published template can't be changed (${touched.join(", ")}). Make a new version.`));
});
templateSchema.pre("save", async function (next) {
  if (this.isNew) return next();
  const stored = await (this.constructor as mongoose.Model<IDpmsTemplateVersion>).findById(this._id).select("open").lean();
  if (stored && !stored.open && this.modifiedPaths().some((p) => !TEMPLATE_WORKFLOW_FIELDS.has(p.split(".")[0]))) return next(refuse("A published template can't be changed. Make a new version."));
  next();
});
export const DpmsTemplateVersion = mongoose.model<IDpmsTemplateVersion>("DpmsTemplateVersion", templateSchema);

/* ── Assignments ──────────────────────────────────────────────────────────── */

export const ASSIGNMENT_TARGETS = ["EMPLOYEE", "TEAM", "DESIGNATION", "DEPARTMENT", "COMPANY", "GROUP", "CADRE"] as const;
export type AssignmentTarget = (typeof ASSIGNMENT_TARGETS)[number];
export const ASSIGNMENT_STATUSES = ["PENDING_APPROVAL", "ACTIVE", "REJECTED", "SUPERSEDED", "CANCELLED"] as const;

/** Fields an assignment record may change after it is written: its status and the closing fields. */
const ASSIGNMENT_CLOSING = new Set(["status", "approvedByEmail", "approvedAt", "approvalNote", "activeFrom", "inactiveFrom", "closedByEmail", "closeReason", "supersededBy", "updatedAt"]);

export interface IDpmsPlanAssignment {
  _id: Types.ObjectId; tenant: string;
  /** The rule: stable across revisions ("AR-…"). Each revision is its own record, "AR-…-R2". */
  ruleId: string; revision: number; versionId: string;
  targetType: AssignmentTarget;
  /** The unit, designation or employee. Null for GROUP. */
  target: Types.ObjectId | null;
  targetLabel: string;
  /** Denormalized for database-level scope filters: the company and department the rule belongs to (null when wider). */
  company: Types.ObjectId | null; department: Types.ObjectId | null;
  templateCode: string; templateLevel: string;
  /** PRIMARY: the person's (or unit's) main plan. ADDITIONAL: an explicitly approved second responsibility. */
  role: "PRIMARY" | "ADDITIONAL";
  /** ADDITIONAL only: the share of the person's assessment (percent, exact decimal string). The primary plan keeps the rest. */
  allocationPercent: string | null;
  /**
   * ADDITIONAL only (correction A4): metrics this responsibility may share with the person's other plans. Two of a
   * person's responsibilities reading the same metric would credit the same business result twice: that blocks the
   * plan unless the metric is listed here, and so approved with the assignment.
   */
  sharedMetrics: string[];
  validFrom: Date; validTo: Date | null;
  mode: "MANUAL" | "BULK";
  bulkId: string;
  /** Written by a bulk batch (Task 06 correction A1): visible only once the batch is committed, all rows at once. */
  batched: boolean;
  status: (typeof ASSIGNMENT_STATUSES)[number];
  reason: string; historicalApprovalId: string;
  createdByEmail: string; recordedAt: Date;
  approvedByEmail: string; approvedAt: Date | null; approvalNote: string;
  /** Bitemporal: from when, and until when, DPMS treated this record as applying. */
  activeFrom: Date | null; inactiveFrom: Date | null;
  closedByEmail: string; closeReason: string; supersededBy: string;
  createdAt: Date; updatedAt: Date;
}

const assignmentSchema = new Schema<IDpmsPlanAssignment>(
  {
    tenant: { type: String, required: true },
    ruleId: { type: String, required: true },
    revision: { type: Number, required: true, min: 1 },
    versionId: { type: String, required: true },
    targetType: { type: String, enum: ASSIGNMENT_TARGETS, required: true },
    target: { type: Schema.Types.ObjectId, default: null },
    targetLabel: { type: String, default: "" },
    company: { type: Schema.Types.ObjectId, default: null },
    department: { type: Schema.Types.ObjectId, default: null },
    templateCode: { type: String, required: true },
    templateLevel: { type: String, enum: ASSESSMENT_LEVELS, required: true },
    role: { type: String, enum: ["PRIMARY", "ADDITIONAL"], default: "PRIMARY" },
    allocationPercent: { type: String, default: null },
    sharedMetrics: { type: [String], default: [] },
    validFrom: { type: Date, required: true },
    validTo: { type: Date, default: null },
    mode: { type: String, enum: ["MANUAL", "BULK"], default: "MANUAL" },
    bulkId: { type: String, default: "" },
    batched: { type: Boolean, default: false },
    status: { type: String, enum: ASSIGNMENT_STATUSES, required: true },
    reason: { type: String, default: "", maxlength: 1000 },
    historicalApprovalId: { type: String, default: "" },
    createdByEmail: { type: String, required: true },
    recordedAt: { type: Date, required: true },
    approvedByEmail: { type: String, default: "" }, approvedAt: { type: Date, default: null }, approvalNote: { type: String, default: "" },
    activeFrom: { type: Date, default: null },
    inactiveFrom: { type: Date, default: null },
    closedByEmail: { type: String, default: "" }, closeReason: { type: String, default: "" }, supersededBy: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false, collection: "dpms_plan_assignments" }
);
assignmentSchema.index({ tenant: 1, versionId: 1 }, { unique: true });
assignmentSchema.index({ tenant: 1, ruleId: 1, revision: 1 }, { unique: true });
assignmentSchema.index({ tenant: 1, targetType: 1, target: 1, status: 1, validFrom: 1 });
assignmentSchema.index({ tenant: 1, company: 1, department: 1, status: 1 });
assignmentSchema.index({ tenant: 1, templateCode: 1, status: 1 });
assignmentSchema.index({ tenant: 1, bulkId: 1 }, { partialFilterExpression: { bulkId: { $gt: "" } } });

const closingOnly = (what: string) => function (this: mongoose.Query<unknown, unknown>, next: (e?: Error) => void) {
  const u = this.getUpdate() as Record<string, Record<string, unknown>> | null;
  const keys = Object.keys({ ...(u?.$set ?? {}), ...(u?.$unset ?? {}) });
  if (Object.keys(u ?? {}).some((k) => k !== "$set" && k !== "$unset" && k !== "$setOnInsert") || !onlyTimestampInsert(u) || this.getOptions().upsert) return next(refuse(`${what} records are never rewritten`));
  const bad = keys.filter((k) => !(what === "Assignment" ? ASSIGNMENT_CLOSING : OVERRIDE_CLOSING).has(k));
  if (bad.length) return next(refuse(`${what} records are never edited (${bad.join(", ")}): record a new revision`));
  next();
};
for (const op of ["deleteOne", "deleteMany", "findOneAndDelete", "replaceOne", "updateMany", "findOneAndUpdate"] as const) {
  assignmentSchema.pre(op as "deleteOne", function (next) { next(refuse("Assignment records are kept for history: they are closed, never deleted or rewritten")); });
}
assignmentSchema.pre("updateOne", closingOnly("Assignment"));
assignmentSchema.pre("save", function (next) { if (!this.isNew) return next(refuse("Assignment records are never edited")); next(); });
export const DpmsPlanAssignment = mongoose.model<IDpmsPlanAssignment>("DpmsPlanAssignment", assignmentSchema);

/* ── Bulk batches ─────────────────────────────────────────────────────────── */

/**
 * A bulk assignment's commit record (Task 06 correction A1). Its rows are written first, then this one document is
 * switched from STAGED to COMMITTED: that single write is the instant the whole batch becomes visible, so a reader
 * sees all of it or none of it, and an interrupted batch (still STAGED) is never read. Recovery rolls back a STAGED
 * batch left behind by a crash, and finishes a COMMITTED one whose rows weren't stamped yet.
 */
export const ASSIGNMENT_BATCH_STATUSES = ["STAGED", "COMMITTED", "ROLLED_BACK"] as const;
export interface IDpmsAssignmentBatch {
  _id: Types.ObjectId; tenant: string; bulkId: string;
  status: (typeof ASSIGNMENT_BATCH_STATUSES)[number];
  rows: number; templateCode: string; targetType: string;
  createdByEmail: string; stagedAt: Date; committedAt: Date | null; finalisedAt: Date | null; rolledBackAt: Date | null; rollbackReason: string;
  createdAt: Date; updatedAt: Date;
}
const batchSchema = new Schema<IDpmsAssignmentBatch>(
  {
    tenant: { type: String, required: true },
    bulkId: { type: String, required: true },
    status: { type: String, enum: ASSIGNMENT_BATCH_STATUSES, required: true },
    rows: { type: Number, default: 0 },
    templateCode: { type: String, default: "" },
    targetType: { type: String, default: "" },
    createdByEmail: { type: String, required: true },
    stagedAt: { type: Date, required: true },
    committedAt: { type: Date, default: null },
    finalisedAt: { type: Date, default: null },
    rolledBackAt: { type: Date, default: null },
    rollbackReason: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false, collection: "dpms_assignment_batches" }
);
batchSchema.index({ tenant: 1, bulkId: 1 }, { unique: true });
batchSchema.index({ tenant: 1, status: 1, committedAt: 1 });
for (const op of ["deleteOne", "deleteMany", "findOneAndDelete", "replaceOne"] as const) {
  batchSchema.pre(op as "deleteOne", function (next) { next(refuse("Batch records are kept for history")); });
}
export const DpmsAssignmentBatch = mongoose.model<IDpmsAssignmentBatch>("DpmsAssignmentBatch", batchSchema);

/* ── Overrides ────────────────────────────────────────────────────────────── */

export const OVERRIDE_LAYERS = ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY"] as const;
export type OverrideLayer = (typeof OVERRIDE_LAYERS)[number];
export const OVERRIDE_STATUSES = ["PENDING", "APPROVED", "REJECTED", "REVOKED", "SUPERSEDED", "CANCELLED"] as const;
const OVERRIDE_CLOSING = new Set(["status", "approvedByEmail", "approvedAt", "approvalNote", "activeFrom", "inactiveFrom", "closedByEmail", "closeReason", "supersededBy", "historicalApprovalId", "updatedAt"]);

export interface IDpmsPlanOverride {
  _id: Types.ObjectId; tenant: string;
  overrideId: string; revision: number; versionId: string;
  layer: OverrideLayer; target: Types.ObjectId; targetLabel: string;
  company: Types.ObjectId | null; department: Types.ObjectId | null;
  templateCode: string;
  kind: "TARGET" | "WEIGHT";
  /** TARGET: the KPI and its target. */
  kpi: string; targetConfig: unknown;
  /** WEIGHT: the complete set of category and KPI weights, which must reconcile like the template's. */
  categoryWeights: { key: string; weight: string }[]; itemWeights: { kpi: string; weight: string }[];
  validFrom: Date; validTo: Date;
  status: (typeof OVERRIDE_STATUSES)[number];
  reason: string; historicalApprovalId: string;
  requestedByEmail: string; recordedAt: Date;
  approvedByEmail: string; approvedAt: Date | null; approvalNote: string;
  activeFrom: Date | null; inactiveFrom: Date | null;
  closedByEmail: string; closeReason: string; supersededBy: string;
  createdAt: Date; updatedAt: Date;
}

const overrideSchema = new Schema<IDpmsPlanOverride>(
  {
    tenant: { type: String, required: true },
    overrideId: { type: String, required: true },
    revision: { type: Number, required: true, min: 1 },
    versionId: { type: String, required: true },
    layer: { type: String, enum: OVERRIDE_LAYERS, required: true },
    target: { type: Schema.Types.ObjectId, required: true },
    targetLabel: { type: String, default: "" },
    company: { type: Schema.Types.ObjectId, default: null },
    department: { type: Schema.Types.ObjectId, default: null },
    templateCode: { type: String, required: true },
    kind: { type: String, enum: ["TARGET", "WEIGHT"], required: true },
    kpi: { type: String, default: "" },
    targetConfig: { type: Schema.Types.Mixed, default: null },
    categoryWeights: { type: [{ _id: false, key: String, weight: String }], default: [] },
    itemWeights: { type: [{ _id: false, kpi: String, weight: String }], default: [] },
    validFrom: { type: Date, required: true },
    validTo: { type: Date, required: true },
    status: { type: String, enum: OVERRIDE_STATUSES, required: true },
    reason: { type: String, required: true, maxlength: 1000 },
    historicalApprovalId: { type: String, default: "" },
    requestedByEmail: { type: String, required: true },
    recordedAt: { type: Date, required: true },
    approvedByEmail: { type: String, default: "" }, approvedAt: { type: Date, default: null }, approvalNote: { type: String, default: "" },
    activeFrom: { type: Date, default: null },
    inactiveFrom: { type: Date, default: null },
    closedByEmail: { type: String, default: "" }, closeReason: { type: String, default: "" }, supersededBy: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false, collection: "dpms_plan_overrides", minimize: false }
);
overrideSchema.index({ tenant: 1, versionId: 1 }, { unique: true });
overrideSchema.index({ tenant: 1, overrideId: 1, revision: 1 }, { unique: true });
overrideSchema.index({ tenant: 1, layer: 1, target: 1, templateCode: 1, kind: 1, status: 1 });
overrideSchema.index({ tenant: 1, company: 1, department: 1, status: 1 });
for (const op of ["deleteOne", "deleteMany", "findOneAndDelete", "replaceOne", "updateMany", "findOneAndUpdate"] as const) {
  overrideSchema.pre(op as "deleteOne", function (next) { next(refuse("Override records are kept for history: they are closed, never deleted or rewritten")); });
}
overrideSchema.pre("updateOne", closingOnly("Override"));
overrideSchema.pre("save", function (next) { if (!this.isNew) return next(refuse("Override records are never edited")); next(); });
export const DpmsPlanOverride = mongoose.model<IDpmsPlanOverride>("DpmsPlanOverride", overrideSchema);

/* ── Frozen plans ─────────────────────────────────────────────────────────── */

export interface IDpmsPlanSnapshot {
  _id: Types.ObjectId; tenant: string; snapshotId: string;
  subjectType: "EMPLOYEE" | "UNIT"; subject: Types.ObjectId; subjectLabel: string;
  company: Types.ObjectId | null; department: Types.ObjectId | null;
  /** Every company and department the person sat in during the period (A6): who may read it, historically. */
  scopeCompanies: Types.ObjectId[]; scopeDepartments: Types.ObjectId[];
  periodFrom: string; periodTo: string;
  /** The resolved plan as it stood, with every reference it came from. */
  plan: unknown; hash: string; state: string;
  /** When it was resolved: a reproduction re-resolves "as known" at this instant. */
  knownAt: Date;
  current: boolean; supersedes: string; supersededBy: string;
  reason: string; historicalApprovalId: string;
  createdByEmail: string; createdAt: Date; updatedAt: Date;
}
const snapshotSchema = new Schema<IDpmsPlanSnapshot>(
  {
    tenant: { type: String, required: true },
    snapshotId: { type: String, required: true },
    subjectType: { type: String, enum: ["EMPLOYEE", "UNIT"], required: true },
    subject: { type: Schema.Types.ObjectId, required: true },
    subjectLabel: { type: String, default: "" },
    company: { type: Schema.Types.ObjectId, default: null },
    department: { type: Schema.Types.ObjectId, default: null },
    scopeCompanies: { type: [Schema.Types.ObjectId], default: [] },
    scopeDepartments: { type: [Schema.Types.ObjectId], default: [] },
    periodFrom: { type: String, required: true },
    periodTo: { type: String, required: true },
    plan: { type: Schema.Types.Mixed, required: true },
    hash: { type: String, required: true },
    state: { type: String, required: true },
    knownAt: { type: Date, required: true },
    current: { type: Boolean, default: true },
    supersedes: { type: String, default: "" },
    supersededBy: { type: String, default: "" },
    reason: { type: String, default: "" },
    historicalApprovalId: { type: String, default: "" },
    createdByEmail: { type: String, required: true },
  },
  { timestamps: true, versionKey: false, collection: "dpms_plan_snapshots", minimize: false }
);
snapshotSchema.index({ tenant: 1, snapshotId: 1 }, { unique: true });
snapshotSchema.index({ tenant: 1, subject: 1, periodFrom: 1, periodTo: 1 }, { unique: true, partialFilterExpression: { current: true }, name: "one_current_plan_per_subject_period" });
snapshotSchema.index({ tenant: 1, company: 1, department: 1, periodFrom: 1 });
snapshotSchema.index({ tenant: 1, scopeCompanies: 1 });
snapshotSchema.index({ tenant: 1, scopeDepartments: 1 });
for (const op of ["deleteOne", "deleteMany", "findOneAndDelete", "replaceOne", "updateMany", "findOneAndUpdate"] as const) {
  snapshotSchema.pre(op as "deleteOne", function (next) { next(refuse("Frozen plans are never deleted or rewritten")); });
}
snapshotSchema.pre("updateOne", function (next) {
  const u = this.getUpdate() as Record<string, Record<string, unknown>> | null;
  const keys = Object.keys(u?.$set ?? {});
  if (Object.keys(u ?? {}).some((k) => k !== "$set" && k !== "$setOnInsert") || !onlyTimestampInsert(u) || this.getOptions().upsert || keys.some((k) => !["current", "supersededBy", "updatedAt"].includes(k))) return next(refuse("A frozen plan never changes; only a later freeze supersedes it"));
  next();
});
snapshotSchema.pre("save", function (next) { if (!this.isNew) return next(refuse("A frozen plan never changes")); next(); });
export const DpmsPlanSnapshot = mongoose.model<IDpmsPlanSnapshot>("DpmsPlanSnapshot", snapshotSchema);

export const SCORECARD_MODELS = [DpmsTemplateVersion, DpmsPlanAssignment, DpmsPlanOverride, DpmsPlanSnapshot, DpmsAssignmentBatch] as const;
