import {
  CALCULATION_FREQUENCIES, CAPPING_MODES, FREQUENCIES, GRADE_ON, MISSING_DATA_POLICIES, NOT_APPLICABLE_POLICIES,
  ROUNDING_METHODS, type GradeBand, type PolicyConfig, type PolicyOverride, type Problem,
} from "./types.js";

/**
 * Every rule a policy must meet (Task 02). The model refuses what fails them, the API reports them field by
 * field, and the screens show what the API says: the rules live here and nowhere else.
 */

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const HEX = /^#[0-9A-Fa-f]{6}$/;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function isIanaTimeZone(tz: unknown): boolean {
  if (typeof tz !== "string" || !tz || (!tz.includes("/") && tz !== "UTC")) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function isIsoCurrency(code: unknown): boolean {
  if (typeof code !== "string" || !/^[A-Z]{3}$/.test(code)) return false;
  const supported = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  return supported ? supported("currency").includes(code) : true;
}

/** MM-DD that exists in every year: 29 February is refused, since three years in four it doesn't. */
export function isMonthDay(s: unknown): boolean {
  if (typeof s !== "string") return false;
  const m = /^(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const month = Number(m[1]), day = Number(m[2]);
  return month >= 1 && month <= 12 && day >= 1 && day <= DAYS_IN_MONTH[month - 1];
}

const oneOf = <T extends readonly string[]>(list: T, v: unknown): v is T[number] => typeof v === "string" && (list as readonly string[]).includes(v);

/** Checks one field when it is set. Used for both a full policy and an override, where null means "inherit". */
function checkField(out: Problem[], path: string, v: unknown) {
  const bad = (message: string) => out.push({ field: path, message });
  switch (path) {
    case "general.assessmentFrequency": if (!oneOf(FREQUENCIES, v)) bad("Pick daily, weekly, monthly, quarterly, half-yearly or annual"); break;
    case "general.calculationFrequency": if (!oneOf(CALCULATION_FREQUENCIES, v)) bad("Pick daily, weekly or monthly"); break;
    case "general.financialYearStart": if (!isMonthDay(v)) bad("Financial year start is a date as MM-DD that exists every year, such as 04-01"); break;
    case "general.timeZone": if (!isIanaTimeZone(v)) bad("Time zone is an IANA name, such as Asia/Dubai"); break;
    case "general.currency": if (!isIsoCurrency(v)) bad("Currency is an ISO code, such as AED"); break;
    case "general.displayPrecision": if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 4) bad("Display precision is a whole number of decimal places, 0 to 4"); break;
    case "general.approvalRequired": case "general.lockingEnabled": case "missingData.redistributionApproved":
      if (typeof v !== "boolean") bad("Yes or no"); break;
    case "general.weekStartsOn": if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 7) bad("Week start is a weekday, 1 (Monday) to 7 (Sunday)"); break;
    case "scoring.minScore": case "scoring.maxScore": if (!isNum(v) || (v as number) < 0 || (v as number) > 1000) bad("A score limit is a number from 0 to 1000"); break;
    case "scoring.precision": if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 4) bad("Score precision is a whole number of decimal places, 0 to 4"); break;
    case "scoring.rounding": if (!oneOf(ROUNDING_METHODS, v)) bad("Pick half up, half even, down or up"); break;
    case "scoring.capping": if (!oneOf(CAPPING_MODES, v)) bad("Pick clamp or reject"); break;
    case "scoring.gradeOn": if (!oneOf(GRADE_ON, v)) bad("Grade on the unrounded or the rounded score"); break;
    case "weightage.total": if (!isNum(v) || (v as number) <= 0 || (v as number) > 1000) bad("The weightage total is a number above 0"); break;
    case "weightage.tolerance": if (!isNum(v) || (v as number) < 0 || (v as number) > 1) bad("The tolerance is a number from 0 to 1"); break;
    case "missingData.missing": if (!oneOf(MISSING_DATA_POLICIES, v)) bad("Pick pending or redistribute"); break;
    case "missingData.redistributionApprovalRef": if (typeof v !== "string" || v.length > 200) bad("At most 200 characters"); break;
    case "missingData.notApplicable": if (!oneOf(NOT_APPLICABLE_POLICIES, v)) bad("Pick exclude and rescale, or exclude without rescaling"); break;
    default: bad("Unknown setting");
  }
}

export function bandProblems(bands: unknown, minScore: number, maxScore: number): Problem[] {
  const out: Problem[] = [];
  const bad = (message: string) => out.push({ field: "grading.bands", message });
  if (!Array.isArray(bands) || bands.length === 0) {
    bad("Add grade bands that cover every score from the minimum to the maximum");
    return out;
  }
  if (bands.length > 20) bad("At most 20 grades");
  const list = bands as GradeBand[];
  const codes = list.map((b) => (typeof b?.code === "string" ? b.code.trim() : ""));
  list.forEach((b, i) => {
    const name = codes[i] || `grade ${i + 1}`;
    if (!codes[i]) bad(`Grade ${i + 1} needs a code, such as A+`);
    else if (codes[i].length > 6) bad(`${name}: a code is at most 6 characters`);
    if (typeof b?.label !== "string" || !b.label.trim() || b.label.length > 40) bad(`${name}: a name of 1 to 40 characters, such as Outstanding`);
    if (typeof b?.description !== "string" || b.description.length > 200) bad(`${name}: a description of at most 200 characters`);
    if (typeof b?.color !== "string" || !HEX.test(b.color)) bad(`${name}: a colour as #RRGGBB`);
    if (!isNum(b?.minScore)) bad(`${name}: a starting score`);
    else if (b.minScore < minScore || b.minScore >= maxScore) bad(`${name} must start at or above ${minScore} and below ${maxScore}`);
  });
  if (new Set(codes.filter(Boolean)).size !== codes.filter(Boolean).length) bad("Each grade code can be used once");
  for (let i = 1; i < list.length; i++) {
    if (isNum(list[i]?.minScore) && isNum(list[i - 1]?.minScore)) {
      if (list[i].minScore === list[i - 1].minScore) bad(`${codes[i - 1]} and ${codes[i]} start at the same score, so they overlap`);
      else if (list[i].minScore > list[i - 1].minScore) bad("List grades from the highest to the lowest");
    }
  }
  const last = list[list.length - 1];
  if (isNum(last?.minScore) && last.minScore !== minScore) {
    bad(`Scores from ${minScore} to below ${last.minScore} have no grade: the lowest grade must start at ${minScore}`);
  }
  return out;
}

/** A complete policy, as the group's or the result of a company's override on top of it. */
export function policyProblems(p: PolicyConfig, opts: { allowNullTzCurrency?: boolean } = {}): Problem[] {
  const out: Problem[] = [];
  for (const section of ["general", "scoring", "weightage", "missingData"] as const) {
    const fields = p?.[section] as Record<string, unknown> | undefined;
    if (!fields) { out.push({ field: section, message: "Missing" }); continue; }
    for (const [k, v] of Object.entries(fields)) {
      // Null time zone and currency mean "the company's own, from HRMS".
      if ((k === "timeZone" || k === "currency") && v === null && opts.allowNullTzCurrency !== false) continue;
      checkField(out, `${section}.${k}`, v);
    }
  }
  if (out.length) return out;
  const s = p.scoring;
  if (s.minScore >= s.maxScore) out.push({ field: "scoring.maxScore", message: "The maximum score must be above the minimum" });
  out.push(...bandProblems(p.grading?.bands, s.minScore, s.maxScore));
  if (p.missingData.missing === "REDISTRIBUTE" && !p.missingData.redistributionApproved) {
    out.push({ field: "missingData.missing", message: "Missing data's weight can go to other KPIs only under an approved policy: record the approval first" });
  }
  if (p.missingData.redistributionApproved && !p.missingData.redistributionApprovalRef.trim()) {
    out.push({ field: "missingData.redistributionApprovalRef", message: "Say who approved redistribution, and when" });
  }
  return out;
}

/** An override's own fields, each checked when set. Whether it makes sense with the group's is checked on the merge. */
export function overrideProblems(o: PolicyOverride): Problem[] {
  const out: Problem[] = [];
  for (const section of ["general", "scoring", "weightage", "missingData"] as const) {
    for (const [k, v] of Object.entries((o?.[section] ?? {}) as Record<string, unknown>)) {
      if (v === null || v === undefined) continue;
      checkField(out, `${section}.${k}`, v);
    }
  }
  return out;
}

/** The group's policy with a company's override on top. */
export function applyOverride(base: PolicyConfig, o: PolicyOverride | null): PolicyConfig {
  const out = JSON.parse(JSON.stringify(base)) as PolicyConfig;
  if (!o) return out;
  for (const section of ["general", "scoring", "weightage", "missingData"] as const) {
    for (const [k, v] of Object.entries((o[section] ?? {}) as Record<string, unknown>)) {
      if (v !== null && v !== undefined) (out[section] as Record<string, unknown>)[k] = v;
    }
  }
  if (o.grading?.bands) out.grading.bands = JSON.parse(JSON.stringify(o.grading.bands));
  return out;
}
