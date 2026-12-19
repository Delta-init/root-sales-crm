import mongoose, { Schema, type Types } from "mongoose";

/*
 * DPMS Task 07: the automated KPI calculation engine.
 *
 * A run (DpmsCalcRun) calculates one period at one level for a set of entities. It is queued, claimed by a worker
 * under a lease it keeps alive with a heartbeat, and finished by one document update: its results become visible
 * only when the run is COMPLETED, all at once, never in part. A result (DpmsCalcResult) is written once and never
 * changed; recalculation is a new run whose results are new revisions. The current result of an entity for a period
 * is the one from the latest completed run that calculated it; every older one is superseded, and kept.
 *
 * A frozen plan (DpmsCalcPlan) is the exact resolved plan a result was calculated from, kept once per plan hash.
 * Schedules (DpmsCalcSchedule) are configuration only: they are disabled when created, and nothing runs them unless
 * the scheduler is switched on for the environment (DPMS_CALC_SCHEDULER=on), which no environment does by default.
 */

export const CALC_ENGINE_VERSION = "DPMS-CALC-1.0.0";
export const CALC_RUN_STATUSES = ["QUEUED", "RUNNING", "COMPLETED", "FAILED", "CANCELLED"] as const;
export type CalcRunStatus = (typeof CALC_RUN_STATUSES)[number];
export const CALC_RUN_KINDS = ["MANUAL", "BULK", "SCHEDULED", "HISTORICAL", "AFFECTED"] as const;
export type CalcRunKind = (typeof CALC_RUN_KINDS)[number];
/** LIVE: monitoring of a period in progress, never official. PERIOD_END: the calculation of a closed period. */
export const CALC_MODES = ["LIVE", "PERIOD_END"] as const;
export type CalcMode = (typeof CALC_MODES)[number];
export const CALC_LEVELS = ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"] as const;
export type CalcLevel = (typeof CALC_LEVELS)[number];
/** Result states. PENDING and CALCULATING are an entity's state while its run waits or runs; SUPERSEDED is computed. */
export const CALC_RESULT_STATES = ["CALCULATED", "PROVISIONAL", "INCOMPLETE", "BLOCKED", "FAILED"] as const;
export type CalcResultState = (typeof CALC_RESULT_STATES)[number];
export const CALC_STATES = ["PENDING", "CALCULATING", ...CALC_RESULT_STATES, "SUPERSEDED"] as const;
export const PRORATE_BASES = ["CALENDAR_DAYS", "WORKING_DAYS"] as const;
export type ProrateBasis = (typeof PRORATE_BASES)[number];

const refuse = (what: string) => () => Object.assign(new Error(what), { statusCode: 409 });
function immutable(schema: Schema, what: string) {
  for (const op of ["updateOne", "updateMany", "deleteOne", "deleteMany", "findOneAndUpdate", "findOneAndDelete", "replaceOne"] as const) {
    schema.pre(op as "updateOne", function (next) { next(refuse(what)()); });
  }
  schema.pre("save", function (next) { if (!this.isNew) return next(refuse(what)()); next(); });
}

/* ── Runs ─────────────────────────────────────────────────────────────────── */

export interface IDpmsCalcRun {
  _id: Types.ObjectId; tenant: string;
  runId: string;
  /** Creation order: decides which result is current when two runs calculated the same entity and period. */
  runSeq: number;
  kind: CalcRunKind; mode: CalcMode; level: CalcLevel;
  periodType: string; periodFrom: string; periodTo: string; periodKey: string;
  /** The scope asked for, and the entities it resolved to when the run was created (the requester's own excluded). */
  scope: { company: Types.ObjectId | null; department: Types.ObjectId | null; entities: Types.ObjectId[] | null };
  entities: Types.ObjectId[];
  excludedSelf: Types.ObjectId | null;
  /** Companies and departments the entities belonged to in the period: who may see the run. */
  scopeCompanies: Types.ObjectId[]; scopeDepartments: Types.ObjectId[];
  /** Pinned at creation: prorating, and the time zone the period's days are in (from the policy). */
  options: { prorateBasis: ProrateBasis; timeZone?: string };
  status: CalcRunStatus;
  /** Set only while QUEUED or RUNNING: two runs for the same level, period, mode and scope can't be active at once. */
  activeLock: string | null;
  idempotencyKey: string | null; requestHash: string;
  /** Pinned when the run is created, so a queued run reproduces what was asked for. */
  dataSeq: number; knownAt: Date;
  orgSnapshotId: string | null;
  engineVersion: string;
  progress: { total: number; done: number; skipped: number; failed: number; byState: Record<string, number>; skippedByReason: Record<string, number> };
  lease: { owner: string | null; until: Date | null };
  heartbeatAt: Date | null; attempts: number; maxAttempts: number;
  cancelRequested: boolean; cancelledByEmail: string; cancelReason: string;
  error: string;
  /** Recalculation: the run this one recalculates, and why (source corrections, org or KPI changes). */
  recalcOf: string | null; causes: { kind: string; detail: string; entities: number }[];
  scheduleId: string | null;
  requestedByEmail: string; requestedById: string | null; reason: string;
  queuedAt: Date; startedAt: Date | null; finishedAt: Date | null; completedAt: Date | null;
  durationMs: number | null;
  createdAt: Date; updatedAt: Date;
}
const runSchema = new Schema<IDpmsCalcRun>(
  {
    tenant: { type: String, required: true },
    runId: { type: String, required: true },
    runSeq: { type: Number, required: true },
    kind: { type: String, enum: CALC_RUN_KINDS, required: true },
    mode: { type: String, enum: CALC_MODES, required: true },
    level: { type: String, enum: CALC_LEVELS, required: true },
    periodType: { type: String, required: true },
    periodFrom: { type: String, required: true },
    periodTo: { type: String, required: true },
    periodKey: { type: String, required: true },
    scope: { type: Schema.Types.Mixed, required: true },
    entities: { type: [Schema.Types.ObjectId], default: [] },
    excludedSelf: { type: Schema.Types.ObjectId, default: null },
    scopeCompanies: { type: [Schema.Types.ObjectId], default: [] },
    scopeDepartments: { type: [Schema.Types.ObjectId], default: [] },
    options: { type: Schema.Types.Mixed, required: true },
    status: { type: String, enum: CALC_RUN_STATUSES, required: true },
    activeLock: { type: String, default: null },
    idempotencyKey: { type: String, default: null },
    requestHash: { type: String, required: true },
    dataSeq: { type: Number, required: true },
    knownAt: { type: Date, required: true },
    orgSnapshotId: { type: String, default: null },
    engineVersion: { type: String, required: true },
    progress: { type: Schema.Types.Mixed, required: true },
    lease: { type: Schema.Types.Mixed, default: () => ({ owner: null, until: null }) },
    heartbeatAt: { type: Date, default: null },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 3 },
    cancelRequested: { type: Boolean, default: false },
    cancelledByEmail: { type: String, default: "" },
    cancelReason: { type: String, default: "" },
    error: { type: String, default: "" },
    recalcOf: { type: String, default: null },
    causes: { type: Schema.Types.Mixed, default: () => [] },
    scheduleId: { type: String, default: null },
    requestedByEmail: { type: String, required: true },
    requestedById: { type: String, default: null },
    reason: { type: String, default: "" },
    queuedAt: { type: Date, required: true },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    durationMs: { type: Number, default: null },
  },
  { timestamps: true, versionKey: false, collection: "dpms_calc_runs", minimize: false }
);
runSchema.index({ tenant: 1, runId: 1 }, { unique: true });
runSchema.index({ tenant: 1, runSeq: 1 }, { unique: true });
runSchema.index({ tenant: 1, activeLock: 1 }, { unique: true, partialFilterExpression: { activeLock: { $type: "string" } } });
runSchema.index({ tenant: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } });
runSchema.index({ tenant: 1, status: 1, queuedAt: 1 });
runSchema.index({ tenant: 1, periodFrom: 1, periodTo: 1, level: 1, mode: 1, status: 1, runSeq: -1 });
runSchema.index({ tenant: 1, scopeCompanies: 1, createdAt: -1 });
runSchema.index({ tenant: 1, scopeDepartments: 1, createdAt: -1 });
runSchema.pre(["deleteOne", "deleteMany", "findOneAndDelete", "replaceOne"] as unknown as "deleteOne", function (next) { next(refuse("A calculation run is never deleted")()); });
export const DpmsCalcRun = mongoose.model<IDpmsCalcRun>("DpmsCalcRun", runSchema);

/* ── Results ──────────────────────────────────────────────────────────────── */

export interface CalcItem {
  kpi: string; kpiVersionId: string; name: string; category: string; mandatory: boolean;
  weight: string; maxPoints: string;
  target: { value: string | null; state: string; source: string; prorated: string | null; reasons: string[] };
  inputs: Record<string, unknown>;
  result: { value: string | null; state: string; reasons: string[] };
  points: string | null; unroundedPoints: string | null; achievement: string | null; capped: string | null;
  /** points ÷ maxPoints, before the weight. */
  normalized: string | null;
  /** normalized × weight: this KPI's share of the plan's 100. */
  contribution: string | null;
  state: string; included: "SCORED" | "MISSING" | "NOT_APPLICABLE" | "BLOCKED";
  official: { eligible: boolean; reasons: string[] };
  explanation: string[]; steps: unknown[];
}
export interface CalcPlanPart {
  templateCode: string; templateVersionId: string | null; ruleVersionId: string; role: string; allocationPercent: string;
  items: CalcItem[];
  /** 0–100 before allocation; null when the plan can't be scored. */
  score: string | null; weightWithData: string; weightTotal: string; redistributed: boolean; state: string; reasons: string[];
}
export interface CalcSegment {
  from: string; to: string; days: number; eligibleDays: number; share: string | null; planState: string;
  org: unknown; policyKey: string | null; scored: boolean;
  plans: CalcPlanPart[];
  /** Allocations applied: 0–100. */
  score: string | null; reasons: string[];
}

export interface IDpmsCalcResult {
  _id: Types.ObjectId; tenant: string;
  runId: string; runSeq: number; mode: CalcMode;
  entityType: CalcLevel; entity: Types.ObjectId; entityLabel: string; employeeCode: string;
  company: Types.ObjectId | null; department: Types.ObjectId | null;
  scopeCompanies: Types.ObjectId[]; scopeDepartments: Types.ObjectId[];
  periodType: string; periodFrom: string; periodTo: string; periodKey: string;
  state: CalcResultState;
  official: { eligible: boolean; reasons: string[] };
  score: { unrounded: string | null; rounded: string | null; grade: string | null; gradeLabel: string | null; minScore: number; maxScore: number; precision: number; rounding: string; gradeOn: string; clamped: string | null; coverage: string | null };
  segments: CalcSegment[];
  /** Task 07 A2: which days of the period were assessable, which were scored, and why the others weren't. */
  dayCoverage?: { periodDays: number; assessableDays: number; scoredDays: number; excluded: { from: string; to: string; days: number; reason: string }[] };
  /** Task 07 A7: how a period spanning several policy versions was graded. */
  grading?: { rule: "POLICY_AT_PERIOD_END"; policies: string[]; approved: boolean };
  reasons: string[];
  limitations: string[];
  references: {
    frozenPlanHash: string | null; officialPlanSnapshotId: string | null; orgSnapshotId: string | null; dataSeq: number; knownAt: string;
    kpiVersions: string[]; templateVersions: string[]; policies: string[]; assignmentRules: string[]; overrides: string[];
    prorateBasis: ProrateBasis; timeZone?: string;
  };
  engineVersion: string; hash: string; durationMs: number;
  createdAt: Date;
}
const resultSchema = new Schema<IDpmsCalcResult>(
  {
    tenant: { type: String, required: true },
    runId: { type: String, required: true },
    runSeq: { type: Number, required: true },
    mode: { type: String, enum: CALC_MODES, required: true },
    entityType: { type: String, enum: CALC_LEVELS, required: true },
    entity: { type: Schema.Types.ObjectId, required: true },
    entityLabel: { type: String, default: "" },
    employeeCode: { type: String, default: "" },
    company: { type: Schema.Types.ObjectId, default: null },
    department: { type: Schema.Types.ObjectId, default: null },
    scopeCompanies: { type: [Schema.Types.ObjectId], default: [] },
    scopeDepartments: { type: [Schema.Types.ObjectId], default: [] },
    periodType: { type: String, required: true },
    periodFrom: { type: String, required: true },
    periodTo: { type: String, required: true },
    periodKey: { type: String, required: true },
    state: { type: String, enum: CALC_RESULT_STATES, required: true },
    official: { type: Schema.Types.Mixed, required: true },
    score: { type: Schema.Types.Mixed, required: true },
    segments: { type: Schema.Types.Mixed, default: () => [] },
    reasons: { type: [String], default: [] },
    limitations: { type: [String], default: [] },
    dayCoverage: { type: Schema.Types.Mixed, default: null },
    grading: { type: Schema.Types.Mixed, default: null },
    references: { type: Schema.Types.Mixed, required: true },
    engineVersion: { type: String, required: true },
    hash: { type: String, required: true },
    durationMs: { type: Number, default: 0 },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: "dpms_calc_results", minimize: false }
);
// One result per run and entity: a recovered run resumes where it stopped and never writes an entity twice.
resultSchema.index({ tenant: 1, runId: 1, entity: 1 }, { unique: true });
resultSchema.index({ tenant: 1, runId: 1, state: 1, entityLabel: 1 });
// The current result: the latest committed run per entity, period, level and mode.
resultSchema.index({ tenant: 1, entityType: 1, periodFrom: 1, periodTo: 1, mode: 1, entity: 1, runSeq: -1 });
resultSchema.index({ tenant: 1, entity: 1, runSeq: -1 });
// Two multikey arrays can't share one index: one each.
resultSchema.index({ tenant: 1, scopeCompanies: 1, runSeq: -1 });
resultSchema.index({ tenant: 1, scopeDepartments: 1, runSeq: -1 });
immutable(resultSchema, "A calculation result never changes: recalculate to make a new revision");
export const DpmsCalcResult = mongoose.model<IDpmsCalcResult>("DpmsCalcResult", resultSchema);

/* ── Frozen plans ─────────────────────────────────────────────────────────── */

export interface IDpmsCalcPlan { _id: Types.ObjectId; tenant: string; hash: string; subject: Types.ObjectId; periodFrom: string; periodTo: string; plan: unknown; createdAt: Date }
const planSchema = new Schema<IDpmsCalcPlan>(
  {
    tenant: { type: String, required: true },
    hash: { type: String, required: true },
    subject: { type: Schema.Types.ObjectId, required: true },
    periodFrom: { type: String, required: true },
    periodTo: { type: String, required: true },
    plan: { type: Schema.Types.Mixed, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: "dpms_calc_plans", minimize: false }
);
planSchema.index({ tenant: 1, hash: 1 }, { unique: true });
planSchema.index({ tenant: 1, subject: 1, periodFrom: 1 });
immutable(planSchema, "A frozen calculation plan never changes");
export const DpmsCalcPlan = mongoose.model<IDpmsCalcPlan>("DpmsCalcPlan", planSchema);

/* ── Schedules ────────────────────────────────────────────────────────────── */

export const SCHEDULE_FREQUENCIES = ["DAILY", "WEEKLY", "MONTHLY"] as const;
export interface IDpmsCalcSchedule {
  _id: Types.ObjectId; tenant: string; scheduleId: string; name: string;
  /** Never true when created. Even when true, nothing runs unless the environment's scheduler is on. */
  enabled: boolean;
  frequency: (typeof SCHEDULE_FREQUENCIES)[number];
  /** Local hour (0–23) in the time zone. */
  atHour: number; timeZone: string;
  periodType: string; mode: CalcMode; level: CalcLevel;
  scope: { company: Types.ObjectId | null; department: Types.ObjectId | null };
  lastRunAt: Date | null; lastRunId: string | null; lastPeriodKey: string | null;
  createdByEmail: string; updatedByEmail: string; revision: number;
  createdAt: Date; updatedAt: Date;
}
const scheduleSchema = new Schema<IDpmsCalcSchedule>(
  {
    tenant: { type: String, required: true },
    scheduleId: { type: String, required: true },
    name: { type: String, required: true },
    enabled: { type: Boolean, default: false },
    frequency: { type: String, enum: SCHEDULE_FREQUENCIES, required: true },
    atHour: { type: Number, min: 0, max: 23, default: 2 },
    timeZone: { type: String, default: "Asia/Dubai" },
    periodType: { type: String, required: true },
    mode: { type: String, enum: CALC_MODES, required: true },
    level: { type: String, enum: CALC_LEVELS, required: true },
    scope: { type: Schema.Types.Mixed, default: () => ({ company: null, department: null }) },
    lastRunAt: { type: Date, default: null },
    lastRunId: { type: String, default: null },
    lastPeriodKey: { type: String, default: null },
    createdByEmail: { type: String, required: true },
    updatedByEmail: { type: String, default: "" },
    revision: { type: Number, default: 1 },
  },
  { timestamps: true, versionKey: false, collection: "dpms_calc_schedules", minimize: false }
);
scheduleSchema.index({ tenant: 1, scheduleId: 1 }, { unique: true });
scheduleSchema.index({ tenant: 1, enabled: 1 });
export const DpmsCalcSchedule = mongoose.model<IDpmsCalcSchedule>("DpmsCalcSchedule", scheduleSchema);

export const CALC_MODELS = [DpmsCalcRun, DpmsCalcResult, DpmsCalcPlan, DpmsCalcSchedule] as const;
