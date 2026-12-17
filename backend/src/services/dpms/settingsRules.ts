/**
 * The rules a DPMS settings version must meet (Task 001, 2026-12-17).
 *
 * Plain functions with no database, so the model, the API and the checks all
 * ask the same question and get the same answer.
 */

/** Proposed defaults from Task001.md. Configurable, not HR policy. */
export const DEFAULT_GRADE_BANDS = [
  { grade: "A+", lowerBound: 95 },
  { grade: "A", lowerBound: 90 },
  { grade: "B+", lowerBound: 80 },
  { grade: "B", lowerBound: 70 },
  { grade: "C", lowerBound: 60 },
  { grade: "D", lowerBound: 50 },
  { grade: "F", lowerBound: 0 },
];

export const DEFAULT_SETTINGS = {
  maxScore: 100,
  precision: 2,
  period: "MONTHLY",
  calculationFrequency: "DAILY",
  fiscalYearStart: "01-01",
  timeZone: "Asia/Dubai",
  currency: "AED",
  missingDataPolicy: "PENDING",
  approvalRequired: true,
  lockingEnabled: true,
} as const;

export interface SettingsLike {
  maxScore?: number;
  precision?: number;
  fiscalYearStart?: string;
  timeZone?: string;
  currency?: string;
  effectiveFrom?: Date | null;
  effectiveTo?: Date | null;
  gradeBands?: { grade: string; lowerBound: number }[];
}

export interface Problem {
  field: string;
  message: string;
}

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function isIanaTimeZone(tz: string): boolean {
  if (!tz || !tz.includes("/") && tz !== "UTC") return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function isIsoCurrency(code: string): boolean {
  if (!/^[A-Z]{3}$/.test(code)) return false;
  const supported = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  return supported ? supported("currency").includes(code) : true;
}

export function settingsProblems(s: SettingsLike): Problem[] {
  const out: Problem[] = [];
  const max = s.maxScore ?? 100;

  if (!Number.isFinite(max) || max <= 0 || max > 1000) {
    out.push({ field: "maxScore", message: "Maximum score must be between 1 and 1000" });
  }
  if (!Number.isInteger(s.precision ?? 2) || (s.precision ?? 2) < 0 || (s.precision ?? 2) > 4) {
    out.push({ field: "precision", message: "Decimal places must be a whole number from 0 to 4" });
  }
  const fy = s.fiscalYearStart ?? "01-01";
  const m = /^(\d{2})-(\d{2})$/.exec(fy);
  if (!m || Number(m[1]) < 1 || Number(m[1]) > 12 || Number(m[2]) < 1 || Number(m[2]) > DAYS_IN_MONTH[Number(m[1]) - 1] || fy === "02-29") {
    out.push({ field: "fiscalYearStart", message: "Financial year start must be a date as MM-DD, such as 04-01" });
  }
  if (!isIanaTimeZone(s.timeZone ?? "")) {
    out.push({ field: "timeZone", message: "Time zone must be an IANA name, such as Asia/Dubai" });
  }
  if (!isIsoCurrency(s.currency ?? "")) {
    out.push({ field: "currency", message: "Currency must be an ISO code, such as AED" });
  }
  if (s.effectiveFrom && s.effectiveTo && s.effectiveTo <= s.effectiveFrom) {
    out.push({ field: "effectiveTo", message: "The end date must be after the start date" });
  }

  const bands = s.gradeBands ?? [];
  if (!bands.length) {
    out.push({ field: "gradeBands", message: "Add grade bands that cover the whole score range" });
    return out;
  }
  const grades = bands.map((b) => b.grade.trim());
  if (grades.some((g) => !g)) out.push({ field: "gradeBands", message: "Every band needs a grade" });
  if (new Set(grades).size !== grades.length) out.push({ field: "gradeBands", message: "Each grade can appear only once" });
  for (let i = 0; i < bands.length; i++) {
    const lb = bands[i].lowerBound;
    if (!Number.isFinite(lb) || lb < 0 || lb > max) {
      out.push({ field: "gradeBands", message: `Grade ${grades[i] || i + 1} must start between 0 and ${max}` });
    }
    if (i > 0 && !(lb < bands[i - 1].lowerBound)) {
      out.push({ field: "gradeBands", message: "List grades from highest to lowest, each starting below the one before, with no overlap" });
      break;
    }
  }
  if (bands[bands.length - 1].lowerBound !== 0) {
    out.push({ field: "gradeBands", message: "The lowest grade must start at 0, so every score gets a grade" });
  }
  return out;
}

/** The grade for a score under these bands (used by later phases; here so the rules and their reading stay together). */
export function gradeFor(score: number, bands: { grade: string; lowerBound: number }[]): string | null {
  for (const b of bands) if (score >= b.lowerBound) return b.grade;
  return null;
}
