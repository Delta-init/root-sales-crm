/**
 * Checks the DPMS data source engine (Task 04A): normalization, the adapter framework's guards, the registries,
 * mappings, collection (paging, retries, rate limits, duplicates, corrections, failures, reconciliation,
 * concurrency, backfill), readiness, uploads, hand entry, data quality, scoped reading and the audit — through the
 * real routes in grants mode, against a stand-in source on 127.0.0.1. Run by dpms-data-check.sh: scratch database only.
 */
import { createServer, type Server } from "node:http";
import express from "express";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(e2e|scratch)/.test(uri)) {
  console.error("Refusing to run: MONGODB_URI must be a scratch database on 127.0.0.1. Run ./scripts/dpms-data-check.sh.");
  process.exit(1);
}
const API_PORT = Number(process.env.E2E_API_PORT);
const STANDIN_PORT = Number(process.env.DPMSDATA_STANDIN_PORT);
const EVIL_PORT = STANDIN_PORT - 1;
if (!API_PORT || !STANDIN_PORT || process.env.DPMS_AUTHZ_MODE !== "grants") { console.error("Refusing to run: needs E2E_API_PORT, DPMSDATA_STANDIN_PORT and DPMS_AUTHZ_MODE=grants."); process.exit(1); }

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
function step(n: string) { console.log(`\n\x1b[1m${n}\x1b[0m`); }
const eq = (label: string, got: unknown, want: unknown) => check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
const throwsWith = async (fn: () => Promise<unknown>, status: number) => { try { await fn(); return "no error"; } catch (e) { return (e as { statusCode?: number }).statusCode === status ? true : `${(e as { statusCode?: number }).statusCode}: ${(e as Error).message}`; } };

await mongoose.connect(uri);
await mongoose.connection.dropDatabase();

const M = await import("../models/dpms/index.js");
const { AdminUser } = await import("../models/AdminUser.js");
const authz = await import("../services/dpms/authz/admin.js");
const E = await import("../services/dpms/authz/engine.js");
const N = await import("../services/dpms/data/normalize.js");
const A = await import("../services/dpms/data/adapters.js");
const R = await import("../services/dpms/data/registry.js");
const S = await import("../services/dpms/data/sync.js");
const Q = await import("../services/dpms/data/query.js");
const { signAccessToken } = await import("../utils/jwt.js");
const { default: dpmsRoutes } = await import("../routes/dpmsRoutes.js");
const { errorHandler } = await import("../middleware/errorHandler.js");
for (const m of M.DPMS_MODELS) await (m as unknown as mongoose.Model<unknown>).syncIndexes();
await authz.seedRoleTemplates();
await R.ensureDataDefaults();
const T = process.env.DPMS_TENANT ?? "e2e";
const longAgo = new Date("2024-01-01T00:00:00Z");
const moved = new Date("2026-06-01T00:00:00Z");
const now = new Date();

/* ── Organization ─────────────────────────────────────────────────────────── */

const unit = (type: string, name: string, sourceId: string, sourceSystem = "hrms", extra: Record<string, unknown> = {}) =>
  M.DpmsOrgUnit.create({ tenant: T, sourceSystem, sourceId, type, name, code: name.slice(0, 3).toUpperCase(), status: "active", firstSeenAt: longAgo, lastSeenAt: now, ...extra });
const group = await unit("GROUP", "E2E Group", "group", "dpms");
const coA = await unit("COMPANY", "Academy", "orgA", "hrms", { timeZone: "Asia/Dubai", currency: "AED" });
const coB = await unit("COMPANY", "Bangalore", "orgB", "hrms", { timeZone: "Asia/Kolkata", currency: "INR" });
const sales = await unit("DEPARTMENT", "Sales", "dSales");
const ops = await unit("DEPARTMENT", "Operations", "dOps");
const teamPerm = await unit("TEAM", "North", "tNorth");
const teamDerived = await unit("TEAM", "South", `${sales._id}:south`, "hrms-team");
for (const [child, parent] of [[coA, group], [coB, group], [sales, coA], [ops, coB], [teamPerm, sales], [teamDerived, sales]] as const) {
  await M.DpmsOrgLink.create({ tenant: T, parent: parent._id, child: child._id, validFrom: longAgo, validTo: null, isOpen: true, primary: true, recordedAt: now });
}
const person = async (key: string, name: string, company: typeof coA, periods: { from: Date; to: Date | null; company: typeof coA; dept: typeof sales; team?: typeof teamPerm }[], email = `${key}@e2e-test.com`) => {
  const e = await M.DpmsEmployee.create({ tenant: T, sourceSystem: "hrms", sourceId: key, company: company._id, employeeCode: key.toUpperCase(), name, email, employmentStatus: "active", firstSeenAt: longAgo, lastSeenAt: now });
  for (const p of periods) await M.DpmsAssignment.create({ tenant: T, employee: e._id, company: p.company._id, department: p.dept._id, team: p.team?._id ?? null, validFrom: p.from, validTo: p.to, recordedAt: now });
  return e;
};
const ali = await person("ali", "Ali", coA, [{ from: longAgo, to: null, company: coA, dept: sales, team: teamPerm }]);
const bea = await person("bea", "Bea", coA, [{ from: longAgo, to: null, company: coA, dept: sales, team: teamDerived }]);
const dan = await person("dan", "Dan", coB, [{ from: longAgo, to: null, company: coB, dept: ops }]);
const eve = await person("eve", "Eve", coB, [{ from: longAgo, to: moved, company: coA, dept: sales }, { from: moved, to: null, company: coB, dept: ops }]);
await person("twin1", "Twin One", coA, [{ from: longAgo, to: null, company: coA, dept: sales }], "shared@e2e-test.com");
await person("twin2", "Twin Two", coA, [{ from: longAgo, to: null, company: coA, dept: sales }], "shared@e2e-test.com");
const nohist = await M.DpmsEmployee.create({ tenant: T, sourceSystem: "hrms", sourceId: "nohist", company: coA._id, employeeCode: "NH", name: "No History", email: "nohist@e2e-test.com", employmentStatus: "active", firstSeenAt: longAgo, lastSeenAt: now });

/* ── People and access ────────────────────────────────────────────────────── */

const users: Record<string, { id: string; token: string; email: string }> = {};
const rootUser = async (key: string) => {
  const u = await AdminUser.create({ name: key, email: `${key}@root-test.com`, password: "e2e-only-not-a-password-1", role: "member", status: "active" });
  users[key] = { id: String(u._id), email: u.email, token: signAccessToken({ adminId: String(u._id), email: u.email, role: "member" } as never) };
  return users[key];
};
const role = async (key: string) => (await M.DpmsRole.findOne({ tenant: T, key }).lean())!;
const sec = await rootUser("sec");
await M.DpmsGrant.create({ tenant: T, principal: sec.id, principalEmail: sec.email, role: (await role("dpms_super_admin"))._id, roleKey: "dpms_super_admin", scopeType: "GROUP", scope: group._id, validFrom: longAgo, reason: "Bootstrap for the check", grantedByEmail: "bootstrap script" });
await authz.setAuthzMode("grants", "the check", "Switching on for the data check");
const accOf = async (u: { id: string; email: string }) => E.accessFor({ adminId: u.id, email: u.email, role: "member" }, "grants");
const grant = async (to: { id: string }, roleKey: string, scopeType: string, scope: { _id: unknown } | null) =>
  authz.createGrant(await accOf(sec), { principal: to.id, role: String((await role(roleKey))._id), scopeType, scope: scope ? String(scope._id) : null, reason: "Granted for the check" });
const customRole = async (name: string, permissions: string[], scopes: string[]) => (await authz.createRole(await accOf(sec), { name, permissions, scopes })) as { key: string };

const dsAdmin = await rootUser("dsadmin");      await grant(dsAdmin, "kpi_admin", "GROUP", group);
const mapper = await rootUser("mapper");        await grant(mapper, "hr_admin", "GROUP", group);
const mapperA = await rootUser("mappera");      await grant(mapperA, "hr_admin", "COMPANY", coA);
const coAdminA = await rootUser("coadmina");    await grant(coAdminA, "company_admin", "COMPANY", coA);
const coAdminB = await rootUser("coadminb");    await grant(coAdminB, "company_admin", "COMPANY", coB);
const steward = (await customRole("Data steward", ["datasource.view", "data.view", "data.approve", "mapping.manage"], ["GROUP"])).key;
const approver = await rootUser("approver");    await grant(approver, steward, "GROUP", group);
const aliUser = await rootUser("aliuser");      await grant(aliUser, steward, "GROUP", group);
await authz.verifyIdentityLink(await accOf(sec), { principal: aliUser.id, employee: String(ali._id), reason: "Checked against HR records" });
const reader = (await customRole("Data reader", ["data.view"], ["DEPARTMENT", "COMPANY", "GROUP"])).key;
const salesReader = await rootUser("salesreader"); await grant(salesReader, reader, "DEPARTMENT", sales);
const credKeeper = (await customRole("Credential keeper", ["datasource.view", "datasource.credentials"], ["GROUP"])).key;
const keeper = await rootUser("keeper");        await grant(keeper, credKeeper, "GROUP", group);
const nobody = await rootUser("nobody");
void nobody;

/* ── The API and the stand-in source ──────────────────────────────────────── */

const app = express();
app.use(express.json({ limit: "3mb" }));
app.use("/api/v1/dpms", dpmsRoutes);
app.use(errorHandler);
const server: Server = createServer(app);
await new Promise<void>((r) => server.listen(API_PORT, "127.0.0.1", r));

type Raw = import("../services/dpms/data/adapters.js").RawRecord;
const standin = { records: [] as Raw[], failNext: 0, failAtCursor: null as string | null, countOverride: null as number | null, redirect: false, hits: [] as { path: string; at: number; auth: string }[] };
let evilHits = 0;
const evil = createServer((_q, s) => { evilHits++; s.end("{}"); });
await new Promise<void>((r) => evil.listen(EVIL_PORT, "127.0.0.1", r));
const standinServer = createServer((rq, rs) => {
  const u = new URL(rq.url ?? "/", `http://127.0.0.1:${STANDIN_PORT}`);
  standin.hits.push({ path: u.pathname, at: Date.now(), auth: String(rq.headers.authorization ?? "") });
  const json = (code: number, b: unknown) => { rs.writeHead(code, { "Content-Type": "application/json" }); rs.end(JSON.stringify(b)); };
  if (u.pathname === "/health") return json(200, { ok: true });
  const since = u.searchParams.get("since"), from = u.searchParams.get("from"), to = u.searchParams.get("to");
  const all = standin.records.filter((r) => (!since || Date.parse(r.sourceUpdatedAt ?? "0") > Date.parse(since))
    && (!from || Date.parse(r.eventAt ?? "") >= Date.parse(from)) && (!to || Date.parse(r.eventAt ?? "") < Date.parse(to)));
  if (u.pathname === "/count") return json(200, { count: standin.countOverride ?? all.length });
  if (u.pathname !== "/records") return json(404, {});
  if (standin.redirect) { rs.writeHead(302, { Location: `http://127.0.0.1:${EVIL_PORT}/records` }); return rs.end(); }
  const cursor = u.searchParams.get("cursor") ?? "0";
  if (standin.failNext > 0) { standin.failNext--; return json(500, { error: "temporary" }); }
  if (standin.failAtCursor !== null && cursor === standin.failAtCursor) return json(500, { error: "broken page" });
  const size = Number(u.searchParams.get("pageSize") ?? 3), start = Number(cursor);
  json(200, { records: all.slice(start, start + size), nextCursor: start + size < all.length ? String(start + size) : null });
});
await new Promise<void>((r) => standinServer.listen(STANDIN_PORT, "127.0.0.1", r));
const STANDIN = `http://127.0.0.1:${STANDIN_PORT}`;

type Res = { status: number; body: { data?: unknown; message?: string; problems?: string[] } | null; text: string };
const call = async (who: string | null, method: string, path: string, body?: unknown): Promise<Res> => {
  const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/dpms${path}`, {
    method, headers: { "Content-Type": "application/json", ...(who ? { Authorization: `Bearer ${users[who].token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed, text };
};
const data = <X>(r: Res) => r.body?.data as X;

/* ══════════════════════════════════════════════════════════════════════════ */

step("1. Normalization: exact decimals, money and days");
eq("decimals are canonical strings", ["12.50", "-0.0", "1e3", "1.5e-2", " 1,250.75 ", "007"].map(N.canonicalDecimal), ["12.5", "0", "1000", "0.015", "1250.75", "7"]);
eq("words, blanks, NaN and Infinity aren't numbers", ["twelve", "", "  ", NaN, Infinity, null, "=1+1"].map(N.canonicalDecimal), [null, null, null, null, null, null, null]);
eq("amounts become integer minor units exactly", [N.toMinorUnits("1200.5", 2), N.toMinorUnits("0.1", 2), N.toMinorUnits("5", 0), N.toMinorUnits("1.234", 3)], [120050, 10, 5, 1234]);
eq("more precision than a currency has is refused, not rounded", await throwsWith(async () => N.toMinorUnits("10.005", 2), 422), true);
eq("converting multiplies by reporting-currency units per unit: 1,000 INR at 0.044 = 44.00 AED", N.convertToBaseMinor(100000, 2, "0.044", 2), 4400);
eq("the finance example: 1,200 USD at 3.6724201248 AED per USD = 4,406.90 AED (not 327)", N.convertToBaseMinor(120000, 2, "3.6724201248", 2), 440690);
eq("rounding is half away from zero, both ways", [N.convertToBaseMinor(1, 2, "0.5", 2), N.convertToBaseMinor(-1, 2, "0.5", 2), N.convertToBaseMinor(3, 2, "0.5", 2)], [1, -1, 2]);
eq("different minor units are respected (JPY 0 places → KWD 3 places)", N.convertToBaseMinor(1000, 0, "0.002", 3), 2000);
eq("a ratio is exact to 6 places; a zero denominator gives none", [N.ratioDecimal("1", "3"), N.ratioDecimal("4", "10"), N.ratioDecimal("5", "0")], ["0.333333", "0.4", null]);
eq("an instant's day depends on the company's time zone", [N.dayIn(new Date("2026-03-10T19:00:00Z"), "Asia/Dubai"), N.dayIn(new Date("2026-03-10T19:00:00Z"), "Asia/Kolkata")], ["2026-03-10", "2026-03-11"]);
eq("working days follow the weekend definition", [N.isBusinessDay("2026-03-14", [0, 6]), N.isBusinessDay("2026-03-13", [0, 6]), N.isBusinessDay("2026-03-13", [5, 6])], [false, true, false]);
eq("money for people keeps every minor digit and groups thousands", [N.moneyText(12500050, 2), N.moneyText(-5, 2), N.moneyText(1234567, 0), N.moneyText(1500, 3)], ["125,000.50", "-0.05", "1,234,567", "1.500"]);
eq("a month's bounds, leap years included", [N.monthBounds("2028-02-10"), N.monthBounds("2026-12-31")], [{ start: "2028-02-01", end: "2028-02-29" }, { start: "2026-12-01", end: "2026-12-31" }]);

step("2. The adapter framework's guards");
eq("only allowlisted origins may be called", [A.urlAllowed(`${STANDIN}/records`).ok, A.urlAllowed("https://example.com/x").ok, A.urlAllowed(`http://127.0.0.1:${EVIL_PORT}/x`).ok], [true, false, false]);
eq("no file:, no credentials in a URL", [A.urlAllowed("file:///etc/passwd").ok, A.urlAllowed(`http://user:pw@127.0.0.1:${STANDIN_PORT}/`).ok], [false, false]);
const before = evilHits;
eq("a request to a host off the allowlist is refused before anything is sent", await throwsWith(() => A.safeFetch(`http://127.0.0.1:${EVIL_PORT}/records`), 403), true);
eq("…and nothing reached that host", evilHits, before);
standin.redirect = true;
eq("a redirect isn't followed (it could leave the allowlist)", await throwsWith(() => A.safeFetch(`${STANDIN}/records`), 502), true);
standin.redirect = false;
eq("…and the redirect's target was never contacted", evilHits, before);
for (const op of ["$where", "$out", "$merge", "$lookup", "$function"]) eq(`a read-only query refuses ${op}`, await throwsWith(async () => A.assertReadOnly([{ $match: { a: 1 } }, { [op]: "x" }]), 403), true);
await mongoose.connection.db!.collection("demo_readonly").insertMany([{ a: 1, secret: "x" }, { a: 2, secret: "y" }]);
const ro = await A.readOnlyFind(mongoose.connection.db as never, { collections: ["demo_readonly"], fields: { demo_readonly: ["a"] } }, "demo_readonly", { a: { $gte: 1 } }, { limit: 10, sort: { a: 1 } }) as { a: number; secret?: string }[];
eq("a declared collection reads only the declared fields", [ro.length, ro.every((r) => r.secret === undefined)], [2, true]);
eq("an undeclared collection is refused", await throwsWith(() => A.readOnlyFind(mongoose.connection.db as never, { collections: ["demo_readonly"], fields: { demo_readonly: ["a"] } }, "adminusers", {}, { limit: 1 }), 403), true);
eq("credentials come only from DPMS_CRED_* server variables", [A.resolveCredential("PATH"), A.resolveCredential("DPMS_CRED_NOT_SET")], [null, null]);
eq("errors are cleaned of query strings and secrets", A.cleanError(new Error("GET https://x.test/a?token=abc failed with Bearer abc s3cr3t"), ["s3cr3t"]), "GET https://x.test/a?… failed with Bearer … …");
const prodEnv = process.env.NODE_ENV;
process.env.NODE_ENV = "production";
eq("the demonstration adapter never runs on a production server", A.adapterAllowedHere(A.demoAdapter), false);
process.env.NODE_ENV = prodEnv;

step("3. Source registry");
const newSource = (who: string, b: Record<string, unknown>) => call(who, "POST", "/data/sources", { reason: "Registered for the check", sync: { pageSize: 3, rateLimitPerMinute: 600, maxRetries: 2, retryBaseMs: 10, lookbackMinutes: 0 }, ...b });
type Src = { _id: string; code: string; version: number; revision: number; status: string; credentialSet: boolean; credentialRef: string | null; connection: { status: string } };
const mk = await newSource("dsadmin", { name: "Demo CRM over HTTP", code: "DEMO-HTTP", adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "DEMO_CRM", authorizedScopeType: "GROUP", config: { dataset: "http", baseUrl: STANDIN }, owner: "Sales operations" });
eq("a group source is registered as a draft", [mk.status, data<Src>(mk)?.code, data<Src>(mk)?.status], [201, "SRC-DEMO-HTTP", "draft"]);
const src = data<Src>(mk);
eq("a source code is never reused", (await newSource("dsadmin", { name: "Again", code: "DEMO-HTTP", adapterKey: "demo-sales-crm", sourceSystem: "DEMO_CRM", authorizedScopeType: "GROUP", config: { dataset: "sample" } })).status, 409);
eq("a secret can't be put in the settings", (await newSource("dsadmin", { name: "Leaky", adapterKey: "demo-sales-crm", sourceSystem: "DEMO_CRM", authorizedScopeType: "GROUP", config: { dataset: "sample", apiToken: "abc" } })).status, 422);
eq("an address off the allowlist is refused in the settings", (await newSource("dsadmin", { name: "Elsewhere", adapterKey: "demo-sales-crm", sourceSystem: "DEMO_CRM", authorizedScopeType: "GROUP", config: { dataset: "http", baseUrl: "https://example.com" } })).status, 422);
eq("webhook sources are for later", (await newSource("dsadmin", { name: "Hook", adapterKey: "demo-sales-crm", connectionType: "WEBHOOK", sourceSystem: "DEMO_CRM", authorizedScopeType: "GROUP", config: { dataset: "sample" } })).status, 422);
eq("somebody with no grant can't register a source", (await newSource("nobody", { name: "Mine", adapterKey: "demo-sales-crm", sourceSystem: "DEMO_CRM", authorizedScopeType: "GROUP", config: { dataset: "sample" } })).status, 403);
eq("a company admin can't register a group source", (await newSource("coadmina", { name: "Group one", adapterKey: "demo-sales-crm", sourceSystem: "DEMO_CRM", authorizedScopeType: "GROUP", config: { dataset: "sample" } })).status, 403);
const upd = await call("dsadmin", "PUT", `/data/sources/${src._id}`, { description: "Invented CRM data", expectedRevision: src.revision, reason: "Describe it" });
eq("each change is a new version, with a reason", [upd.status, data<Src>(upd)?.version], [200, 2]);
eq("a stale edit is refused (reload)", (await call("dsadmin", "PUT", `/data/sources/${src._id}`, { description: "x", expectedRevision: src.revision, reason: "Old screen" })).status, 409);
eq("…and a change needs a reason", (await call("dsadmin", "PUT", `/data/sources/${src._id}`, { description: "y", expectedRevision: 2 })).status, 422);
const hist = data<{ versions: { version: number; reason: string }[] }>(await call("dsadmin", "GET", `/data/sources/${src._id}`)).versions;
eq("the version history keeps every state and why", hist.map((v) => [v.version, v.reason]), [[2, "Describe it"], [1, "Registered for the check"]]);
eq("a draft becomes active", (await call("dsadmin", "POST", `/data/sources/${src._id}/status`, { status: "active", reason: "Ready for the check" })).status, 200);

step("4. Credentials: references only, never values");
process.env.DPMS_CRED_DEMO_HTTP = "s3cr3t-token-123";
eq("the credential value itself is never accepted", (await call("keeper", "PUT", `/data/sources/${src._id}/credential`, { credentialRef: "DPMS_CRED_DEMO_HTTP", value: "s3cr3t-token-123", reason: "Trying" })).status, 422);
eq("a reference must name a DPMS_CRED_ variable", (await call("keeper", "PUT", `/data/sources/${src._id}/credential`, { credentialRef: "PATH", reason: "Trying" })).status, 422);
eq("managing sources isn't managing credentials", (await call("dsadmin", "PUT", `/data/sources/${src._id}/credential`, { credentialRef: "DPMS_CRED_DEMO_HTTP", reason: "Trying" })).status, 403);
const credSet = await call("keeper", "PUT", `/data/sources/${src._id}/credential`, { credentialRef: "DPMS_CRED_DEMO_HTTP", reason: "Read-only key issued for the demo" });
eq("the credentials holder names the variable; DPMS reports it is set", [credSet.status, data<{ credentialSet: boolean }>(credSet)?.credentialSet], [200, true]);
const shown = await call("dsadmin", "GET", `/data/sources/${src._id}`);
check("no answer ever contains the credential's value", !shown.text.includes("s3cr3t") && !(await call("dsadmin", "GET", "/data/sources")).text.includes("s3cr3t"));
const tested = await call("dsadmin", "POST", `/data/sources/${src._id}/test`);
eq("the connection test reaches the stand-in source", [tested.status, data<{ ok: boolean }>(tested)?.ok], [200, true]);
check("…sending the credential in the request only", standin.hits.some((h) => h.path === "/health" && h.auth === "Bearer s3cr3t-token-123"));

step("5. Metric registry");
const metric = (b: Record<string, unknown>) => call("dsadmin", "POST", "/data/metrics", { sourceSystem: "DEMO_CRM", levels: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"], ...b });
eq("ratios can't be summed", (await metric({ code: "BAD_RATIO", name: "Bad", sourceField: "x", dataType: "RATIO", unit: "ratio", aggregation: "SUM", attribution: "EMPLOYEE", numeratorLabel: "a", denominatorLabel: "b" })).status, 422);
eq("a ratio names its numerator and denominator", (await metric({ code: "BAD_RATIO", name: "Bad", sourceField: "x", dataType: "RATIO", unit: "ratio", aggregation: "RATIO_OF_SUMS", attribution: "EMPLOYEE" })).status, 422);
eq("money is measured in money, the currency on each value", (await metric({ code: "BAD_MONEY", name: "Bad", sourceField: "x", dataType: "MONEY", unit: "AED", aggregation: "SUM", attribution: "CAMPAIGN" })).status, 422);
eq("percentages can't be added up", (await metric({ code: "BAD_PCT", name: "Bad", sourceField: "x", dataType: "PERCENT", unit: "percent", aggregation: "SUM", attribution: "EMPLOYEE" })).status, 422);
type Met = { _id: string; versionId: string; revision: number; additive: boolean };
const leads = data<Met>(await metric({ code: "LEAD_COUNT", name: "Leads", sourceField: "leads.count", dataType: "INTEGER", unit: "count", aggregation: "SUM", attribution: "EMPLOYEE", validation: { maxDecimals: 0, max: "1000" } }));
const spend = data<Met>(await metric({ code: "AD_SPEND", name: "Advertising spend", sourceField: "campaign.spend", dataType: "MONEY", unit: "money", aggregation: "SUM", attribution: "CAMPAIGN", levels: ["EMPLOYEE", "DEPARTMENT", "COMPANY", "GROUP"] }));
const rate = data<Met>(await metric({ code: "QUALIFIED_LEAD_RATE", name: "Qualified lead rate", sourceField: "leads.qualified/leads.total", dataType: "RATIO", unit: "ratio", aggregation: "RATIO_OF_SUMS", attribution: "EMPLOYEE", numeratorLabel: "Qualified leads", denominatorLabel: "Leads" }));
const footfall = data<Met>(await metric({ code: "BRANCH_FOOTFALL", name: "Branch footfall", sourceField: "branch.visitors", dataType: "INTEGER", unit: "count", aggregation: "SUM", attribution: "ORG_UNIT", levels: ["COMPANY", "GROUP"], validation: { maxDecimals: 0 } }));
eq("valid metrics are drafted; only sums are additive", [leads.versionId, spend.versionId, rate.versionId, rate.additive, leads.additive], ["LEAD_COUNT-V1", "AD_SPEND-V1", "QUALIFIED_LEAD_RATE-V1", false, true]);
eq("one draft per metric", (await metric({ code: "LEAD_COUNT", name: "Leads again", sourceField: "x", dataType: "INTEGER", unit: "count", aggregation: "SUM", attribution: "EMPLOYEE" })).status, 409);
eq("metric definitions are group-wide: a company admin can't draft one", (await call("coadmina", "POST", "/data/metrics", { code: "MINE", name: "Mine", sourceSystem: "DEMO_CRM", sourceField: "x", dataType: "INTEGER", unit: "count", aggregation: "SUM", attribution: "EMPLOYEE", levels: ["EMPLOYEE"] })).status, 403);
for (const m of [leads, spend, rate, footfall]) await call("dsadmin", "POST", `/data/metrics/${m._id}/publish`, { effectiveFrom: "2026-01-01", reason: "Agreed for the check" });
check("a published version can't be changed", await (async () => { const d = await M.DpmsMetricVersion.findById(leads._id); d!.name = "Renamed"; try { await d!.save(); return false; } catch (e) { return (e as { statusCode?: number }).statusCode === 409; } })());
const leads2 = data<Met>(await metric({ code: "LEAD_COUNT", name: "Leads (v2)", validation: { maxDecimals: 0, max: "500" } }));
eq("a new version starts from the last one", leads2.versionId, "LEAD_COUNT-V2");
eq("a new version can't start before the one in force", (await call("dsadmin", "POST", `/data/metrics/${leads2._id}/publish`, { effectiveFrom: "2025-12-01", reason: "Too early" })).status, 409);
await call("dsadmin", "POST", `/data/metrics/${leads2._id}/publish`, { effectiveFrom: "2026-09-01", reason: "Stricter maximum from September" });
eq("each date reads the version in force then", [(await R.metricAt("LEAD_COUNT", new Date("2026-05-01")))?.versionId, (await R.metricAt("LEAD_COUNT", new Date("2026-10-01")))?.versionId, (await R.metricAt("LEAD_COUNT", new Date("2025-06-01")))?.versionId ?? null], ["LEAD_COUNT-V1", "LEAD_COUNT-V2", null]);

step("6. Currency configuration");
type Cur = { settings: { baseCurrency: string }; currencies: { code: string; exponent: number }[]; rates: { currency: string; basePerUnit: string; unitsPerBase: string; status: string }[] };
const rateBody = (b: Record<string, unknown>) => ({ rateSource: "Finance policy rate", reason: "Agreed for the check", ...b });
const cur0 = data<Cur>(await call("dsadmin", "GET", "/data/currency"));
eq("…as configured", [cur0.settings.baseCurrency, cur0.currencies.map((c) => `${c.code}:${c.exponent}`)], ["AED", ["AED:2", "INR:2", "USD:2"]]);
eq("a rate is added in the one direction DPMS uses", (await call("dsadmin", "POST", "/data/currency/rates", rateBody({ currency: "INR", basePerUnit: "0.044", effectiveFrom: "2026-01-01" }))).status, 201);
await call("dsadmin", "POST", "/data/currency/rates", rateBody({ currency: "INR", basePerUnit: "0.045", effectiveFrom: "2026-06-01" }));
const usd = await call("dsadmin", "POST", "/data/currency/rates", rateBody({ currency: "USD", unitsPerBase: "0.2723", effectiveFrom: "2026-01-01" }));
eq("a rate given the other way (1 AED = 0.2723 USD) is turned round once, exactly", data<{ basePerUnit: string }>(usd)?.basePerUnit, "3.6724201249");
eq("one rate per currency per start day", (await call("dsadmin", "POST", "/data/currency/rates", rateBody({ currency: "INR", basePerUnit: "0.05", effectiveFrom: "2026-01-01" }))).status, 409);
eq("the reporting currency has no rate", (await call("dsadmin", "POST", "/data/currency/rates", rateBody({ currency: "AED", basePerUnit: "1", effectiveFrom: "2026-01-01" }))).status, 422);
eq("a currency that isn't set up can't have a rate", (await call("dsadmin", "POST", "/data/currency/rates", rateBody({ currency: "XYZ", basePerUnit: "1", effectiveFrom: "2026-01-01" }))).status, 422);
eq("rates must be above zero", (await call("dsadmin", "POST", "/data/currency/rates", rateBody({ currency: "USD", basePerUnit: "0", effectiveFrom: "2026-02-01" }))).status, 422);
eq("currency settings are group-wide: a company admin can't add a rate", (await call("coadmina", "POST", "/data/currency/rates", rateBody({ currency: "USD", basePerUnit: "3.7", effectiveFrom: "2026-03-01" }))).status, 403);
eq("a currency can be added (EUR, 2 decimal places), group-wide only", [(await call("dsadmin", "POST", "/data/currency/currencies", { code: "EUR", name: "Euro", exponent: 2, reason: "Agency invoices in euros" })).status, (await call("coadmina", "POST", "/data/currency/currencies", { code: "GBP", exponent: 2, reason: "Mine" })).status], [201, 403]);
eq("…added unverified; whoever added it can't verify it", (await call("dsadmin", "POST", "/data/currency/currencies/EUR/verify", { reason: "Checked ISO 4217" })).status, 403);
eq("…a second person verifies it", (await call("sec", "POST", "/data/currency/currencies/EUR/verify", { reason: "Checked ISO 4217: EUR, 2 places" })).status, 200);
eq("the rate in force follows the day", [(await R.rateOn("INR", "AED", "2026-05-31"))?.basePerUnit, (await R.rateOn("INR", "AED", "2026-06-01"))?.basePerUnit, await R.rateOn("INR", "AED", "2025-12-31")], ["0.044", "0.045", null]);

step("7. Identity, organization and campaign mappings");
const idMap = (who: string, b: Record<string, unknown>) => call(who, "POST", "/data/mappings/identity", { sourceSystem: "DEMO_CRM", reason: "Matched against HR records", verify: true, ...b });
eq("a verified identity mapping: CRM user → HRMS employee", (await idMap("mapper", { externalId: "u-ali", externalLabel: "Ali (CRM)", employee: String(ali._id) })).status, 201);
eq("one id can't point at two people on the same days", (await idMap("mapper", { externalId: "u-ali", employee: String(bea._id) })).status, 409);
eq("effective-dated: the same id may map to someone else afterwards", (await idMap("mapper", { externalId: "u-eve", employee: String(eve._id), validFrom: "2024-01-01" })).status, 201);
eq("nobody maps an id to themselves", (await idMap("aliuser", { externalId: "u-ali-2", employee: String(ali._id) })).status, 403);
eq("a company's mapper maps that company's people", (await idMap("mappera", { externalId: "u-bea-old", employee: String(bea._id), validTo: "2025-01-01" })).status, 201);
eq("…but not another company's", (await idMap("mappera", { externalId: "u-dan", employee: String(dan._id) })).status, 403);
await idMap("mapper", { externalId: "u-dan", employee: String(dan._id) });
await idMap("mapper", { externalId: "u-nohist", employee: String(nohist._id) });
const orgMap = (b: Record<string, unknown>) => call("mapper", "POST", "/data/mappings/org", { sourceSystem: "DEMO_CRM", reason: "Agreed with Sales operations", ...b });
eq("a derived team can't be used to attribute data (DEP-02)", (await orgMap({ kind: "TEAM", externalValue: "south", unit: String(teamDerived._id) })).status, 422);
eq("a team with a permanent id can", (await orgMap({ kind: "TEAM", externalValue: "north", unit: String(teamPerm._id) })).status, 201);
eq("a branch is mapped to its company, with a name", (await orgMap({ kind: "BRANCH", externalValue: "Dubai Marina", company: String(coA._id), dimensionValue: "Dubai Marina" })).status, 201);
eq("…a branch needs its company", (await orgMap({ kind: "BRANCH", externalValue: "Nowhere", dimensionValue: "Nowhere" })).status, 422);
await orgMap({ kind: "BRAND", externalValue: "delta-kids", company: String(coA._id), dimensionValue: "Delta Kids" });
const camp = (b: Record<string, unknown>) => call("mapper", "POST", "/data/mappings/campaign", { sourceSystem: "DEMO_CRM", reason: "Owner agreed with Marketing", ...b });
eq("a whole advertising account is owned by a department", (await camp({ adAccountId: "acc-1", ownerType: "DEPARTMENT", owner: String(sales._id) })).status, 201);
eq("one campaign in it is owned by a person", (await camp({ adAccountId: "acc-1", campaignId: "camp-ali", ownerType: "EMPLOYEE", owner: String(ali._id) })).status, 201);
await camp({ adAccountId: "acc-b", ownerType: "COMPANY", owner: String(coB._id) });
eq("the campaign's own owner wins over the account's", [(await (await import("../services/dpms/data/mappings.js")).resolveCampaign("DEMO_CRM", "acc-1", "camp-ali", now))?.ownerType, (await (await import("../services/dpms/data/mappings.js")).resolveCampaign("DEMO_CRM", "acc-1", "camp-other", now))?.ownerType], ["EMPLOYEE", "DEPARTMENT"]);
eq("a company admin without mapping rights can't map", (await call("coadmina", "POST", "/data/mappings/campaign", { sourceSystem: "DEMO_CRM", adAccountId: "acc-z", ownerType: "COMPANY", owner: String(coA._id), reason: "Mine now" })).status, 403);
check("mappings can't be rewritten or deleted", await (async () => { try { await M.DpmsSourceIdentity.updateMany({}, { $set: { externalId: "x" } }); return false; } catch { /* refused */ } try { await M.DpmsSourceIdentity.deleteMany({}); return false; } catch { return true; } })());

step("8. Collecting: placing every record, or setting it aside");
const rec = (id: string, metricCode: string, eventAt: string | null, subject: Raw["subject"], more: Partial<Raw> = {}): Raw => ({ sourceRecordId: id, metric: metricCode, eventAt, subject, sourceUpdatedAt: "2026-10-01T00:00:00Z", ...more });
const U = (externalId: string, email?: string): Raw["subject"] => ({ kind: "USER", externalId, email });
const C = (adAccountId: string, campaignId?: string): Raw["subject"] => ({ kind: "CAMPAIGN", adAccountId, campaignId });
standin.records = [
  rec("L1", "LEAD_COUNT", "2026-03-10", U("u-ali"), { value: 7 }),
  rec("L2", "LEAD_COUNT", "2026-03-11", U("u-ali"), { value: 0 }),
  rec("L3", "LEAD_COUNT", "2026-03-12", U("u-ali"), { value: null }),
  rec("L4", "LEAD_COUNT", "2026-03-12", U("u-ali-x"), { value: "twelve" }),
  rec("L5", "LEAD_COUNT", "2026-03-14", U("u-ali"), { value: "2.5" }),
  rec("L6", "LEAD_COUNT", "2026-03-15", U("u-new", "bea@e2e-test.com"), { value: 3 }),
  rec("L7", "LEAD_COUNT", "2026-03-15", U("u-twin", "shared@e2e-test.com"), { value: 3 }),
  rec("L8", "LEAD_COUNT", "2026-03-16", U("u-ghost", "ghost@nowhere.test"), { value: 3 }),
  rec("L9", "LEAD_COUNT", "2026-03-16", U("u-ali"), { value: 2, unit: "hours" }),
  rec("L10", "LEAD_COUNT", "2026-05-10", U("u-eve"), { value: 4 }),
  rec("L11", "LEAD_COUNT", "2026-07-10", U("u-eve"), { value: 5 }),
  rec("L12", "LEAD_COUNT", "2026-03-10T19:00:00Z", U("u-dan"), { value: 1 }),
  rec("L13", "LEAD_COUNT", "2026-03-10T19:00:00Z", U("u-ali"), { value: 1 }),
  rec("L14", "LEAD_COUNT", "2026-03-14", U("u-ali"), { value: 3, status: "not_applicable" }),
  rec("L15", "LEAD_COUNT", null, U("u-ali"), { value: 3 }),
  rec("L16", "LEAD_COUNT", "2026-03-17", U("u-nohist"), { value: 3 }),
  rec("L17", "LEAD_COUNT", "2025-06-01", U("u-ali"), { value: 3 }),
  rec("L18", "UNHEARD_OF", "2026-03-17", U("u-ali"), { value: 3 }),
  rec("L19", "LEAD_COUNT", "2026-03-18", U("u-ali"), { value: 3, asOf: "2026-01-01T00:00:00Z" }),
  rec("L20", "LEAD_COUNT", "2026-03-18", U("u-ali"), { value: 3, status: "incomplete" }),
  rec("S1", "AD_SPEND", "2026-05-31", C("acc-1", "camp-ali"), { value: "1000", currency: "INR" }),
  rec("S2", "AD_SPEND", "2026-06-01", C("acc-1", "camp-ali"), { value: "1000", currency: "INR" }),
  rec("S3", "AD_SPEND", "2026-06-02", C("acc-1", "camp-x"), { value: "250.75", currency: "AED" }),
  rec("S4", "AD_SPEND", "2026-06-02", C("acc-unknown", "c"), { value: "10", currency: "AED" }),
  rec("S5", "AD_SPEND", "2026-06-02", C("acc-1", "camp-x"), { value: "10", currency: "XYZ" }),
  rec("S6", "AD_SPEND", "2026-06-02", C("acc-1", "camp-x"), { value: "10", currency: "EUR" }),
  rec("S7", "AD_SPEND", "2026-06-03", C("acc-1", "camp-x"), { value: "10.005", currency: "AED" }),
  rec("R1", "QUALIFIED_LEAD_RATE", "2026-03-20", U("u-ali"), { numerator: 4, denominator: 10 }),
  rec("R2", "QUALIFIED_LEAD_RATE", "2026-03-21", U("u-ali"), { numerator: 0, denominator: 0 }),
  rec("R3", "QUALIFIED_LEAD_RATE", "2026-03-22", U("u-ali"), { numerator: 3, denominator: null }),
  rec("F1", "BRANCH_FOOTFALL", "2026-03-20", { kind: "ORG", orgKind: "BRANCH", value: "Dubai Marina" }, { value: 40 }),
  rec("F2", "BRANCH_FOOTFALL", "2026-03-20", { kind: "ORG", orgKind: "BRANCH", value: "Unheard Branch" }, { value: 40 }),
  rec("L21", "LEAD_COUNT", "2026-03-19", U("u-ali"), { value: 6, dimensions: { brand: "delta-kids" } }),
  rec("L22", "LEAD_COUNT", "2026-03-19", U("u-nh2", "nohist@e2e-test.com"), { value: 2 }),
];
const total = standin.records.length;
standin.hits = [];
const b1 = await S.collect(await accOf(dsAdmin), src._id, { mode: "FULL" });
eq(`every record was fetched, ${Math.ceil(total / 3)} pages of 3`, [b1.status, b1.counts.fetched, b1.counts.pages], ["COMPLETE", total, Math.ceil(total / 3)]);
const pageHits = standin.hits.filter((h) => h.path === "/records").map((h) => h.at);
const gaps = pageHits.slice(1).map((t, i) => t - pageHits[i]);
check("pages were rate-limited (600 a minute: ~100 ms apart, measured on arrival)", gaps.every((g) => g >= 80) && gaps.reduce((a, b) => a + b, 0) / gaps.length >= 95, JSON.stringify(gaps));
eq("the source's count reconciles with what was collected", [b1.reconciliation.supported, b1.reconciliation.sourceCount, b1.reconciliation.matched], [true, total, true]);
const obs = async (id: string) => M.DpmsObservation.findOne({ sourceRecordId: id }).sort({ revision: -1 }).lean();
const x = async (id: string) => (await M.DpmsDataException.findOne({ sourceRecordId: id }).lean())?.kind ?? null;
eq("a value is stored exactly, with its employee, assignment, company, department and permanent team", await obs("L1").then((o) => [o?.value, o?.quality, o?.hrmsId, String(o?.company), String(o?.department), String(o?.team), !!o?.assignment]), ["7", "VALID", "ali", String(coA._id), String(sales._id), String(teamPerm._id), true]);
eq("a genuine zero is ZERO, not missing", await obs("L2").then((o) => [o?.value, o?.quality]), ["0", "ZERO"]);
eq("a missing value stays missing: no zero is invented", await obs("L3").then((o) => [o?.value, o?.quality]), [null, "MISSING"]);
eq("a value that isn't a number is INVALID, stored without a value, and set aside", [await obs("L5").then((o) => [o?.value, o?.quality]), await x("L5")], [[null, "INVALID"], "INVALID_VALUE"]);
eq("an unknown id with one matching email is proposed for a person to verify, never used yet", [await x("L6"), (await M.DpmsSourceIdentity.findOne({ externalId: "u-new" }).lean())?.status], ["IDENTITY_AWAITING_VERIFICATION", "PROPOSED"]);
eq("an email shared by two employees matches nobody", await x("L7"), "AMBIGUOUS_EMPLOYEE");
eq("an id nobody can place is unmatched (never matched by name)", await x("L8"), "UNMATCHED_EMPLOYEE");
eq("a figure in different units is set aside, never combined", await x("L9"), "UNIT_MISMATCH");
eq("the organization is the one on the event day: Eve in Academy in May, Bangalore in July", [String((await obs("L10"))?.company), String((await obs("L11"))?.company)], [String(coA._id), String(coB._id)]);
eq("the day is the company's: 19:00 UTC is the 10th in Dubai and the 11th in Kolkata", [(await obs("L13"))?.day, (await obs("L12"))?.day], ["2026-03-10", "2026-03-11"]);
eq("…with each company's time zone recorded", [(await obs("L13"))?.timeZone, (await obs("L12"))?.timeZone], ["Asia/Dubai", "Asia/Kolkata"]);
eq("a Saturday isn't a working day (default weekend Saturday–Sunday)", [(await obs("L5"))?.businessDay, (await obs("L1"))?.businessDay], [false, true]);
eq("what the source says doesn't apply is NOT_APPLICABLE", await obs("L14").then((o) => [o?.value, o?.quality]), [null, "NOT_APPLICABLE"]);
eq("no date: set aside", await x("L15"), "MISSING_DATE");
eq("an employee with no assignment that day can't be placed", await x("L16"), "NO_ASSIGNMENT");
eq("no metric version in force on the date: set aside", await x("L17"), "METRIC_NOT_IN_FORCE");
eq("an unknown metric: set aside", await x("L18"), "UNKNOWN_METRIC");
eq("a figure the source computed long before is STALE", (await obs("L19"))?.quality, "STALE");
eq("a figure the source says isn't final is INCOMPLETE", (await obs("L20"))?.quality, "INCOMPLETE");
const s1 = await obs("S1"), s2 = await obs("S2");
eq("money keeps its native amount and converts with the rate of its day (31 May at 0.044)", [s1?.native, s1?.base?.amountMinor, s1?.base?.rate, s1?.base?.direction], [{ currency: "INR", amountMinor: 100000 }, 4400, "0.044", "MULTIPLY_BY_BASE_PER_UNIT"]);
eq("…and the next day's rate from 1 June (0.045)", [s2?.base?.amountMinor, s2?.base?.rateDay], [4500, "2026-06-01"]);
eq("a campaign's results go to its owner: the person's for camp-ali, the department's for the rest", [(await obs("S1"))?.entityType, (await obs("S3"))?.entityType, String((await obs("S3"))?.entity)], ["EMPLOYEE", "DEPARTMENT", String(sales._id)]);
eq("reporting-currency money needs no rate", [(await obs("S3"))?.base?.amountMinor, (await obs("S3"))?.base?.direction], [25075, "SAME_CURRENCY"]);
eq("a campaign with no owner is set aside", await x("S4"), "UNMAPPED_CAMPAIGN");
eq("an unknown currency is set aside, never treated as AED", await x("S5"), "UNKNOWN_CURRENCY");
eq("no rate in force on the day: set aside, never converted at another day's rate", await x("S6"), "NO_EXCHANGE_RATE");
eq("more precision than the currency has is INVALID", (await obs("S7"))?.quality, "INVALID");
eq("a ratio keeps its numerator and denominator", await obs("R1").then((o) => [o?.numerator, o?.denominator, o?.value]), ["4", "10", "0.4"]);
eq("0 of 0 is not a ratio of zero: NOT_APPLICABLE", await obs("R2").then((o) => [o?.value, o?.quality]), [null, "NOT_APPLICABLE"]);
eq("a missing denominator is MISSING", (await obs("R3"))?.quality, "MISSING");
eq("a mapped branch's figure goes to its company, with the branch named", await obs("F1").then((o) => [o?.entityType, String(o?.company), o?.dimensions.branch]), ["COMPANY", String(coA._id), "Dubai Marina"]);
eq("an unmapped branch is set aside", await x("F2"), "UNMAPPED_ORG");
eq("a mapped brand is carried on the figure", (await obs("L21"))?.dimensions.brand, "Delta Kids");
eq("with records set aside, the batch isn't ready", [b1.readiness, b1.readinessReasons.some((r) => /set aside/.test(r))], ["NOT_READY", true]);
eq("…and nothing from it counts officially yet", (await Q.officialObservations({ metric: "LEAD_COUNT", from: "2026-01-01", to: "2026-12-31" })).length, 0);
eq("its rows are staged, not committed", await M.DpmsObservation.countDocuments({ batch: b1._id, commitSeq: { $ne: null } }), 0);

step("9. Resolving exceptions, readiness and promotion");
const proposed = (await M.DpmsSourceIdentity.findOne({ externalId: "u-new" }).lean())!;
eq("a proposed identity is verified by a person with mapping rights", (await call("mapper", "POST", `/data/mappings/identity/${proposed._id}/verify`, { reason: "Same person: checked with HR" })).status, 200);
await call("mapper", "POST", `/data/mappings/identity/${(await M.DpmsSourceIdentity.findOne({ externalId: "u-nh2" }).lean())!._id}/verify`, { reason: "Same person: checked with HR" });
await camp({ adAccountId: "acc-unknown", ownerType: "COMPANY", owner: String(coA._id) });
const rp = data<{ resolved: number; batch: { readiness: string } }>(await call("dsadmin", "POST", `/data/batches/${b1._id}/reprocess`));
eq("reprocessing places what the new mappings now explain (L6, S4)", [rp.resolved, (await obs("L6"))?.quality, (await obs("S4"))?.quality], [2, "VALID", "VALID"]);
eq("a record that fails again for a new reason gets a new exception saying so; the old one is closed with a note", [(await M.DpmsDataException.find({ sourceRecordId: "L22" }).sort({ createdAt: 1 }).lean()).map((e) => [e.kind, e.status])], [[["IDENTITY_AWAITING_VERIFICATION", "RESOLVED"], ["NO_ASSIGNMENT", "OPEN"]]]);
eq("invalid values aren't reprocessed: a person decides", (await M.DpmsDataException.findOne({ sourceRecordId: "L5" }).lean())?.status, "OPEN");
eq("ignoring needs the approval permission", (await call("dsadmin", "POST", `/data/exceptions/${(await M.DpmsDataException.findOne({ sourceRecordId: "L5" }).lean())!._id}/ignore`, { reason: "Typo at source" })).status, 403);
const open = await M.DpmsDataException.find({ batch: b1._id, status: "OPEN" }).lean();
for (const o of open) await call("approver", "POST", `/data/exceptions/${o._id}/ignore`, { reason: "Checked: excluded from this batch" });
const b1r = (await M.DpmsCollectionBatch.findById(b1._id).lean())!;
eq("with every exception resolved or ignored, the batch is READY and promoted", [b1r.readiness, !!b1r.promotedAt], ["READY", true]);
eq("A5: the batch counts as a collection, but LEAD_COUNT had records excluded, so it isn't official yet", [b1r.metricCoverage.find((c) => c.metric === "LEAD_COUNT")?.status, (await Q.officialObservations({ metric: "LEAD_COUNT", from: "2026-01-01", to: "2026-12-31" })).length], ["INCOMPLETE", 0]);
check("…the excluded counts and reasons are recorded per metric", (b1r.metricCoverage.find((c) => c.metric === "LEAD_COUNT")?.excluded ?? 0) > 0 && Object.keys(b1r.metricCoverage.find((c) => c.metric === "LEAD_COUNT")?.reasons ?? {}).length > 0);
eq("whoever collected it can't accept the gap", (await call("dsadmin", "POST", `/data/batches/${b1._id}/coverage/LEAD_COUNT/accept`, { reason: "Good enough for me" })).status, 403);
eq("an approver accepts it, with a reason", (await call("approver", "POST", `/data/batches/${b1._id}/coverage/LEAD_COUNT/accept`, { reason: "Excluded rows checked: test users and bad source rows" })).status, 200);
eq("…only that metric's coverage changes; the others keep theirs", (await M.DpmsCollectionBatch.findById(b1._id).lean())!.metricCoverage.map((c) => [c.metric, c.status]), b1r.metricCoverage.map((c) => [c.metric, c.metric === "LEAD_COUNT" ? "ACCEPTED" : c.status]));
const official = await Q.officialObservations({ metric: "LEAD_COUNT", from: "2026-01-01", to: "2026-12-31" });
eq("official data holds only VALID and genuine ZERO values", [...new Set(official.map((o) => o.quality))].sort(), ["VALID", "ZERO"]);
check("…never missing, invalid, stale, incomplete or not-applicable ones", !official.some((o) => ["L3", "L5", "L14", "L19", "L20"].includes(o.sourceRecordId)));

step("10. Repeats, duplicates and corrections");
const before10 = await M.DpmsObservation.countDocuments({});
const b2 = await S.collect(await accOf(dsAdmin), src._id, { mode: "FULL" });
eq("collecting the same data again counts nothing twice", [b2.counts.staged, b2.counts.corrected, await M.DpmsObservation.countDocuments({}) - before10], [0, 0, 0]);
eq("…every placeable record is recognised as unchanged", b2.counts.unchanged >= 20, true);
standin.records = standin.records.map((r) => (r.sourceRecordId === "L1" ? { ...r, value: 9, sourceUpdatedAt: "2026-11-01T00:00:00Z" } : r));
for (const o of await M.DpmsDataException.find({ status: "OPEN" }).lean()) await call("approver", "POST", `/data/exceptions/${o._id}/ignore`, { reason: "Known from the first batch" });
const b3 = await S.collect(await accOf(dsAdmin), src._id, { mode: "INCREMENTAL" });
eq("an incremental collection fetches only what changed since the last complete one", [b3.counts.fetched, b3.counts.corrected], [1, 1]);
const l1 = await M.DpmsObservation.find({ sourceRecordId: "L1" }).sort({ revision: 1 }).lean();
eq("a correction is a new revision; the old one is kept, superseded at the correction's commit", l1.map((o) => [o.revision, o.value, o.supersededAtSeq === l1[1].commitSeq, o.supersededAtSeq]), [[1, "7", true, l1[1].commitSeq], [2, "9", false, null]]);
const histL1 = data<{ revision: number }[]>(await call("dsadmin", "GET", `/data/observations/${l1[1]._id}/history`));
eq("the correction history is readable", histL1?.map((h) => h.revision), [1, 2]);
standin.records.push(rec("D1", "LEAD_COUNT", "2026-03-25", U("u-ali"), { value: 2, sourceUpdatedAt: "2026-11-02T00:00:00Z" }), rec("D1", "LEAD_COUNT", "2026-03-25", U("u-ali"), { value: 2, sourceUpdatedAt: "2026-11-02T00:00:00Z" }));
standin.records.push(rec("D2", "LEAD_COUNT", "2026-03-26", U("u-ali"), { value: 2, sourceUpdatedAt: "2026-11-02T00:00:00Z" }), rec("D2", "LEAD_COUNT", "2026-03-26", U("u-ali"), { value: 5, sourceUpdatedAt: "2026-11-02T00:00:00Z" }));
const b4 = await S.collect(await accOf(dsAdmin), src._id, { mode: "INCREMENTAL" });
eq("an identical repeat in one batch is a duplicate; two different versions are set aside", [b4.counts.duplicates, await x("D2")], [1, "DUPLICATE_CONFLICT"]);
const { visibleAt, visibleSeq } = await import("../services/dpms/data/commit.js");
check("one visible row per record, always", (await M.DpmsObservation.aggregate([{ $match: visibleAt(await visibleSeq()) }, { $group: { _id: { s: "$source", m: "$metric", r: "$sourceRecordId" }, n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }])).length === 0);

step("11. Failures, retries and reconciliation");
for (const o of await M.DpmsDataException.find({ status: "OPEN" }).lean()) await call("approver", "POST", `/data/exceptions/${o._id}/ignore`, { reason: "Excluded" });
standin.records.push(rec("N1", "LEAD_COUNT", "2026-03-27", U("u-ali"), { value: 1, sourceUpdatedAt: "2026-11-03T00:00:00Z" }));
// A4: b4 didn't reconcile (the source counted its repeated row), so it never counted, and the cursor stayed before it.
eq("A4: a batch that never became ready doesn't move the cursor", [(await M.DpmsCollectionBatch.findById(b4._id).lean())!.readiness, (await M.DpmsDataSource.findById(src._id).lean())!.cursor.since?.toISOString()], ["NOT_READY", "2026-11-01T00:00:00.000Z"]);
// The source fixes its repeated rows; the next incremental collection reads b4's records again, with N1.
standin.records = standin.records.filter((r, i, all) => !["D1", "D2"].includes(r.sourceRecordId) || all.findIndex((x) => x.sourceRecordId === r.sourceRecordId) === i);
standin.failNext = 2;
const b5 = await S.collect(await accOf(dsAdmin), src._id, { mode: "INCREMENTAL" });
eq("a page that fails twice is retried (up to 2 retries) and the batch completes", [b5.status, b5.counts.retries, b5.readiness], ["COMPLETE", 2, "READY"]);
eq("A4: …and b4's records weren't lost: the replay brought D1 and D2 in, and the cursor moved past them", [b5.counts.fetched, !!(await obs("D1")), (await M.DpmsDataSource.findById(src._id).lean())!.cursor.since?.toISOString()], [3, true, "2026-11-03T00:00:00.000Z"]);
const cursorBefore = (await M.DpmsDataSource.findById(src._id).lean())!.cursor.since;
standin.records.push(rec("N2", "LEAD_COUNT", "2026-03-28", U("u-ali"), { value: 8, sourceUpdatedAt: "2026-11-04T00:00:00Z" }));
standin.failNext = 3;
const b6 = await S.collect(await accOf(dsAdmin), src._id, { mode: "INCREMENTAL" });
eq("a source that keeps failing: the batch FAILED and is REJECTED", [b6.status, b6.readiness], ["FAILED", "REJECTED"]);
check("…its error says what happened, without the credential", /500/.test(b6.error) && !b6.error.includes("s3cr3t"), b6.error);
eq("…and incremental collection will start again from where it was", String((await M.DpmsDataSource.findById(src._id).lean())!.cursor.since), String(cursorBefore));
// The first page now carries a correction (L3 gets a value), then the second page fails.
standin.records = standin.records.map((r) => (r.sourceRecordId === "L3" ? { ...r, value: 4, sourceUpdatedAt: "2026-11-05T00:00:00Z" } : r));
standin.failAtCursor = "3";
const b7 = await S.collect(await accOf(dsAdmin), src._id, { mode: "FULL" });
eq("a failure after the first page: PARTIAL, not ready", [b7.status, b7.readiness], ["PARTIAL", "NOT_READY"]);
eq("…and its correction counts for nothing: L3 is still missing, as before", [(await M.DpmsObservation.findOne({ sourceRecordId: "L3", ...visibleAt(await visibleSeq()) }).lean())?.quality, await M.DpmsObservation.countDocuments({ sourceRecordId: "L3", state: "STAGED" })], ["MISSING", 1]);
standin.failAtCursor = null;
eq("a partial batch can be rejected by an approver; its staged rows are discarded", (await call("approver", "POST", `/data/batches/${b7._id}/reject`, { reason: "Incomplete collection" })).status, 200);
eq("…they are DISCARDED, not deleted", await M.DpmsObservation.countDocuments({ batch: b7._id, state: "DISCARDED" }) > 0, true);
standin.countOverride = 999;
const b8 = await S.collect(await accOf(dsAdmin), src._id, { mode: "INCREMENTAL" });
eq("a count that doesn't reconcile keeps the batch from counting", [b8.status, b8.reconciliation.matched, b8.readiness], ["COMPLETE", false, "NOT_READY"]);
standin.countOverride = null;
eq("a READY batch can't be rejected (corrections come as new batches)", (await call("approver", "POST", `/data/batches/${b5._id}/reject`, { reason: "Changed my mind" })).status, 409);
standin.redirect = true;
const b9 = await S.collect(await accOf(dsAdmin), src._id, { mode: "FULL" });
eq("a source that redirects fails, and the redirect's target is never contacted", [b9.status, evilHits], ["FAILED", before]);
standin.redirect = false;

step("12. One collection at a time");
const two = await Promise.allSettled([S.collect(await accOf(dsAdmin), src._id, { mode: "INCREMENTAL" }), S.collect(await accOf(dsAdmin), src._id, { mode: "INCREMENTAL" })]);
eq("two at once: one collects, the other is refused", two.map((r) => (r.status === "fulfilled" ? "ran" : (r.reason as { statusCode?: number }).statusCode)).sort(), [409, "ran"]);
await M.DpmsCollectionBatch.create({ tenant: T, batchId: "B-STALE", source: src._id, sourceCode: src.code, sourceVersion: 1, mode: "FULL", trigger: "MANUAL", status: "RUNNING", startedAt: new Date(Date.now() - 3_600_000), heartbeatAt: new Date(Date.now() - 3_600_000) });
const b10 = await S.collect(await accOf(dsAdmin), src._id, { mode: "INCREMENTAL" });
eq("a lock abandoned for over 15 minutes is closed as failed, and collection goes on", [b10.status, (await M.DpmsCollectionBatch.findOne({ batchId: "B-STALE" }).lean())?.status], ["COMPLETE", "FAILED"]);

step("13. Historical backfill");
eq("a backfill needs its dates", await throwsWith(() => S.collect(null, src._id, { mode: "BACKFILL" }), 422), true);
await call("dsadmin", "PUT", `/data/sources/${src._id}`, { sync: { backfillMaxDays: 60 }, expectedRevision: (await M.DpmsDataSource.findById(src._id).lean())!.revision, reason: "Limit backfills" });
eq("…and stays within the source's limit", await throwsWith(() => S.collect(null, src._id, { mode: "BACKFILL", from: "2026-01-01", to: "2026-12-31" }), 422), true);
const cursorBf = String((await M.DpmsDataSource.findById(src._id).lean())!.cursor.since);
const b11 = await S.collect(null, src._id, { mode: "BACKFILL", from: "2026-03-10", to: "2026-03-12" });
eq("a backfill fetches only its window", [b11.status, b11.counts.fetched], ["COMPLETE", standin.records.filter((r) => r.eventAt && Date.parse(r.eventAt) >= Date.parse("2026-03-10T00:00:00+04:00") && Date.parse(r.eventAt) < Date.parse("2026-03-12T00:00:00+04:00")).length]);
eq("…and doesn't move incremental collection", String((await M.DpmsDataSource.findById(src._id).lean())!.cursor.since), cursorBf);

step("14. CSV import: a second person verifies");
const csvSrc = data<Src>(await newSource("dsadmin", { name: "Spend sheet uploads", code: "SPEND-CSV", adapterKey: "csv-file", connectionType: "FILE_IMPORT", sourceSystem: "DEMO_CRM", authorizedScopeType: "GROUP", config: {} }));
await call("dsadmin", "POST", `/data/sources/${csvSrc._id}/status`, { status: "active", reason: "For the check" });
eq("a file not in the template is refused", (await call("dsadmin", "POST", `/data/sources/${csvSrc._id}/import`, { fileName: "x.csv", csv: "name,amount\nAli,3" })).status, 422);
const csv = ["record_id,metric,date,subject_type,subject_id,ad_account,campaign,value,currency,evidence",
  "C1,AD_SPEND,2026-06-10,CAMPAIGN,,acc-1,camp-x,\"1,250.50\",AED,invoice 77",
  "C2,AD_SPEND,2026-06-10,CAMPAIGN,,acc-1,camp-x,=1+1,AED,formula",
  "C3,LEAD_COUNT,2026-06-10,USER,u-ali,,,4,,"].join("\n");
const imp = await call("dsadmin", "POST", `/data/sources/${csvSrc._id}/import`, { fileName: "june-spend.csv", csv });
type Batch = { _id: string; readiness: string; counts: { fetched: number } };
eq("an upload is read, and its formula-looking value is INVALID, never evaluated", [imp.status, data<Batch>(imp)?.counts.fetched, (await obs("C2"))?.quality], [201, 3, "AWAITING_VERIFICATION"]);
const impB = data<Batch>(imp);
for (const o of await M.DpmsDataException.find({ batch: impB._id, status: "OPEN" }).lean()) await call("approver", "POST", `/data/exceptions/${o._id}/ignore`, { reason: "Bad cell in the sheet" });
eq("uploaded data waits for a second person", (await M.DpmsCollectionBatch.findById(impB._id).lean())?.readiness, "AWAITING_VERIFICATION");
eq("…while waiting, its rows are AWAITING_VERIFICATION", (await obs("C1"))?.quality, "AWAITING_VERIFICATION");
eq("whoever uploaded it can't verify it", (await call("dsadmin", "POST", `/data/batches/${impB._id}/verify`, { reason: "Looks right" })).status, 403);
eq("somebody whose own figures are in it can't verify it either", (await call("aliuser", "POST", `/data/batches/${impB._id}/verify`, { reason: "Looks right" })).status, 403);
const ver = await call("approver", "POST", `/data/batches/${impB._id}/verify`, { reason: "Matches the June invoices" });
eq("an independent approver verifies it: READY", [ver.status, data<Batch>(ver)?.readiness], [200, "READY"]);
eq("…and its rows take their own quality: 1,250.50 AED exactly", await obs("C1").then((o) => [o?.quality, o?.base?.amountMinor, o?.state]), ["VALID", 125050, "COMMITTED"]);

step("15. Hand entry");
const manSrc = data<Src>(await newSource("dsadmin", { name: "Branch footfall sheet", code: "FOOTFALL-HAND", adapterKey: "manual-entry", connectionType: "MANUAL", sourceSystem: "DEMO_CRM", authorizedScopeType: "COMPANY", authorizedScope: String(coA._id), config: {} }));
await call("dsadmin", "POST", `/data/sources/${manSrc._id}/status`, { status: "active", reason: "For the check" });
const ent = await call("dsadmin", "POST", `/data/sources/${manSrc._id}/manual`, { records: [{ sourceRecordId: "M1", metric: "BRANCH_FOOTFALL", eventAt: "2026-06-11", subject: { kind: "ORG", orgKind: "BRANCH", value: "dubai marina" }, value: 55 }] });
eq("figures typed in wait for approval", [ent.status, data<Batch>(ent)?.readiness], [201, "AWAITING_VERIFICATION"]);
const ent2 = await call("dsadmin", "POST", `/data/sources/${manSrc._id}/manual`, { records: [{ sourceRecordId: "M2", metric: "LEAD_COUNT", eventAt: "2026-06-11", subject: { kind: "USER", externalId: "u-dan" }, value: 5 }] });
eq("a company source refuses a figure for another company (out of scope)", [(await M.DpmsDataException.findOne({ sourceRecordId: "M2" }).lean())?.kind, await M.DpmsObservation.countDocuments({ sourceRecordId: "M2" })], ["OUT_OF_SCOPE", 0]);
void ent2;
eq("an approver approves the typed-in figures", data<Batch>(await call("approver", "POST", `/data/batches/${data<Batch>(ent)._id}/verify`, { reason: "Counted at the door" }))?.readiness, "READY");

step("16. Reading collected data, cut to each reader's access");
type ObsList = { items: { sourceRecordId: string; companyName: string; official: boolean }[]; total: number };
const seen = async (who: string, qs = "") => data<ObsList>(await call(who, "GET", `/data/observations?metric=LEAD_COUNT${qs}`));
const forSales = await seen("salesreader");
const forAll = await seen("approver");
check("a Sales reader sees Sales figures only (no Bangalore), filtered in the database", forSales.items.length > 0 && forSales.items.every((i) => i.companyName === "Academy") && forSales.total < forAll.total, JSON.stringify(forSales.items.map((i) => i.sourceRecordId)));
eq("…Eve's May figure (in Sales then) but not her July one (Bangalore)", [forSales.items.some((i) => i.sourceRecordId === "L10"), forSales.items.some((i) => i.sourceRecordId === "L11")], [true, false]);
const forB = await seen("coadminb");
check("Bangalore's admin sees Bangalore's figures only", forB.items.length > 0 && forB.items.every((i) => i.companyName === "Bangalore"), JSON.stringify(forB.items.map((i) => i.sourceRecordId)));
eq("somebody without data.view sees nothing", (await call("nobody", "GET", "/data/observations")).status, 403);
eq("official=true shows only what counts", (await seen("approver", "&official=true")).items.every((i) => i.official), true);
eq("a company admin sees only their company's sources", data<{ code: string }[]>(await call("coadmina", "GET", "/data/sources")).map((s) => s.code), ["SRC-FOOTFALL-HAND"]);
eq("another company's source is 'not found'", (await call("coadminb", "GET", `/data/sources/${manSrc._id}`)).status, 404);
const batchForA = data<{ observations: unknown[]; hiddenObservations: number }>(await call("salesreader", "GET", `/data/batches/${b1._id}`));
eq("a batch's detail needs datasource.view", batchForA, undefined);
const detail = data<{ hiddenObservations: number }>(await call("coadminb", "GET", `/data/batches/${data<Batch>(ent)._id}`));
eq("…and another company's batch is 'not found'", detail, undefined);

step("17. Security: impersonation, audit and immutability");
users.imp = { id: dsAdmin.id, email: dsAdmin.email, token: signAccessToken({ adminId: dsAdmin.id, email: dsAdmin.email, role: "member", impersonatedBy: { id: sec.id, email: sec.email } } as never) };
eq("while viewing as somebody else, sources can be read", (await call("imp", "GET", "/data/sources")).status, 200);
eq("…but nothing collected, changed or imported", [(await call("imp", "POST", `/data/sources/${src._id}/collect`, { mode: "FULL" })).status, (await call("imp", "POST", "/data/currency/rates", rateBody({ currency: "USD", basePerUnit: "3.7", effectiveFrom: "2026-04-01" }))).status], [403, 403]);
const trail = await M.DpmsAudit.find({ entityType: { $in: ["data_source", "metric", "mapping", "currency", "batch", "data_exception"] } }).lean();
const acts = new Set(trail.map((a) => a.action));
for (const a of ["source.created", "source.updated", "source.status_changed", "source.credential_changed", "source.connection_tested", "metric.published", "mapping.verified", "mapping.proposed", "rate.added", "batch.started", "batch.finished", "batch.uploaded", "batch.verified", "batch.rejected", "batch.reprocessed", "exception.ignored"]) check(`"${a}" is audited`, acts.has(a));
check("the credential's value appears nowhere in the audit or the database", !JSON.stringify(await M.DpmsAudit.find({}).lean()).includes("s3cr3t") && !JSON.stringify(await M.DpmsDataSource.find({}).lean()).includes("s3cr3t") && !JSON.stringify(await M.DpmsCollectionBatch.find({}).lean()).includes("s3cr3t"));
check("observations can't be rewritten or deleted", await (async () => { try { await M.DpmsObservation.updateMany({}, { $set: { value: "0" } }); return false; } catch { /* refused */ } try { await M.DpmsObservation.deleteMany({}); return false; } catch { return true; } })());
check("an observation's value can't be edited", await (async () => { const o = await M.DpmsObservation.findOne({ state: "COMMITTED" }); o!.value = "999"; try { await o!.save(); return false; } catch (e) { return (e as { statusCode?: number }).statusCode === 409; } })());
check("batches, exceptions, rates and sources can't be deleted", await (async () => { for (const m of [M.DpmsCollectionBatch, M.DpmsDataException, M.DpmsExchangeRate, M.DpmsDataSource] as unknown as mongoose.Model<unknown>[]) { try { await m.deleteMany({}); return false; } catch { /* refused */ } } return true; })());

step("18. Schedule, freshness and roles");
await call("dsadmin", "PUT", `/data/sources/${src._id}`, { sync: { schedule: "daily", time: "00:00" }, expectedRevision: (await M.DpmsDataSource.findById(src._id).lean())!.revision, reason: "Daily collection" });
eq("a daily source is due once its time has passed today", (await S.dueSources()).map((s) => s.code), ["SRC-DEMO-HTTP"]);
await S.collect(null, src._id, { trigger: "SCHEDULE" });
eq("…and not again the same day", (await S.dueSources()).length, 0);
eq("collection on schedule is off unless switched on", process.env.DPMS_DATA_WORKER === "true", false);
const list = data<{ code: string; freshness: string; lastReadyAt: string | null }[]>(await call("dsadmin", "GET", "/data/sources"));
eq("a source that delivered a ready batch recently is fresh", list.find((s) => s.code === "SRC-DEMO-HTTP")?.freshness, "fresh");
const ov = data<{ sources: { total: number }; metricsInForce: number }>(await call("dsadmin", "GET", "/data/overview"));
eq("the overview counts sources and metrics in force", [ov.sources.total, ov.metricsInForce], [3, 4]);
await M.DpmsRole.updateOne({ key: "auditor" }, { $set: { permissions: ["org.view", "audit.view", "sync.view", "policy.view"] } });
await M.DpmsRole.updateOne({ key: "hr_admin" }, { $set: { permissions: ["org.view", "perf.employee.view", "assignment.manage", "report.export"], revision: 2, updatedByEmail: "someone@root-test.com" } });
const upg = await authz.upgradeRoleTemplates();
eq("unedited starting roles gain the new permissions; edited ones are only reported", [upg.upgraded.some((u) => u.startsWith("auditor")), upg.edited.some((u) => u.startsWith("hr_admin")), (await role("hr_admin")).permissions.includes("mapping.manage")], [true, true, false]);

server.close();
standinServer.close();
evil.close();
await mongoose.disconnect();
console.log(`\n${failures ? `\x1b[31m${failures} of ${checks} checks failed\x1b[0m` : `\x1b[32mAll ${checks} checks passed\x1b[0m`}`);
process.exit(failures ? 1 : 0);
