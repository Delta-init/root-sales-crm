/**
 * Checks DPMS Task 06: scorecard templates (validation, exact weights, workflow, immutability, versions, clones),
 * the assignment engine (precedence, conflicts, exclusions, additional responsibilities, bulk), overrides (approval,
 * layering, overlaps, expiry, self-protection), lifecycle (joiners, transfers, resignations, gaps, provisional
 * history), versioning and reproducibility of frozen plans, permissions and company isolation, concurrency, audit,
 * demonstrations and performance at realistic synthetic volumes. Scratch database only (dpms-scorecard-check.sh).
 * Nothing reaches a real system, and nothing here scores.
 */
import { createServer } from "node:http";
import express from "express";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(e2e|scratch)/.test(uri)) { console.error("Refusing to run: scratch database only. Run ./scripts/dpms-scorecard-check.sh."); process.exit(1); }
const API_PORT = Number(process.env.E2E_API_PORT);
if (!API_PORT || process.env.DPMS_AUTHZ_MODE !== "grants") { console.error("Refusing to run: run ./scripts/dpms-scorecard-check.sh."); process.exit(1); }
const PEOPLE = Number(process.env.DPMSSC_PEOPLE ?? 5000);

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const step = (n: string) => console.log(`\n\x1b[1m${n}\x1b[0m`);
const eq = (label: string, got: unknown, want: unknown) => check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
const status = async (fn: () => Promise<unknown>) => { try { await fn(); return 200; } catch (e) { return (e as { statusCode?: number }).statusCode ?? 500; } };
const errOf = async (fn: () => Promise<unknown>) => { try { await fn(); return { status: 200, message: "", problems: [] as string[] }; } catch (e) { const x = e as { statusCode?: number; message: string; problems?: ({ message: string } | string)[] }; return { status: x.statusCode ?? 500, message: x.message, problems: (x.problems ?? []).map((p) => (typeof p === "string" ? p : p.message)) }; } };
const timings: Record<string, number> = {};
const timed = async <T,>(key: string, fn: () => Promise<T>) => { const t = Date.now(); const r = await fn(); timings[key] = Date.now() - t; return r; };

await mongoose.connect(uri);
await mongoose.connection.dropDatabase();
const M = await import("../models/dpms/index.js");
const { AdminUser } = await import("../models/AdminUser.js");
const authz = await import("../services/dpms/authz/admin.js");
const E = await import("../services/dpms/authz/engine.js");
const R = await import("../services/dpms/data/registry.js");
const K = await import("../services/dpms/kpi/service.js");
const AP = await import("../services/dpms/approvals.js");
const PS = await import("../services/dpms/policy/service.js");
const { DEFAULT_POLICY } = await import("../services/dpms/policy/defaults.js");
const T = await import("../services/dpms/scorecard/templates.js");
const AS = await import("../services/dpms/scorecard/assignments.js");
const OV = await import("../services/dpms/scorecard/overrides.js");
const RS = await import("../services/dpms/scorecard/resolve.js");
const PL = await import("../services/dpms/scorecard/plans.js");
const DM = await import("../services/dpms/scorecard/demonstrations.js");
const { signAccessToken } = await import("../utils/jwt.js");
const { default: dpmsRoutes } = await import("../routes/dpmsRoutes.js");
const { errorHandler } = await import("../middleware/errorHandler.js");
for (const m of M.DPMS_MODELS) await (m as unknown as mongoose.Model<unknown>).syncIndexes();
await authz.seedRoleTemplates();
await R.ensureDataDefaults();
const TN = process.env.DPMS_TENANT ?? "e2e";
const longAgo = new Date("2024-01-01T00:00:00+04:00"), now = new Date();
const day = (d: string) => new Date(`${d}T00:00:00+04:00`);

/* ── Organization ─────────────────────────────────────────────────────────── */
const unit = (type: string, name: string, sourceId: string, sourceSystem = type === "GROUP" ? "dpms" : "hrms") => M.DpmsOrgUnit.create({ tenant: TN, sourceSystem, sourceId, type, name, code: name.slice(0, 3).toUpperCase(), status: "active", firstSeenAt: longAgo, lastSeenAt: now, timeZone: "Asia/Dubai" });
const link = (child: { _id: unknown }, parent: { _id: unknown }) => M.DpmsOrgLink.create({ tenant: TN, parent: parent._id, child: child._id, validFrom: longAgo, validTo: null, isOpen: true, primary: true, recordedAt: longAgo });
const group = await unit("GROUP", "Group", "g");
const coA = await unit("COMPANY", "Academy", "a"), coB = await unit("COMPANY", "Bangalore", "b");
const salesA = await unit("DEPARTMENT", "Sales", "sa"), inside = await unit("SUBDEPARTMENT", "Inside sales", "si"), mktA = await unit("DEPARTMENT", "Marketing", "ma"), opsB = await unit("DEPARTMENT", "Operations", "ob");
const teamP = await unit("TEAM", "Closers", "tp"), teamD = await unit("TEAM", "Derived", "sa:derived", "hrms-team");
for (const [c, p] of [[coA, group], [coB, group], [salesA, coA], [inside, salesA], [mktA, coA], [opsB, coB], [teamP, salesA], [teamD, salesA]] as const) await link(c, p);
const desig = async (code: string) => M.DpmsDesignation.create({ tenant: TN, code, name: code, track: "", status: "active", aliases: [], sourceSystem: "hrms" });
const EXEC = await desig("EXECUTIVE"), LEAD = await desig("TEAM_LEAD");

/* ── People ───────────────────────────────────────────────────────────────── */
type Org = { co: { _id: unknown }; dept: { _id: unknown } | null; desig?: { _id: unknown } | null; team?: { _id: unknown } | null; from?: Date; to?: Date | null; primary?: boolean; recordedAt?: Date };
const person = async (key: string, orgs: Org[], more: Record<string, unknown> = {}) => {
  const e = await M.DpmsEmployee.create({ tenant: TN, sourceSystem: "hrms", sourceId: key, company: orgs[0].co._id, employeeCode: key.toUpperCase(), name: key, email: `${key}@e2e-test.com`, employmentStatus: "active", joiningDate: longAgo, coverageFrom: longAgo, firstSeenAt: longAgo, lastSeenAt: now, ...more });
  for (const o of orgs) await M.DpmsAssignment.create({ tenant: TN, employee: e._id, company: o.co._id, department: o.dept?._id ?? null, team: o.team?._id ?? null, designation: o.desig?._id ?? null, validFrom: o.from ?? longAgo, validTo: o.to ?? null, primary: o.primary ?? true, recordedAt: o.recordedAt ?? longAgo });
  return e;
};
const e1 = await person("e1", [{ co: coA, dept: salesA, desig: EXEC }]);
const e2 = await person("e2", [{ co: coA, dept: inside, desig: EXEC }]);
const e3 = await person("e3", [{ co: coA, dept: salesA, desig: LEAD }]);
const e4 = await person("e4", [{ co: coA, dept: salesA, desig: EXEC, team: teamP }]);
const e5 = await person("e5", [{ co: coA, dept: salesA, desig: EXEC, team: teamD }]);
const eB = await person("eb", [{ co: coB, dept: opsB, desig: EXEC }]);
const eMkt = await person("emkt", [{ co: coA, dept: mktA, desig: EXEC }]);

/* ── Access ───────────────────────────────────────────────────────────────── */
const users: Record<string, { id: string; email: string; token: string }> = {};
const mk = async (key: string) => { const u = await AdminUser.create({ name: key, email: `${key}@root-test.com`, password: "e2e-only-not-a-password-1", role: "member", status: "active" }); users[key] = { id: String(u._id), email: u.email, token: signAccessToken({ adminId: String(u._id), email: u.email, role: "member" } as never) }; return users[key]; };
const role = async (key: string) => (await M.DpmsRole.findOne({ tenant: TN, key }).lean())!;
const sec = await mk("sec");
await M.DpmsGrant.create({ tenant: TN, principal: sec.id, principalEmail: sec.email, role: (await role("dpms_super_admin"))._id, roleKey: "dpms_super_admin", scopeType: "GROUP", scope: group._id, validFrom: longAgo, reason: "Bootstrap", grantedByEmail: "bootstrap" });
await authz.setAuthzMode("grants", "the check", "Switching on for the scorecard check");
const accOf = async (u: { id: string; email: string }) => E.accessFor({ adminId: u.id, email: u.email, role: "member" }, "grants");
const grant = async (to: { id: string }, roleKey: string, scopeType: string, scope: { _id: unknown } | null) => authz.createGrant(await accOf(sec), { principal: to.id, role: String((await role(roleKey))._id), scopeType, scope: scope ? String(scope._id) : undefined, reason: "Granted for the check" } as never);
const author = await mk("author"); await grant(author, "kpi_admin", "GROUP", group);
const author2 = await mk("author2"); await grant(author2, "kpi_admin", "GROUP", group);
const pub = await mk("pub"); await grant(pub, "group_management", "GROUP", group);
const pub2 = await mk("pub2"); await grant(pub2, "group_management", "GROUP", group);
const revRole = (await authz.createRole(await accOf(sec), { name: "Template reviewer", permissions: ["template.view", "template.review", "kpi.view", "kpi.review", "approval.view", "approval.verify"], scopes: ["GROUP"] })) as { key: string };
const rev1 = await mk("rev1"); await grant(rev1, revRole.key, "GROUP", group);
const rev2 = await mk("rev2"); await grant(rev2, revRole.key, "GROUP", group);
const hrA = await mk("hra"); await grant(hrA, "company_admin", "COMPANY", coA);
const hrA2 = await mk("hra2"); await grant(hrA2, "company_admin", "COMPANY", coA);
const hrB = await mk("hrb"); await grant(hrB, "company_admin", "COMPANY", coB);
const hod = await mk("hod"); await grant(hod, "department_hod", "DEPARTMENT", salesA);
const authorB = await mk("authorb"); await grant(authorB, "kpi_admin", "COMPANY", coB);
const self = await mk("self"), emp1 = await mk("emp1");
const nobody = await mk("nobody");
// self is e1 and emp1 is e2, by verified identity links.
for (const [u, e] of [[self, e1], [emp1, e2]] as const) await M.DpmsIdentityLink.collection.insertOne({ tenant: TN, adminUser: new mongoose.Types.ObjectId(u.id), employee: e._id, hrmsId: e.sourceId, rootEmailAtVerification: u.email, hrmsEmailAtVerification: e.email, verifiedBy: null, verifiedByEmail: sec.email, reason: "For the check", removedAt: null, removedBy: null, removedByEmail: "", removeReason: "", createdAt: now, updatedAt: now });
await grant(self, "company_admin", "COMPANY", coA);
await grant(emp1, "employee", "SELF", null);
const who = { sec, a: author, a2: author2, p: pub, p2: pub2, r1: rev1, r2: rev2, hrA, hrA2, hrB, hod, aB: authorB, self, emp1, none: nobody };
type Acc = Awaited<ReturnType<typeof accOf>>;
const acc = {} as Record<keyof typeof who, Acc>;
// Access is built per request in production and caches the organization it saw; rebuild it after adding people.
const fresh = async () => { for (const [k, u] of Object.entries(who)) acc[k as keyof typeof who] = await accOf(u); };
await fresh();

/* ── KPIs (published through Task 05) ─────────────────────────────────────── */
const metric = async (code: string) => { const m = await R.createMetricDraft(acc.sec, { code, name: code, sourceField: code.toLowerCase(), levels: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"], dataType: "INTEGER", unit: "count", aggregation: "SUM", attribution: "EMPLOYEE", sourceSystem: "SC_FIX", validation: { maxDecimals: 0 } }) as unknown as { _id: string }; await R.publishMetric(acc.sec, String(m._id), { effectiveFrom: "2026-01-01", reason: "For the check" }); };
for (const c of ["CALLS", "DEALS", "MEETINGS", "TICKETS"]) await metric(c);
const kdef = (code: string, metricCode: string, more: Record<string, unknown> = {}) => ({ code, name: code, category: "Sales", owner: "Head of Sales", levels: ["EMPLOYEE", "DEPARTMENT", "COMPANY"], unit: "count", formula: { type: "metric", metric: metricCode, agg: "SUM" }, direction: "HIGHER", target: { type: "FIXED", value: "100" }, scoring: { method: "PROPORTIONAL", maxPoints: "10", minPoints: "0" }, ...more });
const publishKpi = async (d: Record<string, unknown>, from: string, hist?: string) => {
  const k = await K.createKpi(acc.a, d);
  await K.submitForReview(acc.a, String(k.kpi._id), "Ready");
  await K.review(acc.r1, String(k.kpi._id), { decision: "approve", note: "Independent review done" });
  return K.publish(acc.p, String(k.kpi._id), { effectiveFrom: from, reason: "Published for the check", approvalRef: "MGMT-KPI-1", historicalApprovalId: hist });
};
await publishKpi(kdef("K_CALLS", "CALLS"), "2027-01-01");
await publishKpi(kdef("K_DEALS", "DEALS", { target: { type: "FIXED", value: "10" } }), "2027-01-01");
await publishKpi(kdef("K_MEET", "MEETINGS", { target: { type: "FIXED", value: "20" } }), "2027-01-01");
await publishKpi(kdef("K_TICKETS", "TICKETS", { direction: "LOWER", target: { type: "MAX_THRESHOLD", value: "5" }, scoring: { method: "PASS_FAIL", maxPoints: "10" } }), "2027-01-01");
await publishKpi(kdef("K_CO", "DEALS", { levels: ["COMPANY"] }), "2027-01-01");
const draftKpi = await K.createKpi(acc.a, kdef("K_DRAFT", "CALLS"));
await K.seedDemonstrations(acc.a);
// A KPI in force in the past, published with a verified historical-change approval (Task 05 A2).
const hK = await AP.recordApproval(acc.p2, { kind: "HISTORICAL_CHANGE", subjectType: "kpi", subjectCode: "K_OLD", earliestDay: "2026-06-01", decisionRef: "MGMT-OLD-1", description: "Old KPI recorded for the check" }) as { _id: unknown };
await AP.verifyApproval(acc.r1, String(hK._id), { decision: "verify", note: "Checked against the decision" });
await publishKpi(kdef("K_OLD", "CALLS"), "2026-06-01", String(hK._id));

/* ── API ──────────────────────────────────────────────────────────────────── */
const app = express(); app.use(express.json({ limit: "5mb" })); app.use("/api/v1/dpms", dpmsRoutes); app.use(errorHandler);
const api = createServer(app); await new Promise<void>((r) => api.listen(API_PORT, "127.0.0.1", r));
const call = async (who: string, method: string, path: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/dpms${path}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${users[who].token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ }
  return { status: res.status, body: j as { data?: unknown; problems?: { message: string }[] } | null };
};

/* ── Helpers ──────────────────────────────────────────────────────────────── */
const cat = (key: string, weight: string) => ({ key, name: key, weight });
const it = (kpi: string, category: string, weight: string, more: Record<string, unknown> = {}) => ({ kpi, category, weight, maxPoints: weight, mandatory: true, ...more });
const tpl = (code: string, more: Record<string, unknown> = {}) => ({
  code, name: code, level: "EMPLOYEE", frequency: "MONTHLY",
  categories: [cat("RESULTS", "70"), cat("ACTIVITY", "30")],
  items: [it("K_DEALS", "RESULTS", "70"), it("K_CALLS", "ACTIVITY", "20"), it("K_MEET", "ACTIVITY", "10", { mandatory: false })],
  ...more,
});
type TplResult = Awaited<ReturnType<typeof T.createTemplate>>;
const msgs = (r: { problems: { message: string }[] }) => r.problems.map((p) => p.message).join(" | ");
const ACK = "Data sources aren't connected in the check";
const publishTpl = async (d: Record<string, unknown>, from: string, opts: { by?: typeof acc.p; hist?: string; ack?: string; reviewers?: (typeof acc.r1)[] } = {}) => {
  const t = await T.createTemplate(acc.a, d);
  await T.submitTemplate(acc.a, String(t.template._id), "Ready");
  for (const r of opts.reviewers ?? [acc.r1]) await T.reviewTemplate(r, String(t.template._id), { decision: "approve", note: "Weights and targets checked" });
  return T.publishTemplate(opts.by ?? acc.p, String(t.template._id), { effectiveFrom: from, reason: "Published for the check", approvalRef: "MGMT-TPL-1", readinessAck: opts.ack ?? ACK, historicalApprovalId: opts.hist });
};
const JAN = { from: "2027-01-01", to: "2027-01-31" }, FEB = { from: "2027-02-01", to: "2027-02-28" }, MAR = { from: "2027-03-01", to: "2027-03-31" };
const planOf = async (e: { _id: unknown }, period = JAN, knownAt?: Date) => {
  const ctx = await new RS.PlanContext(period, { knownAt }).load([String(e._id)]);
  return RS.resolveEmployee(ctx, (await M.DpmsEmployee.findById(e._id).lean())!);
};
const tplOf = (p: { segments: { plans: { templateCode: string }[] }[] }) => [...new Set(p.segments.flatMap((s) => s.plans.map((x) => x.templateCode)))].join(",");
const assign = (a: typeof acc.sec, templateCode: string, targetType: string, target: { _id: unknown } | null, more: Record<string, unknown> = {}) =>
  AS.createAssignment(a, { templateCode, targetType, target: target ? String(target._id) : null, validFrom: "2027-01-01", reason: "Assigned for the check", ...more });

/* ══════════════════════════════════════════════════════════════════════════ */

step("1. Template registry and validation (exact weights, KPIs, levels, targets)");
const good = await T.createTemplate(acc.a, tpl("TPL_SALES"));
eq("a valid draft: no problems; version 1; a draft", [good.template.versionId, good.template.status, good.problems.length], ["TPL_SALES-V1", "draft", 0]);
check("a draft built on KPIs that start later says so", good.warnings.some((w) => /starts on 2027-01-01/.test(w.message)));
check("data readiness is reported: no complete collection of CALLS yet", good.warnings.some((w) => /CALLS: no complete collection/.test(w.message)));
const bad = async (more: Record<string, unknown>) => msgs(await T.createTemplate(acc.a, tpl(`TPL_BAD_${Math.random().toString(36).slice(2, 8).toUpperCase()}`, more)));
check("category weights must add up to the policy's 100", /add up to 90; the policy requires 100/.test(await bad({ categories: [cat("RESULTS", "60"), cat("ACTIVITY", "30")], items: [it("K_DEALS", "RESULTS", "60"), it("K_CALLS", "ACTIVITY", "20"), it("K_MEET", "ACTIVITY", "10")] })));
check("a category's KPIs must add up to its weight", /KPIs in category ACTIVITY add up to 25; the category's weight is 30/.test(await bad({ items: [it("K_DEALS", "RESULTS", "70"), it("K_CALLS", "ACTIVITY", "15"), it("K_MEET", "ACTIVITY", "10")] })));
check("the policy's tolerance is honoured exactly: 99.99 passes, 99.98 doesn't (tolerance 0.01)", !/policy requires/.test(await bad({ categories: [cat("RESULTS", "69.99"), cat("ACTIVITY", "30")], items: [it("K_DEALS", "RESULTS", "69.99"), it("K_CALLS", "ACTIVITY", "20"), it("K_MEET", "ACTIVITY", "10")] })) && /add up to 99.98/.test(await bad({ categories: [cat("RESULTS", "69.98"), cat("ACTIVITY", "30")], items: [it("K_DEALS", "RESULTS", "69.98"), it("K_CALLS", "ACTIVITY", "20"), it("K_MEET", "ACTIVITY", "10")] })));
check("weights are exact decimals: 33.3333 + 33.3333 + 33.3334 = 100", (await bad({ categories: [cat("A", "33.3333"), cat("B", "33.3333"), cat("C", "33.3334")], items: [it("K_DEALS", "A", "33.3333"), it("K_CALLS", "B", "33.3333"), it("K_MEET", "C", "33.3334")] })) === "");
check("…and never floats: 0.1 + 0.2 style sums are exact (10.1 + 19.9 + 70)", (await bad({ categories: [cat("A", "10.1"), cat("B", "19.9"), cat("C", "70")], items: [it("K_DEALS", "A", "10.1"), it("K_CALLS", "B", "19.9"), it("K_MEET", "C", "70")] })) === "");
check("more than 4 decimal places is refused", /at most 4 decimal places/.test(await bad({ categories: [cat("RESULTS", "69.99999"), cat("ACTIVITY", "30.00001")] })));
check("negative weights are refused", /0 or more/.test(await bad({ categories: [cat("RESULTS", "-10"), cat("ACTIVITY", "110")] })));
check("a KPI can't appear twice", /K_DEALS appears twice/.test(await bad({ items: [it("K_DEALS", "RESULTS", "35"), it("K_DEALS", "RESULTS", "35"), it("K_CALLS", "ACTIVITY", "30")] })));
check("an unknown KPI is refused", /KPI K_NOPE doesn't exist/.test(await bad({ items: [it("K_NOPE", "RESULTS", "70"), it("K_CALLS", "ACTIVITY", "30")] })));
check("an unpublished KPI is refused", /No published version of KPI K_DRAFT/.test(await bad({ items: [it("K_DRAFT", "RESULTS", "70"), it("K_CALLS", "ACTIVITY", "30")] })));
check("a demonstration KPI is refused, as the dependency it is", /DEMO_SALES_CONVERSION is a demonstration KPI/.test(await bad({ items: [it("DEMO_SALES_CONVERSION", "RESULTS", "70"), it("K_CALLS", "ACTIVITY", "30")] })));
check("a KPI not assessed at the template's level is refused", /K_CO isn't assessed at employee level/.test(await bad({ items: [it("K_CO", "RESULTS", "70"), it("K_CALLS", "ACTIVITY", "30")] })));
check("an invalid target is refused (a minimum for a lower-is-better KPI)", /target/.test(await bad({ items: [it("K_DEALS", "RESULTS", "70"), it("K_CALLS", "ACTIVITY", "20"), it("K_TICKETS", "ACTIVITY", "10", { target: { type: "MIN_THRESHOLD", value: "3" } })] })));
check("a zero target the KPI's scoring can't read is refused (proportional needs an achievement)", /zero target has no achievement/.test(await bad({ items: [it("K_DEALS", "RESULTS", "70", { target: { type: "FIXED", value: "0" } }), it("K_CALLS", "ACTIVITY", "20"), it("K_MEET", "ACTIVITY", "10")] })));
check("a mandatory KPI can't weigh 0", /mandatory: its weight can't be 0/.test(await bad({ categories: [cat("RESULTS", "70"), cat("ACTIVITY", "30")], items: [it("K_DEALS", "RESULTS", "70"), it("K_CALLS", "ACTIVITY", "30"), it("K_MEET", "ACTIVITY", "0")] })));
check("at least one KPI must be mandatory", /At least one KPI must be mandatory/.test(await bad({ items: [it("K_DEALS", "RESULTS", "70", { mandatory: false }), it("K_CALLS", "ACTIVITY", "30", { mandatory: false })] })));
check("a KPI in a category that doesn't exist is refused", /category NOPE, which doesn't exist/.test(await bad({ items: [it("K_DEALS", "NOPE", "70"), it("K_CALLS", "ACTIVITY", "30")] })));
check("cadres are refused until a cadre master exists (DEP-04)", /DEP-04/.test(await bad({ cadres: ["C1"] })));
check("designations must be in the HRMS master", /NOPE isn't in the HRMS designation master/.test(await bad({ designations: ["NOPE"] })));
check("total points must match the KPIs' maximum points", /add up to 100, not 90/.test(await bad({ totalPoints: "90" })));
const incomplete = await T.createTemplate(acc.a, { code: "TPL_EMPTY", name: "Half done", level: "EMPLOYEE", categories: [], items: [] });
eq("an incomplete draft is saved, its problems visible", [incomplete.template.status, incomplete.problems.some((p) => /Add at least one KPI/.test(p.message))], ["draft", true]);
check("the template code is permanent and unique", (await status(() => T.createTemplate(acc.a, tpl("TPL_SALES")))) === 409 && (await status(() => T.createTemplate(acc.a, tpl("bad code")))) === 422);
check("templates aren't hardcoded per department: the registry holds only what was created", (await M.DpmsTemplateVersion.countDocuments({ tenant: TN, "demonstration.is": false })) === (await M.DpmsTemplateVersion.countDocuments({ tenant: TN })));

step("2. Workflow, separation of duties, publication and immutability");
eq("a draft with problems can't be submitted", (await errOf(() => T.submitTemplate(acc.a, String(incomplete.template._id), "Try"))).status, 422);
await T.submitTemplate(acc.a, String(good.template._id), "Ready");
eq("its author can't review it", await status(() => T.reviewTemplate(acc.a2, String(good.template._id), { decision: "approve", note: "Looks good to me" })).then(async (s) => s === 403 ? 403 : s).then(async () => status(() => T.reviewTemplate(acc.a, String(good.template._id), { decision: "approve", note: "Looks good to me" }))), 403);
const two = await T.createTemplate(acc.a, tpl("TPL_TWO", { review: { approvalsRequired: 2, assignmentApproval: false } }));
await T.submitTemplate(acc.a, String(two.template._id), "Ready");
eq("two reviewers required: one approval keeps it in review", (await T.reviewTemplate(acc.r1, String(two.template._id), { decision: "approve", note: "First review done" })).status, "in_review");
eq("the same reviewer can't approve twice", await status(() => T.reviewTemplate(acc.r1, String(two.template._id), { decision: "approve", note: "Second time lucky" })), 409);
eq("a second, different reviewer approves it", (await T.reviewTemplate(acc.r2, String(two.template._id), { decision: "approve", note: "Second review done" })).status, "approved");
await T.reviewTemplate(acc.r1, String(good.template._id), { decision: "approve", note: "Weights and targets checked" });
eq("its author can't publish it", await status(() => T.publishTemplate(acc.a, String(good.template._id), { effectiveFrom: "2027-01-01", reason: "Publishing my own", approvalRef: "MGMT-1", readinessAck: ACK })), 403);
eq("publication needs a management approval reference", await status(() => T.publishTemplate(acc.p, String(good.template._id), { effectiveFrom: "2027-01-01", reason: "Published for the check", approvalRef: "", readinessAck: ACK })), 422);
const unready = await errOf(() => T.publishTemplate(acc.p, String(good.template._id), { effectiveFrom: "2027-01-01", reason: "Published for the check", approvalRef: "MGMT-TPL-1" }));
check("unready data needs a recorded acknowledgement to publish", unready.status === 422 && /isn't ready yet/.test(unready.message));
check("KPIs not in force on the template's first day refuse publication", (await errOf(() => T.publishTemplate(acc.p, String(good.template._id), { effectiveFrom: "2026-12-25", reason: "Published for the check", approvalRef: "MGMT-TPL-1", readinessAck: ACK }))).problems.some((m) => /No published version of KPI K_DEALS is in force on 2026-12-25/.test(m)));
const sales1 = await T.publishTemplate(acc.p, String(good.template._id), { effectiveFrom: "2027-01-01", reason: "Published for the check", approvalRef: "MGMT-TPL-1", readinessAck: ACK });
eq("published, pinned to the exact KPI versions and policy of its first day", [sales1.status, sales1.live, sales1.kpiPins.map((p) => p.versionId), sales1.policyKey, sales1.readinessAck], ["published", true, ["K_DEALS-V1", "K_CALLS-V1", "K_MEET-V1"], "DEFAULTS", ACK]);
eq("a published template can't be edited, through the service or the database", [await status(() => T.updateTemplate(acc.a, String(sales1._id), { name: "Renamed", expectedRevision: sales1.revision })), await status(() => M.DpmsTemplateVersion.updateOne({ _id: sales1._id }, { $set: { name: "Renamed" } }).exec()), await status(() => M.DpmsTemplateVersion.deleteOne({ _id: sales1._id }).exec())], [409, 409, 409]);
const v2 = await T.cloneTemplate(acc.a2, String(sales1._id), {});
eq("a new version is a new draft cloned from it", [v2.template.versionId, v2.template.status, v2.template.clonedFrom?.versionId], ["TPL_SALES-V2", "draft", "TPL_SALES-V1"]);
await T.updateTemplate(acc.a2, String(v2.template._id), { categories: [cat("RESULTS", "60"), cat("ACTIVITY", "40")], items: [it("K_DEALS", "RESULTS", "60"), it("K_CALLS", "ACTIVITY", "30"), it("K_MEET", "ACTIVITY", "10", { mandatory: false })], expectedRevision: v2.template.revision });
eq("an edit on a stale revision is refused", await status(() => T.updateTemplate(acc.a2, String(v2.template._id), { name: "Stale", expectedRevision: v2.template.revision })), 409);
await T.submitTemplate(acc.a2, String(v2.template._id), "Ready");
await T.reviewTemplate(acc.r1, String(v2.template._id), { decision: "approve", note: "New weights checked" });
eq("versions can't overlap: V2 can't start on or before V1", await status(() => T.publishTemplate(acc.p, String(v2.template._id), { effectiveFrom: "2027-01-01", reason: "Published for the check", approvalRef: "MGMT-TPL-2", readinessAck: ACK })), 409);
const sales2 = await T.publishTemplate(acc.p, String(v2.template._id), { effectiveFrom: "2027-02-01", reason: "New weights from February", approvalRef: "MGMT-TPL-2", readinessAck: ACK });
const sales1now = (await M.DpmsTemplateVersion.findById(sales1._id).lean())!;
eq("V2 from February closes V1 at the end of January; V1 is unchanged otherwise", [sales2.live, sales1now.live, sales1now.effectiveTo?.toISOString(), sales1now.categories[0].weight], [true, false, day("2027-02-01").toISOString(), "70"]);
const cmp = await T.compareTemplates(acc.p, String(sales1._id), String(sales2._id));
check("version comparison shows every changed weight", ["categories", "items.K_DEALS.weight", "items.K_CALLS.weight"].every((f) => cmp.changes.some((c) => c.field === f)));
const clone = await T.cloneTemplate(acc.a, String(sales1._id), { code: "TPL_SALES_COPY", name: "Sales copy" });
eq("cloning into a new template keeps where it came from", [clone.template.versionId, clone.template.clonedFrom?.versionId, clone.template.status], ["TPL_SALES_COPY-V1", "TPL_SALES-V1", "draft"]);
eq("the old version stays in history with its own audit trail", [(await T.getTemplate(acc.p, String(sales1._id))).versions.length, (await T.templateAudit(acc.p, String(sales1._id), { pageSize: 200 })).items.map((x) => x.action).filter((x) => x.startsWith("template.")).sort().slice(0, 3)], [2, ["template.approved", "template.approved", "template.drafted"]]);
// Backdating a template needs a verified historical-change approval.
const old = await T.createTemplate(acc.a, tpl("TPL_OLD", { items: [it("K_OLD", "RESULTS", "70"), it("K_CALLS", "ACTIVITY", "30")], categories: [cat("RESULTS", "70"), cat("ACTIVITY", "30")] }));
await T.submitTemplate(acc.a, String(old.template._id), "Ready");
await T.reviewTemplate(acc.r1, String(old.template._id), { decision: "approve", note: "Checked the old template" });
const oldOnly = await T.createTemplate(acc.a2, tpl("TPL_PAST", { items: [it("K_OLD", "RESULTS", "100")], categories: [cat("RESULTS", "100")] }));
await T.submitTemplate(acc.a2, String(oldOnly.template._id), "Ready");
await T.reviewTemplate(acc.r1, String(oldOnly.template._id), { decision: "approve", note: "Checked the past template" });
eq("a past start without a verified approval is refused", await status(() => T.publishTemplate(acc.p, String(oldOnly.template._id), { effectiveFrom: "2026-07-01", reason: "Backdated for the check", approvalRef: "MGMT-OLD-2", readinessAck: ACK })), 403);
const hT = await AP.recordApproval(acc.p2, { kind: "HISTORICAL_CHANGE", subjectType: "template", subjectCode: "TPL_PAST", earliestDay: "2026-07-01", decisionRef: "MGMT-OLD-2", description: "Backdated template for the check" }) as { _id: unknown };
await AP.verifyApproval(acc.r2, String(hT._id), { decision: "verify", note: "Checked against the decision" });
const past = await T.publishTemplate(acc.p, String(oldOnly.template._id), { effectiveFrom: "2026-07-01", reason: "Backdated for the check", approvalRef: "MGMT-OLD-2", readinessAck: ACK, historicalApprovalId: String(hT._id) });
eq("with a verified, independent approval it is published, and the approval is used", [past.status, past.historicalApprovalId.startsWith("CA-"), (await M.DpmsChangeApproval.findById(hT._id).lean())!.status], ["published", true, "USED"]);
const demoPub = await M.DpmsTemplateVersion.collection.insertOne({ tenant: TN, code: "DEMO_FAKE", version: 1, versionId: "DEMO_FAKE-V1", status: "approved", open: true, live: false, name: "x", level: "EMPLOYEE", categories: [], items: [], demonstration: { is: true }, editors: [], reviews: [], createdByEmail: "x", revision: 1 } as never);
eq("a demonstration template is never published", await status(() => T.publishTemplate(acc.p, String(demoPub.insertedId), { effectiveFrom: "2027-01-01", reason: "Trying a demo", approvalRef: "MGMT-DEMO", readinessAck: ACK })), 409);

step("3. Assignment engine: precedence, conflicts, exclusions, scope");
const tA = await publishTpl(tpl("TPL_CO_A"), "2027-01-01");
const tDept = await publishTpl(tpl("TPL_DEPT"), "2027-01-01");
const tInside = await publishTpl(tpl("TPL_INSIDE"), "2027-01-01");
const tDesig = await publishTpl(tpl("TPL_DESIG"), "2027-01-01");
const tEmp = await publishTpl(tpl("TPL_EMP"), "2027-01-01");
const tTeam = await publishTpl(tpl("TPL_TEAM"), "2027-01-01");
const tGroup = await publishTpl(tpl("TPL_GROUP"), "2027-01-01");
const tLeads = await publishTpl(tpl("TPL_LEADS", { designations: ["TEAM_LEAD"] }), "2027-01-01");
const tCoOwned = await publishTpl(tpl("TPL_A_OWNED", { ownerScopeType: "COMPANY", ownerScope: String(coA._id) }), "2027-01-01");
check("templates published for the assignment checks", [tA, tDept, tInside, tDesig, tEmp, tTeam, tGroup, tLeads, tCoOwned].every((x) => x.status === "published"));
eq("before any rule, everyone is unassigned", (await planOf(e1)).state, "UNASSIGNED");
await assign(acc.hrA, "TPL_CO_A", "COMPANY", coA);
eq("a company rule reaches everyone in the company", [tplOf(await planOf(e1)), tplOf(await planOf(e2)), tplOf(await planOf(eMkt)), (await planOf(eB)).state], ["TPL_CO_A", "TPL_CO_A", "TPL_CO_A", "UNASSIGNED"]);
await assign(acc.hrA, "TPL_DEPT", "DEPARTMENT", salesA);
await assign(acc.hrA, "TPL_INSIDE", "DEPARTMENT", inside);
const p1 = await planOf(e1), p2 = await planOf(e2);
eq("a department rule beats the company's; the deepest department wins (sub-department over department)", [tplOf(p1), tplOf(p2), tplOf(await planOf(eMkt))], ["TPL_DEPT", "TPL_INSIDE", "TPL_CO_A"]);
check("rules lower in precedence are reported as shadowed, never silently dropped", p2.segments[0].shadowed.map((s) => s.templateCode).sort().join() === "TPL_CO_A,TPL_DEPT");
await assign(acc.hrA, "TPL_DESIG", "DESIGNATION", EXEC, { company: String(coA._id) });
eq("a designation rule beats departments", [tplOf(await planOf(e1)), tplOf(await planOf(e2)), tplOf(await planOf(e3))], ["TPL_DESIG", "TPL_DESIG", "TPL_DEPT"]);
await assign(acc.hrA, "TPL_TEAM", "TEAM", teamP);
eq("a permanent team's rule beats designations", [tplOf(await planOf(e4)), tplOf(await planOf(e1))], ["TPL_TEAM", "TPL_DESIG"]);
eq("a derived team can't carry a rule (DEP-02); its people fall to the next level", [await status(() => assign(acc.hrA, "TPL_TEAM", "TEAM", teamD)), tplOf(await planOf(e5))], [409, "TPL_DESIG"]);
check("…and the plan says the team is derived", (await planOf(e5)).segments[0].reasons.some((r) => /derived from HRMS names \(DEP-02\)/.test(r)));
await assign(acc.hrA, "TPL_EMP", "EMPLOYEE", e1);
eq("an employee's own rule beats everything", tplOf(await planOf(e1)), "TPL_EMP");
eq("cadre rules are refused until a cadre master exists (DEP-04)", await status(() => AS.createAssignment(acc.sec, { templateCode: "TPL_GROUP", targetType: "CADRE", target: String(e1._id), validFrom: "2027-01-01", reason: "Assigned for the check" })), 422);
// A second designation rule at the same level: group-wide for EXECUTIVE.
await assign(acc.sec, "TPL_GROUP", "DESIGNATION", EXEC);
const conflict = await planOf(e2);
eq("two rules at the winning level are a CONFLICT: never combined, never picked at random", [conflict.state, conflict.segments[0].plans.length, conflict.segments[0].candidates.map((c) => c.templateCode).sort().join()], ["CONFLICT", 0, "TPL_DESIG,TPL_GROUP"]);
eq("people with a rule above the clash are unaffected (e1 own rule, e4 team rule)", [tplOf(await planOf(e1)), tplOf(await planOf(e4))], ["TPL_EMP", "TPL_TEAM"]);
eq("Bangalore's executive gets the group-wide designation rule", tplOf(await planOf(eB)), "TPL_GROUP");
const conflictRule = (await M.DpmsPlanAssignment.findOne({ tenant: TN, templateCode: "TPL_GROUP", targetType: "DESIGNATION", status: "ACTIVE" }).lean())!;
await AS.endAssignment(acc.sec, String(conflictRule._id), { reason: "Resolving the conflict for the check" });
eq("cancelling the clashing rule (it never started) resolves the conflict", [tplOf(await planOf(e2)), (await M.DpmsPlanAssignment.findById(conflictRule._id).lean())!.status], ["TPL_DESIG", "CANCELLED"]);
await assign(acc.hrA, "TPL_LEADS", "EMPLOYEE", e2);
const excl = await planOf(e2);
eq("a template for named designations EXCLUDES someone else, visibly; it never falls through to a lower rule", [excl.state, excl.segments[0].plans[0].templateCode, /designations TEAM_LEAD/.test(excl.segments[0].plans[0].reasons.join())], ["EXCLUDED", "TPL_LEADS", true]);
eq("assigning the same target twice for the same days is refused: rules never silently replace each other", await status(() => assign(acc.hrA, "TPL_DEPT", "EMPLOYEE", e2)), 409);
eq("a company-owned template can't be assigned to another company", await status(() => assign(acc.sec, "TPL_A_OWNED", "COMPANY", coB)), 422);
eq("a company administrator can't assign in another company", await status(() => assign(acc.hrA, "TPL_GROUP", "DEPARTMENT", opsB)), 403);
eq("a group-wide rule needs group rights", await status(() => assign(acc.hrA, "TPL_GROUP", "GROUP", null)), 403);
eq("nobody assigns their own plan", await status(() => assign(acc.self, "TPL_GROUP", "EMPLOYEE", e1, { validFrom: "2027-06-01" })), 403);
eq("a template must suit the target's level (a company-level template to a person)", await status(async () => { const c = await publishTpl({ code: "TPL_CO_LEVEL", name: "Company level", level: "COMPANY", categories: [cat("C", "100")], items: [it("K_CO", "C", "100")] }, "2027-01-01"); return AS.createAssignment(acc.sec, { templateCode: c.code, targetType: "EMPLOYEE", target: String(e3._id), validFrom: "2027-01-01", reason: "Assigned for the check" }); }), 422);
eq("an unpublished template (a demonstration, a draft) can't be assigned", await status(() => assign(acc.sec, "TPL_EMPTY", "COMPANY", coB)), 422);
eq("an assignment starting in the past needs a verified historical-change approval", await status(() => AS.createAssignment(acc.sec, { templateCode: "TPL_PAST", targetType: "COMPANY", target: String(coB._id), validFrom: "2026-08-01", reason: "Backdated for the check" })), 403);
const hA = await AP.recordApproval(acc.p2, { kind: "HISTORICAL_CHANGE", subjectType: "plan_assignment", subjectCode: "TPL_PAST", earliestDay: "2026-08-01", decisionRef: "MGMT-ASG-1", description: "Backdated assignment for the check" }) as { _id: unknown };
await AP.verifyApproval(acc.r1, String(hA._id), { decision: "verify", note: "Checked against the decision" });
const pastRule = await AS.createAssignment(acc.sec, { templateCode: "TPL_PAST", targetType: "COMPANY", target: String(coB._id), validFrom: "2026-08-01", validTo: "2026-12-31", reason: "Backdated for the check", historicalApprovalId: String(hA._id) });
eq("…with one, it is recorded and cites it", [pastRule.status, pastRule.historicalApprovalId.startsWith("CA-"), tplOf(await planOf(eB, { from: "2026-09-01", to: "2026-09-30" }))], ["ACTIVE", true, "TPL_PAST"]);
eq("assignment records are never edited or deleted", [await status(() => M.DpmsPlanAssignment.updateOne({ _id: pastRule._id }, { $set: { templateCode: "X" } }).exec()), await status(() => M.DpmsPlanAssignment.deleteOne({ _id: pastRule._id }).exec())], [409, 409]);
// Unit-level plans.
const tDeptLvl = await publishTpl({ code: "TPL_DEPT_LEVEL", name: "Department plan", level: "DEPARTMENT", categories: [cat("C", "100")], items: [it("K_DEALS", "C", "60"), it("K_CALLS", "C", "40")] }, "2027-01-01");
await AS.createAssignment(acc.hrA, { templateCode: tDeptLvl.code, targetType: "COMPANY", target: String(coA._id), validFrom: "2027-01-01", reason: "Departments of the Academy" });
const unitPlan = await RS.resolveUnit(await new RS.PlanContext(JAN).load([]), String(salesA._id));
eq("a department-level template assigned to a company reaches its departments' own plans", [unitPlan.state, unitPlan.segments[0].plans[0]?.templateVersionId], ["RESOLVED", "TPL_DEPT_LEVEL-V1"]);
eq("a derived team has no plan of its own", (await RS.resolveUnit(await new RS.PlanContext(JAN).load([]), String(teamD._id))).state, "BLOCKED");

step("4. Additional responsibilities (explicitly approved, no double counting)");
const tExtra = await publishTpl({ code: "TPL_EXTRA", name: "Team lead duties", level: "EMPLOYEE", categories: [cat("LEAD", "100")], items: [it("K_TICKETS", "LEAD", "100")] }, "2027-01-01");
const extra = await AS.createAssignment(acc.hrA, { templateCode: tExtra.code, targetType: "EMPLOYEE", target: String(e3._id), role: "ADDITIONAL", allocationPercent: "30", validFrom: "2027-01-01", reason: "Covering the team lead role" });
eq("an additional responsibility waits for a second person's approval, and doesn't apply until then", [extra.status, (await planOf(e3)).segments[0].plans.length], ["PENDING_APPROVAL", 1]);
eq("whoever recorded it can't approve it", await status(() => AS.decideAssignment(acc.hrA, String(extra._id), { decision: "approve", note: "Approving my own" })), 403);
eq("an additional share must leave the primary plan something", await status(() => AS.createAssignment(acc.hrA, { templateCode: tExtra.code, targetType: "EMPLOYEE", target: String(e2._id), role: "ADDITIONAL", allocationPercent: "100", validFrom: "2027-01-01", reason: "All of it" })), 422);
await AS.decideAssignment(acc.hrA2, String(extra._id), { decision: "approve", note: "The role split is agreed" });
const multi = await planOf(e3);
eq("approved: two plans, the primary keeps 70% and the additional has 30%", [multi.state, multi.segments[0].plans.map((p) => `${p.role}:${p.templateCode}:${p.allocationPercent}`)], ["RESOLVED", ["PRIMARY:TPL_DEPT:70", "ADDITIONAL:TPL_EXTRA:30"]]);
const tDouble = await publishTpl({ code: "TPL_DOUBLE", name: "Overlapping duties", level: "EMPLOYEE", categories: [cat("X", "100")], items: [it("K_CALLS", "X", "100")] }, "2027-01-01");
const dbl = await AS.createAssignment(acc.hrA, { templateCode: tDouble.code, targetType: "EMPLOYEE", target: String(e3._id), role: "ADDITIONAL", allocationPercent: "10", validFrom: "2027-01-01", reason: "A second extra role" });
await AS.decideAssignment(acc.hrA2, String(dbl._id), { decision: "approve", note: "Second extra agreed" });
const dd = await planOf(e3);
eq("a KPI in two of a person's plans is double counting: BLOCKED", [dd.state, dd.segments[0].reasons.some((r) => /K_CALLS is in two of this person's plans/.test(r))], ["BLOCKED", true]);
await AS.endAssignment(acc.hrA, String(dbl._id), { reason: "Double counting removed" });
eq("removing the double-counted plan resolves it", (await planOf(e3)).state, "RESOLVED");
const selfExtra = await AS.createAssignment(acc.hrA, { templateCode: tExtra.code, targetType: "EMPLOYEE", target: String(e1._id), role: "ADDITIONAL", allocationPercent: "20", validFrom: "2027-01-01", reason: "Extra for e1" });
eq("the person it is for can't approve it", await status(() => AS.decideAssignment(acc.self, String(selfExtra._id), { decision: "approve", note: "Approving my own plan" })), 403);
await AS.decideAssignment(acc.hrA2, String(selfExtra._id), { decision: "reject", note: "Not agreed for now" });
eq("a rejected assignment never applies", (await planOf(e1)).segments[0].plans.length, 1);

step("5. Overrides (approved, layered, expiring; never the published KPI)");
const ovT = (layer: string, target: { _id: unknown }, value: string, more: Record<string, unknown> = {}) => OV.requestOverride(acc.hrA, { layer, target: String(target._id), templateCode: "TPL_DEPT", kind: "TARGET", kpi: "K_CALLS", targetConfig: { type: "FIXED", value }, validFrom: "2027-01-01", validTo: "2027-01-31", reason: "Higher call target for January", ...more });
const oDept = await ovT("DEPARTMENT", salesA, "120");
const itemOf = async (e: { _id: unknown }, kpi = "K_CALLS", period = JAN) => (await planOf(e, period)).segments[0].plans[0].items.find((i) => i.kpi === kpi)!;
eq("requested: pending, and not applied", [oDept.status, (await itemOf(e3)).target.final], ["PENDING", { type: "FIXED", value: "100" }]);
eq("the requester can't approve it", await status(() => OV.decideOverride(acc.hrA, String(oDept._id), { decision: "approve", note: "Approving my own" })), 403);
eq("someone whose own targets it changes can't approve it (self works in Sales)", await status(() => OV.decideOverride(acc.self, String(oDept._id), { decision: "approve", note: "It changes mine too" })), 403);
await OV.decideOverride(acc.hrA2, String(oDept._id), { decision: "approve", note: "January push agreed" });
const t3 = await itemOf(e3);
eq("approved: the plan shows the KPI's value, the template's, the inherited department value and the final one", [t3.target.kpiDefault, t3.target.template, t3.target.inherited, t3.target.override, t3.target.final, t3.target.source], [{ type: "FIXED", value: "100" }, { type: "FIXED", value: "100" }, { type: "FIXED", value: "120" }, null, { type: "FIXED", value: "120" }, "OVERRIDE_DEPARTMENT"]);
const oEmp = await ovT("EMPLOYEE", e3, "150");
await OV.decideOverride(acc.hrA2, String(oEmp._id), { decision: "approve", note: "Individual target agreed" });
const t3b = await itemOf(e3);
eq("an individual override wins over the inherited one; both are shown", [t3b.target.inherited, t3b.target.override, t3b.target.final, t3b.target.overrideIds.length], [{ type: "FIXED", value: "120" }, { type: "FIXED", value: "150" }, { type: "FIXED", value: "150" }, 2]);
eq("the published KPI and template are untouched", [(await M.DpmsKpiVersion.findOne({ tenant: TN, versionId: "K_CALLS-V1" }).lean())!.target, (await M.DpmsTemplateVersion.findOne({ tenant: TN, versionId: "TPL_DEPT-V1" }).lean())!.items.find((i) => i.kpi === "K_CALLS")!.target], [{ type: "FIXED", value: "100" }, null]);
eq("overrides expire: February uses the template again", (await itemOf(e3, "K_CALLS", FEB)).target.final, { type: "FIXED", value: "100" });
eq("overlapping overrides are refused", await status(() => ovT("EMPLOYEE", e3, "160", { validFrom: "2027-01-15", validTo: "2027-02-15" })), 409);
eq("an override must expire", await status(() => ovT("EMPLOYEE", e1, "160", { validTo: "" })), 422);
eq("an invalid target is refused", (await errOf(() => OV.requestOverride(acc.hrA, { layer: "EMPLOYEE", target: String(e1._id), templateCode: "TPL_DEPT", kind: "TARGET", kpi: "K_CALLS", targetConfig: { type: "FIXED", value: "-5" }, validFrom: "2027-01-01", validTo: "2027-01-31", reason: "Negative target" }))).status, 422);
eq("a KPI that isn't in the template is refused", await status(() => OV.requestOverride(acc.hrA, { layer: "EMPLOYEE", target: String(e1._id), templateCode: "TPL_DEPT", kind: "TARGET", kpi: "K_TICKETS", targetConfig: { type: "MAX_THRESHOLD", value: "3" }, validFrom: "2027-01-01", validTo: "2027-01-31", reason: "Not in template" })), 422);
eq("nobody requests an override of their own targets", await status(() => OV.requestOverride(acc.self, { layer: "EMPLOYEE", target: String(e1._id), templateCode: "TPL_EMP", kind: "TARGET", kpi: "K_CALLS", targetConfig: { type: "FIXED", value: "1" }, validFrom: "2027-01-01", validTo: "2027-01-31", reason: "Lowering my own target" })), 403);
eq("…nor for their own department", await status(() => OV.requestOverride(acc.self, { layer: "DEPARTMENT", target: String(salesA._id), templateCode: "TPL_DEPT", kind: "TARGET", kpi: "K_DEALS", targetConfig: { type: "FIXED", value: "1" }, validFrom: "2027-03-01", validTo: "2027-03-31", reason: "Lowering my department's target" })), 403);
eq("…nor for their own company (self works in it, and holds override rights over it)", await status(() => OV.requestOverride(acc.self, { layer: "COMPANY", target: String(coA._id), templateCode: "TPL_DEPT", kind: "TARGET", kpi: "K_DEALS", targetConfig: { type: "FIXED", value: "1" }, validFrom: "2027-03-01", validTo: "2027-03-31", reason: "Lowering my company's target" })), 403);
eq("another company's administrator can't override here", await status(() => OV.requestOverride(acc.hrB, { layer: "EMPLOYEE", target: String(e3._id), templateCode: "TPL_DEPT", kind: "TARGET", kpi: "K_DEALS", targetConfig: { type: "FIXED", value: "1" }, validFrom: "2027-03-01", validTo: "2027-03-31", reason: "Cross-company override" })), 403);
// Weights.
const ovW = (target: { _id: unknown }, cats: [string, string][], items: [string, string][], more: Record<string, unknown> = {}) => OV.requestOverride(acc.hrA, { layer: "EMPLOYEE", target: String(target._id), templateCode: "TPL_DEPT", kind: "WEIGHT", categoryWeights: cats.map(([key, weight]) => ({ key, weight })), itemWeights: items.map(([kpi, weight]) => ({ kpi, weight })), validFrom: "2027-01-01", validTo: "2027-01-31", reason: "Rebalanced for January", ...more });
eq("a weight override must reconcile like the template (categories to 100)", (await errOf(() => ovW(e3, [["RESULTS", "60"], ["ACTIVITY", "30"]], [["K_DEALS", "60"], ["K_CALLS", "20"], ["K_MEET", "10"]]))).problems.some((m) => /add up to 90/.test(m)), true);
eq("…KPIs to their category", (await errOf(() => ovW(e3, [["RESULTS", "60"], ["ACTIVITY", "40"]], [["K_DEALS", "60"], ["K_CALLS", "20"], ["K_MEET", "10"]]))).problems.some((m) => /ACTIVITY add up to 30/.test(m)), true);
eq("…and give every KPI a weight, no more and no fewer", await status(() => ovW(e3, [["RESULTS", "60"], ["ACTIVITY", "40"]], [["K_DEALS", "60"], ["K_CALLS", "40"]])), 422);
eq("…never 0 for a mandatory KPI", (await errOf(() => ovW(e3, [["RESULTS", "60"], ["ACTIVITY", "40"]], [["K_DEALS", "60"], ["K_CALLS", "0"], ["K_MEET", "40"]]))).problems.some((m) => /mandatory/.test(m)), true);
const oW = await ovW(e3, [["RESULTS", "60"], ["ACTIVITY", "40"]], [["K_DEALS", "60"], ["K_CALLS", "30"], ["K_MEET", "10"]]);
await OV.decideOverride(acc.hrA2, String(oW._id), { decision: "approve", note: "Rebalance agreed" });
const w3 = (await planOf(e3)).segments[0].plans[0];
eq("approved weights: template, override and final shown per category and KPI; still 100", [w3.categories.map((c) => `${c.key}:${c.weight.template}->${c.weight.final}`), w3.items.map((i) => `${i.kpi}:${i.weight.final}`)], [["RESULTS:70->60", "ACTIVITY:30->40"], ["K_DEALS:60", "K_CALLS:30", "K_MEET:10"]]);
await OV.revokeOverride(acc.hrA, String(oEmp._id), { reason: "Individual target withdrawn" });
eq("a revoked override stops applying; the inherited one applies again", (await itemOf(e3)).target.final, { type: "FIXED", value: "120" });
const ctxAmb = await new RS.PlanContext(JAN).load([String(e3._id)], { overrides: ["X1", "X2"].map((x, i) => ({ versionId: x, layer: "COMPANY", target: coA._id, templateCode: "TPL_DEPT", kind: "TARGET", kpi: "K_DEALS", targetConfig: { type: "FIXED", value: String(20 + i) }, validFrom: day("2027-01-01"), validTo: day("2027-02-01") })) as never });
const amb = await RS.resolveEmployee(ctxAmb, (await M.DpmsEmployee.findById(e3._id).lean())!);
eq("two overrides at one layer are ambiguous: the plan is BLOCKED, neither applied", [amb.state, amb.segments[0].plans[0].items.find((i) => i.kpi === "K_DEALS")!.target.final], ["BLOCKED", null]);
const oPast = await OV.requestOverride(acc.hrA, { layer: "COMPANY", target: String(coA._id), templateCode: "TPL_PAST", kind: "TARGET", kpi: "K_OLD", targetConfig: { type: "FIXED", value: "90" }, validFrom: "2026-09-01", validTo: "2026-09-30", reason: "Backdated override" }).catch(() => null);
eq("a past override needs a verified approval when approved", oPast ? await status(() => OV.decideOverride(acc.hrA2, String(oPast._id), { decision: "approve", note: "Approving the past" })) : 0, 403);
check("override records are never edited", (await status(() => M.DpmsPlanOverride.updateOne({ _id: oDept._id }, { $set: { targetConfig: { type: "FIXED", value: "1" } } }).exec())) === 409);

step("6. Lifecycle from HRMS history (nothing guessed)");
const joiner = await person("joiner", [{ co: coA, dept: salesA, desig: LEAD, from: day("2027-01-15") }], { joiningDate: day("2027-01-15"), coverageFrom: day("2027-01-15") });
const pj = await planOf(joiner);
eq("a joiner's plan starts on the joining day", [pj.state, pj.segments[0].from, pj.segments[0].days, pj.lifecycle.flags.some((f) => f.startsWith("JOINER"))], ["RESOLVED", "2027-01-15", 17, true]);
const late = await person("late", [{ co: coA, dept: salesA, from: day("2027-03-01") }], { joiningDate: day("2027-03-01"), coverageFrom: day("2027-03-01") });
eq("someone joining after the period isn't in it", (await planOf(late)).state, "NOT_IN_PERIOD");
const mover = await person("mover", [{ co: coA, dept: salesA, desig: LEAD, to: day("2027-01-20") }, { co: coA, dept: mktA, desig: LEAD, from: day("2027-01-20") }]);
const pm = await planOf(mover);
eq("a department transfer mid-period splits the period: each part has its own template", pm.segments.map((s) => `${s.from}..${s.to}:${s.plans[0]?.templateCode}`), ["2027-01-01..2027-01-19:TPL_DEPT", "2027-01-20..2027-01-31:TPL_CO_A"]);
const coMover = await person("comover", [{ co: coA, dept: salesA, desig: LEAD, to: day("2027-01-10") }, { co: coB, dept: opsB, desig: LEAD, from: day("2027-01-10") }]);
const pc = await planOf(coMover);
eq("a company transfer splits too; the second company's part has its own rules (none yet: unassigned)", [pc.segments.length, pc.segments[0].plans[0]?.templateCode, pc.segments[1].state, pc.state], [2, "TPL_DEPT", "UNASSIGNED", "UNASSIGNED"]);
const quitter = await person("quitter", [{ co: coA, dept: salesA }], { employmentStatus: "resigned" });
const pq = await planOf(quitter);
eq("a resignation is BLOCKED: HRMS gives no leaving date (DEP-05), so nothing is guessed", [pq.state, /DEP-05/.test(pq.reasons.join())], ["BLOCKED", true]);
eq("a termination likewise", (await planOf(await person("fired", [{ co: coA, dept: salesA }], { employmentStatus: "terminated" }))).state, "BLOCKED");
const gap = await person("gap", [{ co: coA, dept: salesA, desig: LEAD, to: day("2027-01-10") }, { co: coA, dept: salesA, desig: LEAD, from: day("2027-01-20") }]);
const pg = await planOf(gap);
eq("a gap in the organization record blocks those days", [pg.state, pg.segments.find((s) => s.from === "2027-01-10")?.state], ["BLOCKED", "BLOCKED"]);
const newbie = await person("newbie", [{ co: coA, dept: salesA, desig: LEAD }], { coverageFrom: day("2027-01-05") });
eq("organization history that starts after the period does: PROVISIONAL (DEP-01, DEP-22)", [(await planOf(newbie)).state, (await planOf(newbie)).lifecycle.flags.some((f) => f.startsWith("HISTORY_BEFORE_RECORDS"))], ["PROVISIONAL", true]);
const synced = await person("synced", [{ co: coA, dept: salesA, desig: LEAD }]);
await M.DpmsHistoryRaw.create({ tenant: TN, sourceSystem: "dpms-observed", sourceId: "obs-1", companySourceId: "a", employeeSourceId: "synced", kind: "department", value: "Sales", departmentSourceId: "sa", managerSourceId: null, from: day("2027-01-12"), to: null, sourceUpdatedAt: null });
eq("a change dated by the sync day is PROVISIONAL (DEP-01)", [(await planOf(synced)).state, (await planOf(synced)).lifecycle.flags.some((f) => f.startsWith("SYNC_DATED_CHANGE"))], ["PROVISIONAL", true]);
const tBlock = await publishTpl(tpl("TPL_STRICT", { periodRules: { minDaysInPeriod: 10, prorate: "BY_DAYS", midPeriodChange: "BLOCK" } }), "2027-01-01");
const strict = await person("strict", [{ co: coB, dept: opsB, to: day("2027-01-25") }, { co: coB, dept: opsB, desig: EXEC, from: day("2027-01-25") }]);
await fresh();
await AS.createAssignment(acc.hrB, { templateCode: tBlock.code, targetType: "EMPLOYEE", target: String(strict._id), validFrom: "2027-01-01", reason: "Strict period rules" });
const ps = await planOf(strict);
eq("a template that blocks mid-period changes blocks the period; the days' shares and the minimum are worked out", [ps.state, ps.segments.map((s) => s.share), ps.segments.map((s) => s.belowMinimumDays)], ["BLOCKED", ["0.774194", "0.225806"], [false, true]]);
const strictJoiner = await person("strictjoin", [{ co: coB, dept: opsB, from: day("2027-01-20") }], { joiningDate: day("2027-01-20"), coverageFrom: day("2027-01-20") });
await fresh();
await AS.createAssignment(acc.hrB, { templateCode: tBlock.code, targetType: "EMPLOYEE", target: String(strictJoiner._id), validFrom: "2027-01-20", reason: "Strict joiner" });
eq("a joiner's share of the period by days (12 of 31)", (await planOf(strictJoiner)).segments[0].share, "0.387097");
const missing = await planOf(e3);
eq("missing data never redistributes weight: the plan carries every KPI's weight", missing.segments[0].plans[0].items.reduce((s, i) => s + Number(i.weight.final), 0), 100);

step("7. Versioning and reproducibility of frozen plans");
await fresh();
const fz = await PL.freezePlan(acc.hrA, { employee: String(e3._id), ...JAN, reason: "January plan agreed" });
eq("a resolved plan is frozen with a hash", [fz.state, fz.hash.length], ["RESOLVED", 64]);
const snap = (await M.DpmsPlanSnapshot.findOne({ tenant: TN, snapshotId: fz.snapshotId }).lean())!;
const refs = (snap.plan as { references: Record<string, string[]> }).references;
eq("it cites the exact template, KPI, policy, assignment rule, override and HRMS records", [refs.templateVersions, refs.kpiVersions.length, refs.policies, refs.assignmentRules.length, refs.overrides.length > 0, refs.orgAssignments.length], [["TPL_DEPT-V1", "TPL_EXTRA-V1"], 4, ["DEFAULTS"], 2, true, 1]);
eq("freezing again isn't allowed without an explicit supersede", await status(() => PL.freezePlan(acc.hrA, { employee: String(e3._id), ...JAN, reason: "Freezing the same plan again" })), 409);
eq("nobody freezes their own plan", await status(() => PL.freezePlan(acc.self, { employee: String(e1._id), ...JAN, reason: "Freezing my own plan" })), 403);
eq("a conflicted or blocked plan can't be frozen", await status(() => PL.freezePlan(acc.hrA, { employee: String(gap._id), ...JAN, reason: "Freezing a plan with a gap" })), 409);
eq("a provisional plan can't be frozen where the template doesn't allow provisional history", await status(() => PL.freezePlan(acc.hrA, { employee: String(newbie._id), ...JAN, reason: "Freezing a provisional plan" })), 409);
eq("frozen plans never change", await status(() => M.DpmsPlanSnapshot.updateOne({ _id: snap._id }, { $set: { hash: "x" } }).exec()), 409);
// Change everything the plan depends on.
const k2 = await K.newVersion(acc.a, "K_CALLS");
await K.updateDraft(acc.a, String(k2._id), { target: { type: "FIXED", value: "999" }, expectedRevision: k2.revision });
await K.submitForReview(acc.a, String(k2._id), "Ready"); await K.review(acc.r1, String(k2._id), { decision: "approve", note: "New target checked" });
await K.publish(acc.p, String(k2._id), { effectiveFrom: "2027-01-01".replace("01-01", "03-01"), reason: "New calls target", approvalRef: "MGMT-K2" });
const dv2 = await T.cloneTemplate(acc.a, String(tDept._id), {});
await T.submitTemplate(acc.a, String(dv2.template._id), "Ready"); await T.reviewTemplate(acc.r1, String(dv2.template._id), { decision: "approve", note: "V2 checked" });
await T.publishTemplate(acc.p, String(dv2.template._id), { effectiveFrom: "2027-03-01", reason: "Department V2", approvalRef: "MGMT-D2", readinessAck: ACK });
const g1 = await PS.createDraft({ id: null, email: sec.email }, { scopeType: "GROUP" });
await PS.publish({ id: null, email: sec.email }, String(g1._id), { effectiveFrom: "2027-04-01", reason: "Group policy for the check", expectedRevision: g1.revision });
// HRMS corrects e3's history: the January record is superseded and replaced (a different department).
await M.DpmsAssignment.updateMany({ tenant: TN, employee: e3._id, supersededAt: null }, { $set: { supersededAt: new Date() } });
await M.DpmsAssignment.create({ tenant: TN, employee: e3._id, company: coA._id, department: mktA._id, designation: LEAD._id, validFrom: longAgo, validTo: null, primary: true, recordedAt: new Date() });
const repro = await PL.reproduceSnapshot(acc.hrA, fz.snapshotId);
eq("after new KPI, template and policy versions and an HRMS correction, the frozen plan reproduces exactly", [repro.reproduces, repro.differences], [true, []]);
check("…and DPMS says the plan would be different if resolved today (the frozen one stands)", repro.wouldDifferToday && repro.todayDifferences.some((d) => /orgAssignments|templateVersions/.test(d)));
eq("today's plan follows the corrected HRMS record (Marketing: the company rule)", tplOf(await planOf(e3)).split(",")[0], "TPL_CO_A");
const sup = await PL.freezePlan(acc.hrA2, { employee: String(e3._id), ...JAN, reason: "HRMS corrected the department", supersede: true });
const both = await M.DpmsPlanSnapshot.find({ tenant: TN, subject: e3._id }).sort({ createdAt: 1 }).lean();
eq("a re-freeze supersedes explicitly; both stay", [both.length, both[0].current, both[0].supersededBy, both[1].supersedes, sup.supersedes], [2, false, sup.snapshotId, fz.snapshotId, fz.snapshotId]);
const fzPast = await PL.freezePlan(acc.hrB, { employee: String(eB._id), from: "2026-09-01", to: "2026-09-30", reason: "Past plan frozen" });
// HRMS corrects eB's history for September (a different designation): the frozen plan stands.
await M.DpmsAssignment.updateMany({ tenant: TN, employee: eB._id, supersededAt: null }, { $set: { supersededAt: new Date() } });
await M.DpmsAssignment.create({ tenant: TN, employee: eB._id, company: coB._id, department: opsB._id, designation: LEAD._id, validFrom: longAgo, validTo: null, primary: true, recordedAt: new Date() });
await fresh();
eq("a frozen plan for an ended period is never auto-replaced: re-freezing needs supersede, and then a verified approval", [await status(() => PL.freezePlan(acc.hrB, { employee: String(eB._id), from: "2026-09-01", to: "2026-09-30", reason: "HRMS corrected the designation" })), await status(() => PL.freezePlan(acc.hrB, { employee: String(eB._id), from: "2026-09-01", to: "2026-09-30", reason: "HRMS corrected the designation", supersede: true })), (await PL.reproduceSnapshot(acc.hrB, fzPast.snapshotId)).reproduces], [409, 403, true]);
eq("retiring a template doesn't change plans already frozen", await (async () => { await T.retireTemplate(acc.p, String(past._id), { reason: "Old template retired" }); return (await PL.reproduceSnapshot(acc.hrB, fzPast.snapshotId)).reproduces; })(), true);

step("8. Permissions and isolation (database-level scope)");
const listB = (await AS.listAssignments(acc.hrB, { all: "1", pageSize: 200 })).items;
check("another company's administrator sees only their company's and group-wide rules", listB.length > 0 && listB.every((a) => !a.company || String(a.company) === String(coB._id)));
const listHod = (await AS.listAssignments(acc.hod, { pageSize: 200 })).items;
check("a department head sees their department's rules and group-wide ones, not the company's other departments", listHod.every((a) => !a.company || (a.department && [String(salesA._id), String(inside._id)].includes(String(a.department)))) && listHod.some((a) => String(a.department) === String(salesA._id)));
const covB = await PL.coverage(acc.hrB, JAN);
check("coverage for Bangalore's administrator counts only Bangalore's people", covB.people > 0 && [...covB.blocked.items, ...covB.unassigned.items, ...covB.provisional.items].every((r) => r.company === "Bangalore"));
eq("employees see their own plan and nobody else's", [await status(() => PL.employeePlan(acc.emp1, String(e2._id), JAN)), await status(() => PL.employeePlan(acc.emp1, String(e1._id), JAN))], [200, 404]);
eq("employees can't assign or override anything", [(await call("emp1", "POST", "/scorecards/assignments", {})).status, (await call("emp1", "POST", "/scorecards/overrides", {})).status], [403, 403]);
eq("a company KPI administrator can't create a group template", await status(() => T.createTemplate(acc.aB, tpl("TPL_B_GROUP"))), 403);
eq("…but can create one for their company", (await T.createTemplate(acc.aB, tpl("TPL_B_OWN", { ownerScopeType: "COMPANY", ownerScope: String(coB._id) }))).template.status, "draft");
eq("…which the other company's people can't even see", (await T.listTemplates(acc.hrA)).some((t) => t.code === "TPL_B_OWN"), false);
eq("routes: nobody gets 403 everywhere; reviewers can't assign", [(await call("nobody", "GET", "/scorecards/templates")).status, (await call("nobody", "GET", "/scorecards/coverage?from=2027-01-01&to=2027-01-31")).status, (await call("rev1", "POST", "/scorecards/assignments", {})).status], [403, 403, 403]);
eq("routes: the API lists templates, coverage and a plan", [(await call("pub", "GET", "/scorecards/templates")).status, (await call("hra", "GET", "/scorecards/coverage?from=2027-01-01&to=2027-01-31")).status, (await call("hra", "GET", `/scorecards/plans/employees/${e3._id}?from=2027-01-01&to=2027-01-31`)).status], [200, 200, 200]);
eq("routes: a bad period is refused", (await call("hra", "GET", "/scorecards/coverage?from=2027-02-01&to=2027-01-01")).status, 422);
const denials = await M.DpmsAudit.countDocuments({ tenant: TN, action: "security.denied" });
check("refusals are audited", denials > 5);
const auditAll: { action: string }[] = [];
for (let page = 1; ; page++) { const pg = await PL.scorecardAudit(acc.p, { page, pageSize: 200 }); auditAll.push(...pg.items); if (page >= pg.pages) break; }
const auditActions = new Set(auditAll.map((x) => x.action));
check("everything is audited: drafts, reviews, publication, assignments, approvals, overrides, freezes", ["template.drafted", "template.approved", "template.published", "template.retired", "assignment.created", "assignment.approved", "assignment.rejected", "assignment.cancelled", "override.requested", "override.approved", "override.revoked", "plan.frozen", "plan.refrozen"].every((a) => auditActions.has(a)), [...auditActions].join(","));
eq("plan history needs its permission", await status(() => PL.scorecardAudit(acc.emp1, {})), 403);

step("9. Concurrency");
const raceT = await publishTpl(tpl("TPL_RACE"), "2027-01-01");
const raceP = await person("race", [{ co: coB, dept: opsB }]);
await fresh();
const race = await Promise.allSettled([1, 2, 3].map(() => AS.createAssignment(acc.hrB, { templateCode: raceT.code, targetType: "EMPLOYEE", target: String(raceP._id), validFrom: "2027-01-01", reason: "Racing assignment" })));
eq("three simultaneous assignments of one person: exactly one stands", [race.filter((r) => r.status === "fulfilled").length, await M.DpmsPlanAssignment.countDocuments({ tenant: TN, target: raceP._id, status: "ACTIVE" })], [1, 1]);
const raceO = await Promise.allSettled([1, 2].map(() => OV.requestOverride(acc.hrB, { layer: "EMPLOYEE", target: String(raceP._id), templateCode: raceT.code, kind: "TARGET", kpi: "K_CALLS", targetConfig: { type: "FIXED", value: "50" }, validFrom: "2027-01-01", validTo: "2027-01-31", reason: "Racing override" })));
eq("two simultaneous overrides of the same thing: exactly one stands", [raceO.filter((r) => r.status === "fulfilled").length, await M.DpmsPlanOverride.countDocuments({ tenant: TN, target: raceP._id, status: "PENDING" })], [1, 1]);
const rv = await T.cloneTemplate(acc.a, String(raceT._id), {});
await T.submitTemplate(acc.a, String(rv.template._id), "Ready"); await T.reviewTemplate(acc.r1, String(rv.template._id), { decision: "approve", note: "Race version" });
const raceP2 = await Promise.allSettled([acc.p, acc.p2].map((p) => T.publishTemplate(p, String(rv.template._id), { effectiveFrom: "2027-05-01", reason: "Racing publication", approvalRef: "MGMT-RACE", readinessAck: ACK })));
eq("two simultaneous publications: one wins, one live version", [raceP2.filter((r) => r.status === "fulfilled").length, await M.DpmsTemplateVersion.countDocuments({ tenant: TN, code: raceT.code, live: true })], [1, 1]);

step("10. Bulk assignment: preview, then all or nothing");
const bulkPeople = await Promise.all(["b1", "b2", "b3"].map((k) => person(k, [{ co: coB, dept: opsB }])));
await fresh();
const bulkIn = { templateCode: "TPL_GROUP", targetType: "EMPLOYEE", targets: bulkPeople.map((p) => String(p._id)), validFrom: "2027-01-01", reason: "Bulk for the check" };
const pv = await AS.bulkPreview(acc.hrB, bulkIn);
eq("the preview shows what would be created and the people reached, before and after", [pv.willCreate, pv.affected, pv.summary.resolved, pv.changes.items.every((c) => c.before === "UNASSIGNED" && c.after === "RESOLVED")], [3, 3, 3, true]);
eq("nothing is written by a preview", await M.DpmsPlanAssignment.countDocuments({ tenant: TN, target: { $in: bulkPeople.map((p) => p._id) } }), 0);
eq("committing needs the preview's token", await status(() => AS.bulkCommit(acc.hrB, { ...bulkIn, token: "wrong" })), 409);
const withBad = await AS.bulkPreview(acc.hrB, { ...bulkIn, targets: [...bulkIn.targets, String(e1._id)] });
eq("a target outside the actor's scope is refused in the preview…", [withBad.refused.length, withBad.refused[0]?.status], [1, 403]);
eq("…and the whole bulk is refused", await status(() => AS.bulkCommit(acc.hrB, { ...bulkIn, targets: [...bulkIn.targets, String(e1._id)], token: withBad.token })), 422);
const done = await AS.bulkCommit(acc.hrB, { ...bulkIn, token: pv.token });
eq("committed: every rule carries the bulk id", [done.created, await M.DpmsPlanAssignment.countDocuments({ tenant: TN, bulkId: done.bulkId, status: "ACTIVE" })], [3, 3]);
const again = await AS.bulkPreview(acc.hrB, bulkIn);
eq("previewing the same again shows the clashes", again.conflicts.length, 3);
const deptPv = await AS.bulkPreview(acc.hrA, { templateCode: "TPL_GROUP", targetType: "DEPARTMENT", targets: [String(mktA._id)], validFrom: "2027-01-01", reason: "Marketing plan" });
eq("a rule-based bulk preview reaches everyone in the department; a designation rule still outranks it, and the preview says so", [deptPv.affected >= 1, deptPv.changes.items.find((c) => c.name === "emkt")?.templateBefore, deptPv.changes.items.find((c) => c.name === "emkt")?.templateAfter], [true, "TPL_DESIG", "TPL_DESIG"]);

step("11. Demonstration templates (never published, dependencies shown)");
const seeded = await DM.seedTemplateDemonstrations(acc.a);
eq("eight department demonstrations: employee, department and company examples", [seeded.created.length, [...new Set(DM.DEMO_TEMPLATES.map((d) => d.level))].sort()], [8, ["COMPANY", "DEPARTMENT", "EMPLOYEE"]]);
const demos = await M.DpmsTemplateVersion.find({ tenant: TN, "demonstration.is": true, code: { $regex: "^DEMO_TPL" } }).lean();
check("each is flagged demonstration-only and names what it depends on", demos.every((d) => d.demonstration.is && /DEMONSTRATION ONLY/.test(d.demonstration.note) && d.demonstration.dependencies.length > 0));
check("each shows its dependency as a problem, instead of inventing a value", demos.every((d) => d.problems.some((p) => /demonstration KPI: it is never published/.test(p.message))));
eq("a demonstration can't be submitted, published or assigned", [await status(() => T.submitTemplate(acc.a, String(demos[0]._id), "Try")), await status(() => assign(acc.sec, demos[0].code, "GROUP", null))], [422, 422]);
eq("demonstration weights still reconcile (only the KPI dependency is missing)", demos.every((d) => !d.problems.some((p) => /add up to/.test(p.message))), true);

step("13. Task 06 corrections (A1–A6)");
const OS = await import("../services/dpms/scorecard/orgSnapshot.js");
// A1: a bulk batch becomes visible all at once, never in part, and an interrupted one never.
const tAtomic = await publishTpl(tpl("TPL_ATOMIC"), "2027-01-01");
const atomicPeople = await Promise.all(Array.from({ length: 40 }, (_, i) => person(`at${i}`, [{ co: coB, dept: opsB }])));
await fresh();
const atomicIds = atomicPeople.map((p) => String(p._id));
const holding = async (knownAt?: Date) => (await RS.resolveMany(JAN, atomicIds, { knownAt })).filter((p) => tplOf(p).split(",").includes("TPL_ATOMIC")).length;
const atomicIn = (ids: string[]) => ({ templateCode: "TPL_ATOMIC", targetType: "EMPLOYEE", targets: ids, validFrom: "2027-01-01", reason: "Atomic bulk for the check" });
let apv = await AS.bulkPreview(acc.hrB, atomicIn(atomicIds.slice(0, 10)));
AS.simulateBulkCrash("afterRows");
eq("a crash after the rows are written leaves the batch staged", (await errOf(() => AS.bulkCommit(acc.hrB, { ...atomicIn(atomicIds.slice(0, 10)), token: apv.token }))).message, "Simulated crash afterRows");
const staged = (await M.DpmsAssignmentBatch.findOne({ tenant: TN, status: "STAGED" }).lean())!;
eq("its rows exist, but no reader sees any of them", [await M.DpmsPlanAssignment.countDocuments({ tenant: TN, bulkId: staged.bulkId }), await holding()], [10, 0]);
eq("an action on a row of an uncommitted batch is refused", await status(async () => AS.endAssignment(acc.hrB, String((await M.DpmsPlanAssignment.findOne({ tenant: TN, bulkId: staged.bulkId }).lean())!._id), { reason: "Ending a staged row" })), 409);
const rec1 = await AS.recoverBulkBatches(0);
eq("recovery rolls the interrupted batch back and cancels its rows", [rec1.rolledBack, (await M.DpmsAssignmentBatch.findOne({ tenant: TN, bulkId: staged.bulkId }).lean())!.status, await M.DpmsPlanAssignment.countDocuments({ tenant: TN, bulkId: staged.bulkId, status: "CANCELLED" })], [[staged.bulkId], "ROLLED_BACK", 10]);
apv = await AS.bulkPreview(acc.hrB, atomicIn(atomicIds.slice(0, 10)));
eq("…so the targets are free again (no phantom clashes)", [apv.conflicts.length, apv.willCreate], [0, 10]);
AS.simulateBulkCrash("afterCommit");
const beforeCommit = new Date();
await errOf(() => AS.bulkCommit(acc.hrB, { ...atomicIn(atomicIds.slice(0, 10)), token: apv.token }));
const committed = (await M.DpmsAssignmentBatch.findOne({ tenant: TN, status: "COMMITTED", templateCode: "TPL_ATOMIC" }).lean())!;
eq("a crash after the commit: every row is visible though none is stamped yet", [await M.DpmsPlanAssignment.countDocuments({ tenant: TN, bulkId: committed.bulkId, activeFrom: null }), await holding()], [10, 10]);
eq("as known before the commit, none of the batch applies", await holding(beforeCommit), 0);
const rec2 = await AS.recoverBulkBatches(0);
const stamped = await M.DpmsPlanAssignment.find({ tenant: TN, bulkId: committed.bulkId }).lean();
eq("recovery finishes it: every row stamped with the one commit instant", [rec2.finalised, stamped.every((r) => r.activeFrom?.getTime() === committed.committedAt!.getTime())], [[committed.bulkId], true]);
const rest = atomicIds.slice(10);
const restPv = await AS.bulkPreview(acc.hrB, atomicIn(rest));
const seen = new Set<number>();
let committing = true;
const readers = (async () => { while (committing) seen.add(await holding() - 10); })();
await AS.bulkCommit(acc.hrB, { ...atomicIn(rest), token: restPv.token });
committing = false; await readers;
seen.add(await holding() - 10);
check(`concurrent readers saw the 30-person batch all or nothing (observed: ${[...seen].sort((a, b) => a - b).join(", ")})`, [...seen].every((n) => n === 0 || n === 30) && seen.has(30));

// A2: plans split where a KPI or policy changes version, not only at HRMS, rules, templates and overrides.
const window = { from: "2027-03-20", to: "2027-04-10" };
const pw = await planOf(eMkt, window);
const callsItem = (sg: (typeof pw.segments)[number]) => sg.plans[0]?.items.find((i) => i.kpi === "K_CALLS");
eq("a plan splits on the day the group policy changes version", pw.segments.map((sg) => `${sg.from}..${sg.to}`), ["2027-03-20..2027-03-31", "2027-04-01..2027-04-10"]);
check("…each part cites the policy in force in it", pw.segments[0].policyKey !== pw.segments[1].policyKey && pw.segments[1].policyKey !== "DEFAULTS");
const pk = await planOf(eMkt, { from: "2027-02-20", to: "2027-03-10" });
eq("a plan splits on the day a KPI changes version; each part uses the version in force", [pk.segments.map((sg) => sg.from), pk.segments.map((sg) => callsItem(sg)?.kpiVersionId === callsItem(sg)?.pinnedVersionId)], [["2027-02-20", "2027-03-01"], [true, false]]);
eq("…and a part whose KPI version isn't the one the template was approved against is PROVISIONAL, saying so", [pk.segments[1].state, pk.segments[1].reasons.some((r) => /was approved against/.test(r))], ["PROVISIONAL", true]);

// A3 (DEP-06): frozen, validated organization snapshots.
const os1 = await OS.takeOrgSnapshot(acc.sec, JAN, "January calculation");
eq("a snapshot of January's organization is validated and hashed (isolated data: no sync recorded, a warning)", [os1.status, os1.hash.length, os1.warnings.some((w) => /No HRMS sync is recorded/.test(w)), os1.counts.employees > 0], ["VALIDATED", 64, true, true]);
const od = await OS.loadOrgSnapshot(os1.snapshotId);
const viaSnap = (await RS.resolveMany(JAN, [String(e1._id), String(mover._id)], { orgSnapshot: od })).map((p) => p.hash).sort();
const viaLive = (await RS.resolveMany(JAN, [String(e1._id), String(mover._id)])).map((p) => p.hash).sort();
eq("plans resolved from the snapshot match the live organization it copied", viaSnap, viaLive);
await M.DpmsAssignment.updateMany({ tenant: TN, employee: mover._id, supersededAt: null }, { $set: { supersededAt: new Date() } });
await M.DpmsAssignment.create({ tenant: TN, employee: mover._id, company: coB._id, department: opsB._id, designation: LEAD._id, validFrom: longAgo, validTo: null, primary: true, recordedAt: new Date() });
const afterSync = (await RS.resolveMany(JAN, [String(mover._id)], { orgSnapshot: od }))[0];
check("a later HRMS change doesn't reach a calculation reading the snapshot", afterSync.hash === (await RS.resolveMany(JAN, [String(mover._id)], { orgSnapshot: await OS.loadOrgSnapshot(os1.snapshotId) }))[0].hash && afterSync.hash !== (await RS.resolveMany(JAN, [String(mover._id)]))[0].hash);
// Put the mover back as they were, for the permission checks below.
await M.DpmsAssignment.updateMany({ tenant: TN, employee: mover._id, supersededAt: null }, { $set: { supersededAt: new Date() } });
await M.DpmsAssignment.create({ tenant: TN, employee: mover._id, company: coA._id, department: salesA._id, designation: LEAD._id, validFrom: longAgo, validTo: day("2027-01-20"), primary: true, recordedAt: new Date() });
await M.DpmsAssignment.create({ tenant: TN, employee: mover._id, company: coA._id, department: mktA._id, designation: LEAD._id, validFrom: day("2027-01-20"), validTo: null, primary: true, recordedAt: new Date() });
const run = await M.DpmsSyncRun.collection.insertOne({ tenant: TN, status: "running", startedAt: new Date(), finishedAt: null, failedScopes: [] } as never);
const osRunning = await OS.takeOrgSnapshot(acc.sec, JAN, "During a sync");
eq("a snapshot taken while a sync runs is REJECTED, and kept with the reason", [osRunning.status, osRunning.problems.some((p) => /sync is running/.test(p))], ["REJECTED", true]);
await M.DpmsSyncRun.collection.updateOne({ _id: run.insertedId }, { $set: { status: "partial", finishedAt: new Date(), failedScopes: [{ company: "Bangalore", message: "timeout" }] } });
const osPartial = await OS.takeOrgSnapshot(acc.sec, JAN, "After a partial sync");
eq("…and after a partial sync too, naming the company", [osPartial.status, osPartial.problems.some((p) => /Bangalore/.test(p))], ["REJECTED", true]);
await M.DpmsSyncRun.collection.updateOne({ _id: run.insertedId }, { $set: { status: "succeeded", failedScopes: [] } });
const osOk = await OS.takeOrgSnapshot(acc.sec, JAN, "After a good sync");
eq("after a successful sync it validates", [osOk.status, osOk.warnings.some((w) => /No HRMS sync/.test(w))], ["VALIDATED", false]);
eq("a snapshot never changes", await status(() => M.DpmsOrgSnapshot.updateOne({ snapshotId: osOk.snapshotId }, { $set: { status: "REJECTED" } }).exec()), 409);
await M.DpmsOrgSnapshotPart.collection.updateOne({ tenant: TN, snapshotId: osOk.snapshotId, kind: "assignments" }, { $set: { "rows.0.department": opsB._id } });
eq("a snapshot whose rows were tampered with doesn't match its hash and is refused", await status(() => OS.loadOrgSnapshot(osOk.snapshotId)), 409);
await M.DpmsOrgSnapshotPart.collection.insertOne({ tenant: TN, snapshotId: "OS-INTERRUPTED", kind: "units", seq: 0, rows: [] } as never);
eq("an interrupted snapshot (parts without a header) is never read", await status(() => OS.loadOrgSnapshot("OS-INTERRUPTED")), 404);
const twice = await person("twice", [{ co: coA, dept: salesA }, { co: coA, dept: mktA, from: day("2027-01-10") }]);
const osBad = await OS.takeOrgSnapshot(acc.sec, JAN, "Overlapping records");
eq("overlapping primary records for one person are REJECTED", [osBad.status, osBad.problems.some((p) => /overlapping primary/.test(p))], ["REJECTED", true]);
await M.DpmsAssignment.updateMany({ tenant: TN, employee: twice._id }, { $set: { supersededAt: new Date() } });

// A4: the same business result under two KPI codes, in two responsibilities.
await publishKpi(kdef("K_DEALS_ALT", "DEALS", { target: { type: "FIXED", value: "8" } }), "2027-01-01");
const tAlt = await publishTpl({ code: "TPL_ALT", name: "Second deals plan", level: "EMPLOYEE", categories: [cat("D", "100")], items: [it("K_DEALS_ALT", "D", "100")] }, "2027-01-01");
const dupe = await person("dupe", [{ co: coA, dept: salesA, desig: EXEC }]);
await fresh();
const alt1 = await AS.createAssignment(acc.hrA, { templateCode: tAlt.code, targetType: "EMPLOYEE", target: String(dupe._id), role: "ADDITIONAL", allocationPercent: "20", validFrom: "2027-01-01", reason: "Second deals duty" });
await AS.decideAssignment(acc.hrA2, String(alt1._id), { decision: "approve", note: "Agreed for the check" });
const pd = await planOf(dupe);
eq("two responsibilities measuring the same metric (K_DEALS and K_DEALS_ALT both read DEALS) are BLOCKED", [pd.state, pd.segments[0].reasons.some((r) => /both measure DEALS/.test(r))], ["BLOCKED", true]);
await AS.endAssignment(acc.hrA, String(alt1._id), { reason: "Replaced by an approved sharing" });
eq("sharing can only be approved with an additional responsibility", await status(() => AS.createAssignment(acc.hrA, { templateCode: "TPL_GROUP", targetType: "EMPLOYEE", target: String(dupe._id), sharedMetrics: ["DEALS"], validFrom: "2027-01-01", reason: "Primary with sharing" })), 422);
const alt2 = await AS.createAssignment(acc.hrA, { templateCode: tAlt.code, targetType: "EMPLOYEE", target: String(dupe._id), role: "ADDITIONAL", allocationPercent: "20", sharedMetrics: ["deals"], validFrom: "2027-01-01", reason: "Second deals duty, sharing approved" });
eq("an unapproved sharing doesn't apply yet", (await planOf(dupe)).segments[0].plans.length, 1);
await AS.decideAssignment(acc.hrA2, String(alt2._id), { decision: "approve", note: "Sharing of deals agreed" });
const ps2 = await planOf(dupe);
eq("an approved sharing resolves, and says what is shared", [ps2.state, ps2.segments[0].reasons.some((r) => /shared by approval/.test(r))], ["RESOLVED", true]);

// A5: paged lists with exact totals.
const pa1 = await AS.listAssignments(acc.sec, { all: "1", pageSize: 5 });
const pa2 = await AS.listAssignments(acc.sec, { all: "1", pageSize: 5, page: 2 });
eq("assignment lists are paged with the exact total", [pa1.items.length, pa1.total, pa1.pages, pa1.items.some((a) => pa2.items.some((b) => String(b._id) === String(a._id)))], [5, await M.DpmsPlanAssignment.countDocuments({ tenant: TN }), Math.ceil(pa1.total / 5), false]);
eq("a page is never larger than 200", (await AS.listAssignments(acc.sec, { all: "1", pageSize: 5000 })).pageSize, 200);
const covP = await PL.coverage(acc.sec, { ...JAN, state: "BLOCKED", pageSize: 2, page: 2 });
eq("coverage lists are paged too, each with its exact total", [covP.blocked.total, covP.blocked.items.length, covP.blocked.page, covP.unassigned.page], [covP.byState.BLOCKED, 2, 2, 1]);
const auA = await PL.scorecardAudit(acc.hrA, { pageSize: 3 });
check(`a company reader's plan history is filtered before paging: exact total (${auA.total}) and full pages`, auA.items.length === Math.min(3, auA.total) && auA.total > 3);

// A6: historical permission for a transferred person and their frozen plan.
const hodM = await mk("hodm"); await grant(hodM, "department_hod", "DEPARTMENT", mktA);
const accM = await accOf(hodM);
await fresh();
const sv = await PL.employeePlan(acc.hod, String(mover._id), JAN);
const mv = await PL.employeePlan(accM, String(mover._id), JAN);
eq("Sales's head sees the mover's January days in Sales, and not their days in Marketing", [sv.plan.redactedSegments, sv.plan.segments.map((sg) => !!(sg as { redacted?: boolean }).redacted)], [1, [false, true]]);
eq("Marketing's head sees the days in Marketing, not those before the transfer", [mv.plan.redactedSegments, mv.plan.segments.map((sg) => !!(sg as { redacted?: boolean }).redacted)], [1, [true, false]]);
eq("Bangalore's administrator sees nothing of it", await status(() => PL.employeePlan(acc.hrB, String(mover._id), JAN)), 404);
const cm = await PL.employeePlan(acc.hrB, String(coMover._id), JAN);
eq("a company transfer: the new company sees only the days after it", cm.plan.segments.map((sg) => !!(sg as { redacted?: boolean }).redacted), [true, false]);
const fzM = await PL.freezePlan(acc.sec, { employee: String(mover._id), ...JAN, reason: "Mover's January frozen" });
// The mover moves again in February, to Bangalore.
await M.DpmsAssignment.updateMany({ tenant: TN, employee: mover._id, supersededAt: null, validTo: null }, { $set: { supersededAt: new Date() } });
await M.DpmsAssignment.create({ tenant: TN, employee: mover._id, company: coA._id, department: mktA._id, designation: LEAD._id, validFrom: day("2027-01-20"), validTo: day("2027-02-10"), primary: true, recordedAt: new Date() });
await M.DpmsAssignment.create({ tenant: TN, employee: mover._id, company: coB._id, department: opsB._id, designation: LEAD._id, validFrom: day("2027-02-10"), validTo: null, primary: true, recordedAt: new Date() });
await fresh();
const listed = async (a: typeof acc.sec) => (await PL.listSnapshots(a, { employee: String(mover._id) })).items.map((x) => x.snapshotId);
eq("after a later transfer, both January departments still list the frozen January plan; the new company doesn't", [await listed(acc.hod), await listed(accM), await listed(acc.hrB)], [[fzM.snapshotId], [fzM.snapshotId], []]);
const gotM = await PL.getSnapshot(accM, fzM.snapshotId);
eq("…and reading it shows each only their own days", (gotM.plan as { redactedSegments: number }).redactedSegments, 1);
eq("the new company can't open it", await status(() => PL.getSnapshot(acc.hrB, fzM.snapshotId)), 404);

step("12. Performance at realistic synthetic volumes");
const depts = await Promise.all(Array.from({ length: 10 }, (_, i) => unit("DEPARTMENT", `Synthetic ${i}`, `syn-d${i}`)));
for (const [i, d] of depts.entries()) await link(d, i < 5 ? coA : coB);
const empDocs = Array.from({ length: PEOPLE }, (_, i) => ({ _id: new mongoose.Types.ObjectId(), tenant: TN, sourceSystem: "hrms", sourceId: `syn${i}`, company: (i % 10 < 5 ? coA : coB)._id, employeeCode: `S${i}`, name: `Synthetic ${i}`, email: "", employmentStatus: i % 97 === 0 ? "resigned" : "active", joiningDate: i % 53 === 0 ? day("2027-01-10") : longAgo, coverageFrom: longAgo, firstSeenAt: longAgo, lastSeenAt: now, current: { departmentSourceId: null, designation: "", managerSourceId: null } }));
await timed("seedPeople", async () => {
  await M.DpmsEmployee.insertMany(empDocs, { ordered: false });
  await M.DpmsAssignment.insertMany(empDocs.map((e, i) => ({ tenant: TN, employee: e._id, company: e.company, department: depts[i % 10]._id, designation: i % 3 === 0 ? LEAD._id : EXEC._id, validFrom: i % 53 === 0 ? day("2027-01-10") : longAgo, validTo: null, primary: true, recordedAt: longAgo })), { ordered: false });
});
await fresh();
const tSyn = await publishTpl(tpl("TPL_SYN"), "2027-01-01");
const deptPreview = await timed("bulkPreviewDepartments", () => AS.bulkPreview(acc.sec, { templateCode: tSyn.code, targetType: "DEPARTMENT", targets: depts.map((d) => String(d._id)), validFrom: "2027-01-01", reason: "Synthetic departments" }));
eq(`a rule-based bulk preview over ${PEOPLE} people resolves every one, before and after`, [deptPreview.affected, deptPreview.willCreate], [PEOPLE, 10]);
// Synthetic joiners (every 53rd) have no HRMS record on the 1st, so they would be refused: leave them out.
const empTargets = empDocs.filter((_, i) => i % 53 !== 0).slice(0, Math.min(2000, PEOPLE)).map((e) => String(e._id));
const empPreview = await timed("bulkPreviewEmployees", () => AS.bulkPreview(acc.sec, { templateCode: tSyn.code, targetType: "EMPLOYEE", targets: empTargets, validFrom: "2027-01-01", reason: "Synthetic people" }));
const empCommit = await timed("bulkCommitEmployees", () => AS.bulkCommit(acc.sec, { templateCode: tSyn.code, targetType: "EMPLOYEE", targets: empTargets, validFrom: "2027-01-01", reason: "Synthetic people", token: empPreview.token }));
eq(`an individual bulk assignment of ${empTargets.length} people commits all of them`, empCommit.created, empTargets.length);
await timed("bulkCommitDepartments", async () => { const p = await AS.bulkPreview(acc.sec, { templateCode: tSyn.code, targetType: "DEPARTMENT", targets: depts.map((d) => String(d._id)), validFrom: "2027-01-01", reason: "Synthetic departments" }); return AS.bulkCommit(acc.sec, { templateCode: tSyn.code, targetType: "DEPARTMENT", targets: depts.map((d) => String(d._id)), validFrom: "2027-01-01", reason: "Synthetic departments", token: p.token }); });
const cov = await timed("coverageAll", () => PL.coverage(acc.sec, JAN));
check(`coverage of every person (${cov.people}) in one call, with states that add up`, cov.people >= PEOPLE && Object.values(cov.byState).reduce((a, b) => a + b, 0) === cov.people);
eq("resigned synthetic people are blocked, joiners resolved from their joining day", [cov.byState.BLOCKED >= Math.floor(PEOPLE / 97), cov.byState.RESOLVED > PEOPLE * 0.9], [true, true]);
const one = await timed("singlePlan", () => PL.employeePlan(acc.sec, String(empDocs[1]._id), JAN));
eq("a single person's plan", one.plan.state, "RESOLVED");
check(`performance within bounds (preview ${timings.bulkPreviewDepartments} ms, coverage ${timings.coverageAll} ms, single plan ${timings.singlePlan} ms)`, timings.bulkPreviewDepartments < 60_000 && timings.coverageAll < 60_000 && timings.singlePlan < 2_000);
console.log(`  ⏱  ${JSON.stringify(timings)}`);
console.log(`  SCORECARD_TIMINGS_JSON ${JSON.stringify({ people: PEOPLE, ...timings })}`);

console.log(`\n${failures ? `\x1b[31m${failures} of ${checks} checks failed\x1b[0m` : `\x1b[32mAll ${checks} checks passed\x1b[0m`}`);
api.close();
await mongoose.disconnect();
process.exit(failures ? 1 : 0);
