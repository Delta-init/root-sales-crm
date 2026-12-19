/**
 * DPMS Task 08A: synthetic scorecards for the isolated checks and the local demonstration. No real person, company,
 * figure or result: every name ends in "Sample", every unit says "(synthetic)", every email is on a .test domain.
 *
 * What it writes, on a scratch database only:
 * - an organization: a group, two companies in different time zones, departments, teams and designations;
 * - people, with dated assignments and reporting managers (one transferred mid-November);
 * - published-looking KPI versions (descriptions and measurement methods only: no formulas are evaluated);
 * - COMPLETED calculation runs and their stored results, shaped exactly like the engine's (Task 07), for:
 *   high performing (eligible for review), low performing (monitoring), incomplete, provisional, blocked,
 *   a transfer split over two departments, a second company, a failed recalculation and an older revision.
 *
 * The results are written as stored records, not produced by the engine: Task 08A shows what is stored, and the
 * engine's own output is checked against the scorecard in dpms-calc-check (section 08A). Each figure below is still
 * worked out the engine's way (achievement → points → weighted contribution → score → grade), so it adds up.
 */
import mongoose, { Types } from "mongoose";

type Id = Types.ObjectId;
const oid = () => new Types.ObjectId();
const r2 = (x: number) => String(Number(x.toFixed(2)));
const r4 = (x: number) => String(Number(x.toFixed(4)));

export interface KpiSpec {
  code: string; name: string; category: string; unit: string; description: string; direction?: "HIGHER" | "LOWER";
  weight: number; target: number | null; actual: number | null; mandatory?: boolean; provisionalTarget?: boolean; blocked?: string;
}

const BANDS = [
  { code: "A+", label: "Outstanding", min: 95 }, { code: "A", label: "Excellent", min: 90 }, { code: "B+", label: "Very Good", min: 80 },
  { code: "B", label: "Good", min: 70 }, { code: "C", label: "Satisfactory", min: 60 }, { code: "D", label: "Needs Improvement", min: 50 }, { code: "E", label: "Unsatisfactory", min: 0 },
];

/** One KPI's stored item, worked out the engine's way: achievement capped at 120%, points from achievement up to 100%. */
function item(k: KpiSpec, period: { from: string; to: string }) {
  const max = 10;
  const missing = k.actual === null || k.blocked !== undefined;
  const ach = !missing && k.target ? (k.direction === "LOWER" ? k.target / Math.max(k.actual!, 1e-9) : k.actual! / k.target) : null;
  const capped = ach !== null ? Math.min(ach, 1.2) : null;
  const normalized = capped !== null ? Math.min(capped, 1) : null;
  const points = normalized !== null ? normalized * max : null;
  const contribution = normalized !== null ? normalized * k.weight : null;
  const included = k.blocked !== undefined ? "BLOCKED" : missing ? "MISSING" : "SCORED";
  const explanation = missing ? [] : [
    `${k.name}: ${r2(k.actual!)}${k.unit === "number" ? "" : ` ${k.unit}`} recorded from ${period.from} to ${period.to}.`,
    k.target ? `Target for the period: ${r2(k.target)}${k.provisionalTarget ? " (provisional: awaiting confirmation)" : ""}.` : "No target.",
    ach !== null ? `Achievement ${r2(ach * 100)}%${ach > 1.2 ? ", capped at 120%" : ""}; points are earned up to 100%: ${r2(points!)} of ${max}.` : "",
    contribution !== null ? `Weighted: ${r2(normalized! * 100)}% of a ${k.weight}% weight adds ${r4(contribution)} to the plan's score out of 100.` : "",
  ].filter(Boolean);
  const reasons = k.blocked ? [k.blocked] : missing ? ["No data was received for this KPI for the period"] : [];
  return {
    kpi: k.code, kpiVersionId: `${k.code}-V1`, name: k.name, category: k.category, mandatory: k.mandatory ?? true,
    weight: String(k.weight), maxPoints: String(max),
    target: { value: k.target === null ? null : String(k.target), state: k.provisionalTarget ? "PROVISIONAL" : "SET", source: "template", prorated: null, reasons: k.provisionalTarget ? ["The target is provisional until the template is published again"] : [] },
    inputs: {}, result: { value: missing ? null : String(k.actual), state: missing ? "MISSING" : "VALUE", reasons },
    points: points === null ? null : r2(points), unroundedPoints: points === null ? null : r4(points), achievement: ach === null ? null : r4(ach), capped: ach !== null && ach > 1.2 ? r4(ach) : null,
    normalized: normalized === null ? null : r4(normalized), contribution: contribution === null ? null : r4(contribution),
    state: missing ? "MISSING" : k.provisionalTarget ? "PROVISIONAL" : "CALCULATED", included,
    official: { eligible: !missing && !k.provisionalTarget, reasons: missing ? ["No data"] : k.provisionalTarget ? ["The target is provisional"] : [] },
    explanation, steps: [],
  };
}

export async function buildScorecardFixture(opts: { tenant: string; emailDomain?: string; password: string }) {
  const M = await import("../models/dpms/index.js");
  const CM = await import("../models/dpms/calcModels.js");
  const { AdminUser } = await import("../models/AdminUser.js");
  const TN = opts.tenant, domain = opts.emailDomain ?? "local.test";
  const longAgo = new Date("2024-01-01T00:00:00+04:00"), now = new Date();
  const day = (d: string, tz = "+04:00") => new Date(`${d}T00:00:00${tz}`);

  /* Organization */
  const unit = (type: string, name: string, sourceId: string, timeZone = "Asia/Dubai") => M.DpmsOrgUnit.create({ tenant: TN, sourceSystem: type === "GROUP" ? "dpms" : "hrms", sourceId, type, name, code: sourceId.toUpperCase().slice(0, 8), status: "active", firstSeenAt: longAgo, lastSeenAt: now, timeZone });
  const link = (child: { _id: unknown }, parent: { _id: unknown }) => M.DpmsOrgLink.create({ tenant: TN, parent: parent._id, child: child._id, validFrom: longAgo, validTo: null, isOpen: true, primary: true, recordedAt: longAgo });
  const group = await unit("GROUP", "Sample Group (synthetic)", "sg");
  const coA = await unit("COMPANY", "Sample Academy (synthetic)", "sa");
  const coB = await unit("COMPANY", "Sample Bangalore (synthetic)", "sb", "Asia/Kolkata");
  await link(coA, group); await link(coB, group);
  const dept: Record<string, { _id: Id; name: string }> = {};
  for (const n of ["Sales", "Marketing", "Media", "IT", "Customer Service"]) { dept[n] = (await unit("DEPARTMENT", n, `sd-${n.slice(0, 4).toLowerCase()}`)) as never; await link(dept[n], coA); }
  dept.Operations = (await unit("DEPARTMENT", "Operations", "sd-ops", "Asia/Kolkata")) as never; await link(dept.Operations, coB);
  const team = (await unit("TEAM", "Inside Sales", "st-inside")) as unknown as { _id: Id }; await link(team, dept.Sales);
  const desig: Record<string, Id> = {};
  for (const [code, name] of [["SALES_EXEC", "Sales Executive"], ["CS_AGENT", "Customer Service Agent"], ["MKT_EXEC", "Marketing Executive"], ["EDITOR", "Video Editor"], ["IT_SUPPORT", "IT Support Engineer"], ["OPS_EXEC", "Operations Executive"], ["MANAGER", "Team Manager"]]) {
    desig[code] = (await M.DpmsDesignation.create({ tenant: TN, code, name, track: "", status: "active", aliases: [], sourceSystem: "hrms" }))._id as Id;
  }

  /* People */
  type Stint = { co: { _id: unknown }; d: { _id: unknown }; team?: { _id: unknown } | null; desig: Id; manager?: Id | null; from?: Date; to?: Date | null };
  const P: Record<string, { _id: Id; name: string; employeeCode: string; email: string }> = {};
  const person = async (key: string, name: string, code: string, stints: Stint[]) => {
    const e = await M.DpmsEmployee.create({ tenant: TN, sourceSystem: "hrms", sourceId: `sample-${key}`, company: stints[0].co._id, employeeCode: code, name, email: `${key}.sample@${domain}`, employmentStatus: "active", joiningDate: longAgo, coverageFrom: longAgo, firstSeenAt: longAgo, lastSeenAt: now, current: { departmentSourceId: null, designation: "", managerSourceId: null } });
    for (const s of stints) await M.DpmsAssignment.create({ tenant: TN, employee: e._id, company: s.co._id, department: s.d._id, team: s.team?._id ?? null, designation: s.desig, manager: s.manager ?? null, validFrom: s.from ?? longAgo, validTo: s.to ?? null, primary: true, recordedAt: longAgo });
    return (P[key] = e as unknown as { _id: Id; name: string; employeeCode: string; email: string });
  };
  const mgr = await person("sam", "Sam Manager Sample", "SMP-900", [{ co: coA, d: dept.Sales, desig: desig.MANAGER }]);
  const mgrB = await person("priya", "Priya Lead Sample", "SMP-950", [{ co: coB, d: dept.Operations, desig: desig.MANAGER }]);
  await person("alex", "Alex Sample", "SMP-101", [{ co: coA, d: dept.Sales, team, desig: desig.SALES_EXEC, manager: mgr._id }]);
  await person("jordan", "Jordan Sample", "SMP-102", [{ co: coA, d: dept["Customer Service"], desig: desig.CS_AGENT, manager: mgr._id }]);
  await person("riley", "Riley Sample", "SMP-103", [{ co: coA, d: dept.Marketing, desig: desig.MKT_EXEC, manager: mgr._id }]);
  await person("morgan", "Morgan Sample", "SMP-104", [{ co: coA, d: dept.Media, desig: desig.EDITOR, manager: mgr._id }]);
  await person("casey", "Casey Sample", "SMP-105", [{ co: coA, d: dept.IT, desig: desig.IT_SUPPORT, manager: mgr._id }]);
  await person("taylor", "Taylor Sample", "SMP-106", [
    { co: coA, d: dept.Sales, desig: desig.SALES_EXEC, manager: mgr._id, to: day("2026-11-16") },
    { co: coA, d: dept.Marketing, desig: desig.MKT_EXEC, manager: mgr._id, from: day("2026-11-16") },
  ]);
  await person("quinn", "Quinn Sample", "SMP-201", [{ co: coB, d: dept.Operations, desig: desig.OPS_EXEC, manager: mgrB._id }]);

  /* KPI versions: what a scorecard describes (name, description, unit, how it's measured) */
  const KPIS: Record<string, Omit<KpiSpec, "weight" | "target" | "actual">> = {
    CALLS: { code: "SMP_CALLS", name: "Qualified sales calls", category: "Activity", unit: "calls", description: "Calls with prospective students that reached a decision maker." },
    DEALS: { code: "SMP_DEALS", name: "Enrolments closed", category: "Results", unit: "enrolments", description: "New paid enrolments credited to you in the period." },
    REVENUE: { code: "SMP_REVENUE", name: "Collected revenue", category: "Results", unit: "AED", description: "Fees actually collected for your enrolments (not invoiced)." },
    CSAT: { code: "SMP_CSAT", name: "Customer satisfaction", category: "Quality", unit: "%", description: "Share of surveyed customers rating their support 4 or 5 out of 5." },
    CASES: { code: "SMP_CASES", name: "Cases resolved", category: "Activity", unit: "cases", description: "Support cases you closed with a confirmed resolution." },
    RESP: { code: "SMP_RESPONSE", name: "First response time", category: "Quality", unit: "hours", description: "Average hours until a new case gets its first reply.", direction: "LOWER" },
    LEADS: { code: "SMP_LEADS", name: "Marketing qualified leads", category: "Results", unit: "leads", description: "Leads from your campaigns that sales accepted." },
    SPEND: { code: "SMP_SPEND", name: "Campaign spend accuracy", category: "Quality", unit: "%", description: "How close campaign spend came to the approved budget." },
    VIDEOS: { code: "SMP_VIDEOS", name: "Videos delivered", category: "Output", unit: "videos", description: "Finished videos delivered and accepted by the requester." },
    ONTIME: { code: "SMP_ONTIME", name: "On-time delivery", category: "Quality", unit: "%", description: "Share of deliveries made by the agreed date." },
    TICKETS: { code: "SMP_TICKETS", name: "IT tickets closed", category: "Activity", unit: "tickets", description: "Helpdesk tickets closed within the service level." },
    SHIP: { code: "SMP_SHIPMENTS", name: "Shipments processed", category: "Output", unit: "shipments", description: "Shipments processed without rework." },
  };
  for (const k of Object.values(KPIS)) {
    await M.DpmsKpiVersion.collection.insertOne({
      tenant: TN, code: k.code, version: 1, versionId: `${k.code}-V1`, status: "PUBLISHED", open: false, live: true, effectiveFrom: day("2026-01-01"), effectiveTo: null,
      name: k.name, description: k.description, objective: "", category: k.category, owner: "Sample owner", ownerScopeType: "GROUP", ownerScope: group._id,
      unit: k.unit, measurementFrequency: "MONTHLY", assessmentFrequency: "MONTHLY", direction: k.direction ?? "HIGHER",
      aggregation: { method: k.unit === "%" || k.unit === "hours" ? "AVERAGE" : "SUM", weightMetric: null }, formulaText: k.direction === "LOWER" ? "target ÷ actual" : "actual ÷ target",
      demonstration: { is: true, department: "", support: "FIXTURE_ONLY", note: "Synthetic KPI for the Task 08A demonstration" }, createdAt: now, updatedAt: now,
    } as never);
  }
  const K = (name: keyof typeof KPIS, weight: number, target: number | null, actual: number | null, more: Partial<KpiSpec> = {}): KpiSpec => ({ ...KPIS[name], weight, target, actual, ...more });

  /* Runs and results */
  let seq = 0;
  const runs: Record<string, string> = {};
  const mkRun = async (key: string, period: { from: string; to: string; type?: string }, mode: "PERIOD_END" | "LIVE", status: "COMPLETED" | "FAILED" = "COMPLETED") => {
    seq++;
    const runId = `CR-SMP${String(seq).padStart(3, "0")}-${key.toUpperCase().slice(0, 4)}`;
    await CM.DpmsCalcRun.create({
      tenant: TN, runId, runSeq: 900000 + seq, kind: "MANUAL", mode, level: "EMPLOYEE", periodType: period.type ?? "MONTHLY", periodFrom: period.from, periodTo: period.to, periodKey: period.from.slice(0, 7),
      scope: { company: null, department: null, entities: null }, entities: [], scopeCompanies: [coA._id, coB._id], scopeDepartments: [],
      options: { prorateBasis: "CALENDAR_DAYS", timeZone: "Asia/Dubai" }, status, requestHash: `sample-${key}`, dataSeq: 100 + seq, knownAt: day(period.to === "2026-12-31" ? "2026-12-18" : "2026-12-02"),
      orgSnapshotId: `OS-SAMPLE-${seq}`, engineVersion: "calc-1.2.0", progress: { total: 1, done: 1, skipped: 0, failed: status === "FAILED" ? 1 : 0, byState: {}, skippedByReason: {} },
      requestedByEmail: `calc.sample@${domain}`, reason: "Synthetic Task 08A demonstration", queuedAt: day("2026-12-02"), startedAt: day("2026-12-02"), completedAt: status === "COMPLETED" ? new Date(day("2026-12-02").getTime() + 3_600_000 * (8 + seq)) : null, finishedAt: day("2026-12-02"),
    });
    return (runs[key] = runId);
  };

  type Seg = { from: string; to: string; co: { _id: unknown }; d: { _id: unknown }; team?: { _id: unknown } | null; desig: Id; template: string; kpis: KpiSpec[]; reasons?: string[]; blocked?: boolean };
  const result = async (key: string, who: string, runKey: string, mode: "PERIOD_END" | "LIVE", period: { from: string; to: string }, segs: Seg[], o: { state: "CALCULATED" | "PROVISIONAL" | "INCOMPLETE" | "BLOCKED" | "FAILED"; eligible?: boolean; officialReasons?: string[]; reasons?: string[]; limitations?: string[] }) => {
    const e = P[who];
    const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
    const total = days(period.from, period.to);
    const segments = segs.map((s) => {
      const items = s.kpis.map((k) => item(k, s));
      const scored = items.filter((i) => i.included === "SCORED");
      const weightWithData = scored.reduce((a, i) => a + Number(i.weight), 0);
      const planScore = s.blocked || o.state === "INCOMPLETE" ? null : scored.reduce((a, i) => a + Number(i.contribution), 0);
      const share = segs.length > 1 ? days(s.from, s.to) / total : 1;
      return {
        from: s.from, to: s.to, days: days(s.from, s.to), eligibleDays: days(s.from, s.to), share: r4(share), planState: s.blocked ? "BLOCKED" : "RESOLVED",
        org: { company: String(s.co._id), department: String(s.d._id), team: s.team ? String(s.team._id) : null, designation: String(s.desig), designationCode: null, teamDerived: false, hrmsIds: [] },
        policyKey: "DEFAULTS", scored: planScore !== null,
        plans: s.blocked ? [] : [{ templateCode: s.template, templateVersionId: `${s.template}-V1`, ruleVersionId: `RULE-${s.template}-V1`, role: "PRIMARY", allocationPercent: "100", items, score: planScore === null ? null : r4(planScore), weightWithData: String(weightWithData), weightTotal: "100", redistributed: false, state: planScore === null ? "INCOMPLETE" : "SCORED", reasons: [] }],
        score: planScore === null ? null : r4(planScore), reasons: s.reasons ?? [],
      };
    });
    const scoredSegs = segments.filter((s) => s.score !== null);
    const unrounded = o.state === "INCOMPLETE" || o.state === "BLOCKED" || o.state === "FAILED" || !scoredSegs.length ? null : scoredSegs.reduce((a, s) => a + Number(s.score) * Number(s.share), 0);
    const band = unrounded === null ? null : BANDS.find((b) => unrounded >= b.min)!;
    const allItems = segments.flatMap((s) => s.plans.flatMap((p) => p.items));
    const withData = allItems.filter((i) => i.included === "SCORED").reduce((a, i) => a + Number(i.weight), 0) / Math.max(1, segments.length);
    const doc = await CM.DpmsCalcResult.create({
      tenant: TN, runId: runs[runKey], runSeq: (await CM.DpmsCalcRun.findOne({ tenant: TN, runId: runs[runKey] }).lean())!.runSeq, mode,
      entityType: "EMPLOYEE", entity: e._id, entityLabel: e.name, employeeCode: e.employeeCode,
      company: segs[segs.length - 1].co._id, department: segs[segs.length - 1].d._id,
      scopeCompanies: [...new Set(segs.map((s) => String(s.co._id)))].map((x) => new mongoose.Types.ObjectId(x)), scopeDepartments: [...new Set(segs.map((s) => String(s.d._id)))].map((x) => new mongoose.Types.ObjectId(x)),
      periodType: "MONTHLY", periodFrom: period.from, periodTo: period.to, periodKey: period.from.slice(0, 7), state: o.state,
      official: { eligible: !!o.eligible, reasons: o.officialReasons ?? [] },
      score: { unrounded: unrounded === null ? null : r4(unrounded), rounded: unrounded === null ? null : unrounded.toFixed(2), grade: band?.code ?? null, gradeLabel: band?.label ?? null, minScore: 0, maxScore: 100, precision: 2, rounding: "HALF_UP", gradeOn: "UNROUNDED", clamped: null, coverage: o.state === "BLOCKED" ? null : r2(withData) },
      segments, reasons: o.reasons ?? [], limitations: o.limitations ?? [],
      dayCoverage: { periodDays: total, assessableDays: o.state === "BLOCKED" ? 0 : total, scoredDays: o.state === "BLOCKED" || o.state === "INCOMPLETE" ? 0 : total, excluded: o.state === "BLOCKED" ? [{ from: period.from, to: period.to, days: total, reason: "No scorecard plan applies to these days" }] : [] },
      grading: { rule: "POLICY_AT_PERIOD_END", policies: ["DEFAULTS"], approved: false },
      references: { frozenPlanHash: `sample-${key}`, officialPlanSnapshotId: null, orgSnapshotId: `OS-SAMPLE-${key}`, dataSeq: 120, knownAt: mode === "LIVE" ? "2026-12-18T08:00:00.000Z" : "2026-12-02T06:00:00.000Z", kpiVersions: [...new Set(allItems.map((i) => i.kpiVersionId))], templateVersions: [...new Set(segments.flatMap((s) => s.plans.map((p) => p.templateVersionId)))], policies: ["DEFAULTS"], assignmentRules: [], overrides: [], prorateBasis: "CALENDAR_DAYS", timeZone: String((await M.DpmsOrgUnit.findById(segs[0].co._id).lean())!.timeZone ?? "Asia/Dubai") },
      engineVersion: "calc-1.2.0", hash: `sample-${key}-${seq}`, durationMs: 4,
    });
    return String(doc._id);
  };

  const NOV = { from: "2026-11-01", to: "2026-11-30" }, OCT = { from: "2026-10-01", to: "2026-10-31" }, DEC = { from: "2026-12-01", to: "2026-12-31" };
  const salesA = (o: Partial<Seg> = {}): Seg => ({ ...NOV, co: coA, d: dept.Sales, team, desig: desig.SALES_EXEC, template: "SAMPLE_SALES", kpis: [], ...o });
  const notOfficial = ["Organization snapshot has no approved evidence of a verified HRMS sync (DEP-06)", "Official assessment approval isn't available yet (later task)"];
  const R: Record<string, string> = {};

  // High performer: three periods, the newest live; November eligible for review.
  await mkRun("oct", OCT, "PERIOD_END"); await mkRun("nov-old", NOV, "PERIOD_END"); await mkRun("nov", NOV, "PERIOD_END"); await mkRun("nov-failed", NOV, "PERIOD_END"); await mkRun("dec-live", DEC, "LIVE");
  R.alexOct = await result("alex-oct", "alex", "oct", "PERIOD_END", OCT, [salesA({ ...OCT, kpis: [K("CALLS", 30, 200, 182), K("DEALS", 40, 12, 11), K("REVENUE", 30, 60000, 57000)] })], { state: "CALCULATED", officialReasons: notOfficial });
  R.alexNovOld = await result("alex-nov-old", "alex", "nov-old", "PERIOD_END", NOV, [salesA({ kpis: [K("CALLS", 30, 200, 180), K("DEALS", 40, 12, 10), K("REVENUE", 30, 60000, 51000)] })], { state: "CALCULATED", officialReasons: notOfficial });
  R.alexNov = await result("alex-nov", "alex", "nov", "PERIOD_END", NOV, [salesA({ kpis: [K("CALLS", 30, 200, 214), K("DEALS", 40, 12, 13), K("REVENUE", 30, 60000, 45000)] })], { state: "CALCULATED", eligible: true, officialReasons: [], limitations: ["Synthetic demonstration result"] });
  R.alexDec = await result("alex-dec", "alex", "dec-live", "LIVE", DEC, [salesA({ ...DEC, to: "2026-12-18", kpis: [K("CALLS", 30, 116, 104), K("DEALS", 40, 7, 5), K("REVENUE", 30, 34800, 22100)] })], { state: "CALCULATED", officialReasons: ["Live monitoring: the period hasn't ended", ...notOfficial] });
  // A failed recalculation of Alex's November never replaces the result above (Task 07 A3).
  await result("alex-nov-failed", "alex", "nov-failed", "PERIOD_END", NOV, [salesA({ kpis: [] })], { state: "FAILED", reasons: ["Simulated failure"] });
  // Low performer: calculated, monitoring only.
  R.jordan = await result("jordan", "jordan", "nov", "PERIOD_END", NOV, [{ ...NOV, co: coA, d: dept["Customer Service"], desig: desig.CS_AGENT, template: "SAMPLE_CS", kpis: [K("CASES", 40, 300, 171), K("CSAT", 35, 90, 61), K("RESP", 25, 4, 9.5)] }], { state: "CALCULATED", officialReasons: notOfficial });
  // Incomplete: a required KPI has no data.
  R.riley = await result("riley", "riley", "nov", "PERIOD_END", NOV, [{ ...NOV, co: coA, d: dept.Marketing, desig: desig.MKT_EXEC, template: "SAMPLE_MARKETING", kpis: [K("LEADS", 60, 150, null), K("SPEND", 40, 100, 96)] }], { state: "INCOMPLETE", reasons: ["SAMPLE_MARKETING: Marketing qualified leads: no usable data (missing); the policy waits for it rather than redistributing its weight"], officialReasons: ["The calculation is incomplete", ...notOfficial] });
  // Provisional: the target isn't confirmed.
  R.morgan = await result("morgan", "morgan", "nov", "PERIOD_END", NOV, [{ ...NOV, co: coA, d: dept.Media, desig: desig.EDITOR, template: "SAMPLE_MEDIA", kpis: [K("VIDEOS", 60, 20, 18, { provisionalTarget: true }), K("ONTIME", 40, 95, 90)] }], { state: "PROVISIONAL", reasons: ["2026-11-01 to 2026-11-30: the plan is provisional (SAMPLE_MEDIA: Videos delivered: the target awaits the template's next publication)"], officialReasons: ["The calculation is provisional", ...notOfficial] });
  // Blocked: no plan applies.
  R.casey = await result("casey", "casey", "nov", "PERIOD_END", NOV, [{ ...NOV, co: coA, d: dept.IT, desig: desig.IT_SUPPORT, template: "", kpis: [], blocked: true, reasons: ["No scorecard template is assigned to IT Support Engineers in IT: the plan can't be determined"] }], { state: "BLOCKED", reasons: ["No scorecard template is assigned to IT Support Engineers in IT: the plan can't be determined"], officialReasons: ["The calculation is blocked"] });
  // Transfer: Sales until 15 November, Marketing from 16 November.
  R.taylor = await result("taylor", "taylor", "nov", "PERIOD_END", NOV, [
    { from: "2026-11-01", to: "2026-11-15", co: coA, d: dept.Sales, desig: desig.SALES_EXEC, template: "SAMPLE_SALES", kpis: [K("CALLS", 30, 100, 97), K("DEALS", 40, 6, 6), K("REVENUE", 30, 30000, 26000)] },
    { from: "2026-11-16", to: "2026-11-30", co: coA, d: dept.Marketing, desig: desig.MKT_EXEC, template: "SAMPLE_MARKETING", kpis: [K("LEADS", 60, 75, 60), K("SPEND", 40, 100, 99)] },
  ], { state: "CALCULATED", officialReasons: notOfficial });
  // A second company, in another time zone.
  R.quinn = await result("quinn", "quinn", "nov", "PERIOD_END", NOV, [{ ...NOV, co: coB, d: dept.Operations, desig: desig.OPS_EXEC, template: "SAMPLE_OPS", kpis: [K("SHIP", 100, 400, 388)] }], { state: "CALCULATED", officialReasons: notOfficial });

  /* Root users: one per sample person, each linked to their own record, holding only the Employee role (SELF) */
  const role = async (key: string) => (await M.DpmsRole.findOne({ tenant: TN, key }).lean())!;
  const users: Record<string, { id: string; email: string }> = {};
  const mkUser = async (key: string, name: string, rootRole: "member" | "root_admin" = "member") => {
    const u = await AdminUser.create({ name, email: `${key}@${domain}`, password: opts.password, role: rootRole, status: "active" });
    return (users[key] = { id: String(u._id), email: u.email });
  };
  const grantRow = (u: { id: string; email: string }, roleDoc: { _id: unknown; key: string }, scopeType: string, scope: { _id: unknown } | null) =>
    M.DpmsGrant.create({ tenant: TN, principal: u.id, principalEmail: u.email, role: roleDoc._id, roleKey: roleDoc.key, scopeType, scope: scope?._id ?? null, validFrom: longAgo, reason: "Synthetic Task 08A demonstration", grantedByEmail: "fixture" });
  const emp = await role("employee");
  for (const k of ["alex", "jordan", "riley", "morgan", "casey", "taylor", "quinn"]) {
    const u = await mkUser(k, P[k].name);
    await M.DpmsIdentityLink.collection.insertOne({ tenant: TN, adminUser: new mongoose.Types.ObjectId(u.id), employee: P[k]._id, hrmsId: `sample-${k}`, rootEmailAtVerification: u.email, hrmsEmailAtVerification: P[k].email, verifiedBy: null, verifiedByEmail: "fixture", reason: "Synthetic Task 08A demonstration", removedAt: null, removedBy: null, removedByEmail: "", removeReason: "", createdAt: now, updatedAt: now } as never);
    await grantRow(u, emp as never, "SELF", null);
  }
  // Someone with the Employee role but no identity link, and a linked person without the role.
  await grantRow(await mkUser("unlinked", "Unlinked Sample"), emp as never, "SELF", null);
  const nr = await mkUser("norole", "No Role Sample");
  await M.DpmsIdentityLink.collection.insertOne({ tenant: TN, adminUser: new mongoose.Types.ObjectId(nr.id), employee: mgr._id, hrmsId: "sample-sam", rootEmailAtVerification: nr.email, hrmsEmailAtVerification: mgr.email, verifiedBy: null, verifiedByEmail: "fixture", reason: "Synthetic", removedAt: null, removedBy: null, removedByEmail: "", removeReason: "", createdAt: now, updatedAt: now } as never);
  await grantRow(nr, (await role("auditor")) as never, "COMPANY", coA);
  // A Marketing head (department scope), a company administrator for the second company.
  await grantRow(await mkUser("mkthod", "Marketing Head Sample"), (await role("department_hod")) as never, "DEPARTMENT", dept.Marketing);
  await grantRow(await mkUser("bangadmin", "Bangalore Admin Sample"), (await role("company_admin")) as never, "COMPANY", coB);

  return { group, coA, coB, dept, team, people: P, results: R, users, runs };
}
