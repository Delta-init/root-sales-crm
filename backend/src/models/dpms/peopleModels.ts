import mongoose, { Schema, type Types } from "mongoose";

/**
 * DPMS people (Task 001, 2026-12-17): who works here, and where each person
 * sat over time.
 *
 * `DpmsEmployee` is a reference to the HRMS employee, not a copy of the HR
 * file: name, code, work email and status, no salary, bank or ID numbers.
 * `DpmsAssignment` is the dated history the performance system reads "as of" a
 * day: which company, department, team, designation and manager. It is rebuilt
 * from HRMS's own employment history (`DpmsHistoryRaw`, the staged rows) and
 * never invented: before the first HRMS row there is simply no assignment, and
 * `coverageFrom` says where the record starts.
 */

export interface IDpmsEmployee {
  _id: Types.ObjectId;
  tenant: string;
  sourceSystem: string;
  sourceId: string;
  company: Types.ObjectId;
  employeeCode: string;
  name: string;
  /** Work email, the key every Delta system matches people on. Not written to the DPMS audit. */
  email: string;
  employmentStatus: string;
  joiningDate: Date | null;
  /** HRMS's current values, kept to fill the open assignment where HRMS has no history row. */
  current: {
    departmentSourceId: string | null;
    designation: string;
    managerSourceId: string | null;
  };
  /** The first day DPMS has a dated record for. Nothing earlier is assumed. */
  coverageFrom: Date | null;
  sourceUpdatedAt: Date | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  missingSince: Date | null;
}

const employeeSchema = new Schema<IDpmsEmployee>(
  {
    tenant: { type: String, required: true },
    sourceSystem: { type: String, required: true },
    sourceId: { type: String, required: true },
    company: { type: Schema.Types.ObjectId, ref: "DpmsOrgUnit", required: true },
    employeeCode: { type: String, trim: true, maxlength: 40, default: "" },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    email: { type: String, trim: true, lowercase: true, maxlength: 200, default: "" },
    employmentStatus: { type: String, trim: true, maxlength: 40, default: "active" },
    joiningDate: { type: Date, default: null },
    current: {
      departmentSourceId: { type: String, default: null },
      designation: { type: String, trim: true, maxlength: 120, default: "" },
      managerSourceId: { type: String, default: null },
    },
    coverageFrom: { type: Date, default: null },
    sourceUpdatedAt: { type: Date, default: null },
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    missingSince: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, collection: "dpms_employees" }
);
employeeSchema.index({ tenant: 1, sourceSystem: 1, sourceId: 1 }, { unique: true });
employeeSchema.index({ tenant: 1, company: 1, employmentStatus: 1 });
employeeSchema.index({ tenant: 1, name: 1 });

export const DpmsEmployee = mongoose.model<IDpmsEmployee>("DpmsEmployee", employeeSchema);

/**
 * Designations and cadres. HRMS keeps designation as free text on the
 * employee, so the sync turns each distinct spelling into one reference with a
 * code (`slug`), keeping the spellings it has seen. Cadre has no source yet:
 * the collection exists so the assignment can point at one once HR names it.
 */
export interface IDpmsReference {
  _id: Types.ObjectId;
  tenant: string;
  code: string;
  name: string;
  track: string;
  status: "active" | "inactive";
  aliases: string[];
  sourceSystem: string;
}

const referenceSchema = (collection: string) => {
  const s = new Schema<IDpmsReference>(
    {
      tenant: { type: String, required: true },
      code: { type: String, required: true, trim: true, maxlength: 80 },
      name: { type: String, required: true, trim: true, maxlength: 120 },
      track: { type: String, trim: true, maxlength: 60, default: "" },
      status: { type: String, enum: ["active", "inactive"], default: "active" },
      aliases: { type: [String], default: [] },
      sourceSystem: { type: String, default: "hrms" },
    },
    { timestamps: true, versionKey: false, collection }
  );
  s.index({ tenant: 1, code: 1 }, { unique: true });
  return s;
};

export const DpmsDesignation = mongoose.model<IDpmsReference>("DpmsDesignation", referenceSchema("dpms_designations"));
export const DpmsCadre = mongoose.model<IDpmsReference>("DpmsCadre", referenceSchema("dpms_cadres"));

/** HRMS employment-history rows as they arrived — the staging the assignments are rebuilt from. */
export interface IDpmsHistoryRaw {
  _id: Types.ObjectId;
  tenant: string;
  sourceSystem: string;
  sourceId: string;
  companySourceId: string;
  employeeSourceId: string;
  kind: "company" | "department" | "designation" | "team" | "manager";
  value: string;
  departmentSourceId: string | null;
  managerSourceId: string | null;
  from: Date;
  to: Date | null;
  sourceUpdatedAt: Date | null;
}

const historyRawSchema = new Schema<IDpmsHistoryRaw>(
  {
    tenant: { type: String, required: true },
    sourceSystem: { type: String, required: true },
    sourceId: { type: String, required: true },
    /** Empty on rows DPMS wrote from what it observed, which belong to no one HRMS company feed. */
    companySourceId: { type: String, default: "" },
    employeeSourceId: { type: String, required: true },
    kind: { type: String, enum: ["company", "department", "designation", "team", "manager"], required: true },
    value: { type: String, trim: true, maxlength: 200, default: "" },
    departmentSourceId: { type: String, default: null },
    managerSourceId: { type: String, default: null },
    from: { type: Date, required: true },
    to: { type: Date, default: null },
    sourceUpdatedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, collection: "dpms_history_raw" }
);
historyRawSchema.index({ tenant: 1, sourceSystem: 1, sourceId: 1 }, { unique: true });
historyRawSchema.index({ tenant: 1, employeeSourceId: 1, kind: 1, from: 1 });

export const DpmsHistoryRaw = mongoose.model<IDpmsHistoryRaw>("DpmsHistoryRaw", historyRawSchema);

export interface IDpmsAssignment {
  _id: Types.ObjectId;
  tenant: string;
  employee: Types.ObjectId;
  company: Types.ObjectId;
  branch: Types.ObjectId | null;
  businessUnit: Types.ObjectId | null;
  department: Types.ObjectId | null;
  team: Types.ObjectId | null;
  designation: Types.ObjectId | null;
  cadre: Types.ObjectId | null;
  /** The manager's DpmsEmployee. */
  manager: Types.ObjectId | null;
  /** Half-open: [validFrom, validTo). */
  validFrom: Date;
  validTo: Date | null;
  primary: boolean;
  /** Share of time for somebody split across units; null means all of it. */
  allocation: number | null;
  /** When DPMS recorded this, as against when it took effect — what a retroactive HRMS correction needs. */
  recordedAt: Date;
  /** Set, never deleted, when a later sync no longer derives this row (HRMS corrected its history). */
  supersededAt: Date | null;
  source: string;
}

const assignmentSchema = new Schema<IDpmsAssignment>(
  {
    tenant: { type: String, required: true },
    employee: { type: Schema.Types.ObjectId, ref: "DpmsEmployee", required: true },
    company: { type: Schema.Types.ObjectId, ref: "DpmsOrgUnit", required: true },
    branch: { type: Schema.Types.ObjectId, ref: "DpmsOrgUnit", default: null },
    businessUnit: { type: Schema.Types.ObjectId, ref: "DpmsOrgUnit", default: null },
    department: { type: Schema.Types.ObjectId, ref: "DpmsOrgUnit", default: null },
    team: { type: Schema.Types.ObjectId, ref: "DpmsOrgUnit", default: null },
    designation: { type: Schema.Types.ObjectId, ref: "DpmsDesignation", default: null },
    cadre: { type: Schema.Types.ObjectId, ref: "DpmsCadre", default: null },
    manager: { type: Schema.Types.ObjectId, ref: "DpmsEmployee", default: null },
    validFrom: { type: Date, required: true },
    validTo: { type: Date, default: null },
    primary: { type: Boolean, default: true },
    allocation: { type: Number, min: 0, max: 1, default: null },
    recordedAt: { type: Date, required: true },
    supersededAt: { type: Date, default: null },
    source: { type: String, default: "hrms" },
  },
  { timestamps: true, versionKey: false, collection: "dpms_assignments" }
);
assignmentSchema.index({ tenant: 1, employee: 1, validFrom: 1 });
assignmentSchema.index({ tenant: 1, company: 1, department: 1, validFrom: 1 });
assignmentSchema.index({ tenant: 1, manager: 1 });

export const DpmsAssignment = mongoose.model<IDpmsAssignment>("DpmsAssignment", assignmentSchema);
