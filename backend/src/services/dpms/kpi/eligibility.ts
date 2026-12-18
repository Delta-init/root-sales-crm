/**
 * DPMS Task 05: calculation eligibility and official assessment eligibility, kept apart from Task 04's collection
 * readiness and coverage. A result can be calculable (the formula has a value) and still not be eligible for an
 * official assessment: inputs incomplete, stale, unverified, too small a sample, coverage gaps that were only
 * accepted, a provisional target. Every "no" carries its reasons.
 */
import type { Operand, State } from "./formula.js";

export const MISSING_BEHAVIOURS = ["PENDING", "NOT_APPLICABLE", "BLOCK"] as const;
export type MissingBehaviour = (typeof MISSING_BEHAVIOURS)[number];

export interface DataRequirements {
  /** Minimum official rows (or distinct events) behind the result, per metric reference. 0: none. */
  minSample: number;
  /** Which metric the sample counts; empty: every metric in the formula. */
  sampleMetric?: string | null;
  /** Share of received records that must have been placed (Task 04 coverage), 0–100. */
  minCompletenessPercent: number;
  /** Collected no longer ago than this, or the result is stale. Null: each metric's own freshness. */
  maxAgeHours: number | null;
  /**
   * The KPI's policy authorization for data from batches whose coverage gaps were accepted for collection. Never
   * automatic: off unless set with a reason. Even when on, each such batch also needs an independently verified
   * official-eligibility approval (A4): accepting a gap for collection is not the same as making it official.
   */
  allowAcceptedGaps: boolean;
  allowAcceptedGapsReason?: string;
  /** What a missing input makes the KPI: PENDING (wait), NOT_APPLICABLE (excluded per policy) or BLOCK. Never zero. */
  missingBehaviour: MissingBehaviour;
  /** Evidence a reviewer must see before the result can be official (text; files arrive with assessments, Task 06+). */
  evidence: { required: boolean; description: string };
}
export const DEFAULT_REQUIREMENTS: DataRequirements = {
  minSample: 0, sampleMetric: null, minCompletenessPercent: 100, maxAgeHours: null, allowAcceptedGaps: false, missingBehaviour: "PENDING", evidence: { required: false, description: "" },
};

/** What the aggregation knows about one metric input. */
export interface InputInfo {
  metric: string;
  rows: number;
  distinct: number;
  /** Visible rows of non-official quality (missing, invalid, incomplete, stale…), by quality. */
  excludedByQuality: Record<string, number>;
  /** Rows waiting in batches not yet counted (awaiting verification or not ready). */
  awaiting: number;
  received: number;
  placed: number;
  /** The exact metric version read (A3). */
  metricVersionId?: string | null;
  /** Batches behind the rows whose gap for this metric was accepted for collection (a count). */
  fromAcceptedGaps: number;
  /** Those batches, and the ones among them with a verified official-eligibility approval (A4). */
  acceptedGapBatches?: string[];
  gapApproved?: string[];
  /** A1: the batches whose complete coverage proved a genuine zero, when the value is a zero without records. */
  zeroEvidence?: string[];
  lastCollectedAt: string | null;
  stale: boolean;
  simulated?: boolean;
}

export interface Eligibility {
  calculation: { eligible: boolean; state: State; reasons: string[] };
  official: { eligible: boolean; state: State; reasons: string[] };
}

export function eligibility(result: Operand, inputs: InputInfo[], req: DataRequirements, extra: { targetState?: State; scoreState?: State; simulated?: boolean } = {}): Eligibility {
  const calcReasons = [...result.reasons];
  let calcState: State = result.state;
  if (result.value === null && result.state === "MISSING") {
    if (req.missingBehaviour === "NOT_APPLICABLE") { calcState = "NOT_APPLICABLE"; calcReasons.push("A missing input makes this KPI not applicable (configured); it is never scored as zero"); }
    else if (req.missingBehaviour === "BLOCK") { calcState = "BLOCKED"; calcReasons.push("A missing input blocks this KPI (configured)"); }
    else calcReasons.push("Pending: waiting for the missing data (never scored as zero)");
  }
  const calculable = result.value !== null;

  const reasons: string[] = [];
  let state: State | null = calculable ? null : calcState;
  const flag = (s: State, why: string) => { reasons.push(why); if (!state) state = s; };
  for (const i of inputs) {
    const rowsForSample = i.distinct || i.rows;
    if (!req.sampleMetric || req.sampleMetric === i.metric) {
      if (req.minSample > 0 && rowsForSample < req.minSample) flag("INSUFFICIENT_SAMPLE", `${i.metric}: ${rowsForSample} record(s), at least ${req.minSample} needed`);
    }
    if (i.awaiting > 0) flag("AWAITING_VERIFICATION", `${i.metric}: ${i.awaiting} record(s) wait for verification or readiness`);
    const pct = i.received ? (i.placed * 100) / i.received : 100;
    if (pct < req.minCompletenessPercent) flag("INCOMPLETE", `${i.metric}: ${pct.toFixed(1)}% of received records placed, ${req.minCompletenessPercent}% required`);
    if (i.fromAcceptedGaps > 0) {
      if (!req.allowAcceptedGaps) flag("PROVISIONAL", `${i.metric}: data from ${i.fromAcceptedGaps} batch(es) whose coverage gaps were accepted for collection; the KPI's definition doesn't authorize accepted gaps for official assessment`);
      else {
        const approved = new Set(i.gapApproved ?? []);
        const pending = (i.acceptedGapBatches ?? []).filter((b) => !approved.has(b)).length || (i.acceptedGapBatches ? 0 : i.fromAcceptedGaps);
        if (pending) flag("AWAITING_VERIFICATION", `${i.metric}: ${pending} batch(es) with accepted coverage gaps have no independently verified official-eligibility approval; the KPI's authorization alone isn't enough`);
      }
    }
    if (i.stale) flag("STALE", `${i.metric}: the data is older than allowed (last collected ${i.lastCollectedAt ?? "never"})`);
    for (const [q, n] of Object.entries(i.excludedByQuality)) {
      if (["INVALID"].includes(q) && n) flag("INVALID", `${i.metric}: ${n} invalid record(s) were excluded`);
      if (["INCOMPLETE", "STALE"].includes(q) && n) flag(q as State, `${i.metric}: ${n} ${q.toLowerCase()} record(s) were excluded`);
    }
  }
  if (extra.targetState && !["VALID", "ZERO"].includes(extra.targetState)) flag(extra.targetState === "BLOCKED" ? "BLOCKED" : "PROVISIONAL", `The target is ${extra.targetState.toLowerCase().replace(/_/g, " ")}`);
  if (extra.scoreState && !["VALID", "ZERO"].includes(extra.scoreState)) flag(extra.scoreState, `The score is ${extra.scoreState.toLowerCase().replace(/_/g, " ")}`);
  for (const f of result.flags ?? []) flag(f, `The result is ${f.toLowerCase().replace(/_/g, " ")}`);
  if (req.evidence.required) flag("AWAITING_VERIFICATION", `Evidence required before it can be official: ${req.evidence.description || "as configured"}`);
  if (extra.simulated) flag("PROVISIONAL", "Simulated inputs: a simulation is never an official assessment");
  const officialState: State = state ?? result.state;
  return {
    calculation: { eligible: calculable, state: calcState, reasons: [...new Set(calcReasons)] },
    official: { eligible: calculable && reasons.length === 0, state: officialState, reasons: [...new Set(calculable ? reasons : [...calcReasons, ...reasons])] },
  };
}
