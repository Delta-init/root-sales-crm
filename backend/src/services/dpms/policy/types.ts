/**
 * DPMS performance policy: the shape of one configuration (Task 02, 2026-12-17).
 *
 * A policy is what every future scorecard reads instead of hardcoding its own rules: the score range and its
 * rounding, how much the weights must add up to, what a missing or not-applicable KPI does, the grade bands, and
 * the calendar (financial year, time zone, assessment and calculation frequency).
 *
 * The group's version is complete. A company's version is an override: every field may be left unset (null),
 * which means "as the group has it". The grade bands are overridden as a whole set or not at all, because half a
 * set of bands can't be checked for gaps.
 */

export const FREQUENCIES = ["DAILY", "WEEKLY", "MONTHLY", "QUARTERLY", "HALF_YEARLY", "ANNUAL"] as const;
export type Frequency = (typeof FREQUENCIES)[number];

/** Periods that can be asked for. CUSTOM takes two dates; YTD runs from the financial year's start. */
export const PERIOD_TYPES = [...FREQUENCIES, "CUSTOM", "YTD"] as const;
export type PeriodType = (typeof PERIOD_TYPES)[number];

export const CALCULATION_FREQUENCIES = ["DAILY", "WEEKLY", "MONTHLY"] as const;
export type CalculationFrequency = (typeof CALCULATION_FREQUENCIES)[number];

/** HALF_UP: 0.125 → 0.13. HALF_EVEN: 0.125 → 0.12 (banker's). FLOOR and CEIL: always down or up. */
export const ROUNDING_METHODS = ["HALF_UP", "HALF_EVEN", "FLOOR", "CEIL"] as const;
export type RoundingMethod = (typeof ROUNDING_METHODS)[number];

/** CLAMP: a score outside the range is brought to the nearest limit and marked as capped. REJECT: it is an error. */
export const CAPPING_MODES = ["CLAMP", "REJECT"] as const;
export type CappingMode = (typeof CAPPING_MODES)[number];

/** Which score decides the grade. UNROUNDED by default: 94.996 is an A, even though it shows as 95.00. */
export const GRADE_ON = ["UNROUNDED", "ROUNDED"] as const;
export type GradeOn = (typeof GRADE_ON)[number];

/**
 * A KPI with no data. PENDING: the scorecard is incomplete and gets no score or grade until the data arrives.
 * REDISTRIBUTE: its weight goes to the other KPIs, allowed only when the policy records an approval for it.
 * There is deliberately no "count it as zero": unavailable data is never scored as zero performance.
 */
export const MISSING_DATA_POLICIES = ["PENDING", "REDISTRIBUTE"] as const;
export type MissingDataPolicy = (typeof MISSING_DATA_POLICIES)[number];

/** A KPI that doesn't apply. EXCLUDE_RESCALE: dropped, the rest scaled to the full total. EXCLUDE_NO_RESCALE: dropped, not scaled. */
export const NOT_APPLICABLE_POLICIES = ["EXCLUDE_RESCALE", "EXCLUDE_NO_RESCALE"] as const;
export type NotApplicablePolicy = (typeof NOT_APPLICABLE_POLICIES)[number];

export interface GradeBand {
  /** "A+", "A" … shown on scorecards. */
  code: string;
  /** "Outstanding", "Excellent" … */
  label: string;
  description: string;
  /** #RRGGBB. */
  color: string;
  /** Inclusive. The band runs up to the next higher band's minScore (exclusive); the top band includes maxScore. */
  minScore: number;
}

export interface PolicyConfig {
  general: {
    assessmentFrequency: Frequency;
    calculationFrequency: CalculationFrequency;
    /** MM-DD. */
    financialYearStart: string;
    /** IANA time zone. Null: the company's own, from its HRMS record. */
    timeZone: string | null;
    /** ISO 4217. Null: the company's own, from its HRMS record. */
    currency: string | null;
    /** Decimal places when a score is shown. */
    displayPrecision: number;
    approvalRequired: boolean;
    lockingEnabled: boolean;
    /** ISO weekday weeks start on: 1 Monday … 7 Sunday. */
    weekStartsOn: number;
  };
  scoring: {
    minScore: number;
    maxScore: number;
    /** Decimal places of an official rounded score. */
    precision: number;
    rounding: RoundingMethod;
    capping: CappingMode;
    gradeOn: GradeOn;
  };
  weightage: {
    /** What the weights of a scorecard must add up to. */
    total: number;
    /** How far off the total may be, for weights like 33.33 + 33.33 + 33.34. */
    tolerance: number;
  };
  missingData: {
    missing: MissingDataPolicy;
    /** REDISTRIBUTE is only valid with this set, and with a reference to who approved it. */
    redistributionApproved: boolean;
    redistributionApprovalRef: string;
    notApplicable: NotApplicablePolicy;
  };
  grading: {
    bands: GradeBand[];
  };
}

/** A company's override: any field may be null (inherit); bands are null or a whole set. */
export type PolicyOverride = {
  [S in Exclude<keyof PolicyConfig, "grading">]: { [F in keyof PolicyConfig[S]]: PolicyConfig[S][F] | null };
} & { grading: { bands: GradeBand[] | null } };

export const SCOPE_TYPES = ["GROUP", "COMPANY", "DEPARTMENT", "TEMPLATE"] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];
/** DEPARTMENT and TEMPLATE exist in the model so later policies fit without a migration; they can't be created yet. */
export const ACTIVE_SCOPE_TYPES: ScopeType[] = ["GROUP", "COMPANY"];

export interface Problem {
  /** Dotted path of the field, such as "grading.bands" or "scoring.maxScore". */
  field: string;
  message: string;
}
