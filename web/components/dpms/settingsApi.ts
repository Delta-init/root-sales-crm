/* What the Settings and grades screens read and send (DPMS Task 02). Every calculation and every rule is the
   backend's: these are shapes and words, nothing more. */

export interface GradeBand { code: string; label: string; description: string; color: string; minScore: number }

export interface PolicyConfig {
  general: {
    assessmentFrequency: string; calculationFrequency: string; financialYearStart: string;
    timeZone: string | null; currency: string | null; displayPrecision: number;
    approvalRequired: boolean; lockingEnabled: boolean; weekStartsOn: number;
  };
  scoring: { minScore: number; maxScore: number; precision: number; rounding: string; capping: string; gradeOn: string };
  weightage: { total: number; tolerance: number };
  missingData: { missing: string; redistributionApproved: boolean; redistributionApprovalRef: string; notApplicable: string };
  grading: { bands: GradeBand[] };
}

/** A company's override: any field may be null, meaning "as the group has it". */
export type PolicyOverride = {
  [S in Exclude<keyof PolicyConfig, "grading">]: { [F in keyof PolicyConfig[S]]: PolicyConfig[S][F] | null };
} & { grading: { bands: GradeBand[] | null } };

export interface Problem { field: string; message: string }

export interface PolicyVersion {
  _id: string;
  scopeType: "GROUP" | "COMPANY" | "DEPARTMENT" | "TEMPLATE";
  scope: string;
  scopeName?: string;
  versionId: string;
  version: number;
  status: "draft" | "published" | "retired";
  revision: number;
  config: PolicyConfig | PolicyOverride;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  /** The same dates as local days in the scope's own time zone: what to show. effectiveToDay is the last day it applies. */
  effectiveFromDay: string | null;
  effectiveToDay: string | null;
  timeZone: string;
  live: boolean;
  basedOn: string | null;
  createdByEmail: string;
  createdAt: string;
  publishedByEmail: string;
  publishedAt: string | null;
  changeReason: string;
  retiredByEmail: string;
  retiredAt: string | null;
  retireReason: string;
  inForce?: boolean;
  problems: Problem[];
}

export type Source = "COMPANY" | "GROUP" | "HRMS_COMPANY" | "SYSTEM_DEFAULT";

export interface Resolved {
  at: string;
  company: { id: string; name: string } | null;
  versions: { group: string | null; company: string | null };
  unconfigured: boolean;
  citation: { role: "BASE" | "OVERRIDE"; scopeType: string; scopeName: string; versionId: string; status: string; effectiveFrom: string | null; effectiveTo: string | null }[];
  policyKey: string;
  config: PolicyConfig;
  sources: Record<string, { source: Source; versionId: string | null }>;
}

export interface Options {
  defaults: PolicyConfig;
  frequencies: string[];
  calculationFrequencies: string[];
  periodTypes: string[];
  rounding: string[];
  capping: string[];
  gradeOn: string[];
  missingData: string[];
  notApplicable: string[];
  scopeTypes: { active: string[]; reserved: string[] };
}

export interface GradeResult {
  ok: true;
  input: number;
  unrounded: number;
  rounded: number;
  capped: "ABOVE_MAX" | "BELOW_MIN" | null;
  grade: { code: string; label: string; color: string } | null;
  gradedOn: string;
  band: { from: number; to: number; toInclusive: boolean } | null;
  /** Set when the rounded figure shown sits in another grade's range: shown beside the score. */
  displayNote: string | null;
}

export interface Preview {
  versionId: string;
  config: PolicyConfig;
  scores: (GradeResult | { ok: false; input: unknown; error: string })[];
  set: null | { ok: false; error: string; problems: Problem[] } | {
    ok: true; status: "COMPLETE" | "INCOMPLETE" | "NOT_APPLICABLE"; result: Omit<GradeResult, "ok"> | null;
    usedWeight: number; missing: string[]; notApplicable: string[]; redistributed: boolean; notes: string[];
  };
}

export interface Period {
  type: string; kind: "OFFICIAL" | "LIVE"; key: string; label: string; start: string; end: string;
  firstDay: string; lastDay: string; timeZone: string; asOf?: string; complete?: boolean;
}

export interface Periods {
  context: { timeZone: string; financialYearStart: string; weekStartsOn: number };
  policy: { group: string | null; company: string | null };
  asked: Period;
  assessment: { official: Period; live: Period };
  calculationFrequency: string;
}

/* ── Words ─────────────────────────────────────────────────────────────────── */

export const WORD: Record<string, string> = {
  DAILY: "Daily", WEEKLY: "Weekly", MONTHLY: "Monthly", QUARTERLY: "Quarterly", HALF_YEARLY: "Half-yearly", ANNUAL: "Annually",
  CUSTOM: "Custom dates", YTD: "Year to date",
  HALF_UP: "Half up (0.125 → 0.13)", HALF_EVEN: "Half even (0.125 → 0.12)", FLOOR: "Always down", CEIL: "Always up",
  CLAMP: "Cap at the limit", REJECT: "Refuse the score",
  UNROUNDED: "The unrounded score", ROUNDED: "The rounded score",
  PENDING: "Wait for the data (no score)", REDISTRIBUTE: "Give its weight to the other KPIs (needs approval)",
  EXCLUDE_RESCALE: "Leave it out and rescale the rest", EXCLUDE_NO_RESCALE: "Leave it out, don't rescale",
};
export const WEEKDAY = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export const SOURCE_LABEL: Record<Source, string> = {
  COMPANY: "Overridden here", GROUP: "From the group", HRMS_COMPANY: "From the HRMS company record", SYSTEM_DEFAULT: "Built-in default",
};

export const STATUS_BADGE: Record<PolicyVersion["status"], { label: string; variant: "success" | "secondary" | "outline" }> = {
  published: { label: "Published", variant: "success" },
  draft: { label: "Draft", variant: "outline" },
  retired: { label: "Retired", variant: "secondary" },
};

export type FieldKind = "select" | "number" | "integer" | "boolean" | "text" | "monthday";

export interface FieldSpec {
  section: "general" | "scoring" | "weightage" | "missingData";
  key: string;
  label: string;
  help: string;
  kind: FieldKind;
  /** For selects: the options' key in Options. */
  options?: keyof Options;
  /** Nullable at group level too (time zone, currency): blank means "the company's own, from HRMS". */
  nullable?: boolean;
}

/** The settings, grouped as the screen shows them. */
export const FIELDS: { title: string; description: string; fields: FieldSpec[] }[] = [
  {
    title: "General",
    description: "Calendar, currency and the steps around an assessment. Time zone and currency are each company's own from HRMS unless set here.",
    fields: [
      { section: "general", key: "financialYearStart", label: "Financial year starts", help: "MM-DD, such as 04-01", kind: "monthday" },
      { section: "general", key: "timeZone", label: "Time zone", help: "IANA name, such as Asia/Dubai. Blank: each company's own from HRMS.", kind: "text", nullable: true },
      { section: "general", key: "currency", label: "Currency", help: "ISO code, such as AED. Blank: each company's own from HRMS.", kind: "text", nullable: true },
      { section: "general", key: "displayPrecision", label: "Display precision", help: "Decimal places scores are shown with", kind: "integer" },
      { section: "general", key: "approvalRequired", label: "Approval required", help: "Scorecards need approving before they're final", kind: "boolean" },
      { section: "general", key: "lockingEnabled", label: "Period locking", help: "A closed period can't be changed", kind: "boolean" },
    ],
  },
  {
    title: "Assessment periods",
    description: "How often people are officially assessed, and how often figures are recalculated for live monitoring.",
    fields: [
      { section: "general", key: "assessmentFrequency", label: "Assessment frequency", help: "The official period", kind: "select", options: "frequencies" },
      { section: "general", key: "calculationFrequency", label: "Calculation frequency", help: "Live monitoring recalculates this often", kind: "select", options: "calculationFrequencies" },
      { section: "general", key: "weekStartsOn", label: "Weeks start on", help: "For weekly periods", kind: "select" },
    ],
  },
  {
    title: "Scoring policy",
    description: "The score range, how scores are rounded for display, and what happens to a score outside the range.",
    fields: [
      { section: "scoring", key: "minScore", label: "Minimum score", help: "", kind: "number" },
      { section: "scoring", key: "maxScore", label: "Maximum score", help: "Default 100", kind: "number" },
      { section: "scoring", key: "precision", label: "Score precision", help: "Decimal places of an official rounded score", kind: "integer" },
      { section: "scoring", key: "rounding", label: "Rounding", help: "", kind: "select", options: "rounding" },
      { section: "scoring", key: "capping", label: "Outside the range", help: "", kind: "select", options: "capping" },
      { section: "scoring", key: "gradeOn", label: "Grade on", help: "Unrounded by default: 94.996 shows as 95.00 but is an A", kind: "select", options: "gradeOn" },
    ],
  },
  {
    title: "Weightage validation",
    description: "What a scorecard's KPI weights must add up to.",
    fields: [
      { section: "weightage", key: "total", label: "Weights must total", help: "Default 100", kind: "number" },
      { section: "weightage", key: "tolerance", label: "Tolerance", help: "For weights like 33.33 + 33.33 + 33.34", kind: "number" },
    ],
  },
  {
    title: "Missing data",
    description: "Unavailable data is never scored as zero. A genuine zero is.",
    fields: [
      { section: "missingData", key: "missing", label: "A KPI with no data", help: "", kind: "select", options: "missingData" },
      { section: "missingData", key: "redistributionApproved", label: "Redistribution approved", help: "Only an approved policy may redistribute missing weight", kind: "boolean" },
      { section: "missingData", key: "redistributionApprovalRef", label: "Approved by", help: "Who approved it, and when", kind: "text" },
      { section: "missingData", key: "notApplicable", label: "A KPI that doesn't apply", help: "", kind: "select", options: "notApplicable" },
    ],
  },
];

export const pathOf = (f: FieldSpec) => `${f.section}.${f.key}`;

/** A setting's value in words. */
export const showSetting = (key: string, v: unknown) =>
  v === null || v === undefined ? "—"
    : typeof v === "boolean" ? (v ? "Yes" : "No")
    : key === "weekStartsOn" ? WEEKDAY[Number(v)] ?? String(v)
    : typeof v === "string" && WORD[v] ? WORD[v]
    : String(v);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-17" → "17 Dec 2026", with no time zone involved: it is already the scope's local day. */
export const localDay = (d: string | null | undefined) => {
  if (!d) return "—";
  const [y, m, dd] = d.split("-").map(Number);
  return `${dd} ${MONTHS[m - 1]} ${y}`;
};
/** "1 Jan 2026 – open" or "1 Jan 2026 – 16 Dec 2026", in the scope's time zone. */
export const versionRange = (v: { effectiveFromDay: string | null; effectiveToDay: string | null; effectiveTo: string | null }) =>
  `${localDay(v.effectiveFromDay)} – ${v.effectiveTo ? localDay(v.effectiveToDay) : "open"}`;
