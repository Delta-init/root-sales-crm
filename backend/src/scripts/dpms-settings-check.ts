/**
 * Checks DPMS's performance settings and grading engine (Task 02): every item of the brief's test list.
 * Run by dpms-settings-check.sh: scratch database on 127.0.0.1 only, no real system reachable.
 */
import { createServer, type Server } from "node:http";
import express from "express";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(e2e|scratch)/.test(uri)) {
  console.error("Refusing to run: MONGODB_URI must be a scratch database on 127.0.0.1. Run ./scripts/dpms-settings-check.sh.");
  process.exit(1);
}
const API_PORT = Number(process.env.E2E_API_PORT);
if (!API_PORT) { console.error("Refusing to run: E2E_API_PORT is not set."); process.exit(1); }

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
function step(n: string) { console.log(`\n\x1b[1m${n}\x1b[0m`); }
const eq = (label: string, got: unknown, want: unknown) => check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
async function throws(fn: () => unknown): Promise<{ statusCode?: number; message?: string; problems?: { field: string; message: string }[] } | null> {
  try { await fn(); return null; } catch (e) { return e as { statusCode?: number; message?: string }; }
}

await mongoose.connect(uri);
await mongoose.connection.dropDatabase();

const M = await import("../models/dpms/index.js");
const { AdminUser } = await import("../models/AdminUser.js");
const { DEFAULT_POLICY, clone, emptyOverride } = await import("../services/dpms/policy/defaults.js");
const V = await import("../services/dpms/policy/validation.js");
const S = await import("../services/dpms/policy/scoring.js");
const P = await import("../services/dpms/policy/periods.js");
const svc = await import("../services/dpms/policy/service.js");
const { signAccessToken } = await import("../utils/jwt.js");
for (const m of M.DPMS_MODELS) await (m as unknown as mongoose.Model<unknown>).syncIndexes();

const T = process.env.DPMS_TENANT ?? "e2e";
type Policy = typeof DEFAULT_POLICY;
const policy = (patch: (p: Policy) => void = () => {}) => { const p = clone(DEFAULT_POLICY); patch(p); return p; };

/* ── 1. Grade boundaries ──────────────────────────────────────────────────── */

step("1. Every grade boundary, on the unrounded score");
const p0 = policy();
const at = (x: number, p = p0) => S.grade(x, p).grade?.code ?? null;
for (const [score, want] of [
  [100, "A+"], [95, "A+"], [94.999999, "A"], [90, "A"], [89.99, "B+"], [80, "B+"], [79.9999, "B"], [70, "B"],
  [69.99, "C"], [60, "C"], [59.99, "D"], [50, "D"], [49.99, "F"], [0.01, "F"], [0, "F"],
] as [number, string][]) {
  eq(`${score} is ${want}`, at(score), want);
}
const nearly = S.grade(94.996, p0);
eq("94.996 shows as 95 (rounded to 2 places)", nearly.rounded, 95);
eq("but is graded A, on the unrounded score", nearly.grade?.code, "A");
eq("graded on the rounded score instead, it is A+", at(94.996, policy((p) => { p.scoring.gradeOn = "ROUNDED"; })), "A+");
eq("each grade carries its name and colour", S.grade(91, p0).grade, { code: "A", label: "Excellent", color: "#16A34A" });
eq("and its range: 90 to below 95", S.grade(91, p0).band, { from: 90, to: 95, toInclusive: false });
eq("the top band includes the maximum", S.grade(100, p0).band, { from: 95, to: 100, toInclusive: true });

/* ── 2. Band rules ────────────────────────────────────────────────────────── */

step("2. Invalid, overlapping and incomplete grade bands");
const band = (code: string, minScore: number, extra: Record<string, unknown> = {}) => ({ code, label: code, description: "", color: "#123456", minScore, ...extra });
const bandsSay = (bands: unknown, min = 0, max = 100) => V.bandProblems(bands, min, max).map((x) => x.message).join(" | ");
eq("the default bands are valid", V.bandProblems(DEFAULT_POLICY.grading.bands, 0, 100), []);
check("no bands at all is refused", /cover every score/.test(bandsSay([])));
check("a gap at the bottom (lowest starts at 10) is refused", /from 0 to below 10 have no grade/.test(bandsSay([band("A", 50), band("B", 10)])));
check("two grades starting at the same score overlap", /overlap/.test(bandsSay([band("A", 50), band("B", 50), band("F", 0)])));
check("grades out of order are refused", /highest to the lowest/.test(bandsSay([band("B", 40), band("A", 60), band("F", 0)])));
check("a grade code used twice is refused", /used once/.test(bandsSay([band("A", 50), band("A", 0)])));
check("a grade starting at or above the maximum is refused", /below 100/.test(bandsSay([band("A", 100), band("F", 0)])));
check("a grade starting below the minimum is refused", /at or above 0/.test(bandsSay([band("A", 50), band("F", -5)])));
check("a colour that isn't #RRGGBB is refused", /colour/.test(bandsSay([band("A", 50, { color: "green" }), band("F", 0)])));
check("a grade with no name is refused", /a name/.test(bandsSay([band("A", 50, { label: "" }), band("F", 0)])));
check("bands for a 0–10 scale are checked against that scale", V.bandProblems([band("A", 9), band("F", 0)], 0, 10).length === 0);
check("the whole policy refuses a minimum above the maximum", V.policyProblems(policy((p) => { p.scoring.minScore = 100; p.scoring.maxScore = 50; })).some((x) => x.field === "scoring.maxScore"));
check("and an unknown time zone, currency, frequency or year start", ["general.timeZone", "general.currency", "general.assessmentFrequency", "general.financialYearStart"].every((f) =>
  V.policyProblems(policy((p) => { p.general.timeZone = "Dubai"; p.general.currency = "DHS"; (p.general as Record<string, unknown>).assessmentFrequency = "FORTNIGHTLY"; p.general.financialYearStart = "02-29"; })).some((x) => x.field === f)));

/* ── 3. Limits and capping ────────────────────────────────────────────────── */

step("3. Scores outside the permitted range");
const over = S.grade(104.5, p0);
eq("with CLAMP, 104.5 is capped to 100", [over.unrounded, over.capped], [100, "ABOVE_MAX"]);
eq("and still graded (A+)", over.grade?.code, "A+");
eq("below the minimum is capped to it", [S.grade(-3, p0).unrounded, S.grade(-3, p0).capped], [0, "BELOW_MIN"]);
const reject = policy((p) => { p.scoring.capping = "REJECT"; });
check("with REJECT, 104.5 is an error", /above the maximum score of 100/.test((await throws(() => S.grade(104.5, reject)))?.message ?? ""));
check("and -1 is an error", /below the minimum/.test((await throws(() => S.grade(-1, reject)))?.message ?? ""));
check("a score that isn't a number is an error, never a zero", (await throws(() => S.grade(Number.NaN, p0)))?.statusCode === 422);
const tenScale = policy((p) => { p.scoring.maxScore = 10; p.grading.bands = [band("A", 9), band("B", 5), band("F", 0)]; });
eq("a 0–10 policy grades 9.5 as A", at(9.5, tenScale), "A");
eq("and normalises 45 of 60 onto it as 7.5", S.normalize(45, { min: 0, max: 60 }, tenScale), 7.5);

/* ── 4. Precision and rounding ────────────────────────────────────────────── */

step("4. Decimal precision and rounding");
eq("half up: 1.005 → 1.01 (the binary trap avoided)", S.roundScore(1.005, 2, "HALF_UP"), 1.01);
eq("half up: 2.675 → 2.68", S.roundScore(2.675, 2, "HALF_UP"), 2.68);
eq("half up: 84.444 → 84.44", S.roundScore(84.444, 2, "HALF_UP"), 84.44);
eq("half even: 0.125 → 0.12", S.roundScore(0.125, 2, "HALF_EVEN"), 0.12);
eq("half even: 0.135 → 0.14", S.roundScore(0.135, 2, "HALF_EVEN"), 0.14);
eq("half even: 2.5 → 2 at 0 places", S.roundScore(2.5, 0, "HALF_EVEN"), 2);
eq("down: 89.999 → 89.99", S.roundScore(89.999, 2, "FLOOR"), 89.99);
eq("up: 89.991 → 90", S.roundScore(89.991, 2, "CEIL"), 90);
eq("0 places: 89.5 → 90", S.roundScore(89.5, 0, "HALF_UP"), 90);
eq("4 places: 1/3 → 0.3333", S.roundScore(1 / 3, 4, "HALF_UP"), 0.3333);
eq("0.1 + 0.2 at 2 places is 0.3", S.roundScore(0.1 + 0.2, 2, "HALF_UP"), 0.3);
const floored = policy((p) => { p.scoring.rounding = "FLOOR"; p.scoring.precision = 0; });
eq("rounded down to whole points, 89.999 shows 89 but is graded B+ on 89.999", [S.grade(89.999, floored).rounded, S.grade(89.999, floored).grade?.code], [89, "B+"]);
check("precision 5 is refused", V.policyProblems(policy((p) => { p.scoring.precision = 5; })).some((x) => x.field === "scoring.precision"));
check("display precision -1 is refused", V.policyProblems(policy((p) => { p.general.displayPrecision = -1; })).some((x) => x.field === "general.displayPrecision"));

/* ── 5. Missing data and zero ─────────────────────────────────────────────── */

step("5. Missing data is never zero; zero is zero");
eq("0 is a value", S.classify(0), "VALUE");
eq("null is missing", S.classify(null), "MISSING");
eq("undefined is missing", S.classify(undefined), "MISSING");
eq("empty text is missing", S.classify(" "), "MISSING");
eq("only the explicit marker is not applicable", [S.classify(S.NOT_APPLICABLE), S.classify({ notApplicable: true })], ["NOT_APPLICABLE", "NOT_APPLICABLE"]);
eq("NaN is invalid, not zero", S.classify(Number.NaN), "INVALID");
eq("text that isn't a number is invalid", S.classify("n/a"), "INVALID");
const kpis = (v: [unknown, unknown, unknown]) => [{ id: "sales", weight: 50, value: v[0] }, { id: "calls", weight: 30, value: v[1] }, { id: "csat", weight: 20, value: v[2] }];
const zero = S.composite(kpis([0, 80, 90]), p0);
eq("a genuine zero is scored: 0×50 + 80×30 + 90×20 = 42", [zero.status, zero.result?.unrounded], ["COMPLETE", 42]);
const gap = S.composite(kpis([null, 80, 90]), p0);
eq("a missing KPI leaves the whole result incomplete, with no score and no grade", [gap.status, gap.result, gap.missing], ["INCOMPLETE", null, ["sales"]]);
check("redistribution without approval is refused by the policy", V.policyProblems(policy((p) => { p.missingData.missing = "REDISTRIBUTE"; })).some((x) => /approved policy/.test(x.message)));
check("approval without saying whose is refused", V.policyProblems(policy((p) => { p.missingData.missing = "REDISTRIBUTE"; p.missingData.redistributionApproved = true; })).some((x) => x.field === "missingData.redistributionApprovalRef"));
const approved = policy((p) => { p.missingData.missing = "REDISTRIBUTE"; p.missingData.redistributionApproved = true; p.missingData.redistributionApprovalRef = "HR committee, 1 Dec 2026"; });
const redis = S.composite(kpis([null, 80, 90]), approved);
eq("with an approved policy, the missing weight is redistributed: (80×30 + 90×20) / 50 = 84", [redis.status, redis.result?.unrounded, redis.redistributed], ["COMPLETE", 84, true]);
check("and says so, citing the approval", redis.notes.some((n) => n.includes("HR committee")));
const na = S.composite(kpis([S.NOT_APPLICABLE, 80, 90]), p0);
eq("a not-applicable KPI is dropped and the rest rescaled: 84", [na.status, na.result?.unrounded, na.notApplicable], ["COMPLETE", 84, ["sales"]]);
const naNo = S.composite(kpis([S.NOT_APPLICABLE, 80, 90]), policy((p) => { p.missingData.notApplicable = "EXCLUDE_NO_RESCALE"; }));
eq("without rescaling, the most left to score is 50: 42", naNo.result?.unrounded, 42);
eq("when nothing applies, the result is not applicable, not zero", S.composite(kpis([S.NOT_APPLICABLE, S.NOT_APPLICABLE, S.NOT_APPLICABLE]), p0).status, "NOT_APPLICABLE");
check("an invalid KPI value is an error, not a score", (await throws(() => S.composite(kpis(["abc", 80, 90]), p0)))?.statusCode === 422);
eq("a KPI score above the maximum is capped before weighting", S.composite(kpis([120, 80, 90]), p0).result?.unrounded, 92);

/* ── 6. Weightage ─────────────────────────────────────────────────────────── */

step("6. Weightage totals");
const w = (...ws: number[]) => ws.map((x, i) => ({ id: `k${i}`, weight: x }));
eq("50 + 30 + 20 = 100 is valid", S.weightageProblems(w(50, 30, 20), p0), []);
check("99 is refused", S.weightageProblems(w(50, 30, 19), p0).some((x) => /add up to 99/.test(x.message)));
check("101 is refused", S.weightageProblems(w(51, 30, 20), p0).length > 0);
eq("33.33 + 33.33 + 33.34 is valid", S.weightageProblems(w(33.33, 33.33, 33.34), p0), []);
eq("33.33 × 3 = 99.99 is within the 0.01 tolerance", S.weightageProblems(w(33.33, 33.33, 33.33), p0), []);
check("but 99.98 isn't", S.weightageProblems(w(33.33, 33.33, 33.32), p0).length > 0);
check("a zero or negative weight is refused", S.weightageProblems(w(110, -10), p0).some((x) => /above 0/.test(x.message)));
check("the same KPI twice is refused", S.weightageProblems([{ id: "a", weight: 50 }, { id: "a", weight: 50 }], p0).some((x) => /twice/.test(x.message)));
check("a scorecard with invalid weights can't be scored", (await throws(() => S.composite([{ id: "a", weight: 60, value: 90 }], p0)))?.statusCode === 422);
eq("a policy with a total of 10 checks against 10", S.weightageProblems(w(6, 4), policy((p) => { p.weightage.total = 10; })), []);

/* ── 7. Periods, calendars, financial years, leap years and time zones ──── */

step("7. Periods: calendar, financial year, leap years, time zones");
const dubai = { timeZone: "Asia/Dubai", financialYearStart: "01-01", weekStartsOn: 1 };
const aprilFy = { ...dubai, financialYearStart: "04-01" };
const pAt = (type: string, iso: string, ctx = dubai, custom?: { from: string; to: string }) => P.periodAt(type as never, new Date(iso), ctx, custom);
const mar = pAt("MONTHLY", "2026-03-15T08:00:00Z");
eq("March 2026 in Dubai starts at 20:00 UTC on 28 Feb", mar.start, "2026-02-28T20:00:00.000Z");
eq("and ends where April starts", mar.end, "2026-03-31T20:00:00.000Z");
eq("21:30 UTC on 31 March is already April in Dubai", pAt("MONTHLY", "2026-03-31T21:30:00Z").key, "2026-04");
eq("19:59 UTC on 31 March is still March in Dubai", pAt("MONTHLY", "2026-03-31T19:59:00Z").key, "2026-03");
const kolkata = { ...dubai, timeZone: "Asia/Kolkata" };
eq("18:30 UTC on 31 March is April in Kolkata (+05:30)", pAt("MONTHLY", "2026-03-31T18:30:00Z", kolkata).key, "2026-04");
eq("18:29:59 UTC is still March there", pAt("MONTHLY", "2026-03-31T18:29:59Z", kolkata).key, "2026-03");
const london = { ...dubai, timeZone: "Europe/London" };
eq("July in London starts at 23:00 UTC on 30 June (summer time)", pAt("MONTHLY", "2026-07-10T12:00:00Z", london).start, "2026-06-30T23:00:00.000Z");
const dst = pAt("DAILY", "2026-03-29T12:00:00Z", london);
eq("the day the clocks go forward in London is 23 hours long", (Date.parse(dst.end) - Date.parse(dst.start)) / 3_600_000, 23);
eq("Q4 of a financial year starting 1 April: 31 March 2026 is Q4 FY2025-26", pAt("QUARTERLY", "2026-03-31T08:00:00Z", aprilFy).key, "FY2025-26-Q4");
eq("1 April 2026 starts Q1 FY2026-27", pAt("QUARTERLY", "2026-04-01T08:00:00Z", aprilFy).key, "FY2026-27-Q1");
eq("Q1 runs 1 April to 30 June", [pAt("QUARTERLY", "2026-05-20T08:00:00Z", aprilFy).firstDay, pAt("QUARTERLY", "2026-05-20T08:00:00Z", aprilFy).lastDay], ["2026-04-01", "2026-06-30"]);
eq("the second half of FY2026-27 is October to March", [pAt("HALF_YEARLY", "2027-01-10T08:00:00Z", aprilFy).key, pAt("HALF_YEARLY", "2027-01-10T08:00:00Z", aprilFy).firstDay, pAt("HALF_YEARLY", "2027-01-10T08:00:00Z", aprilFy).lastDay], ["FY2026-27-H2", "2026-10-01", "2027-03-31"]);
eq("a calendar financial year is labelled by its year", pAt("ANNUAL", "2026-06-01T08:00:00Z").key, "FY2026");
eq("an April year runs 1 April 2026 to 31 March 2027", [pAt("ANNUAL", "2026-06-01T08:00:00Z", aprilFy).firstDay, pAt("ANNUAL", "2026-06-01T08:00:00Z", aprilFy).lastDay], ["2026-04-01", "2027-03-31"]);
const ytd = pAt("YTD", "2026-08-15T08:00:00Z", aprilFy);
eq("year to date runs from the financial year's start to the day asked", [ytd.firstDay, ytd.lastDay], ["2026-04-01", "2026-08-15"]);
eq("weeks start on Monday by default", pAt("WEEKLY", "2026-12-17T08:00:00Z").firstDay, "2026-12-14");
eq("or on Sunday when set", pAt("WEEKLY", "2026-12-17T08:00:00Z", { ...dubai, weekStartsOn: 7 }).firstDay, "2026-12-13");
eq("a week across the new year keeps its ISO week number", pAt("WEEKLY", "2026-12-31T08:00:00Z").key, "2026-W53");
const custom = pAt("CUSTOM", "2026-12-17T08:00:00Z", dubai, { from: "2026-12-01", to: "2026-12-10" });
eq("a custom period includes both dates", [custom.firstDay, custom.lastDay, custom.end], ["2026-12-01", "2026-12-10", "2026-12-10T20:00:00.000Z"]);
check("a custom period ending before it starts is refused", (await throws(() => pAt("CUSTOM", "2026-12-17T08:00:00Z", dubai, { from: "2026-12-10", to: "2026-12-01" })))?.statusCode === 400);
eq("February 2028 (a leap year) has 29 days", pAt("MONTHLY", "2028-02-10T08:00:00Z").lastDay, "2028-02-29");
eq("February 2027 has 28", pAt("MONTHLY", "2027-02-10T08:00:00Z").lastDay, "2027-02-28");
eq("29 February 2028 is a day of its own", pAt("DAILY", "2028-02-29T08:00:00Z").key, "2028-02-29");
eq("a March year containing 29 Feb 2028 ends on it", pAt("ANNUAL", "2028-02-29T08:00:00Z", { ...dubai, financialYearStart: "03-01" }).lastDay, "2028-02-29");
eq("one month after 31 January 2028 is 29 February", P.addMonths({ y: 2028, m: 1, d: 31 }, 1), { y: 2028, m: 2, d: 29 });
check("a financial year can't start on 29 February", !V.isMonthDay("02-29"));
const official = pAt("MONTHLY", "2026-12-17T08:00:00Z");
const live = P.livePeriod(official, new Date("2026-12-17T08:00:00Z"));
eq("the live view of December runs to now and is not complete", [live.kind, live.asOf, live.complete], ["LIVE", "2026-12-17T08:00:00.000Z", false]);
eq("the official view is the whole month", [official.kind, official.lastDay], ["OFFICIAL", "2026-12-31"]);
eq("once December is over, its live view is complete", P.livePeriod(official, new Date("2027-01-02T00:00:00Z")).complete, true);

/* ── 8. Versions, scopes and resolution ───────────────────────────────────── */

step("8. Group defaults, company overrides and the resolver");
const now = new Date();
const group = await M.DpmsOrgUnit.create({ tenant: T, sourceSystem: "dpms", sourceId: "group", type: "GROUP", name: "E2E Group", code: "GROUP", status: "active", firstSeenAt: now, lastSeenAt: now });
const acad = await M.DpmsOrgUnit.create({ tenant: T, sourceSystem: "hrms", sourceId: "orgA", type: "COMPANY", name: "Academy", code: "ACAD", status: "active", timeZone: "Asia/Dubai", currency: "AED", firstSeenAt: now, lastSeenAt: now });
const blr = await M.DpmsOrgUnit.create({ tenant: T, sourceSystem: "hrms", sourceId: "orgB", type: "COMPANY", name: "Bangalore", code: "BLR", status: "active", timeZone: "Asia/Kolkata", currency: "INR", firstSeenAt: now, lastSeenAt: now });
const sales = await M.DpmsOrgUnit.create({ tenant: T, sourceSystem: "hrms", sourceId: "dSales", type: "DEPARTMENT", name: "Sales", code: "SAL", status: "active", firstSeenAt: now, lastSeenAt: now });
const longAgo = new Date("2024-01-01T00:00:00Z");
for (const [child, parent] of [[acad, group], [blr, group], [sales, acad]] as const) {
  await M.DpmsOrgLink.create({ tenant: T, parent: parent._id, child: child._id, validFrom: longAgo, validTo: null, isOpen: true, primary: true, recordedAt: now });
}
const priya = await M.DpmsEmployee.create({ tenant: T, sourceSystem: "hrms", sourceId: "e1", company: blr._id, name: "Priya", firstSeenAt: now, lastSeenAt: now, employmentStatus: "active" });
await M.DpmsAssignment.create({ tenant: T, employee: priya._id, company: blr._id, validFrom: longAgo, validTo: null, recordedAt: now });

const root = { id: new mongoose.Types.ObjectId(), email: "root@e2e-test.com" };
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(now);
const dayAfter = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date(now.getTime() + n * 86_400_000));

const unconfigured = await svc.resolve(String(acad._id), now);
check("before anything is published, the resolver says so and uses the built-in defaults", unconfigured.unconfigured && unconfigured.versions.group === null);

const g1 = await svc.createDraft(root, { scopeType: "GROUP" });
eq("the group's first draft is GROUP-V1, from the defaults", [g1.versionId, g1.status, g1.basedOn], ["GROUP-V1", "draft", null]);
check("a second draft for the same scope is refused", (await throws(() => svc.createDraft(root, { scopeType: "GROUP" })))?.statusCode === 409);
const badDraft = clone(g1.config) as Policy;
badDraft.grading.bands = [band("A", 50)];
const savedBad = await svc.updateDraft(root, String(g1._id), { config: badDraft, expectedRevision: 1 });
check("an invalid draft can be saved, and says what's wrong", savedBad.problems.some((x) => x.field === "grading.bands"));
check("but can't be published", (await throws(() => svc.publish(root, String(g1._id), { effectiveFrom: "2026-01-01", reason: "First policy", expectedRevision: 2 })))?.problems?.some((x) => x.field === "grading.bands") === true);
check("an edit made on an old revision is refused", (await throws(() => svc.updateDraft(root, String(g1._id), { config: DEFAULT_POLICY, expectedRevision: 1 })))?.statusCode === 409);
check("an unknown setting is refused, not stored", (await throws(() => svc.updateDraft(root, String(g1._id), { config: { ...clone(DEFAULT_POLICY), scoring: { ...DEFAULT_POLICY.scoring, bonus: 5 } }, expectedRevision: 2 })))?.statusCode === 422);
await svc.updateDraft(root, String(g1._id), { config: DEFAULT_POLICY, expectedRevision: 2 });
check("publishing needs a reason", (await throws(() => svc.publish(root, String(g1._id), { effectiveFrom: "2026-01-01", reason: "", expectedRevision: 3 })))?.statusCode === 422);
const pub1 = await svc.publish(root, String(g1._id), { effectiveFrom: "2026-01-01", reason: "First group policy", expectedRevision: 3 });
eq("the first version may start in the past, so history has a policy", [pub1.status, pub1.effectiveFrom?.toISOString()], ["published", "2025-12-31T20:00:00.000Z"]);
check("and is recorded with who published it and when", pub1.publishedByEmail === "root@e2e-test.com" && pub1.publishedAt instanceof Date && pub1.changeReason === "First group policy");

const r1 = await svc.resolve(String(acad._id), now);
eq("Academy now resolves to GROUP-V1", r1.versions, { group: "GROUP-V1", company: null });
eq("its time zone and currency come from its HRMS record", [r1.config.general.timeZone, r1.sources["general.timeZone"].source, r1.config.general.currency], ["Asia/Dubai", "HRMS_COMPANY", "AED"]);
eq("every other setting from the group", r1.sources["scoring.maxScore"], { source: "GROUP", versionId: "GROUP-V1" });

const c1 = await svc.createDraft(root, { scopeType: "COMPANY", scopeId: String(blr._id) });
eq("a company's first draft overrides nothing", [c1.versionId, Object.values((c1.config as ReturnType<typeof emptyOverride>).scoring).every((x) => x === null)], ["BLR-V1", true]);
const ov = emptyOverride();
ov.scoring.precision = 1;
ov.general.financialYearStart = "04-01";
ov.grading.bands = [band("A", 85), band("B", 60), band("C", 0)];
await svc.updateDraft(root, String(c1._id), { config: ov, expectedRevision: 1 });
const badOv = emptyOverride();
badOv.scoring.minScore = 100;
await svc.discardDraft(root, String(c1._id));
const c2 = await svc.createDraft(root, { scopeType: "COMPANY", scopeId: String(blr._id) });
await svc.updateDraft(root, String(c2._id), { config: badOv, expectedRevision: 1 });
check("an override is checked with the group's policy it sits on (min 100 above max 100)", (await svc.getVersion(String(c2._id))).problems.some((x) => x.field === "scoring.maxScore"));
await svc.updateDraft(root, String(c2._id), { config: ov, expectedRevision: 2 });
const blrPub = await svc.publish(root, String(c2._id), { effectiveFrom: "2026-01-01", reason: "Bangalore's bands", expectedRevision: 3 });
eq("Bangalore's override is published as BLR-V2: the discarded draft's number BLR-V1 isn't reused", blrPub.versionId, "BLR-V2");
const rb = await svc.resolve(String(blr._id), now);
eq("Bangalore resolves to the group's version with its own on top", rb.versions, { group: "GROUP-V1", company: "BLR-V2" });
eq("its precision and year start are its own", [rb.config.scoring.precision, rb.sources["scoring.precision"].source, rb.config.general.financialYearStart], [1, "COMPANY", "04-01"]);
eq("its bands are its own", [rb.config.grading.bands.map((b) => b.code), rb.sources["grading.bands"].source], [["A", "B", "C"], "COMPANY"]);
eq("its maximum score is inherited from the group", [rb.config.scoring.maxScore, rb.sources["scoring.maxScore"]], [100, { source: "GROUP", versionId: "GROUP-V1" }]);
eq("its time zone is its HRMS record's", rb.config.general.timeZone, "Asia/Kolkata");
eq("Academy is untouched by Bangalore's override", (await svc.resolve(String(acad._id), now)).config.scoring.precision, 2);
eq("a department resolves through its company", (await svc.resolve(String(sales._id), now)).company?.name, "Academy");
eq("a person resolves through their company that day", (await svc.resolve(String(priya._id), now)).versions.company, "BLR-V2");
const subject = await M.DpmsSubject.create({ tenant: T, level: "EMPLOYEE", refModel: "DpmsEmployee", ref: priya._id });
eq("and so does their assessment subject", (await svc.resolve(String(subject._id), now)).company?.name, "Bangalore");
check("an unknown entity is a 404", (await throws(() => svc.resolve(String(new mongoose.Types.ObjectId()), now)))?.statusCode === 404);

step("9. Effective dates, history and conflicts");
const g2 = await svc.createDraft(root, { scopeType: "GROUP" });
eq("a new group draft starts from the published version", g2.basedOn, "GROUP-V1");
const g2conf = clone(g2.config) as Policy;
g2conf.scoring.maxScore = 10;
g2conf.grading.bands = [band("A", 9), band("B", 5), band("F", 0)];
await svc.updateDraft(root, String(g2._id), { config: g2conf, expectedRevision: 1 });
check("a new version can't start in the past once one exists", /before today/.test((await throws(() => svc.publish(root, String(g2._id), { effectiveFrom: "2026-02-01", reason: "Ten-point scale", expectedRevision: 2 })))?.message ?? ""));
check("nor on the same day as, or before, an existing version", (await throws(() => svc.publish(root, String(g2._id), { effectiveFrom: "2026-01-01", reason: "Ten-point scale", expectedRevision: 2 })))?.statusCode === 409);
check("the group's version can't be given an end date", (await throws(() => svc.publish(root, String(g2._id), { effectiveFrom: dayAfter(10), effectiveTo: dayAfter(20), reason: "Ten-point scale", expectedRevision: 2 })))?.statusCode === 422);
const g2pub = await svc.publish(root, String(g2._id), { effectiveFrom: dayAfter(10), reason: "Ten-point scale", expectedRevision: 2 });
const v1now = await M.DpmsSettingsVersion.findOne({ versionId: "GROUP-V1" }).lean();
eq("publishing GROUP-V2 closes GROUP-V1 on the day V2 starts", v1now?.effectiveTo?.toISOString(), g2pub.effectiveFrom?.toISOString());
eq("GROUP-V1 keeps its settings exactly", (v1now?.config as Policy).scoring.maxScore, 100);
eq("today still resolves to GROUP-V1", (await svc.resolve(String(acad._id), now)).versions.group, "GROUP-V1");
const later = new Date(g2pub.effectiveFrom!.getTime() + 86_400_000);
const rLater = await svc.resolve(String(acad._id), later);
eq("from V2's start, GROUP-V2 applies: a 10-point scale", [rLater.versions.group, rLater.config.scoring.maxScore], ["GROUP-V2", 10]);
eq("a day in March 2026 still resolves to GROUP-V1", (await svc.resolve(String(acad._id), new Date("2026-03-10T08:00:00Z"))).versions.group, "GROUP-V1");
eq("and before the first version, to nothing (the defaults)", (await svc.resolve(String(acad._id), new Date("2025-06-01T08:00:00Z"))).versions.group, null);
const g3 = await svc.createDraft(root, { scopeType: "GROUP" });
await svc.updateDraft(root, String(g3._id), { config: DEFAULT_POLICY, expectedRevision: 1 });
check("a version can't be slotted in before a later one", /already starts on or after/.test((await throws(() => svc.publish(root, String(g3._id), { effectiveFrom: dayAfter(5), reason: "Back to 100", expectedRevision: 2 })))?.message ?? ""));
check("a published version's settings can't be changed", (await throws(async () => {
  const d = await M.DpmsSettingsVersion.findOne({ versionId: "GROUP-V1" });
  (d!.config as Policy).scoring.maxScore = 50; d!.markModified("config"); await d!.save();
}))?.statusCode === 409);
check("nor its start moved", (await throws(async () => {
  const d = await M.DpmsSettingsVersion.findOne({ versionId: "GROUP-V1" });
  d!.effectiveFrom = new Date("2025-01-01T00:00:00Z"); await d!.save();
}))?.statusCode === 409);
check("a published version can't be discarded", (await throws(() => svc.discardDraft(root, String(pub1._id))))?.statusCode === 409);
check("two live versions of a scope can't share a start, even in a race", (await throws(() => M.DpmsSettingsVersion.create({
  tenant: T, scopeType: "GROUP", scope: group._id, version: 99, versionId: "GROUP-V99", status: "published", live: true, config: DEFAULT_POLICY, effectiveFrom: g2pub.effectiveFrom,
})))?.message?.includes("duplicate key") === true);

step("10. Retiring");
check("the group's version in force can't be retired", /in force can't be retired/.test((await throws(() => svc.retire(root, String(pub1._id), { reason: "Trying" })))?.message ?? ""));
check("retiring needs a reason", (await throws(() => svc.retire(root, String(g2pub._id), { reason: "" })))?.statusCode === 422);
const ret = await svc.retire(root, String(g2pub._id), { reason: "Scale change postponed" });
eq("a group version that hasn't started can be retired; it applies to nothing", [ret.status, ret.effectiveTo?.toISOString()], ["retired", g2pub.effectiveFrom?.toISOString()]);
eq("it stops counting as live, so it blocks no later start", (await M.DpmsSettingsVersion.findById(g2pub._id).lean())?.live, false);
eq("and GROUP-V1 runs on again, open-ended", (await M.DpmsSettingsVersion.findOne({ versionId: "GROUP-V1" }).lean())?.effectiveTo, null);
eq("so V2's start date resolves to V1 again", (await svc.resolve(String(acad._id), later)).versions.group, "GROUP-V1");
check("a retired version stays retired", (await throws(() => svc.retire(root, String(g2pub._id), { reason: "Again please" })))?.statusCode === 409);
const blrRet = await svc.retire(root, String(blrPub._id), { reason: "Bangalore follows the group now" });
check("a company's override in force can be retired: it ends now", blrRet.status === "retired" && blrRet.effectiveTo! <= new Date() && blrRet.effectiveTo! > new Date(Date.now() - 60_000));
eq("after which Bangalore inherits everything", (await svc.resolve(String(blr._id), new Date(Date.now() + 1000))).versions.company, null);
eq("but a day in March 2026 still resolves to its override", (await svc.resolve(String(blr._id), new Date("2026-03-10T08:00:00Z"))).versions.company, "BLR-V2");

step("11. Preview and periods through the service");
const prev = await svc.preview({ versionId: String(g3._id), scores: [94.996, 101, "abc"], items: [{ id: "a", weight: 60, value: 0 }, { id: "b", weight: 40, value: null }] });
eq("the preview grades with the draft's policy", [prev.scores[0].ok && prev.scores[0].grade?.code, prev.scores[1].ok && prev.scores[1].capped], ["A", "ABOVE_MAX"]);
check("reports a score it can't read", prev.scores[2].ok === false);
eq("and a KPI set with missing data as incomplete", (prev.set as { status?: string }).status, "INCOMPLETE");
const per = await svc.periods({ entity: String(blr._id), date: "2026-03-31", type: "QUARTERLY" });
eq("Bangalore's quarter on 31 March 2026 is read in its time zone and year (V2 override then)", [per.context.timeZone, per.asked.key], ["Asia/Kolkata", "FY2025-26-Q4"]);
eq("Academy's assessment period that day is March (monthly)", (await svc.periods({ entity: String(acad._id), date: "2026-03-31" })).assessment.official.key, "2026-03");

step("12. Audit history");
const trail = await M.DpmsAudit.find({ entityType: "settings_version" }).sort({ at: 1 }).lean();
const actions = trail.map((a) => a.action);
for (const a of ["settings.draft_created", "settings.draft_updated", "settings.draft_discarded", "settings.published", "settings.version_closed", "settings.version_reopened", "settings.retired"]) {
  check(`"${a}" is recorded`, actions.includes(a));
}
const pubEntry = trail.find((a) => a.action === "settings.published" && a.correlationId === "GROUP-V2");
check("a publish records its reason, its dates, and what changed against the version before", pubEntry?.reason === "Ten-point scale" && pubEntry?.before?.["scoring.maxScore"] === 100 && pubEntry?.after?.["scoring.maxScore"] === 10 && !!pubEntry?.after?.effectiveFrom);
check("and who did it", pubEntry?.actorLabel === "root@e2e-test.com" && String(pubEntry?.actor) === String(root.id));
check("an edit records the fields it changed", trail.some((a) => a.action === "settings.draft_updated" && a.after && "grading.bands" in a.after));
check("the audit can't be changed", (await throws(() => M.DpmsAudit.updateOne({ _id: trail[0]._id }, { $set: { action: "x" } })))?.statusCode === 403);

step("12b. Task 02 review: rounding display, retired versions, citations, and Task 01's old settings checks");
const near = S.grade(94.996, p0);
check("a rounded score shown in another grade's range carries a note", near.displayNote === "Shown as 95.00, which is in A+'s range, but graded A on the unrounded 94.996", String(near.displayNote));
eq("and the full calculation value stays available", near.unrounded, 94.996);
eq("no note when the rounded score is in the same grade", S.grade(91.234, p0).displayNote, null);
check("graded on the rounded score, the note says the reverse", /unrounded 94.996 is in A's range/.test(S.grade(94.996, policy((p) => { p.scoring.gradeOn = "ROUNDED"; })).displayNote ?? ""));
const marchBlr = await svc.resolve(String(blr._id), new Date("2026-03-10T08:00:00Z"));
eq("a retired override still resolves for the days it applied", [marchBlr.versions.company, marchBlr.citation.find((c) => c.role === "OVERRIDE")?.status], ["BLR-V2", "retired"]);
eq("and the answer cites every version used, base first", marchBlr.citation.map((c) => `${c.role}:${c.versionId}`), ["BASE:GROUP-V1", "OVERRIDE:BLR-V2"]);
eq("in one stable key a scorecard can store", marchBlr.policyKey, "GROUP-V1+BLR-V2");
eq("Academy, with no override, cites the group's version only", (await svc.resolve(String(acad._id), now)).policyKey, "GROUP-V1");
eq("before anything was published, the key says defaults", (await svc.resolve(String(acad._id), new Date("2025-06-01T08:00:00Z"))).policyKey, "DEFAULTS");
// Task 01's settings checks that the new suites didn't already cover one for one.
check("a financial year starting on 13-01 is refused", !V.isMonthDay("13-01") && V.policyProblems(policy((p) => { p.general.financialYearStart = "13-01"; })).some((x) => x.field === "general.financialYearStart"));
const endEarly = await svc.createDraft(root, { scopeType: "COMPANY", scopeId: String(acad._id) });
check("a company version ending before it starts is refused", (await throws(() => svc.publish(root, String(endEarly._id), { effectiveFrom: dayAfter(20), effectiveTo: dayAfter(10), reason: "Short-lived", expectedRevision: 1 })))?.statusCode === 422);
check("and one ending the day it starts", (await throws(() => svc.publish(root, String(endEarly._id), { effectiveFrom: dayAfter(20), effectiveTo: dayAfter(20), reason: "Short-lived", expectedRevision: 1 })))?.statusCode === 422);
await svc.discardDraft(root, String(endEarly._id));
const brokenBands = policy((p) => { p.grading.bands = [band("A", 50)]; });
check("the database itself refuses a published version that breaks the rules", (await throws(() => M.DpmsSettingsVersion.create({
  tenant: T, scopeType: "GROUP", scope: group._id, version: 50, versionId: "GROUP-V50", status: "published", live: true, config: brokenBands, effectiveFrom: new Date("2030-01-01T00:00:00Z"),
})))?.statusCode === 422);
check("but stores the same as a draft, which applies to nothing", !(await throws(() => M.DpmsSettingsVersion.create({
  tenant: T, scopeType: "GROUP", scope: group._id, version: 51, versionId: "GROUP-V51", status: "draft", live: false, config: brokenBands,
}))));
await M.DpmsSettingsVersion.collection.deleteOne({ versionId: "GROUP-V51" });

/* ── 13. Access ───────────────────────────────────────────────────────────── */

step("13. Who may use the settings API");
const { default: dpmsRoutes } = await import("../routes/dpmsRoutes.js");
const { errorHandler } = await import("../middleware/errorHandler.js");
const app = express();
app.use(express.json());
app.use("/api/v1/dpms", dpmsRoutes);
app.use(errorHandler);
const server: Server = createServer(app);
await new Promise<void>((r) => server.listen(API_PORT, "127.0.0.1", r));
const people: Record<string, string> = {};
for (const role of ["root_admin", "member", "viewer"] as const) {
  const u = await AdminUser.create({ name: role, email: `${role}@e2e-test.com`, password: "e2e-only-not-a-password-1", role, status: "active" });
  people[role] = signAccessToken({ adminId: String(u._id), email: u.email, role } as never);
}
const off = await AdminUser.create({ name: "off", email: "off@e2e-test.com", password: "e2e-only-not-a-password-1", role: "root_admin", status: "inactive" });
people.inactive = signAccessToken({ adminId: String(off._id), email: off.email, role: "root_admin" } as never);
const call = async (method: string, path: string, who?: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/dpms${path}`, {
    method, headers: { "Content-Type": "application/json", ...(who ? { Authorization: `Bearer ${people[who]}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as { data?: unknown; errors?: unknown } | null };
};
eq("without signing in: 401", (await call("GET", "/settings/versions")).status, 401);
eq("a member: 403", (await call("GET", "/settings/versions", "member")).status, 403);
eq("a viewer: 403", (await call("GET", "/settings/versions", "viewer")).status, 403);
eq("a root admin whose account is switched off: refused", [401, 403].includes((await call("GET", "/settings/versions", "inactive")).status), true);
eq("a member can't create a draft", (await call("POST", "/settings/versions", "member", { scope_type: "GROUP" })).status, 403);
eq("nor publish", (await call("POST", `/settings/versions/${g3._id}/publish`, "member", { effective_from: dayAfter(30), reason: "Sneaky", expected_revision: 2 })).status, 403);
eq("nor preview", (await call("POST", "/settings/preview", "member", { version: String(g3._id), scores: [90] })).status, 403);
eq("a root admin can read", (await call("GET", "/settings/versions?scope_type=GROUP", "root_admin")).status, 200);
const viaApi = await call("POST", "/settings/preview", "root_admin", { version: String(g3._id), scores: [94.996], items: [{ id: "a", weight: 100, value: "NA" }] });
eq("and preview over HTTP, the not-applicable marker included", [viaApi.status, (viaApi.body?.data as { set?: { status?: string } })?.set?.status], [200, "NOT_APPLICABLE"]);
const conflict = await call("POST", `/settings/versions/${g3._id}/publish`, "root_admin", { effective_from: "2026-01-01", reason: "Clash", expected_revision: 2 });
check("a conflicting publish over HTTP is a 409 naming the version in the way", conflict.status === 409 && JSON.stringify(conflict.body).includes("GROUP-V1"), JSON.stringify(conflict.body));
const reserved = await call("POST", "/settings/versions", "root_admin", { scope_type: "DEPARTMENT", scope: String(sales._id) });
eq("department policies are reserved for later: 422", reserved.status, 422);
server.close();

const cols = (await mongoose.connection.db!.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
check("every DPMS collection made is named dpms_* (adminusers is the portal's own, for the access checks)", cols.filter((c) => c !== "adminusers").every((c) => c.startsWith("dpms_")), cols.join(", "));

await mongoose.disconnect();
console.log(`\n${failures ? `\x1b[31m${failures} of ${checks} checks failed\x1b[0m` : `\x1b[32mAll ${checks} checks passed\x1b[0m`}`);
process.exit(failures ? 1 : 0);
