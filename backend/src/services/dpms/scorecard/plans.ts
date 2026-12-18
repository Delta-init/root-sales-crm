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
import { OrgAt, audit as auditOf, covers, oidOf, scopeQuery, todayStart, type ScopeRef } from "./common.js";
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
async function requirePlan(acc: Access, employee: string, at: Date) {
  const scope = await employeeScope(employee, at);
  if (await covers(acc, "plan.view", scope, at)) return scope;
  await denied(acc, "plan.view", { employee }).catch(() => undefined);
  throw httpError("Not found", 404);
}

/** One person's plan for a period, with the rules, overrides and frozen plans behind it. */
export async function employeePlan(acc: Access, employeeId: string, q: { from?: unknown; to?: unknown; knownAt?: unknown }) {
  if (!isId(employeeId)) throw httpError("Not found", 404);
  const period = periodOf(q);
  await requirePlan(acc, employeeId, startOfDubaiDay(period.from));
  const emp = await DpmsEmployee.findOne({ _id: employeeId, tenant: tenant() }).lean();
  if (!emp) throw httpError("Not found", 404);
  const knownAt = q.knownAt ? new Date(String(q.knownAt)) : null;
  const ctx = await new PlanContext(period, { knownAt: knownAt && !Number.isNaN(knownAt.getTime()) ? knownAt : null }).load([employeeId]);
  const plan = await resolveEmployee(ctx, emp);
  const ruleIds = plan.references.assignmentRules;
  const [rules, overrides, snapshots] = await Promise.all([
    DpmsPlanAssignment.find({ tenant: tenant(), $or: [{ versionId: { $in: ruleIds } }, { targetType: "EMPLOYEE", target: emp._id }] }).sort({ recordedAt: -1 }).limit(100).lean(),
    DpmsPlanOverride.find({ tenant: tenant(), $or: [{ versionId: { $in: plan.references.overrides } }, { layer: "EMPLOYEE", target: emp._id }] }).sort({ recordedAt: -1 }).limit(100).lean(),
    DpmsPlanSnapshot.find({ tenant: tenant(), subject: emp._id }).sort({ createdAt: -1 }).limit(50).select("-plan").lean(),
  ]);
  return { plan, rules, overrides, snapshots };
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
export async function coverage(acc: Access, q: { from?: unknown; to?: unknown; company?: unknown; department?: unknown; limit?: unknown }) {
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
  const limit = Math.min(Number(q.limit) || 200, 2000);
  const row = (p: ResolvedPlan) => ({
    employee: p.subject, name: p.subjectLabel, code: p.employeeCode, company: org.unit(p.company)?.name ?? null, department: org.unit(p.department)?.name ?? null, state: p.state,
    templates: [...new Set(p.segments.flatMap((s) => s.plans.map((x) => x.templateVersionId ?? x.templateCode)))],
    reasons: [...new Set([...p.reasons, ...p.lifecycle.flags, ...p.segments.flatMap((s) => s.reasons)])].slice(0, 8),
    candidates: p.segments.flatMap((s) => s.candidates).slice(0, 6),
  });
  const list = (s: string) => plans.filter((p) => p.state === s).slice(0, limit).map(row);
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
  const ctx = await new PlanContext(period).load([employee]);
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
    if (period.to < new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(todayStart())) {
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

async function loadSnapshot(acc: Access, id: string) {
  const s = isId(id) ? await DpmsPlanSnapshot.findOne({ _id: id, tenant: tenant() }).lean() : await DpmsPlanSnapshot.findOne({ tenant: tenant(), snapshotId: id }).lean();
  if (!s) throw httpError("Not found", 404);
  await requirePlan(acc, String(s.subject), startOfDubaiDay(s.periodFrom));
  return s;
}
export const getSnapshot = loadSnapshot;
export async function listSnapshots(acc: Access, q: Record<string, unknown>) {
  const org = await new OrgAt().load();
  const filter: Record<string, unknown> = { tenant: tenant(), ...(await scopeQuery(acc, "plan.view", org, { selfField: "subject" })) };
  if (isId(q.employee)) filter.subject = oidOf(String(q.employee));
  return DpmsPlanSnapshot.find(filter).sort({ createdAt: -1 }).limit(500).select("-plan").lean();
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
  const rows = await DpmsAudit.find(filter).sort({ at: -1 }).limit(Math.min(Number(q.limit) || 300, 1000)).lean();
  if (acc.bypass || acc.hasGroup("template.history")) return rows;
  // Company-scoped readers: only events whose record is in their scope.
  const org = await new OrgAt().load();
  const scope = await scopeQuery(acc, "template.history", org);
  const [a, o, s] = await Promise.all([
    DpmsPlanAssignment.distinct("_id", { tenant: tenant(), ...scope }), DpmsPlanOverride.distinct("_id", { tenant: tenant(), ...scope }), DpmsPlanSnapshot.distinct("_id", { tenant: tenant(), ...scope }),
  ]);
  const ok = new Set([...a, ...o, ...s].map(String));
  const tpl = await DpmsTemplateVersion.find({ tenant: tenant() }).select("_id ownerScopeType ownerScope").lean();
  for (const t of tpl) if (await covers(acc, "template.history", t.ownerScopeType === "GROUP" || !t.ownerScope ? { company: null, department: null } : t.ownerScopeType === "COMPANY" ? { company: String(t.ownerScope), department: null } : { company: null, department: String(t.ownerScope) })) ok.add(String(t._id));
  return rows.filter((r) => ok.has(String(r.entityId)));
}
