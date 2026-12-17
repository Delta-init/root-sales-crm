import mongoose, { Schema, type Types } from "mongoose";

/**
 * DPMS organization structure (Task 001, 2026-12-17).
 *
 * A read-only projection of the companies and departments HRMS already keeps,
 * plus the one Group node above them, which HRMS has no record for. Nothing
 * here is typed in by hand: HRMS stays the master, and these rows say where
 * each record came from (`sourceSystem` + `sourceId`) so a re-run of the sync
 * finds the same row instead of making a second one.
 *
 * Records are never deleted. One that HRMS stops returning gets `missingSince`
 * and stays as it was until somebody confirms what happened to it.
 */

export const UNIT_TYPES = ["GROUP", "COMPANY", "BRANCH", "BUSINESS_UNIT", "DEPARTMENT", "SUBDEPARTMENT", "TEAM"] as const;
export type UnitType = (typeof UNIT_TYPES)[number];

/** Which types may sit directly under which. Branch, business unit and subdepartment are optional levels. */
export const ALLOWED_PARENTS: Record<UnitType, UnitType[]> = {
  GROUP: [],
  COMPANY: ["GROUP"],
  BRANCH: ["COMPANY"],
  BUSINESS_UNIT: ["COMPANY", "BRANCH"],
  DEPARTMENT: ["COMPANY", "BRANCH", "BUSINESS_UNIT"],
  SUBDEPARTMENT: ["DEPARTMENT"],
  TEAM: ["DEPARTMENT", "SUBDEPARTMENT", "COMPANY"],
};

export interface IDpmsOrgUnit {
  _id: Types.ObjectId;
  tenant: string;
  /** "hrms" for records read from HRMS, "hrms-team" for teams built from HRMS's team values, "dpms" for the Group. */
  sourceSystem: string;
  sourceId: string;
  type: UnitType;
  name: string;
  code: string;
  status: "active" | "inactive";
  /** Company settings HRMS holds, used later as the company's defaults. */
  currency?: string;
  timeZone?: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  /** Set when a full read of HRMS no longer returns it. Cleared when it comes back. */
  missingSince: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const orgUnitSchema = new Schema<IDpmsOrgUnit>(
  {
    tenant: { type: String, required: true },
    sourceSystem: { type: String, required: true },
    sourceId: { type: String, required: true },
    type: { type: String, enum: UNIT_TYPES, required: true },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    code: { type: String, trim: true, maxlength: 40, default: "" },
    status: { type: String, enum: ["active", "inactive"], default: "active" },
    currency: { type: String, trim: true, uppercase: true, maxlength: 6 },
    timeZone: { type: String, trim: true, maxlength: 60 },
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    missingSince: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, collection: "dpms_org_units" }
);
orgUnitSchema.index({ tenant: 1, sourceSystem: 1, type: 1, sourceId: 1 }, { unique: true });
orgUnitSchema.index({ tenant: 1, type: 1, status: 1 });

export const DpmsOrgUnit = mongoose.model<IDpmsOrgUnit>("DpmsOrgUnit", orgUnitSchema);

export interface IDpmsOrgLink {
  _id: Types.ObjectId;
  tenant: string;
  parent: Types.ObjectId;
  child: Types.ObjectId;
  /** Half-open: [validFrom, validTo). A null validTo is the current link. */
  validFrom: Date;
  validTo: Date | null;
  /** True while validTo is null; kept so the one-open-parent rule can be a unique index. */
  isOpen: boolean;
  primary: boolean;
  recordedAt: Date;
}

const orgLinkSchema = new Schema<IDpmsOrgLink>(
  {
    tenant: { type: String, required: true },
    parent: { type: Schema.Types.ObjectId, ref: "DpmsOrgUnit", required: true },
    child: { type: Schema.Types.ObjectId, ref: "DpmsOrgUnit", required: true },
    validFrom: { type: Date, required: true },
    validTo: { type: Date, default: null },
    isOpen: { type: Boolean, required: true },
    primary: { type: Boolean, default: true },
    recordedAt: { type: Date, required: true },
  },
  { versionKey: false, collection: "dpms_org_links" }
);
orgLinkSchema.index({ tenant: 1, child: 1, validFrom: -1 });
orgLinkSchema.index({ tenant: 1, parent: 1, validTo: 1 });
// At most one open primary parent per unit. Overlaps in the past are refused in code (orgLinks.ts).
orgLinkSchema.index(
  { tenant: 1, child: 1 },
  { unique: true, partialFilterExpression: { isOpen: true, primary: true }, name: "one_open_primary_parent" }
);

export const DpmsOrgLink = mongoose.model<IDpmsOrgLink>("DpmsOrgLink", orgLinkSchema);
