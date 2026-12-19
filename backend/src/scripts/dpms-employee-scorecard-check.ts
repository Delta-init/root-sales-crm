/**
 * Checks DPMS Task 08A: the employee scorecard and "My Performance", through the real routes, on the isolated
 * synthetic fixture (dpms-scorecard-fixture.ts). Scratch database only (dpms-employee-scorecard-check.sh).
 *
 * Covers: what each status may show (never an official grade), accuracy against the stored result, stored references
 * and revisions, never recalculating or switching versions on open, the KPI breakdown and its explanation,
 * missing-data and blocked views, self-access through the verified identity link, direct URL access, unknown and
 * other employees' ids, restricted result references, a historical transfer seen from one side, and isolation
 * between companies.
 */
import express from "express";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(e2e|scratch)/.test(uri)) { console.error("Refusing to run: scratch database only. Run ./scripts/dpms-employee-scorecard-check.sh."); process.exit(1); }
const API_PORT = Number(process.env.E2E_API_PORT);
if (!API_PORT || process.env.DPMS_AUTHZ_MODE !== "grants") { console.error("Refusing to run: run ./scripts/dpms-employee-scorecard-check.sh."); process.exit(1); }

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
const { signAccessToken } = await import("../utils/jwt.js");
const { default: dpmsRoutes } = await import("../routes/dpmsRoutes.js");
const { errorHandler } = await import("../middleware/errorHandler.js");
const { buildScorecardFixture } = await import("./dpms-scorecard-fixture.js");
for (const m of M.DPMS_MODELS) await (m as unknown as mongoose.Model<unknown>).syncIndexes();
await authz.seedRoleTemplates();
const TN = process.env.DPMS_TENANT ?? "e2e";
const F = await buildScorecardFixture({ tenant: TN, emailDomain: "e2e-test.com", password: "e2e-only-not-a-password-1" });
// Grants mode, as DPMS runs with people's own grants (a security administrator exists first, as it must).
const { AdminUser } = await import("../models/AdminUser.js");
const sec = await AdminUser.create({ name: "sec", email: "sec@e2e-test.com", password: "e2e-only-not-a-password-1", role: "member", status: "active" });
await M.DpmsGrant.create({ tenant: TN, principal: String(sec._id), principalEmail: sec.email, role: (await M.DpmsRole.findOne({ tenant: TN, key: "dpms_super_admin" }).lean())!._id, roleKey: "dpms_super_admin", scopeType: "GROUP", scope: F.group._id, validFrom: new Date("2024-01-01"), reason: "Bootstrap", grantedByEmail: "bootstrap" });
await authz.setAuthzMode("grants", "the check", "Switching on for the Task 08A check");
const token = (u: { id: string; email: string }) => signAccessToken({ adminId: u.id, email: u.email, role: "member" } as never);

const app = express();
app.use(express.json());
app.use("/api/v1/dpms", dpmsRoutes);
app.use(errorHandler);
const api = app.listen(API_PORT, "127.0.0.1");
type Body = { data?: any; message?: string } | null; // eslint-disable-line @typescript-eslint/no-explicit-any
const call = async (who: keyof typeof F.users, method: string, path: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/dpms${path}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token(F.users[who])}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let j: Body = null; try { j = JSON.parse(text); } catch { /* */ }
  return { status: res.status, body: j, text };
};
const R = F.results;
const stored = async (id: string) => (await CM.DpmsCalcResult.findById(id).lean())!;
const counts = async () => [await CM.DpmsCalcResult.countDocuments({}), await CM.DpmsCalcRun.countDocuments({}), await CM.DpmsCalcPlan.countDocuments({})];

/* ══════════════════════════════════════════════════════════════════════════ */
step("1. My Performance: the employee's own scorecards, through the verified identity link");
const before = await counts();
const mine = await call("alex", "GET", "/me/performance");
const items = mine.body?.data?.items as { resultId: string; status: string; mode: string; period: { from: string }; grade: unknown; score: { value: string } | null }[];
eq("Alex sees three scorecards, newest first: December (live), November, October", [mine.status, mine.body?.data?.state, items?.map((i) => `${i.period.from}:${i.mode}`)], [200, "OK", ["2026-12-01:LIVE", "2026-11-01:PERIOD_END", "2026-10-01:PERIOD_END"]]);
eq("November is the latest valid result (not the older revision, not the failed recalculation)", items?.[1]?.resultId, R.alexNov);
check("…every item is Alex's own", (await CM.DpmsCalcResult.find({ _id: { $in: items.map((i) => new mongoose.Types.ObjectId(i.resultId)) } }).lean()).every((r) => String(r.entity) === String(F.people.alex._id)));
const me = await call("alex", "GET", "/me");
check("the DPMS menu offers My Performance (the Employee role holds perf.employee.view at SELF)", (me.body?.data?.permissions as string[]).includes("perf.employee.view"));
eq("an employee without a verified identity link is told so, and sees nothing", [(await call("unlinked", "GET", "/me/performance")).body?.data?.state, (await call("unlinked", "GET", "/me/performance")).body?.data?.items.length], ["NO_LINK", 0]);
eq("a linked person whose role doesn't include their own performance is told so", (await call("norole", "GET", "/me/performance")).body?.data?.state, "NO_PERMISSION");
eq("…and can't open a scorecard of their own either (403)", (await call("norole", "GET", `/me/scorecards/${R.alexNov}`)).status, 403);

step("2. What each status may show: never an official grade");
const sc = async (who: keyof typeof F.users, id: string, self = true) => (await call(who, "GET", self ? `/me/scorecards/${id}` : `/scorecards/results/${id}`)).body?.data;
const nov = await sc("alex", R.alexNov), oct = await sc("alex", R.alexOct), dec = await sc("alex", R.alexDec);
eq("high performer, November: eligible for review; score and grade shown, the grade marked not approved", [nov.status, nov.score.value, nov.grade, nov.score.official], ["ELIGIBLE_FOR_REVIEW", "92.50", { code: "A", label: "Excellent", approved: false }, false]);
check("…with the grade's description from the policy's bands", nov.gradeDescription === "90 to below 95", nov.gradeDescription);
eq("October, calculated but not eligible: monitoring only, score shown, no grade", [oct.status, oct.score?.value, oct.grade], ["MONITORING", (await stored(R.alexOct)).score.rounded, null]);
eq("December, live: monitoring, no grade, labelled live", [dec.status, dec.grade, dec.period.live], ["MONITORING", null, true]);
const jordan = await sc("jordan", R.jordan), riley = await sc("riley", R.riley), morgan = await sc("morgan", R.morgan), casey = await sc("casey", R.casey);
eq("low performer: monitoring, the score shown as it is, no grade", [jordan.status, jordan.score?.value, jordan.grade], ["MONITORING", (await stored(R.jordan)).score.rounded, null]);
eq("incomplete: no score, no grade", [riley.status, riley.score, riley.grade], ["INCOMPLETE", null, null]);
eq("provisional: the score, never a grade", [morgan.status, morgan.score?.value, morgan.grade], ["PROVISIONAL", (await stored(R.morgan)).score.rounded, null]);
eq("blocked: no score, no grade", [casey.status, casey.score, casey.grade], ["BLOCKED", null, null]);
check("…although the stored low, provisional results have grades, none reaches the employee", [(await stored(R.jordan)).score.grade, (await stored(R.morgan)).score.grade].every(Boolean) && [jordan, morgan, oct, dec].every((d) => d.grade === null && !JSON.stringify(d).includes(`"gradeLabel"`)));
check("the overview never shows a grade except for the eligible result", items.filter((i) => i.grade).map((i) => i.resultId).join() === R.alexNov);

step("3. Accuracy: exactly the stored result");
const sNov = await stored(R.alexNov);
const rows = nov.segments[0].plans[0].kpis as { kpi: string; target: string; actual: string; achievementPercent: string; earnedPoints: string; maxPoints: string; weight: string; planContribution: string; periodContribution: string; targetStatus: string }[];
const sItems = sNov.segments[0].plans[0].items;
eq("each KPI's target, actual, points, maximum, weight and contribution are the stored values", rows.map((k) => [k.target, k.actual, k.earnedPoints, k.maxPoints, k.weight, k.planContribution]), sItems.map((i) => [i.target.value, i.result.value, i.points, i.maxPoints, i.weight, i.contribution]));
eq("achievement shown as a percentage of the stored ratio (107%, 108.33%, 75%)", rows.map((k) => k.achievementPercent), ["107", "108.33", "75"]);
eq("target status follows achievement: met, met, below", rows.map((k) => k.targetStatus), ["MET", "MET", "BELOW"]);
const sumC = rows.reduce((a, k) => a + Number(k.periodContribution), 0);
eq("the weighted contributions add up to the stored score (30 + 40 + 22.5 = 92.5)", [Number(sumC.toFixed(4)), Number(sNov.score.unrounded)], [92.5, 92.5]);
eq("assigned and measured KPI counts; weight with data", [nov.counts, nov.coverage.weightWithData], [{ assigned: 3, measured: 3, missing: 0 }, "100"]);
eq("calculation date and data freshness come from the run and the result", [new Date(nov.calculation.calculatedAt).toISOString(), nov.calculation.dataAsOf], [(await CM.DpmsCalcRun.findOne({ runId: sNov.runId }).lean())!.completedAt!.toISOString(), sNov.references.knownAt]);
check("each KPI has its name, category, description and measurement method from its exact version", rows.every((k: Record<string, unknown>) => k.name && k.category && k.description && String(k.measurement).includes("Measured")));
check("…and an explanation, step by step", (nov.segments[0].plans[0].kpis as { explanation: string[] }[]).every((k) => k.explanation.length >= 3));
check("a lower-is-better KPI (response time 9.5 h against 4 h) scores below target", (jordan.segments[0].plans[0].kpis as { kpi: string; targetStatus: string }[]).find((k) => k.kpi === "SMP_RESPONSE")?.targetStatus === "BELOW");

step("4. Stored references, revisions, no switching, no recalculation");
eq("the scorecard cites its stored result, run, revision and KPI versions", [nov.reference.resultId, nov.reference.runId, nov.reference.revision, nov.reference.revisions, nov.reference.kpiVersions], [R.alexNov, sNov.runId, 2, 2, sNov.references.kpiVersions]);
const old = await sc("alex", R.alexNovOld);
eq("an older revision still opens as it was, revision 1 of 2, and announces the newer one without switching", [old.reference.resultId, old.reference.revision, old.score.value, old.reference.newerCalculation?.resultId], [R.alexNovOld, 1, (await stored(R.alexNovOld)).score.rounded, R.alexNov]);
eq("the failed recalculation is neither a revision nor openable", (await call("alex", "GET", `/me/scorecards/${(await CM.DpmsCalcResult.findOne({ state: "FAILED" }).lean())!._id}`)).status, 404);
// A newer KPI version published after the calculation changes nothing in the stored scorecard.
await M.DpmsKpiVersion.collection.insertOne({ tenant: TN, code: "SMP_CALLS", version: 2, versionId: "SMP_CALLS-V2", status: "PUBLISHED", live: false, effectiveFrom: new Date("2026-12-15T00:00:00+04:00"), name: "Renamed calls KPI", description: "A newer definition", category: "Activity", unit: "calls" } as never);
const again = await sc("alex", R.alexNov);
eq("a newer KPI version doesn't change the scorecard: same version, same name, same figures", [again.segments[0].plans[0].kpis[0].kpiVersionId, again.segments[0].plans[0].kpis[0].name, again.score.value], ["SMP_CALLS-V1", "Qualified sales calls", "92.50"]);
eq("opening scorecards never calculates: no new result, run or plan", await counts(), before);

step("5. Missing data, provisional and blocked views");
eq("incomplete: the KPI without data, and why", [riley.missing.map((m: { kpi: string }) => m.kpi), riley.missing[0].reasons.length > 0, riley.counts], [["SMP_LEADS"], true, { assigned: 2, measured: 1, missing: 1 }]);
check("…the calculation's reasons and why it isn't eligible are given in words", riley.calculation.reasons.some((r: string) => /no usable data/.test(r)) && riley.calculation.officialReasons.some((r: string) => /incomplete/.test(r)));
eq("provisional: the KPI's data quality says provisional", (morgan.segments[0].plans[0].kpis as { kpi: string; dataQuality: string }[]).map((k) => k.dataQuality), ["PROVISIONAL", "COMPLETE"]);
eq("blocked: no plan, the reason, every day excluded with it", [casey.segments[0].plans.length, casey.calculation.reasons[0].includes("No scorecard template"), casey.coverage.days.excluded[0].days], [0, true, 30]);

step("6. Self-service is self only, and read-only");
eq("Alex opening Jordan's scorecard by its id: not found (404), like an id that doesn't exist", [(await call("alex", "GET", `/me/scorecards/${R.jordan}`)).status, (await call("alex", "GET", `/me/scorecards/${new mongoose.Types.ObjectId()}`)).status, (await call("alex", "GET", "/me/scorecards/not-an-id")).status], [404, 404, 404]);
eq("…and through the scoped route as well: an Employee role reaches only its own", [(await call("alex", "GET", `/scorecards/results/${R.jordan}`)).status, (await call("alex", "GET", `/scorecards/results/${R.alexNov}`)).status], [404, 200]);
const deniedAudit = await M.DpmsAudit.countDocuments({ action: "security.denied", "after.attempted": "perf.employee.view" });
check(`each refused scorecard is recorded in the audit (${deniedAudit})`, deniedAudit >= 3);
eq("there is nothing to change: writing to a scorecard isn't a route (404)", [(await call("alex", "PUT", `/me/scorecards/${R.alexNov}`, { score: "100" })).status, (await call("alex", "POST", `/me/scorecards/${R.alexNov}`, {})).status, (await call("alex", "DELETE", `/scorecards/results/${R.alexNov}`)).status], [404, 404, 404]);
eq("an employee can't run, recalculate, approve or open calculations (403)", [
  (await call("alex", "POST", "/calculations/runs", { level: "EMPLOYEE", periodType: "MONTHLY", date: "2026-11-15", reason: "Raise my own score" })).status,
  (await call("alex", "GET", `/calculations/results/${R.alexNov}`)).status,
  (await call("alex", "POST", `/calculations/results/${R.alexNov}/reproduce`)).status,
  (await call("alex", "POST", "/scorecards/overrides", { reason: "Lower my target" })).status,
], [403, 403, 403, 403]);
check("the scorecard says it is read-only and can't be approved by its subject", nov.permissions.canEdit === false && nov.permissions.canApprove === false);
const dump = JSON.stringify(nov);
check("no source records, raw inputs, calculation steps or email addresses are sent", !/"inputs"|"steps"|@/.test(dump), dump.match(/"inputs"|"steps"|[\w.]+@[\w.]+/)?.[0]);

step("7. A historical transfer, seen from one side");
const tSelf = await sc("taylor", R.taylor);
eq("Taylor sees both halves of November and the whole score", [tSelf.segments.map((s: { hidden: boolean }) => s.hidden), tSelf.score?.value, tSelf.partial], [[false, false], (await stored(R.taylor)).score.rounded, null]);
const hod = (await call("mkthod", "GET", `/scorecards/results/${R.taylor}`));
const h = hod.body?.data;
eq("the Marketing head (department scope) sees only the Marketing half", [hod.status, h.segments.map((s: { hidden: boolean }) => s.hidden), h.partial.hiddenSegments], [200, [true, false], 1]);
eq("…and never the full-period score, grade, coverage, official eligibility or Sales contributions", [h.score, h.grade, h.coverage, h.calculation.officialEligible, h.segments[0].plans, (h.segments[1].plans[0].kpis as { periodContribution: unknown }[]).every((k) => k.periodContribution === null), h.segments[1].score], [null, null, null, false, undefined, true, null]);
check("…nor the Sales half's KPI versions or templates in the references", !JSON.stringify(h.reference).includes("SMP_CALLS") && !JSON.stringify(h.reference).includes("SAMPLE_SALES") && h.reference.orgSnapshotId === null);
const viaCalc = await call("mkthod", "GET", `/calculations/results/${R.taylor}`);
eq("the Task 07 result endpoint redacts the same way now (a correction found here)", [viaCalc.status, viaCalc.body?.data?.score?.rounded, viaCalc.body?.data?.score?.grade, viaCalc.body?.data?.redactedSegments], [200, null, null, 1]);
eq("the Marketing head can't open people who were never in Marketing", [(await call("mkthod", "GET", `/scorecards/results/${R.alexNov}`)).status, (await call("mkthod", "GET", `/scorecards/results/${R.casey}`)).status], [404, 404]);
eq("…but sees Riley, who is in Marketing, in full", [(await call("mkthod", "GET", `/scorecards/results/${R.riley}`)).body?.data?.partial, (await call("mkthod", "GET", `/scorecards/results/${R.riley}`)).body?.data?.status], [null, "INCOMPLETE"]);

step("8. Companies are isolated");
eq("the second company's administrator sees its people, never the first company's", [(await call("bangadmin", "GET", `/scorecards/results/${R.quinn}`)).status, (await call("bangadmin", "GET", `/scorecards/results/${R.alexNov}`)).status, (await call("bangadmin", "GET", `/scorecards/results/${R.taylor}`)).status], [200, 404, 404]);
eq("…and the first company's department head never the second's", (await call("mkthod", "GET", `/scorecards/results/${R.quinn}`)).status, 404);
eq("Quinn's scorecard is cut in the second company's time zone", (await sc("quinn", R.quinn)).reference.timeZone, "Asia/Kolkata");
eq("Quinn's My Performance holds only Quinn's", (await call("quinn", "GET", "/me/performance")).body?.data?.items.map((i: { resultId: string }) => i.resultId), [R.quinn]);

step("9. Restricted result references");
// A result of a run that hasn't completed (queued, running, failed or cancelled) is never shown, even to its subject.
const running = await CM.DpmsCalcRun.findOne({ runId: F.runs.nov }).lean();
await CM.DpmsCalcRun.collection.insertOne({ ...running!, _id: new mongoose.Types.ObjectId(), runId: "CR-SMP-RUNNING", runSeq: 990001, status: "RUNNING", completedAt: null, requestHash: "running" } as never);
const pend = await CM.DpmsCalcResult.collection.insertOne({ ...(await CM.DpmsCalcResult.findById(R.alexNov).lean())!, _id: new mongoose.Types.ObjectId(), runId: "CR-SMP-RUNNING", runSeq: 990001, hash: "running" } as never);
eq("a result of a run still running: not found, and not in My Performance", [(await call("alex", "GET", `/me/scorecards/${pend.insertedId}`)).status, (await call("alex", "GET", "/me/performance")).body?.data?.items[1].resultId], [404, R.alexNov]);
const unlinkedId = F.users.alex.id;
await M.DpmsIdentityLink.collection.updateOne({ adminUser: new mongoose.Types.ObjectId(unlinkedId) }, { $set: { removedAt: new Date(), removedByEmail: "the check", removeReason: "Link removed during the check" } });
eq("once Alex's identity link is removed, My Performance is empty and the scorecards are gone", [(await call("alex", "GET", "/me/performance")).body?.data?.state, (await call("alex", "GET", `/me/scorecards/${R.alexNov}`)).status], ["NO_LINK", 404]);

await mongoose.disconnect();
api.close();
console.log(`\n${failures ? `\x1b[31m${failures} of ${checks} checks failed\x1b[0m` : `\x1b[32mAll ${checks} checks passed\x1b[0m`}`);
process.exit(failures ? 1 : 0);
