/* What the Data Sources screens read and send (DPMS Tasks 04A, 04B). Every decision is the server's. */

export interface ConfigField { key: string; label: string; type: "string" | "url" | "number" | "enum"; options?: string[]; required?: boolean; help?: string }
export interface AdapterInfo { key: string; label: string; description: string; connectionTypes: string[]; pullable: boolean; reconcilable: boolean; productionAllowed: boolean; configFields: ConfigField[]; contractVersion?: number; authoritativeSnapshot?: boolean }

export interface DataOverview {
  sources: { total: number; byStatus: Record<string, number>; fresh: number; stale: { code: string; name: string; freshness: string; lastReadyAt: string | null }[] };
  batchesLast7Days: Record<string, number>;
  openExceptions: Record<string, number>;
  metricsInForce: number;
  identitiesWaiting: number;
  batchesWithCoverageGaps: number;
  observations: { visible: number; officialQuality: number; staged: number; byQuality: Record<string, number> };
  asOfSeq: number;
  adapters: AdapterInfo[];
}

export interface SyncConfig { schedule: "manual" | "daily"; time: string; defaultMode: "INCREMENTAL" | "FULL"; pageSize: number; rateLimitPerMinute: number; maxRetries: number; retryBaseMs: number; freshnessHours: number; backfillMaxDays: number; lookbackMinutes?: number }

export interface Source {
  _id: string; code: string; name: string; description: string; owner: string; connectionType: string; adapterKey: string; adapterLabel: string;
  sourceSystem: string; authorizedScopeType: "COMPANY" | "GROUP"; authorizedScope: string; status: "draft" | "active" | "paused" | "retired";
  config: Record<string, unknown>; credentialRef: string | null; credentialSet: boolean; sync: SyncConfig;
  credentialBinding?: { adapterKey: string; contractVersion: number; origins: string[]; status: "NONE" | "BOUND" | "REBIND_REQUIRED"; boundByEmail: string; boundAt: string | null };
  connection: { status: string; checkedAt: string | null; detail: string }; cursor: { since: string | null };
  version: number; revision: number; pullable: boolean; lastReadyAt: string | null; freshness: string; openExceptions: number; running: boolean; updatedAt: string;
}
export interface SourceVersion { _id: string; version: number; changedByEmail: string; reason: string; at: string; snapshot: Record<string, unknown> }

export interface MetricVersion {
  _id: string; code: string; version: number; versionId: string; status: "draft" | "published" | "retired"; live: boolean;
  effectiveFrom: string | null; effectiveTo: string | null; name: string; description: string; sourceSystem: string; sourceField: string;
  dataType: string; unit: string; aggregation: string; additive: boolean; numeratorLabel: string; denominatorLabel: string;
  attribution: string; levels: string[]; dateBasis: string; periodGranularity: string; freshnessHours: number;
  validation: { min: string | null; max: string | null; allowNegative: boolean; maxDecimals: number }; revision: number; changeReason: string; publishedByEmail: string;
}
export interface MetricGroup { code: string; inForce: MetricVersion | null; draft: MetricVersion | null; versions: MetricVersion[] }

export interface Mapping {
  _id: string; sourceSystem: string; status: "PROPOSED" | "VERIFIED" | "REJECTED" | "REMOVED"; live: boolean; method: string; reason: string;
  validFrom: string; validTo: string | null; proposedByEmail: string; verifiedByEmail: string; verifiedAt: string | null; closedByEmail: string; closeReason: string; createdAt: string;
  externalId?: string; externalLabel?: string; externalEmail?: string; employee?: string; hrmsId?: string; employeeName?: string | null;
  kind?: string; externalValue?: string; unit?: string | null; unitName?: string | null; company?: string; companyName?: string | null; dimensionValue?: string;
  adAccountId?: string; campaignId?: string; campaignName?: string; ownerType?: string; owner?: string; ownerName?: string | null;
}

export interface Rate { _id: string; currency: string; baseCurrency: string; basePerUnit: string; unitsPerBase: string; rateSource: string; effectiveFrom: string; status: string; reason: string; enteredByEmail: string; withdrawnByEmail: string; withdrawReason: string; createdAt: string }
export interface CurrencyView {
  settings: { baseCurrency: string; defaultWeekend: number[]; companyWeekends: { company: string; weekend: number[]; companyName: string }[] };
  currencies: { _id: string; code: string; name: string; exponent: number; active: boolean }[];
  rates: Rate[];
  inForce: { currency: string; rate: Rate | null }[];
  today: string;
}

export interface Batch {
  _id: string; batchId: string; source: string; sourceCode: string; sourceVersion: number; mode: string; trigger: string;
  window: { since: string | null; from: string | null; to: string | null };
  status: "RUNNING" | "COMPLETE" | "PARTIAL" | "FAILED"; readiness: "NOT_READY" | "AWAITING_VERIFICATION" | "READY" | "REJECTED"; readinessReasons: string[];
  needsVerification: boolean;
  counts: { fetched: number; staged: number; unchanged: number; corrected: number; duplicates: number; quarantined: number; missing: number; invalid: number; pages: number; retries: number; withdrawn?: number };
  commitSeq?: number | null; committedAt?: string | null; metricCoverage?: MetricCoverage[];
  reconciliation: { supported: boolean; sourceCount: number | null; collectedCount: number | null; matched: boolean | null; detail: string };
  error: string; startedAt: string; finishedAt: string | null; startedByEmail: string; verifiedByEmail: string; verifiedAt: string | null; promotedAt: string | null; fileName: string;
}
export interface MetricCoverage { metric: string; received: number; placed: number; excluded: number; reasons?: Record<string, number>; status: "COMPLETE" | "INCOMPLETE" | "ACCEPTED"; acceptedByEmail: string; acceptReason: string }
export interface DataException {
  _id: string; batch: string; batchId: string | null; batchReadiness: string | null; source: string; sourceCode: string; sourceRecordId: string; metric: string;
  kind: string; message: string; record: Record<string, unknown> | null; status: "OPEN" | "RESOLVED" | "IGNORED"; resolvedByEmail: string; resolution: string; createdAt: string;
}
export interface Observation {
  _id: string; sourceCode: string; metric: string; metricVersion: number; sourceRecordId: string; entityType: string; entityName: string | null;
  companyName: string | null; departmentName: string | null; teamName: string | null; hrmsId: string | null; day: string; periodEnd: string | null; timeZone: string; businessDay: boolean;
  value: string | null; numerator: string | null; denominator: string | null; unit: string; nativeText: string | null; baseText: string | null;
  base: { rate: string; rateDay: string; direction: string } | null;
  quality: string; qualityNote: string; state: string; revision: number; batchId: string | null; batchReadiness: string | null; official: boolean; evidence: string;
  dimensions: { branch: string; brand: string; businessUnit: string; adAccountId: string; campaignId: string; platform?: string; salesOwner?: string };
  commitSeq?: number | null; supersededAtSeq?: number | null; businessKey?: string | null;
  visible?: boolean; coverage?: string; shadowedBy?: string | null; whyNotOfficial?: string | null;
}
export interface BatchDetail { batch: Batch; exceptions: DataException[]; observations: Observation[]; observationTotal?: number; hiddenObservations: number }

/* ── Task 04B ─────────────────────────────────────────────────────────────── */

export interface ObservationPage { items: Observation[]; total: number | null; nextCursor: string | null; asOfSeq: number; shadowedOnPage?: number }
export interface Totals {
  metric: string; aggregation: string; unit: string; official: boolean; asOfSeq: number; rowsRead: number;
  groups: { key: string | null; value: string | null; rows: number; withValue: number; missing: number; copiesRemoved: number }[];
}
export interface Lineage {
  observation: Observation; asOfSeq: number;
  batch: { batchId: string; mode: string; trigger: string; startedByEmail: string; startedAt: string; verifiedByEmail: string; verifiedAt: string | null; readiness: string; commitSeq: number | null; committedAt: string | null; metricCoverage: MetricCoverage[]; reconciliation: Batch["reconciliation"] } | null;
  source: { code: string; name: string; sourceSystem: string } | null;
  sourceVersion: { version: number; changedByEmail: string; reason: string; at: string } | null;
  metricVersion: MetricVersion | null;
  mapping: { externalId: string; hrmsId: string; verifiedByEmail: string; validFrom: string; validTo: string | null } | null;
  assignment: { validFrom: string; validTo: string | null } | null;
  rate: Rate | null;
  revisions: Observation[];
  sameEventElsewhere: { _id: string; sourceCode: string; sourceRecordId: string; day: string; quality: string }[];
}
export interface CoverageRow {
  source: { _id: string; code: string; name: string; status: string }; lastCommittedAt: string | null; fresh: boolean;
  metrics: { metric: string; received: number; placed: number; excluded: number; reasons: Record<string, number>; batches: number; incomplete: string[]; accepted: number; waiting: number; rejected: number; eligibility: string }[];
}
export interface Snapshot { visibleSeq: number; lastSeq: number; pendingCommits: number; contract: string }
export interface Readiness {
  productionConnected: boolean; note: string;
  systems: { system: string; adapter: string | null; stage: "WORKING_FIXTURE_TESTED" | "CONTRACT_ONLY" | "BLOCKED"; reads: string; blockers: string[]; contractVersion: number | null; productionConnected: boolean; sources: { code: string; name: string; status: string; credential: string; lastReadyAt: string | null }[] }[];
}
export interface MarketingReadiness {
  from: string; to: string; note: string; metricsDefined: Record<string, boolean>;
  campaigns: {
    key: string; platform: string; account: string; campaign: string;
    spend: { delivered: string | null; manualVerified: string | null; used: "PLATFORM_DELIVERED" | "MANUAL_VERIFIED" | null; financePayments: string | null };
    leads: Record<"received" | "unique" | "invalid" | "duplicate" | "qualified" | "pending" | "unqualified" | "duplicateInCrm", string | null>;
    excluded: Record<string, number>; duplicatesRemoved: Record<string, number>;
    cpl: { readiness: "READY" | "NOT_READY"; reasons: string[] }; cpql: { readiness: "READY" | "PROVISIONAL" | "NOT_READY"; reasons: string[] };
  }[];
}
export interface AlertRule { _id: string; name: string; kind: "FRESHNESS" | "OPEN_EXCEPTIONS" | "BATCH_NOT_READY" | "COVERAGE_INCOMPLETE"; source: string | null; sourceCode: string | null; threshold: number; recipients: string[]; cooldownHours: number; active: boolean; revision: number }
export interface RaisedAlert { _id: string; kind: string; sourceCode: string; message: string; recipients: string[]; transport: string; delivered: boolean; deliveryError: string; raisedAt: string }
export const ALERT_KIND: Record<AlertRule["kind"], { label: string; threshold: string }> = {
  FRESHNESS: { label: "No ready data for too long", threshold: "hours" },
  OPEN_EXCEPTIONS: { label: "Too many open exceptions", threshold: "exceptions" },
  BATCH_NOT_READY: { label: "A batch stays not ready", threshold: "hours" },
  COVERAGE_INCOMPLETE: { label: "Coverage gaps left unaccepted", threshold: "hours" },
};
export const STAGE: Record<Readiness["systems"][number]["stage"], { label: string; variant: Tone }> = {
  WORKING_FIXTURE_TESTED: { label: "Working adapter · fixture-tested", variant: "success" },
  CONTRACT_ONLY: { label: "Contract only", variant: "outline" },
  BLOCKED: { label: "Blocked", variant: "warning" },
};

export type Tone = "success" | "secondary" | "outline" | "warning" | "destructive";
export const READINESS: Record<Batch["readiness"], { label: string; variant: Tone }> = {
  READY: { label: "Ready: counts", variant: "success" },
  AWAITING_VERIFICATION: { label: "Awaiting verification", variant: "warning" },
  NOT_READY: { label: "Not ready", variant: "warning" },
  REJECTED: { label: "Rejected: never counts", variant: "secondary" },
};
export const QUALITY: Record<string, { label: string; variant: Tone; hint: string }> = {
  VALID: { label: "Valid", variant: "success", hint: "A value that can count" },
  ZERO: { label: "Genuine zero", variant: "success", hint: "The source says zero; it counts as zero" },
  MISSING: { label: "Missing", variant: "warning", hint: "No value: never treated as zero" },
  INVALID: { label: "Invalid", variant: "destructive", hint: "Not a usable value" },
  DUPLICATE: { label: "Duplicate", variant: "secondary", hint: "Seen twice" },
  STALE: { label: "Stale", variant: "warning", hint: "Computed too long before collection" },
  INCOMPLETE: { label: "Incomplete", variant: "warning", hint: "The source says it isn't final" },
  NOT_APPLICABLE: { label: "Not applicable", variant: "secondary", hint: "Doesn't apply" },
  AWAITING_VERIFICATION: { label: "Awaiting verification", variant: "warning", hint: "Uploaded or typed in; waits for a second person" },
  WITHDRAWN: { label: "Withdrawn", variant: "secondary", hint: "The source deleted or no longer has this record" },
};
export const FRESHNESS: Record<string, { label: string; variant: Tone }> = {
  fresh: { label: "Fresh", variant: "success" },
  stale: { label: "Stale", variant: "warning" },
  never: { label: "Never collected", variant: "outline" },
  not_active: { label: "Not active", variant: "secondary" },
};
export const EXCEPTION_LABEL: Record<string, string> = {
  UNMATCHED_EMPLOYEE: "Unmatched person", AMBIGUOUS_EMPLOYEE: "Ambiguous person", IDENTITY_AWAITING_VERIFICATION: "Identity waiting for verification",
  NO_ASSIGNMENT: "No assignment that day", UNMAPPED_ORG: "Unmapped unit", UNMAPPED_CAMPAIGN: "Campaign without owner", OUT_OF_SCOPE: "Outside the source's company",
  UNKNOWN_METRIC: "Unknown metric", METRIC_NOT_IN_FORCE: "No metric version that day", MISSING_DATE: "No date", INVALID_VALUE: "Invalid value",
  UNIT_MISMATCH: "Different unit", UNKNOWN_CURRENCY: "Unknown currency", NO_EXCHANGE_RATE: "No exchange rate", DUPLICATE_CONFLICT: "Conflicting duplicate",
  RECONCILIATION: "Reconciliation", FETCH_FAILED: "Fetch failed",
};
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
