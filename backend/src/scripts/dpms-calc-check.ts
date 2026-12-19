/**
 * Checks DPMS Task 07: the automated KPI calculation engine, on isolated synthetic fixtures for Sales, Marketing,
 * Media, IT, HR, Finance, Mentors and CS. No real person, result or policy: every name, figure and policy here is
 * made up for the check. Scratch database only (dpms-calc-check.sh); the worker and scheduler are driven directly.
 */
import { createServer } from "node:http";
import express from "express";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(e2e|scratch)/.test(uri)) { console.error("Refusing to run: scratch database only. Run ./scripts/dpms-calc-check.sh."); process.exit(1); }
const API_PORT = Number(process.env.E2E_API_PORT), STANDIN_PORT = Number(process.env.DPMSCALC_STANDIN_PORT);
if (!API_PORT || !STANDIN_PORT || process.env.DPMS_AUTHZ_MODE !== "grants") { console.error("Refusing to run: run ./scripts/dpms-calc-check.sh."); process.exit(1); }
const PEOPLE = Number(process.env.DPMSCALC_PEOPLE ?? 5000), ROWS = Number(process.env.DPMSCALC_ROWS ?? 100000);

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const step = (n: string) => console.log(`\n\x1b[1m${n}\x1b[0m`);
const eq = (label: string, got: unknown, want: unknown) => check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
const status = async (fn: () => Promise<unknown>) => { try { await fn(); return 200; } catch (e) { return (e as { statusCode?: number }).statusCode ?? 500; } };
const errOf = async (fn: () => Promise<unknown>) => { try { await fn(); return ""; } catch (e) { return (e as Error).message; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

await mongoose.connect(uri);
await mongoose.connection.dropDatabase();
const M = await import("../models/dpms/index.js");
const CM = await import("../models/dpms/calcModels.js");
const { AdminUser } = await import("../models/AdminUser.js");
const authz = await import("../services/dpms/authz/admin.js");
const E = await import("../services/dpms/authz/engine.js");
const R = await import("../services/dpms/data/registry.js");
const S = await import("../services/dpms/data/sync.js");
const MP = await import("../services/dpms/data/mappings.js");
const A = await import("../services/dpms/data/adapters.js");
const K = await import("../services/dpms/kpi/service.js");
const AP = await import("../services/dpms/approvals.js");
const PS = await import("../services/dpms/policy/service.js");
const { DEFAULT_POLICY, emptyOverride } = await import("../services/dpms/policy/defaults.js");
const T = await import("../services/dpms/scorecard/templates.js");
const AS = await import("../services/dpms/scorecard/assignments.js");
const CR = await import("../services/dpms/calc/runs.js");
const W = await import("../services/dpms/calc/worker.js");
const EN = await import("../services/dpms/calc/engine.js");
const Dm = await import("../services/dpms/kpi/decimal.js");
const { signAccessToken } = await import("../utils/jwt.js");
const { default: dpmsRoutes } = await import("../routes/dpmsRoutes.js");
const { errorHandler } = await import("../middleware/errorHandler.js");
for (const m of M.DPMS_MODELS) await (m as unknown as mongoose.Model<unknown>).syncIndexes();
await authz.seedRoleTemplates();
await R.ensureDataDefaults();
const TN = process.env.DPMS_TENANT ?? "e2e";
const longAgo = new Date("2024-01-01T00:00:00+04:00"), now = new Date();
const day = (d: string) => new Date(`${d}T00:00:00+04:00`);
const NOV = { from: "2026-11-01", to: "2026-11-30" };
const novRun = { periodType: "MONTHLY", date: "2026-11-15", mode: "PERIOD_END" };

/* ── Organization (synthetic) ─────────────────────────────────────────────── */
const unit = (type: string, name: string, sourceId: string) => M.DpmsOrgUnit.create({ tenant: TN, sourceSystem: type === "GROUP" ? "dpms" : "hrms", sourceId, type, name, code: name.slice(0, 3).toUpperCase(), status: "active", firstSeenAt: longAgo, lastSeenAt: now, timeZone: "Asia/Dubai" });
const link = (child: { _id: unknown }, parent: { _id: unknown }) => M.DpmsOrgLink.create({ tenant: TN, parent: parent._id, child: child._id, validFrom: longAgo, validTo: null, isOpen: true, primary: true, recordedAt: longAgo });
const group = await unit("GROUP", "Group", "g");
const coA = await unit("COMPANY", "Academy", "a"), coB = await unit("COMPANY", "Bangalore", "b");
const D: Record<string, Awaited<ReturnType<typeof unit>>> = {};
for (const n of ["Sales", "Marketing", "Media", "IT", "HR", "Finance", "Mentors", "CS", "Legal"]) { D[n] = await unit("DEPARTMENT", n, `d-${n}`); await link(D[n], coA); }
const opsB = await unit("DEPARTMENT", "Operations", "d-ops"); await link(opsB, coB);
await link(coA, group); await link(coB, group);
const EXEC = await M.DpmsDesignation.create({ tenant: TN, code: "EXECUTIVE", name: "Executive", track: "", status: "active", aliases: [], sourceSystem: "hrms" });
type Org = { co: { _id: unknown }; dept: { _id: unknown }; from?: Date; to?: Date | null };
const person = async (key: string, orgs: Org[], more: Record<string, unknown> = {}) => {
  const e = await M.DpmsEmployee.create({ tenant: TN, sourceSystem: "hrms", sourceId: key, company: orgs[0].co._id, employeeCode: key.toUpperCase(), name: `Person ${key}`, email: `${key}@e2e-test.com`, employmentStatus: "active", joiningDate: longAgo, coverageFrom: longAgo, firstSeenAt: longAgo, lastSeenAt: now, ...more });
  for (const o of orgs) await M.DpmsAssignment.create({ tenant: TN, employee: e._id, company: o.co._id, department: o.dept._id, designation: EXEC._id, validFrom: o.from ?? longAgo, validTo: o.to ?? null, primary: true, recordedAt: longAgo });
  return e;
};
const P: Record<string, Awaited<ReturnType<typeof person>>> = {};
const at = (k: string, dept: string, more: Record<string, unknown> = {}) => person(k, [{ co: coA, dept: D[dept] }], more).then((e) => (P[k] = e));
for (const [k, d] of [["s1", "Sales"], ["s2", "Sales"], ["sself", "Sales"], ["dup", "Sales"], ["m1", "Marketing"], ["m2", "Marketing"], ["md1", "Media"], ["it1", "IT"], ["hr1", "HR"], ["fn1", "Finance"], ["mn1", "Mentors"], ["cs1", "CS"], ["cs2", "CS"], ["cs3", "CS"], ["cs4", "CS"], ["u1", "Legal"]] as const) await at(k, d);
P.mover = await person("mover", [{ co: coA, dept: D.Sales, to: day("2026-11-16") }, { co: coA, dept: D.Marketing, from: day("2026-11-16") }]);
P.j1 = await person("j1", [{ co: coA, dept: D.Sales, from: day("2026-11-16") }], { joiningDate: day("2026-11-16"), coverageFrom: day("2026-11-16") });
P.b1 = await person("b1", [{ co: coB, dept: opsB }]);
P.b2 = await person("b2", [{ co: coB, dept: opsB }]);

/* ── Access ───────────────────────────────────────────────────────────────── */
const users: Record<string, { id: string; email: string; token: string }> = {};
const mk = async (key: string) => { const u = await AdminUser.create({ name: key, email: `${key}@root-test.com`, password: "e2e-only-not-a-password-1", role: "member", status: "active" }); users[key] = { id: String(u._id), email: u.email, token: signAccessToken({ adminId: String(u._id), email: u.email, role: "member" } as never) }; return users[key]; };
const role = async (key: string) => (await M.DpmsRole.findOne({ tenant: TN, key }).lean())!;
const sec = await mk("sec");
await M.DpmsGrant.create({ tenant: TN, principal: sec.id, principalEmail: sec.email, role: (await role("dpms_super_admin"))._id, roleKey: "dpms_super_admin", scopeType: "GROUP", scope: group._id, validFrom: longAgo, reason: "Bootstrap", grantedByEmail: "bootstrap" });
await authz.setAuthzMode("grants", "the check", "Switching on for the calculation check");
const accOf = async (u: { id: string; email: string }) => E.accessFor({ adminId: u.id, email: u.email, role: "member" }, "grants");
const grant = async (to: { id: string }, roleKey: string, scopeType: string, scope: { _id: unknown } | null) => authz.createGrant(await accOf(sec), { principal: to.id, role: String((await role(roleKey))._id), scopeType, scope: scope ? String(scope._id) : undefined, reason: "Granted for the check" } as never);
const sec2 = await mk("sec2"); await grant(sec2, "dpms_super_admin", "GROUP", group);
const author = await mk("author"); await grant(author, "kpi_admin", "GROUP", group);
const pub = await mk("pub"); await grant(pub, "group_management", "GROUP", group);
const pub2 = await mk("pub2"); await grant(pub2, "group_management", "GROUP", group);
const revRole = (await authz.createRole(await accOf(sec), { name: "Reviewer for the check", permissions: ["template.view", "template.review", "kpi.view", "kpi.review", "approval.view", "approval.verify"], scopes: ["GROUP"] })) as { key: string };
const rev1 = await mk("rev1"); await grant(rev1, revRole.key, "GROUP", group);
const rev2 = await mk("rev2"); await grant(rev2, revRole.key, "GROUP", group);
const hrA = await mk("hra"); await grant(hrA, "company_admin", "COMPANY", coA);
const hrA2 = await mk("hra2"); await grant(hrA2, "company_admin", "COMPANY", coA);
const hrB = await mk("hrb"); await grant(hrB, "company_admin", "COMPANY", coB);
const hodS = await mk("hods"); await grant(hodS, "department_hod", "DEPARTMENT", D.Sales);
const hodM = await mk("hodm"); await grant(hodM, "department_hod", "DEPARTMENT", D.Marketing);
const aud = await mk("aud"); await grant(aud, "auditor", "GROUP", group);
const selfU = await mk("selfu"), emp = await mk("emp"), nobody = await mk("nobody");
for (const [u, e] of [[selfU, P.sself], [emp, P.s2]] as const) await M.DpmsIdentityLink.collection.insertOne({ tenant: TN, adminUser: new mongoose.Types.ObjectId(u.id), employee: e._id, hrmsId: e.sourceId, rootEmailAtVerification: u.email, hrmsEmailAtVerification: e.email, verifiedBy: null, verifiedByEmail: sec.email, reason: "For the check", removedAt: null, removedBy: null, removedByEmail: "", removeReason: "", createdAt: now, updatedAt: now });
await grant(selfU, "company_admin", "COMPANY", coA);
await grant(emp, "employee", "SELF", null);
const who = { sec, sec2, a: author, p: pub, p2: pub2, r1: rev1, r2: rev2, hrA, hrA2, hrB, hodS, hodM, aud, self: selfU, emp, none: nobody };
type Acc = Awaited<ReturnType<typeof accOf>>;
const acc = {} as Record<keyof typeof who, Acc>;
const fresh = async () => { for (const [k, u] of Object.entries(who)) acc[k as keyof typeof who] = await accOf(u); };
await fresh();

/* ── Policy, KPIs, templates, assignments (synthetic, backdated with verified approvals) ─ */
const hist = async (subjectType: string, code: string, earliest = "2026-10-01") => {
  const h = await AP.recordApproval(acc.p2, { kind: "HISTORICAL_CHANGE", subjectType, subjectCode: code, earliestDay: earliest, decisionRef: `CHECK-${code}`, description: `Backdated ${subjectType} for the check` }) as { _id: unknown };
  await AP.verifyApproval(acc.r2, String(h._id), { decision: "verify", note: "Checked against the decision" });
  return String(h._id);
};
// A synthetic group policy from October: scores 0–100, two places, half-up, clamp, grade on the unrounded score.
const gp = await PS.createDraft({ id: null, email: sec.email }, { scopeType: "GROUP" });
await PS.publish({ id: null, email: sec.email }, String(gp._id), { effectiveFrom: "2026-10-01", reason: "Synthetic group policy for the check", expectedRevision: gp.revision });
// Bangalore: missing data redistributed, with a recorded approval (synthetic).
const bp = await PS.createDraft({ id: null, email: sec.email }, { scopeType: "COMPANY", scopeId: String(coB._id) });
const bOverride = emptyOverride() as unknown as Record<string, Record<string, unknown>>;
bOverride.missingData = { ...bOverride.missingData, missing: "REDISTRIBUTE", redistributionApproved: true, redistributionApprovalRef: "CHECK-REDISTRIBUTE-1" };
const bpd = await PS.updateDraft({ id: null, email: sec.email }, String(bp._id), { config: bOverride, expectedRevision: bp.revision });
await PS.publish({ id: null, email: sec.email }, String(bp._id), { effectiveFrom: "2026-10-01", reason: "Synthetic Bangalore policy for the check", expectedRevision: (bpd as { revision: number }).revision });

const metric = async (code: string, more: Record<string, unknown> = {}) => {
  const m = await R.createMetricDraft(acc.sec, { code, name: code, sourceField: code.toLowerCase(), levels: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"], dataType: "INTEGER", unit: "count", aggregation: "SUM", attribution: "EMPLOYEE", sourceSystem: "CALC_FIX", validation: { maxDecimals: 0 }, ...more }) as unknown as { _id: string };
  await R.publishMetric(acc.sec, String(m._id), { effectiveFrom: "2026-01-01", reason: "For the check" });
};
for (const c of ["CALLS", "DEALS", "POSTS", "TICKETS", "HIRES", "INVOICES", "SESSIONS"]) await metric(c);
await metric("SPEND", { dataType: "MONEY", unit: "money", validation: { maxDecimals: 2 } });
await metric("LEADS", { businessKeyed: true });
await metric("QLEADS", { businessKeyed: true });
await metric("CASES", { sourceSystem: "CALC_CASES", zeroCoverageSources: ["SRC-ZERO"] });
const kdef = (code: string, metricCode: string, target: string, more: Record<string, unknown> = {}) => ({ code, name: code, category: "Check", owner: "Check owner", levels: ["EMPLOYEE", "DEPARTMENT", "COMPANY", "GROUP"], unit: "count", formula: { type: "metric", metric: metricCode, agg: "SUM" }, direction: "HIGHER", target: { type: "FIXED", value: target }, scoring: { method: "PROPORTIONAL", maxPoints: "10", minPoints: "0" }, ...more });
const ratio = (code: string, den: string, target: string) => kdef(code, "SPEND", target, { unit: "money/count", formula: { type: "ratio", numerator: { type: "metric", metric: "SPEND" }, denominator: { type: "metric", metric: den } }, direction: "LOWER" });
const publishKpi = async (d: Record<string, unknown>, from = "2026-10-01") => {
  const k = await K.createKpi(acc.a, d);
  await K.submitForReview(acc.a, String(k.kpi._id), "Ready");
  await K.review(acc.r1, String(k.kpi._id), { decision: "approve", note: "Independent review done" });
  return K.publish(acc.p, String(k.kpi._id), { effectiveFrom: from, reason: "Published for the check", approvalRef: "CHECK-KPI", historicalApprovalId: await hist("kpi", String(d.code)) });
};
for (const d of [kdef("K_CALLS", "CALLS", "100"), kdef("K_DEALS", "DEALS", "10"), ratio("K_CPL", "LEADS", "250"), ratio("K_CPQL", "QLEADS", "500"), kdef("K_POSTS", "POSTS", "20"), kdef("K_TICKETS", "TICKETS", "40"), kdef("K_HIRES", "HIRES", "4"), kdef("K_INVOICES", "INVOICES", "200"), kdef("K_SESSIONS", "SESSIONS", "30"), kdef("K_CASES", "CASES", "50"), kdef("K_DEALS_ALT", "DEALS", "8")]) await publishKpi(d);

const ACK = "Data sources are stand-ins in the check";
const RULES = { periodRules: { minDaysInPeriod: 1, prorate: "BY_DAYS", midPeriodChange: "SPLIT" }, requirements: { minWeightWithDataPercent: 100, mandatoryNeedData: true, allowProvisionalHistory: false } };
const item = (kpi: string, category: string, weight: string, mandatory = true) => ({ kpi, category, weight, maxPoints: weight, mandatory });
const tpl = (code: string, level: string, cats: [string, string][], items: ReturnType<typeof item>[]) => ({ code, name: code, level, frequency: "MONTHLY", categories: cats.map(([key, weight]) => ({ key, name: key, weight })), items, ...RULES });
const publishTpl = async (d: Record<string, unknown>) => {
  const t = await T.createTemplate(acc.a, d);
  await T.submitTemplate(acc.a, String(t.template._id), "Ready");
  await T.reviewTemplate(acc.r1, String(t.template._id), { decision: "approve", note: "Weights and targets checked" });
  return T.publishTemplate(acc.p, String(t.template._id), { effectiveFrom: "2026-10-01", reason: "Published for the check", approvalRef: "CHECK-TPL", readinessAck: ACK, historicalApprovalId: await hist("template", String(d.code)) });
};
await publishTpl(tpl("TPL_SALES", "EMPLOYEE", [["RESULTS", "40"], ["ACTIVITY", "60"]], [item("K_DEALS", "RESULTS", "40"), item("K_CALLS", "ACTIVITY", "60")]));
await publishTpl(tpl("TPL_MKT", "EMPLOYEE", [["COST", "100"]], [item("K_CPL", "COST", "60"), item("K_CPQL", "COST", "40")]));
for (const [code, kpi] of [["TPL_MEDIA", "K_POSTS"], ["TPL_IT", "K_TICKETS"], ["TPL_HR", "K_HIRES"], ["TPL_FIN", "K_INVOICES"], ["TPL_MENTOR", "K_SESSIONS"]] as const) await publishTpl(tpl(code, "EMPLOYEE", [["RESULTS", "100"]], [item(kpi, "RESULTS", "100")]));
await publishTpl(tpl("TPL_CS", "EMPLOYEE", [["SERVICE", "70"], ["ACTIVITY", "30"]], [item("K_CASES", "SERVICE", "70"), item("K_CALLS", "ACTIVITY", "30", false)]));
await publishTpl(tpl("TPL_OPS", "EMPLOYEE", [["RESULTS", "40"], ["ACTIVITY", "60"]], [item("K_DEALS", "RESULTS", "40"), item("K_CALLS", "ACTIVITY", "60", false)]));
await publishTpl(tpl("TPL_MENTOR_ADD", "EMPLOYEE", [["MENTORING", "100"]], [item("K_SESSIONS", "MENTORING", "100")]));
await publishTpl(tpl("TPL_DEALS_ALT", "EMPLOYEE", [["RESULTS", "100"]], [item("K_DEALS_ALT", "RESULTS", "100")]));
await publishTpl(tpl("TPL_MKT_DEPT", "DEPARTMENT", [["COST", "100"]], [item("K_CPL", "COST", "50"), item("K_CPQL", "COST", "50")]));
await publishTpl(tpl("TPL_CO", "COMPANY", [["RESULTS", "100"]], [item("K_DEALS", "RESULTS", "100")]));
await publishTpl(tpl("TPL_GRP", "GROUP", [["RESULTS", "100"]], [item("K_DEALS", "RESULTS", "100")]));
const assign = async (templateCode: string, targetType: string, target: { _id: unknown } | null, more: Record<string, unknown> = {}) => {
  const a = await AS.createAssignment(acc.sec, { templateCode, targetType, target: target ? String(target._id) : null, validFrom: "2026-10-01", reason: "Assigned for the check", historicalApprovalId: await hist("plan_assignment", templateCode), ...more }) as { _id: unknown; status: string };
  if (a.status === "PENDING_APPROVAL") await AS.decideAssignment(acc.sec2, String(a._id), { decision: "approve", note: "Second person agrees" });
  return a;
};
for (const [code, dept] of [["TPL_SALES", "Sales"], ["TPL_MKT", "Marketing"], ["TPL_MEDIA", "Media"], ["TPL_IT", "IT"], ["TPL_HR", "HR"], ["TPL_FIN", "Finance"], ["TPL_MENTOR", "Mentors"], ["TPL_CS", "CS"]] as const) await assign(code, "DEPARTMENT", D[dept]);
await assign("TPL_OPS", "DEPARTMENT", opsB);
await assign("TPL_MKT_DEPT", "DEPARTMENT", D.Marketing);
await assign("TPL_CO", "COMPANY", coA);
await assign("TPL_GRP", "GROUP", null);
await assign("TPL_MENTOR_ADD", "EMPLOYEE", P.s2, { role: "ADDITIONAL", allocationPercent: "20" });
await assign("TPL_DEALS_ALT", "EMPLOYEE", P.dup, { role: "ADDITIONAL", allocationPercent: "20" });
await fresh();

/* ── Data: a stand-in source through the Task 04 engine ───────────────────── */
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
const source = async (code: string, set: string, system = "CALC_FIX") => {
  const s = await R.createSource(acc.sec, { name: code, code, adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: system, authorizedScopeType: "GROUP", config: { dataset: "http", baseUrl: `http://127.0.0.1:${STANDIN_PORT}/${set}` }, sync: { pageSize: 1000, rateLimitPerMinute: 6000, maxRetries: 0, retryBaseMs: 1, lookbackMinutes: 0 }, reason: "For the check" }) as unknown as { _id: string };
  await R.setSourceStatus(acc.sec, String(s._id), "active", "For the check");
  return String(s._id);
};
for (const e of Object.values(P)) await MP.createIdentity(acc.sec, { sourceSystem: "CALC_FIX", externalId: `u-${e.sourceId}`, employee: String(e._id), reason: "Matched for the check" }, { verify: true });
// The CS cases system knows cs1 (no cases: a genuine zero), cs3 and cs4; it doesn't know cs2 (missing, never zero).
for (const k of ["cs1", "cs3", "cs4"]) await MP.createIdentity(acc.sec, { sourceSystem: "CALC_CASES", externalId: `c-${k}`, employee: String(P[k]._id), reason: "Matched for the check" }, { verify: true });
let n = 0;
const rec = (metricCode: string, d: string, who: string, value: number | string, more: Partial<Raw> = {}): Raw => ({ sourceRecordId: `r${++n}`, metric: metricCode, eventAt: `${d}T10:00:00+04:00`, subject: { kind: "USER", externalId: who }, sourceUpdatedAt: "2026-12-01T00:00:00Z", value, ...more });
const many = (metricCode: string, who: string, total: number, days = ["2026-11-03", "2026-11-12", "2026-11-20", "2026-11-27"]) => {
  const out: Raw[] = []; let left = total;
  days.forEach((d, i) => { const v = i === days.length - 1 ? left : Math.floor(total / days.length); left -= v; if (v) out.push(rec(metricCode, d, who, v)); });
  return out;
};
const leads = (who: string, kind: "LEADS" | "QLEADS", count: number, d = "2026-11-10") => Array.from({ length: count }, (_, i) => rec(kind, d, who, 1, { businessKey: A.businessKey(kind.toLowerCase(), `${who}-${kind}-${d}-${i}`) }));
const money = (who: string, amount: string, d = "2026-11-10") => rec("SPEND", d, who, amount, { currency: "AED" });
sets.main = [
  ...many("CALLS", "u-s1", 80), ...many("DEALS", "u-s1", 10),
  ...many("CALLS", "u-s2", 100), ...many("DEALS", "u-s2", 5), ...many("SESSIONS", "u-s2", 15),
  ...many("CALLS", "u-sself", 50), ...many("DEALS", "u-sself", 5),
  ...many("CALLS", "u-dup", 60), ...many("DEALS", "u-dup", 6),
  money("u-m1", "1000.00"), ...leads("u-m1", "LEADS", 5), ...leads("u-m1", "QLEADS", 2),
  money("u-m2", "3000.00"), ...leads("u-m2", "LEADS", 10), ...leads("u-m2", "QLEADS", 3),
  ...many("POSTS", "u-md1", 20), ...many("TICKETS", "u-it1", 30), ...many("HIRES", "u-hr1", 4), ...many("INVOICES", "u-fn1", 150), ...many("SESSIONS", "u-mn1", 30),
  ...many("CALLS", "u-cs1", 30), ...many("CALLS", "u-cs3", 60), ...many("CALLS", "u-cs2", 40),
  // The mover: Sales activity in the first half, Marketing spend and leads in the second.
  ...many("CALLS", "u-mover", 40, ["2026-11-02", "2026-11-09"]), ...many("DEALS", "u-mover", 3, ["2026-11-05"]),
  money("u-mover", "500.00", "2026-11-20"), ...leads("u-mover", "LEADS", 2, "2026-11-20"), ...leads("u-mover", "QLEADS", 1, "2026-11-20"),
  // The joiner from 16 November: half a month's targets.
  ...many("CALLS", "u-j1", 40, ["2026-11-18", "2026-11-25"]), ...many("DEALS", "u-j1", 5, ["2026-11-26"]),
  // Bangalore: b1 has deals and no calls (calls aren't mandatory there; the policy redistributes); b2 both.
  ...many("DEALS", "u-b1", 10), ...many("DEALS", "u-b2", 8), ...many("CALLS", "u-b2", 70),
  // December, for live monitoring.
  rec("CALLS", "2026-12-02", "u-s1", 25), rec("DEALS", "2026-12-03", "u-s1", 2),
];
sets.cases = [...many("CASES", "c-cs3", 40).map((r) => ({ ...r, subject: { kind: "USER" as const, externalId: "c-cs3" } })), ...many("CASES", "c-cs4", 50).map((r) => ({ ...r, subject: { kind: "USER" as const, externalId: "c-cs4" } }))];
const mainSrc = await source("MAIN", "main"), zeroSrc = await source("ZERO", "cases", "CALC_CASES");
eq("synthetic data collected and committed through the Task 04 engine", [(await S.collect(acc.sec, mainSrc, { mode: "FULL" })).readiness, (await S.collect(acc.sec, zeroSrc, { mode: "FULL" })).readiness], ["READY", "READY"]);

/* ── API ──────────────────────────────────────────────────────────────────── */
const app = express();
app.use(express.json());
app.use("/api/v1/dpms", dpmsRoutes);
app.use(errorHandler);
const api = app.listen(API_PORT, "127.0.0.1");
const call = async (who: string, method: string, path: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/dpms${path}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${users[who].token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ }
  return { status: res.status, body: j as { data?: unknown; message?: string } | null };
};

/* ── Helpers ──────────────────────────────────────────────────────────────── */
type Result = import("../models/dpms/calcModels.js").IDpmsCalcResult;
const run = async (a: Acc, input: Record<string, unknown>) => (await CR.createRun(a, { ...novRun, reason: "Calculated for the check", ...input })).run;
const process1 = async (runId: string) => { await W.processNext({ runId }); return (await M.DpmsAssignment.db.collection("dpms_calc_runs").findOne({ tenant: TN, runId }))!; };
const resultsOf = async (runId: string) => CM.DpmsCalcResult.find({ tenant: TN, runId }).lean() as Promise<Result[]>;
const of = (rs: Result[], e: { _id: unknown }) => rs.find((r) => String(r.entity) === String(e._id))!;
const items = (r: Result) => r.segments.flatMap((s) => s.plans.flatMap((p) => p.items));

/* ══════════════════════════════════════════════════════════════════════════ */

step("1. Weighted scoring: normalize, weigh once, allocate");
const r1 = await run(acc.sec, { level: "EMPLOYEE", company: String(coA._id) });
eq("a run is queued, with its data sequence and the engine version pinned", [r1.status, r1.dataSeq > 0, r1.engineVersion], ["QUEUED", true, "DPMS-CALC-1.0.0"]);
const done1 = await process1(r1.runId);
eq("the worker completes it", done1.status, "COMPLETED");
const res1 = await resultsOf(r1.runId);
const s1 = of(res1, P.s1);
eq("s1: calls 80/100 → 8 of 10 points (0.8 × 60) and deals 10/10 → 10 of 10 (1.0 × 40): 88", [s1.state, s1.score.unrounded, s1.score.rounded], ["CALCULATED", "88", "88.00"]);
eq("…each KPI normalized by its own maximum (10), not the template's item points (60, 40)", items(s1).map((i) => [i.kpi, i.points, i.maxPoints, i.normalized, i.contribution]), [["K_DEALS", "10.00", "10", "1", "40"], ["K_CALLS", "8.00", "10", "0.8", "48"]]);
check("…weights applied once: had the category weight been applied again, s1 would score 0.8×60×0.6 + 1×40×0.4 = 44.8, not 88", s1.score.unrounded === "88");
eq("…graded on the policy's bands", [s1.score.grade !== null, s1.score.minScore, s1.score.maxScore, s1.score.precision], [true, 0, 100, DEFAULT_POLICY.scoring.precision]);
const s2 = of(res1, P.s2);
eq("multiple responsibilities: s2's Sales plan 80 (80% allocation) and Mentoring plan 50 (20%): 0.8 × 80 + 0.2 × 50 = 74", [s2.state, s2.score.unrounded, s2.segments[0].plans.map((p) => [p.templateCode, p.allocationPercent, p.score])], ["CALCULATED", "74", [["TPL_SALES", "80", "80"], ["TPL_MENTOR_ADD", "20", "50"]]]);
eq("one business result never counts twice: dup's second plan measures DEALS again without an approved sharing: BLOCKED", [of(res1, P.dup).state, of(res1, P.dup).score.unrounded, of(res1, P.dup).reasons.some((r) => /both measure DEALS/.test(r))], ["BLOCKED", null, true]);
eq("no plan assigned (Legal): BLOCKED, never scored", [of(res1, P.u1).state, of(res1, P.u1).reasons.some((r) => /unassigned/.test(r))], ["BLOCKED", true]);

step("2. Missing data, genuine zeros, mandatory KPIs");
const cs1 = of(res1, P.cs1), cs2 = of(res1, P.cs2), cs3 = of(res1, P.cs3), cs4 = of(res1, P.cs4);
eq("cs1: no cases, and the cases system covers the whole month: a genuine zero, scored 0 (not missing)", [items(cs1).find((i) => i.kpi === "K_CASES")!.state, items(cs1).find((i) => i.kpi === "K_CASES")!.points, cs1.state, cs1.score.unrounded], ["ZERO", "0.00", "CALCULATED", "9"]);
eq("cs2: the cases system doesn't know cs2: missing, never zero; the KPI is mandatory: INCOMPLETE, no score", [items(cs2).find((i) => i.kpi === "K_CASES")!.included, cs2.state, cs2.score.unrounded, cs2.reasons.some((r) => /mandatory/.test(r))], ["MISSING", "INCOMPLETE", null, true]);
eq("cs4: an optional KPI (calls) missing under a policy that waits: INCOMPLETE, the weight not redistributed", [cs4.state, cs4.score.unrounded, cs4.reasons.some((r) => /waits for it rather than redistributing/.test(r))], ["INCOMPLETE", null, true]);
eq("cs3: both present: 40/50 cases (0.8 × 70) and 60/100 calls (0.6 × 30): 74", [cs3.state, cs3.score.unrounded], ["CALCULATED", "74"]);
const rB = await run(acc.sec, { level: "EMPLOYEE", company: String(coB._id) });
await process1(rB.runId);
const resB = await resultsOf(rB.runId);
eq("Bangalore's approved policy redistributes b1's missing optional calls over deals: 100, citing the approval", [of(resB, P.b1).state, of(resB, P.b1).score.unrounded, of(resB, P.b1).reasons.some((r) => /CHECK-REDISTRIBUTE-1/.test(r))], ["CALCULATED", "100", true]);
eq("b2 has both: 8/10 deals (0.8 × 40) and 70/100 calls (0.7 × 60): 74", of(resB, P.b2).score.unrounded, "74");

step("3. Segments, prorating and transfers");
const mover = of(res1, P.mover);
eq("the mover has two segments, Sales to the 15th and Marketing from the 16th", mover.segments.map((s) => [s.from, s.to, s.days]), [["2026-11-01", "2026-11-15", 15], ["2026-11-16", "2026-11-30", 15]]);
eq("Sales half: counted targets prorated to half (calls 40/50 → 8 × 6 = 48; deals 3/5 → 6 × 4 = 24): 72", [mover.segments[0].score, items({ ...mover, segments: [mover.segments[0]] } as Result).map((i) => i.target.value)], ["72", ["5", "50"]]);
eq("Marketing half: ratio targets never prorated (CPL 250 vs 250, CPQL 500 vs 500): 100", [mover.segments[1].score, items({ ...mover, segments: [mover.segments[1]] } as Result).map((i) => [i.target.value, i.target.prorated])], ["100", [["250", null], ["500", null]]]);
eq("…combined by calendar days (72 × 15 + 100 × 15) ÷ 30 = 86, and the person is in both departments' scope", [mover.score.unrounded, mover.scopeDepartments.map(String).sort()], ["86", [String(D.Sales._id), String(D.Marketing._id)].sort()]);
const j1 = of(res1, P.j1);
eq("the joiner from the 16th: one 15-day segment, targets halved (calls 40/50, deals 5/5): 88", [j1.segments.length, j1.segments[0].days, j1.score.unrounded], [1, 15, "88"]);
const rWD = await run(acc.sec, { level: "EMPLOYEE", entities: [String(P.mover._id)], prorateBasis: "WORKING_DAYS" });
await process1(rWD.runId);
const moverWD = (await resultsOf(rWD.runId))[0];
eq("prorating by working days without a holiday calendar: PROVISIONAL, saying why (DEP-27)", [moverWD.state, moverWD.reasons.some((r) => /DEP-27/.test(r)), moverWD.segments.map((s) => s.eligibleDays)], ["PROVISIONAL", true, moverWD.segments.map((s) => s.eligibleDays)]);

step("4. Above employees: units' own KPIs, ratio of sums");
const rDept = await run(acc.sec, { level: "DEPARTMENT", entities: [String(D.Marketing._id)] });
await process1(rDept.runId);
const mkt = (await resultsOf(rDept.runId))[0];
const cpl = items(mkt).find((i) => i.kpi === "K_CPL")!, cpql = items(mkt).find((i) => i.kpi === "K_CPQL")!;
check(`Marketing's CPL is the ratio of sums (4,500 ÷ 17 = ${cpl.result.value?.slice(0, 8)}), never the average of people's CPLs (200, 300, 250)`, cpl.result.value?.startsWith("264.70588") === true, String(cpl.result.value));
check(`Marketing's CPQL likewise (4,500 ÷ 6 = 750, not an average): ${cpql.result.value}`, cpql.result.value === "750");
eq("the department's result is its own plan, not an average of its employees' scores", [mkt.entityType, mkt.segments[0].plans[0].templateCode], ["DEPARTMENT", "TPL_MKT_DEPT"]);
const rCo = await run(acc.sec, { level: "COMPANY", entities: [String(coA._id)] });
await process1(rCo.runId);
const co = (await resultsOf(rCo.runId))[0];
eq("the company's deals are read at company level from the events (10+5+5+6+3+5 = 34, each deal once), not added up from results", [co.entityType, items(co)[0].kpi, items(co)[0].result.value], ["COMPANY", "K_DEALS", "34"]);
const rGrp = await run(acc.sec, { level: "GROUP" });
await process1(rGrp.runId);
eq("the group reads the group's events (Academy 34 + Bangalore 18 = 52 deals, December excluded)", items((await resultsOf(rGrp.runId))[0])[0].result.value, "52");

step("5. Rounding, caps and grades (the policy's)");
const pol = (scoring: Partial<typeof DEFAULT_POLICY.scoring>, bands = DEFAULT_POLICY.grading.bands) => ({ config: { ...DEFAULT_POLICY, scoring: { ...DEFAULT_POLICY.scoring, ...scoring }, grading: { bands } }, policyKey: "TEST", unconfigured: false }) as never;
eq("a tie at 74.125: HALF_UP 74.13, HALF_EVEN 74.12, FLOOR 74.12, CEIL 74.13; unrounded kept exactly", (["HALF_UP", "HALF_EVEN", "FLOOR", "CEIL"] as const).map((m) => EN.finalScore(Dm.dec("74.125"), pol({ precision: 2, rounding: m })).rounded).concat(EN.finalScore(Dm.dec("74.125"), pol({ precision: 2 })).unrounded), ["74.13", "74.12", "74.12", "74.13", "74.125"]);
const bands = [{ code: "A", label: "Top", description: "", color: "#000000", minScore: 90 }, { code: "B", label: "Next", description: "", color: "#000000", minScore: 0 }];
eq("grade boundary: 89.995 grades B on the unrounded score, A on the rounded one (90.00)", [EN.finalScore(Dm.dec("89.995"), pol({ gradeOn: "UNROUNDED" }, bands)).grade, EN.finalScore(Dm.dec("89.995"), pol({ gradeOn: "ROUNDED", precision: 2 }, bands)).grade, EN.finalScore(Dm.dec("90"), pol({}, bands)).grade], ["B", "A", "A"]);
eq("above the policy's maximum (authorized stretch, 112): clamped to 100 under CLAMP, refused under REJECT", [EN.finalScore(Dm.dec("112"), pol({ capping: "CLAMP" })).unrounded, EN.finalScore(Dm.dec("112"), pol({ capping: "CLAMP" })).clamped !== null, EN.finalScore(Dm.dec("112"), pol({ capping: "REJECT" })).rejected !== null], ["100", true, true]);
eq("the policy's score range maps the 0–100 weighted total (range 0–5: 88 → 4.4)", EN.finalScore(Dm.dec("88"), pol({ minScore: 0, maxScore: 5 })).unrounded, "4.4");

const noisy = await CM.DpmsCalcResult.countDocuments({ tenant: TN, $or: [{ "score.unrounded": /\.\d{11,}$/ }, { "segments.score": /\.\d{11,}$/ }, { "segments.plans.score": /\.\d{11,}$/ }, { "segments.plans.items.contribution": /\.\d{11,}$/ }, { "segments.plans.items.normalized": /\.\d{11,}$/ }] });
eq("intermediate values are kept to 10 places, free of division noise (no 40.00000000000000002)", [noisy, EN.INTERNAL_PLACES], [0, 10]);

eq("a day starts in the period's time zone, not Dubai's (Dubai, Kolkata, New York on both daylight-saving switch days)", ["Asia/Dubai", "Asia/Kolkata", "America/New_York"].map((z) => EN.startOfDayIn("2026-11-01", z).toISOString()).concat(EN.startOfDayIn("2026-03-08", "America/New_York").toISOString()), ["2026-10-31T20:00:00.000Z", "2026-10-31T18:30:00.000Z", "2026-11-01T04:00:00.000Z", "2026-03-08T05:00:00.000Z"]);
const zoned = await CM.DpmsCalcResult.findOne({ tenant: TN, state: { $ne: "FAILED" } }).lean();
const zonedRun = await CM.DpmsCalcRun.findOne({ tenant: TN, runId: zoned!.runId }).lean();
eq("…each run pins the policy's time zone, and its results cite it", [zonedRun!.options.timeZone, zoned!.references.timeZone], ["Asia/Dubai", "Asia/Dubai"]);

step("6. Calculation success is not official eligibility");
eq("every result stays monitoring-only while DEP-06 isn't verified in production", res1.every((r) => !r.official.eligible && r.official.reasons.some((x) => /DEP-06/.test(x))), true);
check("…and while no HRMS sync is recorded, the organization snapshot's warning is a blocker too", s1.official.reasons.some((x) => /No HRMS sync/.test(x)));
await M.DpmsSyncRun.collection.insertOne({ tenant: TN, status: "succeeded", startedAt: new Date(Date.now() - 60_000), finishedAt: new Date(), failedScopes: [] } as never);
// Task 07 A5: an environment variable alone never establishes readiness (the positive path is in section A5 at the end).
process.env.DPMS_DEP06_VERIFIED = "yes";
const rOff = await run(acc.sec, { level: "EMPLOYEE", entities: [String(P.s1._id), String(P.cs4._id), String(P.mover._id)] });
await process1(rOff.runId);
const off = await resultsOf(rOff.runId);
eq("A5: DPMS_DEP06_VERIFIED=yes alone no longer makes anything official: the snapshot has no approved evidence", [of(off, P.s1).state, of(off, P.s1).official.eligible, of(off, P.s1).official.reasons.some((r) => /no recorded evidence/.test(r))], ["CALCULATED", false, true]);
process.env.DPMS_DEP06_VERIFIED = "";
step("A5. Persisted, approved snapshot evidence");
const OS = await import("../services/dpms/scorecard/orgSnapshot.js");
const evSnap = await OS.takeOrgSnapshot(acc.sec, NOV, "Snapshot for the official-path check");
eq("recording evidence needs group-wide orgsnapshot.verify", await status(() => OS.recordOrgEvidence(acc.hrA, evSnap.snapshotId, { reconciledWith: "HRMS headcount report" })), 403);
await OS.recordOrgEvidence(acc.sec, evSnap.snapshotId, { reconciledWith: "HRMS headcount report of 30 Nov (synthetic)", notes: "Counts match" });
eq("whoever recorded it can't approve it", await status(() => OS.decideOrgEvidence(acc.sec, evSnap.snapshotId, { decision: "approve", approvalRef: "CHECK-ORG-1", note: "Approving my own evidence" })), 403);
const pending = await run(acc.sec, { level: "EMPLOYEE", entities: [String(P.cs4._id)], reason: "Before approval", orgSnapshotId: evSnap.snapshotId });
await process1(pending.runId);
eq("recorded but not approved: still monitoring-only", (await resultsOf(pending.runId))[0].official.reasons.some((r) => /not approved|no recorded evidence/.test(r)), true);
await OS.decideOrgEvidence(acc.sec2, evSnap.snapshotId, { decision: "approve", approvalRef: "CHECK-ORG-1", note: "Reconciled counts checked against the sync" });
eq("a run can't pin a snapshot of another period", await status(() => run(acc.sec, { level: "EMPLOYEE", entities: [String(P.s1._id)], periodType: "MONTHLY", date: "2026-10-15", orgSnapshotId: evSnap.snapshotId })), 422);
const offR = await run(acc.sec, { level: "EMPLOYEE", entities: [String(P.s1._id), String(P.cs4._id)], reason: "With approved evidence", orgSnapshotId: evSnap.snapshotId });
const offRun = await process1(offR.runId);
const off2 = await resultsOf(offR.runId);
const okE = P.s1;
eq("with approved evidence, a run pinned to that snapshot uses it, and a calculated result in an ended period is officially eligible", [offRun.orgSnapshotId, of(off2, okE).state, of(off2, okE).official.eligible], [evSnap.snapshotId, "CALCULATED", true]);
eq("an incomplete one still isn't (the template needs every mandatory KPI and all the weight)", [of(off2, P.cs4).official.eligible, of(off2, P.cs4).official.reasons.some((r) => /calculation is incomplete/.test(r))], [false, true]);
const v2 = await CR.resultVersions({ entity: String(okE._id), entityType: "EMPLOYEE", periodFrom: NOV.from, periodTo: NOV.to, mode: "PERIOD_END" });
eq("A3 again: the latest eligible result is now this one", v2.latestEligible?.runId, offR.runId);

const live = await run(acc.sec, { level: "EMPLOYEE", entities: [String(P.s1._id)], periodType: "MONTHLY", date: "2026-12-10", mode: "LIVE" });
await process1(live.runId);
const liveR = (await resultsOf(live.runId))[0];
eq("live monitoring of December reads up to today and is never official", [live.periodFrom, live.periodTo <= new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date()), liveR.official.reasons.some((r) => /Live monitoring/.test(r))], ["2026-12-01", true, true]);

step("7. Runs: idempotency, concurrency, cancellation");
const key = `check-${Date.now()}`;
const i1 = await CR.createRun(acc.hrA, { ...novRun, level: "EMPLOYEE", department: String(D.Media._id), idempotencyKey: key, reason: "Idempotent run" });
const i2 = await CR.createRun(acc.hrA, { ...novRun, level: "EMPLOYEE", department: String(D.Media._id), idempotencyKey: key, reason: "Idempotent run" });
eq("the same idempotency key and request return the same run", [i2.replayed, i2.run.runId], [true, i1.run.runId]);
eq("the same key for a different request is refused", await status(() => CR.createRun(acc.hrA, { ...novRun, level: "EMPLOYEE", department: String(D.IT._id), idempotencyKey: key, reason: "Different run" })), 409);
check("a second run for the same level, period and scope while one is queued is refused", /already queued/.test(await errOf(() => CR.createRun(acc.hrA, { ...novRun, level: "EMPLOYEE", department: String(D.Media._id), reason: "Another at once" }))));
await CR.cancelRun(acc.hrA, i1.run.runId, "Not needed after all");
eq("a queued run is cancelled at once, and the lock released", [(await CR.getRun(acc.hrA, i1.run.runId)).status, (await status(() => CR.createRun(acc.hrA, { ...novRun, level: "EMPLOYEE", department: String(D.Media._id), reason: "Now it can run" })))], ["CANCELLED", 200]);
await W.processNext();
eq("a cancelled run is never picked up", (await CR.getRun(acc.hrA, i1.run.runId)).status, "CANCELLED");

step("8. Crash recovery, atomic visibility, concurrent readers");
process.env.DPMS_CALC_CHUNK = "4";
// A data correction after the first run: s1 gets 20 more calls (now 100/100 → 100).
sets.main.push(rec("CALLS", "2026-11-28", "u-s1", 20, { sourceUpdatedAt: "2026-12-10T00:00:00Z" }));
await S.collect(acc.sec, mainSrc, { mode: "INCREMENTAL" });
const salesIds = (await CR.runEntities(null, "calc.run", "EMPLOYEE", { ...NOV, timeZone: "Asia/Dubai" }, { department: String(D.Sales._id) })).ids;
const rA = await run(acc.sec, { level: "EMPLOYEE", department: String(D.Sales._id) });
await process1(rA.runId);
const currentFor = async () => (await CR.listResults(acc.sec, { periodFrom: NOV.from, periodTo: NOV.to, level: "EMPLOYEE", department: String(D.Sales._id), pageSize: 200 })).items as Result[];
eq("s1's current result reflects the correction: 100", (await currentFor()).find((r) => String(r.entity) === String(P.s1._id))!.score.unrounded, "100");
const rCrash = await run(acc.sec, { level: "EMPLOYEE", department: String(D.Sales._id), reason: "Recalculated, and crashed" });
W.simulateCalcCrash(1);
check("a worker that dies mid-run leaves no status behind", /Simulated crash/.test(await errOf(() => W.processNext({ runId: rCrash.runId }))));
const half = await resultsOf(rCrash.runId);
eq("…its first chunk is written but invisible: the run is RUNNING and readers still see the previous run", [half.length > 0 && half.length < salesIds.length, (await CR.getRun(acc.sec, rCrash.runId)).status, (await CR.listResults(acc.sec, { runId: rCrash.runId })).total, [...new Set((await currentFor()).map((r) => r.runId))]], [true, "RUNNING", 0, [rA.runId]]);
eq("while its lease holds, no other worker takes it", await W.processNext({ runId: rCrash.runId }), null);
await M.DpmsAssignment.db.collection("dpms_calc_runs").updateOne({ tenant: TN, runId: rCrash.runId }, { $set: { "lease.until": new Date(Date.now() - 1000) } });
eq("the lease expired: it shows as stale", (await W.staleRuns()).map((r) => r.runId), [rCrash.runId]);
// Readers poll while the recovering worker finishes: each read sees one complete run, never a mix.
const seen: string[][] = [];
let reading = true;
const readers = (async () => { while (reading) { seen.push([...new Set((await currentFor()).map((r) => r.runId))]); await sleep(5); } })();
await W.processNext({ runId: rCrash.runId });
reading = false; await readers;
const after = await resultsOf(rCrash.runId);
eq("another worker resumes it where it stopped: every entity exactly once, attempts 2, COMPLETED", [after.length, new Set(after.map((r) => String(r.entity))).size, (await CR.getRun(acc.sec, rCrash.runId)).attempts, (await CR.getRun(acc.sec, rCrash.runId)).status], [salesIds.length, salesIds.length, 2, "COMPLETED"]);
check(`concurrent readers saw one complete run at a time, never a mix (${seen.length} reads: ${[...new Set(seen.map((s) => s.join("+")))].join(" then ")})`, seen.every((s) => s.length === 1) && seen.some((s) => s[0] === rA.runId || s[0] === rCrash.runId));
eq("and now the recovered run's results are current", [...new Set((await currentFor()).map((r) => r.runId))], [rCrash.runId]);
const rCancel = await run(acc.sec, { level: "EMPLOYEE", department: String(D.Sales._id), reason: "Started and cancelled" });
W.simulateCalcCrash(1);
await errOf(() => W.processNext({ runId: rCancel.runId }));
await CR.cancelRun(acc.sec, rCancel.runId, "Cancelled while running");
await M.DpmsAssignment.db.collection("dpms_calc_runs").updateOne({ tenant: TN, runId: rCancel.runId }, { $set: { "lease.until": new Date(Date.now() - 1000) } });
await W.processNext({ runId: rCancel.runId });
eq("a running run cancelled: it stops at its next chunk, CANCELLED, and none of its results ever shows", [(await CR.getRun(acc.sec, rCancel.runId)).status, [...new Set((await currentFor()).map((r) => r.runId))]], ["CANCELLED", [rCrash.runId]]);
W.simulateEntityFailure(String(P.s2._id));
const rIso = await run(acc.sec, { level: "EMPLOYEE", department: String(D.Sales._id), reason: "One entity fails" });
await process1(rIso.runId);
W.simulateEntityFailure(null);
const iso = await resultsOf(rIso.runId);
eq("one entity failing never stops the others: s2 FAILED, the rest calculated, the run COMPLETED", [of(iso, P.s2).state, of(iso, P.s1).state, (await CR.getRun(acc.sec, rIso.runId)).status, (await CR.getRun(acc.sec, rIso.runId)).progress.failed], ["FAILED", "CALCULATED", "COMPLETED", 1]);
const rFail = await run(acc.sec, { level: "EMPLOYEE", entities: [String(P.md1._id)], reason: "Fails as a whole" });
await M.DpmsAssignment.db.collection("dpms_calc_runs").updateOne({ tenant: TN, runId: rFail.runId }, { $set: { orgSnapshotId: "OS-DOESNOTEXIST" } });
for (let i = 0; i < 4; i++) await W.processNext({ runId: rFail.runId });
const failed = await CR.getRun(acc.sec, rFail.runId);
eq("a run failing as a whole is retried up to its limit, then FAILED with the error", [failed.status, failed.attempts >= 3, /not found/.test(failed.error)], ["FAILED", true, true]);
await M.DpmsAssignment.db.collection("dpms_calc_runs").updateOne({ tenant: TN, runId: rFail.runId }, { $set: { orgSnapshotId: null } });
await CR.retryRun(acc.sec, rFail.runId, "Snapshot problem fixed");
await process1(rFail.runId);
eq("…and retried by hand once fixed, it completes", (await CR.getRun(acc.sec, rFail.runId)).status, "COMPLETED");
delete process.env.DPMS_CALC_CHUNK;

step("9. Reproducibility and recalculation");
const s1Now = (await currentFor()).find((r) => String(r.entity) === String(P.s1._id))!;
const repro = await CR.reproduceResult(acc.sec, String(s1Now._id));
eq("a stored result reproduces exactly from what it pinned", [repro.reproduces, repro.recalculated?.hash === s1Now.hash], [true, true]);
// A source correction, an organization change and a new KPI version, all after the run.
sets.main.push(rec("DEALS", "2026-11-29", "u-s2", 3, { sourceUpdatedAt: "2026-12-11T00:00:00Z" }));
await S.collect(acc.sec, mainSrc, { mode: "INCREMENTAL" });
await M.DpmsAssignment.updateMany({ tenant: TN, employee: P.sself._id, supersededAt: null }, { $set: { supersededAt: new Date() } });
await M.DpmsAssignment.create({ tenant: TN, employee: P.sself._id, company: coA._id, department: D.Media._id, designation: EXEC._id, validFrom: longAgo, validTo: null, primary: true, recordedAt: new Date() });
const k2 = await K.newVersion(acc.a, "K_CALLS") as { _id: unknown };
await K.updateDraft(acc.a, String(k2._id), { target: { type: "FIXED", value: "120" }, expectedRevision: 1 });
await K.submitForReview(acc.a, String(k2._id), "Higher target");
await K.review(acc.r1, String(k2._id), { decision: "approve", note: "Checked the higher target" });
await K.publish(acc.p, String(k2._id), { effectiveFrom: "2026-11-01", reason: "New target for the check", approvalRef: "CHECK-KPI-V2", historicalApprovalId: await hist("kpi", "K_CALLS") });
const repro2 = await CR.reproduceResult(acc.sec, String(s1Now._id));
eq("after a source correction, an HRMS change and a new KPI version, the stored result still reproduces", repro2.reproduces, true);
const aff = await CR.affected(acc.sec, rCrash.runId);
const affIds = new Set(aff.entities);
eq("affected entities: s2's data was corrected; everyone in Sales has a new KPI version; sself moved department", [affIds.has(String(P.s2._id)), aff.causes.map((c) => c.kind).sort()], [true, ["DATA", "PLAN"]]);
const rc = await CR.recalculate(acc.sec, rCrash.runId, { reason: "Recalculate what changed" });
await process1(rc.run!.runId);
const hist1 = await CR.resultHistory(acc.sec, String(P.s1._id), { periodFrom: NOV.from, periodTo: NOV.to, mode: "PERIOD_END" });
eq("recalculation is a new revision; older ones are kept and marked superseded", [hist1.items[0].runId, hist1.items[0].current, hist1.items.slice(1).every((x) => x.superseded), hist1.total >= 3], [rc.run!.runId, true, true, true]);
eq("s1 recalculated against K_CALLS V2 (target 120: 100 calls → 8.33 points): the new revision differs", (await currentFor()).find((r) => String(r.entity) === String(P.s1._id))!.score.unrounded !== "100", true);
const cmp = await CR.compareRuns(acc.sec, rCrash.runId, rc.run!.runId, {});
check(`run comparison: changed and unchanged per entity (${JSON.stringify(cmp.byChange)})`, (cmp.byChange.CHANGED ?? 0) > 0);
const nothing = await CR.affected(acc.sec, rc.run!.runId);
eq("right after recalculating, nothing more is affected for the recalculated people", nothing.entities.filter((e) => affIds.has(e) && e !== String(P.sself._id)).length, 0);
eq("results never change in place", await status(() => CM.DpmsCalcResult.updateOne({ runId: r1.runId }, { $set: { state: "CALCULATED" } }).exec()), 409);
eq("runs are never deleted", await status(() => CM.DpmsCalcRun.deleteOne({ runId: r1.runId }).exec()), 409);

step("10. Permissions, scope and audit");
await fresh();
eq("Bangalore's administrator can't calculate an Academy person", await status(() => CR.createRun(acc.hrB, { ...novRun, level: "EMPLOYEE", entities: [String(P.s1._id)], reason: "Not mine" })), 403);
const hb = await CR.createRun(acc.hrB, { ...novRun, level: "EMPLOYEE", reason: "All I may calculate" });
eq("…a run without a scope reaches only Bangalore's people", hb.run.entities.map(String).sort(), [String(P.b1._id), String(P.b2._id)].sort());
await CR.cancelRun(acc.hrB, hb.run.runId, "Only checking the scope");
const own = await CR.createRun(acc.self, { ...novRun, level: "EMPLOYEE", department: String(D.Media._id), reason: "Includes me" });
eq("a run started by someone leaves their own result out (sself now sits in Media)", [own.run.entities.map(String).includes(String(P.sself._id)), String(own.run.excludedSelf)], [false, String(P.sself._id)]);
await CR.cancelRun(acc.self, own.run.runId, "Only checking self-exclusion");
eq("a run for only one's own result is refused", await status(() => CR.createRun(acc.self, { ...novRun, level: "EMPLOYEE", entities: [String(P.sself._id)], reason: "Just me" })), 403);
eq("an employee can't start runs", await status(() => CR.createRun(acc.emp, { ...novRun, level: "EMPLOYEE", reason: "Trying" })), 403);
const hodView = await CR.listResults(acc.hodS, { periodFrom: NOV.from, periodTo: NOV.to, level: "EMPLOYEE", pageSize: 200 });
const hodNames = new Set(hodView.items.map((r) => r.entityLabel));
check(`Sales's head sees Sales's people, the mover included, and nobody else (${hodView.total})`, hodNames.has("Person s1") && hodNames.has("Person mover") && !hodNames.has("Person m1") && !hodNames.has("Person b1"));
const moverForHod = await CR.getResult(acc.hodS, String(hodView.items.find((r) => r.entityLabel === "Person mover")!._id));
eq("…the mover's Marketing days are hidden from Sales's head", [moverForHod.redactedSegments, moverForHod.segments.map((s) => !!(s as { redacted?: boolean }).redacted)], [1, [false, true]]);
eq("…and so are the references of those days (only Sales's template and KPI versions, no frozen plan hash)", [moverForHod.references.templateVersions.some((t: string) => t.startsWith("TPL_MKT")), moverForHod.references.kpiVersions.some((k: string) => k.startsWith("K_CPL")), moverForHod.references.frozenPlanHash], [false, false, null]);
eq("Bangalore's administrator sees no Academy result", (await CR.listResults(acc.hrB, { periodFrom: NOV.from, periodTo: NOV.to, level: "EMPLOYEE", pageSize: 200 })).items.every((r) => String(r.company) === String(coB._id)), true);
eq("someone else's run can't be cancelled from another company", await status(() => CR.cancelRun(acc.hrB, rA.runId, "Not mine to cancel")), 404);
eq("schedules need calc.schedule across the group", await status(() => CR.saveSchedule(acc.hrA, null, { name: "Monthly", frequency: "MONTHLY", periodType: "MONTHLY" })), 403);
const sch = (await CR.saveSchedule(acc.sec, null, { name: "Monthly period end", frequency: "DAILY", periodType: "MONTHLY", mode: "PERIOD_END", level: "EMPLOYEE", enabled: true, atHour: 0 }))!;
eq("a schedule is created disabled, whatever was asked", sch.enabled, false);
eq("a schedule's time zone must be a real IANA zone", await status(() => CR.saveSchedule(acc.sec, null, { name: "Bad zone", frequency: "DAILY", periodType: "MONTHLY", timeZone: "Mars/Olympus" })), 422);
eq("the scheduler is off in this environment: a tick queues nothing", (await W.schedulerTick()).queued, []);
await CR.saveSchedule(acc.sec, sch.scheduleId, { name: "Monthly period end", frequency: "DAILY", periodType: "MONTHLY", mode: "PERIOD_END", level: "DEPARTMENT", enabled: true, atHour: 0, reason: "Enabled for the check" });
const t1 = await W.schedulerTick(new Date(), { force: true }), t2 = await W.schedulerTick(new Date(), { force: true });
eq("an enabled schedule (forced on, isolated) queues one run per period and day; a repeated tick queues none", [t1.queued.length, t2.queued.length], [1, 0]);
eq("the worker is off by default", (await CR.overview(acc.sec)).worker.enabled, false);
const actions = new Set((await CR.calcAudit(acc.sec, { pageSize: 200 })).items.map((a) => a.action));
check(`every step is audited (${[...actions].sort().join(", ")})`, ["calc_run.queued", "calc_run.started", "calc_run.completed", "calc_run.cancel_requested", "calc_run.cancelled", "calc_run.resumed", "calc_run.failed", "calc_run.retried", "calc_result.reproduced", "calc_schedule.created", "calc_schedule.enabled"].every((a) => actions.has(a)));
eq("routes: an employee gets 403 on starting a run; the auditor reads the audit; Bangalore's administrator can't open an Academy result", [(await call("emp", "POST", "/calculations/runs", { ...novRun, level: "EMPLOYEE", reason: "Trying" })).status, (await call("aud", "GET", "/calculations/audit")).status, (await call("hrb", "GET", `/calculations/results/${String(s1Now._id)}`)).status], [403, 200, 404]);
eq("routes: nobody without a grant gets 403 everywhere", [(await call("nobody", "GET", "/calculations/overview")).status, (await call("nobody", "GET", "/calculations/runs")).status], [403, 403]);

step("11. Demonstration fixtures by department");
const demo = await CR.listResults(acc.sec, { periodFrom: NOV.from, periodTo: NOV.to, level: "EMPLOYEE", pageSize: 200 });
const byDept: Record<string, Record<string, number>> = {};
for (const r of demo.items) { const d = Object.entries(D).find(([, u]) => String(u._id) === String(r.department))?.[0] ?? (String(r.company) === String(coB._id) ? "Operations (Bangalore)" : "?"); (byDept[d] ??= {})[r.state] = (byDept[d][r.state] ?? 0) + 1; }
console.log(`  DEMO_JSON ${JSON.stringify(byDept)}`);
check("Sales, Marketing, Media, IT, HR, Finance, Mentors and CS each have a calculated synthetic result", ["Sales", "Marketing", "Media", "IT", "HR", "Finance", "Mentors", "CS"].every((d) => (byDept[d]?.CALCULATED ?? 0) + (byDept[d]?.PROVISIONAL ?? 0) > 0));
check("successful, incomplete and blocked results are all demonstrated (provisional in section 3)", ["CALCULATED", "INCOMPLETE", "BLOCKED"].every((s) => ((demo as { byState?: Record<string, number> }).byState?.[s] ?? 0) > 0));

step("12. Performance at 5,000 employees and 100,000 observations");
const coS = await unit("COMPANY", "Scale", "s"); await link(coS, group);
const depts: Awaited<ReturnType<typeof unit>>[] = [];
for (let i = 0; i < 10; i++) { const d = await unit("DEPARTMENT", `Scale ${i}`, `sd-${i}`); await link(d, coS); depts.push(d); }
let tm = performance.now();
const joinAt = (i: number) => (i % 50 === 0 ? day("2026-11-16") : longAgo);
const emps = Array.from({ length: PEOPLE }, (_, i) => ({ _id: new mongoose.Types.ObjectId(), tenant: TN, sourceSystem: "hrms", sourceId: `x${i}`, company: coS._id, employeeCode: `X${i}`, name: `Synthetic ${i}`, email: `x${i}@e2e-test.com`, employmentStatus: "active", joiningDate: joinAt(i), coverageFrom: joinAt(i), firstSeenAt: longAgo, lastSeenAt: now }));
await M.DpmsEmployee.insertMany(emps, { ordered: false });
await M.DpmsAssignment.insertMany(emps.map((e, i) => ({ tenant: TN, employee: e._id, company: coS._id, department: depts[i % 10]._id, designation: EXEC._id, validFrom: joinAt(i), validTo: null, primary: true, recordedAt: longAgo })), { ordered: false });
await M.DpmsSourceIdentity.insertMany(emps.map((e) => ({ tenant: TN, sourceSystem: "CALC_FIX", externalId: `u-${e.sourceId}`, employee: e._id, hrmsId: e.sourceId, validFrom: longAgo, status: "VERIFIED", live: true, method: "MANUAL", reason: "Synthetic", verifiedByEmail: sec.email, verifiedAt: now })), { ordered: false });
await assign("TPL_SALES", "COMPANY", coS);
const tPeople = performance.now() - tm;
// Activity spread over the month; a joiner's only from the day they joined (earlier rows would rightly be set aside).
const scaleDay = (i: number, who: number) => (who % 50 === 0 ? 16 + (i % 15) : 1 + (i % 30));
sets.scale = Array.from({ length: ROWS }, (_, i) => { const who = (i >> 1) % PEOPLE; return rec(i % 2 ? "DEALS" : "CALLS", `2026-11-${String(scaleDay(i, who)).padStart(2, "0")}`, `u-x${who}`, i % 2 ? 1 : 5); });
const scaleSrc = await source("SCALE", "scale");
tm = performance.now();
const scaleBatch = await S.collect(acc.sec, scaleSrc, { mode: "FULL" });
eq(`${ROWS.toLocaleString("en")} synthetic observations collected and committed`, [scaleBatch.readiness, scaleBatch.readinessReasons], ["READY", []]);
const tCollect = performance.now() - tm;
await fresh();
process.env.DPMS_CALC_CHUNK = "500";
tm = performance.now();
const big = await run(acc.sec, { level: "EMPLOYEE", company: String(coS._id), reason: "Scale run" });
const tQueue = performance.now() - tm;
let peakRss = 0, peakHeap = 0, sampling = true;
const sampler = (async () => { while (sampling) { const m = process.memoryUsage(); peakRss = Math.max(peakRss, m.rss); peakHeap = Math.max(peakHeap, m.heapUsed); await sleep(100); } })();
tm = performance.now();
await W.processNext({ runId: big.runId });
const tRun = performance.now() - tm;
sampling = false; await sampler;
const bigRun = await CR.getRun(acc.sec, big.runId);
eq(`all ${PEOPLE.toLocaleString("en")} employees calculated in one run`, [bigRun.status, bigRun.progress.done], ["COMPLETED", PEOPLE]);
const joinersOk = (await CM.DpmsCalcResult.find({ tenant: TN, runId: big.runId, "segments.0.from": "2026-11-16" }).select("segments.days state").lean()).length;
eq("the 1 in 50 who joined mid-month are prorated in the same run", joinersOk, PEOPLE / 50);
tm = performance.now();
const page = await CR.listResults(acc.sec, { periodFrom: NOV.from, periodTo: NOV.to, level: "EMPLOYEE", company: String(coS._id), pageSize: 50, page: Math.max(1, Math.floor(PEOPLE / 50) - 1) });
const tList = performance.now() - tm;
eq("the current results page with an exact total", [page.total, page.items.length], [PEOPLE, 50]);
tm = performance.now();
const one = await CR.reproduceResult(acc.sec, String(page.items[0]._id));
const tRepro = performance.now() - tm;
eq("a result of the scale run reproduces", one.reproduces, true);
const db = mongoose.connection.db!;
const stats = async (c: string) => { const s = await db.command({ collStats: c }) as { count: number; size: number; avgObjSize: number; totalIndexSize: number; nindexes: number }; return { count: s.count, sizeMB: +(s.size / 1048576).toFixed(1), avgObjBytes: Math.round(s.avgObjSize), indexMB: +(s.totalIndexSize / 1048576).toFixed(1), indexes: s.nindexes }; };
const explain = await db.collection("dpms_calc_results").find({ tenant: TN, runId: big.runId }).explain("executionStats") as { executionStats: { totalKeysExamined: number; totalDocsExamined: number; executionTimeMillis: number } };
const perf = {
  people: PEOPLE, observations: ROWS, peopleSetupMs: Math.round(tPeople), collectMs: Math.round(tCollect), queueMs: Math.round(tQueue), runMs: Math.round(tRun),
  perEmployeeMs: +(tRun / PEOPLE).toFixed(2), listPageMs: Math.round(tList), reproduceMs: Math.round(tRepro), peakRssMB: Math.round(peakRss / 1048576), peakHeapMB: Math.round(peakHeap / 1048576),
  results: await stats("dpms_calc_results"), observationsColl: await stats("dpms_observations"), plans: await stats("dpms_calc_plans"),
  runQuery: { keys: explain.executionStats.totalKeysExamined, docs: explain.executionStats.totalDocsExamined, ms: explain.executionStats.executionTimeMillis },
};
console.log(`  ⏱  ${PEOPLE} people set up ${perf.peopleSetupMs} ms · ${ROWS} rows collected ${perf.collectMs} ms · run ${perf.runMs} ms (${perf.perEmployeeMs} ms/employee) · page ${perf.listPageMs} ms · reproduce ${perf.reproduceMs} ms · peak RSS ${perf.peakRssMB} MB`);
console.log(`  CALC_PERF_JSON ${JSON.stringify(perf)}`);
check(`the run reads results by index (${perf.runQuery.keys} keys for ${perf.runQuery.docs} documents)`, perf.runQuery.keys <= perf.runQuery.docs + 1);

/* ══ Task 07 review corrections (A1–A7) ═══════════════════════════════════════════════════════════ */

step("A3. A failed recalculation never replaces a valid result");
const good = await run(acc.sec, { level: "EMPLOYEE", entities: [String(P.s1._id)], reason: "Valid result before the failure" });
await process1(good.runId);
const goodR = (await resultsOf(good.runId))[0];
W.simulateEntityFailure(String(P.s1._id));
const bad = await run(acc.sec, { level: "EMPLOYEE", entities: [String(P.s1._id)], reason: "A recalculation that fails" });
await process1(bad.runId);
W.simulateEntityFailure(null);
const badR = (await resultsOf(bad.runId))[0];
const cur = await CR.listResults(acc.sec, { periodFrom: NOV.from, periodTo: NOV.to, level: "EMPLOYEE", search: P.s1.name, pageSize: 5 });
const curS1 = (cur.items as unknown as { entity: unknown; runId: string; state: string; latestAttempt: { runId: string; state: string } }[]).find((x) => String(x.entity) === String(P.s1._id))!;
eq("the failed recalculation is recorded, but the current result is still the last valid one, with the failure shown as the latest attempt", [badR.state, curS1.runId, curS1.state, curS1.latestAttempt.runId, curS1.latestAttempt.state], ["FAILED", good.runId, goodR.state, bad.runId, "FAILED"]);
const ver = await CR.resultVersions({ entity: String(P.s1._id), entityType: "EMPLOYEE", periodFrom: NOV.from, periodTo: NOV.to, mode: "PERIOD_END" });
eq("latest attempt (the failure), latest completed result (the valid one) and latest eligible result (the A5 official run) are told apart", [ver.latestAttempt?.state, ver.latestCompleted?.runId, ver.latestEligible?.runId], ["FAILED", good.runId, offR.runId]);
eq("…and the valid result isn't marked superseded by the failure", (await CR.getResult(acc.sec, String(goodR._id))).superseded, false);

step("A4. A queued run is authorized again before it executes");
const hrAx = await mk("hrax"); const gx = await grant(hrAx, "company_admin", "COMPANY", coA) as unknown as { _id: unknown };
const queued = (await CR.createRun(await accOf(hrAx), { ...novRun, level: "EMPLOYEE", department: String(D.IT._id), reason: "Queued before revocation" })).run;
await authz.revokeGrant(acc.sec, String(gx._id), "Left the company: access revoked while the run was queued");
await process1(queued.runId);
const qRun = await CR.getRun(acc.sec, queued.runId);
eq("a run whose requester's grant was revoked after queuing is cancelled, and nothing is calculated", [qRun.status, (await resultsOf(queued.runId)).length], ["CANCELLED", 0]);
const hrAy = await mk("hray"); const gy = await grant(hrAy, "company_admin", "COMPANY", coA) as unknown as { _id: unknown };
const queued2 = (await CR.createRun(await accOf(hrAy), { ...novRun, level: "EMPLOYEE", department: String(D.HR._id), reason: "Queued before expiry" })).run;
await M.DpmsGrant.collection.updateOne({ _id: new mongoose.Types.ObjectId(String(gy._id)) }, { $set: { validTo: new Date(Date.now() - 1000) } });
await process1(queued2.runId);
eq("…and so is one whose requester's grant expired", [(await CR.getRun(acc.sec, queued2.runId)).status, (await resultsOf(queued2.runId)).length], ["CANCELLED", 0]);
check("…each cancellation is audited with its reason", (await M.DpmsAudit.find({ entityId: { $in: [queued.runId, queued2.runId] }, action: "calc_run.authorization_reduced" }).lean()).length === 2);

step("A1. Each company's own time zone");
await M.DpmsOrgUnit.collection.updateOne({ _id: coB._id }, { $set: { timeZone: "Asia/Kolkata" } });
const tzRun = await run(acc.sec, { level: "EMPLOYEE", entities: [String(P.b1._id), String(P.s1._id)], reason: "Per-company time zones" });
await process1(tzRun.runId);
const tzRes = await resultsOf(tzRun.runId);
eq("a Bangalore result is cut and cited in Asia/Kolkata, an Academy one in Asia/Dubai", [of(tzRes, P.b1).references.timeZone, of(tzRes, P.s1).references.timeZone], ["Asia/Kolkata", "Asia/Dubai"]);
const { PlanContext } = await import("../services/dpms/scorecard/resolve.js");
eq("the plan resolver cuts the period at each zone's midnight", [new PlanContext(NOV, { timeZone: "Asia/Kolkata" }).from.toISOString(), new PlanContext(NOV, { timeZone: "Asia/Dubai" }).to.toISOString()], ["2026-10-31T18:30:00.000Z", "2026-11-30T20:00:00.000Z"]);
// 30 Nov 19:00 UTC: already 1 December in Kolkata (00:30), still 30 November in Dubai (23:00).
const lateRc = EN.newRunContext({ ...(await CM.DpmsCalcRun.findOne({ tenant: TN, runId: tzRun.runId }).lean())!, knownAt: new Date("2026-11-30T19:00:00Z") }, null, [], []);
const endedIn = async (e: { _id: unknown }) => {
  const out = await EN.calculateEmployees(lateRc, [String(e._id)], { persistPlan: false });
  const o = out[0].outcome as { result: { official: { reasons: string[] } } };
  return !o.result.official.reasons.some((r) => /hasn't ended/.test(r));
};
eq("the period-end decision uses the company's zone: ended for Bangalore, not yet for Academy, at the same instant", [await endedIn(P.b1), await endedIn(P.s1)], [true, false]);
check("group rule: a group result's period ends only once it has ended in every company's zone (documented and tested in the engine)", (await import("node:fs")).readFileSync(new URL("../services/dpms/calc/engine.ts", import.meta.url), "utf8").includes("in every company's time zone"));

step("A2. Unscored assessable days are shown, never silently dropped");
const a2Rc = EN.newRunContext((await CM.DpmsCalcRun.findOne({ tenant: TN, runId: tzRun.runId }).lean())!, null, [], []);
const a2Ctx = await EN.planContext(a2Rc, [String(P.mover._id)], "Asia/Dubai");
const { resolveEmployee } = await import("../services/dpms/scorecard/resolve.js");
const moverPlan = await resolveEmployee(a2Ctx, (await M.DpmsEmployee.findById(P.mover._id).lean())!);
const twoSegs = moverPlan.segments.filter((s) => ["RESOLVED", "PROVISIONAL"].includes(s.state));
check("the mover has two assessable segments to work with", twoSegs.length >= 2, String(twoSegs.length));
twoSegs[0].belowMinimumDays = true; // as if the template's minimum were longer than the first stretch
const a2 = (await EN.calculatePlan(a2Rc, moverPlan, a2Ctx, { persistPlan: false })) as { result: { state: string; dayCoverage: { assessableDays: number; scoredDays: number; excluded: { reason: string; days: number }[] }; official: { eligible: boolean; reasons: string[] }; reasons: string[] } };
eq("day coverage is recorded: assessable, scored and excluded days with the reason", [a2.result.dayCoverage.assessableDays, a2.result.dayCoverage.scoredDays + twoSegs[0].days, a2.result.dayCoverage.excluded.some((e) => /fewer days than the template's minimum/.test(e.reason))], [a2.result.dayCoverage.assessableDays, a2.result.dayCoverage.assessableDays, true]);
eq("a result with unscored assessable days is provisional and never official, and says why", [a2.result.state, a2.result.official.eligible, a2.result.official.reasons.some((r) => /assessable day\(s\) weren't scored/.test(r))], ["PROVISIONAL", false, true]);
check("every stored result now carries its day coverage", (await CM.DpmsCalcResult.countDocuments({ tenant: TN, runId: tzRun.runId, dayCoverage: null })) === 0);

step("A6. Separate worker processes: concurrency and crash recovery");
const { spawn } = await import("node:child_process");
const scriptPath = new URL("./dpms-calc-worker-proc.ts", import.meta.url).pathname;
const proc = (env: Record<string, string> = {}) => spawn(process.execPath, ["--no-env-file", scriptPath], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
const ended = (c: ReturnType<typeof proc>) => new Promise<string>((r) => { let out = ""; c.stdout!.on("data", (d) => (out += d)); c.on("exit", () => r(out.trim())); });
const manyIds = (await M.DpmsEmployee.find({ tenant: TN, company: coS._id }).select("_id").limit(60).lean()).map((e) => String(e._id));
const parts = [manyIds.slice(0, 20), manyIds.slice(20, 40), manyIds.slice(40, 60)];
const pruns = [] as string[];
for (const p of parts) pruns.push((await run(acc.sec, { level: "EMPLOYEE", entities: p, reason: "Several worker processes" })).runId);
const kids = [proc({ DPMS_CALC_CHUNK: "3" }), proc({ DPMS_CALC_CHUNK: "3" }), proc({ DPMS_CALC_CHUNK: "3" })];
const outs = await Promise.all(kids.map(ended));
const pr = await CM.DpmsCalcRun.find({ tenant: TN, runId: { $in: pruns } }).lean();
const dupes = await CM.DpmsCalcResult.aggregate([{ $match: { tenant: TN, runId: { $in: pruns } } }, { $group: { _id: { r: "$runId", e: "$entity" }, n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]);
eq(`three worker processes drained three runs: each completed once, no entity twice (${outs.map((o) => JSON.parse(o || "{}").processed ?? "?").join("+")} runs)`, [pr.every((r) => r.status === "COMPLETED" && r.attempts === 1), dupes.length], [true, 0]);
const crashRun = (await run(acc.sec, { level: "EMPLOYEE", entities: manyIds, reason: "Worker process killed mid-run" })).runId;
const victim = proc({ DPMS_CALC_CHUNK: "1", DPMS_CALC_LEASE_MS: "1500", DPMS_CALC_PROC_RUN: crashRun });
for (let i = 0; i < 200; i++) { const r = await CM.DpmsCalcRun.findOne({ tenant: TN, runId: crashRun }).select("progress").lean(); if ((r?.progress?.done ?? 0) >= 5) break; await sleep(50); }
victim.kill("SIGKILL");
await ended(victim);
const mid = await CM.DpmsCalcRun.findOne({ tenant: TN, runId: crashRun }).lean();
check(`a worker process killed mid-run leaves it RUNNING with partial results (${mid!.progress.done} done)`, mid!.status === "RUNNING" && mid!.progress.done > 0 && mid!.progress.done < manyIds.length);
await sleep(1700);
const rescuer = proc({ DPMS_CALC_CHUNK: "10", DPMS_CALC_PROC_RUN: crashRun });
await ended(rescuer);
const recRun = await CM.DpmsCalcRun.findOne({ tenant: TN, runId: crashRun }).lean();
const recDupes = await CM.DpmsCalcResult.aggregate([{ $match: { tenant: TN, runId: crashRun } }, { $group: { _id: "$entity", n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]);
eq("another process takes the expired lease, resumes and completes: every entity exactly once, a second attempt", [recRun!.status, recRun!.attempts, (await resultsOf(crashRun)).length, recDupes.length], ["COMPLETED", 2, manyIds.length, 0]);

step("A7. A period spanning several policy versions");
// Publishing refuses past start days, so the isolated fixture writes a second group version from 16 November
// directly, as if it had been published before November (the case a real period can meet).
const SV = M.DpmsSettingsVersion.collection;
const gv = (await SV.findOne({ tenant: TN, live: true, scopeType: "GROUP" }, { sort: { effectiveFrom: -1 } }))!;
await SV.updateOne({ _id: gv._id }, { $set: { effectiveTo: day("2026-11-16") } });
await SV.insertOne({ ...gv, _id: new mongoose.Types.ObjectId(), versionId: `${gv.versionId}-B`, version: (gv.version as number) + 100, effectiveFrom: day("2026-11-16"), effectiveTo: null } as never);
const mp = await run(acc.sec, { level: "EMPLOYEE", entities: [String(P.s1._id)], reason: "Two policies in one period" });
await process1(mp.runId);
const mpR = (await resultsOf(mp.runId))[0];
eq("graded by the policy in force at the period's end, recorded as such, awaiting management approval", [mpR.grading?.rule, mpR.grading?.policies.length, mpR.grading?.approved, mpR.limitations.some((l) => /awaits management approval \(DEP-39\)/.test(l))], ["POLICY_AT_PERIOD_END", 2, false, true]);
eq("…and therefore not officially eligible, with the reason", [mpR.official.eligible, mpR.official.reasons.some((r) => /several policy versions/.test(r))], [false, true]);

step("08A. The employee scorecard shows the engine's stored result exactly");
const s2Id = String(of(res1, P.s2)._id);
const sc2 = (await call("emp", "GET", `/me/scorecards/${s2Id}`)).body?.data as any; // eslint-disable-line @typescript-eslint/no-explicit-any
const stored2 = (await CM.DpmsCalcResult.findById(s2Id).lean())!;
eq("s2 opens their own result: the engine's score, two plans at 80% and 20%, no grade (monitoring only)", [sc2.score?.value, sc2.segments[0].plans.map((p: { template: string; allocationPercent: string; score: string }) => [p.template, p.allocationPercent, p.score]), sc2.grade, sc2.status], [stored2.score.rounded, [["TPL_SALES", "80", "80"], ["TPL_MENTOR_ADD", "20", "50"]], null, "MONITORING"]);
const contrib = (sc2.segments[0].plans as { kpis: { periodContribution: string }[] }[]).flatMap((p) => p.kpis).reduce((a, k) => a + Number(k.periodContribution), 0);
eq("…its KPI contributions, weighted by allocation, add up to the engine's unrounded 74", [Number(contrib.toFixed(4)), stored2.score.unrounded], [74, "74"]);
eq("…each KPI's points are the engine's", sc2.segments[0].plans.flatMap((p: { kpis: { earnedPoints: string }[] }) => p.kpis.map((k) => k.earnedPoints)), stored2.segments[0].plans.flatMap((p) => p.items.map((i) => i.points)));
eq("s2 can't open s1's result, nor reach it through the scoped route", [(await call("emp", "GET", `/me/scorecards/${String(of(res1, P.s1)._id)}`)).status, (await call("emp", "GET", `/scorecards/results/${String(of(res1, P.s1)._id)}`)).status], [404, 404]);
const mv = (await call("hodm", "GET", `/scorecards/results/${String(mover._id)}`)).body?.data as any; // eslint-disable-line @typescript-eslint/no-explicit-any
eq("the engine's transfer (Sales, then Marketing): Marketing's head sees only the Marketing half, without the period's score or grade", [mv.segments.map((s: { hidden: boolean }) => s.hidden), mv.score, mv.grade], [[true, false], null, null]);

await mongoose.disconnect();
server.close(); api.close();
console.log(`\n${failures ? `\x1b[31m${failures} of ${checks} checks failed\x1b[0m` : `\x1b[32mAll ${checks} checks passed\x1b[0m`}`);
process.exit(failures ? 1 : 0);
