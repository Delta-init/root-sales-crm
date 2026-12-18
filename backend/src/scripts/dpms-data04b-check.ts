/**
 * Checks the Task 04B corrections (A1–A10) and the new adapters, against isolated fixtures only: stand-in HTTP
 * sources on 127.0.0.1, CRM fixture databases on the scratch mongod, a fixture notification transport. Run by
 * dpms-data04b-check.sh: scratch database only. Nothing here reaches a real system.
 */
import { createHmac, createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { createServer, type Server } from "node:http";
import express from "express";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(e2e|scratch)/.test(uri)) {
  console.error("Refusing to run: MONGODB_URI must be a scratch database on 127.0.0.1. Run ./scripts/dpms-data04b-check.sh.");
  process.exit(1);
}
const API_PORT = Number(process.env.E2E_API_PORT);
const STANDIN_PORT = Number(process.env.DPMSDATA_STANDIN_PORT);
const STANDIN2_PORT = Number(process.env.DPMS4B_STANDIN2_PORT);
const MONGO_PORT = Number(process.env.DPMS4B_MONGO_PORT);
if (!API_PORT || !STANDIN_PORT || !STANDIN2_PORT || !MONGO_PORT || process.env.DPMS_AUTHZ_MODE !== "grants") { console.error("Refusing to run: run ./scripts/dpms-data04b-check.sh."); process.exit(1); }

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
function step(n: string) { console.log(`\n\x1b[1m${n}\x1b[0m`); }
const eq = (label: string, got: unknown, want: unknown) => check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
const status = async (fn: () => Promise<unknown>) => { try { await fn(); return 200; } catch (e) { return (e as { statusCode?: number }).statusCode ?? 500; } };

await mongoose.connect(uri);
await mongoose.connection.dropDatabase();

const M = await import("../models/dpms/index.js");
const { AdminUser } = await import("../models/AdminUser.js");
const authz = await import("../services/dpms/authz/admin.js");
const E = await import("../services/dpms/authz/engine.js");
const A = await import("../services/dpms/data/adapters.js");
const B = await import("../services/dpms/data/adapters04b.js");
const R = await import("../services/dpms/data/registry.js");
const S = await import("../services/dpms/data/sync.js");
const Q = await import("../services/dpms/data/query.js");
const C = await import("../services/dpms/data/commit.js");
const AL = await import("../services/dpms/data/alerts.js");
const RD = await import("../services/dpms/data/readiness.js");
const MP = await import("../services/dpms/data/mappings.js");
const { signAccessToken } = await import("../utils/jwt.js");
const { default: dpmsRoutes } = await import("../routes/dpmsRoutes.js");
const { errorHandler } = await import("../middleware/errorHandler.js");
for (const m of M.DPMS_MODELS) await (m as unknown as mongoose.Model<unknown>).syncIndexes();
await authz.seedRoleTemplates();
await R.ensureDataDefaults();
const T = process.env.DPMS_TENANT ?? "e2e";
const longAgo = new Date("2024-01-01T00:00:00Z");
const now = new Date();

/* ── Organization and people ──────────────────────────────────────────────── */

const unit = (type: string, name: string, sourceId: string, extra: Record<string, unknown> = {}) =>
  M.DpmsOrgUnit.create({ tenant: T, sourceSystem: type === "GROUP" ? "dpms" : "hrms", sourceId, type, name, code: name.slice(0, 3).toUpperCase(), status: "active", firstSeenAt: longAgo, lastSeenAt: now, ...extra });
const group = await unit("GROUP", "E2E Group", "group");
const coA = await unit("COMPANY", "Academy", "orgA", { timeZone: "Asia/Dubai", currency: "AED" });
const coB = await unit("COMPANY", "Bangalore", "orgB", { timeZone: "Asia/Kolkata", currency: "INR" });
const sales = await unit("DEPARTMENT", "Sales", "dSales");
const mkt = await unit("DEPARTMENT", "Marketing", "dMkt");
const ops = await unit("DEPARTMENT", "Operations", "dOps");
for (const [child, parent] of [[coA, group], [coB, group], [sales, coA], [mkt, coA], [ops, coB]] as const) {
  await M.DpmsOrgLink.create({ tenant: T, parent: parent._id, child: child._id, validFrom: longAgo, validTo: null, isOpen: true, primary: true, recordedAt: now });
}
const person = async (key: string, name: string, company: typeof coA, dept: typeof sales) => {
  const e = await M.DpmsEmployee.create({ tenant: T, sourceSystem: "hrms", sourceId: key, company: company._id, employeeCode: key.toUpperCase(), name, email: `${key}@e2e-test.com`, employmentStatus: "active", firstSeenAt: longAgo, lastSeenAt: now });
  await M.DpmsAssignment.create({ tenant: T, employee: e._id, company: company._id, department: dept._id, team: null, validFrom: longAgo, validTo: null, recordedAt: now });
  return e;
};
const ali = await person("ali", "Ali", coA, sales);
const bea = await person("bea", "Bea", coA, sales);
const cam = await person("cam", "Cam", coA, mkt);
const dan = await person("dan", "Dan", coB, ops);

const users: Record<string, { id: string; token: string; email: string }> = {};
const rootUser = async (key: string) => {
  const u = await AdminUser.create({ name: key, email: `${key}@root-test.com`, password: "e2e-only-not-a-password-1", role: "member", status: "active" });
  users[key] = { id: String(u._id), email: u.email, token: signAccessToken({ adminId: String(u._id), email: u.email, role: "member" } as never) };
  return users[key];
};
const role = async (key: string) => (await M.DpmsRole.findOne({ tenant: T, key }).lean())!;
const sec = await rootUser("sec");
await M.DpmsGrant.create({ tenant: T, principal: sec.id, principalEmail: sec.email, role: (await role("dpms_super_admin"))._id, roleKey: "dpms_super_admin", scopeType: "GROUP", scope: group._id, validFrom: longAgo, reason: "Bootstrap for the check", grantedByEmail: "bootstrap script" });
await authz.setAuthzMode("grants", "the check", "Switching on for the 04B check");
const accOf = async (u: { id: string; email: string }) => E.accessFor({ adminId: u.id, email: u.email, role: "member" }, "grants");
const grant = async (to: { id: string }, roleKey: string, scopeType: string, scope: { _id: unknown } | null) =>
  authz.createGrant(await accOf(sec), { principal: to.id, role: String((await role(roleKey))._id), scopeType, scope: scope ? String(scope._id) : null, reason: "Granted for the check" });
const customRole = async (name: string, permissions: string[], scopes: string[]) => (await authz.createRole(await accOf(sec), { name, permissions, scopes })) as { key: string };
const dsAdmin = await rootUser("dsadmin"); await grant(dsAdmin, "kpi_admin", "GROUP", group);
const mapper = await rootUser("mapper");   await grant(mapper, "hr_admin", "GROUP", group);
const steward = (await customRole("Data steward", ["datasource.view", "data.view", "data.approve", "mapping.manage", "datasource.sync"], ["GROUP"])).key;
const approver = await rootUser("approver"); await grant(approver, steward, "GROUP", group);
const keeperRole = (await customRole("Credential keeper", ["datasource.view", "datasource.credentials"], ["GROUP"])).key;
const keeper = await rootUser("keeper");   await grant(keeper, keeperRole, "GROUP", group);
const readerRole = (await customRole("Data reader", ["data.view", "datasource.view"], ["DEPARTMENT", "COMPANY", "GROUP"])).key;
const bReader = await rootUser("breader"); await grant(bReader, readerRole, "COMPANY", coB);
const acc = { ds: await accOf(dsAdmin), map: await accOf(mapper), ap: await accOf(approver), key: await accOf(keeper), b: await accOf(bReader) };

/* ── API, stand-in sources ────────────────────────────────────────────────── */

const app = express();
app.use(express.json({ limit: "8mb" }));
app.use("/api/v1/dpms", dpmsRoutes);
app.use(errorHandler);
const server: Server = createServer(app);
await new Promise<void>((r) => server.listen(API_PORT, "127.0.0.1", r));
type Res = { status: number; body: { data?: unknown; message?: string } | null };
const call = async (who: string, method: string, path: string, body?: unknown): Promise<Res> => {
  const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/dpms${path}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${users[who].token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
};
const data = <X>(r: Res) => r.body?.data as X;

type Raw = import("../services/dpms/data/adapters.js").RawRecord;
/** Stand-in HTTP sources: /<set>/records, /<set>/count, /<set>/health; plus the HRMS and Media ERP shapes. */
const sets: Record<string, Raw[]> = {};
const fx = { delayMs: 0, hits: 0, hrmsBadSig: 0 };
const HRMS_SECRET = "hrms-fixture-secret-0123456789";
const MEDIA_SECRET = "media-fixture-secret";
const hrmsRows: Record<string, Record<string, unknown>[]> = {};
const mediaRows: Record<string, unknown>[] = [];
const standinHandler = (port: number) => async (rq: import("node:http").IncomingMessage, rs: import("node:http").ServerResponse) => {
  fx.hits++;
  const u = new URL(rq.url ?? "/", `http://127.0.0.1:${port}`);
  const json = (code: number, b: unknown) => { rs.writeHead(code, { "Content-Type": "application/json" }); rs.end(JSON.stringify(b)); };
  if (fx.delayMs) await new Promise((r) => setTimeout(r, fx.delayMs));
  if (u.pathname === "/api/v1/integrations/directory/attendance-day") {
    // The HRMS's own signature check: method, path with query, timestamp, nonce, hash of the empty body.
    const canonical = ["GET", `${u.pathname}${u.search}`, String(rq.headers["x-delta-timestamp"]), String(rq.headers["x-delta-nonce"]), createHash("sha256").update("").digest("hex")].join("\n");
    const want = createHmac("sha256", HRMS_SECRET).update(canonical).digest("hex");
    if (rq.headers["x-delta-client"] !== "dpms-fixture" || rq.headers["x-delta-signature"] !== want) { fx.hrmsBadSig++; return json(401, { message: "bad signature" }); }
    const day = u.searchParams.get("day") ?? "";
    const emails = (u.searchParams.get("emails") ?? "").split(",").filter(Boolean);
    return json(200, { data: (hrmsRows[day] ?? []).filter((r) => emails.includes(String(r.email))) });
  }
  if (u.pathname.startsWith("/api/v1/service/marketing-data")) {
    if (rq.headers["x-portal-secret"] !== MEDIA_SECRET) return json(401, {});
    if (u.pathname.endsWith("/count")) return json(200, { count: mediaRows.length });
    const start = Number(u.searchParams.get("cursor") ?? 0), size = Number(u.searchParams.get("limit") ?? 50);
    return json(200, { rows: mediaRows.slice(start, start + size), nextCursor: start + size < mediaRows.length ? String(start + size) : null });
  }
  const [, set, what] = u.pathname.split("/");
  if (what === "health") return json(200, { ok: true });
  const since = u.searchParams.get("since");
  const all = (sets[set] ?? []).filter((r) => !since || Date.parse(r.sourceUpdatedAt ?? "0") > Date.parse(since));
  if (what === "count") return json(200, { count: all.length });
  if (what !== "records") return json(404, {});
  const cursor = Number(u.searchParams.get("cursor") ?? 0), size = Number(u.searchParams.get("pageSize") ?? 50);
  json(200, { records: all.slice(cursor, cursor + size), nextCursor: cursor + size < all.length ? String(cursor + size) : null });
};
const s1 = createServer(standinHandler(STANDIN_PORT)); await new Promise<void>((r) => s1.listen(STANDIN_PORT, "127.0.0.1", r));
const s2 = createServer(standinHandler(STANDIN2_PORT)); await new Promise<void>((r) => s2.listen(STANDIN2_PORT, "127.0.0.1", r));
const ST = `http://127.0.0.1:${STANDIN_PORT}`, ST2 = `http://127.0.0.1:${STANDIN2_PORT}`;

/* ── Helpers ──────────────────────────────────────────────────────────────── */

const reason = "Set up for the 04B check";
async function source(b: Record<string, unknown>, activate = true) {
  const s = await R.createSource(acc.ds, { reason, sync: { pageSize: 50, rateLimitPerMinute: 6000, maxRetries: 0, retryBaseMs: 1, lookbackMinutes: 0 }, authorizedScopeType: "GROUP", ...b }) as unknown as { _id: string; code: string };
  if (activate) await R.setSourceStatus(acc.ds, String(s._id), "active", "Ready for the check");
  return s;
}
async function metric(b: Record<string, unknown>) {
  const m = await R.createMetricDraft(acc.ds, { levels: ["EMPLOYEE", "DEPARTMENT", "COMPANY", "GROUP"], dataType: "INTEGER", unit: "count", aggregation: "SUM", validation: { maxDecimals: 0 }, ...b }) as unknown as { _id: string };
  await R.publishMetric(acc.ds, String(m._id), { effectiveFrom: "2026-01-01", reason: "Agreed for the check" });
}
const ident = (sourceSystem: string, externalId: string, employee: { _id: unknown }, more: Record<string, unknown> = {}) => MP.createIdentity(acc.map, { sourceSystem, externalId, employee: String(employee._id), reason: "Matched against HR records", ...more }, { verify: true });
const campaign = (sourceSystem: string, adAccountId: string, campaignId: string, owner: { _id: unknown }, ownerType = "DEPARTMENT") => MP.createCampaignOwner(acc.map, { sourceSystem, adAccountId, campaignId, ownerType, owner: String(owner._id), reason: "Owner agreed with Marketing" });
const U = (externalId: string): Raw["subject"] => ({ kind: "USER", externalId });
const rec = (id: string, metricCode: string, eventAt: string, subject: Raw["subject"], more: Partial<Raw> = {}): Raw => ({ sourceRecordId: id, metric: metricCode, eventAt, subject, sourceUpdatedAt: "2026-10-01T00:00:00Z", ...more });
const total = async (metricCode: string, more: Record<string, unknown> = {}) => (await Q.aggregate(null, { metric: metricCode, official: true, ...more })).groups[0]?.value ?? null;
const T0 = Date.now();
const timings: Record<string, number> = {};
const timed = async <X>(label: string, fn: () => Promise<X>) => { const t = Date.now(); const r = await fn(); timings[label] = Date.now() - t; return r; };

await metric({ code: "SALES_COUNT", name: "Sales", sourceSystem: "DEMO_CRM", sourceField: "sales.count", attribution: "EMPLOYEE" });
await ident("DEMO_CRM", "u-ali", ali);
await ident("DEMO_CRM", "u-bea", bea);
await ident("DEMO_CRM", "u-dan", dan);

/* ══════════════════════════════════════════════════════════════════════════ */

step("A1. No in-memory limit: database filtering, pagination and aggregation");
sets.big = Array.from({ length: 2600 }, (_, i) => rec(`S${i}`, "SALES_COUNT", `2026-03-${String(1 + (i % 28)).padStart(2, "0")}T10:00:00+04:00`, U(i % 3 === 2 ? "u-dan" : i % 2 ? "u-bea" : "u-ali"), { value: 1 + (i % 5) }));
const big = await source({ name: "Big demo", code: "BIG", adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "DEMO_CRM", config: { dataset: "http", baseUrl: `${ST}/big` } });
const bigB = await timed("collect 2,600 records", () => S.collect(acc.ds, String(big._id), { mode: "FULL" }));
eq("a 2,600-record collection is READY and committed", [bigB.readiness, bigB.counts.fetched, !!bigB.commitSeq], ["READY", 2600, true]);
const expected = sets.big.reduce((s, r) => s + Number(r.value), 0);
eq("the official total is exact over every row (more than the old 2,000-row limit)", await total("SALES_COUNT"), String(expected));
const off = await Q.officialObservations({ metric: "SALES_COUNT", from: "2026-01-01", to: "2026-12-31" });
eq("official rows for later tasks: all 2,600, no limit", off.length, 2600);
let seenIds = new Set<string>(), cursor: string | null = null, pages = 0, firstTotal = 0;
do {
  const p = await Q.listObservations(acc.ds, { metric: "SALES_COUNT", limit: 500, ...(cursor ? { cursor } : {}) }) as { items: { _id: unknown }[]; total: number | null; nextCursor: string | null };
  if (pages === 0) firstTotal = p.total ?? 0;
  for (const i of p.items) seenIds.add(String(i._id));
  cursor = p.nextCursor; pages++;
} while (cursor && pages < 20);
eq("cursor pagination walks every row once, 500 a page", [seenIds.size, pages, firstTotal], [2600, 6, 2600]);
const bReaderTotal = (await Q.aggregate(acc.b, { metric: "SALES_COUNT", official: true })).groups[0];
const danRows = sets.big.filter((r) => (r.subject as { externalId: string }).externalId === "u-dan");
eq("scope is a database filter: a Bangalore reader's total covers Bangalore's rows only", [bReaderTotal?.rows, bReaderTotal?.value], [danRows.length, String(danRows.reduce((s, r) => s + Number(r.value), 0))]);
const byCo = await Q.aggregate(null, { metric: "SALES_COUNT", groupBy: "company", official: true });
eq("grouped totals add up to the whole", byCo.groups.reduce((s, g) => s + Number(g.value), 0), expected);
seenIds = new Set();

step("A3. Atomic visibility: interrupted promotion, recovery, concurrent reads");
const beforeSeq = await C.visibleSeq();
const beforeTotal = await total("SALES_COUNT");
sets.big = sets.big.map((r, i) => (i < 300 ? { ...r, value: Number(r.value) + 10, sourceUpdatedAt: "2026-10-02T00:00:00Z" } : r));
C.simulateCrashAfterRows(150);
let crashErr = "";
const crashed = await status(() => S.collect(acc.ds, String(big._id), { mode: "FULL" }).catch((e) => { crashErr = String(e?.message ?? e); throw e; }));
check("…the failure is the simulated crash, reported to the caller", crashErr.includes("Simulated crash"), crashErr);
const half = await M.DpmsCollectionBatch.findOne({ source: big._id }).sort({ _id: -1 }).lean();
eq("a crash part-way through promotion leaves the batch committed but not yet materialised", [crashed, !!half?.commitSeq, half?.promotedAt ?? null], [500, true, null]);
eq("…and official readers still see exactly the previous data", [await C.visibleSeq(), await total("SALES_COUNT")], [beforeSeq, beforeTotal]);
check("…the half-written rows are invisible (above the watermark)", (await M.DpmsObservation.countDocuments({ batch: half!._id, commitSeq: half!.commitSeq })) > 0 && (await M.DpmsObservation.countDocuments({ batch: half!._id, ...C.visibleAt(await C.visibleSeq()) })) === 0);
await timed("recover an interrupted commit", () => C.recoverCommits());
eq("recovery finishes the commit: everything becomes visible at once", [await C.visibleSeq(), await total("SALES_COUNT")], [beforeSeq + 1, String(expected + 3000)]);
eq("recovery is idempotent", [await C.recoverCommits(), await total("SALES_COUNT")], [0, String(expected + 3000)]);
// Concurrent readers during a commit: every read is either the whole old state or the whole new state.
sets.big = sets.big.map((r, i) => (i < 2000 ? { ...r, value: Number(r.value) + 1, sourceUpdatedAt: "2026-10-03T00:00:00Z" } : r));
const oldT = await total("SALES_COUNT"), newT = String(expected + 3000 + 2000);
const reads: string[] = [];
let committing = true;
const reader = (async () => { while (committing) reads.push(String(await total("SALES_COUNT"))); })();
await S.collect(acc.ds, String(big._id), { mode: "FULL" });
committing = false; await reader;
reads.push(String(await total("SALES_COUNT")));
check(`concurrent official reads during a 2,000-row commit see the old or the new total, never a mix (${reads.length} reads)`, reads.every((r) => r === oldT || r === newT) && reads.at(-1) === newT, JSON.stringify([...new Set(reads)]));
// Two commits racing for sequence numbers: the watermark never passes a number whose batch isn't stamped.
const st = await M.DpmsCommitState.findOne({ tenant: T }).lean();
eq("claims are pruned once visible", st?.claims?.length ?? 0, 0);

step("A6. Snapshot contract: a sequence reads the same rows forever");
const snapSeq = await C.visibleSeq();
const snapTotal = await total("SALES_COUNT");
sets.big = sets.big.map((r, i) => (i < 10 ? { ...r, value: 99, sourceUpdatedAt: "2026-10-04T00:00:00Z" } : r));
await S.collect(acc.ds, String(big._id), { mode: "INCREMENTAL" });
check("a later correction changes the current total", (await total("SALES_COUNT")) !== snapTotal);
eq("…but reading at the earlier sequence gives the earlier total, exactly", await total("SALES_COUNT", { asOfSeq: snapSeq }), snapTotal);
const snap = await Q.snapshot();
check("the snapshot reference names the sequence and when it was taken", typeof snap.visibleSeq === "number" && snap.visibleSeq > snapSeq && snap.pendingCommits === 0);

step("A2. Withdrawals: tombstones and authoritative full snapshots");
sets.w = [rec("W1", "SALES_COUNT", "2026-04-01T10:00:00+04:00", U("u-ali"), { value: 5 }), rec("W2", "SALES_COUNT", "2026-04-02T10:00:00+04:00", U("u-ali"), { value: 7 }), rec("W3", "SALES_COUNT", "2026-04-03T10:00:00+04:00", U("u-ali"), { value: 11 })];
const wsrc = await source({ name: "Withdrawals", code: "WD", adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "DEMO_CRM", config: { dataset: "http", baseUrl: `${ST}/w` } });
await S.collect(acc.ds, String(wsrc._id), { mode: "FULL" });
const wTotal = async () => (await Q.aggregate(null, { metric: "SALES_COUNT", official: true, source: String(wsrc._id) })).groups[0]?.value ?? null;
eq("three records count", await wTotal(), "23");
sets.w.push({ ...rec("W2", "SALES_COUNT", "2026-04-02T10:00:00+04:00", U("u-ali")), status: "deleted", sourceUpdatedAt: "2026-10-05T00:00:00Z" });
sets.w = sets.w.filter((r, i) => !(r.sourceRecordId === "W2" && i === 1));
const tomb = await S.collect(acc.ds, String(wsrc._id), { mode: "INCREMENTAL" });
eq("a tombstone withdraws the record as a new revision", [tomb.counts.withdrawn, await wTotal()], [1, "16"]);
const w2 = await M.DpmsObservation.find({ sourceRecordId: "W2", source: wsrc._id }).sort({ revision: 1 }).lean();
eq("…the old revision is kept, superseded; the new one says WITHDRAWN", w2.map((o) => [o.revision, o.quality, o.supersededAtSeq != null]), [[1, "VALID", true], [2, "WITHDRAWN", false]]);
// A FULL collection that fails part-way never withdraws anything.
sets.w = sets.w.filter((r) => r.sourceRecordId !== "W3" && r.sourceRecordId !== "W2");
const partialSeq = await C.visibleSeq();
fx.delayMs = 0;
const origFetch = A.demoAdapter.fetchPage!;
A.demoAdapter.fetchPage = async () => { throw Object.assign(new Error("source down"), { statusCode: 502 }); };
const failedFull = await S.collect(acc.ds, String(wsrc._id), { mode: "FULL" });
A.demoAdapter.fetchPage = origFetch;
eq("an incomplete FULL collection is never read as deletion", [failedFull.status, failedFull.counts.withdrawn, await wTotal(), await C.visibleSeq()], ["FAILED", 0, "16", partialSeq]);
const fullOk = await S.collect(acc.ds, String(wsrc._id), { mode: "FULL" });
eq("a complete, reconciled FULL snapshot withdraws what the source no longer has (W3)", [fullOk.readiness, fullOk.counts.withdrawn, await wTotal()], ["READY", 1, "5"]);
const incWithout = await S.collect(acc.ds, String(wsrc._id), { mode: "INCREMENTAL" });
eq("an incremental collection never withdraws by absence", incWithout.counts.withdrawn, 0);

step("A4. Cursor: no loss from unresolved, rejected or interrupted batches; replay");
sets.c = [rec("C1", "SALES_COUNT", "2026-05-01T10:00:00+04:00", U("u-ali"), { value: 1, sourceUpdatedAt: "2026-10-01T00:00:00Z" })];
const csrc = await source({ name: "Cursor", code: "CUR", adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "DEMO_CRM", config: { dataset: "http", baseUrl: `${ST}/c` } });
await S.collect(acc.ds, String(csrc._id), { mode: "INCREMENTAL" });
const cur = async () => (await M.DpmsDataSource.findById(csrc._id).lean())!.cursor.since?.toISOString() ?? null;
eq("a READY batch moves the cursor to what it committed", await cur(), "2026-10-01T00:00:00.000Z");
sets.c.push(rec("C2", "SALES_COUNT", "2026-05-02T10:00:00+04:00", U("u-unknown"), { value: 2, sourceUpdatedAt: "2026-10-02T00:00:00Z" }));
const unresolved = await S.collect(acc.ds, String(csrc._id), { mode: "INCREMENTAL" });
eq("a batch with unresolved exceptions doesn't move it", [unresolved.readiness, await cur()], ["NOT_READY", "2026-10-01T00:00:00.000Z"]);
await S.rejectBatch(acc.ap, String(unresolved._id), "The CRM user isn't known yet; collect again later");
eq("a rejected batch doesn't move it either", await cur(), "2026-10-01T00:00:00.000Z");
eq("…and rejecting it closes its open exceptions with the reason (nothing left to decide)", [await M.DpmsDataException.countDocuments({ batch: unresolved._id, status: "OPEN" }), /rejected/i.test((await M.DpmsDataException.findOne({ batch: unresolved._id }).lean())?.resolution ?? "")], [0, true]);
await ident("DEMO_CRM", "u-unknown", bea);
const again = await S.collect(acc.ds, String(csrc._id), { mode: "INCREMENTAL" });
eq("…so the next collection reads C2 again, and this time it counts", [again.counts.fetched, again.readiness, await cur()], [1, "READY", "2026-10-02T00:00:00.000Z"]);
// Interrupted: a worker that dies mid-collection never advanced anything.
await M.DpmsCollectionBatch.create({ tenant: T, source: csrc._id, sourceCode: "SRC-CUR", batchId: "B-DEAD-1", sourceVersion: 1, mode: "INCREMENTAL", trigger: "SCHEDULE", status: "RUNNING", readiness: "NOT_READY", startedAt: new Date(Date.now() - 3_600_000), heartbeatAt: new Date(Date.now() - 3_600_000), lockToken: "dead-worker", cursorCandidate: new Date("2026-12-01T00:00:00Z") });
await S.recoverCollections();
eq("an interrupted collection is closed by recovery; the cursor stays", [(await M.DpmsCollectionBatch.findOne({ batchId: "B-DEAD-1" }).lean())?.status, await cur()], ["FAILED", "2026-10-02T00:00:00.000Z"]);
sets.c.push(rec("C0", "SALES_COUNT", "2026-04-30T10:00:00+04:00", U("u-ali"), { value: 4, sourceUpdatedAt: "2026-09-15T00:00:00Z" }));
const replay = await S.collect(acc.ds, String(csrc._id), { mode: "REPLAY", from: "2026-09-01" });
eq("REPLAY from a date re-reads from there (C0 arrived late, before the cursor) and is safe to repeat", [replay.readiness, replay.counts.fetched, replay.counts.staged, replay.counts.unchanged], ["READY", 3, 1, 2]);

step("A5. Readiness is not coverage; ignoring is not completeness");
sets.cv = [rec("V1", "SALES_COUNT", "2026-06-01T10:00:00+04:00", U("u-ali"), { value: 3 }), rec("V2", "SALES_COUNT", "2026-06-01T10:00:00+04:00", U("u-nobody"), { value: 4 })];
const cvsrc = await source({ name: "Coverage", code: "COV", adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "DEMO_CRM", config: { dataset: "http", baseUrl: `${ST}/cv` } });
const cvb = await S.collect(acc.ds, String(cvsrc._id), { mode: "FULL" });
for (const x of await M.DpmsDataException.find({ batch: cvb._id, status: "OPEN" }).lean()) await S.ignoreException(acc.ap, String(x._id), "Not a person we track");
const cvr = (await M.DpmsCollectionBatch.findById(cvb._id).lean())!;
const cvc = cvr.metricCoverage.find((c) => c.metric === "SALES_COUNT")!;
eq("ignoring the exception makes the batch READY, but SALES_COUNT coverage stays INCOMPLETE", [cvr.readiness, cvc.status, cvc.received, cvc.placed, cvc.excluded], ["READY", "INCOMPLETE", 2, 1, 1]);
const cvTotal = async () => (await Q.aggregate(null, { metric: "SALES_COUNT", official: true, source: String(cvsrc._id) })).groups[0]?.value ?? null;
eq("…so none of the batch's SALES_COUNT values is official", await cvTotal(), null);
eq("the batch's starter can't accept the gap", await status(() => S.acceptCoverage(acc.ds, String(cvb._id), "SALES_COUNT", "Looks fine to me")), 403);
await S.acceptCoverage(acc.ap, String(cvb._id), "SALES_COUNT", "Checked: V2 is a test user, excluded on purpose");
eq("once an approver accepts it, with a reason, the values count", await cvTotal(), "3");
const covView = await Q.coverage(acc.ds) as unknown as { sources: { code: string }[] } | unknown[];
check("the coverage view lists sources with their excluded counts", JSON.stringify(covView).includes("SRC-COV"));

step("A7. Leases: heartbeat, fencing, long collections");
process.env.DPMS_HEARTBEAT_MS = "100";
process.env.DPMS_LOCK_STALE_MS = "700";
sets.slow = Array.from({ length: 30 }, (_, i) => rec(`L${i}`, "SALES_COUNT", "2026-07-01T10:00:00+04:00", U("u-ali"), { value: 1 }));
const slow = await source({ name: "Slow", code: "SLOW", adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "DEMO_CRM", config: { dataset: "http", baseUrl: `${ST}/slow` }, sync: { pageSize: 3, rateLimitPerMinute: 6000, maxRetries: 0, retryBaseMs: 1, lookbackMinutes: 0 } });
fx.delayMs = 250;
const t7 = Date.now();
const longRun = S.collect(acc.ds, String(slow._id), { mode: "FULL" });
await new Promise((r) => setTimeout(r, 1500));
const second = await status(() => S.collect(acc.ds, String(slow._id), { mode: "FULL" }));
const longDone = await longRun;
fx.delayMs = 0;
const ran = Date.now() - t7;
eq(`a living collection running longer than the stale limit keeps its lock (${ran} ms vs 700 ms stale; scaled-down 15 min)`, [second, longDone.status, longDone.readiness], [409, "COMPLETE", "READY"]);
await M.DpmsCollectionBatch.create({ tenant: T, source: slow._id, sourceCode: "SRC-SLOW", batchId: "B-DEAD-2", sourceVersion: 1, mode: "FULL", trigger: "SCHEDULE", status: "RUNNING", readiness: "NOT_READY", startedAt: new Date(Date.now() - 60_000), heartbeatAt: new Date(Date.now() - 60_000), lockToken: "old-worker-token" });
const takeover = await S.collect(acc.ds, String(slow._id), { mode: "FULL" });
const dead = (await M.DpmsCollectionBatch.findOne({ batchId: "B-DEAD-2" }).lean())!;
eq("a collection whose heartbeat stopped is taken over", [takeover.readiness, dead.status, dead.readiness], ["READY", "FAILED", "REJECTED"]);
const fenced = await M.DpmsCollectionBatch.updateOne({ _id: dead._id, lockToken: "old-worker-token" }, { $inc: { "counts.staged": 1 } });
eq("…and the old worker is fenced: its token no longer matches, its writes change nothing", fenced.modifiedCount, 0);
process.env.DPMS_HEARTBEAT_MS = ""; process.env.DPMS_LOCK_STALE_MS = "";

step("A8. Credentials bound to source, destination and adapter contract");
process.env.DPMS_CRED_BOUND = "fixture-token-bound";
sets.cred = [rec("K1", "SALES_COUNT", "2026-07-02T10:00:00+04:00", U("u-ali"), { value: 1 })];
const ksrc = await source({ name: "Credentialed", code: "CRED", adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "DEMO_CRM", config: { dataset: "http", baseUrl: `${ST}/cred` } });
const bound = await R.setCredentialRef(acc.key, String(ksrc._id), { credentialRef: "DPMS_CRED_BOUND", reason: "Read-only key for the fixture" });
eq("binding records the adapter contract and the destination", [bound.binding.status, bound.binding.adapterKey, bound.binding.contractVersion, bound.binding.origins], ["BOUND", "demo-sales-crm", 1, [ST]]);
eq("a bound credential is used", (await S.collect(acc.ds, String(ksrc._id), { mode: "FULL" })).readiness, "READY");
const k1 = (await M.DpmsDataSource.findById(ksrc._id).lean())!;
await R.updateSource(acc.ds, String(ksrc._id), { config: { dataset: "http", baseUrl: `${ST2}/cred` }, expectedRevision: k1.revision, reason: "Point at the other server" });
eq("changing where the settings point requires rebinding", (await M.DpmsDataSource.findById(ksrc._id).lean())!.credentialBinding.status, "REBIND_REQUIRED");
const hitsBefore = fx.hits;
eq("…and until then the credential is not sent anywhere", [await status(() => S.collect(acc.ds, String(ksrc._id), { mode: "FULL" })), fx.hits - hitsBefore], [409, 0]);
const other = await source({ name: "Other", code: "OTHER", adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "DEMO_CRM", config: { dataset: "http", baseUrl: `${ST2}/cred` } });
eq("one credential, one source", await status(() => R.setCredentialRef(acc.key, String(other._id), { credentialRef: "DPMS_CRED_BOUND", reason: "Reuse it" })), 409);
await R.setCredentialRef(acc.key, String(ksrc._id), { credentialRef: "DPMS_CRED_BOUND", reason: "Rebound to the new server after checking it" });
sets.cred[0].sourceUpdatedAt = "2026-10-09T00:00:00Z";
eq("rebinding by the credentials holder restores collection", (await S.collect(acc.ds, String(ksrc._id), { mode: "FULL" })).status, "COMPLETE");
eq("managing a source isn't binding its credential", await status(() => R.setCredentialRef(acc.ds, String(ksrc._id), { credentialRef: "DPMS_CRED_BOUND", reason: "I'll do it" })), 403);

step("A9. Cross-source business events and source-of-truth precedence");
await metric({ code: "PAYMENTS", name: "Payments received", sourceSystem: "PAYMENTS", sourceField: "payment.count", attribution: "EMPLOYEE", sourcePrecedence: ["SRC-PAY-FIN", "SRC-PAY-CRM"] });
await ident("PAYMENTS", "u-ali", ali);
const pk = (n: string) => A.businessKey("payment", n);
sets.pcrm = [rec("crm-1", "PAYMENTS", "2026-08-01T10:00:00+04:00", U("u-ali"), { value: 1, businessKey: pk("INV-1") }), rec("crm-2", "PAYMENTS", "2026-08-02T10:00:00+04:00", U("u-ali"), { value: 1, businessKey: pk("INV-2") })];
sets.pfin = [rec("fin-9", "PAYMENTS", "2026-08-01T10:00:00+04:00", U("u-ali"), { value: 1, businessKey: pk("INV-1") })];
const pcrm = await source({ name: "Payments CRM", code: "PAY-CRM", adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "PAYMENTS", config: { dataset: "http", baseUrl: `${ST}/pcrm` } });
const pfin = await source({ name: "Payments Finance", code: "PAY-FIN", adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "PAYMENTS", config: { dataset: "http", baseUrl: `${ST}/pfin` } });
await S.collect(acc.ds, String(pcrm._id), { mode: "FULL" });
await S.collect(acc.ds, String(pfin._id), { mode: "FULL" });
const pay = await Q.aggregate(null, { metric: "PAYMENTS", official: true, groupBy: "source" });
eq("the same payment in two systems counts once, from the source of truth (Finance)", pay.groups.map((g) => [g.key, g.value]), [["SRC-PAY-CRM", "1"], ["SRC-PAY-FIN", "1"]]);
eq("…the total is 2 payments, not 3, and the duplicate removed is reported", [(await Q.aggregate(null, { metric: "PAYMENTS", official: true })).groups[0].value, pay.groups.reduce((s, g) => s + g.copiesRemoved, 0)], ["2", 1]);
const crm1 = await M.DpmsObservation.findOne({ sourceRecordId: "crm-1" }).lean();
const lin = await Q.lineage(acc.ds, String(crm1!._id)) as { observation: { official: boolean; shadowedBy: string | null } };
eq("lineage says why the CRM copy isn't official", [lin.observation.official, lin.observation.shadowedBy], [false, "SRC-PAY-FIN"]);

step("A10. Mappings: concurrent creation, overlapping dates, historical corrections");
const racers = await Promise.allSettled([ali, bea, cam, dan, ali, bea].map((e) => ident("DEMO_CRM", "u-race", e)));
eq("six people mapping the same id at once: exactly one wins", racers.filter((r) => r.status === "fulfilled").length, 1);
const ov1 = await status(() => ident("DEMO_CRM", "u-ovl", ali, { validFrom: "2026-01-01", validTo: "2026-06-01" }));
const ov2 = await status(() => ident("DEMO_CRM", "u-ovl", bea, { validFrom: "2026-05-01" }));
const ov3 = await status(() => ident("DEMO_CRM", "u-ovl", bea, { validFrom: "2026-06-01" }));
eq("overlapping dates are refused; adjoining ones are fine", [ov1, ov2, ov3], [200, 409, 200]);
// Historical correction: u-hist was mapped to Ali for March, but it was Bea.
const wrong = await ident("DEMO_CRM", "u-hist", ali) as unknown as { _id: string };
sets.h = [rec("H1", "SALES_COUNT", "2026-03-10T10:00:00+04:00", U("u-hist"), { value: 6 }), rec("H2", "SALES_COUNT", "2026-03-11T10:00:00+04:00", U("u-hist"), { value: 4 })];
const hsrc = await source({ name: "History", code: "HIST", adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "DEMO_CRM", config: { dataset: "http", baseUrl: `${ST}/h` } });
await S.collect(acc.ds, String(hsrc._id), { mode: "FULL" });
const preSeq = await C.visibleSeq();
const byEmp = async (seq?: number) => Object.fromEntries((await Q.aggregate(null, { metric: "SALES_COUNT", official: true, source: String(hsrc._id), groupBy: "entity", asOfSeq: seq })).groups.map((g) => [g.key, g.value]));
eq("before the correction, March is Ali's", await byEmp(), { [String(ali._id)]: "10" });
await MP.closeMapping(acc.map, "identity", String(wrong._id), { reason: "Wrong person: it was Bea all along" });
await ident("DEMO_CRM", "u-hist", bea);
const re = await S.reattribute(acc.ds, String(hsrc._id), { from: "2026-03-01", to: "2026-03-31", reason: "Identity corrected: u-hist is Bea" });
eq("re-attribution places the values with the corrected mapping, as new revisions", [re.readiness, re.counts.corrected, await byEmp()], ["READY", 2, { [String(bea._id)]: "10" }]);
eq("…and the earlier snapshot still says Ali (A6)", await byEmp(preSeq), { [String(ali._id)]: "10" });

step("Currencies: unverified currencies are quarantined");
await metric({ code: "SPEND_X", name: "Spend", sourceSystem: "DEMO_CRM", sourceField: "spend", dataType: "MONEY", unit: "money", attribution: "EMPLOYEE", validation: { maxDecimals: 2 } });
await R.addCurrency(acc.ds, { code: "EUR", name: "Euro", exponent: 2, reason: "Agency invoices in euros" });
sets.eur = [rec("E1", "SPEND_X", "2026-08-10T10:00:00+04:00", U("u-ali"), { value: "100.00", currency: "EUR" })];
const eursrc = await source({ name: "Euro spend", code: "EUR", adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "DEMO_CRM", config: { dataset: "http", baseUrl: `${ST}/eur` } });
await S.collect(acc.ds, String(eursrc._id), { mode: "FULL" });
eq("an amount in a currency nobody verified yet is set aside", (await M.DpmsDataException.findOne({ sourceRecordId: "E1" }).lean())?.kind, "UNKNOWN_CURRENCY");
eq("whoever added the currency can't verify it", await status(() => R.verifyCurrency(acc.ds, "EUR", "Checked ISO 4217")), 403);

step("Files: CSV column mapping, Excel, preview without storing");
await metric({ code: "CALLS", name: "Calls", sourceSystem: "FILES", sourceField: "calls", attribution: "EMPLOYEE" });
await ident("FILES", "e-ali", ali);
const xsrc = await source({ name: "Excel calls", code: "XLS", adapterKey: "excel-file", connectionType: "FILE_IMPORT", sourceSystem: "FILES", config: { columnMap: "record_id=Ref; subject_id=Agent; date=Day" } });
function xlsx(rows: (string | number | { f: string })[][]): string {
  const col = (i: number) => String.fromCharCode(65 + i);
  const cells = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => typeof v === "object" ? `<c r="${col(ci)}${ri + 1}"><f>${v.f}</f><v>2</v></c>` : typeof v === "number" ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="inlineStr"><is><t>${v}</t></is></c>`).join("")}</row>`).join("");
  const files: [string, string][] = [
    ["[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`],
    ["xl/workbook.xml", `<workbook xmlns:r="r"><sheets><sheet name="Calls" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`],
    ["xl/worksheets/sheet1.xml", `<worksheet><sheetData>${cells}</sheetData></worksheet>`],
  ];
  const parts: Buffer[] = [], central: Buffer[] = [];
  let off = 0;
  for (const [name, body] of files) {
    const raw = Buffer.from(body), comp = deflateRawSync(raw), n = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(raw.length, 24); cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(off, 42);
    parts.push(local, n, comp); central.push(cd, n); off += 30 + n.length + comp.length;
  }
  const cdBuf = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cdBuf, end]).toString("base64");
}
const book = xlsx([["Ref", "metric", "Day", "subject_type", "Agent", "value"], ["X1", "CALLS", 46113, "USER", "e-ali", 12], ["X2", "CALLS", "2026-04-02", "USER", "e-ali", { f: "1+1" }]]);
const obsBefore = await M.DpmsObservation.countDocuments({});
const prev = await S.previewSource(acc.ds, String(xsrc._id), { xlsxBase64: book }) as { records: { sourceRecordId: string; eventAt: string; outcome: { quality?: string; problem?: string } }[] };
eq("a preview shows what each row would become, with the column mapping and Excel dates", prev.records.map((r) => [r.sourceRecordId, r.eventAt, r.outcome.quality ?? null]), [["X1", "2026-04-01", "VALID"], ["X2", "2026-04-02", "INVALID"]]);
eq("…and stores nothing", [await M.DpmsObservation.countDocuments({}) - obsBefore, await M.DpmsCollectionBatch.countDocuments({ source: xsrc._id })], [0, 0]);
const xb = await S.importExcel(acc.ds, String(xsrc._id), { fileName: "calls.xlsx", xlsxBase64: book });
type Cov = { source: { code: string }; metrics: { metric: string; eligibility: string; waiting: number; rejected: number }[] }[];
const covOf = async (code: string) => ((await Q.coverage(acc.ds)) as unknown as Cov).find((c) => c.source.code === code)?.metrics[0];
eq("coverage: a metric whose only batch hasn't counted is not eligible (nothing is 'accepted' by default)", [(await covOf("SRC-XLS"))?.eligibility, (await covOf("SRC-XLS"))?.waiting], ["NOT_ELIGIBLE: nothing has counted yet", 1]);
eq("coverage: a rejected batch is reported apart and never counts", [(await covOf("SRC-CUR"))?.rejected, (await covOf("SRC-CUR"))?.eligibility], [1, "ELIGIBLE"]);
const xErr = await M.DpmsDataException.findOne({ sourceRecordId: "X2" }).lean();
eq("a formula is never evaluated: its cell is set aside as an invalid value", [xb.readiness, xErr?.kind, /=1\+1/.test(xErr?.message ?? "")], ["NOT_READY", "INVALID_VALUE", true]);
await S.ignoreException(acc.ap, String(xErr!._id), "The formula row is dropped; the sheet will be re-sent");
eq("…once decided, the workbook waits for a second person", (await M.DpmsCollectionBatch.findById(xb._id).lean())!.readiness, "AWAITING_VERIFICATION");
eq("the importer can't verify their own upload", await status(() => S.verifyBatch(acc.ds, String(xb._id), "Looks right")), 403);
await S.verifyBatch(acc.ap, String(xb._id), "Checked against the call log");
eq("a second person verifies it, and it commits", [(await M.DpmsCollectionBatch.findById(xb._id).lean())!.readiness, await M.DpmsObservation.countDocuments({ sourceRecordId: "X1", ...C.visibleAt(await C.visibleSeq()) })], ["READY", 1]);
eq("a bad column mapping is refused in the settings", await status(() => source({ name: "Bad map", code: "BADMAP", adapterKey: "csv-file", connectionType: "FILE_IMPORT", sourceSystem: "FILES", config: { columnMap: "nonsense=Ref" } }, false)), 422);

step("Manual observations with independent verification");
const msrc = await source({ name: "Manual spend", code: "MSPEND", adapterKey: "manual-entry", connectionType: "MANUAL", sourceSystem: "FILES" });
const mb = await S.enterManual(acc.ds, String(msrc._id), { records: [{ sourceRecordId: "M1", metric: "CALLS", eventAt: "2026-04-03", subject: { kind: "USER", externalId: "e-ali" }, value: 5, evidence: "Call sheet photo #12" }] });
eq("hand-entered figures wait for verification and count for nothing until then", [mb.readiness, await M.DpmsObservation.countDocuments({ sourceRecordId: "M1", ...C.visibleAt(await C.visibleSeq()) })], ["AWAITING_VERIFICATION", 0]);
await S.verifyBatch(acc.ap, String(mb._id), "Checked against the photo");
eq("…verified by another person, they count", await M.DpmsObservation.countDocuments({ sourceRecordId: "M1", ...C.visibleAt(await C.visibleSeq()) }), 1);

step("HRMS attendance (fixture HRMS with HMAC signing)");
process.env.DPMS_CRED_HRMS_FIXTURE = HRMS_SECRET;
await metric({ code: "ATTENDANCE_DAYS", name: "Attendance days", sourceSystem: "HRMS", sourceField: "attendance-day", dataType: "DECIMAL", unit: "days", attribution: "EMPLOYEE", validation: { maxDecimals: 1, max: "1" } });
await metric({ code: "WORKED_MINUTES", name: "Worked minutes", sourceSystem: "HRMS", sourceField: "attendance.workedMinutes", unit: "minutes", attribution: "EMPLOYEE" });
await metric({ code: "LATE_MINUTES", name: "Late minutes", sourceSystem: "HRMS", sourceField: "attendance.lateMinutes", unit: "minutes", attribution: "EMPLOYEE" });
for (const e of [ali, bea, cam, dan]) await ident("HRMS", `${e.sourceId}@e2e-test.com`, e);
const sched = { timeZone: "Asia/Dubai", loginTime: "09:00", logoutTime: "18:00", workDays: [1, 2, 3, 4, 5, 6], halfDays: [], mode: "fixed", requiredHours: null, assigned: true };
hrmsRows["2026-09-07"] = [
  { email: "ali@e2e-test.com", name: "Ali", schedule: sched, workDay: true, attendance: { status: "present", workedMinutes: 540, lateMinutes: 0, sessions: [] }, leave: null, wfh: false, now: null },
  { email: "bea@e2e-test.com", name: "Bea", schedule: sched, workDay: true, attendance: null, leave: null, wfh: false, now: null },
  { email: "cam@e2e-test.com", name: "Cam", schedule: sched, workDay: true, attendance: null, leave: { type: "annual", halfDay: false }, wfh: false, now: null },
  { email: "dan@e2e-test.com", name: "Dan", schedule: sched, workDay: true, attendance: { status: "absent", workedMinutes: 0, lateMinutes: 0, sessions: [] }, leave: null, wfh: false, now: null },
];
hrmsRows["2026-09-08"] = [{ email: "ali@e2e-test.com", name: "Ali", schedule: sched, workDay: true, attendance: { status: "holiday", workedMinutes: 0, lateMinutes: 0, sessions: [] }, leave: null, wfh: false, now: null }];
const hr = await source({ name: "HRMS attendance (fixture)", code: "HRMS-ATT", adapterKey: "hrms-attendance", connectionType: "INTERNAL_API", sourceSystem: "HRMS", config: { baseUrl: ST, clientId: "dpms-fixture" } });
await R.setCredentialRef(acc.key, String(hr._id), { credentialRef: "DPMS_CRED_HRMS_FIXTURE", reason: "Fixture HRMS client" });
const hb = await S.collect(acc.ds, String(hr._id), { mode: "BACKFILL", from: "2026-09-07", to: "2026-09-09" });
const att = async (email: string, d: string) => (await M.DpmsObservation.findOne({ metric: "ATTENDANCE_DAYS", "subject.subject.externalId": email, day: d }).sort({ revision: -1 }).lean());
eq("signed requests are accepted by the HRMS fixture", [fx.hrmsBadSig, hb.status], [0, "COMPLETE"]);
eq("present counts 1 day, with worked minutes", [(await att("ali@e2e-test.com", "2026-09-07"))?.value, (await M.DpmsObservation.findOne({ metric: "WORKED_MINUTES", day: "2026-09-07" }).lean())?.value], ["1", "540"]);
eq("no record on a work day is MISSING — never derived as absent", (await att("bea@e2e-test.com", "2026-09-07"))?.quality, "MISSING");
eq("approved leave doesn't apply", (await att("cam@e2e-test.com", "2026-09-07"))?.quality, "NOT_APPLICABLE");
eq("an HRMS 'absent' is kept but INCOMPLETE (HRMS exposes no holidays to confirm it)", (await att("dan@e2e-test.com", "2026-09-07"))?.quality, "INCOMPLETE");
eq("a holiday doesn't apply", (await att("ali@e2e-test.com", "2026-09-08"))?.quality, "NOT_APPLICABLE");
process.env.DPMS_CRED_HRMS_FIXTURE = "a-wrong-secret";
const badSig = await S.collect(acc.ds, String(hr._id), { mode: "BACKFILL", from: "2026-09-07", to: "2026-09-08" });
eq("a wrong secret is refused by the HRMS; the batch fails and counts nothing", [badSig.status, fx.hrmsBadSig > 0], ["FAILED", true]);
process.env.DPMS_CRED_HRMS_FIXTURE = HRMS_SECRET;

step("Marketing: lead traffic, CRMs, spend, ownership, qualification");
for (const [code, name, dt, unitName, sys] of [
  ["AD_LEADS_RECEIVED", "Ad leads received", "INTEGER", "count", "MARKETING"], ["AD_LEADS_UNIQUE", "Unique ad leads", "INTEGER", "count", "MARKETING"],
  ["AD_LEADS_INVALID", "Invalid ad leads", "INTEGER", "count", "MARKETING"], ["AD_LEADS_DUPLICATE", "Duplicate ad leads", "INTEGER", "count", "MARKETING"],
  ["LEADS_QUALIFIED", "Qualified leads", "INTEGER", "count", "MARKETING"], ["LEADS_PENDING", "Leads pending qualification", "INTEGER", "count", "MARKETING"],
  ["LEADS_UNQUALIFIED", "Unqualified leads", "INTEGER", "count", "MARKETING"], ["LEADS_DUPLICATE", "Duplicate leads (CRM)", "INTEGER", "count", "MARKETING"],
  ["AD_SPEND_DELIVERED", "Delivered ad spend", "MONEY", "money", "MARKETING"], ["AD_SPEND_MANUAL", "Manual verified ad spend", "MONEY", "money", "MARKETING"],
  ["FINANCE_AD_PAYMENTS", "Finance advertising payments", "MONEY", "money", "MARKETING"],
] as const) await metric({ code, name, sourceSystem: sys, sourceField: code.toLowerCase(), dataType: dt, unit: unitName, attribution: "CAMPAIGN", ...(dt === "MONEY" ? { validation: { maxDecimals: 2 } } : {}) });
await campaign("MARKETING", "facebook", "summer sale", mkt);
await campaign("MARKETING", "instagram", "reels", cam, "EMPLOYEE");
await campaign("MARKETING", "google", "search brand", mkt);
// Root lead traffic (Root's own database, read-only).
const tl = mongoose.connection.db!.collection("trafficleads");
const lead = (i: number, more: Record<string, unknown>) => ({ sheet: "uk-meta", sourceKey: `meta:${i}`, segment: "uk", source: "facebook", platform: "facebook", campaign: "Summer Sale", isOrganic: false, createdTime: new Date("2026-09-01T08:00:00Z"), receivedAt: new Date("2026-09-01T08:00:00Z"), phone9: `5000000${String(i).padStart(2, "0")}`, destination: "delta", reason: "split", status: "sent", updatedAt: new Date("2026-09-01T09:00:00Z"), createdAt: new Date("2026-09-01T08:00:00Z"), name: "SECRET NAME", ...more });
await tl.insertMany([
  lead(1, {}), lead(2, { destination: "draw" }), lead(3, { destination: "remote" }), lead(4, { phone9: "500000001", destination: "draw" }),
  lead(5, { status: "invalid", reason: "invalid" }), lead(6, { status: "duplicate" }), lead(7, { destination: "bangalore" }),
  lead(8, { sheet: "cold-db-upload" }), lead(9, { isOrganic: true }), lead(10, { platform: "instagram", campaign: "Reels" }),
]);
const traffic = await source({ name: "Root lead traffic", code: "MKT-TRAFFIC", adapterKey: "root-lead-traffic", connectionType: "READONLY_DB", sourceSystem: "MARKETING", config: { database: "root", includeDestinations: "delta,draw,remote", excludeSheets: "cold-db-upload" } });
eq("Bangalore can't be put in the Marketing scope", await status(() => source({ name: "With BLR", code: "MKT-BLR", adapterKey: "root-lead-traffic", connectionType: "READONLY_DB", sourceSystem: "MARKETING", config: { database: "root", includeDestinations: "delta,bangalore" } }, false)), 422);
const tb = await S.collect(acc.ds, String(traffic._id), { mode: "FULL" });
eq("traffic: Bangalore, the cold-database sheet and organic leads are out of scope (7 of 10 read)", [tb.readiness, tb.counts.fetched / 4], ["READY", 7]);
check("…and the adapter never reads personal fields it didn't declare", (await M.DpmsObservation.find({ source: traffic._id }).lean()).every((o) => !JSON.stringify(o).includes("SECRET NAME")));
const fbKey = "facebook|summer sale";
const agg = async (m: string) => Object.fromEntries((await Q.aggregate(null, { metric: m, official: true, groupBy: "platformCampaign" })).groups.map((g) => [g.key, g.value]));
eq("leads received per campaign: 6 for facebook/summer sale (invalid and duplicate included), 1 for instagram/reels", [(await agg("AD_LEADS_RECEIVED"))[fbKey], (await agg("AD_LEADS_RECEIVED"))["instagram|reels"]], ["6", "1"]);
eq("unique ad leads: the same phone through two sheets counts once", (await agg("AD_LEADS_UNIQUE"))[fbKey], "5");
eq("invalid and duplicate leads are counted as such", [(await agg("AD_LEADS_INVALID"))[fbKey], (await agg("AD_LEADS_DUPLICATE"))[fbKey]], ["1", "1"]);
// CRM leads: fixture databases, a read-only connection bound to each source.
const crmDb = (n: string) => mongoose.connection.useDb(`crm_${n}_fixture`).db!.collection("leads");
const L = (id: string, status: string, more: Record<string, unknown> = {}) => ({ _id: new mongoose.Types.ObjectId(), status, platform: "facebook", source: "FACEBOOK", campaign: "Summer Sale", phone: `+97150000${id}`, assignedTo: "sales-rep-7", team: "uk", createdAt: new Date("2026-09-20T08:00:00Z"), originalCreatedAt: new Date("2026-09-01T08:00:00Z"), updatedAt: new Date("2026-09-21T08:00:00Z"), ...more });
await crmDb("delta").insertMany([L("01", "closed"), L("02", "followup"), L("03", "mia"), L("04", "lost"), L("05", "new", { initialLeadResponse: "very_interested" }), L("06", "repeated"), L("07", "closed", { source: "COLD DB" })]);
await crmDb("draw").insertMany([L("01", "closed"), L("11", "callback")]);
await crmDb("remote").insertMany([L("21", "meeting_scheduled"), L("22", "wrong_number")]);
await crmDb("bangalore").insertMany([L("31", "booking")]);
const crmCfg = (crm: string, more: Record<string, unknown> = {}) => ({ crm, dbHost: `127.0.0.1:${MONGO_PORT}`, dbName: `crm_${crm}_fixture`, marketingScope: crm === "bangalore" ? "exclude" : "include", qualifiedResponses: "very_interested", qualifiedStatuses: "closed", unqualifiedStatuses: "lost,wrong_number,language_barrier", duplicateStatuses: "repeated", excludeLeadSources: "COLD DB", ruleVersion: "MKT-QUAL-DRAFT-1", ...more });
eq("Follow Up or MIA can never be configured to qualify a lead", await status(() => source({ name: "Bad rules", code: "CRM-BAD", adapterKey: "crm-leads", connectionType: "READONLY_DB", sourceSystem: "MARKETING", config: crmCfg("delta", { qualifiedStatuses: "closed,followup,mia" }) }, false)), 422);
const crms: Record<string, { _id: unknown }> = {};
for (const crm of ["delta", "draw", "remote", "bangalore"]) {
  process.env[`DPMS_CRED_CRM_${crm.toUpperCase()}`] = `mongodb://127.0.0.1:${MONGO_PORT}/?appName=${crm}`;
  crms[crm] = await source({ name: `${crm} CRM leads (fixture)`, code: `MKT-CRM-${crm.toUpperCase()}`, adapterKey: "crm-leads", connectionType: "READONLY_DB", sourceSystem: "MARKETING", config: crmCfg(crm) });
  await R.setCredentialRef(acc.key, String(crms[crm]._id), { credentialRef: `DPMS_CRED_CRM_${crm.toUpperCase()}`, reason: "Read-only fixture user" });
  await S.collect(acc.ds, String(crms[crm]._id), { mode: "FULL" });
}
const states = async (crm: string) => {
  const rows = await M.DpmsObservation.find({ source: crms[crm]._id, ...C.visibleAt(await C.visibleSeq()), value: "1" }).sort({ sourceRecordId: 1 }).lean();
  return rows.map((r) => [r.evidence.match(/status=([a-z_]*)/)?.[1], r.metric.replace("LEADS_", "")]);
};
eq("Delta: closed/very_interested qualify; followup and MIA stay PENDING; lost is UNQUALIFIED; repeated is DUPLICATE; the cold-DB lead is out", (await states("delta")).sort(), [["closed", "QUALIFIED"], ["followup", "PENDING"], ["lost", "UNQUALIFIED"], ["mia", "PENDING"], ["new", "QUALIFIED"], ["repeated", "DUPLICATE"]]);
eq("Remote: a meeting scheduled isn't a qualification by itself", (await states("remote")).sort(), [["meeting_scheduled", "PENDING"], ["wrong_number", "UNQUALIFIED"]]);
eq("Bangalore: excluded by its scope rule — nothing read", await M.DpmsObservation.countDocuments({ source: crms.bangalore._id }), 0);
const oneLead = await M.DpmsObservation.findOne({ source: crms.delta._id, metric: "LEADS_QUALIFIED" }).lean();
eq("the original acquisition day is kept (not the hand-over day)", oneLead?.day, "2026-09-01");
eq("Marketing ownership comes from the campaign; the Sales assignee is kept apart", [String(oneLead?.department), oneLead?.dimensions.salesOwner], [String(mkt._id), "sales-rep-7"]);
eq("the same qualified phone in Delta and Draw counts once", (await agg("LEADS_QUALIFIED"))[fbKey], "2");
const hist = await M.DpmsObservation.find({ source: crms.delta._id, metric: "LEADS_PENDING" }).lean();
await crmDb("delta").updateOne({ status: "followup" }, { $set: { status: "closed", updatedAt: new Date("2026-09-25T08:00:00Z") } });
await S.collect(acc.ds, String(crms.delta._id), { mode: "INCREMENTAL" });
const changed = await M.DpmsObservation.find({ source: crms.delta._id, metric: "LEADS_QUALIFIED", sourceRecordId: hist.find((h) => h.evidence.includes("followup"))!.sourceRecordId }).sort({ revision: 1 }).lean();
eq("a lead that later qualifies gets a new revision, still in its original cohort", changed.map((o) => [o.revision, o.value, o.day]), [[1, "0", "2026-09-01"], [2, "1", "2026-09-01"]]);
// Spend: native delivery spend first; Google's currency label isn't trusted; Finance only reconciles.
process.env.DPMS_CRED_MEDIA_FIXTURE = MEDIA_SECRET;
await R.addRate(acc.ds, { currency: "USD", basePerUnit: "3.6725", effectiveFrom: "2026-01-01", rateSource: "Finance policy rate", reason: "For the check" });
mediaRows.push(
  { platform: "facebook", date: "2026-09-01", account_id: "act_1", campaign_id: "c1", campaign_name: "Summer Sale", metrics: { spend: 1000.5 }, dimensions: { currency: "AED" }, synced_at: "2026-09-02T00:00:00Z" },
  { platform: "google", date: "2026-09-01", account_id: "g-9", campaign_id: "g1", campaign_name: "Search Brand", metrics: { spend: 300 }, dimensions: { currency: "USD" }, synced_at: "2026-09-02T00:00:00Z" },
);
const media = await source({ name: "Ad delivery spend (fixture Media ERP)", code: "MKT-SPEND", adapterKey: "media-erp-marketing", connectionType: "INTERNAL_API", sourceSystem: "MARKETING", config: { baseUrl: ST2, authHeader: "X-Portal-Secret", trustedCurrencyPlatforms: "facebook" } });
await R.setCredentialRef(acc.key, String(media._id), { credentialRef: "DPMS_CRED_MEDIA_FIXTURE", reason: "Fixture Media ERP secret" });
await S.collect(acc.ds, String(media._id), { mode: "FULL" });
const spendBatch = (await M.DpmsCollectionBatch.findOne({ source: media._id }).sort({ _id: -1 }).lean())!;
eq("the quarantined row holds the batch until a person decides", spendBatch.readiness, "NOT_READY");
await S.ignoreException(acc.ap, String((await M.DpmsDataException.findOne({ source: media._id }).lean())!._id), "Google rows quarantined until Media ERP labels the account currency");
eq("…after that, AD_SPEND_DELIVERED coverage is INCOMPLETE: nothing official yet", [(await M.DpmsCollectionBatch.findById(spendBatch._id).lean())!.metricCoverage.find((c) => c.metric === "AD_SPEND_DELIVERED")?.status, (await agg("AD_SPEND_DELIVERED"))[fbKey] ?? null], ["INCOMPLETE", null]);
await S.acceptCoverage(acc.ap, String(spendBatch._id), "AD_SPEND_DELIVERED", "Facebook spend complete; Google excluded on purpose (currency defect)");
eq("facebook delivery spend counts (1,000.50 AED)", (await agg("AD_SPEND_DELIVERED"))[fbKey], "1,000.50");
eq("Google's spend, labelled USD whatever the account, is quarantined", (await M.DpmsDataException.findOne({ source: media._id }).lean())?.kind, "UNKNOWN_CURRENCY");
const manualSpend = await source({ name: "Manual ad spend", code: "MKT-MANUAL-SPEND", adapterKey: "manual-entry", connectionType: "MANUAL", sourceSystem: "MARKETING" });
const ms = await S.enterManual(acc.ds, String(manualSpend._id), { records: [{ sourceRecordId: "ms-ig-0901", metric: "AD_SPEND_MANUAL", eventAt: "2026-09-01", subject: { kind: "CAMPAIGN", adAccountId: "instagram", campaignId: "reels" }, value: "250.00", currency: "AED", evidence: "Ads Manager screenshot, billing period Sep" }] });
await S.verifyBatch(acc.ap, String(ms._id), "Checked against the Ads Manager invoice");
const mr = await RD.marketingReadiness(acc.ds, { from: "2026-09-01", to: "2026-09-30" });
const row = (k: string) => mr.campaigns.find((c) => c.key === k)!;
eq("CPL inputs for facebook/summer sale: delivered spend and unique leads are official → READY", [row(fbKey).spend.used, row(fbKey).cpl.readiness], ["PLATFORM_DELIVERED", "READY"]);
eq("the same phone through two sheets is reported as a duplicate removed, not as missing data", row(fbKey).duplicatesRemoved.AD_LEADS_UNIQUE, 1);
eq("CPQL is PROVISIONAL while leads are still pending qualification", [row(fbKey).cpql.readiness, row(fbKey).cpql.reasons.some((r) => /pending/.test(r))], ["PROVISIONAL", true]);
eq("instagram/reels uses verified manual spend as the fallback", row("instagram|reels").spend.used, "MANUAL_VERIFIED");
eq("google/search brand isn't ready: its spend is quarantined", row("google|search brand")?.cpl.readiness ?? "NOT_READY", "NOT_READY");
check("nothing is divided or scored: no CPL or CPQL value anywhere", !/"(cpl|cpql)Value"|"value":/.test(JSON.stringify(mr.campaigns.map((c) => ({ cpl: c.cpl, cpql: c.cpql })))));
eq("Finance top-ups and funding requests are never delivered spend", B.NOT_DELIVERED_SPEND.includes("ad_account_topup") && B.NOT_DELIVERED_SPEND.includes("funding_request"), true);

step("Alerts: freshness and exceptions, recipients and thresholds, fixture transport");
const outbox: { recipients: string[]; subject: string; message: string }[] = [];
AL.setAlertTransport({ name: "fixture", async send(a) { outbox.push(a); } });
eq("a rule needs valid recipients", await status(() => AL.saveAlertRule(acc.ds, null, { name: "Bad", kind: "FRESHNESS", threshold: 24, recipients: ["not-an-email"], reason })), 422);
await AL.saveAlertRule(acc.ds, null, { name: "Traffic stale", kind: "FRESHNESS", source: String(traffic._id), threshold: 0, recipients: ["marketing-ops@e2e-test.com"], cooldownHours: 6, reason });
await AL.saveAlertRule(acc.ds, null, { name: "Too many exceptions", kind: "OPEN_EXCEPTIONS", source: String(eursrc._id), threshold: 0, recipients: ["data-team@e2e-test.com"], reason });
const raised = await AL.evaluateAlerts(new Date(Date.now() + 60_000));
eq("breached rules raise alerts to their recipients", [raised.length, outbox.map((o) => o.recipients[0]).sort()], [2, ["data-team@e2e-test.com", "marketing-ops@e2e-test.com"]]);
eq("…once per cool-down", (await AL.evaluateAlerts(new Date(Date.now() + 120_000))).length, 0);
AL.setAlertTransport({ name: "failing", async send() { throw new Error("mail relay down"); } });
const failed = await AL.evaluateAlerts(new Date(Date.now() + 25 * 3_600_000));
eq("a failed delivery is recorded, not lost", failed.every((a) => !a.delivered && a.deliveryError.includes("relay")), true);
AL.setAlertTransport(null);

step("Readiness, lineage and the API");
const ir = await RD.integrationReadiness(acc.ds);
eq("integration readiness: nothing is connected to production", [ir.productionConnected, ir.systems.every((s) => s.productionConnected === false)], [false, true]);
eq("…16 systems, each with its stage", ir.systems.length, 16);
for (const [path, want] of [["/data/readiness", 200], ["/data/coverage", 200], ["/data/snapshot", 200], [`/data/aggregate?metric=SALES_COUNT&official=true&groupBy=company`, 200], ["/data/marketing-readiness?from=2026-09-01&to=2026-09-30", 200], ["/data/alert-rules", 200], ["/data/alerts", 200]] as const) {
  eq(`GET ${path.split("?")[0]} answers`, (await call("dsadmin", "GET", path)).status, want);
}
eq("verifying a currency needs another person, through the API too", (await call("dsadmin", "POST", "/data/currency/currencies/EUR/verify", { reason: "Checked ISO 4217" })).status, 403);
eq("…and works for them", (await call("sec", "POST", "/data/currency/currencies/EUR/verify", { reason: "Checked ISO 4217: EUR, 2 places" })).status, 200);
const bView = data<{ systems: { sources: { code: string }[] }[] }>(await call("breader", "GET", "/data/readiness"));
eq("a Bangalore reader sees readiness, but not the group-wide sources in it", bView.systems.flatMap((x) => x.sources).length, 0);

/* ══════════════════════════════════════════════════════════════════════════ */

console.log(`\nTimings (ms): ${JSON.stringify(timings)}; whole run ${Date.now() - T0} ms`);
console.log(failures ? `\n\x1b[31m${failures} of ${checks} checks failed\x1b[0m` : `\n\x1b[32mAll ${checks} checks passed\x1b[0m`);
for (const c of mongoose.connections) await c.close().catch(() => undefined);
server.close(); s1.close(); s2.close();
process.exit(failures ? 1 : 0);
