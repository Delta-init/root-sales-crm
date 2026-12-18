/* What the KPI screens read and send (DPMS Task 05). Every decision and every number is the server's. */

export type Node =
  | { type: "metric"; metric: string; agg?: string }
  | { type: "const"; value: string; unit?: string }
  | { type: "op"; op: "add" | "sub" | "mul" | "div"; left: Node | null; right: Node | null }
  | { type: "percent" | "ratio"; numerator: Node | null; denominator: Node | null }
  | { type: "fn"; fn: "sum" | "avg" | "min" | "max"; args: (Node | null)[] }
  | { type: "wavg"; items: { value: Node | null; weight: Node | null }[] }
  | { type: "if"; cond: Cond | null; then: Node | null; else: Node | null }
  | { type: "target" }
  | { type: "achievement"; actual: Node | null; target?: Node | null }
  | { type: "kpi"; code: string };
export type Cond =
  | { type: "cmp"; op: string; left: Node | null; right: Node | null }
  | { type: "and" | "or"; args: (Cond | null)[] }
  | { type: "not"; arg: Cond | null };

export interface Slab { from: string | null; to: string | null; fromInclusive: boolean; toInclusive: boolean; points: string; label?: string }
export interface Scoring {
  method: string; maxPoints: string; minPoints?: string; precision?: number | null; rounding?: string | null; basis?: "ACHIEVEMENT" | "VALUE";
  overachievement?: "CAP" | "STRETCH"; stretchCapPercent?: string | null; aboveMaxAuthorization?: string;
  slabs?: Slab[]; threshold?: string | null; rangeOutside?: "ZERO" | "LINEAR"; tolerance?: string | null;
  rules?: { when: { variable: "VALUE" | "ACHIEVEMENT"; op: string; than: string }[]; scoring: Scoring }[]; default?: Scoring | null;
  checklist?: { id: string; label: string; points: string; mandatory?: boolean }[]; mandatoryFailure?: "ZERO" | "NONE";
  components?: { kpi: string; weight: string }[];
}
export interface Target { type: string; value?: string | null; min?: string | null; max?: string | null; periods?: { period: string; value: string }[]; formula?: Node | null; perWorkingDay?: string | null }
export interface Requirements {
  minSample: number; sampleMetric?: string | null; minCompletenessPercent: number; maxAgeHours: number | null;
  allowAcceptedGaps: boolean; allowAcceptedGapsReason?: string; missingBehaviour: "PENDING" | "NOT_APPLICABLE" | "BLOCK";
  evidence: { required: boolean; description: string };
}
export interface Definition {
  code: string; name: string; description: string; objective: string; category: string; owner: string;
  ownerScopeType: "GROUP" | "COMPANY" | "DEPARTMENT"; ownerScope: string | null; responsibleUnits: string[]; levels: string[]; designations: string[]; cadres: string[];
  unit: string; measurementFrequency: string; assessmentFrequency: string;
  formula: Node | null; direction: "HIGHER" | "LOWER" | "RANGE"; target: Target; scoring: Scoring;
  aggregation: { method: string; weightMetric: string | null }; requirements: Requirements;
  demonstration?: { is: boolean; department: string; support: string; note: string };
}
export interface Problem { path: string; message: string }
export interface KpiVersion extends Definition {
  _id: string; version: number; versionId: string; status: "draft" | "in_review" | "approved" | "published" | "retired"; open: boolean; live: boolean;
  effectiveFrom: string | null; effectiveTo: string | null; formulaText: string; formulaVersion: string; problems: Problem[];
  metricRefs: { metric: string; agg: string; metricVersionId: string | null }[]; policyVersionId: string | null;
  dependencies?: { kind: "METRIC" | "KPI"; code: string; versionId: string; via: string }[]; historicalApprovalId?: string;
  createdByEmail: string; editors: string[]; submittedByEmail: string; reviewedByEmail: string; reviewNote: string; reviewedAt: string | null;
  publishedByEmail: string; publishedAt: string | null; changeReason: string; approvalRef: string; retiredByEmail: string; retireReason: string;
  revision: number; createdAt: string; updatedAt: string;
}
export interface KpiListItem { code: string; current: KpiVersion; live: KpiVersion | null; open: KpiVersion | null; versions: number }
export interface MetricOption { code: string; name: string; description: string; dataType: string; unit: string; aggregation: string; additive: boolean; businessKeyed: boolean; levels: string[]; versionId: string; sourceSystem: string; attribution: string }
export interface KpiOptions {
  metrics: MetricOption[]; levels: string[]; frequencies: string[]; aggregations: string[]; metricAggs: string[]; ops: string[]; fns: string[]; comparisons: string[];
  targetTypes: string[]; directions: string[]; scoringMethods: string[]; states: string[]; missingBehaviours: string[];
}
export interface SimResult {
  simulated: boolean; notice: string;
  contract: { kpi: string; version: string; formulaVersion: string; asOfSeq: number | null; policy: string; policyUnconfigured: boolean; period: { from: string; to: string; key: string }; level: string; entityId: string | null };
  formula: string;
  inputs: Record<string, { value: string | null; state: string; reasons: string[]; rows: number; distinct: number; awaiting: number; fromAcceptedGaps: number; acceptedGapBatches?: string[]; gapApproved?: string[]; zeroEvidence?: string[] | null; stale: boolean; excluded: Record<string, number> }>;
  target: { type: string; source: string; target: { value: string | null; state: string; reasons: string[] }; min: string | null; max: string | null; explanation: string };
  result: { value: string | null; state: string; reasons: string[] };
  steps: { path: string; text: string; value: string | null; state: string }[];
  score: { points: string | null; unrounded: string | null; state: string; achievement: string | null; slab: { index: number; label: string; from: string | null; to: string | null } | null; capped: string | null; explanation: string[]; reasons: string[] };
  eligibility: { calculation: { eligible: boolean; state: string; reasons: string[] }; official: { eligible: boolean; state: string; reasons: string[] } };
}

type Tone = "success" | "secondary" | "outline" | "warning" | "destructive";
export const KPI_STATUS: Record<KpiVersion["status"], { label: string; variant: Tone }> = {
  draft: { label: "Draft", variant: "outline" },
  in_review: { label: "In review", variant: "warning" },
  approved: { label: "Approved, not published", variant: "warning" },
  published: { label: "Published", variant: "success" },
  retired: { label: "Retired", variant: "secondary" },
};
export const STATE_LABEL: Record<string, { label: string; variant: Tone; hint: string }> = {
  VALID: { label: "Valid", variant: "success", hint: "A value that can count" },
  ZERO: { label: "Genuine zero", variant: "success", hint: "The data says zero" },
  MISSING: { label: "Missing data", variant: "warning", hint: "No data: never treated as zero" },
  INCOMPLETE: { label: "Incomplete data", variant: "warning", hint: "Some records weren't placed" },
  STALE: { label: "Stale data", variant: "warning", hint: "Older than allowed" },
  INVALID: { label: "Invalid data", variant: "destructive", hint: "Not usable" },
  NOT_APPLICABLE: { label: "Not applicable", variant: "secondary", hint: "No result (e.g. a zero denominator)" },
  INSUFFICIENT_SAMPLE: { label: "Insufficient sample", variant: "warning", hint: "Too few records" },
  AWAITING_VERIFICATION: { label: "Awaiting verification", variant: "warning", hint: "A second person must verify" },
  PROVISIONAL: { label: "Provisional", variant: "warning", hint: "Can be shown, can't be official" },
  BLOCKED: { label: "Blocked", variant: "destructive", hint: "Can't be calculated" },
};
export const METHOD_LABEL: Record<string, { label: string; help: string }> = {
  PROPORTIONAL: { label: "Proportional achievement", help: "Points in proportion to achievement: 85% achievement earns 85% of the points." },
  SLABS: { label: "Graduated slabs", help: "Bands of achievement (or value), each with its points." },
  PASS_FAIL: { label: "Pass or fail", help: "All the points if the target is met, otherwise the minimum." },
  RANGE: { label: "Target range", help: "Full points inside the range; outside, zero or falling over a tolerance." },
  THRESHOLD: { label: "Threshold", help: "Nothing below a threshold, full points at the target, in proportion between." },
  CONDITIONAL: { label: "Conditional", help: "Rules choose how to score; a default applies otherwise." },
  MANUAL: { label: "Verified manual assessment", help: "An assessor enters points; a second person verifies them." },
  CHECKLIST: { label: "Checklist", help: "Points for each item done; a missing mandatory item can give none." },
  COMPOSITE: { label: "Composite", help: "Weighted points of published KPIs (weights add to 100%)." },
};
export const TARGET_LABEL: Record<string, string> = {
  FIXED: "Fixed number", PERCENTAGE: "Percentage", MIN_THRESHOLD: "Minimum threshold", MAX_THRESHOLD: "Maximum threshold", RANGE: "Range",
  ZERO_TOLERANCE: "Zero tolerance", PERIOD_BASED: "Per period", FORMULA: "Formula", WORKING_DAY_ADJUSTED: "Per working day",
};
export const DIRECTION_LABEL: Record<string, string> = { HIGHER: "Higher is better", LOWER: "Lower is better", RANGE: "Within a range" };
export const AGG_LABEL: Record<string, string> = {
  RECOMPUTE: "Recompute from combined inputs (ratio of sums)", SUM_OF_RESULTS: "Add up people's results (sums and counts only)",
  WEIGHTED_AVERAGE: "Weighted average of people's results", LATEST: "Latest result", NOT_AGGREGATABLE: "Not aggregated above people",
};

/** The formula as text, like the server's. */
const SYM: Record<string, string> = { add: "+", sub: "−", mul: "×", div: "÷", gt: ">", gte: "≥", lt: "<", lte: "≤", eq: "=", ne: "≠" };
export function render(n: Node | null | undefined): string {
  if (!n) return "▢";
  switch (n.type) {
    case "metric": return n.agg && n.agg !== "DEFAULT" ? `${n.agg.replace("_", " ")}(${n.metric || "▢"})` : n.metric || "▢";
    case "const": return `${n.value || "▢"}${n.unit && n.unit !== "number" ? ` ${n.unit}` : ""}`;
    case "op": return `(${render(n.left)} ${SYM[n.op]} ${render(n.right)})`;
    case "percent": return `(${render(n.numerator)} ÷ ${render(n.denominator)} × 100%)`;
    case "ratio": return `(${render(n.numerator)} ÷ ${render(n.denominator)})`;
    case "fn": return `${n.fn.toUpperCase()}(${n.args.map(render).join(", ")})`;
    case "wavg": return `WEIGHTED AVG(${n.items.map((i) => `${render(i.value)} @ ${render(i.weight)}`).join(", ")})`;
    case "if": return `IF ${renderCond(n.cond)} THEN ${render(n.then)} ELSE ${render(n.else)}`;
    case "target": return "TARGET";
    case "achievement": return `ACHIEVEMENT(${render(n.actual)} vs ${n.target ? render(n.target) : "TARGET"})`;
    case "kpi": return `KPI ${n.code || "▢"}`;
  }
}
function renderCond(c: Cond | null): string {
  if (!c) return "▢";
  if (c.type === "cmp") return `${render(c.left)} ${SYM[c.op] ?? c.op} ${render(c.right)}`;
  if (c.type === "not") return `NOT (${renderCond(c.arg)})`;
  return `(${c.args.map(renderCond).join(c.type === "and" ? " AND " : " OR ")})`;
}

export const EMPTY_REQUIREMENTS: Requirements = { minSample: 0, sampleMetric: null, minCompletenessPercent: 100, maxAgeHours: null, allowAcceptedGaps: false, missingBehaviour: "PENDING", evidence: { required: false, description: "" } };
export const EMPTY_DEFINITION: Definition = {
  code: "", name: "", description: "", objective: "", category: "", owner: "", ownerScopeType: "GROUP", ownerScope: null, responsibleUnits: [], levels: ["COMPANY"], designations: [], cadres: [],
  unit: "percent", measurementFrequency: "MONTHLY", assessmentFrequency: "MONTHLY", formula: null, direction: "HIGHER",
  target: { type: "PERCENTAGE", value: "100" }, scoring: { method: "PROPORTIONAL", maxPoints: "10", minPoints: "0", overachievement: "CAP" },
  aggregation: { method: "RECOMPUTE", weightMetric: null }, requirements: EMPTY_REQUIREMENTS,
};
export const pickDefinition = (k: KpiVersion): Definition => ({
  code: k.code, name: k.name, description: k.description, objective: k.objective, category: k.category, owner: k.owner, ownerScopeType: k.ownerScopeType,
  ownerScope: k.ownerScope ? String(k.ownerScope) : null, responsibleUnits: (k.responsibleUnits ?? []).map(String), levels: k.levels, designations: k.designations, cadres: k.cadres,
  unit: k.unit, measurementFrequency: k.measurementFrequency, assessmentFrequency: k.assessmentFrequency, formula: k.formula, direction: k.direction,
  target: k.target ?? EMPTY_DEFINITION.target, scoring: k.scoring ?? EMPTY_DEFINITION.scoring, aggregation: k.aggregation ?? EMPTY_DEFINITION.aggregation,
  requirements: { ...EMPTY_REQUIREMENTS, ...(k.requirements ?? {}) }, demonstration: k.demonstration,
});
