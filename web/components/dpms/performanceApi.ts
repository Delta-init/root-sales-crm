/*
 * DPMS Task 08A API shapes: "My Performance" and the employee scorecard. The server reads stored results only and
 * decides what each reader may see; these types describe what it sends. Nothing here scores or grades anyone.
 */

export type ScorecardStatus = "ELIGIBLE_FOR_REVIEW" | "MONITORING" | "PROVISIONAL" | "INCOMPLETE" | "BLOCKED";
type Tone = "success" | "warning" | "destructive" | "secondary" | "outline";

/** Plain words for each status; the server sends the same text, this is the colour and the short form. */
export const STATUS_LOOK: Record<ScorecardStatus, { variant: Tone; bar: string; short: string }> = {
  ELIGIBLE_FOR_REVIEW: { variant: "success", bar: "bg-emerald-500", short: "Eligible for review" },
  MONITORING: { variant: "secondary", bar: "bg-sky-500", short: "Monitoring only" },
  PROVISIONAL: { variant: "warning", bar: "bg-amber-500", short: "Provisional" },
  INCOMPLETE: { variant: "warning", bar: "bg-amber-300", short: "Incomplete" },
  BLOCKED: { variant: "destructive", bar: "bg-rose-600", short: "Can't be calculated" },
};

export interface ScoreShown { value: string; max: number; min: number; official: false }
export interface GradeShown { code: string; label: string | null; approved: false }

export interface PerformanceItem {
  resultId: string; runId: string; runSeq: number; mode: "PERIOD_END" | "LIVE";
  period: { type: string; from: string; to: string; key: string };
  status: ScorecardStatus; statusLabel: string; statusMeaning: string;
  score: ScoreShown | null; grade: GradeShown | null; coverage: string | null; partial: boolean;
  calculatedAt: string;
}

export interface MyPerformance {
  identity: { linked: boolean; note: string | null; employee: { id: string; name: string } | null };
  state: "OK" | "NO_LINK" | "NO_PERMISSION" | "NO_RESULTS";
  message: string;
  items: PerformanceItem[];
}

export type TargetStatus = "MET" | "CLOSE" | "BELOW" | "NO_TARGET" | "NO_DATA" | "NOT_APPLICABLE";
export type DataQuality = "COMPLETE" | "GENUINE_ZERO" | "PROVISIONAL" | "MISSING" | "BLOCKED" | "NOT_APPLICABLE";

export interface KpiRow {
  kpi: string; kpiVersionId: string; name: string; category: string; mandatory: boolean;
  description: string; measurement: string; unit: string;
  target: string | null; targetProrated: string | null; actual: string | null; achievementPercent: string | null;
  weight: string; maxPoints: string; earnedPoints: string | null; cappedAt: string | null;
  planContribution: string | null; periodContribution: string | null;
  targetStatus: TargetStatus; dataQuality: DataQuality; included: "SCORED" | "MISSING" | "NOT_APPLICABLE" | "BLOCKED";
  explanation: string[]; missingReasons: string[]; eligibility: { eligible: boolean; reasons: string[] };
}

export interface ScorecardPlan {
  template: string; templateVersionId: string | null; role: string; allocationPercent: string;
  score: string | null; state: string; reasons: string[]; weightWithData: string; weightTotal: string; redistributed: boolean;
  kpis: KpiRow[];
}

export type ScorecardSegment =
  | { from: string; to: string; days: number; hidden: true; reason: string }
  | { from: string; to: string; days: number; hidden: false; share: string | null; score: string | null; scored: boolean; reasons: string[]; plans: ScorecardPlan[]; companyName?: string | null; departmentName?: string | null };

export interface Scorecard extends Omit<PerformanceItem, "calculatedAt" | "coverage" | "period" | "partial">, Partial<ScorecardExtras> {
  reference: {
    resultId: string; runId: string; runSeq: number; revision: number; revisions: number; engineVersion: string; hash: string;
    kpiVersions: string[]; templateVersions: string[]; orgSnapshotId: string | null; timeZone: string;
    newerCalculation: { resultId: string; runId: string; at: string; note: string } | null; readOnly: true;
  };
  employee: { id: string; name: string; code: string; photo: string | null; photoNote: string; designation: string | null; company: string | null; department: string | null; team: string | null; manager: string | null; self: boolean };
  period: { type: string; from: string; to: string; key: string; mode: string; live: boolean };
  gradeDescription: string | null;
  counts: { assigned: number; measured: number; missing: number };
  coverage: { weightWithData: string | null; days: { periodDays: number; assessableDays: number; scoredDays: number; excluded: { from: string; to: string; days: number; reason: string }[] } | null } | null;
  calculation: { state: string; status: ScorecardStatus; calculatedAt: string; dataAsOf: string; dataSeq: number; officialEligible: boolean; officialReasons: string[]; reasons: string[]; limitations: string[]; grading: { rule: string; policies: string[]; approved: boolean } | null };
  partial: { hiddenSegments: number; note: string } | null;
  segments: ScorecardSegment[];
  missing: { kpi: string; name: string; included: string; reasons: string[] }[];
  permissions: { canEdit: false; canApprove: false; note: string };
}

export const TARGET_LOOK: Record<TargetStatus, { label: string; cls: string }> = {
  MET: { label: "Target met", cls: "text-emerald-600 dark:text-emerald-400" },
  CLOSE: { label: "Close to target", cls: "text-amber-600 dark:text-amber-400" },
  BELOW: { label: "Below target", cls: "text-rose-600 dark:text-rose-400" },
  NO_TARGET: { label: "No target", cls: "text-muted-foreground" },
  NO_DATA: { label: "No data yet", cls: "text-muted-foreground" },
  NOT_APPLICABLE: { label: "Not applicable", cls: "text-muted-foreground" },
};
export const QUALITY_LOOK: Record<DataQuality, { label: string; variant: Tone }> = {
  COMPLETE: { label: "Complete", variant: "success" }, GENUINE_ZERO: { label: "Recorded zero", variant: "secondary" },
  PROVISIONAL: { label: "Provisional", variant: "warning" }, MISSING: { label: "Missing", variant: "warning" },
  BLOCKED: { label: "Blocked", variant: "destructive" }, NOT_APPLICABLE: { label: "Not applicable", variant: "outline" },
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "1 Nov 2026" */
export const dayText = (d: string) => { const [y, m, dd] = d.split("-").map(Number); return `${dd} ${MONTHS[m - 1]} ${y}`; };
/** "November 2026" for a calendar month, else "1 Nov – 15 Nov 2026". */
export function periodText(p: { type: string; from: string; to: string }) {
  const [y, m] = p.from.split("-").map(Number);
  const full = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (p.from.endsWith("-01") && p.to === `${p.from.slice(0, 8)}${String(last).padStart(2, "0")}`) return `${full[m - 1]} ${y}`;
  return `${dayText(p.from)} – ${dayText(p.to)}`;
}
/** Up to two decimals, no trailing zeros: "8", "8.5", "88.13". */
export const num = (x: string | null | undefined) => (x === null || x === undefined || x === "" ? "—" : Number(x).toLocaleString("en-US", { maximumFractionDigits: 2 }));

/* ── Task 08B ──────────────────────────────────────────────────────────────── */

export interface Responsibility {
  template: string; name: string; role: string; primary: boolean; allocationPercent: string | null; allocations: string[];
  kpis: { kpi: string; name: string }[]; score: string | null;
  parts: { from: string; to: string; score: string | null; allocation: string; share: string | null }[];
  contribution: string | null;
}
export type LifecycleSegment =
  | { from: string; to: string; hidden: true; events: []; prorating: [] }
  | { from: string; to: string; hidden: false; days: number; ofDays: number; sharePercent: string | null; company: string | null; department: string | null; team: string | null; designation: string | null; templates: { template: string; versionId: string | null; role: string; allocationPercent: string }[]; events: { kind: string; text: string }[]; prorating: { kpi: string; name: string; text: string; reasons: string[] }[] };
export interface Insight { kind: string; tone: "good" | "attention" | "info"; title: string; evidence: string[] }
export interface ScorecardExtras { responsibilities: Responsibility[]; lifecycle: LifecycleSegment[]; insights: { items: Insight[]; note: string } }

export type VisibleStatus = ScorecardStatus | "PARTIAL";
export interface Change { points: string; percent: string | null; direction: "IMPROVING" | "DECLINING" | "STEADY"; warnings: string[] }
export interface HistoryPoint extends Omit<PerformanceItem, "status"> {
  status: ScorecardStatus;
  previous: { resultId: string; period: { from: string; to: string }; score: ScoreShown | null } | null;
  gapBefore: { from: string; to: string } | null; comparable: boolean; notComparableBecause: string[]; change: Change | null;
  changes: { kind: string; text: string }[];
  kpis: { kpi: string; name: string; target: string | null; actual: string | null; achievementPercent: string | null; weight: string }[];
}
export interface KpiTrend { kpi: string; name: string; unit: string; points: { period: string; target: string | null; actual: string | null; achievementPercent: string | null; comparable: boolean; gapBefore: boolean; changed: boolean; kpiVersionId: string }[] }
export interface History {
  employee: { id: string; name: string | null; code: string | null; self: boolean };
  series: { periodType: string; mode: string; points: HistoryPoint[]; kpiTrends: KpiTrend[] }[];
  rules: { comparable: string; steady: string; missing: string };
}
export interface Revision {
  resultId: string | null; runId: string; runSeq: number; kind: string; reason: string | null; causes: { kind: string; detail: string }[];
  revision: number | null; current: boolean; superseded: boolean; failed: boolean; status: string; statusLabel: string;
  score: ScoreShown | null; grade: GradeShown | null; calculatedAt: string; opened: boolean;
}
export interface Revisions { period: { type: string; from: string; to: string; mode: string }; items: Revision[]; note: string }
export interface DirectoryRow extends Omit<PerformanceItem, "status"> {
  status: VisibleStatus; employee: { id: string; name: string; code: string };
  org: { company: string | null; department: string | null; designation: string | null; companyName: string | null; departmentName: string | null; designationName: string | null };
}
export interface Directory {
  items: DirectoryRow[]; total: number; page: number; pageSize: number; pages: number;
  period: { type: string; from: string; to: string; mode: string } | null;
  byStatus: Record<string, number>; byGrade: Record<string, number>; note: string;
}
export interface DirectoryOptions {
  companies: { id: string; name: string }[]; departments: { id: string; name: string }[]; designations: { id: string; name: string }[];
  periods: { type: string; from: string; to: string; mode: string }[]; grades: { code: string; label: string }[]; statuses: { code: string; label: string }[];
  canCompare: boolean; canSeeHistory: boolean;
}
export interface Comparison {
  period: { type: string; from: string; to: string; mode: string };
  employees: (PerformanceItem & { employee: { id: string; name: string; code: string }; segments: number })[];
  kpis: { kpi: string; name: string; values: ({ target: string | null; actual: string | null; achievementPercent: string | null; points: string | null; maxPoints: string; weight: string; included: string } | null)[] }[];
  warnings: string[]; note: string;
}
export const PARTIAL_LOOK = { variant: "outline" as const, short: "Partly in your scope" };
export const PERIOD_LABEL: Record<string, string> = { DAILY: "Daily", WEEKLY: "Weekly", MONTHLY: "Monthly", QUARTERLY: "Quarterly", HALF_YEARLY: "Half-yearly", ANNUAL: "Annual", YTD: "Year to date", CUSTOM: "Custom" };
