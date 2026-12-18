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
  /** "not_applicable" and "incomplete" are the source's own statements; anything else is ordinary. */
  status?: string | null;
  dimensions?: { branch?: string; brand?: string; businessUnit?: string };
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
export async function safeFetch(raw: string, opts: { credential?: string | null; timeoutMs?: number; maxBytes?: number } = {}): Promise<{ status: number; body: unknown }> {
  const allowed = urlAllowed(raw);
  if (!allowed.ok) throw httpError(`Refused a network request: ${allowed.reason}`, 403);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 15_000);
  try {
    const res = await fetch(raw, {
      method: "GET",
      redirect: "manual",
      signal: ctl.signal,
      headers: { Accept: "application/json", ...(opts.credential ? { Authorization: `Bearer ${opts.credential}` } : {}) },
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
export function csvToRecords(text: string): { records: RawRecord[]; problems: string[] } {
  if (text.length > 2_000_000) return { records: [], problems: ["The file is larger than 2 MB"] };
  const rows = parseCsv(text.replace(/^﻿/, ""));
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

export const csvAdapter: SourceAdapter = {
  key: "csv-file",
  label: "CSV file import",
  description: "A person uploads a CSV in the DPMS template; a second person verifies the batch before it counts.",
  connectionTypes: ["FILE_IMPORT"],
  configFields: [],
  pullable: false,
  reconcilable: false,
  productionAllowed: true,
  validateConfig: (c) => Object.keys(c).map((k) => `Unknown setting ${k}`),
};

export const manualAdapter: SourceAdapter = {
  key: "manual-entry",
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

const ADAPTERS = new Map<string, SourceAdapter>([[demoAdapter.key, demoAdapter], [csvAdapter.key, csvAdapter], [manualAdapter.key, manualAdapter]]);
export const adapterFor = (key: string) => ADAPTERS.get(key) ?? null;
export const listAdapters = () => [...ADAPTERS.values()];
/** For the checks only: an extra adapter (e.g. one that tries to misbehave). Refused outside tests. */
export function registerTestAdapter(a: SourceAdapter) {
  if (process.env.NODE_ENV !== "test") throw new Error("Test adapters can only be registered by the checks");
  ADAPTERS.set(a.key, a);
}
/** Whether this server may run an adapter: the demonstration adapter never runs in production. */
export const adapterAllowedHere = (a: SourceAdapter) => a.productionAllowed || process.env.NODE_ENV !== "production";
