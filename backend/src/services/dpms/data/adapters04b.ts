/**
 * DPMS Task 04B: working adapters, demonstrated against isolated fixtures only. Each follows the contract the
 * discovery found in the source system (see ADAPTER-CONTRACTS-AND-READINESS.md); none has been connected to a
 * production system. All reuse the central engine: they only turn their source's records into RawRecords.
 *
 *  - hrms-attendance       HRMS integration attendance-day (Delta HMAC signing). Attendance and worked minutes.
 *  - root-lead-traffic     Root's own lead traffic (read-only database: trafficleads). Leads received, invalid, duplicate.
 *  - crm-leads             A Sales CRM's leads (read-only database). Qualification state, original acquisition cohort.
 *  - media-erp-marketing   Media ERP's native ad-platform delivery spend (marketing_data, through a service endpoint).
 *  - finance-expenses      Finance expense lines, for reconciling spend (never as delivered spend).
 */
import mongoose from "mongoose";
import { DpmsEmployee } from "../../../models/dpms/peopleModels.js";
import {
  assertReadOnly, businessKey, originOf, phoneKey, readOnlyFind, registerAdapter, safeFetch, urlAllowed,
  type AdapterContext, type ConfigField, type Page, type PageRequest, type RawRecord, type SourceAdapter,
} from "./adapters.js";
import { tenant } from "./common.js";

const httpError = (message: string, statusCode = 422) => Object.assign(new Error(message), { statusCode });
const list = (v: unknown) => String(v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const urlProblems = (c: Record<string, unknown>, key = "baseUrl") => {
  if (typeof c[key] !== "string" || !c[key]) return [`${key} is required`];
  const a = urlAllowed(String(c[key]));
  return a.ok ? [] : [a.reason];
};
const unknownKeys = (c: Record<string, unknown>, fields: ConfigField[]) => Object.keys(c).filter((k) => !fields.some((f) => f.key === k)).map((k) => `Unknown setting ${k}`);
const day = (d: Date) => d.toISOString().slice(0, 10);

/* ── Read-only databases (CRMs; Root's own) ───────────────────────────────── */

/**
 * A read-only database for a source. Root's own database needs no credential. Another system's database is reached
 * with the source's bound credential (a connection string held in a DPMS_CRED_ variable), only if its host is the
 * one the source names and is on DPMS_SOURCE_DB_ALLOWLIST. Connections are kept per credential.
 */
const connections = new Map<string, mongoose.Connection>();
async function databaseFor(ctx: AdapterContext): Promise<mongoose.mongo.Db> {
  const c = ctx.source.config;
  if (c.database === "root") return mongoose.connection.db!;
  const uri = ctx.credential();
  if (!uri) throw httpError("The source's database credential isn't set or isn't bound", 409);
  let host = "";
  try { host = new URL(uri).host; } catch { throw httpError("The credential isn't a database address", 409); }
  if (host !== String(c.dbHost)) throw httpError("The credential points at another database host than the source names", 403);
  const allowed = list(process.env.DPMS_SOURCE_DB_ALLOWLIST);
  if (!allowed.includes(host)) throw httpError(`${host} isn't on the server's database allowlist (DPMS_SOURCE_DB_ALLOWLIST)`, 403);
  let conn = connections.get(uri);
  if (!conn) {
    conn = await mongoose.createConnection(uri, { readPreference: "secondaryPreferred", maxPoolSize: 2 }).asPromise();
    connections.set(uri, conn);
  }
  return conn.useDb(String(c.dbName), { useCache: true }).db!;
}

async function readOnlyCount(db: mongoose.mongo.Db, collection: string, declared: string[], filter: Record<string, unknown>) {
  if (!declared.includes(collection)) throw httpError(`The adapter didn't declare the collection ${collection}`, 403);
  assertReadOnly(filter);
  return db.collection(collection).countDocuments(filter);
}

/** Paging by _id: the cursor is the last _id seen. */
const afterCursor = (cursor: string | null) => (cursor && mongoose.isValidObjectId(cursor) ? { _id: { $gt: new mongoose.Types.ObjectId(cursor) } } : {});

/* ── HRMS attendance ──────────────────────────────────────────────────────── */

const ATTENDED = new Set(["present", "late", "early_out", "wfh"]);
const hrmsFields: ConfigField[] = [
  { key: "baseUrl", label: "HRMS address", type: "url", required: true, help: "The HRMS integration base, on the allowlist" },
  { key: "clientId", label: "Integration client id", type: "string", required: true, help: "Sent as X-Delta-Client; the secret is the bound credential" },
  { key: "company", label: "DPMS company (optional)", type: "string", help: "Only this company's employees" },
];

/** The employees whose attendance is asked for: active DPMS employees (of one company if set), by HRMS email. */
async function attendanceEmails(ctx: AdapterContext): Promise<string[]> {
  const c = ctx.source.config;
  const q: Record<string, unknown> = { tenant: tenant(), missingSince: null, email: { $nin: [null, ""] } };
  if (c.company && mongoose.isValidObjectId(String(c.company))) q.company = new mongoose.Types.ObjectId(String(c.company));
  return (await DpmsEmployee.find(q).select("email").sort({ email: 1 }).lean()).map((e) => String(e.email).toLowerCase());
}

function attendanceDays(req: PageRequest): string[] {
  const today = new Date();
  const from = req.from ?? req.since ?? new Date(today.getTime() - 7 * 86_400_000);
  const to = req.to ?? new Date(today.getTime() + 86_400_000);
  const out: string[] = [];
  for (let t = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()); t < to.getTime() && out.length < 62; t += 86_400_000) out.push(day(new Date(t)));
  return out;
}

/**
 * One row of attendance-day as records. Nothing is derived: HRMS exposes no holidays, so an HRMS "absent" is kept
 * but INCOMPLETE (it may be a holiday), and a work day without any record is MISSING — never an absence.
 */
function attendanceRecords(row: Record<string, unknown>, d: string): RawRecord[] {
  const email = String(row.email ?? "").toLowerCase();
  const att = row.attendance as { status?: string; workedMinutes?: number; lateMinutes?: number } | null;
  const leave = row.leave as { type?: string; halfDay?: boolean } | null;
  const workDay = row.workDay !== false;
  const base = { eventAt: d, subject: { kind: "USER" as const, externalId: email, email }, sourceUpdatedAt: String(row.now ?? new Date().toISOString()) };
  const id = `att:${businessKey("attendance", email, d).split(":")[1]}`;
  let present: Partial<RawRecord>;
  if (!workDay) present = { value: null, status: "not_applicable", evidence: "HRMS: not a work day in the person's schedule" };
  else if (leave) present = { value: null, status: "not_applicable", evidence: `HRMS: approved leave (${leave.type ?? "leave"}${leave.halfDay ? ", half day" : ""})` };
  else if (!att) present = { value: null, evidence: "HRMS: no attendance record; absence isn't derived (holidays aren't available)" };
  else if (att.status === "absent") present = { value: 0, status: "incomplete", evidence: "HRMS says absent; not confirmed (holidays aren't available)" };
  else if (att.status === "half_day") present = { value: "0.5", evidence: "HRMS: half day" };
  else if (att.status && ATTENDED.has(att.status)) present = { value: 1, evidence: `HRMS: ${att.status}` };
  else present = { value: null, status: "not_applicable", evidence: `HRMS: ${att.status ?? "unknown status"}` };
  const out: RawRecord[] = [{ ...base, ...present, sourceRecordId: id, metric: "ATTENDANCE_DAYS" } as RawRecord];
  if (att && typeof att.workedMinutes === "number") out.push({ ...base, sourceRecordId: `${id}:min`, metric: "WORKED_MINUTES", value: att.workedMinutes, evidence: "HRMS: worked minutes" });
  // Task 05: late minutes as HRMS states them (only with an attendance record; never derived).
  if (att && typeof (att as { lateMinutes?: number }).lateMinutes === "number") out.push({ ...base, sourceRecordId: `${id}:late`, metric: "LATE_MINUTES", value: (att as { lateMinutes: number }).lateMinutes, evidence: "HRMS: late minutes" });
  return out;
}

export const hrmsAttendanceAdapter: SourceAdapter = {
  key: "hrms-attendance",
  contractVersion: 1,
  label: "HRMS attendance",
  description: "HRMS integration attendance-day (Delta HMAC signing): attendance per employee and day, and worked minutes. Absence is never derived: HRMS exposes no holidays.",
  connectionTypes: ["INTERNAL_API"],
  configFields: hrmsFields,
  pullable: true,
  // HRMS has no count route for attendance-day: not reconcilable by count. An employee HRMS leaves out of an answer
  // simply has no value that day (MISSING in coverage), never a derived absence.
  reconcilable: false,
  productionAllowed: true,
  destinations: (c) => (typeof c.baseUrl === "string" ? [originOf(c.baseUrl)] : []),
  validateConfig: (c) => [...urlProblems(c), ...(typeof c.clientId === "string" && c.clientId ? [] : ["clientId is required"]), ...unknownKeys(c, hrmsFields)],
  async testConnection(ctx) {
    const r = await safeFetch(`${String(ctx.source.config.baseUrl).replace(/\/+$/, "")}/api/v1/integrations/directory/attendance-day?day=${day(new Date())}&emails=`, { credential: ctx.credential(), auth: { scheme: "delta-hmac", clientId: String(ctx.source.config.clientId) } });
    return r.status < 500 && r.status !== 401 && r.status !== 403 ? { ok: true, detail: `HRMS answered ${r.status}` } : { ok: false, detail: `HRMS answered ${r.status}` };
  },
  async fetchPage(ctx, req): Promise<Page> {
    const emails = await attendanceEmails(ctx);
    const days = attendanceDays(req);
    const chunks = Math.max(1, Math.ceil(emails.length / 200));
    const [di, ci] = (req.cursor ?? "0:0").split(":").map(Number);
    if (di >= days.length || !emails.length) return { records: [], nextCursor: null };
    const part = emails.slice(ci * 200, ci * 200 + 200);
    const url = `${String(ctx.source.config.baseUrl).replace(/\/+$/, "")}/api/v1/integrations/directory/attendance-day?day=${days[di]}&emails=${encodeURIComponent(part.join(","))}`;
    const r = await safeFetch(url, { credential: ctx.credential(), auth: { scheme: "delta-hmac", clientId: String(ctx.source.config.clientId) } });
    if (r.status !== 200) throw httpError(`HRMS answered ${r.status}`, 502);
    const rows = ((r.body as { data?: unknown[] })?.data ?? []) as Record<string, unknown>[];
    const records = rows.flatMap((row) => attendanceRecords(row, days[di]));
    const next = ci + 1 < chunks ? `${di}:${ci + 1}` : di + 1 < days.length ? `${di + 1}:0` : null;
    return { records, nextCursor: next };
  },
};

/* ── Root lead traffic ────────────────────────────────────────────────────── */

const TRAFFIC_FIELDS = ["sheet", "sourceKey", "segment", "source", "platform", "campaign", "adName", "adset", "isOrganic", "createdTime", "phone9", "destination", "reason", "status", "crmLeadId", "receivedAt", "sentAt", "updatedAt", "createdAt"];
const trafficFields: ConfigField[] = [
  { key: "database", label: "Database", type: "enum", options: ["root"], required: true, help: "Root's own database: no credential" },
  { key: "includeDestinations", label: "Destination CRMs in scope", type: "string", required: true, help: "Comma-separated: delta, draw, remote (Bangalore is out of scope)" },
  { key: "excludeSheets", label: "Sheets out of scope", type: "string", help: "Comma-separated sheet names, e.g. manually uploaded cold databases" },
];

function trafficFilter(c: Record<string, unknown>, req: PageRequest): Record<string, unknown> {
  const f: Record<string, unknown> = { destination: { $in: list(c.includeDestinations) }, isOrganic: { $ne: true } };
  const ex = list(c.excludeSheets);
  if (ex.length) f.sheet = { $nin: ex };
  if (req.since) f.updatedAt = { $gt: req.since };
  if (req.from || req.to) f.receivedAt = { ...(req.from ? { $gte: req.from } : {}), ...(req.to ? { $lt: req.to } : {}) };
  return f;
}

function trafficRecords(l: Record<string, unknown>): RawRecord[] {
  const platform = String(l.platform ?? l.source ?? "unknown").toLowerCase();
  const subject = { kind: "CAMPAIGN" as const, adAccountId: platform, campaignId: String(l.campaign ?? "").trim().toLowerCase() || "(no campaign)" };
  const base = {
    eventAt: new Date(String(l.receivedAt ?? l.createdTime ?? l.createdAt)).toISOString(), subject, sourceUpdatedAt: new Date(String(l.updatedAt ?? l.createdAt)).toISOString(),
    dimensions: { platform }, evidence: `traffic ${String(l.sheet ?? "")} → ${String(l.destination ?? "")} (${String(l.status ?? "")})`,
  };
  const id = String(l._id);
  return [
    { ...base, sourceRecordId: id, metric: "AD_LEADS_RECEIVED", value: 1 },
    // Unique ad leads: one per phone across sheets and CRMs (official reads keep one row per business key).
    { ...base, sourceRecordId: id, metric: "AD_LEADS_UNIQUE", value: l.phone9 ? 1 : null, ...(l.phone9 ? { businessKey: businessKey("lead", phoneKey(String(l.phone9))) } : { status: "incomplete" }) },
    { ...base, sourceRecordId: id, metric: "AD_LEADS_INVALID", value: l.status === "invalid" || l.reason === "invalid" ? 1 : 0 },
    { ...base, sourceRecordId: id, metric: "AD_LEADS_DUPLICATE", value: l.status === "duplicate" ? 1 : 0 },
  ];
}

export const rootLeadTrafficAdapter: SourceAdapter = {
  key: "root-lead-traffic",
  contractVersion: 1,
  label: "Root lead traffic",
  description: "Ad leads Root routes from the lead sheets to the CRMs (trafficleads, read-only). Received, invalid and duplicate leads per platform and campaign. Scope rules choose destination CRMs and exclude cold databases.",
  connectionTypes: ["READONLY_DB"],
  configFields: trafficFields,
  pullable: true,
  reconcilable: true,
  authoritativeSnapshot: true,
  productionAllowed: true,
  destinations: () => [],
  validateConfig: (c) => [...(c.database === "root" ? [] : ["database must be root"]), ...(list(c.includeDestinations).length ? [] : ["Name the destination CRMs in scope"]), ...(list(c.includeDestinations).some((d) => /bang|blr/i.test(d)) ? ["Bangalore is out of the Marketing scope"] : []), ...unknownKeys(c, trafficFields)],
  async fetchPage(ctx, req) {
    const db = await databaseFor(ctx);
    const rows = await readOnlyFind(db as never, { collections: ["trafficleads"], fields: { trafficleads: TRAFFIC_FIELDS } }, "trafficleads", { ...trafficFilter(ctx.source.config, req), ...afterCursor(req.cursor) }, { limit: req.pageSize, sort: { _id: 1 } }) as Record<string, unknown>[];
    return { records: rows.flatMap(trafficRecords), nextCursor: rows.length === req.pageSize ? String(rows[rows.length - 1]._id) : null };
  },
  async count(ctx, req) {
    return 4 * (await readOnlyCount(await databaseFor(ctx), "trafficleads", ["trafficleads"], trafficFilter(ctx.source.config, req)));
  },
};

/* ── Sales CRM leads and their qualification ──────────────────────────────── */

/**
 * Statuses that never qualify a lead by themselves (Task 04B, C): being followed up, missing in action, called back
 * or simply assigned says nothing about the lead's quality.
 */
export const NEVER_QUALIFYING = ["new", "assigned", "pending_response", "followup", "follow_up", "mia", "callback", "not_connected", "cnc"];
const LEAD_FIELDS = ["status", "initialLeadResponse", "lostReason", "source", "platform", "campaign", "assignedTo", "team", "phone", "createdAt", "originalCreatedAt", "updatedAt"];
const crmFields: ConfigField[] = [
  { key: "crm", label: "CRM", type: "enum", options: ["delta", "draw", "remote", "bangalore"], required: true },
  { key: "dbHost", label: "Database host", type: "string", required: true, help: "Must match the bound credential and the server's database allowlist" },
  { key: "dbName", label: "Database name", type: "string", required: true },
  { key: "marketingScope", label: "Marketing scope", type: "enum", options: ["include", "exclude"], required: true, help: "exclude: nothing from this CRM enters the Marketing data (Bangalore)" },
  { key: "qualifiedResponses", label: "Qualified when initialLeadResponse is", type: "string", help: "Comma-separated, e.g. very_interested" },
  { key: "qualifiedStatuses", label: "Qualified when status is", type: "string", help: "e.g. booking, partialbooking. Follow Up, MIA and similar are refused." },
  { key: "unqualifiedStatuses", label: "Unqualified when status is", type: "string", help: "e.g. lost, wrong_number, language_barrier" },
  { key: "duplicateStatuses", label: "Duplicate when status is", type: "string", help: "e.g. repeated" },
  { key: "excludeLeadSources", label: "Lead sources out of scope", type: "string", help: "e.g. COLD DB, MANUAL UPLOAD" },
  { key: "ruleVersion", label: "Qualification rule version", type: "string", required: true, help: "Recorded on every value as evidence" },
];

export type Qualification = "PENDING" | "QUALIFIED" | "UNQUALIFIED" | "DUPLICATE";
/** A lead's qualification by the source's approved rules; anything not matched stays PENDING. */
export function qualify(lead: Record<string, unknown>, c: Record<string, unknown>): Qualification {
  const status = String(lead.status ?? "").toLowerCase();
  if (list(c.duplicateStatuses).includes(status)) return "DUPLICATE";
  if (list(c.qualifiedStatuses).includes(status) || list(c.qualifiedResponses).includes(String(lead.initialLeadResponse ?? "").toLowerCase())) return "QUALIFIED";
  if (list(c.unqualifiedStatuses).includes(status)) return "UNQUALIFIED";
  return "PENDING";
}

function crmFilter(c: Record<string, unknown>, req: PageRequest): Record<string, unknown> {
  const f: Record<string, unknown> = {};
  const ex = list(c.excludeLeadSources).map((s) => s.toUpperCase());
  if (ex.length) f.source = { $nin: ex };
  if (req.since) f.updatedAt = { $gt: req.since };
  if (req.from || req.to) f.createdAt = { ...(req.from ? { $gte: req.from } : {}), ...(req.to ? { $lt: req.to } : {}) };
  return f;
}

function crmRecords(lead: Record<string, unknown>, c: Record<string, unknown>): RawRecord[] {
  const state = qualify(lead, c);
  const platform = String(lead.platform ?? lead.source ?? "unknown").toLowerCase();
  // The original acquisition cohort: when the lead arrived, not when it was last handed over (createdAt is rewritten then).
  const cohort = new Date(String(lead.originalCreatedAt ?? lead.createdAt)).toISOString();
  const base = {
    eventAt: cohort, sourceUpdatedAt: new Date(String(lead.updatedAt ?? lead.createdAt)).toISOString(),
    // Marketing ownership comes from the campaign; the Sales assignee is kept apart, as a dimension only.
    subject: { kind: "CAMPAIGN" as const, adAccountId: platform, campaignId: String(lead.campaign ?? "").trim().toLowerCase() || "(no campaign)" },
    dimensions: { platform, salesOwner: String(lead.assignedTo ?? "") },
    evidence: `${c.crm} lead: status=${String(lead.status ?? "")}; initialLeadResponse=${String(lead.initialLeadResponse ?? "")}; rules ${String(c.ruleVersion)} → ${state}`,
  };
  const id = `${c.crm}:${String(lead._id)}`;
  return (["QUALIFIED", "UNQUALIFIED", "PENDING", "DUPLICATE"] as const).map((s) => ({
    ...base, sourceRecordId: id, metric: `LEADS_${s}`, value: state === s ? 1 : 0,
    ...(s === "QUALIFIED" ? { businessKey: businessKey("lead-qualified", phoneKey(String(lead.phone ?? ""))) } : {}),
  }));
}

export const crmLeadsAdapter: SourceAdapter = {
  key: "crm-leads",
  contractVersion: 1,
  label: "Sales CRM leads",
  description: "A Sales CRM's leads (read-only database): qualification state per lead by approved rules, kept from the lead's original acquisition day, with the Sales assignee apart from Marketing ownership.",
  connectionTypes: ["READONLY_DB"],
  configFields: crmFields,
  pullable: true,
  reconcilable: true,
  authoritativeSnapshot: true,
  productionAllowed: true,
  destinations: (c) => (typeof c.dbHost === "string" ? [`mongodb://${c.dbHost}`] : []),
  validateConfig(c) {
    const p = unknownKeys(c, crmFields);
    for (const f of crmFields.filter((x) => x.required)) if (!c[f.key]) p.push(`${f.label} is required`);
    const bad = list(c.qualifiedStatuses).filter((s) => NEVER_QUALIFYING.includes(s.toLowerCase()));
    if (bad.length) p.push(`${bad.join(", ")} can't qualify a lead by itself`);
    if (String(c.crm) === "bangalore" && c.marketingScope !== "exclude") p.push("Bangalore is out of the Marketing scope: set marketingScope to exclude");
    return p;
  },
  async fetchPage(ctx, req) {
    const c = ctx.source.config;
    if (c.marketingScope === "exclude") return { records: [], nextCursor: null };
    const db = await databaseFor(ctx);
    const rows = await readOnlyFind(db as never, { collections: ["leads"], fields: { leads: LEAD_FIELDS } }, "leads", { ...crmFilter(c, req), ...afterCursor(req.cursor) }, { limit: req.pageSize, sort: { _id: 1 } }) as Record<string, unknown>[];
    return { records: rows.flatMap((l) => crmRecords(l, c)), nextCursor: rows.length === req.pageSize ? String(rows[rows.length - 1]._id) : null };
  },
  async count(ctx, req) {
    if (ctx.source.config.marketingScope === "exclude") return 0;
    return 4 * (await readOnlyCount(await databaseFor(ctx), "leads", ["leads"], crmFilter(ctx.source.config, req)));
  },
};

/* ── Native ad-platform delivery spend (Media ERP marketing_data) ─────────── */

const mediaFields: ConfigField[] = [
  { key: "baseUrl", label: "Media ERP address", type: "url", required: true, help: "Needs a read endpoint over marketing_data (not built yet in Media ERP)" },
  { key: "authHeader", label: "Credential header", type: "string", required: true, help: "e.g. X-Portal-Secret" },
  { key: "trustedCurrencyPlatforms", label: "Platforms whose currency is trusted", type: "string", help: "e.g. facebook. Google rows are labelled USD whatever the account: not trusted until fixed." },
];

export const mediaErpMarketingAdapter: SourceAdapter = {
  key: "media-erp-marketing",
  contractVersion: 1,
  label: "Ad-platform delivery spend (Media ERP)",
  description: "Native delivery spend per platform, account, campaign and day, as Media ERP fetches it from Meta and Google. Untrusted currencies are set aside.",
  connectionTypes: ["INTERNAL_API"],
  configFields: mediaFields,
  pullable: true,
  reconcilable: true,
  productionAllowed: true,
  destinations: (c) => (typeof c.baseUrl === "string" ? [originOf(c.baseUrl)] : []),
  validateConfig: (c) => [...urlProblems(c), ...(typeof c.authHeader === "string" && c.authHeader ? [] : ["authHeader is required"]), ...unknownKeys(c, mediaFields)],
  async fetchPage(ctx, req) {
    const c = ctx.source.config;
    const q = new URLSearchParams({ limit: String(req.pageSize), ...(req.cursor ? { cursor: req.cursor } : {}), ...(req.since ? { since: req.since.toISOString() } : {}), ...(req.from ? { from: day(req.from) } : {}), ...(req.to ? { to: day(req.to) } : {}) });
    const r = await safeFetch(`${String(c.baseUrl).replace(/\/+$/, "")}/api/v1/service/marketing-data?${q}`, { credential: ctx.credential(), auth: { scheme: "header", name: String(c.authHeader) } });
    if (r.status !== 200) throw httpError(`Media ERP answered ${r.status}`, 502);
    const body = r.body as { rows?: Record<string, unknown>[]; nextCursor?: string | null };
    const trusted = list(c.trustedCurrencyPlatforms).map((p) => p.toLowerCase());
    const records: RawRecord[] = (body.rows ?? []).map((m) => {
      const platform = String(m.platform ?? "").toLowerCase();
      const metrics = (m.metrics ?? {}) as { spend?: number };
      const currency = String((m.dimensions as { currency?: string } | undefined)?.currency ?? "");
      return {
        sourceRecordId: `${platform}:${m.account_id}:${m.campaign_id}:${m.date}`, metric: "AD_SPEND_DELIVERED", eventAt: String(m.date),
        sourceUpdatedAt: m.synced_at ? new Date(String(m.synced_at)).toISOString() : null,
        // The CRMs and the lead sheets know a campaign only by its name, so spend is keyed the same way (platform +
        // campaign name) to line up with the leads; the platform's own ids stay in the record id and the evidence.
        subject: { kind: "CAMPAIGN", adAccountId: platform, campaignId: String(m.campaign_name ?? m.campaign_id ?? "").trim().toLowerCase(), label: `${m.account_id}/${m.campaign_id}` },
        value: metrics.spend ?? null, currency, currencyUnverified: !trusted.includes(platform), dimensions: { platform },
        businessKey: businessKey("adspend", platform, String(m.account_id), String(m.campaign_id), String(m.date)), evidence: `${platform} delivery report via Media ERP (account ${m.account_id}, campaign ${m.campaign_id})`,
      };
    });
    return { records, nextCursor: body.nextCursor ?? null };
  },
  async count(ctx, req) {
    const c = ctx.source.config;
    const q = new URLSearchParams({ ...(req.since ? { since: req.since.toISOString() } : {}), ...(req.from ? { from: day(req.from) } : {}), ...(req.to ? { to: day(req.to) } : {}) });
    const r = await safeFetch(`${String(c.baseUrl).replace(/\/+$/, "")}/api/v1/service/marketing-data/count?${q}`, { credential: ctx.credential(), auth: { scheme: "header", name: String(c.authHeader) } });
    if (r.status !== 200) throw httpError("Media ERP couldn't count its rows", 502);
    return Number((r.body as { count?: number }).count);
  },
};

/* ── Finance expense lines, for reconciliation only ───────────────────────── */

const SPEND_CATEGORIES = ["advertising_marketing", "meta_ads", "google_ads"];
/** Finance lines that are never delivered spend: money moved to fund an ad account, or requested, isn't spend. */
export const NOT_DELIVERED_SPEND = ["ad_account_topup", "topup", "funding_request", "prepayment"];
const financeFields: ConfigField[] = [
  { key: "baseUrl", label: "Finance address", type: "url", required: true, help: "Needs an event-level expense endpoint (Finance exposes aggregates today)" },
  { key: "authHeader", label: "Credential header", type: "string", required: true, help: "e.g. x-portal-secret" },
];

export const financeExpensesAdapter: SourceAdapter = {
  key: "finance-expenses",
  contractVersion: 1,
  label: "Finance expense lines (reconciliation)",
  description: "Finance's advertising expense lines, kept as FINANCE_AD_PAYMENTS to reconcile delivered spend. Top-ups and funding requests are not spend; other categories aren't read.",
  connectionTypes: ["INTERNAL_API"],
  configFields: financeFields,
  pullable: true,
  reconcilable: false,
  productionAllowed: true,
  destinations: (c) => (typeof c.baseUrl === "string" ? [originOf(c.baseUrl)] : []),
  validateConfig: (c) => [...urlProblems(c), ...(typeof c.authHeader === "string" && c.authHeader ? [] : ["authHeader is required"]), ...unknownKeys(c, financeFields)],
  async fetchPage(ctx, req) {
    const c = ctx.source.config;
    const q = new URLSearchParams({ categories: SPEND_CATEGORIES.join(","), limit: String(req.pageSize), ...(req.cursor ? { cursor: req.cursor } : {}), ...(req.since ? { since: req.since.toISOString() } : {}) });
    const r = await safeFetch(`${String(c.baseUrl).replace(/\/+$/, "")}/api/v1/service/expense-lines?${q}`, { credential: ctx.credential(), auth: { scheme: "header", name: String(c.authHeader) } });
    if (r.status !== 200) throw httpError(`Finance answered ${r.status}`, 502);
    const body = r.body as { rows?: Record<string, unknown>[]; nextCursor?: string | null };
    const records: RawRecord[] = (body.rows ?? []).filter((x) => SPEND_CATEGORIES.includes(String(x.category))).map((x) => {
      const sub = String(x.subcategory ?? "").toLowerCase();
      const notSpend = NOT_DELIVERED_SPEND.includes(sub);
      return {
        sourceRecordId: `exp:${x.id}`, metric: "FINANCE_AD_PAYMENTS", eventAt: String(x.expenseDate), sourceUpdatedAt: x.updatedAt ? String(x.updatedAt) : null,
        subject: { kind: "ORG", orgKind: "COMPANY", value: String(x.organization ?? "") },
        value: Number(x.totalMinor) / 100, currency: String(x.currency ?? ""), status: notSpend ? "not_applicable" : null,
        evidence: `Finance expense ${x.id}: ${x.category}/${sub}${notSpend ? " — funding or top-up, not delivered spend" : ""}`,
      };
    });
    return { records, nextCursor: body.nextCursor ?? null };
  },
};

for (const a of [hrmsAttendanceAdapter, rootLeadTrafficAdapter, crmLeadsAdapter, mediaErpMarketingAdapter, financeExpensesAdapter]) registerAdapter(a);
