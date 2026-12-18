/**
 * DPMS Task 04A: the adapter framework. An adapter turns one kind of source into RawRecords; everything after that
 * (identity, organization, currency, quality, storage) is the engine's, the same for every source.
 *
 * Security, enforced here and not left to each adapter:
 *  - Network: safeFetch only. GET only, to an origin on DPMS_SOURCE_HOST_ALLOWLIST, no redirects, a time limit and
 *    a size limit. A source's configuration can't widen it.
 *  - Databases: readOnlyFind only. The adapter declares its collections and fields; no query text comes from
 *    configuration, and write or code-running operators are refused.
 *  - Credentials: a source names a server variable (DPMS_CRED_…). Its value is read when a request is made, sent
 *    only in that request, and never stored, logged or returned. Errors are cleaned of query strings and secrets.
 *
 * Only a demonstration adapter, CSV import and hand entry exist in 04A: no production system is connected.
 */
import { createHash, createHmac } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import type { ConnectionType, IDpmsDataSource } from "../../../models/dpms/dataModels.js";

const httpError = (message: string, statusCode = 422) => Object.assign(new Error(message), { statusCode });

/* ── The record every adapter produces ────────────────────────────────────── */

export type RawSubject =
  | { kind: "USER"; externalId: string; email?: string; label?: string }
  | { kind: "CAMPAIGN"; adAccountId: string; campaignId?: string; label?: string }
  | { kind: "ORG"; orgKind: "COMPANY" | "BRANCH" | "DEPARTMENT" | "TEAM" | "BRAND" | "BUSINESS_UNIT"; value: string };

export interface RawRecord {
  /** The record's own id in the source: what makes a repeated collection recognise it. */
  sourceRecordId: string;
  metric: string;
  /** ISO instant, or YYYY-MM-DD (read as midday in the attributed company's time zone). */
  eventAt: string | null;
  sourceUpdatedAt?: string | null;
  /** When the source computed the figure, for freshness. */
  asOf?: string | null;
  subject: RawSubject;
  value?: unknown;
  numerator?: unknown;
  denominator?: unknown;
  currency?: string | null;
  unit?: string | null;
  /**
   * "not_applicable" and "incomplete" are the source's own statements. "deleted" is a tombstone (Task 04B, A2): the
   * source says the record was deleted or withdrawn, so its current value is withdrawn (history is kept).
   */
  status?: string | null;
  /**
   * The business event this record reports (A9), when another source can report the same one: e.g. one lead, one
   * payment, one day's spend on one campaign. Adapters build it with businessKey(); personal data is hashed.
   */
  businessKey?: string | null;
  /** branch, brand and business unit are mapped to DPMS; platform and salesOwner are carried as the source states them. */
  dimensions?: { branch?: string; brand?: string; businessUnit?: string; platform?: string; salesOwner?: string };
  /** The source can't vouch for the currency (e.g. a fetcher that labels every amount USD): the record is set aside. */
  currencyUnverified?: boolean;
  evidence?: string;
}

export interface PageRequest { mode: "INCREMENTAL" | "FULL" | "BACKFILL"; since: Date | null; from: Date | null; to: Date | null; cursor: string | null; pageSize: number }
export interface Page { records: RawRecord[]; nextCursor: string | null }

export interface AdapterContext {
  source: IDpmsDataSource;
  /** The credential's value, read now from the server; null if the source has none or it isn't set. */
  credential: () => string | null;
}

export interface ConfigField { key: string; label: string; type: "string" | "url" | "number" | "enum"; options?: string[]; required?: boolean; help?: string }

export interface SourceAdapter {
  key: string;
  /** Bumped when what the adapter reads or sends changes; a credential is bound to one version (A8). */
  contractVersion: number;
  /** Where a credential for this source may be sent, from its settings: the origins its requests go to (A8). */
  destinations?(config: Record<string, unknown>): string[];
  /**
   * A FULL collection returns everything the source has (A2): a record absent from a complete, reconciled full
   * collection has been deleted at the source. Only adapters that can promise that say true.
   */
  authoritativeSnapshot?: boolean;
  label: string;
  description: string;
  connectionTypes: ConnectionType[];
  configFields: ConfigField[];
  /** Pulls data itself (API, database). False: data is pushed to it (file import, hand entry). */
  pullable: boolean;
  /** Can count what it would return, to reconcile a batch against. */
  reconcilable: boolean;
  /** May run on a production server. The demonstration adapter may not. */
  productionAllowed: boolean;
  validateConfig(config: Record<string, unknown>): string[];
  testConnection?(ctx: AdapterContext): Promise<{ ok: boolean; detail: string }>;
  fetchPage?(ctx: AdapterContext, req: PageRequest): Promise<Page>;
  count?(ctx: AdapterContext, req: PageRequest): Promise<number>;
}

/* ── Credentials ──────────────────────────────────────────────────────────── */

export const CREDENTIAL_REF = /^DPMS_CRED_[A-Z0-9_]{2,60}$/;
/** The value of a credential reference, from the server's environment only. */
export function resolveCredential(ref: string | null): string | null {
  if (!ref || !CREDENTIAL_REF.test(ref)) return null;
  const v = process.env[ref];
  return v && v.length ? v : null;
}
export const credentialIsSet = (ref: string | null) => resolveCredential(ref) !== null;

/** An error message safe to store and show: no query strings, no bearer tokens, no credential values. */
export function cleanError(e: unknown, secrets: (string | null)[] = []): string {
  let m = e instanceof Error ? e.message : String(e);
  m = m.replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/g, "$1?…").replace(/Bearer\s+\S+/gi, "Bearer …");
  for (const s of secrets) if (s && s.length >= 4) m = m.split(s).join("…");
  return m.slice(0, 500);
}

/* ── Network ──────────────────────────────────────────────────────────────── */

/** The origins DPMS may call, from the server's DPMS_SOURCE_HOST_ALLOWLIST (comma-separated, e.g. https://api.example.com). */
export function allowedOrigins(): Set<string> {
  return new Set(String(process.env.DPMS_SOURCE_HOST_ALLOWLIST ?? "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean));
}

export const originOf = (raw: string) => { try { return new URL(raw).origin; } catch { return ""; } };

/**
 * A business-event key (A9): the kind of event plus its identifying parts, normalised and hashed (sha256), so a
 * phone number or email never sits in DPMS in clear. The same event from two sources gives the same key.
 */
export function businessKey(kind: string, ...parts: (string | number | null | undefined)[]): string {
  const norm = parts.map((p) => String(p ?? "").trim().toLowerCase().replace(/\s+/g, " "));
  const h = createHash("sha256").update(`${process.env.DPMS_TENANT ?? "delta"}|${kind}|${norm.join("|")}`).digest("hex").slice(0, 32);
  return `${kind}:${h}`;
}
/** A phone number reduced to its digits, last 9 kept (country codes and leading zeros vary between systems). */
export const phoneKey = (phone: string | null | undefined) => String(phone ?? "").replace(/\D/g, "").slice(-9);

/** Whether a URL may be called: http(s), on the allowlist, no user or password in it. */
export function urlAllowed(raw: string): { ok: boolean; reason: string } {
  let u: URL;
  try { u = new URL(raw); } catch { return { ok: false, reason: "Not a URL" }; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, reason: `${u.protocol} isn't allowed` };
  if (u.username || u.password) return { ok: false, reason: "Credentials can't be put in a URL; use a credential reference" };
  if (!allowedOrigins().has(u.origin)) return { ok: false, reason: `${u.origin} isn't on the server's allowlist (DPMS_SOURCE_HOST_ALLOWLIST)` };
  return { ok: true, reason: "" };
}

/**
 * The only way an adapter reaches the network. Read-only (GET), allowlisted origin, redirects refused (a redirect
 * could leave the allowlist), 15 s and 5 MB limits, JSON only.
 */
/**
 * How a request proves who it is (Task 04B): the estate uses a named secret header (x-portal-secret) or Delta's HMAC
 * signing (X-Delta-*), not bearer tokens. The secret is the source's bound credential in every scheme.
 */
export type AuthScheme = { scheme: "bearer" } | { scheme: "header"; name: string } | { scheme: "delta-hmac"; clientId: string };

function authHeaders(raw: string, credential: string | null | undefined, auth: AuthScheme | undefined): Record<string, string> {
  if (!credential) return {};
  const a = auth ?? { scheme: "bearer" };
  if (a.scheme === "bearer") return { Authorization: `Bearer ${credential}` };
  if (a.scheme === "header") {
    if (!/^[A-Za-z0-9-]{2,60}$/.test(a.name) || /^(host|cookie|authorization|content-length)$/i.test(a.name)) throw httpError("Not an allowed credential header", 422);
    return { [a.name]: credential };
  }
  // Delta HMAC, as Root's HRMS client signs: GET, path with query, timestamp, nonce, hash of the empty body.
  const u = new URL(raw);
  const timestamp = String(Date.now());
  const nonce = createHash("sha256").update(`${timestamp}${Math.random()}`).digest("hex").slice(0, 32);
  const canonical = ["GET", `${u.pathname}${u.search}`, timestamp, nonce, createHash("sha256").update("").digest("hex")].join("\n");
  return { "X-Delta-Client": a.clientId, "X-Delta-Timestamp": timestamp, "X-Delta-Nonce": nonce, "X-Delta-Signature": createHmac("sha256", credential).update(canonical).digest("hex") };
}

export async function safeFetch(raw: string, opts: { credential?: string | null; timeoutMs?: number; maxBytes?: number; auth?: AuthScheme } = {}): Promise<{ status: number; body: unknown }> {
  const allowed = urlAllowed(raw);
  if (!allowed.ok) throw httpError(`Refused a network request: ${allowed.reason}`, 403);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 15_000);
  try {
    const res = await fetch(raw, {
      method: "GET",
      redirect: "manual",
      signal: ctl.signal,
      headers: { Accept: "application/json", ...authHeaders(raw, opts.credential, opts.auth) },
    });
    if (res.status >= 300 && res.status < 400) throw httpError(`The source answered with a redirect (${res.status}); redirects aren't followed`, 502);
    const text = await res.text();
    if (text.length > (opts.maxBytes ?? 5_000_000)) throw httpError("The source's answer is larger than allowed", 502);
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { if (res.ok) throw httpError("The source didn't answer with JSON", 502); }
    return { status: res.status, body };
  } catch (e) {
    if ((e as Error).name === "AbortError") throw httpError("The source didn't answer in time", 504);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/* ── Read-only databases ──────────────────────────────────────────────────── */

const FORBIDDEN_OPERATORS = ["$where", "$function", "$accumulator", "$out", "$merge", "$set", "$unset", "$addFields", "$replaceRoot", "$replaceWith", "$lookup", "$unionWith", "$graphLookup", "$expr"];

/** Refuses a filter or pipeline with an operator that writes, runs code or reaches other collections. */
export function assertReadOnly(query: unknown): void {
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (FORBIDDEN_OPERATORS.includes(k)) throw httpError(`${k} isn't allowed in a read-only source query`, 403);
        walk(x);
      }
    }
  };
  walk(query);
}

/** A read-only collection reader: only collections and fields the adapter declared, with filters it built itself. */
export interface ReadOnlyCollection { find(filter: Record<string, unknown>, opts: { projection: Record<string, 1>; limit: number; sort?: Record<string, 1 | -1> }): { toArray(): Promise<unknown[]> } }
export async function readOnlyFind(
  db: { collection(name: string): ReadOnlyCollection },
  declared: { collections: string[]; fields: Record<string, string[]> },
  collection: string,
  filter: Record<string, unknown>,
  opts: { limit: number; sort?: Record<string, 1 | -1> },
): Promise<unknown[]> {
  if (!declared.collections.includes(collection)) throw httpError(`The adapter didn't declare the collection ${collection}`, 403);
  assertReadOnly(filter);
  const fields = declared.fields[collection] ?? [];
  if (!fields.length) throw httpError(`The adapter declared no fields for ${collection}`, 403);
  return db.collection(collection).find(filter, { projection: Object.fromEntries(fields.map((f) => [f, 1 as const])), limit: Math.min(opts.limit, 1000), sort: opts.sort }).toArray();
}

/* ── The demonstration adapter ────────────────────────────────────────────── */

/**
 * Behaves like a sales CRM: users keyed by their CRM id (with an email), leads per day, advertising spend per
 * campaign in INR or AED, a qualified-lead rate as numerator and denominator. "sample" serves a fixed set in
 * memory (for the local demonstration screens); "http" pages through a stand-in server on the allowlist (the
 * checks use it to exercise pagination, retries, rate limits and the network guard). Refused in production.
 */
const SAMPLE_USERS = [
  { id: "crm-u-101", email: "rahul@sample.test", label: "Rahul (CRM)" },
  { id: "crm-u-102", email: "kiran@sample.test", label: "Kiran (CRM)" },
  { id: "crm-u-103", email: "omar@sample.test", label: "Omar (CRM)" },
  { id: "crm-u-104", email: "tara@sample.test", label: "Tara (CRM)" },
  { id: "crm-u-199", email: "former.rep@sample.test", label: "Former rep (CRM)" },
];
export function demoSampleRecords(now = new Date()): RawRecord[] {
  const out: RawRecord[] = [];
  const day = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString().slice(0, 10);
  for (let n = 1; n <= 6; n++) {
    SAMPLE_USERS.forEach((u, i) => {
      const leads = (n * 3 + i * 2) % 9; // includes genuine zeros
      out.push({
        sourceRecordId: `leads-${u.id}-${day(n)}`, metric: "LEAD_COUNT", eventAt: day(n), sourceUpdatedAt: now.toISOString(),
        subject: { kind: "USER", externalId: u.id, email: u.email, label: u.label }, value: leads, unit: "count",
      });
    });
  }
  out.push({ sourceRecordId: "leads-crm-u-102-missing", metric: "LEAD_COUNT", eventAt: day(7), subject: { kind: "USER", externalId: "crm-u-102", email: "kiran@sample.test" }, value: null, unit: "count" });
  out.push({ sourceRecordId: "leads-crm-u-103-bad", metric: "LEAD_COUNT", eventAt: day(7), subject: { kind: "USER", externalId: "crm-u-103", email: "omar@sample.test" }, value: "twelve", unit: "count" });
  for (const [i, c] of [["acc-77", "camp-spring", "INR", "125000.50"], ["acc-77", "camp-retarget", "INR", "48000"], ["acc-12", "camp-dubai", "AED", "3200.75"], ["acc-99", "camp-unknown", "AED", "500"]].entries()) {
    out.push({
      sourceRecordId: `spend-${c[1]}-${day(2)}`, metric: "AD_SPEND", eventAt: day(2), sourceUpdatedAt: now.toISOString(),
      subject: { kind: "CAMPAIGN", adAccountId: c[0], campaignId: c[1], label: c[1] }, value: c[3], currency: c[2], evidence: `demo campaign report row ${i + 1}`,
    });
  }
  SAMPLE_USERS.slice(0, 3).forEach((u, i) => out.push({
    sourceRecordId: `qual-${u.id}-${day(1).slice(0, 7)}`, metric: "QUALIFIED_LEAD_RATE", eventAt: day(1), subject: { kind: "USER", externalId: u.id, email: u.email },
    numerator: [4, 0, 6][i], denominator: [10, 8, 0][i], unit: "percent", status: i === 0 ? "incomplete" : null,
  }));
  return out;
}

function demoQuery(req: PageRequest, cursor: string | null) {
  const q = new URLSearchParams({ pageSize: String(req.pageSize) });
  if (cursor) q.set("cursor", cursor);
  if (req.since) q.set("since", req.since.toISOString());
  if (req.from) q.set("from", req.from.toISOString());
  if (req.to) q.set("to", req.to.toISOString());
  return q.toString();
}

const inWindow = (r: RawRecord, req: PageRequest) => {
  const t = r.eventAt ? Date.parse(r.eventAt) : NaN;
  const u = r.sourceUpdatedAt ? Date.parse(r.sourceUpdatedAt) : 0;
  if (req.since && !(u > req.since.getTime())) return false;
  if (req.from && !(t >= req.from.getTime())) return false;
  if (req.to && !(t < req.to.getTime())) return false;
  return true;
};

export const demoAdapter: SourceAdapter = {
  key: "demo-sales-crm",
  contractVersion: 1,
  destinations: (c) => (c.dataset === "http" && typeof c.baseUrl === "string" ? [originOf(c.baseUrl)] : []),
  authoritativeSnapshot: true,
  label: "Demonstration sales CRM",
  description: "Invented data shaped like a sales CRM, for demonstrating and testing the engine. Never connects to a real system; refused on a production server.",
  connectionTypes: ["INTERNAL_API"],
  configFields: [
    { key: "dataset", label: "Data", type: "enum", options: ["sample", "http"], required: true, help: "sample: a fixed invented set in memory. http: a stand-in server on the allowlist." },
    { key: "baseUrl", label: "Stand-in server", type: "url", help: "Only for http. Must be on the server's allowlist." },
  ],
  pullable: true,
  reconcilable: true,
  productionAllowed: false,
  validateConfig(c) {
    const problems: string[] = [];
    if (c.dataset !== "sample" && c.dataset !== "http") problems.push("Data is sample or http");
    if (c.dataset === "http") {
      if (typeof c.baseUrl !== "string" || !c.baseUrl) problems.push("The stand-in server's address is required for http");
      else { const a = urlAllowed(c.baseUrl); if (!a.ok) problems.push(a.reason); }
    }
    for (const k of Object.keys(c)) if (!["dataset", "baseUrl"].includes(k)) problems.push(`Unknown setting ${k}`);
    return problems;
  },
  async testConnection(ctx) {
    if (ctx.source.config.dataset === "sample") return { ok: true, detail: "The built-in invented sample answers" };
    const r = await safeFetch(`${String(ctx.source.config.baseUrl).replace(/\/+$/, "")}/health`, { credential: ctx.credential() });
    return r.status === 200 ? { ok: true, detail: "The stand-in server answered" } : { ok: false, detail: `The stand-in server answered ${r.status}` };
  },
  async fetchPage(ctx, req) {
    if (ctx.source.config.dataset === "sample") {
      const all = demoSampleRecords().filter((r) => inWindow(r, req));
      const start = Number(req.cursor ?? 0);
      const records = all.slice(start, start + req.pageSize);
      return { records, nextCursor: start + req.pageSize < all.length ? String(start + req.pageSize) : null };
    }
    const r = await safeFetch(`${String(ctx.source.config.baseUrl).replace(/\/+$/, "")}/records?${demoQuery(req, req.cursor)}`, { credential: ctx.credential() });
    if (r.status !== 200) throw httpError(`The source answered ${r.status}`, 502);
    const body = r.body as { records?: RawRecord[]; nextCursor?: string | null };
    if (!Array.isArray(body?.records)) throw httpError("The source's page has no records list", 502);
    return { records: body.records, nextCursor: body.nextCursor ?? null };
  },
  async count(ctx, req) {
    if (ctx.source.config.dataset === "sample") return demoSampleRecords().filter((r) => inWindow(r, req)).length;
    const r = await safeFetch(`${String(ctx.source.config.baseUrl).replace(/\/+$/, "")}/count?${demoQuery(req, null)}`, { credential: ctx.credential() });
    if (r.status !== 200 || typeof (r.body as { count?: unknown })?.count !== "number") throw httpError("The source couldn't count its records", 502);
    return (r.body as { count: number }).count;
  },
};

/* ── CSV import ───────────────────────────────────────────────────────────── */

export const CSV_HEADERS = ["record_id", "metric", "date", "subject_type", "subject_id", "subject_email", "ad_account", "campaign", "org_kind", "value", "numerator", "denominator", "currency", "unit", "status", "evidence"] as const;

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

/** A CSV file in the DPMS template as RawRecords, or the problems with it. Max 5,000 rows and 2 MB. */
export function csvToRecords(text: string, columnMap: Record<string, string> = {}): { records: RawRecord[]; problems: string[] } {
  if (text.length > 2_000_000) return { records: [], problems: ["The file is larger than 2 MB"] };
  return rowsToRecords(applyColumnMap(parseCsv(text.replace(/^\uFEFF/, "")), columnMap));
}

/**
 * Field mapping for file sources (Task 04B): "record_id=Lead ID; date=Created On" names the file's own column for a
 * template column. Returns the map, or the problems with it.
 */
export function parseColumnMap(v: unknown): { map: Record<string, string>; problems: string[] } {
  const map: Record<string, string> = {};
  const problems: string[] = [];
  for (const part of String(v ?? "").split(";").map((x) => x.trim()).filter(Boolean)) {
    const [k, ...rest] = part.split("=");
    const col = k.trim().toLowerCase();
    const from = rest.join("=").trim().toLowerCase();
    if (!(CSV_HEADERS as readonly string[]).includes(col)) problems.push(`${col} isn't a template column`);
    else if (!from) problems.push(`${col} needs the file's column name`);
    else if (Object.values(map).includes(from)) problems.push(`The file's column ${from} is mapped twice`);
    else map[col] = from;
  }
  return { map, problems };
}

/** Renames the file's header to template columns by a column map. */
export function applyColumnMap(rows: string[][], map: Record<string, string>): string[][] {
  if (!rows.length || !Object.keys(map).length) return rows;
  const back = new Map(Object.entries(map).map(([t, f]) => [f, t]));
  return [rows[0].map((h) => back.get(h.trim().toLowerCase()) ?? h), ...rows.slice(1)];
}

const fileFields: ConfigField[] = [{ key: "columnMap", label: "Column mapping", type: "string", help: "template=file column; … e.g. record_id=Lead ID; date=Created On" }];
const fileConfigProblems = (c: Record<string, unknown>) => [...Object.keys(c).filter((k) => k !== "columnMap").map((k) => `Unknown setting ${k}`), ...parseColumnMap(c.columnMap).problems];

/** Rows (CSV or the first sheet of a workbook) in the DPMS template as RawRecords, or the problems with them. */
export function rowsToRecords(rows: string[][]): { records: RawRecord[]; problems: string[] } {
  if (!rows.length) return { records: [], problems: ["The file is empty"] };
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const missing = ["record_id", "metric", "date", "subject_type"].filter((h) => !header.includes(h));
  if (missing.length) return { records: [], problems: [`Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. Use the DPMS template.`] };
  const unknown = header.filter((h) => h && !(CSV_HEADERS as readonly string[]).includes(h));
  if (unknown.length) return { records: [], problems: [`Unknown column${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}`] };
  if (rows.length - 1 > 5000) return { records: [], problems: ["More than 5,000 rows: split the file"] };
  const records: RawRecord[] = [];
  const problems: string[] = [];
  rows.slice(1).forEach((r, i) => {
    const g = (k: string) => { const j = header.indexOf(k); return j >= 0 ? (r[j] ?? "").trim() : ""; };
    const type = g("subject_type").toUpperCase();
    let subject: RawSubject | null = null;
    if (type === "USER") subject = { kind: "USER", externalId: g("subject_id"), email: g("subject_email") || undefined };
    else if (type === "CAMPAIGN") subject = { kind: "CAMPAIGN", adAccountId: g("ad_account"), campaignId: g("campaign") || undefined };
    else if (type === "ORG") subject = { kind: "ORG", orgKind: (g("org_kind").toUpperCase() || "COMPANY") as "COMPANY", value: g("subject_id") };
    if (!subject || !g("record_id")) { problems.push(`Row ${i + 2}: needs record_id and subject_type USER, CAMPAIGN or ORG`); return; }
    const blank = (v: string) => (v === "" ? null : v);
    records.push({
      sourceRecordId: g("record_id"), metric: g("metric").toUpperCase(), eventAt: blank(g("date")), subject,
      value: blank(g("value")), numerator: blank(g("numerator")), denominator: blank(g("denominator")),
      currency: blank(g("currency").toUpperCase()), unit: blank(g("unit")), status: blank(g("status").toLowerCase()),
      evidence: g("evidence") || `row ${i + 2}`,
    });
  });
  return { records, problems };
}

/* ── Excel (.xlsx) without a dependency ───────────────────────────────────── */

/**
 * Reads the first worksheet of an .xlsx workbook (a zip of XML parts) into rows of text. No library: the zip is
 * read with the runtime's zlib, and only the parts needed are parsed. Guards: 5 MB file, 50 MB unpacked, 5,000
 * rows. A cell holding a formula is returned as "=" + its formula, so it is refused as a value, never evaluated.
 */
export function xlsxToRows(buf: Buffer): string[][] {
  if (buf.length > 5_000_000) throw new Error("The workbook is larger than 5 MB");
  const entries = readZip(buf);
  const text = (name: string) => { const e = entries.get(name); return e ? e.toString("utf8") : null; };
  const sheet = text(firstSheetPath(text("xl/workbook.xml"), text("xl/_rels/workbook.xml.rels"))) ?? text("xl/worksheets/sheet1.xml");
  if (!sheet) throw new Error("The workbook has no worksheet");
  const shared: string[] = [];
  for (const si of (text("xl/sharedStrings.xml") ?? "").match(/<si>[\s\S]*?<\/si>/g) ?? []) {
    shared.push([...si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join(""));
  }
  const rows: string[][] = [];
  for (const row of sheet.match(/<row\b[^>]*>[\s\S]*?<\/row>|<row\b[^>]*\/>/g) ?? []) {
    const out: string[] = [];
    for (const c of row.match(/<c\b[^>]*\/>|<c\b[^>]*>[\s\S]*?<\/c>/g) ?? []) {
      const ref = /\br="([A-Z]+)\d+"/.exec(c)?.[1];
      const col = ref ? colIndex(ref) : out.length;
      const type = /\bt="([^"]+)"/.exec(c)?.[1] ?? "n";
      const f = /<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/.exec(c);
      const v = /<v>([\s\S]*?)<\/v>/.exec(c)?.[1];
      let value = "";
      if (f) value = `=${xmlText(f[1])}`;
      else if (type === "s") value = shared[Number(v)] ?? "";
      else if (type === "inlineStr") value = [...c.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join("");
      else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
      else value = v !== undefined ? xmlText(v) : "";
      while (out.length < col) out.push("");
      out[col] = value;
    }
    if (out.some((x) => x !== "")) rows.push(out);
    if (rows.length > 5001) throw new Error("More than 5,000 rows: split the file");
  }
  return rows;
}

/**
 * The template's date column of a workbook may hold Excel serial numbers (days since 1899-12-30): turned into
 * YYYY-MM-DD. Applied after column mapping, so a mapped date column is converted too.
 */
export function excelSerialDates(rows: string[][]): string[][] {
  const dateCol = rows[0]?.map((h) => h.trim().toLowerCase()).indexOf("date") ?? -1;
  if (dateCol >= 0) {
    for (const r of rows.slice(1)) {
      if (/^\d+(\.\d+)?$/.test(r[dateCol] ?? "") && Number(r[dateCol]) > 20000 && Number(r[dateCol]) < 80000) {
        r[dateCol] = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(r[dateCol])) * 86_400_000).toISOString().slice(0, 10);
      }
    }
  }
  return rows;
}

const xmlText = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&");
const colIndex = (letters: string) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

function firstSheetPath(workbook: string | null, rels: string | null): string {
  const rid = workbook ? /<sheet\b[^>]*\br:id="([^"]+)"/.exec(workbook)?.[1] : null;
  let target: string | undefined;
  if (rid && rels) for (const m of rels.match(/<Relationship\b[^>]*\/?>/g) ?? []) if (m.includes(`Id="${rid}"`)) target = /Target="([^"]+)"/.exec(m)?.[1];
  if (!target) return "xl/worksheets/sheet1.xml";
  return target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
}

/** The entries of a zip file (stored or deflated), from its central directory. */
function readZip(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Not an .xlsx workbook (no zip directory)");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  let unpacked = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error("A damaged zip directory");
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (!/^(xl\/|\[Content_Types\])/.test(name) || name.endsWith("/")) continue;
    unpacked += usize;
    if (unpacked > 50_000_000) throw new Error("The workbook unpacks to more than 50 MB");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    if (method === 0) out.set(name, Buffer.from(data));
    else if (method === 8) out.set(name, inflateRawSync(data, { maxOutputLength: 50_000_000 }));
    else throw new Error(`Unsupported zip compression ${method}`);
  }
  return out;
}

export const excelAdapter: SourceAdapter = {
  key: "excel-file",
  contractVersion: 1,
  label: "Excel file import",
  description: "A person uploads an .xlsx workbook in the DPMS template (first sheet); a second person verifies the batch before it counts. Formulas are never evaluated.",
  connectionTypes: ["FILE_IMPORT"],
  configFields: fileFields,
  pullable: false,
  reconcilable: false,
  productionAllowed: true,
  validateConfig: fileConfigProblems,
};

export const csvAdapter: SourceAdapter = {
  key: "csv-file",
  contractVersion: 1,
  label: "CSV file import",
  description: "A person uploads a CSV in the DPMS template; a second person verifies the batch before it counts.",
  connectionTypes: ["FILE_IMPORT"],
  configFields: fileFields,
  pullable: false,
  reconcilable: false,
  productionAllowed: true,
  validateConfig: fileConfigProblems,
};

export const manualAdapter: SourceAdapter = {
  key: "manual-entry",
  contractVersion: 1,
  label: "Hand entry",
  description: "Figures typed in by a person; a second person approves them before they count.",
  connectionTypes: ["MANUAL"],
  configFields: [],
  pullable: false,
  reconcilable: false,
  productionAllowed: true,
  validateConfig: (c) => Object.keys(c).map((k) => `Unknown setting ${k}`),
};

/* ── The registry of adapters ─────────────────────────────────────────────── */

const ADAPTERS = new Map<string, SourceAdapter>([[demoAdapter.key, demoAdapter], [csvAdapter.key, csvAdapter], [excelAdapter.key, excelAdapter], [manualAdapter.key, manualAdapter]]);
export const adapterFor = (key: string) => ADAPTERS.get(key) ?? null;
export const listAdapters = () => [...ADAPTERS.values()];
/** The built-in adapters of later modules register themselves here when loaded (adapters04b.ts). */
export function registerAdapter(a: SourceAdapter) { ADAPTERS.set(a.key, a); }

/** For the checks only: an extra adapter (e.g. one that tries to misbehave). Refused outside tests. */
export function registerTestAdapter(a: SourceAdapter) {
  if (process.env.NODE_ENV !== "test") throw new Error("Test adapters can only be registered by the checks");
  ADAPTERS.set(a.key, a);
}
/** Whether this server may run an adapter: the demonstration adapter never runs in production. */
export const adapterAllowedHere = (a: SourceAdapter) => a.productionAllowed || process.env.NODE_ENV !== "production";
