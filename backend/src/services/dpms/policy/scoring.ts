import type { GradeBand, PolicyConfig, Problem, RoundingMethod } from "./types.js";

/**
 * The scoring engine (Task 02): rounding, capping, grading, weightage checks, missing-data classification and the
 * weighted score of a set of KPIs. Pure functions of a policy, so a scorecard, the preview simulator and the
 * checks all get the same answer. Nothing here knows any department's KPIs: they arrive as weights and scores.
 */

/** Removes binary floating-point noise (0.1 + 0.2 → 0.3) before rounding, so 1.005 rounds as people expect. */
const clean = (x: number) => Number(x.toPrecision(15));

export function roundScore(x: number, precision: number, method: RoundingMethod): number {
  const f = 10 ** precision;
  const v = clean(x * f);
  let r: number;
  switch (method) {
    case "FLOOR": r = Math.floor(v); break;
    case "CEIL": r = Math.ceil(v); break;
    case "HALF_EVEN": {
      const a = Math.abs(v), fl = Math.floor(a), diff = clean(a - fl);
      const n = diff > 0.5 ? fl + 1 : diff < 0.5 ? fl : fl % 2 === 0 ? fl : fl + 1;
      r = Math.sign(v) * n;
      break;
    }
    default: r = Math.sign(v) * Math.floor(Math.abs(v) + 0.5);
  }
  return clean(r / f) + 0; // + 0 turns -0 into 0
}

export interface CapResult {
  score: number;
  capped: "ABOVE_MAX" | "BELOW_MIN" | null;
}

/** A score inside the policy's range, or what the policy says to do with one outside it. */
export function capScore(x: number, p: PolicyConfig): CapResult {
  if (!Number.isFinite(x)) throw Object.assign(new Error("The score isn't a number"), { statusCode: 422 });
  const { minScore, maxScore, capping } = p.scoring;
  if (x > maxScore) {
    if (capping === "REJECT") throw Object.assign(new Error(`${x} is above the maximum score of ${maxScore}`), { statusCode: 422 });
    return { score: maxScore, capped: "ABOVE_MAX" };
  }
  if (x < minScore) {
    if (capping === "REJECT") throw Object.assign(new Error(`${x} is below the minimum score of ${minScore}`), { statusCode: 422 });
    return { score: minScore, capped: "BELOW_MIN" };
  }
  return { score: x, capped: null };
}

/** The band a score falls in: the highest band whose start it reaches. Bands are validated to cover min…max. */
export function bandFor(score: number, bands: GradeBand[]): GradeBand | null {
  for (const b of bands) if (score >= b.minScore) return b;
  return null;
}

export interface GradeResult {
  input: number;
  /** After capping, unrounded: what the grade is decided on by default. */
  unrounded: number;
  /** For display, at the policy's precision and rounding. */
  rounded: number;
  capped: CapResult["capped"];
  grade: { code: string; label: string; color: string } | null;
  gradedOn: "UNROUNDED" | "ROUNDED";
  /** "From 90 to below 95" — the band's range, for the screens. */
  band: { from: number; to: number; toInclusive: boolean } | null;
  /**
   * Set when the rounded score shown would fall in a different band from the one the score is graded in
   * (94.996 shows as 95.00, which looks like an A+, but is an A). Screens must show this alongside the score so
   * the displayed figure never misleads; `unrounded` is the full calculation precision.
   */
  displayNote: string | null;
}

/** One score through the policy: capped, rounded for display, and graded on the unrounded value unless set otherwise. */
export function grade(x: number, p: PolicyConfig): GradeResult {
  const c = capScore(x, p);
  const rounded = roundScore(c.score, p.scoring.precision, p.scoring.rounding);
  const on = p.scoring.gradeOn === "ROUNDED" ? rounded : c.score;
  const b = bandFor(on, p.grading.bands);
  const i = b ? p.grading.bands.indexOf(b) : -1;
  const other = bandFor(p.scoring.gradeOn === "ROUNDED" ? c.score : rounded, p.grading.bands);
  const displayNote = b && other && other.code !== b.code
    ? p.scoring.gradeOn === "ROUNDED"
      ? `Graded ${b.code} on the rounded ${rounded}; the unrounded ${c.score} is in ${other.code}'s range`
      : `Shown as ${rounded.toFixed(p.scoring.precision)}, which is in ${other.code}'s range, but graded ${b.code} on the unrounded ${c.score}`
    : null;
  return {
    input: x,
    unrounded: c.score,
    rounded,
    capped: c.capped,
    grade: b ? { code: b.code, label: b.label, color: b.color } : null,
    gradedOn: p.scoring.gradeOn,
    band: b ? { from: b.minScore, to: i === 0 ? p.scoring.maxScore : p.grading.bands[i - 1].minScore, toInclusive: i === 0 } : null,
    displayNote,
  };
}

/* ── Missing data ─────────────────────────────────────────────────────────── */

export const NOT_APPLICABLE = Symbol.for("dpms.not_applicable");

export type DataClass = "VALUE" | "MISSING" | "NOT_APPLICABLE" | "INVALID";

/**
 * What a KPI's raw value is. A number, zero included, is a VALUE: zero is genuine zero performance. Nothing
 * (null, undefined, empty text) is MISSING. Only an explicit marker is NOT_APPLICABLE. Anything else is INVALID,
 * never quietly turned into a number.
 */
export function classify(raw: unknown): DataClass {
  if (raw === NOT_APPLICABLE || (typeof raw === "object" && raw !== null && (raw as { notApplicable?: unknown }).notApplicable === true)) return "NOT_APPLICABLE";
  if (raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")) return "MISSING";
  if (typeof raw === "number") return Number.isFinite(raw) ? "VALUE" : "INVALID";
  if (typeof raw === "string" && /^-?\d+(\.\d+)?$/.test(raw.trim())) return "VALUE";
  return "INVALID";
}

/* ── Weightage ────────────────────────────────────────────────────────────── */

export interface WeightedItem {
  id: string;
  weight: number;
  /** The KPI's score on the policy's scale, or nothing, or the not-applicable marker. */
  value: unknown;
}

export function weightageProblems(items: { id: string; weight: unknown }[], p: PolicyConfig): Problem[] {
  const out: Problem[] = [];
  if (!items.length) return [{ field: "weights", message: "Add at least one KPI" }];
  const ids = new Set<string>();
  let total = 0;
  for (const it of items) {
    if (ids.has(it.id)) out.push({ field: `weights.${it.id}`, message: `${it.id} appears twice` });
    ids.add(it.id);
    if (typeof it.weight !== "number" || !Number.isFinite(it.weight) || it.weight <= 0) {
      out.push({ field: `weights.${it.id}`, message: `${it.id}: a weight is a number above 0` });
      continue;
    }
    total += it.weight;
  }
  total = clean(total);
  if (Math.abs(total - p.weightage.total) > p.weightage.tolerance + 1e-9) {
    out.push({ field: "weights", message: `The weights add up to ${total}; they must add up to ${p.weightage.total}` });
  }
  return out;
}

export interface CompositeResult {
  /** COMPLETE: scored. INCOMPLETE: a KPI has no data and the policy waits for it. NOT_APPLICABLE: no KPI applies. */
  status: "COMPLETE" | "INCOMPLETE" | "NOT_APPLICABLE";
  result: GradeResult | null;
  /** The weights actually used, after not-applicable and (if approved) missing KPIs were dropped. */
  usedWeight: number;
  missing: string[];
  notApplicable: string[];
  redistributed: boolean;
  notes: string[];
}

/**
 * The weighted score of a set of KPIs under a policy. The weights are checked first. A missing KPI makes the
 * whole result INCOMPLETE (no score, no grade) unless the policy has an approved redistribution. A zero is
 * scored as zero.
 */
export function composite(items: WeightedItem[], p: PolicyConfig): CompositeResult {
  const problems = weightageProblems(items, p);
  if (problems.length) throw Object.assign(new Error(problems.map((x) => x.message).join("; ")), { statusCode: 422, problems });
  const invalid = items.filter((i) => classify(i.value) === "INVALID");
  if (invalid.length) throw Object.assign(new Error(`Not a score: ${invalid.map((i) => i.id).join(", ")}`), { statusCode: 422 });

  const missing = items.filter((i) => classify(i.value) === "MISSING").map((i) => i.id);
  const na = items.filter((i) => classify(i.value) === "NOT_APPLICABLE").map((i) => i.id);
  const notes: string[] = [];
  const redistribute = missing.length > 0 && p.missingData.missing === "REDISTRIBUTE" && p.missingData.redistributionApproved;

  if (missing.length && !redistribute) {
    return { status: "INCOMPLETE", result: null, usedWeight: 0, missing, notApplicable: na, redistributed: false, notes: [`Waiting for data: ${missing.join(", ")}`] };
  }
  const scored = items.filter((i) => classify(i.value) === "VALUE");
  if (!scored.length) {
    return { status: na.length === items.length ? "NOT_APPLICABLE" : "INCOMPLETE", result: null, usedWeight: 0, missing, notApplicable: na, redistributed: redistribute, notes };
  }
  // Each KPI's own score is checked against the range before weighting.
  const weightedSum = scored.reduce((sum, i) => sum + capScore(Number(i.value), p).score * i.weight, 0);
  const usedWeight = clean(scored.reduce((s, i) => s + i.weight, 0));
  let score: number;
  if (na.length && p.missingData.notApplicable === "EXCLUDE_NO_RESCALE" && !redistribute) {
    // The not-applicable weight is gone, not handed on: the most anyone can score is reduced.
    score = weightedSum / p.weightage.total;
    notes.push(`Not applicable, weight not rescaled: ${na.join(", ")}`);
  } else {
    score = weightedSum / usedWeight;
    if (na.length) notes.push(`Not applicable, the rest rescaled: ${na.join(", ")}`);
  }
  if (redistribute) notes.push(`Missing, weight redistributed under approval ${p.missingData.redistributionApprovalRef}: ${missing.join(", ")}`);
  return { status: "COMPLETE", result: grade(clean(score), p), usedWeight, missing, notApplicable: na, redistributed: redistribute, notes };
}

/** A raw value on another scale (achieved of a target, say) brought onto the policy's min…max. */
export function normalize(value: number, from: { min: number; max: number }, p: PolicyConfig): number {
  if (!Number.isFinite(value)) throw Object.assign(new Error("The value isn't a number"), { statusCode: 422 });
  if (from.max === from.min) throw Object.assign(new Error("The source range is empty"), { statusCode: 422 });
  const { minScore, maxScore } = p.scoring;
  return clean(minScore + ((value - from.min) / (from.max - from.min)) * (maxScore - minScore));
}
