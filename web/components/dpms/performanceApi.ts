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

export interface Scorecard extends Omit<PerformanceItem, "calculatedAt" | "coverage" | "period" | "partial"> {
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
