import mongoose, { Schema, type Types } from "mongoose";

/*
 * DPMS Task 05: KPI definitions, versioned like policies and metrics.
 *
 * One document per version. A code has at most one open version (draft, in review or approved) and at most one live
 * published version. A published or retired version's definition never changes: only its closing fields may. A
 * changed definition is a new version. Nothing is deleted except a never-published draft, through the service.
 */

export const KPI_STATUSES = ["draft", "in_review", "approved", "published", "retired"] as const;
export type KpiStatus = (typeof KPI_STATUSES)[number];
export const OPEN_STATUSES: KpiStatus[] = ["draft", "in_review", "approved"];
export const KPI_LEVELS = ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"] as const;
export const KPI_FREQUENCIES = ["DAILY", "WEEKLY", "MONTHLY", "QUARTERLY", "HALF_YEARLY", "ANNUAL"] as const;
export const KPI_AGGREGATIONS = ["RECOMPUTE", "SUM_OF_RESULTS", "WEIGHTED_AVERAGE", "LATEST", "NOT_AGGREGATABLE"] as const;

/** The definition: everything a version freezes when published. */
export const KPI_DEFINITION_FIELDS = [
  "name", "description", "objective", "category", "owner", "ownerScopeType", "ownerScope", "responsibleUnits", "levels", "designations", "cadres",
  "unit", "measurementFrequency", "assessmentFrequency", "formula", "direction", "target", "scoring", "aggregation", "requirements", "demonstration",
] as const;
/** What may change on a version after it leaves draft: the workflow and closing fields. */
const WORKFLOW_FIELDS = new Set([
  "status", "open", "live", "effectiveFrom", "effectiveTo", "submittedByEmail", "submittedAt", "reviewedByEmail", "reviewedAt", "reviewNote",
  "publishedByEmail", "publishedAt", "changeReason", "approvalRef", "retiredByEmail", "retiredAt", "retireReason", "metricRefs", "formulaVersion",
  "policyVersionId", "revision", "updatedAt", "problems", "dependencies", "historicalApprovalId",
]);

export interface IDpmsKpiVersion {
  _id: Types.ObjectId; tenant: string; code: string; version: number; versionId: string;
  status: KpiStatus; open: boolean; live: boolean; effectiveFrom: Date | null; effectiveTo: Date | null;
  name: string; description: string; objective: string; category: string; owner: string;
  ownerScopeType: "GROUP" | "COMPANY" | "DEPARTMENT"; ownerScope: Types.ObjectId | null;
  responsibleUnits: Types.ObjectId[]; levels: (typeof KPI_LEVELS)[number][]; designations: string[]; cadres: string[];
  unit: string; measurementFrequency: string; assessmentFrequency: string;
  formula: unknown; formulaText: string; formulaVersion: string;
  direction: "HIGHER" | "LOWER" | "RANGE"; target: unknown; scoring: unknown;
  aggregation: { method: (typeof KPI_AGGREGATIONS)[number]; weightMetric: string | null };
  requirements: unknown;
  demonstration: { is: boolean; department: string; support: "FIXTURE_ONLY" | "BLOCKED" | "SUPPORTED" | ""; note: string };
  metricRefs: { metric: string; agg: string; metricVersionId: string | null }[];
  /**
   * Task 05 review (A3): every published version it depends on, pinned at publication to the version in force on its
   * first day: metrics in the formula and in a target formula, KPIs referenced by the formula, composite components.
   */
  dependencies: { kind: "METRIC" | "KPI"; code: string; versionId: string; via: "formula" | "target" | "composite" | "weight" }[];
  /** The verified historical-change approval a backdated publication used (A2). */
  historicalApprovalId: string;
  policyVersionId: string | null;
  problems: { path: string; message: string }[];
  createdByEmail: string; createdById: string | null; editors: string[];
  submittedByEmail: string; submittedAt: Date | null; reviewedByEmail: string; reviewedAt: Date | null; reviewNote: string;
  publishedByEmail: string; publishedAt: Date | null; changeReason: string; approvalRef: string;
  retiredByEmail: string; retiredAt: Date | null; retireReason: string;
  revision: number; createdAt: Date; updatedAt: Date;
}

const kpiSchema = new Schema<IDpmsKpiVersion>(
  {
    tenant: { type: String, required: true },
    code: { type: String, required: true, match: /^[A-Z][A-Z0-9_]{1,50}$/ },
    version: { type: Number, required: true, min: 1 },
    versionId: { type: String, required: true },
    status: { type: String, enum: KPI_STATUSES, default: "draft" },
    open: { type: Boolean, default: true },
    live: { type: Boolean, default: false },
    effectiveFrom: { type: Date, default: null },
    effectiveTo: { type: Date, default: null },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, default: "", maxlength: 1000 },
    objective: { type: String, default: "", maxlength: 1000 },
    category: { type: String, default: "", maxlength: 60 },
    owner: { type: String, default: "", maxlength: 120 },
    ownerScopeType: { type: String, enum: ["GROUP", "COMPANY", "DEPARTMENT"], default: "GROUP" },
    ownerScope: { type: Schema.Types.ObjectId, default: null },
    responsibleUnits: { type: [Schema.Types.ObjectId], default: [] },
    levels: { type: [{ type: String, enum: KPI_LEVELS }], default: [] },
    designations: { type: [String], default: [] },
    cadres: { type: [String], default: [] },
    unit: { type: String, default: "number", maxlength: 40 },
    measurementFrequency: { type: String, enum: KPI_FREQUENCIES, default: "MONTHLY" },
    assessmentFrequency: { type: String, enum: KPI_FREQUENCIES, default: "MONTHLY" },
    formula: { type: Schema.Types.Mixed, default: null },
    formulaText: { type: String, default: "" },
    formulaVersion: { type: String, default: "" },
    direction: { type: String, enum: ["HIGHER", "LOWER", "RANGE"], default: "HIGHER" },
    target: { type: Schema.Types.Mixed, default: null },
    scoring: { type: Schema.Types.Mixed, default: null },
    aggregation: {
      method: { type: String, enum: KPI_AGGREGATIONS, default: "RECOMPUTE" },
      weightMetric: { type: String, default: null },
    },
    requirements: { type: Schema.Types.Mixed, default: null },
    demonstration: {
      is: { type: Boolean, default: false }, department: { type: String, default: "" },
      support: { type: String, enum: ["FIXTURE_ONLY", "BLOCKED", "SUPPORTED", ""], default: "" }, note: { type: String, default: "" },
    },
    metricRefs: { type: [{ _id: false, metric: String, agg: String, metricVersionId: { type: String, default: null } }], default: [] },
    policyVersionId: { type: String, default: null },
    dependencies: { type: [{ _id: false, kind: { type: String, enum: ["METRIC", "KPI"] }, code: String, versionId: String, via: String }], default: [] },
    historicalApprovalId: { type: String, default: "" },
    problems: { type: [{ _id: false, path: String, message: String }], default: [] },
    createdByEmail: { type: String, default: "" },
    createdById: { type: String, default: null },
    editors: { type: [String], default: [] },
    submittedByEmail: { type: String, default: "" }, submittedAt: { type: Date, default: null },
    reviewedByEmail: { type: String, default: "" }, reviewedAt: { type: Date, default: null }, reviewNote: { type: String, default: "", maxlength: 1000 },
    publishedByEmail: { type: String, default: "" }, publishedAt: { type: Date, default: null },
    changeReason: { type: String, default: "", maxlength: 1000 }, approvalRef: { type: String, default: "", maxlength: 200 },
    retiredByEmail: { type: String, default: "" }, retiredAt: { type: Date, default: null }, retireReason: { type: String, default: "", maxlength: 1000 },
    revision: { type: Number, default: 1 },
  },
  { timestamps: true, versionKey: false, collection: "dpms_kpi_versions", minimize: false }
);
kpiSchema.index({ tenant: 1, code: 1, version: 1 }, { unique: true });
kpiSchema.index({ tenant: 1, code: 1 }, { unique: true, partialFilterExpression: { open: true }, name: "one_open_version_per_kpi" });
kpiSchema.index({ tenant: 1, code: 1 }, { unique: true, partialFilterExpression: { live: true }, name: "one_live_version_per_kpi" });
kpiSchema.index({ tenant: 1, status: 1, category: 1 });
kpiSchema.index({ tenant: 1, ownerScope: 1 });

const refuse = (what: string) => Object.assign(new Error(what), { statusCode: 409 });
for (const op of ["deleteOne", "deleteMany", "findOneAndDelete", "replaceOne", "updateMany", "findOneAndUpdate"] as const) {
  kpiSchema.pre(op as "deleteOne", function (next) { next(refuse("KPI versions are retired, never deleted or rewritten in bulk (a draft is discarded through the service).")); });
}
/**
 * A published or retired definition never changes. An update that touches a definition field must be limited, in
 * its own filter, to open versions; anything else is refused, whoever calls it.
 */
kpiSchema.pre("updateOne", function (next) {
  const u = this.getUpdate() as Record<string, Record<string, unknown>> | null;
  const touched = Object.keys({ ...(u?.$set ?? {}), ...(u?.$unset ?? {}) }).filter((k) => !WORKFLOW_FIELDS.has(k.split(".")[0]));
  if (!touched.length) return next();
  const f = this.getFilter() as Record<string, unknown>;
  if (f.open === true || f.status === "draft") return next();
  next(refuse(`A published KPI definition can't be changed (${touched.join(", ")}). Make a new version.`));
});
kpiSchema.pre("save", async function (next) {
  if (this.isNew) return next();
  const stored = await (this.constructor as mongoose.Model<IDpmsKpiVersion>).findById(this._id).select("status open").lean();
  if (stored && !stored.open && this.modifiedPaths().some((p) => !WORKFLOW_FIELDS.has(p.split(".")[0]))) return next(refuse("A published KPI definition can't be changed. Make a new version."));
  next();
});
export const DpmsKpiVersion = mongoose.model<IDpmsKpiVersion>("DpmsKpiVersion", kpiSchema);

export const KPI_MODELS = [DpmsKpiVersion] as const;
