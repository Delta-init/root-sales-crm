import mongoose, { Schema, type Types } from "mongoose";

/*
 * DPMS Task 06 correction A3 (DEP-06): frozen, validated organization snapshots for calculation periods.
 *
 * A snapshot copies what DPMS knew of the HRMS organization for a period at one instant: units and their links,
 * designations, the people, their organization records overlapping the period, and the sync-dated changes. It is
 * validated (no sync in progress or failed, every reference resolves, no overlapping primary records, no cycles) and
 * hashed. A calculation reads the snapshot, never the live organization, so a sync running at the same time, or a
 * partial sync, can't change what it sees. The rows live in parts (at most PART_ROWS each), and the header is written
 * last: a snapshot interrupted while it was being written has no header and is never read.
 */
export const ORG_SNAPSHOT_STATUSES = ["VALIDATED", "REJECTED"] as const;
export const ORG_SNAPSHOT_KINDS = ["units", "links", "designations", "employees", "assignments", "observed"] as const;
export type OrgSnapshotKind = (typeof ORG_SNAPSHOT_KINDS)[number];
export const PART_ROWS = 2000;

export interface IDpmsOrgSnapshot {
  _id: Types.ObjectId; tenant: string; snapshotId: string;
  periodFrom: string; periodTo: string;
  /** The instant DPMS's records were read "as known". */
  takenAt: Date;
  status: (typeof ORG_SNAPSHOT_STATUSES)[number];
  problems: string[]; warnings: string[];
  counts: Record<OrgSnapshotKind, number>;
  parts: number;
  /** The sync state when taken: the latest run and whether one was running. */
  sync: { lastRunId: string | null; lastStatus: string | null; lastFinishedAt: Date | null; running: boolean; failedCompanies: string[] };
  hash: string;
  reason: string; takenByEmail: string;
  createdAt: Date;
}
const snapshotSchema = new Schema<IDpmsOrgSnapshot>(
  {
    tenant: { type: String, required: true },
    snapshotId: { type: String, required: true },
    periodFrom: { type: String, required: true },
    periodTo: { type: String, required: true },
    takenAt: { type: Date, required: true },
    status: { type: String, enum: ORG_SNAPSHOT_STATUSES, required: true },
    problems: { type: [String], default: [] },
    warnings: { type: [String], default: [] },
    counts: { type: Schema.Types.Mixed, required: true },
    parts: { type: Number, required: true },
    sync: { type: Schema.Types.Mixed, required: true },
    hash: { type: String, required: true },
    reason: { type: String, default: "" },
    takenByEmail: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: "dpms_org_snapshots", minimize: false }
);
snapshotSchema.index({ tenant: 1, snapshotId: 1 }, { unique: true });
snapshotSchema.index({ tenant: 1, periodFrom: 1, periodTo: 1, status: 1, takenAt: -1 });

export interface IDpmsOrgSnapshotPart { _id: Types.ObjectId; tenant: string; snapshotId: string; kind: OrgSnapshotKind; seq: number; rows: unknown[] }
const partSchema = new Schema<IDpmsOrgSnapshotPart>(
  {
    tenant: { type: String, required: true },
    snapshotId: { type: String, required: true },
    kind: { type: String, enum: ORG_SNAPSHOT_KINDS, required: true },
    seq: { type: Number, required: true },
    rows: { type: [Schema.Types.Mixed], default: [] },
  },
  { versionKey: false, collection: "dpms_org_snapshot_parts", minimize: false }
);
partSchema.index({ tenant: 1, snapshotId: 1, kind: 1, seq: 1 }, { unique: true });

const refuse = () => Object.assign(new Error("A frozen organization snapshot never changes"), { statusCode: 409 });
for (const schema of [snapshotSchema, partSchema] as Schema[]) {
  for (const op of ["updateOne", "updateMany", "deleteOne", "deleteMany", "findOneAndUpdate", "findOneAndDelete", "replaceOne"] as const) {
    schema.pre(op as "updateOne", function (next) { next(refuse()); });
  }
  schema.pre("save", function (next) { if (!this.isNew) return next(refuse()); next(); });
}
export const DpmsOrgSnapshot = mongoose.model<IDpmsOrgSnapshot>("DpmsOrgSnapshot", snapshotSchema);
export const DpmsOrgSnapshotPart = mongoose.model<IDpmsOrgSnapshotPart>("DpmsOrgSnapshotPart", partSchema);

/**
 * Task 07 A5: the evidence that a validated organization snapshot is fit for official results. Recorded by one person
 * against a completed HRMS sync and the snapshot's own counts, and approved by a different person with a reference.
 * Only an APPROVED record makes a snapshot officially usable; an environment variable never does.
 */
export interface IDpmsOrgEvidence {
  _id: Types.ObjectId; tenant: string; snapshotId: string;
  status: "RECORDED" | "APPROVED" | "REJECTED";
  syncRunId: string; syncStatus: string; syncFinishedAt: Date | null;
  checks: { people: number; records: number; reconciledWith: string; notes: string };
  recordedByEmail: string; recordedAt: Date;
  approvedByEmail: string; approvedAt: Date | null; approvalRef: string; decisionNote: string;
  revision: number;
}
const evidenceSchema = new Schema<IDpmsOrgEvidence>(
  {
    tenant: { type: String, required: true }, snapshotId: { type: String, required: true },
    status: { type: String, enum: ["RECORDED", "APPROVED", "REJECTED"], default: "RECORDED" },
    syncRunId: { type: String, required: true }, syncStatus: { type: String, required: true }, syncFinishedAt: { type: Date, default: null },
    checks: { people: { type: Number, default: 0 }, records: { type: Number, default: 0 }, reconciledWith: { type: String, default: "", maxlength: 300 }, notes: { type: String, default: "", maxlength: 1000 } },
    recordedByEmail: { type: String, required: true }, recordedAt: { type: Date, default: () => new Date() },
    approvedByEmail: { type: String, default: "" }, approvedAt: { type: Date, default: null }, approvalRef: { type: String, default: "", maxlength: 200 }, decisionNote: { type: String, default: "", maxlength: 1000 },
    revision: { type: Number, default: 1 },
  },
  { versionKey: false, collection: "dpms_org_snapshot_evidence" }
);
evidenceSchema.index({ tenant: 1, snapshotId: 1 }, { unique: true });
for (const op of ["deleteOne", "deleteMany", "findOneAndDelete", "replaceOne", "updateMany"] as const) {
  evidenceSchema.pre(op as "deleteOne", function (next) { next(Object.assign(new Error("Snapshot evidence is never deleted or rewritten"), { statusCode: 409 })); });
}
export const DpmsOrgEvidence = mongoose.model<IDpmsOrgEvidence>("DpmsOrgEvidence", evidenceSchema);
export const ORG_SNAPSHOT_MODELS = [DpmsOrgSnapshot, DpmsOrgSnapshotPart, DpmsOrgEvidence] as const;
