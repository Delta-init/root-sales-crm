import type { PolicyConfig, PolicyOverride } from "./types.js";

/**
 * The proposed defaults (Task 02 brief). Configurable, not HR policy: they are what a new group draft starts from,
 * and nothing applies until a version is published.
 */
export const DEFAULT_BANDS = [
  { code: "A+", label: "Outstanding", description: "95 to 100", color: "#047857", minScore: 95 },
  { code: "A", label: "Excellent", description: "90 to below 95", color: "#16A34A", minScore: 90 },
  { code: "B+", label: "Very Good", description: "80 to below 90", color: "#65A30D", minScore: 80 },
  { code: "B", label: "Good", description: "70 to below 80", color: "#CA8A04", minScore: 70 },
  { code: "C", label: "Needs Improvement", description: "60 to below 70", color: "#EA580C", minScore: 60 },
  { code: "D", label: "Poor", description: "50 to below 60", color: "#DC2626", minScore: 50 },
  { code: "F", label: "Unsatisfactory", description: "0 to below 50", color: "#7F1D1D", minScore: 0 },
];

export const DEFAULT_POLICY: PolicyConfig = {
  general: {
    assessmentFrequency: "MONTHLY",
    calculationFrequency: "DAILY",
    financialYearStart: "01-01",
    timeZone: null,
    currency: null,
    displayPrecision: 2,
    approvalRequired: true,
    lockingEnabled: true,
    weekStartsOn: 1,
  },
  scoring: {
    minScore: 0,
    maxScore: 100,
    precision: 2,
    rounding: "HALF_UP",
    capping: "CLAMP",
    gradeOn: "UNROUNDED",
  },
  weightage: { total: 100, tolerance: 0.01 },
  missingData: {
    missing: "PENDING",
    redistributionApproved: false,
    redistributionApprovalRef: "",
    notApplicable: "EXCLUDE_RESCALE",
  },
  grading: { bands: DEFAULT_BANDS },
};

/** Used when neither a company's version nor its HRMS record says: the group's home. */
export const SYSTEM_TIME_ZONE = "Asia/Dubai";
export const SYSTEM_CURRENCY = "AED";

/** An override that changes nothing: every field inherits. */
export function emptyOverride(): PolicyOverride {
  const out = {} as Record<string, Record<string, null>>;
  for (const [section, fields] of Object.entries(DEFAULT_POLICY)) {
    out[section] = {};
    for (const key of Object.keys(fields)) out[section][key] = null;
  }
  return out as unknown as PolicyOverride;
}

export const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
