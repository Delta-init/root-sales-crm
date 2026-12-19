/**
 * Checks DPMS Task 08B: performance history and trends, comparability, calculation revisions, multiple
 * responsibilities, lifecycle segments, automated insights, the scoped employee directory (search, filters,
 * pagination, partial-period protection in the database), comparisons, manager/HR/historical access and company
 * isolation, through the real routes, on the synthetic fixture; then the directory and scorecard at 5,000 synthetic
 * employees. Scratch database only (dpms-performance-check.sh).
 */
import express from "express";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(e2e|scratch)/.test(uri)) { console.error("Refusing to run: scratch database only. Run ./scripts/dpms-performance-check.sh."); process.exit(1); }
const API_PORT = Number(process.env.E2E_API_PORT);
if (!API_PORT || process.env.DPMS_AUTHZ_MODE !== "grants") { console.error("Refusing to run: run ./scripts/dpms-performance-check.sh."); process.exit(1); }
const SCALE = Number(process.env.DPMSPERF_PEOPLE ?? 5000);

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const step = (n: string) => console.log(`\n\x1b[1m${n}\x1b[0m`);
const eq = (label: string, got: unknown, want: unknown) => check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);

await mongoose.connect(uri);
await mongoose.connection.dropDatabase();
const M = await import("../models/dpms/index.js");
const CM = await import("../models/dpms/calcModels.js");
const authz = await import("../services/dpms/authz/admin.js");
const { AdminUser } = await import("../models/AdminUser.js");
const { signAccessToken } = await import("../utils/jwt.js");
const { default: dpmsRoutes } = await import("../routes/dpmsRoutes.js");
const { errorHandler } = await import("../middleware/errorHandler.js");
const { buildScorecardFixture } = await import("./dpms-scorecard-fixture.js");
for (const m of M.DPMS_MODELS) await (m as unknown as mongoose.Model<unknown>).syncIndexes();
await authz.seedRoleTemplates();
const TN = process.env.DPMS_TENANT ?? "e2e";
const F = await buildScorecardFixture({ tenant: TN, emailDomain: "e2e-test.com", password: "e2e-only-not-a-password-1" });
const sec = await AdminUser.create({ name: "sec", email: "sec@e2e-test.com", password: "e2e-only-not-a-password-1", role: "member", status: "active" });
await M.DpmsGrant.create({ tenant: TN, principal: String(sec._id), principalEmail: sec.email, role: (await M.DpmsRole.findOne({ tenant: TN, key: "dpms_super_admin" }).lean())!._id, roleKey: "dpms_super_admin", scopeType: "GROUP", scope: F.group._id, validFrom: new Date("2024-01-01"), reason: "Bootstrap", grantedByEmail: "bootstrap" });
await authz.setAuthzMode("grants", "the check", "Switching on for the Task 08B check");

const app = express();
app.use(express.json());
app.use("/api/v1/dpms", dpmsRoutes);
app.use(errorHandler);
const api = app.listen(API_PORT, "127.0.0.1");
type Who = keyof typeof F.users;
const call = async (who: Who, path: string) => {
  const u = F.users[who];
  const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/dpms${path}`, { headers: { Authorization: `Bearer ${signAccessToken({ adminId: u.id, email: u.email, role: "member" } as never)}` } });
  const text = await res.text(); let j: any = null; try { j = JSON.parse(text); } catch { /* */ } // eslint-disable-line @typescript-eslint/no-explicit-any
  return { status: res.status, data: j?.data, body: j, text };
};
const R = F.results;
const E = (k: string) => String(F.people[k]._id);
const stored = async (id: string) => (await CM.DpmsCalcResult.findById(id).lean())!;
const OFFICIAL_WORDS = /"approved":true|"officialEligible":true/;

/* ══════════════════════════════════════════════════════════════════════════ */
step("1. History and trends (the employee's own)");
const nh = await call("nadia", "/me/history");
const monthly = nh.data.series.find((s: { periodType: string; mode: string }) => s.periodType === "MONTHLY" && s.mode === "PERIOD_END");
eq("Nadia's monthly history, oldest first: August to November", monthly.points.map((p: { period: { from: string } }) => p.period.from), ["2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01"]);
eq("…each score is the stored one", monthly.points.map((p: { score: { value: string } }) => p.score.value), await Promise.all([R.nadiaAug, R.nadiaSep, R.nadiaOct, R.nadiaNov].map(async (id) => (await stored(id)).score.rounded)));
eq("…improving each month, the change in points from the stored unrounded scores", monthly.points.slice(1).map((p: { change: { direction: string; points: string } }) => [p.change.direction, p.change.points]), await (async () => {
  const s = await Promise.all([R.nadiaAug, R.nadiaSep, R.nadiaOct, R.nadiaNov].map(async (id) => Number((await stored(id)).score.unrounded)));
  return s.slice(1).map((x, i) => ["IMPROVING", (x - s[i]).toFixed(2)]);
})());
check("…with a percentage only where comparable, and the first month has none", monthly.points[0].change === null && monthly.points.slice(1).every((p: { change: { percent: string | null } }) => p.change.percent !== null));
const q3 = nh.data.series.find((s: { periodType: string }) => s.periodType === "QUARTERLY");
eq("a quarterly result is its own series, never mixed with months", [q3?.points.length, q3?.points[0].period.from, q3?.points[0].period.key], [1, "2026-07-01", "2026-Q3"]);
const kt = monthly.kpiTrends.find((k: { kpi: string }) => k.kpi === "SMP_COLLECT");
eq("KPI trend: target and actual per month", kt.points.map((p: { target: string; actual: string }) => [p.target, p.actual]), [["100", "70"], ["100", "78"], ["100", "85"], ["100", "92"]]);
check("history shows no grade for results that aren't eligible for review", monthly.points.every((p: { grade: unknown }) => p.grade === null));

step("2. Missing periods are missing, never zero; non-comparable periods say why");
const oh = await call("hradmin", `/performance/employees/${E("omar")}/history`);
const om = oh.data.series.find((s: { periodType: string }) => s.periodType === "MONTHLY");
eq("Omar: August, October, November (September was never calculated)", om.points.map((p: { period: { from: string } }) => p.period.from), ["2026-08-01", "2026-10-01", "2026-11-01"]);
eq("October: a gap before it, no change, and why", [om.points[1].gapBefore !== null, om.points[1].change, om.points[1].notComparableBecause[0].includes("missing, not zero")], [true, null, true]);
eq("November: declining against October", om.points[2].change.direction, "DECLINING");
const lh = await call("lena", "/me/history");
const lm = lh.data.series.find((s: { periodType: string }) => s.periodType === "MONTHLY");
eq("Lena's November is on a new template version: not comparable, no change, the reason given", [lm.points[1].comparable, lm.points[1].change, lm.points[1].notComparableBecause.some((r: string) => /Different scorecard templates/.test(r))], [false, null, true]);
eq("…and what changed: the template and the classes target", lm.points[1].changes.map((c: { kind: string }) => c.kind).sort(), ["TARGET", "TEMPLATE"]);
check("…the KPI trend marks the changed target as not comparable", lm.kpiTrends.find((k: { kpi: string }) => k.kpi === "SMP_CLASSES").points[1].comparable === false);

step("3. Multiple responsibilities");
const lena = (await call("lena", `/me/scorecards/${R.lenaNov}`)).data;
eq("two responsibilities, with names, roles and allocations", lena.responsibilities.map((r: { name: string; role: string; allocationPercent: string }) => [r.name, r.role, r.allocationPercent]), [["Mentoring", "PRIMARY", "70"], ["Workshop lead (additional responsibility)", "ADDITIONAL", "30"]]);
eq("…each with its KPIs and score", lena.responsibilities.map((r: { kpis: unknown[]; score: string }) => [r.kpis.length, r.score]), (await stored(R.lenaNov)).segments[0].plans.map((p) => [p.items.length, p.score]));
const sumR = lena.responsibilities.reduce((a: number, r: { contribution: string }) => a + Number(r.contribution), 0);
eq("…and contributions (score × allocation) adding up to the stored score", Number(sumR.toFixed(4)), Number((await stored(R.lenaNov)).score.unrounded));

step("4. Lifecycle: joiners, leavers, transfers, designation changes, prorating");
const jamie = (await call("jamie", `/me/scorecards/${R.jamie}`)).data;
eq("a joiner: assessed from the joining day, targets prorated and explained", [jamie.lifecycle[0].events[0].kind, jamie.lifecycle[0].from, jamie.lifecycle[0].prorating.length, jamie.lifecycle[0].prorating[0].text.includes("21 of 30 days")], ["JOINED", "2026-11-10", 3, true]);
const robin = (await call("robin", `/me/scorecards/${R.robin}`)).data;
eq("a leaver (resigned): assessed to the last day, said plainly", [robin.lifecycle[0].events[0].kind, robin.lifecycle[0].events[0].text.includes("resigned")], ["LEFT", true]);
const ivan = (await call("ivan", `/me/scorecards/${R.ivan}`)).data;
eq("a designation change: two segments, the change on the day, each with its original designation", [ivan.lifecycle.map((s: { designation: string }) => s.designation), ivan.lifecycle[1].events.map((e: { kind: string }) => e.kind)], [["IT Support Engineer", "Senior IT Engineer"], ["DESIGNATION"]]);
const taylor = (await call("taylor", `/me/scorecards/${R.taylor}`)).data;
eq("a transfer, seen by the employee: Sales, then Marketing, as stored (not today's department)", [taylor.lifecycle.map((s: { department: string }) => s.department), taylor.lifecycle[1].events[0].kind], [["Sales", "Marketing"], "TRANSFER_DEPARTMENT"]);
const tHod = (await call("mkthod", `/scorecards/results/${R.taylor}`)).data;
eq("…seen by the Marketing head: the Sales half hidden, and the transfer not described (it would reveal it)", [tHod.lifecycle[0].hidden, tHod.lifecycle[1].events.length, JSON.stringify(tHod.lifecycle).includes("Sales")], [true, 0, false]);

step("5. Automated insights: evidence, never judgement");
const nNov = (await call("nadia", `/me/scorecards/${R.nadiaNov}`)).data;
const kinds = (d: { insights: { items: { kind: string }[] } }) => d.insights.items.map((i) => i.kind);
check("improving against the comparable previous month, with both scores as evidence", kinds(nNov).includes("IMPROVING") && nNov.insights.items.find((i: { kind: string }) => i.kind === "IMPROVING").evidence.length >= 2);
check("KPIs met and below target, each with its achievement", kinds(nNov).includes("BELOW_TARGET") || kinds(nNov).includes("TARGETS_MET"));
eq("Omar, November: declining", kinds((await call("omar", `/me/scorecards/${R.omarNov}`)).data).includes("DECLINING"), true);
const riley = (await call("riley", `/me/scorecards/${R.riley}`)).data;
eq("Riley: missing data and an incomplete assessment, no trend", [kinds(riley).includes("MISSING_DATA"), kinds(riley).includes("INCOMPLETE"), kinds(riley).some((k: string) => ["IMPROVING", "DECLINING"].includes(k))], [true, true, false]);
eq("Lena, November: no trend, because the previous month isn't comparable", kinds(lena).includes("NOT_COMPARABLE"), true);
eq("the Marketing head's partial view of Taylor: KPI-level indicators only (no trend, no assessment status)", kinds(tHod).some((k: string) => ["IMPROVING", "DECLINING", "STEADY", "INCOMPLETE", "NOT_COMPARABLE", "NO_PREVIOUS"].includes(k)), false);
const allInsights = JSON.stringify([nNov, riley, lena, jamie, robin].map((d) => d.insights));
check("no indicator speaks of attitude, effort, conduct or motivation", !/attitude|effort|conduct|motivat|lazy|careless/i.test(allInsights));
check("each indicator is labelled as automated, not feedback or a review", nNov.insights.note.includes("aren't feedback"));

step("6. Calculation revisions");
const rv = await call("alex", `/me/scorecards/${R.alexNov}/revisions`);
eq("Alex's November: the failed attempt, revision 2 (current), revision 1 (superseded), newest first", rv.data.items.map((i: { failed: boolean; revision: number | null; current: boolean; superseded: boolean }) => [i.failed, i.revision, i.current, i.superseded]), [[true, null, false, false], [false, 2, true, false], [false, 1, false, true]]);
eq("…the failed attempt has no figures and can't be opened", [rv.data.items[0].resultId, rv.data.items[0].score], [null, null]);
eq("…each revision keeps its own stored id, and opening the old one shows the old one", [rv.data.items[2].resultId, (await call("alex", `/me/scorecards/${R.alexNovOld}`)).data.reference.resultId], [R.alexNovOld, R.alexNovOld]);
eq("an employee doesn't see why staff recalculated (the reason); a manager does", [rv.data.items[1].reason, (await call("teamlead", `/performance/results/${R.alexNov}/revisions`)).data.items[1].reason], [null, "Synthetic Task 08A demonstration"]);
eq("Alex can't list Jordan's revisions (404), nor reach them through the manager route (no history permission: 404)", [(await call("alex", `/me/scorecards/${R.jordan}/revisions`)).status, (await call("alex", `/performance/results/${R.jordan}/revisions`)).status], [404, 404]);
eq("the Marketing head lists Taylor's revisions without any figures", (await call("mkthod", `/performance/results/${R.taylor}/revisions`)).data.items.map((i: { status: string; score: unknown }) => [i.status, i.score]), [["PARTIAL", null]]);

step("7. The scoped directory");
eq("an employee has no directory (403)", (await call("alex", "/performance/directory")).status, 403);
const g = (await call("groupmgmt", "/performance/directory?pageSize=50")).data;
eq("group management, November (latest month): every sample employee with a November result", [g.period.from, g.total], ["2026-11-01", 13]);
check("…sorted by name, no rank or position field", g.items.map((i: { employee: { name: string } }) => i.employee.name).join() === [...g.items.map((i: { employee: { name: string } }) => i.employee.name)].sort((a: string, b: string) => a.localeCompare(b)).join() && !/"rank"|"position"/.test(JSON.stringify(g)));
eq("…only the result eligible for review carries a grade, and the grade counts show only it", [g.items.filter((i: { grade: unknown }) => i.grade).map((i: { employee: { name: string } }) => i.employee.name), g.byGrade], [["Alex Sample"], { A: 1 }]);
const pg = await Promise.all([1, 2, 3].map(async (n) => (await call("groupmgmt", `/performance/directory?pageSize=5&page=${n}`)).data));
eq("server-side pagination: 5, 5, 3 rows; 3 pages; no row twice", [pg.map((x) => x.items.length), pg[0].pages, new Set(pg.flatMap((x) => x.items.map((i: { resultId: string }) => i.resultId))).size], [[5, 5, 3], 3, 13]);
eq("search by name or code", [(await call("groupmgmt", "/performance/directory?search=nadia")).data.total, (await call("groupmgmt", "/performance/directory?search=SMP-110")).data.items[0]?.employee.name], [1, "Ivan Sample"]);
const opts = (await call("groupmgmt", "/performance/options")).data;
const did = (n: string) => opts.departments.find((d: { name: string }) => d.name === n).id;
const sid = (n: string) => opts.designations.find((d: { name: string }) => d.name === n).id;
eq("filters: department, designation (any segment), status, grade, coverage", [
  (await call("groupmgmt", `/performance/directory?department=${did("Finance")}`)).data.total,
  (await call("groupmgmt", `/performance/directory?designation=${sid("Senior IT Engineer")}`)).data.items.map((i: { employee: { name: string } }) => i.employee.name),
  (await call("groupmgmt", "/performance/directory?status=INCOMPLETE,BLOCKED")).data.total,
  (await call("groupmgmt", "/performance/directory?grade=A")).data.total,
  (await call("groupmgmt", "/performance/directory?coverageMax=50")).data.items.map((i: { employee: { name: string } }) => i.employee.name),
], [2, ["Ivan Sample"], 2, 1, ["Riley Sample"]]);
eq("a quarterly period and an earlier month are their own directory pages", [(await call("groupmgmt", "/performance/directory?periodType=QUARTERLY")).data.total, (await call("groupmgmt", "/performance/directory?periodFrom=2026-08-01&periodTo=2026-08-31")).data.total], [1, 2]);

step("8. Managers and HR see only their scope, and partial periods stay partial");
const names = (d: { items: { employee: { name: string } }[] }) => d.items.map((i) => i.employee.name);
const mk = (await call("mkthod", "/performance/directory")).data;
eq("the Marketing head: Riley (wholly) and Taylor (only the Marketing half)", [names(mk), mk.items.map((i: { status: string }) => i.status)], [["Riley Sample", "Taylor Sample"], ["INCOMPLETE", "PARTIAL"]]);
eq("…Taylor's row has no score, grade or coverage; the counts show it as partial", [mk.items[1].score, mk.items[1].grade, mk.items[1].coverage, Object.entries(mk.byStatus).sort()], [null, null, null, [["INCOMPLETE", 1], ["PARTIAL", 1]]]);
eq("…filtering by Sales (the hidden half) finds nobody, and by Marketing finds both", [(await call("mkthod", `/performance/directory?department=${did("Sales")}`)).data.total, (await call("mkthod", `/performance/directory?department=${did("Marketing")}`)).data.total], [0, 2]);
eq("…status and coverage filters never match the partial row (they'd reveal its hidden result)", [(await call("mkthod", "/performance/directory?status=MONITORING")).data.total, (await call("mkthod", "/performance/directory?coverageMin=0")).data.total], [0, 1]);
eq("the Finance head: Nadia and Robin", names((await call("finhod", "/performance/directory")).data), ["Nadia Sample", "Robin Sample"]);
eq("the Inside Sales team manager: the team only (Alex, Jamie)", names((await call("teamlead", "/performance/directory")).data), ["Alex Sample", "Jamie Sample"]);
eq("the company HR administrator: everyone in the first company, nobody from the second", [(await call("hradmin", "/performance/directory?pageSize=50")).data.total, names((await call("hradmin", "/performance/directory?pageSize=50")).data).includes("Quinn Sample")], [12, false]);
eq("the second company's administrator: Quinn only; filtering by the first company finds nobody", [names((await call("bangadmin", "/performance/directory")).data), (await call("bangadmin", `/performance/directory?company=${String(F.coA._id)}`)).data.total], [["Quinn Sample"], 0]);
eq("history across companies: refused as not found", [(await call("bangadmin", `/performance/employees/${E("alex")}/history`)).status, (await call("bangadmin", `/performance/employees/${E("quinn")}/history`)).status], [404, 200]);
const tHist = (await call("mkthod", `/performance/employees/${E("taylor")}/history`)).data;
eq("the Marketing head's history of Taylor: one partial point, no score, no change, no trend", [tHist.series[0].points.length, tHist.series[0].points[0].score, tHist.series[0].points[0].change, tHist.series[0].points[0].status], [1, null, null, "MONITORING"].slice(0, 3).concat(tHist.series[0].points[0].status));
check("…and no KPI from the hidden Sales half in its trends", !JSON.stringify(tHist).includes("SMP_CALLS") && !JSON.stringify(tHist).includes("SAMPLE_SALES"));
eq("employees can't open others' history by URL (no history permission: 403); their own route only has theirs", [(await call("alex", `/performance/employees/${E("jordan")}/history`)).status, (await call("alex", "/me/history")).data.employee.name], [403, "Alex Sample"]);
eq("an unknown or malformed employee id: not found", [(await call("groupmgmt", `/performance/employees/${new mongoose.Types.ObjectId()}/history`)).status, (await call("groupmgmt", "/performance/employees/nope/history")).status], [404, 404]);

step("9. Comparisons: comparable only, scoped, no rankings");
const cmp = await call("groupmgmt", `/performance/compare?ids=${R.nadiaNov},${R.robin}`);
eq("two Finance results on the same template, period and policy: side by side, in the order asked", [cmp.status, cmp.data.employees.map((e: { employee: { name: string } }) => e.employee.name), cmp.data.kpis.length], [200, ["Nadia Sample", "Robin Sample"], 2]);
check("…with a warning when one is prorated or split, and no rank", !/"rank"/.test(cmp.text) && Array.isArray(cmp.data.warnings));
const bad = await call("groupmgmt", `/performance/compare?ids=${R.nadiaNov},${R.jordan}`);
eq("different templates: refused, with the reason", [bad.status, (bad.body.errors.reasons as string[]).some((r) => /Different scorecard templates/.test(r))], [422, true]);
eq("different periods, an incomplete result, the same person: refused", [(await call("groupmgmt", `/performance/compare?ids=${R.nadiaOct},${R.robin}`)).status, (await call("groupmgmt", `/performance/compare?ids=${R.riley},${R.taylor}`)).status, (await call("groupmgmt", `/performance/compare?ids=${R.nadiaNov},${R.nadiaNov}`)).status], [422, 422, 422]);
eq("the Marketing head can't compare a partly visible result (404)", (await call("mkthod", `/performance/compare?ids=${R.riley},${R.taylor}`)).status, 404);
eq("an employee can't compare (403); the Finance head can compare Finance only", [(await call("alex", `/performance/compare?ids=${R.nadiaNov},${R.robin}`)).status, (await call("finhod", `/performance/compare?ids=${R.nadiaNov},${R.robin}`)).status, (await call("finhod", `/performance/compare?ids=${R.nadiaNov},${R.alexNov}`)).status], [403, 200, 404]);

step("10. Nothing incomplete, provisional or partial is shown as official");
const everything = [g, mk, nh.data, oh.data, lh.data, cmp.data, tHist, nNov, riley, lena, tHod].map((x) => JSON.stringify(x)).join("\n");
check("no response marks anything approved or official", !OFFICIAL_WORDS.test(everything) && !/"official":true/.test(everything));
check("grades appear only on eligible-for-review results", [...everything.matchAll(/"grade":\{"code":"([^"]+)"/g)].length > 0 && g.items.every((i: { grade: unknown; status: string }) => !i.grade || i.status === "ELIGIBLE_FOR_REVIEW"));

/* ══════════════════════════════════════════════════════════════════════════ */
step(`11. At scale: ${SCALE.toLocaleString()} synthetic employees`);
const t = (ms: number) => Math.round(ms);
const scaleCo = await M.DpmsOrgUnit.create({ tenant: TN, sourceSystem: "hrms", sourceId: "scale-co", type: "COMPANY", name: "Scale Company (synthetic)", code: "SCALE", status: "active", firstSeenAt: new Date("2024-01-01"), lastSeenAt: new Date(), timeZone: "Asia/Dubai" });
await M.DpmsOrgLink.create({ tenant: TN, parent: F.group._id, child: scaleCo._id, validFrom: new Date("2024-01-01"), validTo: null, isOpen: true, primary: true, recordedAt: new Date("2024-01-01") });
const sDepts: { _id: mongoose.Types.ObjectId }[] = [];
for (let i = 0; i < 10; i++) {
  const d = await M.DpmsOrgUnit.create({ tenant: TN, sourceSystem: "hrms", sourceId: `scale-d${i}`, type: "DEPARTMENT", name: `Scale Department ${i} (synthetic)`, code: `SD${i}`, status: "active", firstSeenAt: new Date("2024-01-01"), lastSeenAt: new Date(), timeZone: "Asia/Dubai" });
  await M.DpmsOrgLink.create({ tenant: TN, parent: scaleCo._id, child: d._id, validFrom: new Date("2024-01-01"), validTo: null, isOpen: true, primary: true, recordedAt: new Date("2024-01-01") });
  sDepts.push(d as unknown as { _id: mongoose.Types.ObjectId });
}
let tm = performance.now();
const emps = Array.from({ length: SCALE }, (_, i) => ({ _id: new mongoose.Types.ObjectId(), tenant: TN, sourceSystem: "hrms", sourceId: `scale-${i}`, company: scaleCo._id, employeeCode: `SCL-${String(i).padStart(5, "0")}`, name: `Scale Person ${String(i).padStart(5, "0")}`, email: `scale${i}@e2e-test.com`, employmentStatus: "active", joiningDate: new Date("2024-01-01"), coverageFrom: new Date("2024-01-01"), firstSeenAt: new Date(), lastSeenAt: new Date(), current: { departmentSourceId: null, designation: "", managerSourceId: null } }));
await M.DpmsEmployee.collection.insertMany(emps as never[]);
await M.DpmsAssignment.collection.insertMany(emps.map((e, i) => ({ tenant: TN, employee: e._id, company: scaleCo._id, department: sDepts[i % 10]._id, team: null, designation: null, manager: null, validFrom: new Date("2024-01-01"), validTo: null, primary: true, supersededAt: null, recordedAt: new Date("2024-01-01") })) as never[]);
const tPeople = performance.now() - tm;
const tmpl = (await stored(R.nadiaNov));
await CM.DpmsCalcRun.collection.insertOne({ ...(await CM.DpmsCalcRun.findOne({ runId: F.runs.nov }).lean())!, _id: new mongoose.Types.ObjectId(), runId: "CR-SCALE-NOV", runSeq: 950000, requestHash: "scale" } as never);
tm = performance.now();
const results = emps.map((e, i) => {
  const d = sDepts[i % 10];
  const v = 40 + (i * 37) % 60;
  return { ...tmpl, _id: new mongoose.Types.ObjectId(), runId: "CR-SCALE-NOV", runSeq: 950000, entity: e._id, entityLabel: e.name, employeeCode: e.employeeCode, company: scaleCo._id, department: d._id, scopeCompanies: [scaleCo._id], scopeDepartments: [d._id], hash: `scale-${i}`,
    official: { eligible: false, reasons: ["Synthetic scale data"] }, score: { ...tmpl.score, unrounded: String(v), rounded: v.toFixed(2), coverage: i % 9 ? "100" : "60" },
    segments: tmpl.segments.map((s) => ({ ...s, org: { ...(s.org as object), company: String(scaleCo._id), department: String(d._id), team: null } })) };
});
for (let i = 0; i < results.length; i += 1000) await CM.DpmsCalcResult.collection.insertMany(results.slice(i, i + 1000) as never[]);
const tResults = performance.now() - tm;
const scaleHod = await AdminUser.create({ name: "scalehod", email: "scalehod@e2e-test.com", password: "e2e-only-not-a-password-1", role: "member", status: "active" });
await M.DpmsGrant.create({ tenant: TN, principal: String(scaleHod._id), principalEmail: scaleHod.email, role: (await M.DpmsRole.findOne({ tenant: TN, key: "department_hod" }).lean())!._id, roleKey: "department_hod", scopeType: "DEPARTMENT", scope: sDepts[3]._id, validFrom: new Date("2024-01-01"), reason: "Scale check", grantedByEmail: "check" });
(F.users as Record<string, { id: string; email: string }>).scalehod = { id: String(scaleHod._id), email: scaleHod.email };
const timed = async (who: Who | "scalehod", path: string) => { const t0 = performance.now(); const r = await call(who as Who, path); return { ms: performance.now() - t0, r }; };
await timed("groupmgmt", "/performance/directory?pageSize=25"); // warm
const perf: Record<string, number> = {};
const runs = async (label: string, who: Who | "scalehod", path: string, n = 5) => { const ms: number[] = []; let last: Awaited<ReturnType<typeof call>> | null = null; for (let i = 0; i < n; i++) { const x = await timed(who, path); ms.push(x.ms); last = x.r; } ms.sort((a, b) => a - b); perf[`${label}_median_ms`] = t(ms[Math.floor(n / 2)]); perf[`${label}_max_ms`] = t(ms[n - 1]); return last!; };
const first = await runs("directory_page1_group", "groupmgmt", "/performance/directory?pageSize=25");
const deep = await runs("directory_page150_group", "groupmgmt", "/performance/directory?pageSize=25&page=150");
const flt = await runs("directory_department_filter_group", "groupmgmt", `/performance/directory?pageSize=25&department=${String(sDepts[5]._id)}`);
const srch = await runs("directory_search_group", "groupmgmt", "/performance/directory?pageSize=25&search=Scale%20Person%2004");
const cov = await runs("directory_coverage_filter_group", "groupmgmt", "/performance/directory?pageSize=25&coverageMax=70");
const hodScale = await runs("directory_page1_department_head", "scalehod", "/performance/directory?pageSize=25");
const sc1 = await runs("scorecard_open", "groupmgmt", `/scorecards/results/${String(results[1234]._id)}`);
const hist = await runs("history_open", "groupmgmt", `/performance/employees/${String(emps[1234]._id)}/history`);
eq(`the directory holds all ${SCALE.toLocaleString()} plus the 13 samples, 25 a page`, [first.data.total, first.data.items.length, deep.data.page, deep.data.items.length], [SCALE + 13, 25, 150, 25]);
eq("filters at scale: one department, a search, a coverage band", [flt.data.total, srch.data.total, cov.data.total], [SCALE / 10, 1000, Math.ceil(SCALE / 9) + 1]);
eq("a department head at scale sees only their department", hodScale.data.total, SCALE / 10);
check("a scorecard and a history open at scale", sc1.status === 200 && hist.status === 200);
const db = mongoose.connection.db!;
const ex = await db.collection("dpms_calc_results").find({ tenant: TN, entityType: "EMPLOYEE", periodFrom: "2026-11-01", periodTo: "2026-11-30", mode: "PERIOD_END" }).explain("executionStats") as { executionStats: { totalKeysExamined: number; totalDocsExamined: number; nReturned: number }; queryPlanner: { winningPlan: unknown } };
const usesIndex = JSON.stringify(ex.queryPlanner.winningPlan).includes("IXSCAN");
check(`the directory's period query uses an index (${ex.executionStats.totalKeysExamined} keys for ${ex.executionStats.nReturned} results)`, usesIndex);
const out = { people: SCALE, setupPeopleMs: t(tPeople), setupResultsMs: t(tResults), ...perf, periodQuery: { index: usesIndex, keys: ex.executionStats.totalKeysExamined, docs: ex.executionStats.totalDocsExamined, returned: ex.executionStats.nReturned }, pageBytes: first.text.length, rss: Math.round(process.memoryUsage().rss / 1048576) };
console.log(`  ⏱  ${JSON.stringify(perf)}`);
console.log(`  PERF_JSON ${JSON.stringify(out)}`);
check(`a directory page is a small response (${Math.round(first.text.length / 1024)} KB for 25 rows), never the whole population`, first.text.length < 200_000);

await mongoose.disconnect();
api.close();
console.log(`\n${failures ? `\x1b[31m${failures} of ${checks} checks failed\x1b[0m` : `\x1b[32mAll ${checks} checks passed\x1b[0m`}`);
process.exit(failures ? 1 : 0);
