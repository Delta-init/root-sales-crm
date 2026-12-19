/**
 * DPMS Task 06: reading resolved plans (a person's or a unit's), coverage across the reader's scope, conflicts and
 * the unassigned, and freezing a plan so it can be reproduced. Nothing here scores.
 */
import { randomBytes } from "node:crypto";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";
import { DpmsAssignment, DpmsEmployee } from "../../../models/dpms/peopleModels.js";
import { DpmsAudit } from "../../../models/dpms/syncModels.js";
import { DpmsPlanAssignment, DpmsPlanOverride, DpmsPlanSnapshot, DpmsTemplateVersion } from "../../../models/dpms/scorecardModels.js";
import { DAY, httpError, isId, reasonOf, startOfDubaiDay, tenant } from "../data/common.js";
import { consumeHistorical, releaseHistorical } from "../approvals.js";
import { OrgAt, audit as auditOf, covers, oidOf, pageOf, paged, scopeQuery, type ScopeRef } from "./common.js";
import { PlanContext, resolveEmployee, resolveUnit, PLAN_STATES, type Period, type ResolvedPlan } from "./resolve.js";

export function periodOf(q: { from?: unknown; to?: unknown }): Period {
  const from = String(q.from ?? ""), to = String(q.to ?? "");
  if (!DAY.test(from) || !DAY.test(to)) throw httpError("Give the period, from and to, YYYY-MM-DD");
  if (to < from) throw httpError("The period ends before it starts");
  if ((startOfDubaiDay(to).getTime() - startOfDubaiDay(from).getTime()) / 86_400_000 > 366) throw httpError("A period is at most a year");
  return { from, to };
}

async function employeeScope(employee: string, at: Date): Promise<ScopeRef> {
  const a = await DpmsAssignment.findOne({ tenant: tenant(), employee: oidOf(employee), supersededAt: null, validFrom: { $lte: at } }).sort({ validFrom: -1 }).lean();
  return { company: a ? String(a.company) : null, department: a?.department ? String(a.department) : null, employee };
}

/**
 * Historical permission (correction A6). A reader may see a person's plan for a period when they covered the person
 * on some day of it: where the person sat then (company, department), at that date, not where they sit today. A
 * transfer doesn't take a period away from the department it was spent in, nor give the new department the days
 * before it. Self and employee-scoped grants cover the person throughout.
 */
interface Slice { from: Date; to: Date; company: string; department: string | null }
async function slicesOf(employee: string, period: Period): Promise<Slice[]> {
  const from = startOfDubaiDay(period.from), to = new Date(startOfDubaiDay(period.to).getTime() + 86_400_000);
  const rows = await DpmsAssignment.find({ tenant: tenant(), employee: oidOf(employee), primary: true, supersededAt: null, validFrom: { $lt: to }, $or: [{ validTo: null }, { validTo: { $gt: from } }] }).sort({ validFrom: 1 }).lean();
  return rows.map((r) => ({ from: r.validFrom < from ? from : r.validFrom, to: r.validTo && r.validTo < to ? r.validTo : to, company: String(r.company), department: r.department ? String(r.department) : null }));
}
const sliceCovered = (acc: Access, permission: string, employee: string, s: { from: Date; company: string | null; department: string | null }) =>
  covers(acc, permission, { company: s.company, department: s.department, employee: null }, s.from).then(async (ok) => ok || (await covers(acc, permission, { company: null, department: null, employee }, s.from)));
async function requirePlan(acc: Access, employee: string, period: Period, slices?: { from: Date; company: string | null; department: string | null }[]) {
  const xs = slices ?? (await slicesOf(employee, period));
  const covered: boolean[] = [];
  for (const s of xs) covered.push(await sliceCovered(acc, "plan.view", employee, s));
  if (covered.some(Boolean) || (!xs.length && (await covers(acc, "plan.view", await employeeScope(employee, startOfDubaiDay(period.from)), startOfDubaiDay(period.from))))) return;
  await denied(acc, "plan.view", { employee, period: `${period.from} to ${period.to}` }).catch(() => undefined);
  throw httpError("Not found", 404);
}
/** Hides the segments of a plan spent outside the reader's scope; the hash still names the whole plan. */
async function redact(acc: Access, plan: ResolvedPlan): Promise<ResolvedPlan & { redactedSegments: number }> {
  if (acc.bypass || acc.hasGroup("plan.view")) return { ...plan, redactedSegments: 0 };
  let n = 0;
  const segments = [];
  for (const sg of plan.segments) {
    const ok = sg.org ? await sliceCovered(acc, "plan.view", plan.subject, { from: startOfDubaiDay(sg.from), company: sg.org.company, department: sg.org.department }) : true;
    if (ok) { segments.push(sg); continue; }
    n++;
    segments.push({ ...sg, org: null, policyKey: null, candidates: [], shadowed: [], plans: [], reasons: ["Spent outside your scope: hidden"], redacted: true });
  }
  return { ...plan, segments, redactedSegments: n };
}

/** One person's plan for a period, with the rules, overrides and frozen plans behind it (each list paged, A5). */
export async function employeePlan(acc: Access, employeeId: string, q: { from?: unknown; to?: unknown; knownAt?: unknown }) {
  if (!isId(employeeId)) throw httpError("Not found", 404);
  const period = periodOf(q);
  await requirePlan(acc, employeeId, period);
  const emp = await DpmsEmployee.findOne({ _id: employeeId, tenant: tenant() }).lean();
  if (!emp) throw httpError("Not found", 404);
  const knownAt = q.knownAt ? new Date(String(q.knownAt)) : null;
  const ctx = await new PlanContext(period, { knownAt: knownAt && !Number.isNaN(knownAt.getTime()) ? knownAt : null }).load([employeeId]);
  const plan = await resolveEmployee(ctx, emp);
  const ruleIds = plan.references.assignmentRules;
  const pg = pageOf(q as Record<string, unknown>, 20);
  const rf = { tenant: tenant(), $or: [{ versionId: { $in: ruleIds } }, { targetType: "EMPLOYEE", target: emp._id }] };
  const of = { tenant: tenant(), $or: [{ versionId: { $in: plan.references.overrides } }, { layer: "EMPLOYEE", target: emp._id }] };
  const sf = { tenant: tenant(), subject: emp._id };
  const [rules, rulesTotal, overrides, overridesTotal, snapshots, snapshotsTotal] = await Promise.all([
    DpmsPlanAssignment.find(rf).sort({ recordedAt: -1 }).skip(pg.skip).limit(pg.pageSize).lean(), DpmsPlanAssignment.countDocuments(rf),
    DpmsPlanOverride.find(of).sort({ recordedAt: -1 }).skip(pg.skip).limit(pg.pageSize).lean(), DpmsPlanOverride.countDocuments(of),
    DpmsPlanSnapshot.find(sf).sort({ createdAt: -1 }).skip(pg.skip).limit(pg.pageSize).select("-plan").lean(), DpmsPlanSnapshot.countDocuments(sf),
  ]);
  return { plan: await redact(acc, plan), rules: paged(rules, rulesTotal, pg), overrides: paged(overrides, overridesTotal, pg), snapshots: paged(snapshots, snapshotsTotal, pg) };
}

export async function unitPlan(acc: Access, unitId: string, q: { from?: unknown; to?: unknown }) {
  const period = periodOf(q);
  const org = await new OrgAt().load();
  const u = org.unit(unitId);
  if (!u) throw httpError("Not found", 404);
  const scope: ScopeRef = u.type === "GROUP" ? { company: null, department: null } : u.type === "COMPANY" ? { company: unitId, department: null } : { company: org.companyOf(unitId, new Date()), department: unitId };
  if (!(await covers(acc, "plan.view", scope))) { await denied(acc, "plan.view", { unit: u.name }).catch(() => undefined); throw httpError("Not found", 404); }
  const ctx = await new PlanContext(period).load([]);
  return { plan: await resolveUnit(ctx, unitId) };
}

/**
 * Coverage over the reader's scope for a period: every person with an organization record in it, their plan state,
 * and the lists to act on (conflicts, unassigned, excluded, blocked, provisional). Filtered in the database by scope.
 */
export async function coverage(acc: Access, q: { from?: unknown; to?: unknown; company?: unknown; department?: unknown; state?: unknown; page?: unknown; pageSize?: unknown }) {
  const started = Date.now();
  const period = periodOf(q);
  const org = await new OrgAt().load();
  const from = startOfDubaiDay(period.from), to = new Date(startOfDubaiDay(period.to).getTime() + 86_400_000);
  const filter: Record<string, unknown> = { tenant: tenant(), supersededAt: null, validFrom: { $lt: to }, $or: [{ validTo: null }, { validTo: { $gt: from } }], ...(await scopeQuery(acc, "assignment.view", org, { selfField: "employee" })) };
  if (isId(q.company)) filter.company = oidOf(String(q.company));
  if (isId(q.department)) filter.department = { $in: org.descendants(String(q.department)).map(oidOf) };
  const ids = (await DpmsAssignment.distinct("employee", filter)).map(String);
  // Joiners after the period and people HRMS no longer lists are still counted: as not in the period, or blocked.
  const ctx = await new PlanContext(period).load(ids);
  const emps = await DpmsEmployee.find({ tenant: tenant(), _id: { $in: ids.map(oidOf) } }).lean();
  const plans: ResolvedPlan[] = [];
  for (const e of emps) plans.push(await resolveEmployee(ctx, e));
  const byState = Object.fromEntries(PLAN_STATES.map((s) => [s, 0])) as Record<string, number>;
  const byTemplate = new Map<string, number>();
  const byCompany = new Map<string, Record<string, number>>();
  for (const p of plans) {
    byState[p.state]++;
    for (const t of new Set(p.segments.flatMap((s) => s.plans.map((x) => x.templateCode)))) byTemplate.set(t, (byTemplate.get(t) ?? 0) + 1);
    const c = byCompany.get(p.company ?? "") ?? Object.fromEntries(PLAN_STATES.map((s) => [s, 0]));
    c[p.state]++;
    byCompany.set(p.company ?? "", c);
  }
  const row = (p: ResolvedPlan) => ({
    employee: p.subject, name: p.subjectLabel, code: p.employeeCode, company: org.unit(p.company)?.name ?? null, department: org.unit(p.department)?.name ?? null, state: p.state,
    templates: [...new Set(p.segments.flatMap((s) => s.plans.map((x) => x.templateVersionId ?? x.templateCode)))],
    reasons: [...new Set([...p.reasons, ...p.lifecycle.flags, ...p.segments.flatMap((s) => s.reasons)])].slice(0, 8),
    candidates: p.segments.flatMap((s) => s.candidates).slice(0, 6),
  });
  // Each list a page at a time with its exact total (A5): ?state=CONFLICT&page=2 pages through one of them.
  const list = (s: string) => {
    const all = plans.filter((p) => p.state === s).sort((a, b) => a.subjectLabel.localeCompare(b.subjectLabel) || a.subject.localeCompare(b.subject));
    const pg = pageOf(String(q.state ?? "") === s ? (q as Record<string, unknown>) : {});
    return paged(all.slice(pg.skip, pg.skip + pg.pageSize).map(row), all.length, pg);
  };
  const rules = await DpmsPlanAssignment.countDocuments({ tenant: tenant(), status: "ACTIVE", ...(await scopeQuery(acc, "assignment.view", org, { selfField: "target" })) });
  const pending = await DpmsPlanAssignment.countDocuments({ tenant: tenant(), status: "PENDING_APPROVAL", ...(await scopeQuery(acc, "assignment.view", org, { selfField: "target" })) });
  return {
    period, people: plans.length, byState, activeRules: rules, pendingRules: pending,
    byTemplate: [...byTemplate].map(([template, people]) => ({ template, people })).sort((a, b) => b.people - a.people),
    byCompany: [...byCompany].map(([company, states]) => ({ company: org.unit(company)?.name ?? "—", states })),
    conflicts: list("CONFLICT"), unassigned: list("UNASSIGNED"), excluded: list("EXCLUDED"), blocked: list("BLOCKED"), provisional: list("PROVISIONAL"),
    ms: Date.now() - started,
  };
}

/* ── Frozen plans ─────────────────────────────────────────────────────────── */

/** A company's time zone (Task 07 A1): its policy's, else its HRMS record's, else the group's home. */
export async function zoneOfCompany(company: string | null): Promise<string> {
  const { resolveFor } = await import("../policy/service.js");
  const { DpmsOrgUnit } = await import("../../../models/dpms/orgModels.js");
  const unit = company ? await DpmsOrgUnit.findOne({ tenant: tenant(), _id: company }).lean() : null;
  return (await resolveFor((unit as never) ?? null, new Date())).config.general.timeZone || "Asia/Dubai";
}

/**
 * Freezes a person's plan for a period with every reference it came from and a hash. Only a usable plan is frozen
 * (resolved, or provisional where every template allows provisional history). A plan already frozen is never
 * replaced silently: superseding needs a reason, and after the period has ended a verified historical-change approval.
 */
export async function freezePlan(acc: Access, input: { employee?: unknown; from?: unknown; to?: unknown; reason?: unknown; supersede?: unknown; historicalApprovalId?: unknown }) {
  if (!isId(input.employee)) throw httpError("Pick the person");
  const period = periodOf(input);
  const employee = String(input.employee);
  const scope = await employeeScope(employee, startOfDubaiDay(period.from));
  if (!(await covers(acc, "assignment.assign", scope))) { await denied(acc, "plan.freeze", { employee }); throw httpError("You do not have permission to freeze plans there", 403); }
  if (scope.employee && acc.principal.employee?.id === employee) { await denied(acc, "plan.freeze_self", { employee }); throw httpError("Nobody freezes their own plan", 403); }
  const reason = reasonOf(input.reason, 10);
  const emp = await DpmsEmployee.findOne({ _id: employee, tenant: tenant() }).lean();
  if (!emp) throw httpError("Not found", 404);
  // Task 07 A1: the person's company's time zone decides the period's days and whether it has ended.
  const zone = await zoneOfCompany(emp.company ? String(emp.company) : null);
  const ctx = await new PlanContext(period, { timeZone: zone }).load([employee]);
  const plan = await resolveEmployee(ctx, emp);
  if (!["RESOLVED", "PROVISIONAL"].includes(plan.state)) throw httpError(`The plan is ${plan.state.toLowerCase().replace("_", " ")}: fix it before freezing`, 409, { reasons: [...plan.reasons, ...plan.segments.flatMap((s) => s.reasons)] });
  if (plan.state === "PROVISIONAL") {
    const versions = await DpmsTemplateVersion.find({ tenant: tenant(), versionId: { $in: plan.references.templateVersions } }).select("requirements versionId").lean();
    const strict = versions.filter((v) => !v.requirements?.allowProvisionalHistory);
    if (strict.length) throw httpError(`The organization history is provisional and ${strict.map((v) => v.versionId).join(", ")} doesn't allow that: confirm the history first`, 409, { reasons: plan.lifecycle.flags });
  }
  const current = await DpmsPlanSnapshot.findOne({ tenant: tenant(), subject: emp._id, periodFrom: period.from, periodTo: period.to, current: true }).lean();
  let hist = "";
  if (current) {
    if (input.supersede !== true) throw httpError(`${current.snapshotId} is already the frozen plan for this period. A frozen plan is never replaced silently: supersede it explicitly, with a reason.`, 409);
    if (current.hash === plan.hash) throw httpError(`Nothing changed since ${current.snapshotId}`, 409);
    if (period.to < new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date())) {
      const used = await consumeHistorical(acc, { approvalId: input.historicalApprovalId, subjectType: "plan_assignment", subjectCode: emp.employeeCode || employee, day: period.from, usedFor: `re-freeze ${current.snapshotId}`, excluded: [current.createdByEmail] });
      if (!used.ok) { await denied(acc, "plan.refreeze", { snapshot: current.snapshotId, why: used.reason }); throw httpError(`The period has ended: replacing its frozen plan changes history and needs a verified historical-change approval. ${used.reason}.`, 403); }
      hist = used.approvalId;
    }
  }
  const snapshotId = `PS-${randomBytes(5).toString("hex").toUpperCase()}`;
  if (current) {
    const r = await DpmsPlanSnapshot.updateOne({ _id: current._id, current: true }, { $set: { current: false, supersededBy: snapshotId } });
    if (!r.modifiedCount) { if (hist) await releaseHistorical(hist); throw httpError("Somebody froze this plan at the same moment", 409); }
  }
  try {
    const s = await DpmsPlanSnapshot.create({
      tenant: tenant(), snapshotId, subjectType: "EMPLOYEE", subject: emp._id, subjectLabel: emp.name, company: scope.company ? oidOf(scope.company) : null, department: scope.department ? oidOf(scope.department) : null,
      scopeCompanies: [...new Set(plan.segments.map((g) => g.org?.company).filter((x): x is string => !!x))].map(oidOf),
      scopeDepartments: [...new Set(plan.segments.map((g) => g.org?.department).filter((x): x is string => !!x))].map(oidOf),
      periodFrom: period.from, periodTo: period.to, plan, hash: plan.hash, state: plan.state, knownAt: new Date(plan.knownAt), current: true,
      supersedes: current?.snapshotId ?? "", reason, historicalApprovalId: hist, createdByEmail: acc.principal.email,
    });
    await auditOf(acc, current ? "plan.refrozen" : "plan.frozen", "plan_snapshot", String(s._id), current ? { snapshot: current.snapshotId, hash: current.hash } : null, { snapshot: snapshotId, employee: emp.name, period: `${period.from} to ${period.to}`, state: plan.state, hash: plan.hash, templates: plan.references.templateVersions.join(", "), historicalApproval: hist || null }, reason, snapshotId);
    return { snapshotId, hash: plan.hash, state: plan.state, supersedes: current?.snapshotId ?? null };
  } catch (e) {
    if (current) await DpmsPlanSnapshot.updateOne({ _id: current._id }, { $set: { current: true, supersededBy: "" } });
    if (hist) await releaseHistorical(hist);
    if ((e as { code?: number }).code === 11000) throw httpError("Somebody froze this plan at the same moment", 409);
    throw e;
  }
}

/**
 * A frozen plan is read by who covered the person where the frozen plan says they sat (A6): its own segments, as
 * frozen, at their dates. A later transfer or reorganization doesn't change who may read an old frozen plan.
 */
async function loadSnapshot(acc: Access, id: string) {
  const s = isId(id) ? await DpmsPlanSnapshot.findOne({ _id: id, tenant: tenant() }).lean() : await DpmsPlanSnapshot.findOne({ tenant: tenant(), snapshotId: id }).lean();
  if (!s) throw httpError("Not found", 404);
  const frozen = s.plan as ResolvedPlan;
  const slices = frozen.segments.filter((g) => g.org).map((g) => ({ from: startOfDubaiDay(g.from), company: g.org!.company, department: g.org!.department }));
  await requirePlan(acc, String(s.subject), { from: s.periodFrom, to: s.periodTo }, slices.length ? slices : undefined);
  return s;
}
export async function getSnapshot(acc: Access, id: string) {
  const s = await loadSnapshot(acc, id);
  return { ...s, plan: await redact(acc, s.plan as ResolvedPlan) };
}
export async function listSnapshots(acc: Access, q: Record<string, unknown>) {
  const org = await new OrgAt().load();
  const filter: Record<string, unknown> = { tenant: tenant(), $and: [{ $or: [
    await scopeQuery(acc, "plan.view", org, { selfField: "subject", companyField: "scopeCompanies", departmentField: "scopeDepartments", noGroupWide: true }),
    await scopeQuery(acc, "plan.view", org, { selfField: "subject", noGroupWide: true }),
  ] }] };
  if (isId(q.employee)) filter.subject = oidOf(String(q.employee));
  const pg = pageOf(q);
  const [items, total] = await Promise.all([DpmsPlanSnapshot.find(filter).sort({ createdAt: -1, _id: -1 }).skip(pg.skip).limit(pg.pageSize).select("-plan").lean(), DpmsPlanSnapshot.countDocuments(filter)]);
  return paged(items, total, pg);
}

/**
 * Rebuilds a frozen plan as DPMS knew things when it was frozen, and compares: the same hash means it reproduces
 * exactly. Also says whether the plan would differ today (the frozen one still stands).
 */
export async function reproduceSnapshot(acc: Access, id: string) {
  const s = await loadSnapshot(acc, id);
  const emp = await DpmsEmployee.findOne({ _id: s.subject, tenant: tenant() }).lean();
  if (!emp) throw httpError("The person is no longer in DPMS", 409);
  const period = { from: s.periodFrom, to: s.periodTo };
  const [asKnown, today] = await Promise.all([
    new PlanContext(period, { knownAt: s.knownAt }).load([String(s.subject)]).then((c) => resolveEmployee(c, emp)),
    new PlanContext(period).load([String(s.subject)]).then((c) => resolveEmployee(c, emp)),
  ]);
  const frozen = s.plan as ResolvedPlan;
  const diff = (a: ResolvedPlan, b: ResolvedPlan) => {
    const out: string[] = [];
    if (a.state !== b.state) out.push(`state ${a.state} → ${b.state}`);
    for (const k of ["templateVersions", "kpiVersions", "policies", "assignmentRules", "overrides", "orgAssignments"] as const) {
      if (JSON.stringify([...a.references[k]].sort()) !== JSON.stringify([...b.references[k]].sort())) out.push(`${k}: ${a.references[k].join(", ") || "none"} → ${b.references[k].join(", ") || "none"}`);
    }
    if (a.lifecycle.employmentStatus !== b.lifecycle.employmentStatus) out.push(`employment status ${a.lifecycle.employmentStatus} → ${b.lifecycle.employmentStatus} (HRMS keeps no dated status, DEP-05)`);
    return out;
  };
  return {
    snapshotId: s.snapshotId, hash: s.hash,
    reproduces: asKnown.hash === s.hash, reproducedHash: asKnown.hash, differences: asKnown.hash === s.hash ? [] : diff(frozen, asKnown),
    todayHash: today.hash, wouldDifferToday: today.hash !== s.hash, todayDifferences: today.hash === s.hash ? [] : diff(frozen, today),
  };
}

/** Plan history: the audit of templates, assignments, overrides and frozen plans in the reader's scope. */
export async function scorecardAudit(acc: Access, q: Record<string, unknown>) {
  if (!acc.bypass && !acc.has("template.history")) { await denied(acc, "template.history", { what: "scorecard audit" }); throw httpError("You do not have permission to read plan history", 403); }
  const filter: Record<string, unknown> = { tenant: tenant(), entityType: { $in: ["template", "plan_assignment", "plan_override", "plan_snapshot"] } };
  if (q.entityType) filter.entityType = String(q.entityType);
  if (q.correlation) filter.correlationId = String(q.correlation);
  const pg = pageOf(q);
  const page = async (f: Record<string, unknown>) => {
    const [items, total] = await Promise.all([DpmsAudit.find(f).sort({ at: -1, _id: -1 }).skip(pg.skip).limit(pg.pageSize).lean(), DpmsAudit.countDocuments(f)]);
    return paged(items, total, pg);
  };
  if (acc.bypass || acc.hasGroup("template.history")) return page(filter);
  // Company-scoped readers: only events whose record is in their scope, filtered in the database so the page and the
  // total are exact (A5).
  const org = await new OrgAt().load();
  const scope = await scopeQuery(acc, "template.history", org);
  const [a, o, s] = await Promise.all([
    DpmsPlanAssignment.distinct("_id", { tenant: tenant(), ...scope }), DpmsPlanOverride.distinct("_id", { tenant: tenant(), ...scope }), DpmsPlanSnapshot.distinct("_id", { tenant: tenant(), ...scope }),
  ]);
  const ok = new Set([...a, ...o, ...s].map(String));
  const tpl = await DpmsTemplateVersion.find({ tenant: tenant() }).select("_id ownerScopeType ownerScope").lean();
  for (const t of tpl) if (await covers(acc, "template.history", t.ownerScopeType === "GROUP" || !t.ownerScope ? { company: null, department: null } : t.ownerScopeType === "COMPANY" ? { company: String(t.ownerScope), department: null } : { company: null, department: String(t.ownerScope) })) ok.add(String(t._id));
  return page({ ...filter, entityId: { $in: [...ok] } });
}
