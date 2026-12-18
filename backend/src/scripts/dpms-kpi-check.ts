/**
 * Checks the DPMS Task 05 KPI definition and formula engine: exact arithmetic, every formula operator, formula
 * security, units and currency, division by zero, missing versus zero, targets, every scoring method and its slab
 * validation, eligibility, ratio-of-sums aggregation, duplicates, versions and immutability, snapshot reproducibility,
 * permissions and separation of duties, concurrency, audit and performance. Scratch database and a stand-in source on
 * 127.0.0.1 only (dpms-kpi-check.sh). Nothing reaches a real system.
 */
import { createServer } from "node:http";
import express from "express";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(e2e|scratch)/.test(uri)) { console.error("Refusing to run: scratch database only. Run ./scripts/dpms-kpi-check.sh."); process.exit(1); }
const API_PORT = Number(process.env.E2E_API_PORT), STANDIN_PORT = Number(process.env.DPMSDATA_STANDIN_PORT);
if (!API_PORT || !STANDIN_PORT || process.env.DPMS_AUTHZ_MODE !== "grants") { console.error("Refusing to run: run ./scripts/dpms-kpi-check.sh."); process.exit(1); }

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const step = (n: string) => console.log(`\n\x1b[1m${n}\x1b[0m`);
const eq = (label: string, got: unknown, want: unknown) => check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
const status = async (fn: () => Promise<unknown>) => { try { await fn(); return 200; } catch (e) { return (e as { statusCode?: number }).statusCode ?? 500; } };
const problemsOf = async (fn: () => Promise<unknown>) => { try { await fn(); return []; } catch (e) { return ((e as { problems?: { message: string }[] }).problems ?? []).map((p) => p.message); } };

await mongoose.connect(uri);
await mongoose.connection.dropDatabase();
const M = await import("../models/dpms/index.js");
const { AdminUser } = await import("../models/AdminUser.js");
const authz = await import("../services/dpms/authz/admin.js");
const E = await import("../services/dpms/authz/engine.js");
const R = await import("../services/dpms/data/registry.js");
const S = await import("../services/dpms/data/sync.js");
const MP = await import("../services/dpms/data/mappings.js");
const C = await import("../services/dpms/data/commit.js");
const A = await import("../services/dpms/data/adapters.js");
const Dm = await import("../services/dpms/kpi/decimal.js");
const F = await import("../services/dpms/kpi/formula.js");
const SC = await import("../services/dpms/kpi/scoring.js");
const TG = await import("../services/dpms/kpi/targets.js");
const EL = await import("../services/dpms/kpi/eligibility.js");
const K = await import("../services/dpms/kpi/service.js");
const { signAccessToken } = await import("../utils/jwt.js");
const { default: dpmsRoutes } = await import("../routes/dpmsRoutes.js");
const { errorHandler } = await import("../middleware/errorHandler.js");
for (const m of M.DPMS_MODELS) await (m as unknown as mongoose.Model<unknown>).syncIndexes();
await authz.seedRoleTemplates();
await R.ensureDataDefaults();
const T = process.env.DPMS_TENANT ?? "e2e";
const longAgo = new Date("2024-01-01T00:00:00Z"), now = new Date();

/* ── Organization, people, access ─────────────────────────────────────────── */
const unit = (type: string, name: string, sourceId: string) => M.DpmsOrgUnit.create({ tenant: T, sourceSystem: type === "GROUP" ? "dpms" : "hrms", sourceId, type, name, code: name.slice(0, 3).toUpperCase(), status: "active", firstSeenAt: longAgo, lastSeenAt: now, timeZone: "Asia/Dubai" });
const group = await unit("GROUP", "Group", "g");
const coA = await unit("COMPANY", "Academy", "a"), coB = await unit("COMPANY", "Bangalore", "b");
const sales = await unit("DEPARTMENT", "Sales", "ds"), ops = await unit("DEPARTMENT", "Operations", "do");
for (const [c, p] of [[coA, group], [coB, group], [sales, coA], [ops, coB]] as const) await M.DpmsOrgLink.create({ tenant: T, parent: p._id, child: c._id, validFrom: longAgo, validTo: null, isOpen: true, primary: true, recordedAt: now });
const person = async (key: string, co: typeof coA, dept: typeof sales) => {
  const e = await M.DpmsEmployee.create({ tenant: T, sourceSystem: "hrms", sourceId: key, company: co._id, employeeCode: key.toUpperCase(), name: key, email: `${key}@e2e-test.com`, employmentStatus: "active", firstSeenAt: longAgo, lastSeenAt: now });
  await M.DpmsAssignment.create({ tenant: T, employee: e._id, company: co._id, department: dept._id, team: null, validFrom: longAgo, validTo: null, recordedAt: now });
  return e;
};
const e1 = await person("e1", coA, sales), e2 = await person("e2", coA, sales), e3 = await person("e3", coB, ops);
const users: Record<string, { id: string; email: string; token: string }> = {};
const mk = async (key: string) => { const u = await AdminUser.create({ name: key, email: `${key}@root-test.com`, password: "e2e-only-not-a-password-1", role: "member", status: "active" }); users[key] = { id: String(u._id), email: u.email, token: signAccessToken({ adminId: String(u._id), email: u.email, role: "member" } as never) }; return users[key]; };
const role = async (key: string) => (await M.DpmsRole.findOne({ tenant: T, key }).lean())!;
const sec = await mk("sec");
await M.DpmsGrant.create({ tenant: T, principal: sec.id, principalEmail: sec.email, role: (await role("dpms_super_admin"))._id, roleKey: "dpms_super_admin", scopeType: "GROUP", scope: group._id, validFrom: longAgo, reason: "Bootstrap", grantedByEmail: "bootstrap" });
await authz.setAuthzMode("grants", "the check", "Switching on for the KPI check");
const accOf = async (u: { id: string; email: string }) => E.accessFor({ adminId: u.id, email: u.email, role: "member" }, "grants");
const grant = async (to: { id: string }, roleKey: string, scopeType: string, scope: { _id: unknown }) => authz.createGrant(await accOf(sec), { principal: to.id, role: String((await role(roleKey))._id), scopeType, scope: String(scope._id), reason: "Granted for the check" });
const author = await mk("author"); await grant(author, "kpi_admin", "GROUP", group);
const author2 = await mk("author2"); await grant(author2, "kpi_admin", "GROUP", group);
const mgmt = await mk("mgmt"); await grant(mgmt, "group_management", "GROUP", group);
const mgmt2 = await mk("mgmt2"); await grant(mgmt2, "group_management", "GROUP", group);
const authorB = await mk("authorb"); await grant(authorB, "kpi_admin", "COMPANY", coB);
const hod = await mk("hod"); await grant(hod, "department_hod", "DEPARTMENT", sales);
const nobody = await mk("nobody");
await grant(mgmt, "kpi_admin", "GROUP", group); // management can also read data for snapshots
const dataReader = (await authz.createRole(await accOf(sec), { name: "Reader", permissions: ["data.view", "kpi.view", "kpi.test"], scopes: ["GROUP"] })) as { key: string };
await grant(mgmt2, dataReader.key, "GROUP", group);
const revRole = (await authz.createRole(await accOf(sec), { name: "KPI reviewer", permissions: ["kpi.view", "kpi.review"], scopes: ["GROUP"] })) as { key: string };
const rev = await mk("rev"); await grant(rev, revRole.key, "GROUP", group);
const viewer = await mk("viewer");
const testerRole = (await authz.createRole(await accOf(sec), { name: "KPI tester", permissions: ["kpi.view", "kpi.test"], scopes: ["GROUP"] })) as { key: string };
const tester = await mk("tester"); await grant(tester, testerRole.key, "GROUP", group);
await grant(viewer, dataReader.key, "GROUP", group);
const acc = { tester: await accOf(tester), viewer: await accOf(viewer), rev: await accOf(rev), sec: await accOf(sec), a: await accOf(author), a2: await accOf(author2), m: await accOf(mgmt), m2: await accOf(mgmt2), b: await accOf(authorB), hod: await accOf(hod), none: await accOf(nobody) };

/* ── Metrics and collected data (Task 04 engine, stand-in source) ─────────── */
const metric = async (b: Record<string, unknown>) => {
  const m = await R.createMetricDraft(acc.sec, { levels: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"], dataType: "INTEGER", unit: "count", aggregation: "SUM", attribution: "EMPLOYEE", sourceSystem: "KPI_FIX", validation: { maxDecimals: 0 }, ...b }) as unknown as { _id: string };
  await R.publishMetric(acc.sec, String(m._id), { effectiveFrom: "2026-01-01", reason: "For the check" });
};
await metric({ code: "SPEND", name: "Spend", sourceField: "spend", dataType: "MONEY", unit: "money", validation: { maxDecimals: 2 } });
await metric({ code: "LEADS", name: "Leads", sourceField: "leads", businessKeyed: true });
await metric({ code: "SALES", name: "Sales", sourceField: "sales" });
await metric({ code: "HOURS", name: "Hours", sourceField: "hours", dataType: "DECIMAL", unit: "hours", aggregation: "AVERAGE", validation: { maxDecimals: 2 } });
await metric({ code: "RATE", name: "Rate", sourceField: "rate", dataType: "RATIO", unit: "ratio", aggregation: "RATIO_OF_SUMS", numeratorLabel: "a", denominatorLabel: "b" });
await metric({ code: "TEAMONLY", name: "Team only", sourceField: "x", levels: ["COMPANY"] });
for (const e of [e1, e2, e3]) await MP.createIdentity(acc.sec, { sourceSystem: "KPI_FIX", externalId: `u-${e.sourceId}`, employee: String(e._id), reason: "Matched for the check" }, { verify: true });

type Raw = import("../services/dpms/data/adapters.js").RawRecord;
const sets: Record<string, Raw[]> = {};
const server = createServer((rq, rs) => {
  const u = new URL(rq.url ?? "/", `http://127.0.0.1:${STANDIN_PORT}`);
  const [, set, what] = u.pathname.split("/");
  const since = u.searchParams.get("since");
  const all = (sets[set] ?? []).filter((r) => !since || Date.parse(r.sourceUpdatedAt ?? "0") > Date.parse(since));
  rs.writeHead(200, { "Content-Type": "application/json" });
  if (what === "count") return rs.end(JSON.stringify({ count: all.length }));
  if (what === "health") return rs.end("{}");
  const c = Number(u.searchParams.get("cursor") ?? 0), size = Number(u.searchParams.get("pageSize") ?? 500);
  rs.end(JSON.stringify({ records: all.slice(c, c + size), nextCursor: c + size < all.length ? String(c + size) : null }));
});
await new Promise<void>((r) => server.listen(STANDIN_PORT, "127.0.0.1", r));
const ST = `http://127.0.0.1:${STANDIN_PORT}`;
const source = async (code: string, set: string) => {
  const s = await R.createSource(acc.sec, { name: code, code, adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "KPI_FIX", authorizedScopeType: "GROUP", config: { dataset: "http", baseUrl: `${ST}/${set}` }, sync: { pageSize: 500, rateLimitPerMinute: 6000, maxRetries: 0, retryBaseMs: 1, lookbackMinutes: 0 }, reason: "For the check" }) as unknown as { _id: string };
  await R.setSourceStatus(acc.sec, String(s._id), "active", "For the check");
  return String(s._id);
};
const U = (id: string): Raw["subject"] => ({ kind: "USER", externalId: id });
const rec = (id: string, metricCode: string, day: string, who: string, more: Partial<Raw>): Raw => ({ sourceRecordId: id, metric: metricCode, eventAt: `${day}T10:00:00+04:00`, subject: U(who), sourceUpdatedAt: "2026-10-01T00:00:00Z", ...more });
// e1: spend 100, 1 lead (CPL 100); e2: spend 900, 3 leads (CPL 300). Average of CPLs 200; ratio of sums 1000 / 4 = 250.
sets.main = [
  rec("s1", "SPEND", "2026-09-05", "u-e1", { value: "100.00", currency: "AED" }), rec("s2", "SPEND", "2026-09-06", "u-e2", { value: "900.00", currency: "AED" }),
  rec("l1", "LEADS", "2026-09-05", "u-e1", { value: 1, businessKey: A.businessKey("lead", "p1") }),
  rec("l2", "LEADS", "2026-09-06", "u-e2", { value: 1, businessKey: A.businessKey("lead", "p2") }), rec("l3", "LEADS", "2026-09-07", "u-e2", { value: 1, businessKey: A.businessKey("lead", "p3") }), rec("l4", "LEADS", "2026-09-08", "u-e2", { value: 1, businessKey: A.businessKey("lead", "p4") }),
  rec("sa1", "SALES", "2026-09-10", "u-e1", { value: 0 }),
  rec("h1", "HOURS", "2026-09-10", "u-e1", { value: "7.5" }), rec("h2", "HOURS", "2026-09-11", "u-e1", { value: "8.5" }),
  rec("r1", "RATE", "2026-09-10", "u-e1", { numerator: 1, denominator: 4 }), rec("r2", "RATE", "2026-09-11", "u-e2", { numerator: 3, denominator: 4 }),
  rec("b1", "SPEND", "2026-09-05", "u-e3", { value: "5000.00", currency: "AED" }), rec("b2", "LEADS", "2026-09-05", "u-e3", { value: 1, businessKey: A.businessKey("lead", "p9") }),
];
// A second source reporting lead p2 again: counted once.
sets.dup = [rec("x2", "LEADS", "2026-09-06", "u-e2", { value: 1, businessKey: A.businessKey("lead", "p2") })];
const mainSrc = await source("MAIN", "main"), dupSrc = await source("DUP", "dup");
eq("fixture data collected and committed through the Task 04 engine", [(await S.collect(acc.sec, mainSrc, { mode: "FULL" })).readiness, (await S.collect(acc.sec, dupSrc, { mode: "FULL" })).readiness], ["READY", "READY"]);

/* ── API ──────────────────────────────────────────────────────────────────── */
const app = express(); app.use(express.json({ limit: "2mb" })); app.use("/api/v1/dpms", dpmsRoutes); app.use(errorHandler);
const api = createServer(app); await new Promise<void>((r) => api.listen(API_PORT, "127.0.0.1", r));
const call = async (who: string, method: string, path: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/dpms${path}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${users[who].token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ }
  return { status: res.status, body: j as { data?: unknown; problems?: { message: string }[] } | null };
};

/* ══════════════════════════════════════════════════════════════════════════ */

step("1. Exact decimal arithmetic");
eq("0.1 + 0.2 = 0.3 exactly", Dm.str(Dm.add(Dm.dec("0.1"), Dm.dec("0.2"))), "0.3");
eq("multiplication and subtraction are exact", [Dm.str(Dm.mul(Dm.dec("1.005"), Dm.dec("1000"))), Dm.str(Dm.sub(Dm.dec("1"), Dm.dec("0.999")))], ["1005", "0.001"]);
eq("division carries 18 places, rounded once", Dm.str(Dm.div(Dm.dec(1), Dm.dec(3))), "0.333333333333333333");
eq("rounding modes at a tie (2.345 to 2 places)", ["HALF_UP", "HALF_EVEN", "FLOOR", "CEIL"].map((m) => Dm.str(Dm.round(Dm.dec("2.345"), 2, m as "HALF_UP"))), ["2.35", "2.34", "2.34", "2.35"]);
eq("negative ties round away from zero (HALF_UP) and to even (HALF_EVEN)", [Dm.str(Dm.round(Dm.dec("-2.345"), 2, "HALF_UP")), Dm.str(Dm.round(Dm.dec("-2.355"), 2, "HALF_EVEN")), Dm.str(Dm.round(Dm.dec("-2.341"), 2, "FLOOR"))], ["-2.35", "-2.36", "-2.35"]);
eq("fixed display keeps trailing zeros", Dm.fixed(Dm.dec("12.5"), 2), "12.50");
eq("division by zero is refused, never zero", await status(async () => Dm.div(Dm.ONE, Dm.ZERO)), 422);

step("2. Every formula operator (structured expressions, exact)");
const vals: Record<string, string | null> = { A: "10", B: "4", Z: "0", N: null };
const envOf = (direction: "HIGHER" | "LOWER" = "HIGHER", target: string | null = "8"): import("../services/dpms/kpi/formula.js").EvalEnv => ({
  metric: (r) => (vals[r.metric] === undefined ? F.noValue("MISSING", "none") : vals[r.metric] === null ? F.noValue("MISSING", `${r.metric} missing`) : F.valueOf(Dm.dec(vals[r.metric]))),
  target: () => (target === null ? F.noValue("MISSING", "no target") : F.valueOf(Dm.dec(target))),
  direction, kpi: (code) => (code === "OTHER" ? F.valueOf(Dm.dec("42")) : F.noValue("MISSING", "none")),
});
const mt = (metric: string): import("../services/dpms/kpi/formula.js").Node => ({ type: "metric", metric });
const ev = (n: unknown, env = envOf()) => { const r = F.evaluate(n as never, env); return r.value ? Dm.str(r.value) : r.state; };
eq("direct metric value", ev(mt("A")), "10");
eq("constant", ev({ type: "const", value: "2.5" }), "2.5");
eq("addition, subtraction, multiplication, division", [ev({ type: "op", op: "add", left: mt("A"), right: mt("B") }), ev({ type: "op", op: "sub", left: mt("A"), right: mt("B") }), ev({ type: "op", op: "mul", left: mt("A"), right: mt("B") }), ev({ type: "op", op: "div", left: mt("A"), right: mt("B") })], ["14", "6", "40", "2.5"]);
eq("percentage and ratio", [ev({ type: "percent", numerator: mt("B"), denominator: mt("A") }), ev({ type: "ratio", numerator: mt("B"), denominator: mt("A") })], ["40", "0.4"]);
eq("sum, average, minimum, maximum", ["sum", "avg", "min", "max"].map((fn) => ev({ type: "fn", fn, args: [mt("A"), mt("B"), { type: "const", value: "1" }] })), ["15", "5", "1", "10"]);
eq("weighted average (10 @ 1, 4 @ 3 = 5.5)", ev({ type: "wavg", items: [{ value: mt("A"), weight: { type: "const", value: "1" } }, { value: mt("B"), weight: { type: "const", value: "3" } }] }), "5.5");
eq("conditional (if A > B then A else B), with and/or/not", [ev({ type: "if", cond: { type: "cmp", op: "gt", left: mt("A"), right: mt("B") }, then: mt("A"), else: mt("B") }), ev({ type: "if", cond: { type: "and", args: [{ type: "cmp", op: "gt", left: mt("A"), right: mt("B") }, { type: "not", arg: { type: "cmp", op: "eq", left: mt("A"), right: mt("B") } }] }, then: { type: "const", value: "1" }, else: { type: "const", value: "0" } }), ev({ type: "if", cond: { type: "or", args: [{ type: "cmp", op: "lt", left: mt("A"), right: mt("B") }, { type: "cmp", op: "lte", left: mt("A"), right: mt("B") }] }, then: { type: "const", value: "1" }, else: { type: "const", value: "0" } })], ["10", "1", "0"]);
eq("target and target achievement (10 vs 8 = 125%; lower is better 8 ÷ 10 = 80%)", [ev({ type: "target" }), ev({ type: "achievement", actual: mt("A") }), ev({ type: "achievement", actual: mt("A") }, envOf("LOWER"))], ["8", "125", "80"]);
eq("parentheses and nesting ((A + B) × (A − B)) ÷ 2 = 42", ev({ type: "op", op: "div", left: { type: "op", op: "mul", left: { type: "op", op: "add", left: mt("A"), right: mt("B") }, right: { type: "op", op: "sub", left: mt("A"), right: mt("B") } }, right: { type: "const", value: "2" } }), "42");
eq("another KPI's result", ev({ type: "kpi", code: "OTHER" }), "42");
const explained = F.evaluate({ type: "percent", numerator: mt("B"), denominator: mt("A") }, envOf());
check("every step is explained", explained.steps.length === 3 && explained.steps.some((s) => s.text.includes("4 ÷ 10")), JSON.stringify(explained.steps));
eq("a formula reads as text", F.render({ type: "ratio", numerator: { type: "metric", metric: "SPEND", agg: "SUM" }, denominator: mt("LEADS") }), "(SUM(SPEND) ÷ LEADS)");

step("3. Missing is never zero; zero denominators have no result");
eq("a missing input makes the result MISSING, not zero", [ev({ type: "op", op: "add", left: mt("A"), right: mt("N") }), ev({ type: "fn", fn: "sum", args: [mt("N")] })], ["MISSING", "MISSING"]);
eq("a genuine zero is ZERO", F.evaluate(mt("Z"), envOf()).state, "ZERO");
eq("A ÷ 0, 0 ÷ 0 and a zero-denominator percentage are NOT_APPLICABLE, never 0", [ev({ type: "op", op: "div", left: mt("A"), right: mt("Z") }), ev({ type: "ratio", numerator: mt("Z"), denominator: mt("Z") }), ev({ type: "percent", numerator: mt("A"), denominator: mt("Z") })], ["NOT_APPLICABLE", "NOT_APPLICABLE", "NOT_APPLICABLE"]);
eq("achievement against a zero target has no percentage", ev({ type: "achievement", actual: mt("A") }, envOf("HIGHER", "0")), "NOT_APPLICABLE");
eq("a condition on a missing value isn't decided as false", ev({ type: "if", cond: { type: "cmp", op: "gt", left: mt("N"), right: mt("B") }, then: mt("A"), else: mt("B") }), "MISSING");
const flagged = F.evaluate({ type: "op", op: "add", left: mt("A"), right: mt("B") }, { ...envOf(), metric: (r) => (r.metric === "A" ? { value: Dm.dec("10"), state: "STALE", reasons: ["stale"], flags: ["STALE"] } : F.valueOf(Dm.dec("4"))) });
eq("a stale input gives a value marked STALE", [flagged.value && Dm.str(flagged.value), flagged.state], ["14", "STALE"]);

step("4. Validation: structure, units, currency, aggregation, cycles, limits, security");
const env4 = { metrics: new Map([["SPEND", { code: "SPEND", dataType: "MONEY", unit: "money", aggregation: "SUM", additive: true, businessKeyed: false }], ["LEADS", { code: "LEADS", dataType: "INTEGER", unit: "count", aggregation: "SUM", additive: true, businessKeyed: true }], ["RATE", { code: "RATE", dataType: "RATIO", unit: "ratio", aggregation: "RATIO_OF_SUMS", additive: false, businessKeyed: false }], ["SALES", { code: "SALES", dataType: "INTEGER", unit: "count", aggregation: "SUM", additive: true, businessKeyed: false }]]), reportingCurrency: "AED", kpiFormula: (c: string) => ({ X: { type: "kpi", code: "Y" }, Y: { type: "kpi", code: "X" }, OK: { type: "const", value: "1" } } as Record<string, unknown>)[c] as never ?? null, selfCode: "SELF" };
const v4 = (n: unknown) => F.validateFormula(n, env4 as never).problems.map((p) => p.message);
const msg = (n: unknown, re: RegExp) => v4(n).some((m) => re.test(m));
check("an unknown metric is refused", msg(mt("NOPE"), /isn't a metric/));
check("a missing operand is refused", msg({ type: "op", op: "add", left: mt("SPEND") }, /Missing operand/));
check("an unknown operation or part is refused", msg({ type: "op", op: "pow", left: mt("LEADS"), right: mt("LEADS") }, /Unknown operation/) && msg({ type: "eval", code: "1" }, /Unknown part/));
check("money + count is refused", msg({ type: "op", op: "add", left: mt("SPEND"), right: mt("LEADS") }, /Can't add count to money/));
check("money × money is refused", msg({ type: "op", op: "mul", left: mt("SPEND"), right: mt("SPEND") }, /Money multiplied by money/));
check("a constant in another currency can't mix with reporting-currency money", msg({ type: "op", op: "add", left: mt("SPEND"), right: { type: "const", value: "5", unit: "money", currency: "USD" } }, /USD amount/));
check("percentages can't be summed", msg({ type: "fn", fn: "sum", args: [{ type: "percent", numerator: mt("LEADS"), denominator: mt("SALES") }, { type: "percent", numerator: mt("LEADS"), denominator: mt("SALES") }] }, /Percentages can't be summed/));
check("a percentage of unlike units is refused", msg({ type: "percent", numerator: mt("SPEND"), denominator: mt("LEADS") }, /like with like/));
eq("money ÷ count is money per count (CPL)", F.unitText(F.validateFormula({ type: "ratio", numerator: mt("SPEND"), denominator: mt("LEADS") }, env4 as never).unit!), "money per count");
check("averaging a ratio metric is refused (ratio of sums only)", msg({ type: "metric", metric: "RATE", agg: "AVG" }, /ratio of summed parts/));
check("summing a non-additive metric is refused", msg({ type: "metric", metric: "RATE", agg: "SUM" }, /isn't additive/));
check("distinct count needs a business-keyed metric", msg({ type: "metric", metric: "SALES", agg: "DISTINCT_COUNT" }, /no business key/) && !v4({ type: "metric", metric: "LEADS", agg: "DISTINCT_COUNT" }).length);
check("division by the constant zero is refused when building", msg({ type: "op", op: "div", left: mt("LEADS"), right: { type: "const", value: "0" } }, /constant zero/));
check("circular KPI references are refused", msg({ type: "kpi", code: "X" }, /Circular reference/));
check("a reference back to itself is refused", F.validateFormula({ type: "kpi", code: "SELF" }, { ...env4, kpiFormula: (c: string) => (c === "SELF" ? { type: "kpi", code: "SELF" } : null) } as never).problems.some((p) => /Circular|isn't a KPI/.test(p.message)));
let deep: unknown = mt("LEADS"); for (let i = 0; i < 25; i++) deep = { type: "op", op: "add", left: deep, right: mt("LEADS") };
check("nesting deeper than 20 is refused", msg(deep, /Nested more than/));
check("more than 200 parts is refused", msg({ type: "fn", fn: "sum", args: Array.from({ length: 49 }, () => ({ type: "fn", fn: "sum", args: [mt("LEADS"), mt("LEADS"), mt("LEADS"), mt("LEADS")] })) }, /More than 200 parts/));
check("text, code and query operators are never formulas", ["SUM(LEADS); process.exit()", { $where: "1" }, { type: "metric", metric: { $ne: null } }, { constructor: { prototype: { x: 1 } } }, [mt("LEADS")]].every((x) => v4(x).length > 0));
check("evaluation stops at its step limit", await status(async () => F.evaluate(deep as never, { ...envOf(), metric: () => { F.LIMITS.steps = 10; return F.valueOf(Dm.ONE); } })) === 422);
F.LIMITS.steps = 5000;

step("5. Targets");
const tctx = { period: { from: "2026-09-01", to: "2026-09-30", key: "2026-09" }, level: "COMPANY" as const, entityId: null, workingDays: { count: 26, authoritative: false, note: "weekends only" } };
const tv = async (t: unknown) => { const r = await TG.resolveTarget("X", t as never, tctx); return [r.target.value ? Dm.str(r.target.value) : null, r.target.state, r.source]; };
eq("fixed, percentage, minimum and maximum thresholds", [await tv({ type: "FIXED", value: "100" }), await tv({ type: "PERCENTAGE", value: "95" }), await tv({ type: "MIN_THRESHOLD", value: "90" }), await tv({ type: "MAX_THRESHOLD", value: "5" })], [["100", "VALID", "DEFAULT"], ["95", "VALID", "DEFAULT"], ["90", "VALID", "DEFAULT"], ["5", "VALID", "DEFAULT"]]);
eq("range and zero tolerance", [await tv({ type: "RANGE", min: "40", max: "60" }), await tv({ type: "ZERO_TOLERANCE" })], [["40", "VALID", "DEFAULT"], ["0", "ZERO", "DEFAULT"]]);
eq("period-based: the month's own target, else the quarter's, else the default", [await tv({ type: "PERIOD_BASED", value: "1", periods: [{ period: "2026-09", value: "7" }, { period: "2026-Q3", value: "5" }] }), await tv({ type: "PERIOD_BASED", value: "1", periods: [{ period: "2026-Q3", value: "5" }] }), await tv({ type: "PERIOD_BASED", value: "1", periods: [{ period: "2027", value: "5" }] })], [["7", "VALID", "DEFAULT"], ["5", "VALID", "DEFAULT"], ["1", "VALID", "DEFAULT"]]);
eq("working-day adjusted without a holiday calendar is PROVISIONAL", await tv({ type: "WORKING_DAY_ADJUSTED", perWorkingDay: "1" }), ["26", "PROVISIONAL", "DEFAULT"]);
const ft = await TG.resolveTarget("X", { type: "FORMULA", formula: { type: "op", op: "mul", left: mt("A"), right: { type: "const", value: "1.1" } } }, { ...tctx, formulaEnv: { metric: envOf().metric, direction: "HIGHER" } });
eq("formula-based target (A × 1.1 = 11)", ft.target.value && Dm.str(ft.target.value), "11");
const ov = await TG.resolveTarget("X", { type: "FIXED", value: "100" }, tctx, { find: (_c, layer) => (layer === "DEPARTMENT" ? { type: "FIXED", value: "80" } : null) });
eq("the resolver takes the most specific override first (prepared for Task 06)", [ov.target.value && Dm.str(ov.target.value), ov.source], ["80", "OVERRIDE_DEPARTMENT"]);
const tp = (t: unknown, d: string) => TG.targetProblems(t, d).map((p) => p.message).join(" | ");
check("direction must fit the target type; ranges must be ordered; negatives refused", /higher is better/.test(tp({ type: "MIN_THRESHOLD", value: "5" }, "LOWER")) && /above its minimum/.test(tp({ type: "RANGE", min: "6", max: "5" }, "RANGE")) && /negative/.test(tp({ type: "FIXED", value: "-1" }, "HIGHER")) && /given twice/.test(tp({ type: "PERIOD_BASED", periods: [{ period: "2026-09", value: "1" }, { period: "2026-09", value: "2" }] }, "HIGHER")));

step("6. Every scoring method");
const pol = { precision: 2, rounding: "HALF_UP" as const, policyVersionId: "GROUP-V1" };
const sc = (cfg: Record<string, unknown>, value: string | null, target: unknown = { type: "FIXED", value: "100" }, direction: "HIGHER" | "LOWER" | "RANGE" = "HIGHER", extra: Record<string, unknown> = {}) => (async () => {
  const t = await TG.resolveTarget("X", target as never, tctx);
  const r = value === null ? F.noValue("MISSING", "no data") : F.valueOf(Dm.dec(value));
  return SC.score({ maxPoints: "20", minPoints: "0", ...cfg } as never, { result: r, target: t, direction, policy: pol, ...extra });
})();
eq("A. proportional: 85 of 100 → 17 points; capped at the maximum above 100%", [(await sc({ method: "PROPORTIONAL" }, "85")).points, (await sc({ method: "PROPORTIONAL" }, "130")).points, (await sc({ method: "PROPORTIONAL" }, "130")).capped], ["17.00", "20.00", "AT_MAX"]);
const slabCfg = { method: "SLABS", slabs: [{ from: null, to: "50", fromInclusive: true, toInclusive: false, points: "0" }, { from: "50", to: "90", fromInclusive: true, toInclusive: false, points: "10" }, { from: "90", to: null, fromInclusive: true, toInclusive: false, points: "20" }] };
eq("B. slabs at the boundaries: 49.99 → 0, 50 → 10 (inclusive), 89.99 → 10, 90 → 20", await Promise.all(["49.99", "50", "89.99", "90"].map(async (v) => (await sc(slabCfg, v)).points)), ["0.00", "10.00", "10.00", "20.00"]);
eq("…and the slab applied is named", (await sc(slabCfg, "75")).slab?.label, "slab 2");
eq("C. pass or fail (higher, lower, zero tolerance)", [(await sc({ method: "PASS_FAIL" }, "100")).points, (await sc({ method: "PASS_FAIL" }, "99.99")).points, (await sc({ method: "PASS_FAIL" }, "3", { type: "MAX_THRESHOLD", value: "5" }, "LOWER")).points, (await sc({ method: "PASS_FAIL" }, "1", { type: "ZERO_TOLERANCE" }, "LOWER")).points], ["20.00", "0.00", "20.00", "0.00"]);
eq("D. target range: inside full; outside linear over the tolerance; or zero", [(await sc({ method: "RANGE", rangeOutside: "LINEAR", tolerance: "10" }, "50", { type: "RANGE", min: "40", max: "60" }, "RANGE")).points, (await sc({ method: "RANGE", rangeOutside: "LINEAR", tolerance: "10" }, "65", { type: "RANGE", min: "40", max: "60" }, "RANGE")).points, (await sc({ method: "RANGE" }, "61", { type: "RANGE", min: "40", max: "60" }, "RANGE")).points], ["20.00", "10.00", "0.00"]);
eq("E. threshold: below 60% none; 80% halfway; target full", [(await sc({ method: "THRESHOLD", threshold: "60" }, "59")).points, (await sc({ method: "THRESHOLD", threshold: "60" }, "80")).points, (await sc({ method: "THRESHOLD", threshold: "60" }, "100")).points], ["0.00", "10.00", "20.00"]);
eq("E. threshold on a lower-is-better value (late minutes: 240 threshold, 60 target)", [(await sc({ method: "THRESHOLD", basis: "VALUE", threshold: "240" }, "300", { type: "MAX_THRESHOLD", value: "60" }, "LOWER")).points, (await sc({ method: "THRESHOLD", basis: "VALUE", threshold: "240" }, "150", { type: "MAX_THRESHOLD", value: "60" }, "LOWER")).points, (await sc({ method: "THRESHOLD", basis: "VALUE", threshold: "240" }, "30", { type: "MAX_THRESHOLD", value: "60" }, "LOWER")).points], ["0.00", "10.00", "20.00"]);
const condCfg = { method: "CONDITIONAL", rules: [{ when: [{ variable: "ACHIEVEMENT", op: "gte", than: "100" }], scoring: { method: "PASS_FAIL", maxPoints: "20" } }], default: { method: "PROPORTIONAL", maxPoints: "20" } };
eq("F. conditional: the first matching rule, else the default", [(await sc(condCfg, "120")).points, (await sc(condCfg, "60")).points], ["20.00", "12.00"]);
eq("G. verified manual assessment: waits for a second person; self-verification refused", [(await sc({ method: "MANUAL" }, null, { type: "FIXED", value: "1" }, "HIGHER", { manual: { points: "15", enteredBy: "a" } })).state, (await sc({ method: "MANUAL" }, null, { type: "FIXED", value: "1" }, "HIGHER", { manual: { points: "15", enteredBy: "a", verifiedBy: "a" } })).state, (await sc({ method: "MANUAL" }, null, { type: "FIXED", value: "1" }, "HIGHER", { manual: { points: "15", enteredBy: "a", verifiedBy: "b" } })).points, (await sc({ method: "MANUAL" }, null, { type: "FIXED", value: "1" }, "HIGHER", { manual: { points: "25", enteredBy: "a", verifiedBy: "b" } })).state], ["AWAITING_VERIFICATION", "INVALID", "15.00", "INVALID"]);
const chk = { method: "CHECKLIST", checklist: [{ id: "a", label: "Report filed", points: "10", mandatory: true }, { id: "b", label: "Review held", points: "10" }] };
eq("H. checklist: items add up; a missing mandatory item gives no points", [(await sc(chk, null, { type: "FIXED", value: "1" }, "HIGHER", { checked: ["a", "b"] })).points, (await sc(chk, null, { type: "FIXED", value: "1" }, "HIGHER", { checked: ["a"] })).points, (await sc(chk, null, { type: "FIXED", value: "1" }, "HIGHER", { checked: ["b"] })).points], ["20.00", "10.00", "0.00"]);
const comps = new Map([["K1", { points: Dm.dec("8"), maxPoints: Dm.dec("10"), state: "VALID" as const }], ["K2", { points: Dm.dec("5"), maxPoints: Dm.dec("20"), state: "VALID" as const }]]);
eq("I. composite: 60% × 8/10 + 40% × 5/20 = 58% of 20 = 11.6", (await sc({ method: "COMPOSITE", components: [{ kpi: "K1", weight: "60" }, { kpi: "K2", weight: "40" }] }, null, { type: "FIXED", value: "1" }, "HIGHER", { components: comps })).points, "11.60");
eq("a missing result scores nothing (never zero points)", [(await sc({ method: "PROPORTIONAL" }, null)).points, (await sc({ method: "PROPORTIONAL" }, null)).state], [null, "MISSING"]);
eq("stretch: 130% with authorization → capped at 120% of the maximum (24)", [(await sc({ method: "PROPORTIONAL", overachievement: "STRETCH", stretchCapPercent: "120", aboveMaxAuthorization: "POLICY-2026-STRETCH" }, "130")).points, (await sc({ method: "PROPORTIONAL", overachievement: "STRETCH", stretchCapPercent: "120", aboveMaxAuthorization: "POLICY-2026-STRETCH" }, "130")).capped], ["24.00", "AT_STRETCH_CAP"]);
eq("precision and rounding: 1/3 of 20 at 2 places HALF_UP, 0 places FLOOR, 3 places CEIL", [(await sc({ method: "PROPORTIONAL" }, "33.333333")).points, (await sc({ method: "PROPORTIONAL", precision: 0, rounding: "FLOOR" }, "33.333333")).points, (await sc({ method: "PROPORTIONAL", precision: 3, rounding: "CEIL" }, "33.333333")).points], ["6.67", "6", "6.667"]);
eq("minimum points are applied, and never negative", (await sc({ method: "PROPORTIONAL", minPoints: "2" }, "1")).points, "2.00");

step("7. Scoring validation: slabs, caps, impossible scores");
const sp = (c: unknown, d = "HIGHER") => SC.scoringProblems({ maxPoints: "20", ...(c as object) }, { direction: d as "HIGHER", componentKpis: (x) => x === "K1" || x === "K2" }).map((p) => p.message).join(" | ");
const slab = (from: string | null, to: string | null, points = "10", fi = true, ti = false) => ({ from, to, fromInclusive: fi, toInclusive: ti, points });
check("a gap between slabs is refused", /Gap between 50 and 60/.test(sp({ method: "SLABS", slabs: [slab(null, "50"), slab("60", null)] })));
check("overlapping slabs are refused", /Overlaps/.test(sp({ method: "SLABS", slabs: [slab(null, "60"), slab("50", null)] })));
check("a boundary in two slabs, or in none, is refused", /in two slabs/.test(sp({ method: "SLABS", slabs: [slab(null, "50", "1", true, true), slab("50", null)] })) && /in no slab/.test(sp({ method: "SLABS", slabs: [slab(null, "50", "1", true, false), slab("50", null, "2", false)] })));
check("a slab that starts after it ends is refused", /starts after it ends/.test(sp({ method: "SLABS", slabs: [slab(null, "50"), slab("70", "60"), slab("60", null)] })));
check("uncovered high values are refused (the last slab must be open)", /have no slab/.test(sp({ method: "SLABS", slabs: [slab(null, "50"), slab("50", "100")] })));
check("impossible points (above the maximum) and negative points are refused", /more than possible/.test(sp({ method: "SLABS", slabs: [slab(null, null, "25")] })) && /can't be negative/.test(sp({ method: "SLABS", slabs: [slab(null, null, "-1")] })));
check("a stretch above the maximum needs an authorization reference and a cap ≤ 150%", /authorization|policy decision/.test(sp({ method: "PROPORTIONAL", overachievement: "STRETCH", stretchCapPercent: "120" })) && /150%/.test(sp({ method: "PROPORTIONAL", overachievement: "STRETCH", stretchCapPercent: "200", aboveMaxAuthorization: "REF-1" })));
check("minimum points below the maximum and not negative", /below the maximum/.test(sp({ method: "PROPORTIONAL", minPoints: "20" })) && /negative/.test(sp({ method: "PROPORTIONAL", minPoints: "-1" })));
check("a checklist must add up to the maximum; a composite's weights to 100% over published KPIs", /add up to 15/.test(sp({ method: "CHECKLIST", checklist: [{ id: "a", label: "x", points: "15" }] })) && /90%/.test(sp({ method: "COMPOSITE", components: [{ kpi: "K1", weight: "50" }, { kpi: "K2", weight: "40" }] })) && /isn't a published KPI/.test(sp({ method: "COMPOSITE", components: [{ kpi: "K1", weight: "50" }, { kpi: "ZZ", weight: "50" }] })));
check("range scoring needs a within-range direction", /within-range direction/.test(sp({ method: "RANGE" }, "HIGHER")));

step("8. Eligibility: calculation versus official");
const info = (o: Partial<import("../services/dpms/kpi/eligibility.js").InputInfo> = {}) => ({ metric: "LEADS", rows: 50, distinct: 50, excludedByQuality: {}, awaiting: 0, received: 50, placed: 50, fromAcceptedGaps: 0, lastCollectedAt: null, stale: false, ...o });
const el = (o: Partial<import("../services/dpms/kpi/eligibility.js").InputInfo>, r: Partial<import("../services/dpms/kpi/eligibility.js").DataRequirements> = {}, result = F.valueOf(Dm.dec("10"))) => EL.eligibility(result, [info(o)], { ...EL.DEFAULT_REQUIREMENTS, ...r });
eq("complete, fresh, verified data: calculable and officially eligible", [el({}).calculation.eligible, el({}).official.eligible], [true, true]);
eq("accepted coverage gaps don't make a KPI official automatically", [el({ fromAcceptedGaps: 1 }).official.eligible, el({ fromAcceptedGaps: 1 }).official.state], [false, "PROVISIONAL"]);
eq("…unless the KPI allows them, with a reason", el({ fromAcceptedGaps: 1 }, { allowAcceptedGaps: true, allowAcceptedGapsReason: "Gaps are test users" }).official.eligible, true);
eq("insufficient sample, incomplete coverage, stale, awaiting verification", [el({ rows: 5, distinct: 5 }, { minSample: 30 }).official.state, el({ received: 50, placed: 40 }).official.state, el({ stale: true }).official.state, el({ awaiting: 3 }).official.state], ["INSUFFICIENT_SAMPLE", "INCOMPLETE", "STALE", "AWAITING_VERIFICATION"]);
eq("missing: PENDING, NOT_APPLICABLE or BLOCKED as configured — never zero", (["PENDING", "NOT_APPLICABLE", "BLOCK"] as const).map((b) => el({ rows: 0 }, { missingBehaviour: b }, F.noValue("MISSING", "none")).calculation.state), ["MISSING", "NOT_APPLICABLE", "BLOCKED"]);
check("every refusal says why", el({ rows: 5, distinct: 5, stale: true }, { minSample: 30 }).official.reasons.length >= 2);
eq("simulated inputs are never officially eligible", EL.eligibility(F.valueOf(Dm.ONE), [info()], EL.DEFAULT_REQUIREMENTS, { simulated: true }).official.eligible, false);

/* ── KPI definitions through the service ──────────────────────────────────── */
const cplDef = (code: string, more: Record<string, unknown> = {}) => ({
  code, name: `CPL ${code}`, category: "Marketing", owner: "Head of Marketing", levels: ["EMPLOYEE", "DEPARTMENT", "COMPANY", "GROUP"], unit: "money/count",
  formula: { type: "ratio", numerator: { type: "metric", metric: "SPEND" }, denominator: { type: "metric", metric: "LEADS" } },
  direction: "LOWER", target: { type: "FIXED", value: "250" }, scoring: { method: "PROPORTIONAL", maxPoints: "20", minPoints: "0" }, ...more,
});

step("9. Registry: drafts, validation, permissions, concurrency");
const d1 = await K.createKpi(acc.a, cplDef("CPL"));
eq("a valid draft has no problems", [d1.kpi.versionId, d1.kpi.status, d1.problems.length], ["CPL-V1", "draft", 0]);
const bad1 = await K.createKpi(acc.a, cplDef("BAD1", { unit: "count", formula: { type: "op", op: "add", left: { type: "metric", metric: "SPEND" }, right: { type: "metric", metric: "LEADS" } } }));
check("an invalid draft is saved with its problems listed", bad1.problems.length > 0 && bad1.problems.some((p) => /Can't add/.test(p.message)));
check("a metric that can't be read at a KPI level is a problem", (await K.definitionProblems({ ...cplDef("Z"), formula: { type: "metric", metric: "TEAMONLY" }, unit: "count", direction: "HIGHER", target: { type: "FIXED", value: "1" } } as never)).some((p) => /can't be read at employee level/.test(p.message)));
check("cadres are refused (no authoritative master, DEP-04)", (await K.definitionProblems({ ...cplDef("Z"), cadres: ["C1"] } as never)).some((p) => /cadre master/.test(p.message)));
check("ratios can't be summed across people (SUM_OF_RESULTS refused)", (await K.definitionProblems({ ...cplDef("Z"), aggregation: { method: "SUM_OF_RESULTS", weightMetric: null } } as never)).some((p) => /recomputed from the combined numerator/.test(p.message)));
eq("a code is permanent: it can't be created twice", await status(() => K.createKpi(acc.a2, cplDef("CPL"))), 409);
const racing = await Promise.allSettled([K.createKpi(acc.a, cplDef("RACE")), K.createKpi(acc.a2, cplDef("RACE"))]);
eq("two people creating the same code at once: exactly one wins", racing.filter((r) => r.status === "fulfilled").length, 1);
const rev0 = (await M.DpmsKpiVersion.findById(d1.kpi._id).lean())!.revision;
const both = await Promise.allSettled([K.updateDraft(acc.a, String(d1.kpi._id), { description: "one", expectedRevision: rev0 }), K.updateDraft(acc.a2, String(d1.kpi._id), { description: "two", expectedRevision: rev0 })]);
eq("concurrent edits of one draft: one wins, the other is told to reload", both.map((b) => b.status).sort(), ["fulfilled", "rejected"]);
eq("nobody without a grant can create a KPI", await status(() => K.createKpi(acc.none, cplDef("NONE"))), 403);
eq("a company's KPI author can't create a group KPI", await status(() => K.createKpi(acc.b, cplDef("BGROUP"))), 403);
const bk = await K.createKpi(acc.b, cplDef("BLR_CPL", { ownerScopeType: "COMPANY", ownerScope: String(coB._id) }));
eq("…but can create one for their own company", bk.kpi.ownerScopeType, "COMPANY");
eq("cross-company isolation: a department head in Academy can't see Bangalore's KPI", [(await K.listKpis(acc.hod, {})).some((k) => k.code === "BLR_CPL"), await status(() => K.getKpi(acc.hod, String(bk.kpi._id)))], [false, 404]);
eq("…nor can Bangalore's author see or edit the group's", [(await K.listKpis(acc.b, {})).some((k) => k.code === "CPL"), await status(() => K.updateDraft(acc.b, String(d1.kpi._id), { description: "x", expectedRevision: 99 }))], [false, 404]);

step("10. Review and publication: separation of duties");
const cur = async (id: unknown) => (await M.DpmsKpiVersion.findById(id).lean())!;
eq("an invalid draft can't be submitted", await status(() => K.submitForReview(acc.a, String(bad1.kpi._id), "")), 422);
await K.submitForReview(acc.a, String(d1.kpi._id), "Ready");
eq("an editor can't review a KPI they wrote or edited", [await status(() => K.review(acc.a, String(d1.kpi._id), { decision: "approve", note: "Looks good to me" })), await status(() => K.review(acc.a2, String(d1.kpi._id), { decision: "approve", note: "Looks good to me" }))], [403, 403]);
eq("a department head can't review (or even see) a group-wide KPI", await status(() => K.review(acc.hod, String(d1.kpi._id), { decision: "approve", note: "Looks good to me" })), 404);
eq("someone who can see it but lacks the review permission is refused", await status(() => K.review(acc.viewer, String(d1.kpi._id), { decision: "approve", note: "Looks good to me" })), 403);
await K.review(acc.m, String(d1.kpi._id), { decision: "changes", note: "Name the owner more precisely" });
eq("asking for changes sends it back to draft", (await cur(d1.kpi._id)).status, "draft");
await K.submitForReview(acc.a, String(d1.kpi._id), "Owner clarified");
eq("publishing before approval is refused", await status(() => K.publish(acc.m2, String(d1.kpi._id), { effectiveFrom: "2027-01-01", reason: "Approved by management", approvalRef: "MGMT-2026-41" })), 409);
await K.review(acc.m, String(d1.kpi._id), { decision: "approve", note: "Formula and target checked" });
// Someone with every KPI right still can't review or publish what they wrote.
const own = await K.createKpi(acc.m, cplDef("MGMT_OWN"));
await K.submitForReview(acc.m, String(own.kpi._id), "Mine");
eq("even with the review right, nobody reviews their own KPI", await status(() => K.review(acc.m, String(own.kpi._id), { decision: "approve", note: "Approving my own KPI" })), 403);
await K.review(acc.rev, String(own.kpi._id), { decision: "approve", note: "Independent review done" });
eq("…and even with the publish right, nobody publishes their own KPI", await status(() => K.publish(acc.m, String(own.kpi._id), { effectiveFrom: "2027-01-01", reason: "Publishing my own KPI", approvalRef: "MGMT-9" })), 403);
eq("an author can't publish their own KPI (no self-approval)", await status(() => K.publish(acc.a, String(d1.kpi._id), { effectiveFrom: "2027-01-01", reason: "Approved by management", approvalRef: "MGMT-2026-41" })), 403);
eq("someone without the publish permission is refused", await status(() => K.publish(acc.rev, String(d1.kpi._id), { effectiveFrom: "2027-01-01", reason: "Approved by management", approvalRef: "MGMT-2026-41" })), 403);
eq("publishing needs a management approval reference", await status(() => K.publish(acc.m, String(d1.kpi._id), { effectiveFrom: "2027-01-01", reason: "Approved by management", approvalRef: "" })), 422);
eq("a start in the past needs a separate historical-change approval", await status(() => K.publish(acc.m, String(d1.kpi._id), { effectiveFrom: "2026-01-01", reason: "Approved by management", approvalRef: "MGMT-2026-41" })), 403);
const pub = await K.publish(acc.m, String(d1.kpi._id), { effectiveFrom: "2026-09-01", reason: "Approved by management for the demo test", approvalRef: "MGMT-2026-41", historicalApprovalRef: "MGMT-2026-41-HIST" });
eq("published by an independent person, with the metric versions and policy it was published against", [pub.status, pub.live, pub.metricRefs.map((r: { metricVersionId: string | null }) => r.metricVersionId), pub.policyVersionId, pub.publishedByEmail], ["published", true, ["SPEND-V1", "LEADS-V1"], "DEFAULTS", mgmt.email]);

step("11. Versions: immutable, non-overlapping, historical");
eq("a published definition can't be edited through the service", await status(async () => K.updateDraft(acc.a, String(d1.kpi._id), { description: "changed", expectedRevision: (await cur(d1.kpi._id)).revision })), 409);
eq("…nor directly through the model", await status(() => M.DpmsKpiVersion.updateOne({ _id: d1.kpi._id }, { $set: { formula: { type: "const", value: "1" } } }).exec()), 409);
eq("…nor deleted", [await status(() => M.DpmsKpiVersion.deleteOne({ _id: d1.kpi._id }).exec()), await status(() => K.discardDraft(acc.a, String(d1.kpi._id)))], [409, 409]);
const v2 = await K.newVersion(acc.a2, "CPL");
eq("a change is a new version, copied from the last", [v2.versionId, v2.status, (v2.target as { value: string }).value], ["CPL-V2", "draft", "250"]);
await K.updateDraft(acc.a2, String(v2._id), { target: { type: "FIXED", value: "200" }, expectedRevision: (await cur(v2._id)).revision });
await K.submitForReview(acc.a2, String(v2._id), "Lower target");
await K.review(acc.rev, String(v2._id), { decision: "approve", note: "New target agreed by Marketing" });
eq("a new version can't start on or before the live one (no overlap)", await status(() => K.publish(acc.m, String(v2._id), { effectiveFrom: "2026-09-01", reason: "Lower target for Q4", approvalRef: "MGMT-2026-52", historicalApprovalRef: "MGMT-HIST" })), 409);
await K.publish(acc.m, String(v2._id), { effectiveFrom: "2027-01-01", reason: "Lower target from January", approvalRef: "MGMT-2026-52" });
const v1now = await cur(d1.kpi._id);
eq("the old version closes the day the new one starts, and still answers for its own dates", [v1now.live, v1now.effectiveTo?.toISOString().slice(0, 10), (await K.kpiAt("CPL", new Date("2026-10-15")))?.versionId, (await K.kpiAt("CPL", new Date("2027-02-01")))?.versionId], [false, "2026-12-31", "CPL-V1", "CPL-V2"]);
const cmp = await K.compareVersions(acc.m, String(d1.kpi._id), String(v2._id));
eq("version comparison shows exactly what changed", cmp.changes.map((c) => c.field), ["target"]);
await K.retire(acc.m, String(v2._id), "Replaced by a new marketing scorecard design");
eq("a retired version stays for history", [(await cur(v2._id)).status, (await K.kpiAt("CPL", new Date("2026-10-15")))?.versionId], ["retired", "CPL-V1"]);

step("12. Evaluation over collected data: ratio of sums, duplicates, snapshots");
const def = (await cur(d1.kpi._id)) as never as Parameters<typeof K.evaluateAtLevel>[1];
const period = { from: "2026-09-01", to: "2026-09-30" };
const atEmp = async (e: { _id: unknown }) => (await K.evaluateAtLevel(null, def, { level: "EMPLOYEE", entityId: String(e._id), ...period }) as { result: { value: string } }).result.value;
eq("employee CPLs: 100 and 300", [await atEmp(e1), await atEmp(e2)].map((v) => Dm.str(Dm.round(Dm.dec(v), 2, "HALF_UP"))), ["100", "300"]);
const coRes = await K.evaluateAtLevel(null, def, { level: "COMPANY", entityId: String(coA._id), ...period }) as { result: { value: string }; inputs: Record<string, { rows: number; distinct: number }> };
eq("company CPL is combined spend ÷ combined leads = 1000 ÷ 4 = 250 (not the 200 average of CPLs)", Dm.str(Dm.round(Dm.dec(coRes.result.value), 2, "HALF_UP")), "250");
eq("the lead reported by two sources counts once (4 distinct events, not 5)", coRes.inputs["LEADS|DEFAULT"].distinct, 4);
const grpRes = await K.evaluateAtLevel(null, def, { level: "GROUP", ...period }) as { result: { value: string } };
eq("group CPL combines both companies: 6000 ÷ 5 = 1200", Dm.str(Dm.round(Dm.dec(grpRes.result.value), 2, "HALF_UP")), "1200");
const hrsDef = { ...def, code: "HRS", formula: { type: "metric", metric: "HOURS" }, unit: "hours", direction: "HIGHER", target: { type: "FIXED", value: "8" }, aggregation: { method: "RECOMPUTE", weightMetric: null } } as never;
eq("an average metric is averaged over the rows (7.5 and 8.5 → 8), not summed", (await K.evaluateDefinition(null, hrsDef, { mode: "SNAPSHOT", level: "EMPLOYEE", entityId: String(e1._id), period }) as { result: { value: string } }).result.value, "8");
const rateDef = { ...def, code: "RT", formula: { type: "metric", metric: "RATE" }, unit: "number", direction: "HIGHER", target: { type: "FIXED", value: "1" } } as never;
eq("a ratio metric is its summed parts (1+3)/(4+4) = 0.5, not the average of 0.25 and 0.75", Dm.str(Dm.dec((await K.evaluateDefinition(null, rateDef, { mode: "SNAPSHOT", level: "COMPANY", entityId: String(coA._id), period }) as { result: { value: string } }).result.value)), "0.5");
const salesDef = { ...def, code: "SL", formula: { type: "metric", metric: "SALES" }, unit: "count", direction: "HIGHER", target: { type: "FIXED", value: "1" }, scoring: { method: "PROPORTIONAL", maxPoints: "10" } } as never;
eq("a genuine zero from the source is ZERO; nobody's data is MISSING (never zero)", [(await K.evaluateDefinition(null, salesDef, { mode: "SNAPSHOT", level: "EMPLOYEE", entityId: String(e1._id), period }) as { result: { state: string } }).result.state, (await K.evaluateDefinition(null, salesDef, { mode: "SNAPSHOT", level: "EMPLOYEE", entityId: String(e2._id), period }) as { result: { state: string }; score: { points: string | null } }).result.state], ["ZERO", "MISSING"]);
const sumDef = { ...def, code: "LD", formula: { type: "metric", metric: "LEADS", agg: "SUM" }, unit: "count", direction: "HIGHER", target: { type: "FIXED", value: "1" }, aggregation: { method: "SUM_OF_RESULTS", weightMetric: null } } as never;
eq("SUM_OF_RESULTS adds per-person results within the company (1 + 3)", [(await K.evaluateAtLevel(null, sumDef, { level: "COMPANY", entityId: String(coA._id), ...period }) as { value: string; people: number }).value, (await K.evaluateAtLevel(null, sumDef, { level: "COMPANY", entityId: String(coA._id), ...period }) as { people: number }).people], ["4", 2]);
// Snapshot reproducibility.
const seq0 = await C.visibleSeq();
const before = await K.simulate(acc.m2, { kpiId: String(d1.kpi._id), sim: { mode: "SNAPSHOT", level: "COMPANY", entityId: String(coA._id), period, asOfSeq: seq0 } });
sets.main.push(rec("s3", "SPEND", "2026-09-20", "u-e1", { value: "1000.00", currency: "AED", sourceUpdatedAt: "2026-10-05T00:00:00Z" }));
await S.collect(acc.sec, mainSrc, { mode: "INCREMENTAL" });
const again = await K.simulate(acc.m2, { kpiId: String(d1.kpi._id), sim: { mode: "SNAPSHOT", level: "COMPANY", entityId: String(coA._id), period, asOfSeq: seq0 } });
const latest = await K.simulate(acc.m2, { kpiId: String(d1.kpi._id), sim: { mode: "SNAPSHOT", level: "COMPANY", entityId: String(coA._id), period } });
eq("a simulation at a snapshot is reproducible after new data arrives; the latest differs", [before.result.value === again.result.value, before.contract.asOfSeq === again.contract.asOfSeq, latest.result.value !== before.result.value], [true, true, true]);
check("the evaluation contract names the KPI version, formula version, snapshot and policy", !!before.contract.formulaVersion && before.contract.version === "CPL-V1" && typeof before.contract.asOfSeq === "number" && !!before.contract.policy);
eq("reading collected data in the simulator needs data.view", await status(() => K.simulate(acc.tester, { kpiId: String(d1.kpi._id), sim: { mode: "SNAPSHOT", level: "COMPANY", entityId: String(coA._id), period } })), 403);

step("13. Simulator (nothing saved)");
const kpisBefore = await M.DpmsKpiVersion.countDocuments({}), auditsBefore = await M.DpmsAudit.countDocuments({});
const sim = await K.simulate(acc.a, { definition: cplDef("SIM"), sim: { mode: "SIMULATED", values: { SPEND: { value: "1000" }, LEADS: { value: "5" } } } });
eq("simulated values: result 200, achievement 125% (lower is better), 20 points capped", [Dm.str(Dm.dec(sim.result.value!)), sim.score.achievement, sim.score.points, sim.score.capped], ["200", "125.0000", "20.00", "AT_MAX"]);
eq("simulated results are labelled and never official", [sim.simulated, sim.eligibility.official.eligible, /Simulated/.test(sim.notice)], [true, false, true]);
eq("boundary, missing, zero-denominator, stale and small-sample cases", [
  (await K.simulate(acc.a, { definition: cplDef("SIM"), sim: { mode: "SIMULATED", values: { SPEND: { value: "1000" }, LEADS: { value: null } } } })).result.state,
  (await K.simulate(acc.a, { definition: cplDef("SIM"), sim: { mode: "SIMULATED", values: { SPEND: { value: "1000" }, LEADS: { value: "0" } } } })).result.state,
  (await K.simulate(acc.a, { definition: cplDef("SIM"), sim: { mode: "SIMULATED", values: { SPEND: { value: "1000", state: "STALE" }, LEADS: { value: "4" } } } })).result.state,
  (await K.simulate(acc.a, { definition: cplDef("SIM", { requirements: { minSample: 30, sampleMetric: "LEADS" } }), sim: { mode: "SIMULATED", values: { SPEND: { value: "1000" }, LEADS: { value: "4", rows: 4 } } } })).eligibility.official.reasons.some((r) => /at least 30/.test(r)),
], ["MISSING", "NOT_APPLICABLE", "STALE", true]);
check("the step-by-step explanation and the policy are shown", sim.steps.length >= 3 && sim.score.explanation.length >= 2 && !!sim.contract.policy);
eq("nothing was saved: no KPI, no assessment, no audit entry", [await M.DpmsKpiVersion.countDocuments({}) - kpisBefore, await M.DpmsAudit.countDocuments({}) - auditsBefore], [0, 0]);

step("14. Demonstration KPIs (drafts only)");
const demo = await K.seedDemonstrations(acc.a);
eq("16 demonstration drafts created from data, not code", demo.made.length, 16);
const demos = await M.DpmsKpiVersion.find({ "demonstration.is": true }).lean();
const blocked = demos.filter((d) => d.demonstration.support === "BLOCKED");
check("blocked demonstrations name the metric they lack and stay invalid", blocked.length > 0 && blocked.every((d) => d.problems.some((p) => /isn't a metric in the registry/.test(p.message))));
const fake = demos.find((d) => d.code === "DEMO_SALES_FOLLOWUP")!;
await M.DpmsKpiVersion.collection.updateOne({ _id: fake._id }, { $set: { status: "approved" } });
eq("a demonstration KPI can never be published", await status(() => K.publish(acc.m, String(fake._id), { effectiveFrom: "2027-01-01", reason: "Trying to publish a demo", approvalRef: "MGMT-X" })), 409);

step("15. Audit integrity and the API");
const trail = await K.kpiAudit(acc.m, String(d1.kpi._id));
const actions = trail.map((t) => t.action);
check("every step is audited: drafted, edited, submitted, changes requested, approved, published, version started, retired", ["kpi.drafted", "kpi.edited", "kpi.submitted", "kpi.changes_requested", "kpi.approved", "kpi.published", "kpi.version_started", "kpi.retired"].every((a) => actions.includes(a)), JSON.stringify([...new Set(actions)]));
const refusals = (await M.DpmsAudit.find({ action: "security.denied" }).lean()).map((a) => String((a.after as { attempted?: string } | null)?.attempted));
check("refusals are audited too (self-review, self-publish, backdating)", ["kpi.self_review", "kpi.self_publish", "kpi.backdate"].every((x) => refusals.includes(x)), JSON.stringify([...new Set(refusals)]));
const auditCount = await M.DpmsAudit.countDocuments({});
eq("audit records can't be deleted (refused, nothing removed)", [await status(() => M.DpmsAudit.deleteMany({}).exec()) !== 200, await M.DpmsAudit.countDocuments({}) === auditCount], [true, true]);
eq("the KPI audit history needs kpi.audit", [(await call("author", "GET", `/kpis/${d1.kpi._id}/audit`)).status, (await call("mgmt", "GET", `/kpis/${d1.kpi._id}/audit`)).status], [403, 200]);
for (const [path, who, want] of [["/kpis/options", "author", 200], ["/kpis", "author", 200], [`/kpis/${d1.kpi._id}`, "author", 200], [`/kpis/${d1.kpi._id}`, "hod", 404], ["/kpis", "nobody", 403]] as const) eq(`GET ${path} as ${who}`, (await call(who, "GET", path)).status, want);
eq("POST /kpis/simulate as an author", (await call("author", "POST", "/kpis/simulate", { definition: cplDef("SIMAPI"), sim: { mode: "SIMULATED", values: { SPEND: { value: "500" }, LEADS: { value: "2" } } } })).status, 200);
eq("POST /kpis/:id/publish as an author is refused", (await call("author", "POST", `/kpis/${bk.kpi._id}/publish`, { effectiveFrom: "2027-01-01", reason: "x".repeat(12), approvalRef: "MGMT-1" })).status, 403);

step("16. Performance with realistic synthetic volumes");
const N = 20000, PEOPLE = 200;
const people = [];
for (let i = 0; i < PEOPLE; i++) { const p = await person(`p${i}`, i % 2 ? coA : coB, i % 2 ? sales : ops); people.push(p); await MP.createIdentity(acc.sec, { sourceSystem: "KPI_FIX", externalId: `u-p${i}`, employee: String(p._id), reason: "Synthetic" }, { verify: true }); }
sets.perf = Array.from({ length: N }, (_, i) => rec(`P${i}`, i % 2 ? "SPEND" : "LEADS", `2026-09-${String(1 + (i % 28)).padStart(2, "0")}`, `u-p${i % PEOPLE}`, i % 2 ? { value: `${10 + (i % 90)}.00`, currency: "AED" } : { value: 1, businessKey: A.businessKey("lead", `perf-${i}`) }));
const pSrc = await source("PERF", "perf");
let t = performance.now();
eq(`${N.toLocaleString("en")} synthetic observations collected`, (await S.collect(acc.sec, pSrc, { mode: "FULL" })).readiness, "READY");
const tCollect = performance.now() - t;
t = performance.now();
const g = await K.evaluateAtLevel(null, def, { level: "GROUP", ...period }) as { result: { value: string } };
const tGroup = performance.now() - t;
t = performance.now();
const { readInputs } = await import("../services/dpms/kpi/inputs.js");
const bulk = await readInputs(null, [{ metric: "SPEND", agg: "DEFAULT" }, { metric: "LEADS", agg: "DEFAULT" }], { level: "EMPLOYEE", from: period.from, to: period.to });
let evaluated = 0;
for (const [, ins] of bulk.groups) { F.evaluate(def.formula as never, { metric: (r) => ins.get(`${r.metric}|${r.agg}`)?.operand ?? F.noValue("MISSING", "x"), target: () => F.valueOf(Dm.dec("250")), direction: "LOWER" }); evaluated++; }
const tBulk = performance.now() - t;
check(`group CPL over ${N.toLocaleString("en")} rows computed (${g.result.value ? "value" : "no value"})`, !!g.result.value);
check(`every employee's CPL in one pass per metric (${evaluated} people)`, evaluated >= PEOPLE);
console.log(`  ⏱  collect ${N}: ${Math.round(tCollect)} ms · group KPI: ${Math.round(tGroup)} ms · ${evaluated} employees in bulk: ${Math.round(tBulk)} ms`);
console.log(`  KPI_TIMINGS_JSON ${JSON.stringify({ n: N, people: PEOPLE, collectMs: Math.round(tCollect), groupKpiMs: Math.round(tGroup), bulkEmployeesMs: Math.round(tBulk), employees: evaluated })}`);
check("the group KPI answers in under 2 seconds at this volume", tGroup < 2000, `${Math.round(tGroup)} ms`);

/* ══════════════════════════════════════════════════════════════════════════ */
console.log(failures ? `\n\x1b[31m${failures} of ${checks} checks failed\x1b[0m` : `\n\x1b[32mAll ${checks} checks passed\x1b[0m`);
await mongoose.disconnect(); server.close(); api.close();
process.exit(failures ? 1 : 0);
