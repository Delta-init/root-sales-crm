import mongoose, { Schema, type Types } from "mongoose";

/**
 * DPMS synchronization and audit (Task 001, 2026-12-17).
 *
 * A sync run is one pass over HRMS. Rows it could not take are kept as sync
 * items with a reason ("quarantine") instead of being dropped, and records
 * HRMS stopped returning are listed for review instead of being switched off.
 */

export const SYNC_STATUSES = ["running", "succeeded", "partial", "failed"] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

export interface SyncCounts {
  created: number;
  updated: number;
  unchanged: number;
  quarantined: number;
  /** Rows kept but flagged for somebody to look at (an unresolved department or manager, overlapping history). */
  review: number;
  missing: number;
}

/**
 * The result as people read it (Task 01 review, 2026-12-17): Successful, Successful with warnings, Failed, In
 * progress. A run that finished with rows set aside, rows to review, or counts that don't match HRMS is "with
 * warnings". A run where any company didn't finish is Failed, even though the other companies were updated:
 * calling it a success would hide that part of the organization is out of date.
 */
export const SYNC_OUTCOMES = ["in_progress", "successful", "successful_with_warnings", "failed"] as const;
export type SyncOutcome = (typeof SYNC_OUTCOMES)[number];

export function outcomeOf(run: { status: SyncStatus; outcome?: SyncOutcome | null; counts?: Partial<SyncCounts>; reconciliation?: ReconciliationRow[] }): SyncOutcome {
  if (run.outcome) return run.outcome;
  if (run.status === "running") return "in_progress";
  if (run.status === "failed" || run.status === "partial") return "failed";
  const warned = (run.counts?.quarantined ?? 0) > 0 || (run.counts?.review ?? 0) > 0 || (run.reconciliation ?? []).some((r) => !r.ok);
  return warned ? "successful_with_warnings" : "successful";
}

/** Why a run has warnings, in words. */
export function warningsOf(run: { counts?: Partial<SyncCounts>; reconciliation?: ReconciliationRow[]; failedScopes?: { company: string; message: string }[] }): string[] {
  const out: string[] = [];
  for (const f of run.failedScopes ?? []) out.push(`${f.company} didn't finish: ${f.message}`);
  const q = run.counts?.quarantined ?? 0;
  if (q) out.push(`${q} ${q === 1 ? "row was" : "rows were"} set aside`);
  const r = run.counts?.review ?? 0;
  if (r) out.push(`${r} ${r === 1 ? "row needs" : "rows need"} review`);
  for (const x of run.reconciliation ?? []) {
    if (!x.ok) out.push(`${x.company} ${x.entity}: HRMS has ${x.source}, DPMS has ${x.local}`);
  }
  return out;
}

export interface ReconciliationRow {
  company: string;
  entity: "departments" | "employees";
  source: number;
  local: number;
  ok: boolean;
}

export interface IDpmsSyncRun {
  _id: Types.ObjectId;
  tenant: string;
  source: string;
  mode: "full" | "incremental";
  trigger: "schedule" | "manual" | "startup";
  requestedBy: Types.ObjectId | null;
  requestedByEmail: string;
  idempotencyKey: string | null;
  status: SyncStatus;
  outcome: SyncOutcome | null;
  warnings: string[];
  startedAt: Date;
  heartbeatAt: Date;
  finishedAt: Date | null;
  counts: SyncCounts;
  reconciliation: ReconciliationRow[];
  /** Companies whose checkpoint did not move because a step failed. */
  failedScopes: { company: string; message: string }[];
  message: string;
  correlationId: string;
}

const countsSchema = {
  created: { type: Number, default: 0 },
  updated: { type: Number, default: 0 },
  unchanged: { type: Number, default: 0 },
  quarantined: { type: Number, default: 0 },
  review: { type: Number, default: 0 },
  missing: { type: Number, default: 0 },
};

const syncRunSchema = new Schema<IDpmsSyncRun>(
  {
    tenant: { type: String, required: true },
    source: { type: String, required: true },
    mode: { type: String, enum: ["full", "incremental"], required: true },
    trigger: { type: String, enum: ["schedule", "manual", "startup"], required: true },
    requestedBy: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    requestedByEmail: { type: String, default: "" },
    idempotencyKey: { type: String, default: null },
    status: { type: String, enum: SYNC_STATUSES, default: "running" },
    outcome: { type: String, enum: SYNC_OUTCOMES, default: "in_progress" },
    warnings: { type: [String], default: [] },
    startedAt: { type: Date, required: true },
    heartbeatAt: { type: Date, required: true },
    finishedAt: { type: Date, default: null },
    counts: countsSchema,
    reconciliation: {
      type: [{ _id: false, company: String, entity: String, source: Number, local: Number, ok: Boolean }],
      default: [],
    },
    failedScopes: { type: [{ _id: false, company: String, message: String }], default: [] },
    message: { type: String, default: "" },
    correlationId: { type: String, required: true },
  },
  { versionKey: false, collection: "dpms_sync_runs" }
);
syncRunSchema.index({ tenant: 1, source: 1, startedAt: -1 });
// One run at a time per source: a second start fails on this index rather than racing the first.
syncRunSchema.index(
  { tenant: 1, source: 1 },
  { unique: true, partialFilterExpression: { status: "running" }, name: "one_running_per_source" }
);
syncRunSchema.index(
  { tenant: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } }, name: "idempotency_key" }
);

export const DpmsSyncRun = mongoose.model<IDpmsSyncRun>("DpmsSyncRun", syncRunSchema);

export interface IDpmsSyncItem {
  _id: Types.ObjectId;
  tenant: string;
  source: string;
  entity: "organization" | "department" | "employee" | "history";
  sourceId: string;
  errorCode: string;
  message: string;
  /** open: still a problem; resolved: a later run took the row. */
  status: "open" | "resolved";
  /** Quarantined rows are left out; review rows (NOT_SEEN_IN_SOURCE) were kept as they were. */
  kind: "quarantine" | "review";
  retryCount: number;
  firstRun: Types.ObjectId;
  lastRun: Types.ObjectId;
  firstSeenAt: Date;
  lastSeenAt: Date;
  resolvedAt: Date | null;
}

const syncItemSchema = new Schema<IDpmsSyncItem>(
  {
    tenant: { type: String, required: true },
    source: { type: String, required: true },
    entity: { type: String, enum: ["organization", "department", "employee", "history"], required: true },
    sourceId: { type: String, required: true },
    errorCode: { type: String, required: true },
    message: { type: String, default: "" },
    status: { type: String, enum: ["open", "resolved"], default: "open" },
    kind: { type: String, enum: ["quarantine", "review"], default: "quarantine" },
    retryCount: { type: Number, default: 0 },
    firstRun: { type: Schema.Types.ObjectId, ref: "DpmsSyncRun", required: true },
    lastRun: { type: Schema.Types.ObjectId, ref: "DpmsSyncRun", required: true },
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    resolvedAt: { type: Date, default: null },
  },
  { versionKey: false, collection: "dpms_sync_items" }
);
syncItemSchema.index({ tenant: 1, source: 1, entity: 1, sourceId: 1, errorCode: 1 }, { unique: true });
syncItemSchema.index({ tenant: 1, status: 1, lastSeenAt: -1 });

export const DpmsSyncItem = mongoose.model<IDpmsSyncItem>("DpmsSyncItem", syncItemSchema);

/** Where the next incremental read starts, per company and entity. Moved only after that company's rows are saved. */
export interface IDpmsSyncCheckpoint {
  tenant: string;
  source: string;
  scope: string;
  entity: "employees" | "history";
  cursor: Date;
  run: Types.ObjectId;
}

const checkpointSchema = new Schema<IDpmsSyncCheckpoint>(
  {
    tenant: { type: String, required: true },
    source: { type: String, required: true },
    scope: { type: String, required: true },
    entity: { type: String, enum: ["employees", "history"], required: true },
    cursor: { type: Date, required: true },
    run: { type: Schema.Types.ObjectId, ref: "DpmsSyncRun", required: true },
  },
  { timestamps: true, versionKey: false, collection: "dpms_sync_checkpoints" }
);
checkpointSchema.index({ tenant: 1, source: 1, scope: 1, entity: 1 }, { unique: true });

export const DpmsSyncCheckpoint = mongoose.model<IDpmsSyncCheckpoint>("DpmsSyncCheckpoint", checkpointSchema);

/**
 * The DPMS audit trail. Insert-only: every update and delete is refused at the
 * model, so nothing written through this app can rewrite what happened.
 * Before/after hold only the fields that changed, never email or pay.
 */
export interface IDpmsAudit {
  tenant: string;
  actor: Types.ObjectId | null;
  /** "system" for the sync's own changes. */
  actorLabel: string;
  action: string;
  entityType: string;
  entityId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string;
  correlationId: string;
  at: Date;
}

const auditSchema = new Schema<IDpmsAudit>(
  {
    tenant: { type: String, required: true },
    actor: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    actorLabel: { type: String, default: "" },
    action: { type: String, required: true },
    entityType: { type: String, required: true },
    entityId: { type: String, default: "" },
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null },
    reason: { type: String, default: "" },
    correlationId: { type: String, default: "" },
    at: { type: Date, required: true },
  },
  { versionKey: false, collection: "dpms_audit" }
);
auditSchema.index({ tenant: 1, at: -1 });
auditSchema.index({ tenant: 1, entityType: 1, entityId: 1, at: -1 });
auditSchema.index({ tenant: 1, actor: 1, at: -1 });
auditSchema.index({ tenant: 1, action: 1, at: -1 });

const refuse = (next: (err?: Error) => void) =>
  next(Object.assign(new Error("The DPMS audit trail can't be changed or deleted."), { statusCode: 403 }));
for (const op of ["updateOne", "updateMany", "findOneAndUpdate", "replaceOne", "deleteOne", "deleteMany", "findOneAndDelete"] as const) {
  auditSchema.pre(op, function (next) { refuse(next); });
}
auditSchema.pre("save", function (next) {
  if (!this.isNew) return refuse(next);
  next();
});

export const DpmsAudit = mongoose.model<IDpmsAudit>("DpmsAudit", auditSchema);
