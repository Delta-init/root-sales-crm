/**
 * DPMS Task 04A: the registries — data sources, metric definitions, currencies and exchange rates.
 *
 * Sources: each change is a new version (dpms_data_source_versions keeps every state). A credential is a reference
 * to a server variable; its value is never accepted, stored or returned. A source feeds one company or the group,
 * and only people holding the permission over that scope can see or change it.
 *
 * Metrics: versioned like policies. Drafts change; a published version never does; publishing closes the version
 * before it on the same day, so exactly one is in force at a time and old data keeps the version it was read under.
 *
 * Currencies: the group's reporting currency, each currency's minor-unit exponent, and dated rates in one direction.
 */
import mongoose from "mongoose";
import { DpmsOrgUnit } from "../../../models/dpms/orgModels.js";
import {
  AGGREGATIONS, ATTRIBUTIONS, CONNECTION_TYPES, LEVELS, METRIC_DATA_TYPES,
  DpmsCollectionBatch, DpmsCurrency, DpmsDataException, DpmsDataSettings, DpmsDataSource, DpmsDataSourceVersion, DpmsExchangeRate, DpmsMetricVersion,
  type IDpmsDataSource, type IDpmsMetricVersion, type SyncConfig,
} from "../../../models/dpms/dataModels.js";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";
import { CREDENTIAL_REF, adapterAllowedHere, adapterFor, cleanError, credentialIsSet, listAdapters, resolveCredential } from "./adapters.js";
import { DAY, coversSource, dataAudit, dubaiToday, httpError, isId, oid, reasonOf, requireSource, startOfDubaiDay, tenant } from "./common.js";
import { canonicalDecimal, compareDecimal, decimalPlaces, ratioDecimal } from "./normalize.js";

/* ── Sources ──────────────────────────────────────────────────────────────── */

const SYNC_KEYS: (keyof SyncConfig)[] = ["schedule", "time", "defaultMode", "pageSize", "rateLimitPerMinute", "maxRetries", "retryBaseMs", "freshnessHours", "backfillMaxDays", "lookbackMinutes"];

function cleanSync(input: unknown, current?: SyncConfig): Partial<SyncConfig> {
  const s = (input ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...(current ?? {}) };
  for (const k of Object.keys(s)) {
    if (!SYNC_KEYS.includes(k as keyof SyncConfig)) throw httpError(`Unknown collection setting ${k}`);
    out[k] = s[k];
  }
  return out as Partial<SyncConfig>;
}

/** Settings may not carry secrets: credentials go through a reference. */
function checkConfig(adapterKey: string, config: unknown): Record<string, unknown> {
  const a = adapterFor(adapterKey);
  if (!a) throw httpError("Unknown adapter");
  const c = (config && typeof config === "object" && !Array.isArray(config) ? config : {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(c)) {
    if (/secret|password|token|apikey|api_key|credential/i.test(k)) throw httpError(`"${k}" looks like a secret. Secrets aren't stored in settings: use a credential reference.`);
    if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") throw httpError(`Setting ${k} must be a plain value`);
  }
  const problems = a.validateConfig(c);
  if (problems.length) throw httpError(`The settings aren't valid: ${problems.join("; ")}`, 422, { problems });
  return c;
}

async function scopeOf(input: Record<string, unknown>): Promise<{ authorizedScopeType: "COMPANY" | "GROUP"; authorizedScope: mongoose.Types.ObjectId }> {
  const type = String(input.authorizedScopeType ?? "").toUpperCase();
  if (type === "GROUP") {
    const g = await DpmsOrgUnit.findOne({ tenant: tenant(), type: "GROUP" }).select("_id").lean();
    if (!g) throw httpError("DPMS has no Group yet", 409);
    return { authorizedScopeType: "GROUP", authorizedScope: g._id };
  }
  if (type !== "COMPANY") throw httpError("A source feeds one company or the whole group");
  if (!isId(input.authorizedScope)) throw httpError("Pick the company the source feeds");
  const c = await DpmsOrgUnit.findOne({ _id: input.authorizedScope, tenant: tenant(), type: "COMPANY" }).select("_id").lean();
  if (!c) throw httpError("That isn't a company");
  return { authorizedScopeType: "COMPANY", authorizedScope: c._id };
}

async function snapshot(src: IDpmsDataSource, by: string, reason: string) {
  const { _id, tenant: t, createdAt, updatedAt, connection, cursor, ...rest } = src as IDpmsDataSource & Record<string, unknown>;
  void _id; void t; void createdAt; void updatedAt; void connection; void cursor;
  await DpmsDataSourceVersion.create({ tenant: tenant(), source: src._id, code: src.code, version: src.version, snapshot: JSON.parse(JSON.stringify(rest)), changedByEmail: by, reason, at: new Date() });
}

export async function createSource(acc: Access, input: Record<string, unknown>) {
  const adapter = adapterFor(String(input.adapterKey ?? ""));
  if (!adapter) throw httpError(`Pick an adapter: ${listAdapters().map((a) => a.key).join(", ")}`);
  const connectionType = String(input.connectionType ?? adapter.connectionTypes[0]).toUpperCase() as IDpmsDataSource["connectionType"];
  if (!(CONNECTION_TYPES as readonly string[]).includes(connectionType)) throw httpError("Unknown connection type");
  if (connectionType === "WEBHOOK") throw httpError("Webhook sources are registered for later; Task 04A doesn't receive webhooks", 422);
  if (!adapter.connectionTypes.includes(connectionType)) throw httpError(`${adapter.label} is a ${adapter.connectionTypes.join(" or ")} adapter`);
  const scope = await scopeOf(input);
  await requireSource(acc, "datasource.manage", { code: "(new)", ...scope });
  const sourceSystem = String(input.sourceSystem ?? "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,40}$/.test(sourceSystem)) throw httpError("Name the source system's id namespace, e.g. SALES_CRM_DUBAI");
  const name = String(input.name ?? "").trim();
  if (name.length < 3) throw httpError("Name the source");
  const config = checkConfig(adapter.key, input.config);
  const raw = String(input.code ?? "").trim().toUpperCase() || `SRC-${name.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30)}`;
  const code = raw.startsWith("SRC-") ? raw : `SRC-${raw}`;
  if (!/^SRC-[A-Z0-9-]{2,40}$/.test(code)) throw httpError("A source code is SRC- followed by capital letters, digits and dashes");
  const reason = reasonOf(input.reason ?? "Registered");
  try {
    const src = await DpmsDataSource.create({
      tenant: tenant(), code, name, description: String(input.description ?? "").slice(0, 600), owner: String(input.owner ?? "").slice(0, 160),
      connectionType, adapterKey: adapter.key, sourceSystem, ...scope, status: "draft", config, credentialRef: null,
      sync: cleanSync(input.sync), connection: { status: "unknown", checkedAt: null, detail: "" }, cursor: { since: null },
      version: 1, revision: 1, createdByEmail: acc.principal.email, updatedByEmail: acc.principal.email,
    });
    await snapshot(src.toObject(), acc.principal.email, reason);
    await dataAudit(acc, "source.created", "data_source", String(src._id), null, { code, name, adapter: adapter.key, scope: scope.authorizedScopeType }, reason);
    return sourceView(src.toObject());
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError(`The code ${code} is taken; codes are never reused`, 409);
    throw e;
  }
}

/** Loads a source the user may see (datasource.view over its scope), or "not found". */
export async function loadSource(acc: Access, id: string, permission = "datasource.view"): Promise<IDpmsDataSource> {
  if (!isId(id)) throw httpError("Source not found", 404);
  const src = await DpmsDataSource.findOne({ _id: id, tenant: tenant() }).lean();
  if (!src || !(await coversSource(acc, "datasource.view", src))) throw httpError("Source not found", 404);
  if (permission !== "datasource.view") await requireSource(acc, permission, src);
  return src;
}

export async function updateSource(acc: Access, id: string, input: Record<string, unknown>) {
  const src = await loadSource(acc, id, "datasource.manage");
  if (src.status === "retired") throw httpError("A retired source can't be changed", 409);
  if (Number(input.expectedRevision) !== src.revision) throw httpError("Somebody changed this source since you opened it. Reload it.", 409);
  const set: Record<string, unknown> = {};
  if (input.name !== undefined) set.name = String(input.name).trim();
  if (input.description !== undefined) set.description = String(input.description).slice(0, 600);
  if (input.owner !== undefined) set.owner = String(input.owner).slice(0, 160);
  if (input.config !== undefined) set.config = checkConfig(src.adapterKey, input.config);
  if (input.sync !== undefined) set.sync = { ...cleanSync(input.sync, src.sync) };
  if (input.sourceSystem !== undefined && String(input.sourceSystem).toUpperCase() !== src.sourceSystem) {
    if (src.status !== "draft") throw httpError("The id namespace can't change once a source has been used: its mappings depend on it", 409);
    set.sourceSystem = String(input.sourceSystem).toUpperCase();
  }
  if (input.authorizedScopeType !== undefined) {
    const scope = await scopeOf(input);
    await requireSource(acc, "datasource.manage", { code: src.code, ...scope });
    Object.assign(set, scope);
  }
  if (input.credentialRef !== undefined) throw httpError("Credential references are changed separately, with the credentials permission", 403);
  const reason = reasonOf(input.reason);
  // A8: settings that move where requests go unbind the credential: only the credentials holder can bind it again.
  if (set.config && src.credentialRef && src.credentialBinding?.status === "BOUND") {
    const a = adapterFor(src.adapterKey)!;
    const now = (a.destinations?.(set.config as Record<string, unknown>) ?? []).slice().sort();
    if (JSON.stringify(now) !== JSON.stringify([...src.credentialBinding.origins].sort())) set["credentialBinding.status"] = "REBIND_REQUIRED";
  }
  const res = await DpmsDataSource.updateOne({ _id: src._id, revision: src.revision }, { $set: { ...set, version: src.version + 1, revision: src.revision + 1, updatedByEmail: acc.principal.email } });
  if (!res.modifiedCount) throw httpError("Somebody changed this source at the same moment. Reload it.", 409);
  const next = (await DpmsDataSource.findById(src._id).lean())!;
  await snapshot(next, acc.principal.email, reason);
  await dataAudit(acc, "source.updated", "data_source", id, Object.fromEntries(Object.keys(set).map((k) => [k, JSON.stringify((src as unknown as Record<string, unknown>)[k])])), Object.fromEntries(Object.keys(set).map((k) => [k, JSON.stringify(set[k])])), reason);
  return sourceView(next);
}

const TRANSITIONS: Record<string, string[]> = { draft: ["active", "retired"], active: ["paused", "retired"], paused: ["active", "retired"], retired: [] };
export async function setSourceStatus(acc: Access, id: string, status: string, reason: unknown) {
  const src = await loadSource(acc, id, "datasource.manage");
  if (!TRANSITIONS[src.status].includes(status)) throw httpError(`A ${src.status} source can't become ${status}`, 409);
  const adapter = adapterFor(src.adapterKey)!;
  if (status === "active" && !adapterAllowedHere(adapter)) throw httpError(`${adapter.label} can't run on a production server`, 409);
  const why = reasonOf(reason);
  const res = await DpmsDataSource.updateOne({ _id: src._id, status: src.status }, { $set: { status, version: src.version + 1, revision: src.revision + 1, updatedByEmail: acc.principal.email } });
  if (!res.modifiedCount) throw httpError("Somebody changed this source at the same moment", 409);
  await snapshot((await DpmsDataSource.findById(src._id).lean())!, acc.principal.email, why);
  await dataAudit(acc, "source.status_changed", "data_source", id, { status: src.status }, { status }, why);
  return { status };
}

/** Names the server variable holding the source's secret, or clears it. Never takes the secret itself. */
export async function setCredentialRef(acc: Access, id: string, input: Record<string, unknown>) {
  const src = await loadSource(acc, id, "datasource.credentials");
  if ("value" in input || "secret" in input || "password" in input) {
    await denied(acc, "data.credential_value", { source: src.code });
    throw httpError("DPMS never accepts a credential's value. Put it in the server's environment and give its name here.", 422);
  }
  const ref = input.credentialRef === null || input.credentialRef === "" ? null : String(input.credentialRef).trim();
  if (ref !== null && !CREDENTIAL_REF.test(ref)) throw httpError("A credential reference is the name of a server variable starting DPMS_CRED_");
  const why = reasonOf(input.reason);
  // A8: the credential is bound to this source, its adapter contract and the destinations its settings point at now.
  const adapter = adapterFor(src.adapterKey)!;
  const binding = ref
    ? { adapterKey: adapter.key, contractVersion: adapter.contractVersion, origins: adapter.destinations?.(src.config) ?? [], boundAt: new Date(), boundByEmail: acc.principal.email, status: "BOUND" as const }
    : { adapterKey: "", contractVersion: 0, origins: [], boundAt: null, boundByEmail: "", status: "NONE" as const };
  let res;
  try {
    res = await DpmsDataSource.updateOne({ _id: src._id, revision: src.revision }, { $set: { credentialRef: ref, credentialBinding: binding, version: src.version + 1, revision: src.revision + 1, updatedByEmail: acc.principal.email } });
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("That credential is already used by another source: one credential, one source", 409);
    throw e;
  }
  if (!res.modifiedCount) throw httpError("Somebody changed this source at the same moment", 409);
  await snapshot((await DpmsDataSource.findById(src._id).lean())!, acc.principal.email, why);
  await dataAudit(acc, "source.credential_changed", "data_source", id, { credentialRef: src.credentialRef, destinations: (src.credentialBinding?.origins ?? []).join(", ") }, { credentialRef: ref, credentialSet: credentialIsSet(ref), destinations: binding.origins.join(", "), adapter: `${binding.adapterKey} v${binding.contractVersion}` }, why);
  return { credentialRef: ref, credentialSet: credentialIsSet(ref), binding };
}

export async function testConnection(acc: Access, id: string) {
  const src = await loadSource(acc, id, "datasource.manage");
  const adapter = adapterFor(src.adapterKey)!;
  let result: { ok: boolean; detail: string };
  if (!adapterAllowedHere(adapter)) result = { ok: false, detail: `${adapter.label} can't run on a production server` };
  else if (!adapter.testConnection) result = { ok: true, detail: "Nothing to connect to: data is brought in by people" };
  else {
    try { result = await adapter.testConnection({ source: src, credential: () => resolveCredential(src.credentialRef) }); }
    catch (e) { result = { ok: false, detail: cleanError(e, [resolveCredential(src.credentialRef)]) }; }
  }
  await DpmsDataSource.updateOne({ _id: src._id }, { $set: { connection: { status: result.ok ? "ok" : "failing", checkedAt: new Date(), detail: result.detail } } });
  await dataAudit(acc, "source.connection_tested", "data_source", id, null, { ok: result.ok, detail: result.detail });
  return result;
}

/** What the screens get: never a credential value; whether the referenced one is set; freshness. */
export function sourceView(src: IDpmsDataSource, extra: { lastReadyAt?: Date | null; openExceptions?: number; running?: boolean } = {}) {
  const adapter = adapterFor(src.adapterKey);
  const last = extra.lastReadyAt ?? null;
  const ageHours = last ? (Date.now() - last.getTime()) / 3_600_000 : null;
  return {
    ...src,
    adapterLabel: adapter?.label ?? src.adapterKey,
    pullable: adapter?.pullable ?? false,
    credentialSet: credentialIsSet(src.credentialRef),
    lastReadyAt: last,
    freshness: src.status !== "active" ? "not_active" : last === null ? "never" : ageHours! <= src.sync.freshnessHours ? "fresh" : "stale",
    openExceptions: extra.openExceptions ?? 0,
    running: extra.running ?? false,
  };
}

export async function listSources(acc: Access) {
  const all = await DpmsDataSource.find({ tenant: tenant() }).sort({ status: 1, name: 1 }).lean();
  const out = [];
  for (const s of all) {
    if (!(await coversSource(acc, "datasource.view", s))) continue;
    const [last, open, running] = await Promise.all([
      DpmsCollectionBatch.findOne({ tenant: tenant(), source: s._id, readiness: "READY" }).sort({ finishedAt: -1 }).select("finishedAt").lean(),
      DpmsDataException.countDocuments({ tenant: tenant(), source: s._id, status: "OPEN" }),
      DpmsCollectionBatch.exists({ tenant: tenant(), source: s._id, status: "RUNNING" }),
    ]);
    out.push(sourceView(s, { lastReadyAt: last?.finishedAt ?? null, openExceptions: open, running: !!running }));
  }
  return out;
}

export async function getSource(acc: Access, id: string) {
  const s = await loadSource(acc, id);
  const versions = await DpmsDataSourceVersion.find({ tenant: tenant(), source: s._id }).sort({ version: -1 }).limit(50).lean();
  const last = await DpmsCollectionBatch.findOne({ tenant: tenant(), source: s._id, readiness: "READY" }).sort({ finishedAt: -1 }).select("finishedAt").lean();
  return { source: sourceView(s, { lastReadyAt: last?.finishedAt ?? null, openExceptions: await DpmsDataException.countDocuments({ tenant: tenant(), source: s._id, status: "OPEN" }) }), versions };
}

/* ── Metrics ──────────────────────────────────────────────────────────────── */

async function requireGroupMetrics(acc: Access) {
  if (acc.bypass || acc.hasGroup("datasource.manage")) return;
  await denied(acc, "data.metric_without_group_scope", {}).catch(() => undefined);
  throw httpError("Metric definitions are group-wide: they need data-source management over the whole group", 403);
}

/** The rules a definition must keep: additive only where adding makes sense; ratios kept as two parts. */
export function metricProblems(m: Partial<IDpmsMetricVersion>): string[] {
  const p: string[] = [];
  if (!m.name || m.name.trim().length < 3) p.push("Name the metric");
  if (!m.dataType || !(METRIC_DATA_TYPES as readonly string[]).includes(m.dataType)) p.push(`The data type is one of ${METRIC_DATA_TYPES.join(", ")}`);
  if (!m.aggregation || !(AGGREGATIONS as readonly string[]).includes(m.aggregation)) p.push(`The aggregation is one of ${AGGREGATIONS.join(", ")}`);
  if (!m.attribution || !(ATTRIBUTIONS as readonly string[]).includes(m.attribution)) p.push(`Attribution is one of ${ATTRIBUTIONS.join(", ")}`);
  if (!m.levels?.length || m.levels.some((l) => !(LEVELS as readonly string[]).includes(l))) p.push("Pick the assessment levels it supports");
  if (!m.sourceSystem || !/^[A-Z][A-Z0-9_]{1,40}$/.test(m.sourceSystem)) p.push("Name the source system");
  if (!m.sourceField?.trim()) p.push("Name the source field");
  if (!m.unit?.trim()) p.push("Give the unit");
  if (m.dataType === "RATIO" && m.aggregation !== "RATIO_OF_SUMS") p.push("A ratio is aggregated as the ratio of summed numerators and denominators, never by adding or averaging ratios");
  if (m.aggregation === "RATIO_OF_SUMS" && m.dataType !== "RATIO") p.push("RATIO_OF_SUMS is only for ratio metrics");
  if (m.dataType === "RATIO" && (!m.numeratorLabel?.trim() || !m.denominatorLabel?.trim())) p.push("Name the numerator and the denominator");
  if (m.aggregation === "SUM" && (m.dataType === "PERCENT" || m.dataType === "RATIO")) p.push("Percentages and ratios can't be added up");
  if (m.dataType === "MONEY" && m.unit !== "money") p.push('A money metric\'s unit is "money"; the currency is on each value');
  if (m.dataType === "MONEY" && !["SUM", "MIN", "MAX", "LATEST"].includes(m.aggregation ?? "")) p.push("Money is summed, or taken as its minimum, maximum or latest value");
  const v = m.validation;
  if (v) {
    if (v.min !== null && v.min !== undefined && canonicalDecimal(v.min) === null) p.push("The minimum isn't a number");
    if (v.max !== null && v.max !== undefined && canonicalDecimal(v.max) === null) p.push("The maximum isn't a number");
    if (v.min && v.max && canonicalDecimal(v.min) !== null && canonicalDecimal(v.max) !== null && compareDecimal(canonicalDecimal(v.min)!, canonicalDecimal(v.max)!) > 0) p.push("The minimum is above the maximum");
    if (m.dataType === "INTEGER" && v.maxDecimals !== 0) p.push("A whole-number metric allows 0 decimal places");
  }
  if (m.periodGranularity === "MONTH" && m.dateBasis !== "PERIOD") p.push("A monthly value is a PERIOD metric");
  // Task 05 review (A1): only events that are counted or summed can be genuinely zero over a period.
  if (m.zeroCoverageSources?.length && m.aggregation !== "SUM") p.push("Only a summed (event) metric can declare sources whose complete coverage proves a zero");
  if (m.zeroCoverageSources?.length && m.dateBasis === "PERIOD") p.push("A period value is reported, not counted: a missing period value is never zero");
  return p;
}

const METRIC_FIELDS = ["name", "description", "sourceSystem", "sourceField", "sourcePrecedence", "zeroCoverageSources", "businessKeyed", "dataType", "unit", "aggregation", "numeratorLabel", "denominatorLabel", "attribution", "levels", "dateBasis", "periodGranularity", "freshnessHours", "validation"] as const;
function pickMetric(input: Record<string, unknown>, base: Partial<IDpmsMetricVersion> = {}) {
  const out: Record<string, unknown> = { ...base };
  for (const k of METRIC_FIELDS) if (input[k] !== undefined) out[k] = input[k];
  if (typeof out.sourceSystem === "string") out.sourceSystem = out.sourceSystem.toUpperCase();
  if (out.sourcePrecedence !== undefined) {
    if (!Array.isArray(out.sourcePrecedence) || out.sourcePrecedence.some((x) => !/^SRC-[A-Z0-9-]{2,40}$/.test(String(x)))) throw httpError("Source precedence is a list of source codes (SRC-…), most trusted first");
    out.sourcePrecedence = [...new Set((out.sourcePrecedence as string[]).map((x) => String(x).toUpperCase()))];
  }
  if (out.zeroCoverageSources !== undefined) {
    if (!Array.isArray(out.zeroCoverageSources) || out.zeroCoverageSources.some((x) => !/^SRC-[A-Z0-9-]{2,40}$/.test(String(x)))) throw httpError("Zero-coverage sources are a list of source codes (SRC-…)");
    out.zeroCoverageSources = [...new Set((out.zeroCoverageSources as string[]).map((x) => String(x).toUpperCase()))];
  }
  out.additive = out.aggregation === "SUM";
  const v = (out.validation ?? {}) as Record<string, unknown>;
  out.validation = {
    min: v.min === undefined || v.min === null || v.min === "" ? null : String(v.min),
    max: v.max === undefined || v.max === null || v.max === "" ? null : String(v.max),
    allowNegative: v.allowNegative === true,
    maxDecimals: v.maxDecimals === undefined ? (out.dataType === "INTEGER" ? 0 : 2) : Number(v.maxDecimals),
  };
  return out as Partial<IDpmsMetricVersion>;
}

export async function createMetricDraft(acc: Access, input: Record<string, unknown>) {
  await requireGroupMetrics(acc);
  const code = String(input.code ?? "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,50}$/.test(code)) throw httpError("A metric code is capital letters, digits and _, e.g. LEAD_COUNT");
  if (await DpmsMetricVersion.exists({ tenant: tenant(), code, status: "draft" })) throw httpError("This metric already has a draft", 409);
  const latest = await DpmsMetricVersion.findOne({ tenant: tenant(), code }).sort({ version: -1 }).lean();
  const base = latest ? Object.fromEntries(METRIC_FIELDS.map((k) => [k, latest[k]])) as Partial<IDpmsMetricVersion> : {};
  const def = pickMetric(input, base);
  const problems = metricProblems(def);
  if (problems.length) throw httpError("The definition isn't valid", 422, { problems });
  const version = (latest?.version ?? 0) + 1;
  try {
    const m = await DpmsMetricVersion.create({ tenant: tenant(), code, version, versionId: `${code}-V${version}`, status: "draft", live: false, ...def, createdByEmail: acc.principal.email });
    await dataAudit(acc, "metric.drafted", "metric", String(m._id), null, { code, version: m.versionId });
    return m.toObject();
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("Somebody made a draft of this metric at the same moment", 409);
    throw e;
  }
}

export async function updateMetricDraft(acc: Access, id: string, input: Record<string, unknown>) {
  await requireGroupMetrics(acc);
  if (!isId(id)) throw httpError("Metric not found", 404);
  const m = await DpmsMetricVersion.findOne({ _id: id, tenant: tenant() }).lean();
  if (!m) throw httpError("Metric not found", 404);
  if (m.status !== "draft") throw httpError("Only a draft can be changed. Make a new version.", 409);
  if (Number(input.expectedRevision) !== m.revision) throw httpError("Somebody changed this draft since you opened it. Reload it.", 409);
  const def = pickMetric(input, Object.fromEntries(METRIC_FIELDS.map((k) => [k, m[k]])) as Partial<IDpmsMetricVersion>);
  const problems = metricProblems(def);
  if (problems.length) throw httpError("The definition isn't valid", 422, { problems });
  const res = await DpmsMetricVersion.updateOne({ _id: m._id, revision: m.revision, status: "draft" }, { $set: { ...def, revision: m.revision + 1 } });
  if (!res.modifiedCount) throw httpError("Somebody changed this draft at the same moment", 409);
  await dataAudit(acc, "metric.updated", "metric", id, null, { code: m.code, version: m.versionId });
  return DpmsMetricVersion.findById(m._id).lean();
}

/**
 * Publishes a draft from a Dubai day. The version in force before closes that same day; one published earlier
 * can't be overtaken from before it started. A past date is allowed (definitions are often agreed after the data
 * they describe), so historical backfills read under the right version.
 */
export async function publishMetric(acc: Access, id: string, input: Record<string, unknown>) {
  await requireGroupMetrics(acc);
  if (!isId(id)) throw httpError("Metric not found", 404);
  const m = await DpmsMetricVersion.findOne({ _id: id, tenant: tenant() });
  if (!m) throw httpError("Metric not found", 404);
  if (m.status !== "draft") throw httpError("Only a draft can be published", 409);
  const day = String(input.effectiveFrom ?? "");
  if (!DAY.test(day)) throw httpError("Give the first day it applies, YYYY-MM-DD");
  const reason = reasonOf(input.reason);
  const problems = metricProblems(m.toObject());
  if (problems.length) throw httpError("The definition isn't valid", 422, { problems });
  const from = startOfDubaiDay(day);
  const live = await DpmsMetricVersion.findOne({ tenant: tenant(), code: m.code, live: true }).lean();
  if (live && live.effectiveFrom && from <= live.effectiveFrom) throw httpError(`${live.versionId} starts on or after that day; a new version must start later`, 409);
  if (live) {
    const r = await DpmsMetricVersion.updateOne({ _id: live._id, live: true }, { $set: { live: false, effectiveTo: from } });
    if (!r.modifiedCount) throw httpError("Somebody published this metric at the same moment", 409);
  }
  try {
    const r = await DpmsMetricVersion.updateOne({ _id: m._id, status: "draft" }, {
      $set: { status: "published", live: true, effectiveFrom: from, effectiveTo: null, changeReason: reason, publishedByEmail: acc.principal.email, publishedAt: new Date(), revision: m.revision + 1 },
    });
    if (!r.modifiedCount) throw httpError("Somebody published this draft at the same moment", 409);
  } catch (e) {
    if (live) await DpmsMetricVersion.updateOne({ _id: live._id }, { $set: { live: true, effectiveTo: live.effectiveTo } });
    if ((e as { code?: number }).code === 11000) throw httpError("Somebody published this metric at the same moment", 409);
    throw e;
  }
  await dataAudit(acc, "metric.published", "metric", id, live ? { replaces: live.versionId } : null, { code: m.code, version: m.versionId, effectiveFrom: day }, reason);
  return DpmsMetricVersion.findById(m._id).lean();
}

export async function retireMetric(acc: Access, id: string, reason: unknown) {
  await requireGroupMetrics(acc);
  if (!isId(id)) throw httpError("Metric not found", 404);
  const m = await DpmsMetricVersion.findOne({ _id: id, tenant: tenant() }).lean();
  if (!m || m.status !== "published" || !m.live) throw httpError("Only the version in force can be retired", 409);
  const why = reasonOf(reason);
  await DpmsMetricVersion.updateOne({ _id: m._id, live: true }, { $set: { status: "retired", live: false, effectiveTo: new Date(), revision: m.revision + 1 } });
  await dataAudit(acc, "metric.retired", "metric", id, { status: "published" }, { status: "retired", version: m.versionId }, why);
  return { retired: m.versionId };
}

export async function discardMetricDraft(acc: Access, id: string) {
  await requireGroupMetrics(acc);
  if (!isId(id)) throw httpError("Metric not found", 404);
  const m = await DpmsMetricVersion.findOne({ _id: id, tenant: tenant() }).lean();
  if (!m || m.status !== "draft") throw httpError("Only a draft can be discarded", 409);
  // Straight to the collection, and only while still a draft: published versions are never deleted.
  const r = await DpmsMetricVersion.collection.deleteOne({ _id: m._id, status: "draft" });
  if (!r.deletedCount) throw httpError("It is no longer a draft", 409);
  await dataAudit(acc, "metric.draft_discarded", "metric", id, { version: m.versionId }, null);
  return { discarded: m.versionId };
}

/** The version of a metric in force at a moment (a retired version still answers for its own dates). */
export async function metricAt(code: string, at: Date) {
  return DpmsMetricVersion.findOne({
    tenant: tenant(), code, status: { $in: ["published", "retired"] }, effectiveFrom: { $lte: at }, $or: [{ effectiveTo: null }, { effectiveTo: { $gt: at } }],
  }).lean();
}

export async function listMetrics() {
  const all = await DpmsMetricVersion.find({ tenant: tenant() }).sort({ code: 1, version: -1 }).lean();
  const byCode = new Map<string, typeof all>();
  for (const m of all) byCode.set(m.code, [...(byCode.get(m.code) ?? []), m]);
  return [...byCode.entries()].map(([code, versions]) => ({ code, inForce: versions.find((v) => v.live) ?? null, draft: versions.find((v) => v.status === "draft") ?? null, versions }));
}

/* ── Currency and calendar ────────────────────────────────────────────────── */

const DEFAULT_CURRENCIES = [
  { code: "AED", name: "UAE dirham", exponent: 2 },
  { code: "INR", name: "Indian rupee", exponent: 2 },
  { code: "USD", name: "US dollar", exponent: 2 },
];

/** The reporting currency (DPMS_BASE_CURRENCY, AED by default) and the common currencies, if missing. Idempotent. */
export async function ensureDataDefaults() {
  const base = (process.env.DPMS_BASE_CURRENCY || "AED").toUpperCase();
  await DpmsDataSettings.updateOne({ tenant: tenant() }, { $setOnInsert: { tenant: tenant(), baseCurrency: base, defaultWeekend: [0, 6], companyWeekends: [], revision: 1, updatedByEmail: "migration" } }, { upsert: true });
  for (const c of DEFAULT_CURRENCIES) await DpmsCurrency.updateOne({ tenant: tenant(), code: c.code }, { $setOnInsert: { tenant: tenant(), ...c, active: true, verified: true, addedByEmail: "migration", verifiedByEmail: "migration (ISO 4217 default)" } }, { upsert: true });
  // Task 04A's currencies had no verification yet; those it seeded are standard, and are marked so.
  await DpmsCurrency.collection.updateMany({ tenant: tenant(), verified: { $exists: false }, code: { $in: DEFAULT_CURRENCIES.map((c) => c.code) } }, { $set: { verified: true, addedByEmail: "migration", verifiedByEmail: "migration (ISO 4217 default)" } });
  await DpmsCurrency.collection.updateMany({ tenant: tenant(), verified: { $exists: false } }, { $set: { verified: false, addedByEmail: "", verifiedByEmail: "" } });
}

export async function dataSettings() {
  const s = await DpmsDataSettings.findOne({ tenant: tenant() }).lean();
  if (!s) throw httpError("Data settings aren't set up yet: run the DPMS migration", 409);
  return s;
}

async function requireGroupCurrency(acc: Access) {
  if (acc.bypass || acc.hasGroup("datasource.manage")) return;
  await denied(acc, "data.currency_without_group_scope", {}).catch(() => undefined);
  throw httpError("Currencies and rates are group-wide: they need data-source management over the whole group", 403);
}

export async function addCurrency(acc: Access, input: Record<string, unknown>) {
  await requireGroupCurrency(acc);
  const code = String(input.code ?? "").trim().toUpperCase();
  const exponent = Number(input.exponent);
  if (!/^[A-Z]{3}$/.test(code)) throw httpError("A currency code is three letters (ISO 4217)");
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 4) throw httpError("Its minor unit has 0 to 4 decimal places");
  if (await DpmsCurrency.exists({ tenant: tenant(), code })) throw httpError(`${code} is already set up`, 409);
  // Added unverified: amounts in it are set aside until a second person checks the code and its minor units.
  const c = await DpmsCurrency.create({ tenant: tenant(), code, name: String(input.name ?? code).slice(0, 60), exponent, active: true, verified: false, addedByEmail: acc.principal.email });
  await dataAudit(acc, "currency.added", "currency", String(c._id), null, { code, exponent, verified: false }, reasonOf(input.reason));
  return c.toObject();
}

/** A second person confirms a currency's code and minor units; only then do amounts in it count. */
export async function verifyCurrency(acc: Access, code: string, reason: unknown) {
  await requireGroupCurrency(acc);
  const c = await DpmsCurrency.findOne({ tenant: tenant(), code: String(code).toUpperCase() }).lean();
  if (!c) throw httpError("Currency not found", 404);
  if (c.verified) throw httpError("Already verified", 409);
  if (c.addedByEmail === acc.principal.email) {
    await denied(acc, "data.self_verify_currency", { code: c.code });
    throw httpError("Whoever added a currency can't verify it. Another person must.", 403);
  }
  const why = reasonOf(reason);
  await DpmsCurrency.updateOne({ _id: c._id, verified: false }, { $set: { verified: true, verifiedByEmail: acc.principal.email } });
  await dataAudit(acc, "currency.verified", "currency", String(c._id), { verified: false }, { code: c.code, exponent: c.exponent, verified: true }, why);
  return { verified: c.code };
}

/**
 * A rate in one direction: basePerUnit = reporting-currency units per one unit of the currency (1 INR = 0.044 AED).
 * Converting always multiplies by it. A rate given the other way round (unitsPerBase, 1 AED = 22.7 INR) is turned
 * into this form here, once, with the inverse kept to 10 places.
 */
export async function addRate(acc: Access, input: Record<string, unknown>) {
  await requireGroupCurrency(acc);
  const settings = await dataSettings();
  const currency = String(input.currency ?? "").trim().toUpperCase();
  if (currency === settings.baseCurrency) throw httpError(`${currency} is the reporting currency; it has no rate`);
  if (!(await DpmsCurrency.exists({ tenant: tenant(), code: currency, active: true }))) throw httpError(`${currency} isn't set up as a currency`);
  let rate: string | null = null;
  if (input.basePerUnit !== undefined && input.basePerUnit !== "") rate = canonicalDecimal(input.basePerUnit);
  else if (input.unitsPerBase !== undefined && input.unitsPerBase !== "") {
    const inv = canonicalDecimal(input.unitsPerBase);
    if (inv === null || compareDecimal(inv, "0") <= 0) throw httpError("The rate must be a number above zero");
    rate = ratioDecimal("1", inv, 10);
  }
  if (rate === null || compareDecimal(rate, "0") <= 0) throw httpError("The rate must be a number above zero");
  if (decimalPlaces(rate) > 10) throw httpError("A rate has at most 10 decimal places");
  const day = String(input.effectiveFrom ?? "");
  if (!DAY.test(day)) throw httpError("Give the first day it applies, YYYY-MM-DD");
  const rateSource = String(input.rateSource ?? "").trim();
  if (rateSource.length < 3) throw httpError("Say where the rate comes from (e.g. Finance policy rate)");
  const reason = reasonOf(input.reason);
  try {
    const r = await DpmsExchangeRate.create({ tenant: tenant(), currency, baseCurrency: settings.baseCurrency, basePerUnit: rate, rateSource, effectiveFrom: day, status: "ACTIVE", reason, enteredByEmail: acc.principal.email });
    await dataAudit(acc, "rate.added", "currency", String(r._id), null, { currency, rate: `1 ${currency} = ${rate} ${settings.baseCurrency}`, effectiveFrom: day, rateSource }, reason);
    return r.toObject();
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError(`${currency} already has a rate from ${day}. Withdraw it first if it is wrong.`, 409);
    throw e;
  }
}

export async function withdrawRate(acc: Access, id: string, reason: unknown) {
  await requireGroupCurrency(acc);
  if (!isId(id)) throw httpError("Rate not found", 404);
  const why = reasonOf(reason);
  const r = await DpmsExchangeRate.findOne({ _id: id, tenant: tenant() }).lean();
  if (!r) throw httpError("Rate not found", 404);
  const res = await DpmsExchangeRate.updateOne({ _id: r._id, status: "ACTIVE" }, { $set: { status: "WITHDRAWN", withdrawnByEmail: acc.principal.email, withdrawnAt: new Date(), withdrawReason: why } });
  if (!res.modifiedCount) throw httpError("Already withdrawn", 409);
  await dataAudit(acc, "rate.withdrawn", "currency", id, { status: "ACTIVE" }, { status: "WITHDRAWN", currency: r.currency, effectiveFrom: r.effectiveFrom }, why);
  return { withdrawn: id };
}

/** The rate in force on a day: the active one with the latest start on or before it. */
export async function rateOn(currency: string, base: string, day: string) {
  return DpmsExchangeRate.findOne({ tenant: tenant(), currency, baseCurrency: base, status: "ACTIVE", effectiveFrom: { $lte: day } }).sort({ effectiveFrom: -1 }).lean();
}

export async function setWeekend(acc: Access, input: Record<string, unknown>) {
  await requireGroupCurrency(acc);
  const weekend = Array.isArray(input.weekend) ? [...new Set(input.weekend.map(Number))].sort() : null;
  if (!weekend || weekend.some((d) => !Number.isInteger(d) || d < 0 || d > 6) || weekend.length > 3) throw httpError("A weekend is up to three days, 0 (Sunday) to 6 (Saturday)");
  const why = reasonOf(input.reason);
  const s = await dataSettings();
  if (input.company) {
    if (!isId(input.company) || !(await DpmsOrgUnit.exists({ _id: input.company, tenant: tenant(), type: "COMPANY" }))) throw httpError("That isn't a company");
    const rest = s.companyWeekends.filter((c) => String(c.company) !== String(input.company));
    await DpmsDataSettings.updateOne({ _id: s._id, revision: s.revision }, { $set: { companyWeekends: [...rest, { company: oid(String(input.company)), weekend }], revision: s.revision + 1, updatedByEmail: acc.principal.email } });
  } else {
    await DpmsDataSettings.updateOne({ _id: s._id, revision: s.revision }, { $set: { defaultWeekend: weekend, revision: s.revision + 1, updatedByEmail: acc.principal.email } });
  }
  await dataAudit(acc, "calendar.weekend_changed", "currency", String(input.company ?? "default"), null, { weekend: weekend.join(",") }, why);
  return dataSettings();
}

export async function currencyView() {
  const [settings, currencies, rates] = await Promise.all([
    dataSettings(),
    DpmsCurrency.find({ tenant: tenant() }).sort({ code: 1 }).lean(),
    DpmsExchangeRate.find({ tenant: tenant() }).sort({ currency: 1, effectiveFrom: -1 }).lean(),
  ]);
  const today = dubaiToday();
  const companies = new Map((await DpmsOrgUnit.find({ tenant: tenant(), type: "COMPANY" }).select("name").lean()).map((c) => [String(c._id), c.name]));
  return {
    settings: { ...settings, companyWeekends: settings.companyWeekends.map((c) => ({ ...c, companyName: companies.get(String(c.company)) ?? "?" })) },
    currencies,
    // The same rate the other way round, for people used to reading it so (display only; conversion never uses it).
    rates: rates.map((r) => ({ ...r, unitsPerBase: ratioDecimal("1", r.basePerUnit, 6) ?? "" })),
    inForce: await Promise.all(currencies.filter((c) => c.code !== settings.baseCurrency).map(async (c) => {
      const r = await rateOn(c.code, settings.baseCurrency, today);
      return { currency: c.code, rate: r ? { ...r, unitsPerBase: ratioDecimal("1", r.basePerUnit, 6) ?? "" } : null };
    })),
    today,
  };
}
