import mongoose, { Schema, type Types } from "mongoose";

/*
 * DPMS Task 04A (2026-12-17): the data source engine's records.
 *
 *  - dpms_data_sources / dpms_data_source_versions: the registry, every change kept as a version.
 *  - dpms_metric_versions: metric definitions, versioned and effective-dated like policies.
 *  - dpms_source_identities / dpms_source_org_maps / dpms_campaign_owners: verified, effective-dated mappings from
 *    other systems' ids to HRMS employees, DPMS units and owners.
 *  - dpms_currencies / dpms_exchange_rates / dpms_data_settings: currencies, dated rates, the reporting currency and
 *    working weeks.
 *  - dpms_collection_batches / dpms_observations / dpms_data_exceptions: collection, the standardized data with its
 *    lineage and revisions, and everything set aside.
 *
 * Nothing here is ever deleted; records are retired, removed, superseded or resolved, and each change is audited.
 * Credentials are never stored: a source names the server variable that holds its secret.
 */

const refuse = (what: string) => Object.assign(new Error(what), { statusCode: 409 });
function noDeletes(schema: Schema, what: string, alsoUpdates = false) {
  const ops = ["deleteOne", "deleteMany", "findOneAndDelete", "replaceOne", ...(alsoUpdates ? ["updateMany", "findOneAndUpdate"] : [])] as const;
  for (const op of ops) schema.pre(op as "deleteOne", function (next) { next(refuse(what)); });
}

export const CONNECTION_TYPES = ["INTERNAL_API", "EXTERNAL_API", "READONLY_DB", "FILE_IMPORT", "MANUAL", "WEBHOOK"] as const;
export type ConnectionType = (typeof CONNECTION_TYPES)[number];
export const SOURCE_STATUSES = ["draft", "active", "paused", "retired"] as const;

/* ── Sources ──────────────────────────────────────────────────────────────── */

export interface SyncConfig {
  /** "manual": only when somebody starts it; "daily": also every day at `time` (Dubai). */
  schedule: "manual" | "daily";
  time: string;
  defaultMode: "INCREMENTAL" | "FULL";
  pageSize: number;
  rateLimitPerMinute: number;
  maxRetries: number;
  retryBaseMs: number;
  freshnessHours: number;
  backfillMaxDays: number;
  /** Incremental collection re-reads this many minutes before its cursor (records sharing a timestamp; clock skew). */
  lookbackMinutes: number;
}

export interface IDpmsDataSource {
  _id: Types.ObjectId;
  tenant: string;
  /** Stable, never reused: SRC-… */
  code: string;
  name: string;
  description: string;
  owner: string;
  connectionType: ConnectionType;
  adapterKey: string;
  /** The identity namespace of the system's ids, e.g. SALES_CRM_DUBAI. Mappings are per namespace. */
  sourceSystem: string;
  /** What the source's data may be attributed to: one company, or the group. */
  authorizedScopeType: "COMPANY" | "GROUP";
  authorizedScope: Types.ObjectId;
  status: (typeof SOURCE_STATUSES)[number];
  /** Adapter settings, validated by the adapter. Never a secret: secrets are referenced by credentialRef. */
  config: Record<string, unknown>;
  /** The NAME of a server variable (DPMS_CRED_…) holding the secret. Never the value. */
  credentialRef: string | null;
  /**
   * What the credential was approved for (Task 04B, A8): this source, this adapter contract, these destinations. A
   * request carries the credential only while all three still match; changing the source's settings to point
   * elsewhere needs the credentials holder to bind it again.
   */
  credentialBinding: { adapterKey: string; contractVersion: number; origins: string[]; boundAt: Date | null; boundByEmail: string; status: "NONE" | "BOUND" | "REBIND_REQUIRED" };
  sync: SyncConfig;
  connection: { status: "unknown" | "ok" | "failing" | "disabled"; checkedAt: Date | null; detail: string };
  /** Incremental collection resumes from here; moved only by a batch that fetched everything. */
  cursor: { since: Date | null };
  version: number;
  revision: number;
  createdByEmail: string;
  updatedByEmail: string;
  createdAt: Date;
  updatedAt: Date;
}

const syncConfigSchema = new Schema<SyncConfig>({
  schedule: { type: String, enum: ["manual", "daily"], default: "manual" },
  time: { type: String, default: "03:00", match: /^([01]\d|2[0-3]):[0-5]\d$/ },
  defaultMode: { type: String, enum: ["INCREMENTAL", "FULL"], default: "INCREMENTAL" },
  pageSize: { type: Number, default: 100, min: 1, max: 1000 },
  rateLimitPerMinute: { type: Number, default: 60, min: 1, max: 6000 },
  maxRetries: { type: Number, default: 3, min: 0, max: 10 },
  retryBaseMs: { type: Number, default: 1000, min: 0, max: 60000 },
  freshnessHours: { type: Number, default: 26, min: 1, max: 24 * 90 },
  backfillMaxDays: { type: Number, default: 366, min: 1, max: 3660 },
  lookbackMinutes: { type: Number, default: 60, min: 0, max: 7 * 24 * 60 },
}, { _id: false });

const dataSourceSchema = new Schema<IDpmsDataSource>(
  {
    tenant: { type: String, required: true },
    code: { type: String, required: true, match: /^SRC-[A-Z0-9-]{2,40}$/ },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 600, default: "" },
    owner: { type: String, trim: true, maxlength: 160, default: "" },
    connectionType: { type: String, enum: CONNECTION_TYPES, required: true },
    adapterKey: { type: String, required: true },
    sourceSystem: { type: String, required: true, match: /^[A-Z][A-Z0-9_]{1,40}$/ },
    authorizedScopeType: { type: String, enum: ["COMPANY", "GROUP"], required: true },
    authorizedScope: { type: Schema.Types.ObjectId, required: true },
    status: { type: String, enum: SOURCE_STATUSES, default: "draft" },
    config: { type: Schema.Types.Mixed, default: {} },
    credentialRef: { type: String, default: null, match: /^DPMS_CRED_[A-Z0-9_]{2,60}$/ },
    credentialBinding: {
      adapterKey: { type: String, default: "" }, contractVersion: { type: Number, default: 0 }, origins: { type: [String], default: [] },
      boundAt: { type: Date, default: null }, boundByEmail: { type: String, default: "" },
      status: { type: String, enum: ["NONE", "BOUND", "REBIND_REQUIRED"], default: "NONE" },
    },
    sync: { type: syncConfigSchema, default: () => ({}) },
    connection: {
      status: { type: String, enum: ["unknown", "ok", "failing", "disabled"], default: "unknown" },
      checkedAt: { type: Date, default: null },
      detail: { type: String, default: "", maxlength: 500 },
    },
    cursor: { since: { type: Date, default: null } },
    version: { type: Number, default: 1 },
    revision: { type: Number, default: 1 },
    createdByEmail: { type: String, default: "" },
    updatedByEmail: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false, collection: "dpms_data_sources", minimize: false }
);
dataSourceSchema.index({ tenant: 1, code: 1 }, { unique: true });
dataSourceSchema.index({ tenant: 1, status: 1 });
// One credential, one source: another source can't reuse it to send it somewhere else.
dataSourceSchema.index({ tenant: 1, credentialRef: 1 }, { unique: true, partialFilterExpression: { credentialRef: { $type: "string" } }, name: "one_source_per_credential" });
noDeletes(dataSourceSchema, "Data sources are retired, never deleted.");
export const DpmsDataSource = mongoose.model<IDpmsDataSource>("DpmsDataSource", dataSourceSchema);

/** Every saved state of a source: what it was, who changed it and why. */
export interface IDpmsDataSourceVersion {
  _id: Types.ObjectId;
  tenant: string;
  source: Types.ObjectId;
  code: string;
  version: number;
  snapshot: Record<string, unknown>;
  changedByEmail: string;
  reason: string;
  at: Date;
}
const sourceVersionSchema = new Schema<IDpmsDataSourceVersion>(
  {
    tenant: { type: String, required: true },
    source: { type: Schema.Types.ObjectId, required: true },
    code: { type: String, required: true },
    version: { type: Number, required: true },
    snapshot: { type: Schema.Types.Mixed, required: true },
    changedByEmail: { type: String, default: "" },
    reason: { type: String, default: "", maxlength: 500 },
    at: { type: Date, required: true },
  },
  { versionKey: false, collection: "dpms_data_source_versions", minimize: false }
);
sourceVersionSchema.index({ tenant: 1, source: 1, version: 1 }, { unique: true });
noDeletes(sourceVersionSchema, "Source versions are history: never changed or deleted.", true);
sourceVersionSchema.pre("save", function (next) { if (!this.isNew) return next(refuse("Source versions are history: never changed.")); next(); });
export const DpmsDataSourceVersion = mongoose.model<IDpmsDataSourceVersion>("DpmsDataSourceVersion", sourceVersionSchema);

/* ── Metrics ──────────────────────────────────────────────────────────────── */

export const METRIC_DATA_TYPES = ["INTEGER", "DECIMAL", "MONEY", "PERCENT", "DURATION", "RATIO"] as const;
export const AGGREGATIONS = ["SUM", "AVERAGE", "MIN", "MAX", "LATEST", "RATIO_OF_SUMS"] as const;
export const ATTRIBUTIONS = ["EMPLOYEE", "CAMPAIGN", "ORG_UNIT"] as const;
export const LEVELS = ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"] as const;

export interface MetricValidation { min: string | null; max: string | null; allowNegative: boolean; maxDecimals: number }

export interface IDpmsMetricVersion {
  _id: Types.ObjectId;
  tenant: string;
  /** Unique metric code, e.g. LEAD_COUNT. */
  code: string;
  version: number;
  /** CODE-V1 … never reused. */
  versionId: string;
  status: "draft" | "published" | "retired";
  /** Unique among published versions while open: the one in force. */
  live: boolean;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  name: string;
  description: string;
  /** The source system it comes from (a source's sourceSystem), and the field there. */
  sourceSystem: string;
  sourceField: string;
  /** Source of truth (Task 04B, A9): when sources report the same business event, the first source listed wins. */
  sourcePrecedence: string[];
  /**
   * Task 05 review (A1): sources whose READY, COMPLETE, reconciled collection covering a whole period proves that a
   * period without records had no events (a genuine zero). Empty: no source can prove it, so no records is MISSING.
   */
  zeroCoverageSources: string[];
  businessKeyed: boolean;
  dataType: (typeof METRIC_DATA_TYPES)[number];
  /** count, hours, minutes, days, percent, or "money" (the currency is on each observation). */
  unit: string;
  aggregation: (typeof AGGREGATIONS)[number];
  /** Can values be added across people, days or units? False for averages, ratios, latest values. */
  additive: boolean;
  numeratorLabel: string;
  denominatorLabel: string;
  attribution: (typeof ATTRIBUTIONS)[number];
  levels: (typeof LEVELS)[number][];
  /** EVENT: each observation is an event on a day. PERIOD: a value for a whole period (e.g. a month). */
  dateBasis: "EVENT" | "PERIOD";
  periodGranularity: "DAY" | "MONTH";
  freshnessHours: number;
  validation: MetricValidation;
  changeReason: string;
  createdByEmail: string;
  publishedByEmail: string;
  publishedAt: Date | null;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

const metricSchema = new Schema<IDpmsMetricVersion>(
  {
    tenant: { type: String, required: true },
    code: { type: String, required: true, match: /^[A-Z][A-Z0-9_]{1,50}$/ },
    version: { type: Number, required: true, min: 1 },
    versionId: { type: String, required: true },
    status: { type: String, enum: ["draft", "published", "retired"], default: "draft" },
    live: { type: Boolean, default: false },
    effectiveFrom: { type: Date, default: null },
    effectiveTo: { type: Date, default: null },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 600, default: "" },
    sourceSystem: { type: String, required: true, match: /^[A-Z][A-Z0-9_]{1,40}$/ },
    sourceField: { type: String, required: true, trim: true, maxlength: 120 },
    sourcePrecedence: { type: [String], default: [] },
    zeroCoverageSources: { type: [String], default: [] },
    /** Task 05: the metric's records carry a business key, so distinct events can be counted. */
    businessKeyed: { type: Boolean, default: false },
    dataType: { type: String, enum: METRIC_DATA_TYPES, required: true },
    unit: { type: String, required: true, trim: true, maxlength: 20 },
    aggregation: { type: String, enum: AGGREGATIONS, required: true },
    additive: { type: Boolean, required: true },
    numeratorLabel: { type: String, default: "", maxlength: 80 },
    denominatorLabel: { type: String, default: "", maxlength: 80 },
    attribution: { type: String, enum: ATTRIBUTIONS, required: true },
    levels: { type: [{ type: String, enum: LEVELS }], default: [] },
    dateBasis: { type: String, enum: ["EVENT", "PERIOD"], default: "EVENT" },
    periodGranularity: { type: String, enum: ["DAY", "MONTH"], default: "DAY" },
    freshnessHours: { type: Number, default: 26, min: 1 },
    validation: {
      min: { type: String, default: null },
      max: { type: String, default: null },
      allowNegative: { type: Boolean, default: false },
      maxDecimals: { type: Number, default: 2, min: 0, max: 6 },
    },
    changeReason: { type: String, default: "", maxlength: 500 },
    createdByEmail: { type: String, default: "" },
    publishedByEmail: { type: String, default: "" },
    publishedAt: { type: Date, default: null },
    revision: { type: Number, default: 1 },
  },
  { timestamps: true, versionKey: false, collection: "dpms_metric_versions" }
);
metricSchema.index({ tenant: 1, code: 1, version: 1 }, { unique: true });
metricSchema.index({ tenant: 1, code: 1 }, { unique: true, partialFilterExpression: { status: "draft" }, name: "one_draft_per_metric" });
metricSchema.index({ tenant: 1, code: 1, live: 1 }, { unique: true, partialFilterExpression: { live: true }, name: "one_live_per_metric" });
noDeletes(metricSchema, "Metric versions are retired, never deleted (a draft is discarded through the service).", true);
/** A published version's definition never changes; only its closing fields may. */
const METRIC_CLOSING = new Set(["status", "live", "effectiveTo", "updatedAt", "revision"]);
metricSchema.pre("save", async function (next) {
  if (this.isNew) return next();
  const stored = await (this.constructor as mongoose.Model<IDpmsMetricVersion>).findById(this._id).select("status").lean();
  if (stored && stored.status !== "draft") {
    const changed = this.modifiedPaths().filter((p) => !METRIC_CLOSING.has(p.split(".")[0]));
    if (changed.length) return next(refuse(`A ${stored.status} metric version can't be changed. Make a new version.`));
    if (stored.status === "retired") return next(refuse("A retired metric version stays retired."));
  }
  next();
});
export const DpmsMetricVersion = mongoose.model<IDpmsMetricVersion>("DpmsMetricVersion", metricSchema);

/* ── Mappings ─────────────────────────────────────────────────────────────── */

export const MAPPING_STATUSES = ["PROPOSED", "VERIFIED", "REJECTED", "REMOVED"] as const;
interface MappingCommon {
  tenant: string;
  sourceSystem: string;
  /** [validFrom, validTo): the mapping holds for events inside it. */
  validFrom: Date;
  validTo: Date | null;
  status: (typeof MAPPING_STATUSES)[number];
  /** True while PROPOSED or VERIFIED: the only ones that may overlap-check and match. */
  live: boolean;
  method: string;
  reason: string;
  proposedByEmail: string;
  verifiedBy: Types.ObjectId | null;
  verifiedByEmail: string;
  verifiedAt: Date | null;
  closedByEmail: string;
  closedAt: Date | null;
  closeReason: string;
  createdAt: Date;
}
const mappingCommon = {
  tenant: { type: String, required: true },
  sourceSystem: { type: String, required: true, match: /^[A-Z][A-Z0-9_]{1,40}$/ },
  validFrom: { type: Date, required: true },
  validTo: { type: Date, default: null },
  status: { type: String, enum: MAPPING_STATUSES, default: "PROPOSED" as (typeof MAPPING_STATUSES)[number] },
  live: { type: Boolean, default: true },
  method: { type: String, default: "MANUAL" },
  reason: { type: String, trim: true, maxlength: 500, default: "" },
  proposedByEmail: { type: String, default: "" },
  verifiedBy: { type: Schema.Types.ObjectId, default: null },
  verifiedByEmail: { type: String, default: "" },
  verifiedAt: { type: Date, default: null },
  closedByEmail: { type: String, default: "" },
  closedAt: { type: Date, default: null },
  closeReason: { type: String, default: "", maxlength: 500 },
};

/** Another system's user id → an HRMS employee, for a span of time. Never by name. */
export interface IDpmsSourceIdentity extends MappingCommon {
  _id: Types.ObjectId;
  externalId: string;
  /** Shown to people deciding; never used to match. */
  externalLabel: string;
  externalEmail: string;
  employee: Types.ObjectId;
  hrmsId: string;
}
const sourceIdentitySchema = new Schema<IDpmsSourceIdentity>(
  {
    ...mappingCommon,
    externalId: { type: String, required: true, trim: true, maxlength: 120 },
    externalLabel: { type: String, default: "", maxlength: 160 },
    externalEmail: { type: String, default: "", lowercase: true, trim: true, maxlength: 160 },
    employee: { type: Schema.Types.ObjectId, required: true },
    hrmsId: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: "dpms_source_identities" }
);
sourceIdentitySchema.index({ tenant: 1, sourceSystem: 1, externalId: 1, validFrom: 1 }, { unique: true, partialFilterExpression: { live: true }, name: "one_live_identity_per_start" });
sourceIdentitySchema.index({ tenant: 1, employee: 1 });
sourceIdentitySchema.index({ tenant: 1, status: 1 });
noDeletes(sourceIdentitySchema, "Identity mappings are removed or rejected, never deleted.", true);
export const DpmsSourceIdentity = mongoose.model<IDpmsSourceIdentity>("DpmsSourceIdentity", sourceIdentitySchema);

export const ORG_MAP_KINDS = ["COMPANY", "BRANCH", "DEPARTMENT", "TEAM", "BRAND", "BUSINESS_UNIT"] as const;
/** Another system's organization value (a company name or id, a branch, a brand…) → DPMS. */
export interface IDpmsSourceOrgMap extends MappingCommon {
  _id: Types.ObjectId;
  kind: (typeof ORG_MAP_KINDS)[number];
  /** Normalised (trimmed, lower-case) for matching; the label as the source writes it. */
  externalValue: string;
  externalLabel: string;
  /** A DPMS unit for COMPANY, DEPARTMENT and TEAM; for BRANCH, BRAND and BUSINESS_UNIT, the company plus a label. */
  unit: Types.ObjectId | null;
  company: Types.ObjectId;
  dimensionValue: string;
}
const orgMapSchema = new Schema<IDpmsSourceOrgMap>(
  {
    ...mappingCommon,
    kind: { type: String, enum: ORG_MAP_KINDS, required: true },
    externalValue: { type: String, required: true, lowercase: true, trim: true, maxlength: 160 },
    externalLabel: { type: String, default: "", maxlength: 160 },
    unit: { type: Schema.Types.ObjectId, default: null },
    company: { type: Schema.Types.ObjectId, required: true },
    dimensionValue: { type: String, default: "", maxlength: 120 },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: "dpms_source_org_maps" }
);
orgMapSchema.index({ tenant: 1, sourceSystem: 1, kind: 1, externalValue: 1, validFrom: 1 }, { unique: true, partialFilterExpression: { live: true }, name: "one_live_org_map_per_start" });
orgMapSchema.index({ tenant: 1, company: 1 });
noDeletes(orgMapSchema, "Organization mappings are removed, never deleted.", true);
export const DpmsSourceOrgMap = mongoose.model<IDpmsSourceOrgMap>("DpmsSourceOrgMap", orgMapSchema);

/** An advertising account, or one campaign in it, → whoever owns its results. */
export interface IDpmsCampaignOwner extends MappingCommon {
  _id: Types.ObjectId;
  adAccountId: string;
  /** Empty: the whole account (a campaign-level mapping wins over it). */
  campaignId: string;
  campaignName: string;
  ownerType: "EMPLOYEE" | "DEPARTMENT" | "COMPANY";
  owner: Types.ObjectId;
  company: Types.ObjectId;
}
const campaignOwnerSchema = new Schema<IDpmsCampaignOwner>(
  {
    ...mappingCommon,
    adAccountId: { type: String, required: true, trim: true, maxlength: 120 },
    campaignId: { type: String, default: "", trim: true, maxlength: 120 },
    campaignName: { type: String, default: "", maxlength: 200 },
    ownerType: { type: String, enum: ["EMPLOYEE", "DEPARTMENT", "COMPANY"], required: true },
    owner: { type: Schema.Types.ObjectId, required: true },
    company: { type: Schema.Types.ObjectId, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: "dpms_campaign_owners" }
);
campaignOwnerSchema.index({ tenant: 1, sourceSystem: 1, adAccountId: 1, campaignId: 1, validFrom: 1 }, { unique: true, partialFilterExpression: { live: true }, name: "one_live_owner_per_start" });
campaignOwnerSchema.index({ tenant: 1, company: 1 });
noDeletes(campaignOwnerSchema, "Campaign ownership is removed, never deleted.", true);
export const DpmsCampaignOwner = mongoose.model<IDpmsCampaignOwner>("DpmsCampaignOwner", campaignOwnerSchema);

/* ── Currency and calendar ────────────────────────────────────────────────── */

export interface IDpmsCurrency { _id: Types.ObjectId; tenant: string; code: string; name: string; exponent: number; active: boolean; verified: boolean; addedByEmail: string; verifiedByEmail: string }
const currencySchema = new Schema<IDpmsCurrency>(
  {
    tenant: { type: String, required: true },
    code: { type: String, required: true, match: /^[A-Z]{3}$/ },
    name: { type: String, required: true, maxlength: 60 },
    /** Digits after the decimal point in the currency's minor unit: AED 2, JPY 0, KWD 3. */
    exponent: { type: Number, required: true, min: 0, max: 4 },
    active: { type: Boolean, default: true },
    /** A currency added by a person counts only after a second person verifies it (code and minor units). */
    verified: { type: Boolean, default: false },
    addedByEmail: { type: String, default: "" },
    verifiedByEmail: { type: String, default: "" },
  },
  { versionKey: false, collection: "dpms_currencies" }
);
currencySchema.index({ tenant: 1, code: 1 }, { unique: true });
noDeletes(currencySchema, "Currencies are deactivated, never deleted.");
export const DpmsCurrency = mongoose.model<IDpmsCurrency>("DpmsCurrency", currencySchema);

/**
 * A dated exchange rate, stated in one direction only: basePerUnit = how many units of the reporting currency one
 * unit of `currency` is worth (1 INR = 0.044 AED). Converting to the reporting currency always MULTIPLIES by it.
 * Never edited: a new rate starts a new row; a mistaken one is withdrawn with a reason.
 */
export interface IDpmsExchangeRate {
  _id: Types.ObjectId;
  tenant: string;
  currency: string;
  baseCurrency: string;
  /** Decimal string, up to 10 decimals. */
  basePerUnit: string;
  /** Where the rate comes from: "Finance policy rate", "Central bank reference", … */
  rateSource: string;
  /** YYYY-MM-DD, the first day (in the observation's company time zone) the rate applies. */
  effectiveFrom: string;
  status: "ACTIVE" | "WITHDRAWN";
  reason: string;
  enteredByEmail: string;
  withdrawnByEmail: string;
  withdrawnAt: Date | null;
  withdrawReason: string;
  createdAt: Date;
}
const rateSchema = new Schema<IDpmsExchangeRate>(
  {
    tenant: { type: String, required: true },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    baseCurrency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    basePerUnit: { type: String, required: true, match: /^\d{1,9}(\.\d{1,10})?$/ },
    rateSource: { type: String, required: true, trim: true, maxlength: 160 },
    effectiveFrom: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    status: { type: String, enum: ["ACTIVE", "WITHDRAWN"], default: "ACTIVE" },
    reason: { type: String, trim: true, maxlength: 500, default: "" },
    enteredByEmail: { type: String, default: "" },
    withdrawnByEmail: { type: String, default: "" },
    withdrawnAt: { type: Date, default: null },
    withdrawReason: { type: String, default: "", maxlength: 500 },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: "dpms_exchange_rates" }
);
rateSchema.index({ tenant: 1, currency: 1, baseCurrency: 1, effectiveFrom: 1 }, { unique: true, partialFilterExpression: { status: "ACTIVE" }, name: "one_rate_per_day" });
noDeletes(rateSchema, "Exchange rates are withdrawn, never deleted or rewritten.", true);
export const DpmsExchangeRate = mongoose.model<IDpmsExchangeRate>("DpmsExchangeRate", rateSchema);

/** The group's reporting currency and each company's working week. One per tenant. */
export interface IDpmsDataSettings {
  _id: Types.ObjectId;
  tenant: string;
  baseCurrency: string;
  /** Weekend days (0 Sunday … 6 Saturday) when a company sets none. */
  defaultWeekend: number[];
  companyWeekends: { company: Types.ObjectId; weekend: number[] }[];
  revision: number;
  updatedByEmail: string;
}
const dataSettingsSchema = new Schema<IDpmsDataSettings>(
  {
    tenant: { type: String, required: true },
    baseCurrency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    defaultWeekend: { type: [Number], default: [0, 6] },
    companyWeekends: { type: [{ company: Schema.Types.ObjectId, weekend: [Number], _id: false }], default: [] },
    revision: { type: Number, default: 1 },
    updatedByEmail: { type: String, default: "" },
  },
  { versionKey: false, collection: "dpms_data_settings" }
);
dataSettingsSchema.index({ tenant: 1 }, { unique: true });
noDeletes(dataSettingsSchema, "Data settings are changed, never deleted.");
export const DpmsDataSettings = mongoose.model<IDpmsDataSettings>("DpmsDataSettings", dataSettingsSchema);

/* ── Collection ───────────────────────────────────────────────────────────── */

export const BATCH_STATUSES = ["RUNNING", "COMPLETE", "PARTIAL", "FAILED"] as const;
/**
 * READY is the only state whose data counts officially. NOT_READY: something must be fixed (exceptions, a failed
 * reconciliation, pages not fetched). AWAITING_VERIFICATION: complete, but a second person must confirm it (imports,
 * hand entry, sources that can't be reconciled). REJECTED: failed, or rejected by a person; never counts.
 */
export const READINESS = ["NOT_READY", "AWAITING_VERIFICATION", "READY", "REJECTED"] as const;

export interface IDpmsCollectionBatch {
  _id: Types.ObjectId;
  tenant: string;
  /** B-… readable id. */
  batchId: string;
  source: Types.ObjectId;
  sourceCode: string;
  sourceVersion: number;
  mode: "INCREMENTAL" | "FULL" | "BACKFILL" | "IMPORT" | "MANUAL" | "REPLAY" | "REATTRIBUTE";
  trigger: "MANUAL" | "SCHEDULE" | "UPLOAD" | "ENTRY";
  window: { since: Date | null; from: Date | null; to: Date | null };
  status: (typeof BATCH_STATUSES)[number];
  readiness: (typeof READINESS)[number];
  readinessReasons: string[];
  needsVerification: boolean;
  counts: { fetched: number; staged: number; unchanged: number; corrected: number; duplicates: number; quarantined: number; missing: number; invalid: number; pages: number; retries: number; withdrawn: number };
  reconciliation: { supported: boolean; sourceCount: number | null; collectedCount: number | null; matched: boolean | null; detail: string };
  maxSourceUpdatedAt: Date | null;
  error: string;
  startedAt: Date;
  finishedAt: Date | null;
  heartbeatAt: Date;
  startedBy: Types.ObjectId | null;
  startedByEmail: string;
  verifiedByEmail: string;
  verifiedAt: Date | null;
  promotedAt: Date | null;
  fileName: string;
  /** Fencing (A7): only the worker holding this token may write to the batch. */
  lockToken: string;
  /** Commit (A3): the sequence at which the batch's rows became visible together; null until committed. */
  commitSeq: number | null;
  committedAt: Date | null;
  /** Coverage per metric (A5): what arrived, what was placed, what was excluded and why, and whether that is accepted. */
  metricCoverage: MetricCoverage[];
  /** Candidate incremental cursor (A4): moved onto the source only when this batch commits. */
  cursorCandidate: Date | null;
  /** Per metric: records received and placed in this batch (for coverage). */
  metricCounts: Record<string, { received: number; placed: number }>;
}

export interface MetricCoverage {
  metric: string;
  received: number;
  placed: number;
  excluded: number;
  reasons: Record<string, number>;
  /** COMPLETE: nothing excluded. INCOMPLETE: something excluded; not eligible until accepted. ACCEPTED: a person accepted the gap. */
  status: "COMPLETE" | "INCOMPLETE" | "ACCEPTED";
  acceptedByEmail: string;
  acceptReason: string;
}
const batchSchema = new Schema<IDpmsCollectionBatch>(
  {
    tenant: { type: String, required: true },
    batchId: { type: String, required: true },
    source: { type: Schema.Types.ObjectId, required: true },
    sourceCode: { type: String, required: true },
    sourceVersion: { type: Number, required: true },
    mode: { type: String, enum: ["INCREMENTAL", "FULL", "BACKFILL", "IMPORT", "MANUAL", "REPLAY", "REATTRIBUTE"], required: true },
    trigger: { type: String, enum: ["MANUAL", "SCHEDULE", "UPLOAD", "ENTRY"], required: true },
    window: { since: { type: Date, default: null }, from: { type: Date, default: null }, to: { type: Date, default: null } },
    status: { type: String, enum: BATCH_STATUSES, default: "RUNNING" },
    readiness: { type: String, enum: READINESS, default: "NOT_READY" },
    readinessReasons: { type: [String], default: [] },
    needsVerification: { type: Boolean, default: false },
    counts: {
      fetched: { type: Number, default: 0 }, staged: { type: Number, default: 0 }, unchanged: { type: Number, default: 0 },
      corrected: { type: Number, default: 0 }, duplicates: { type: Number, default: 0 }, quarantined: { type: Number, default: 0 },
      missing: { type: Number, default: 0 }, invalid: { type: Number, default: 0 }, pages: { type: Number, default: 0 }, retries: { type: Number, default: 0 },
      withdrawn: { type: Number, default: 0 },
    },
    reconciliation: {
      supported: { type: Boolean, default: false }, sourceCount: { type: Number, default: null },
      collectedCount: { type: Number, default: null }, matched: { type: Boolean, default: null }, detail: { type: String, default: "" },
    },
    maxSourceUpdatedAt: { type: Date, default: null },
    error: { type: String, default: "", maxlength: 1000 },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date, default: null },
    heartbeatAt: { type: Date, required: true },
    startedBy: { type: Schema.Types.ObjectId, default: null },
    startedByEmail: { type: String, default: "" },
    verifiedByEmail: { type: String, default: "" },
    verifiedAt: { type: Date, default: null },
    promotedAt: { type: Date, default: null },
    lockToken: { type: String, default: "" },
    commitSeq: { type: Number, default: null },
    committedAt: { type: Date, default: null },
    metricCoverage: {
      type: [{ metric: String, received: Number, placed: Number, excluded: Number, reasons: { type: Schema.Types.Mixed, default: {} },
        status: { type: String, enum: ["COMPLETE", "INCOMPLETE", "ACCEPTED"] }, acceptedByEmail: { type: String, default: "" }, acceptReason: { type: String, default: "" }, _id: false }],
      default: [],
    },
    cursorCandidate: { type: Date, default: null },
    metricCounts: { type: Schema.Types.Mixed, default: {} },
    fileName: { type: String, default: "", maxlength: 200 },
  },
  { versionKey: false, collection: "dpms_collection_batches" }
);
batchSchema.index({ tenant: 1, batchId: 1 }, { unique: true });
// One collection at a time per source, even in a race: the second insert fails here.
batchSchema.index({ tenant: 1, source: 1 }, { unique: true, partialFilterExpression: { status: "RUNNING" }, name: "one_running_batch_per_source" });
batchSchema.index({ tenant: 1, source: 1, startedAt: -1 });
batchSchema.index({ tenant: 1, readiness: 1 });
batchSchema.index({ tenant: 1, commitSeq: 1 }, { unique: true, partialFilterExpression: { commitSeq: { $type: "number" } }, name: "one_batch_per_commit" });
noDeletes(batchSchema, "Collection batches are history: never deleted.", true);
export const DpmsCollectionBatch = mongoose.model<IDpmsCollectionBatch>("DpmsCollectionBatch", batchSchema);

export const QUALITY = ["VALID", "ZERO", "MISSING", "INVALID", "DUPLICATE", "STALE", "INCOMPLETE", "NOT_APPLICABLE", "AWAITING_VERIFICATION", "WITHDRAWN"] as const;
export type Quality = (typeof QUALITY)[number];
/** Only these qualities, in a READY batch and the current revision, count officially. */
export const OFFICIAL_QUALITIES: Quality[] = ["VALID", "ZERO"];

export interface Money { currency: string; amountMinor: number }
export interface BaseMoney extends Money { rate: string; rateId: Types.ObjectId | null; rateDay: string; direction: "MULTIPLY_BY_BASE_PER_UNIT" | "SAME_CURRENCY" }

/**
 * One standardized fact: a metric's value for one entity on one day (or period), and where it came from. Each
 * correction is a new revision; the previous one is kept, SUPERSEDED. Staged rows belong to a batch that isn't
 * READY yet and count for nothing.
 */
export interface IDpmsObservation {
  _id: Types.ObjectId;
  tenant: string;
  source: Types.ObjectId;
  sourceCode: string;
  sourceVersion: number;
  metric: string;
  metricVersion: number;
  sourceRecordId: string;
  entityType: "EMPLOYEE" | "TEAM" | "DEPARTMENT" | "COMPANY" | "GROUP";
  entity: Types.ObjectId | null;
  hrmsId: string | null;
  /** The assignment in force on the event day, and the organization it gave. */
  assignment: Types.ObjectId | null;
  company: Types.ObjectId | null;
  department: Types.ObjectId | null;
  /** Only a team with a permanent id: derived teams are never used for official attribution (DEP-02). */
  team: Types.ObjectId | null;
  dimensions: { branch: string; brand: string; businessUnit: string; adAccountId: string; campaignId: string; platform: string; salesOwner: string };
  observedAt: Date;
  /** YYYY-MM-DD in the company's time zone; for PERIOD metrics, the first day of the period. */
  day: string;
  periodEnd: string | null;
  timeZone: string;
  businessDay: boolean;
  /** Decimal strings, null when there is no value (never a stand-in zero). */
  value: string | null;
  numerator: string | null;
  denominator: string | null;
  unit: string;
  native: Money | null;
  base: BaseMoney | null;
  quality: Quality;
  qualityNote: string;
  sourceTimestamp: Date | null;
  collectedAt: Date;
  batch: Types.ObjectId;
  evidence: string;
  contentHash: string;
  revision: number;
  /**
   * STAGED: in a batch not committed (counts for nothing). COMMITTED: visible from commitSeq until supersededAtSeq.
   * DISCARDED: its batch was rejected or failed. (CURRENT and SUPERSEDED are Task 04A's names, moved by the migration.)
   */
  state: "STAGED" | "COMMITTED" | "DISCARDED" | "CURRENT" | "SUPERSEDED";
  commitSeq: number | null;
  supersededAtSeq: number | null;
  /** The business event across sources (A9): the same lead, payment or spend line reported by two systems. Hashed. */
  businessKey: string | null;
  /** The reduced record it came from (subject, date), so a corrected mapping can re-attribute it (A10). */
  subject: Record<string, unknown> | null;
  supersedes: Types.ObjectId | null;
  supersededBy: Types.ObjectId | null;
  supersededAt: Date | null;
}
const moneySchema = { currency: { type: String }, amountMinor: { type: Number } };
const observationSchema = new Schema<IDpmsObservation>(
  {
    tenant: { type: String, required: true },
    source: { type: Schema.Types.ObjectId, required: true },
    sourceCode: { type: String, required: true },
    sourceVersion: { type: Number, required: true },
    metric: { type: String, required: true },
    metricVersion: { type: Number, required: true },
    sourceRecordId: { type: String, required: true, maxlength: 200 },
    entityType: { type: String, enum: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"], required: true },
    entity: { type: Schema.Types.ObjectId, default: null },
    hrmsId: { type: String, default: null },
    assignment: { type: Schema.Types.ObjectId, default: null },
    company: { type: Schema.Types.ObjectId, default: null },
    department: { type: Schema.Types.ObjectId, default: null },
    team: { type: Schema.Types.ObjectId, default: null },
    dimensions: {
      branch: { type: String, default: "" }, brand: { type: String, default: "" }, businessUnit: { type: String, default: "" },
      adAccountId: { type: String, default: "" }, campaignId: { type: String, default: "" },
      platform: { type: String, default: "" }, salesOwner: { type: String, default: "" },
    },
    observedAt: { type: Date, required: true },
    day: { type: String, required: true },
    periodEnd: { type: String, default: null },
    timeZone: { type: String, required: true },
    businessDay: { type: Boolean, required: true },
    value: { type: String, default: null },
    numerator: { type: String, default: null },
    denominator: { type: String, default: null },
    unit: { type: String, required: true },
    native: { type: new Schema(moneySchema, { _id: false }), default: null },
    base: {
      type: new Schema({ ...moneySchema, rate: String, rateId: Schema.Types.ObjectId, rateDay: String, direction: String }, { _id: false }),
      default: null,
    },
    quality: { type: String, enum: QUALITY, required: true },
    qualityNote: { type: String, default: "", maxlength: 300 },
    sourceTimestamp: { type: Date, default: null },
    collectedAt: { type: Date, required: true },
    batch: { type: Schema.Types.ObjectId, required: true },
    evidence: { type: String, default: "", maxlength: 500 },
    contentHash: { type: String, required: true },
    revision: { type: Number, required: true, min: 1 },
    state: { type: String, enum: ["STAGED", "COMMITTED", "DISCARDED", "CURRENT", "SUPERSEDED"], default: "STAGED" },
    commitSeq: { type: Number, default: null },
    supersededAtSeq: { type: Number, default: null },
    businessKey: { type: String, default: null },
    subject: { type: Schema.Types.Mixed, default: null },
    supersedes: { type: Schema.Types.ObjectId, default: null },
    supersededBy: { type: Schema.Types.ObjectId, default: null },
    supersededAt: { type: Date, default: null },
  },
  { versionKey: false, collection: "dpms_observations" }
);
// Visibility by commit sequence (A3): what a reader at sequence S sees is commitSeq <= S and not superseded by S.
observationSchema.index({ tenant: 1, metric: 1, day: 1, commitSeq: 1, supersededAtSeq: 1 }, { name: "visible_by_metric_day" });
observationSchema.index({ tenant: 1, company: 1, metric: 1, day: 1, commitSeq: 1 }, { name: "visible_by_company" });
observationSchema.index({ tenant: 1, department: 1, metric: 1, day: 1 }, { name: "by_department" });
observationSchema.index({ tenant: 1, source: 1, metric: 1, sourceRecordId: 1, commitSeq: -1 }, { name: "record_history" });
observationSchema.index({ tenant: 1, businessKey: 1, metric: 1 }, { partialFilterExpression: { businessKey: { $type: "string" } }, name: "business_event" });
observationSchema.index({ tenant: 1, batch: 1, state: 1 });
observationSchema.index({ tenant: 1, metric: 1, day: 1, state: 1 });
observationSchema.index({ tenant: 1, company: 1, metric: 1, day: 1 });
observationSchema.index({ tenant: 1, entity: 1, metric: 1, day: 1 });
observationSchema.index({ tenant: 1, source: 1, metric: 1, sourceRecordId: 1, revision: 1 });
noDeletes(observationSchema, "Observations are superseded or discarded, never deleted or rewritten.", true);
/** A saved observation keeps its facts; only its state may move on. */
const OBS_STATE_FIELDS = new Set(["state", "supersededBy", "supersededAt", "quality", "qualityNote", "commitSeq", "supersededAtSeq"]);
observationSchema.pre("save", function (next) {
  if (this.isNew) return next();
  const changed = this.modifiedPaths().filter((p) => !OBS_STATE_FIELDS.has(p));
  if (changed.length) return next(refuse("An observation's facts can't be changed. A correction is a new revision."));
  next();
});
export const DpmsObservation = mongoose.model<IDpmsObservation>("DpmsObservation", observationSchema);

export const EXCEPTION_KINDS = [
  "UNMATCHED_EMPLOYEE", "AMBIGUOUS_EMPLOYEE", "IDENTITY_AWAITING_VERIFICATION", "NO_ASSIGNMENT", "UNMAPPED_ORG", "UNMAPPED_CAMPAIGN",
  "OUT_OF_SCOPE", "UNKNOWN_METRIC", "METRIC_NOT_IN_FORCE", "MISSING_DATE", "INVALID_VALUE", "UNIT_MISMATCH", "UNKNOWN_CURRENCY",
  "NO_EXCHANGE_RATE", "DUPLICATE_CONFLICT", "RECONCILIATION", "FETCH_FAILED",
] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];

/** A record (or a batch-level problem) set aside, with the normalised input kept so it can be processed again. */
export interface IDpmsDataException {
  _id: Types.ObjectId;
  tenant: string;
  batch: Types.ObjectId;
  source: Types.ObjectId;
  sourceCode: string;
  company: Types.ObjectId | null;
  sourceRecordId: string;
  metric: string;
  kind: ExceptionKind;
  message: string;
  /** The adapter's normalised record (ids, date, value, currency), never the raw payload. */
  record: Record<string, unknown> | null;
  status: "OPEN" | "RESOLVED" | "IGNORED";
  resolvedByEmail: string;
  resolvedAt: Date | null;
  resolution: string;
  createdAt: Date;
}
const exceptionSchema = new Schema<IDpmsDataException>(
  {
    tenant: { type: String, required: true },
    batch: { type: Schema.Types.ObjectId, required: true },
    source: { type: Schema.Types.ObjectId, required: true },
    sourceCode: { type: String, required: true },
    company: { type: Schema.Types.ObjectId, default: null },
    sourceRecordId: { type: String, default: "", maxlength: 200 },
    metric: { type: String, default: "" },
    kind: { type: String, enum: EXCEPTION_KINDS, required: true },
    message: { type: String, required: true, maxlength: 500 },
    record: { type: Schema.Types.Mixed, default: null },
    status: { type: String, enum: ["OPEN", "RESOLVED", "IGNORED"], default: "OPEN" },
    resolvedByEmail: { type: String, default: "" },
    resolvedAt: { type: Date, default: null },
    resolution: { type: String, default: "", maxlength: 500 },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: "dpms_data_exceptions", minimize: false }
);
exceptionSchema.index({ tenant: 1, status: 1, kind: 1, createdAt: -1 });
exceptionSchema.index({ tenant: 1, batch: 1, status: 1 });
noDeletes(exceptionSchema, "Data exceptions are resolved or ignored, never deleted.", true);
export const DpmsDataException = mongoose.model<IDpmsDataException>("DpmsDataException", exceptionSchema);

/** The commit counter and the visibility watermark (A3). One per tenant. */
/**
 * claims: each sequence number taken and the batch it was taken for, written in the same atomic update that takes
 * it, so the watermark never passes a number whose batch hasn't been stamped yet (pruned once visible).
 */
export interface IDpmsCommitState { _id: Types.ObjectId; tenant: string; lastSeq: number; visibleSeq: number; claims: { seq: number; batch: Types.ObjectId }[]; updatedAt: Date }
const commitStateSchema = new Schema<IDpmsCommitState>(
  {
    tenant: { type: String, required: true }, lastSeq: { type: Number, default: 0 }, visibleSeq: { type: Number, default: 0 },
    claims: { type: [{ _id: false, seq: Number, batch: Schema.Types.ObjectId }], default: [] }, updatedAt: { type: Date, default: () => new Date() },
  },
  { versionKey: false, collection: "dpms_commit_state" }
);
commitStateSchema.index({ tenant: 1 }, { unique: true });
noDeletes(commitStateSchema, "The commit state is never deleted.");
export const DpmsCommitState = mongoose.model<IDpmsCommitState>("DpmsCommitState", commitStateSchema);

/** A short lock around one mapping key while it is checked and changed (A10). Expires by itself. */
export interface IDpmsMappingLock { _id: string; createdAt: Date }
const mappingLockSchema = new Schema<IDpmsMappingLock>({ _id: { type: String }, createdAt: { type: Date, default: () => new Date() } }, { versionKey: false, collection: "dpms_mapping_locks" });
mappingLockSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 });
export const DpmsMappingLock = mongoose.model<IDpmsMappingLock>("DpmsMappingLock", mappingLockSchema);

/* ── Alerts (Task 04B, D) ─────────────────────────────────────────────────── */

export const ALERT_KINDS = ["FRESHNESS", "OPEN_EXCEPTIONS", "BATCH_NOT_READY", "COVERAGE_INCOMPLETE"] as const;
export interface IDpmsAlertRule {
  _id: Types.ObjectId; tenant: string; name: string; kind: (typeof ALERT_KINDS)[number];
  /** null: every source the rule's scope covers. */
  source: Types.ObjectId | null;
  /** Hours for FRESHNESS; a count for OPEN_EXCEPTIONS; hours a batch may wait for the others. */
  threshold: number;
  recipients: string[];
  cooldownHours: number;
  active: boolean;
  createdByEmail: string;
  revision: number;
  createdAt: Date;
}
const alertRuleSchema = new Schema<IDpmsAlertRule>(
  {
    tenant: { type: String, required: true }, name: { type: String, required: true, maxlength: 120 },
    kind: { type: String, enum: ALERT_KINDS, required: true }, source: { type: Schema.Types.ObjectId, default: null },
    threshold: { type: Number, required: true, min: 0 }, recipients: { type: [String], default: [] },
    cooldownHours: { type: Number, default: 24, min: 0 }, active: { type: Boolean, default: true },
    createdByEmail: { type: String, default: "" }, revision: { type: Number, default: 1 },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: "dpms_alert_rules" }
);
alertRuleSchema.index({ tenant: 1, active: 1 });
noDeletes(alertRuleSchema, "Alert rules are switched off, never deleted.");
export const DpmsAlertRule = mongoose.model<IDpmsAlertRule>("DpmsAlertRule", alertRuleSchema);

/** An alert raised, and the notification sent for it (through the configured transport; a fixture in the checks). */
export interface IDpmsAlert {
  _id: Types.ObjectId; tenant: string; rule: Types.ObjectId; kind: string; source: Types.ObjectId | null; sourceCode: string;
  message: string; recipients: string[]; transport: string; delivered: boolean; deliveryError: string; raisedAt: Date;
}
const alertSchema = new Schema<IDpmsAlert>(
  {
    tenant: { type: String, required: true }, rule: { type: Schema.Types.ObjectId, required: true }, kind: { type: String, required: true },
    source: { type: Schema.Types.ObjectId, default: null }, sourceCode: { type: String, default: "" }, message: { type: String, required: true, maxlength: 500 },
    recipients: { type: [String], default: [] }, transport: { type: String, default: "" }, delivered: { type: Boolean, default: false },
    deliveryError: { type: String, default: "" }, raisedAt: { type: Date, required: true },
  },
  { versionKey: false, collection: "dpms_alerts" }
);
alertSchema.index({ tenant: 1, rule: 1, source: 1, raisedAt: -1 });
noDeletes(alertSchema, "Raised alerts are history: never deleted.", true);
export const DpmsAlert = mongoose.model<IDpmsAlert>("DpmsAlert", alertSchema);

export const DATA_MODELS = [
  DpmsDataSource, DpmsDataSourceVersion, DpmsMetricVersion, DpmsSourceIdentity, DpmsSourceOrgMap, DpmsCampaignOwner,
  DpmsCurrency, DpmsExchangeRate, DpmsDataSettings, DpmsCollectionBatch, DpmsObservation, DpmsDataException,
  DpmsCommitState, DpmsMappingLock, DpmsAlertRule, DpmsAlert,
] as const;
