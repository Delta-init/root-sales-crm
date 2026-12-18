/**
 * DPMS Task 06: target and weight overrides. An override changes, for a company, a department, a permanent team or
 * one person, for a while (it always expires), one KPI's target in a template, or the template's whole set of
 * weights. It is requested by one person and approved by another; nobody requests or approves a change to their own
 * plan. It never changes the published KPI or template: plans show the template's value, the inherited value, the
 * override and the final one. Weights are re-validated against the policy on every request and approval, and again
 * when plans resolve. Overlapping overrides are refused; any ambiguity left blocks the plan.
 */
import { randomBytes } from "node:crypto";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";
import { DpmsEmployee } from "../../../models/dpms/peopleModels.js";
import { DpmsKpiVersion } from "../../../models/dpms/kpiModels.js";
import { DpmsPlanOverride, OVERRIDE_LAYERS, type IDpmsPlanOverride } from "../../../models/dpms/scorecardModels.js";
import { DAY, httpError, isId, reasonOf, startOfDubaiDay, tenant } from "../data/common.js";
import { consumeHistorical, releaseHistorical } from "../approvals.js";
import { resolveFor } from "../policy/service.js";
import { scoringProblems } from "../kpi/scoring.js";
import { targetProblems, type TargetConfig } from "../kpi/targets.js";
import * as D from "../kpi/decimal.js";
import { OrgAt, audit as auditOf, covers, dayOf, employeeOrgAt, oidOf, pageOf, paged, scopeQuery, selfEmployee, todayStart, type ScopeRef } from "./common.js";
import { templateAt, weightProblems } from "./templates.js";

const audit = (acc: Access, action: string, v: { _id: unknown; versionId: string }, before: Record<string, unknown> | null, after: Record<string, unknown> | null, reason = "") =>
  auditOf(acc, action, "plan_override", String(v._id), before, after, reason, v.versionId);
const OPEN = ["PENDING", "APPROVED"];

export interface OverrideInput {
  layer?: unknown; target?: unknown; templateCode?: unknown; kind?: unknown; kpi?: unknown; targetConfig?: unknown;
  categoryWeights?: unknown; itemWeights?: unknown; validFrom?: unknown; validTo?: unknown; reason?: unknown;
}

/** The override's scope and the people it touches: refused if the actor is one of them. */
async function where(acc: Access, org: OrgAt, layer: string, target: string, at: Date): Promise<{ scope: ScopeRef; label: string; company: string | null; department: string | null; touchesSelf: boolean }> {
  const me = selfEmployee(acc);
  if (layer === "EMPLOYEE") {
    const e = await DpmsEmployee.findOne({ _id: target, tenant: tenant() }).select("name").lean();
    if (!e) throw httpError("Employee not found", 404);
    const o = await employeeOrgAt(target, at);
    if (!o) throw httpError(`${e.name} has no organization record in HRMS on ${dayOf(at)}`, 409);
    return { scope: { company: o.company, department: o.department, employee: target }, label: e.name, company: o.company, department: o.department, touchesSelf: me === target };
  }
  const u = org.unit(target);
  if (!u) throw httpError("Unit not found", 404);
  if (layer === "TEAM" && (u.type !== "TEAM" || org.derivedTeam(target))) throw httpError("Only a permanent team can have an override; this team is derived from HRMS names (DEP-02)", 409);
  if (layer === "DEPARTMENT" && !["DEPARTMENT", "SUBDEPARTMENT"].includes(u.type)) throw httpError("That isn't a department");
  if (layer === "COMPANY" && u.type !== "COMPANY") throw httpError("That isn't a company");
  const company = layer === "COMPANY" ? target : org.companyOf(target, at);
  const department = layer === "DEPARTMENT" ? target : layer === "TEAM" ? org.chain(target, at).find((x) => ["DEPARTMENT", "SUBDEPARTMENT"].includes(org.unit(x)?.type ?? "")) ?? null : null;
  // An override for one's own company, department or team changes one's own targets too.
  let touchesSelf = false;
  if (me) {
    const mine = await employeeOrgAt(me, new Date());
    touchesSelf = !!mine && (layer === "COMPANY" ? mine.company === target : layer === "TEAM" ? false : !!mine.department && org.chain(mine.department, new Date()).includes(target));
  }
  return { scope: { company, department }, label: u.name, company, department, touchesSelf };
}

/** Checks an override against the template version it applies to (its first day's). */
async function validate(org: OrgAt, v: Pick<IDpmsPlanOverride, "templateCode" | "kind" | "kpi" | "targetConfig" | "categoryWeights" | "itemWeights" | "validFrom" | "validTo">, company: string | null, department: string | null) {
  const t = await templateAt(v.templateCode, v.validFrom);
  if (!t) throw httpError(`Template ${v.templateCode} has no published version in force on ${dayOf(v.validFrom)}`, 422);
  const later = await templateAt(v.templateCode, new Date(v.validTo.getTime() - 1));
  if (later && later.versionId !== t.versionId) throw httpError(`${t.versionId} is replaced by ${later.versionId} before the override ends: make one override per template version`, 422);
  if (t.ownerScopeType === "COMPANY" && t.ownerScope && company !== String(t.ownerScope)) throw httpError(`${t.versionId} belongs to another company`, 422);
  if (t.ownerScopeType === "DEPARTMENT" && t.ownerScope && !(department && org.chain(department, v.validFrom).includes(String(t.ownerScope)))) throw httpError(`${t.versionId} belongs to another department`, 422);
  const problems: string[] = [];
  if (v.kind === "TARGET") {
    const item = t.items.find((i) => i.kpi === v.kpi);
    if (!item) throw httpError(`${v.kpi} isn't in ${t.versionId}`, 422);
    const pin = t.kpiPins.find((p) => p.kpi === v.kpi);
    const k = pin ? await DpmsKpiVersion.findOne({ tenant: tenant(), versionId: pin.versionId }).lean() : null;
    if (!k) throw httpError(`${t.versionId}'s pinned version of ${v.kpi} wasn't found`, 409);
    problems.push(...targetProblems(v.targetConfig, k.direction).map((p) => p.message));
    const tc = v.targetConfig as TargetConfig | null;
    const zero = !!tc && ["FIXED", "PERCENTAGE", "MIN_THRESHOLD", "MAX_THRESHOLD"].includes(tc.type) && !!D.tryDec(tc.value) && D.isZeroDec(D.tryDec(tc.value)!);
    if (tc) problems.push(...scoringProblems(k.scoring, { direction: k.direction, targetType: tc.type, targetIsZero: zero }).map((p) => `With this target, ${v.kpi}'s scoring is invalid: ${p.message}`));
  } else {
    const cats = new Map(v.categoryWeights.map((c) => [c.key, c.weight]));
    const items = new Map(v.itemWeights.map((i) => [i.kpi, i.weight]));
    if ([...cats.keys()].sort().join() !== t.categories.map((c) => c.key).sort().join() || [...items.keys()].sort().join() !== t.items.map((i) => i.kpi).sort().join()) {
      throw httpError(`A weight override gives every category and KPI of ${t.versionId} its weight, no more and no fewer`, 422);
    }
    const policy = await resolveFor(company ? org.unit(company) : null, v.validFrom);
    problems.push(...weightProblems(t.categories.map((c) => ({ key: c.key, weight: cats.get(c.key) })), t.items.map((i) => ({ kpi: i.kpi, category: i.category, weight: items.get(i.kpi), mandatory: i.mandatory })), policy.config.weightage).map((p) => p.message));
  }
  if (problems.length) throw httpError("The override is invalid", 422, { problems });
  return t;
}

const overlapFilter = (v: Pick<IDpmsPlanOverride, "layer" | "target" | "templateCode" | "kind" | "kpi" | "validFrom" | "validTo">) => ({
  tenant: tenant(), layer: v.layer, target: v.target, templateCode: v.templateCode, kind: v.kind, ...(v.kind === "TARGET" ? { kpi: v.kpi } : {}),
  status: { $in: OPEN }, validFrom: { $lt: v.validTo }, validTo: { $gt: v.validFrom },
});

export async function requestOverride(acc: Access, input: OverrideInput) {
  const org = await new OrgAt().load();
  const layer = String(input.layer ?? "").toUpperCase();
  if (!OVERRIDE_LAYERS.includes(layer as never)) throw httpError(`The level is one of ${OVERRIDE_LAYERS.join(", ")}`);
  if (!isId(input.target)) throw httpError("Pick who or what it is for");
  const kind = input.kind === "WEIGHT" ? "WEIGHT" : input.kind === "TARGET" ? "TARGET" : null;
  if (!kind) throw httpError("The kind is TARGET or WEIGHT");
  const fromDay = String(input.validFrom ?? ""), toDay = String(input.validTo ?? "");
  if (!DAY.test(fromDay)) throw httpError("Give the first day it applies, YYYY-MM-DD");
  if (!DAY.test(toDay)) throw httpError("Every override expires: give the last day it applies, YYYY-MM-DD");
  if (toDay < fromDay) throw httpError("The last day can't be before the first");
  const validFrom = startOfDubaiDay(fromDay), validTo = new Date(startOfDubaiDay(toDay).getTime() + 86_400_000);
  const reason = reasonOf(input.reason, 10);
  const w = await where(acc, org, layer, String(input.target), validFrom);
  if (!(await covers(acc, "override.manage", w.scope, validFrom))) { await denied(acc, "override.manage", { layer, target: w.label }); throw httpError("You do not have permission to request overrides there", 403); }
  if (w.touchesSelf) { await denied(acc, "override.self", { layer, target: w.label }); throw httpError("Nobody changes their own targets or weights", 403); }
  const str = (x: unknown, n = 40) => String(x ?? "").trim().slice(0, n);
  const v = {
    layer: layer as IDpmsPlanOverride["layer"], target: oidOf(String(input.target)), templateCode: str(input.templateCode, 51).toUpperCase(), kind: kind as IDpmsPlanOverride["kind"],
    kpi: kind === "TARGET" ? str(input.kpi, 51).toUpperCase() : "", targetConfig: kind === "TARGET" ? (input.targetConfig ?? null) : null,
    categoryWeights: kind === "WEIGHT" ? ((input.categoryWeights as { key?: unknown; weight?: unknown }[]) ?? []).map((c) => ({ key: str(c.key, 31).toUpperCase(), weight: str(c.weight, 20) })) : [],
    itemWeights: kind === "WEIGHT" ? ((input.itemWeights as { kpi?: unknown; weight?: unknown }[]) ?? []).map((i) => ({ kpi: str(i.kpi, 51).toUpperCase(), weight: str(i.weight, 20) })) : [],
    validFrom, validTo,
  };
  const t = await validate(org, v, w.company, w.department);
  const clash = await DpmsPlanOverride.findOne(overlapFilter(v)).select("versionId").lean();
  if (clash) throw httpError(`${clash.versionId} already overrides this for some of those days: overrides can't overlap. Revoke it first.`, 409);
  const overrideId = `OV-${randomBytes(5).toString("hex").toUpperCase()}`;
  const doc = await DpmsPlanOverride.create({
    tenant: tenant(), overrideId, revision: 1, versionId: `${overrideId}-R1`, ...v, targetLabel: w.label,
    company: w.company ? oidOf(w.company) : null, department: w.department ? oidOf(w.department) : null,
    status: "PENDING", reason, requestedByEmail: acc.principal.email, recordedAt: new Date(),
  });
  // Concurrency: of two overlapping requests written at once, the earlier stands.
  const earlier = await DpmsPlanOverride.findOne({ ...overlapFilter(v), _id: { $lt: doc._id } }).select("versionId").lean();
  if (earlier) {
    await DpmsPlanOverride.updateOne({ _id: doc._id }, { $set: { status: "CANCELLED", inactiveFrom: new Date(), closeReason: `${earlier.versionId} was recorded first` } });
    throw httpError(`${earlier.versionId} was requested for the same thing at the same moment`, 409);
  }
  await audit(acc, "override.requested", doc, null, { override: doc.versionId, layer, target: w.label, template: t.versionId, kind, kpi: v.kpi || null, target_: kind === "TARGET" ? JSON.stringify(v.targetConfig) : null, weights: kind === "WEIGHT" ? JSON.stringify(v.itemWeights) : null, from: fromDay, to: toDay }, reason);
  return doc.toObject();
}

async function loadOverride(acc: Access, id: string, permission: string) {
  const v = isId(id) ? await DpmsPlanOverride.findOne({ _id: id, tenant: tenant() }).lean() : await DpmsPlanOverride.findOne({ tenant: tenant(), versionId: id }).lean();
  if (!v) throw httpError("Override not found", 404);
  const scope: ScopeRef = { company: v.company ? String(v.company) : null, department: v.department ? String(v.department) : null, ...(v.layer === "EMPLOYEE" ? { employee: String(v.target) } : {}) };
  if (!(await covers(acc, "override.manage", scope)) && !(await covers(acc, "override.approve", scope)) && !(await covers(acc, "plan.view", scope))) throw httpError("Override not found", 404);
  if (!(await covers(acc, permission, scope))) { await denied(acc, permission, { override: v.versionId }); throw httpError("You do not have permission to do this for this override", 403); }
  return v;
}

/**
 * Approval by a second person, never the requester and never someone whose own targets it changes. A start in the
 * past needs a verified historical-change approval, consumed here.
 */
export async function decideOverride(acc: Access, id: string, input: { decision?: unknown; note?: unknown; historicalApprovalId?: unknown }) {
  const v = await loadOverride(acc, id, "override.approve");
  if (v.status !== "PENDING") throw httpError(`It is ${v.status.toLowerCase()}: only a pending override is decided`, 409);
  const note = reasonOf(input.note, 10);
  const org = await new OrgAt().load();
  const w = await where(acc, org, v.layer, String(v.target), v.validFrom);
  if (v.requestedByEmail.toLowerCase() === acc.principal.email.toLowerCase() || w.touchesSelf) {
    await denied(acc, "override.self_approve", { override: v.versionId });
    throw httpError("Whoever requested an override, or anyone whose own targets it changes, can't approve it", 403);
  }
  if (input.decision !== "approve" && input.decision !== "reject") throw httpError("The decision is approve or reject");
  const now = new Date();
  if (input.decision === "reject") {
    const r = await DpmsPlanOverride.updateOne({ _id: v._id, status: "PENDING" }, { $set: { status: "REJECTED", approvedByEmail: acc.principal.email, approvedAt: now, approvalNote: note, inactiveFrom: now } });
    if (!r.modifiedCount) throw httpError("It changed at the same moment", 409);
    await audit(acc, "override.rejected", v, { status: "PENDING" }, { status: "REJECTED" }, note);
    return { status: "REJECTED" };
  }
  await validate(org, v, v.company ? String(v.company) : null, v.department ? String(v.department) : null);
  const clash = await DpmsPlanOverride.findOne({ ...overlapFilter(v), status: "APPROVED", _id: { $ne: v._id } }).select("versionId").lean();
  if (clash) throw httpError(`${clash.versionId} now overrides the same thing on some of those days`, 409);
  let hist = "";
  if (v.validFrom < todayStart()) {
    const used = await consumeHistorical(acc, { approvalId: input.historicalApprovalId, subjectType: "plan_override", subjectCode: v.templateCode, day: dayOf(v.validFrom)!, usedFor: `approve ${v.versionId} from ${dayOf(v.validFrom)}`, excluded: [v.requestedByEmail] });
    if (!used.ok) { await denied(acc, "override.backdate", { override: v.versionId, why: used.reason }); throw httpError(`An override starting in the past changes history: it needs a verified historical-change approval for ${v.templateCode}. ${used.reason}.`, 403); }
    hist = used.approvalId;
  }
  const r = await DpmsPlanOverride.updateOne({ _id: v._id, status: "PENDING" }, { $set: { status: "APPROVED", approvedByEmail: acc.principal.email, approvedAt: now, approvalNote: note, activeFrom: now, historicalApprovalId: hist } });
  if (!r.modifiedCount) { if (hist) await releaseHistorical(hist); throw httpError("It changed at the same moment", 409); }
  await audit(acc, "override.approved", v, { status: "PENDING" }, { status: "APPROVED", historicalApproval: hist || null }, note);
  return { status: "APPROVED" };
}

/** Stops an approved override applying from now (frozen plans keep it), or withdraws a pending one. */
export async function revokeOverride(acc: Access, id: string, input: { reason?: unknown }) {
  const v = await loadOverride(acc, id, "override.manage");
  const reason = reasonOf(input.reason, 10);
  if (!OPEN.includes(v.status)) throw httpError(`It is ${v.status.toLowerCase()} already`, 409);
  const status = v.status === "PENDING" ? "CANCELLED" : "REVOKED";
  const r = await DpmsPlanOverride.updateOne({ _id: v._id, status: v.status }, { $set: { status, inactiveFrom: new Date(), closedByEmail: acc.principal.email, closeReason: reason } });
  if (!r.modifiedCount) throw httpError("It changed at the same moment", 409);
  await audit(acc, status === "REVOKED" ? "override.revoked" : "override.withdrawn", v, { status: v.status }, { status }, reason);
  return { status };
}

export async function listOverrides(acc: Access, q: Record<string, unknown>) {
  const org = await new OrgAt().load();
  const perm = acc.bypass || acc.has("override.manage") ? "override.manage" : acc.has("override.approve") ? "override.approve" : "plan.view";
  const filter: Record<string, unknown> = { tenant: tenant(), ...(await scopeQuery(acc, perm, org, { selfField: "target" })) };
  if (q.status) filter.status = String(q.status);
  if (q.templateCode) filter.templateCode = String(q.templateCode).toUpperCase();
  if (isId(q.target)) filter.target = oidOf(String(q.target));
  const now = new Date();
  const pg = pageOf(q);
  const [items, total] = await Promise.all([DpmsPlanOverride.find(filter).sort({ recordedAt: -1, _id: -1 }).skip(pg.skip).limit(pg.pageSize).lean(), DpmsPlanOverride.countDocuments(filter)]);
  return paged(items.map((v) => ({ ...v, expired: v.validTo <= now })), total, pg);
}
