import mongoose, { Schema, type Types } from "mongoose";

/*
 * DPMS change approvals (Task 05 review, A2 and A4; reused by Task 06).
 *
 * A typed reference is not evidence. A change approval is a record: one person records what management decided
 * (the decision reference, what it covers, from which day), and a second, independent person verifies it against
 * the decision before it can be used. Only a VERIFIED record authorizes anything.
 *
 * Kinds:
 * - HISTORICAL_CHANGE: a change that takes effect in the past (a backdated KPI or template publication, an
 *   assignment or override starting before today). Used once: the record is consumed by the change it authorized.
 * - GAP_ELIGIBILITY: data from a batch whose coverage gap for a metric was accepted for collection may count for
 *   official assessment. Not consumed: it holds for every KPI that reads that batch and metric.
 *
 * Records are never deleted or edited. They move RECORDED → VERIFIED (or REJECTED) → USED, or are REVOKED.
 */
export const APPROVAL_KINDS = ["HISTORICAL_CHANGE", "GAP_ELIGIBILITY"] as const;
export const APPROVAL_SUBJECTS = ["kpi", "template", "plan_assignment", "plan_override", "batch_metric"] as const;
export const APPROVAL_STATUSES = ["RECORDED", "VERIFIED", "REJECTED", "USED", "REVOKED"] as const;

export interface IDpmsChangeApproval {
  _id: Types.ObjectId;
  tenant: string;
  /** CA-… readable id. */
  approvalId: string;
  kind: (typeof APPROVAL_KINDS)[number];
  subjectType: (typeof APPROVAL_SUBJECTS)[number];
  /** KPI or template code, or an assignment/override id; empty for batch_metric. */
  subjectCode: string;
  /** The exact version it authorizes (a KPI or template version id), when the subject is versioned. */
  subjectVersionId: string;
  /** batch_metric: the batch and the metric whose accepted gap may count officially. */
  batch: Types.ObjectId | null;
  metric: string;
  /** HISTORICAL_CHANGE: the earliest day (YYYY-MM-DD) the change may take effect from. */
  earliestDay: string;
  /** The management decision it rests on (decision, minute or meeting number). */
  decisionRef: string;
  description: string;
  /** Company the subject belongs to, when it belongs to one: verification needs rights over it. Null: group. */
  company: Types.ObjectId | null;
  status: (typeof APPROVAL_STATUSES)[number];
  recordedByEmail: string;
  recordedAt: Date;
  verifiedByEmail: string;
  verifiedAt: Date | null;
  verifyNote: string;
  usedByEmail: string;
  usedAt: Date | null;
  usedFor: string;
  revokedByEmail: string;
  revokedAt: Date | null;
  revokeReason: string;
}

const approvalSchema = new Schema<IDpmsChangeApproval>(
  {
    tenant: { type: String, required: true },
    approvalId: { type: String, required: true },
    kind: { type: String, enum: APPROVAL_KINDS, required: true },
    subjectType: { type: String, enum: APPROVAL_SUBJECTS, required: true },
    subjectCode: { type: String, default: "", maxlength: 80 },
    subjectVersionId: { type: String, default: "", maxlength: 80 },
    batch: { type: Schema.Types.ObjectId, default: null },
    metric: { type: String, default: "", maxlength: 60 },
    earliestDay: { type: String, default: "", match: /^(\d{4}-\d{2}-\d{2})?$/ },
    decisionRef: { type: String, required: true, trim: true, minlength: 5, maxlength: 200 },
    description: { type: String, required: true, trim: true, minlength: 10, maxlength: 1000 },
    company: { type: Schema.Types.ObjectId, default: null },
    status: { type: String, enum: APPROVAL_STATUSES, default: "RECORDED" },
    recordedByEmail: { type: String, required: true },
    recordedAt: { type: Date, required: true },
    verifiedByEmail: { type: String, default: "" },
    verifiedAt: { type: Date, default: null },
    verifyNote: { type: String, default: "", maxlength: 1000 },
    usedByEmail: { type: String, default: "" },
    usedAt: { type: Date, default: null },
    usedFor: { type: String, default: "", maxlength: 200 },
    revokedByEmail: { type: String, default: "" },
    revokedAt: { type: Date, default: null },
    revokeReason: { type: String, default: "", maxlength: 1000 },
  },
  { versionKey: false, collection: "dpms_change_approvals" }
);
approvalSchema.index({ tenant: 1, approvalId: 1 }, { unique: true });
approvalSchema.index({ tenant: 1, kind: 1, subjectType: 1, subjectCode: 1, status: 1 });
approvalSchema.index({ tenant: 1, kind: 1, batch: 1, metric: 1, status: 1 });
const refuse = (what: string) => Object.assign(new Error(what), { statusCode: 409 });
for (const op of ["deleteOne", "deleteMany", "findOneAndDelete", "replaceOne", "updateMany", "findOneAndUpdate"] as const) {
  approvalSchema.pre(op as "deleteOne", function (next) { next(refuse("Change approvals are history: never deleted or rewritten.")); });
}
/** Only the status and its closing fields may change; what was recorded never does. */
const APPROVAL_CLOSING = new Set(["status", "verifiedByEmail", "verifiedAt", "verifyNote", "usedByEmail", "usedAt", "usedFor", "revokedByEmail", "revokedAt", "revokeReason"]);
approvalSchema.pre("updateOne", function (next) {
  const u = this.getUpdate() as Record<string, Record<string, unknown>> | null;
  const touched = Object.keys({ ...(u?.$set ?? {}), ...(u?.$unset ?? {}) }).filter((k) => !APPROVAL_CLOSING.has(k));
  if (touched.length) return next(refuse(`What a change approval records can't be changed (${touched.join(", ")}).`));
  next();
});
approvalSchema.pre("save", function (next) {
  if (!this.isNew) return next(refuse("Change approvals change only through the service."));
  next();
});
export const DpmsChangeApproval = mongoose.model<IDpmsChangeApproval>("DpmsChangeApproval", approvalSchema);

export const APPROVAL_MODELS = [DpmsChangeApproval] as const;
