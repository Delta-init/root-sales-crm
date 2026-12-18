/**
 * DPMS Task 06: the assignment engine. A rule says that a published template applies to a target (a person, a
 * permanent team, a designation, a department, a company or the group) from a day, until a day. Rules are records:
 * never edited, never deleted. Ending one writes a new revision and closes the old; a pending one is approved by a
 * second person or rejected. Bulk assignment is previewed first (affected people, conflicts, exclusions, the
 * unassigned) and committed all-or-nothing against the same state.
 */
import { createHash, randomBytes } from "node:crypto";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";
import { DpmsAssignment, DpmsDesignation, DpmsEmployee } from "../../../models/dpms/peopleModels.js";
import { DpmsAssignmentBatch, DpmsPlanAssignment, type IDpmsPlanAssignment, type IDpmsTemplateVersion } from "../../../models/dpms/scorecardModels.js";
import { DAY, httpError, isId, reasonOf, startOfDubaiDay, tenant } from "../data/common.js";
import { consumeHistorical, releaseHistorical } from "../approvals.js";
import * as D from "../kpi/decimal.js";
import { OrgAt, audit as auditOf, covers, dayOf, oidOf, pageOf, paged, scopeQuery, selfEmployee, todayStart, weightOf, type ScopeRef } from "./common.js";
import { templateAt } from "./templates.js";
import { resolveMany, type PlanState, type ResolvedPlan } from "./resolve.js";

const audit = (acc: Access, action: string, a: { _id: unknown; versionId: string }, before: Record<string, unknown> | null, after: Record<string, unknown> | null, reason = "") =>
  auditOf(acc, action, "plan_assignment", String(a._id), before, after, reason, a.versionId);

/** Which targets a template of each level may be assigned to. */
const TARGETS_FOR_LEVEL: Record<string, string[]> = {
  EMPLOYEE: ["EMPLOYEE", "TEAM", "DESIGNATION", "DEPARTMENT", "COMPANY", "GROUP"],
  TEAM: ["TEAM", "DEPARTMENT", "COMPANY", "GROUP"],
  DEPARTMENT: ["DEPARTMENT", "COMPANY", "GROUP"],
  COMPANY: ["COMPANY", "GROUP"],
  GROUP: ["GROUP"],
};
const OPEN = ["ACTIVE", "PENDING_APPROVAL"];

export interface AssignInput {
  templateCode?: unknown; targetType?: unknown; target?: unknown; company?: unknown; role?: unknown; allocationPercent?: unknown; sharedMetrics?: unknown;
  validFrom?: unknown; validTo?: unknown; reason?: unknown; historicalApprovalId?: unknown;
}
interface Described { target: string | null; label: string; scope: ScopeRef; company: string | null; department: string | null }

/** "Last day it applies" (inclusive) in, the exclusive end stored. */
const endAfter = (day: string) => new Date(startOfDubaiDay(day).getTime() + 86_400_000);
function dates(input: AssignInput) {
  const from = String(input.validFrom ?? "");
  if (!DAY.test(from)) throw httpError("Give the first day it applies, YYYY-MM-DD");
  const to = input.validTo ? String(input.validTo) : null;
  if (to && !DAY.test(to)) throw httpError("Give the last day it applies, YYYY-MM-DD, or leave it open");
  if (to && to < from) throw httpError("The last day can't be before the first");
  return { fromDay: from, validFrom: startOfDubaiDay(from), validTo: to ? endAfter(to) : null };
}

/** Checks one target, batch-friendly: what it is, where it belongs, and that the actor may assign there. */
async function describeTargets(acc: Access, org: OrgAt, type: string, ids: (string | null)[], at: Date, company: string | null, permission: string): Promise<Map<string | null, Described | { error: string; status: number }>> {
  const out = new Map<string | null, Described | { error: string; status: number }>();
  const fail = (id: string | null, error: string, status = 422) => out.set(id, { error, status });
  const allow = async (id: string | null, d: Described) => {
    if (await covers(acc, permission, d.scope, at)) out.set(id, d);
    else { fail(id, "You do not have permission to assign there", 403); await denied(acc, permission, { target: `${type} ${d.label}` }).catch(() => undefined); }
  };
  if (type === "CADRE") { for (const id of ids) fail(id, "Cadres can't be assigned: no cadre master exists yet (DEP-04)"); return out; }
  if (type === "GROUP") { await allow(null, { target: null, label: "Group", scope: { company: null, department: null }, company: null, department: null }); return out; }
  if (type === "EMPLOYEE") {
    const valid = ids.filter(isId) as string[];
    const emps = new Map((await DpmsEmployee.find({ tenant: tenant(), _id: { $in: valid.map(oidOf) } }).select("name company").lean()).map((e) => [String(e._id), e]));
    const hrms = await DpmsAssignment.find({ tenant: tenant(), employee: { $in: valid.map(oidOf) }, supersededAt: null, primary: true, validFrom: { $lte: at }, $or: [{ validTo: null }, { validTo: { $gt: at } }] }).lean();
    const byEmp = new Map(hrms.map((h) => [String(h.employee), h]));
    const me = selfEmployee(acc);
    for (const id of ids) {
      const e = id ? emps.get(id) : null;
      if (!e) { fail(id, "Employee not found", 404); continue; }
      if (me && id === me) { fail(id, "Nobody assigns their own plan", 403); await denied(acc, "assignment.self", { employee: id }).catch(() => undefined); continue; }
      const h = byEmp.get(id!);
      if (!h) { fail(id, `${e.name} has no organization record in HRMS on ${dayOf(at)}: assign from a day they have one`, 409); continue; }
      await allow(id, { target: id, label: e.name, scope: { company: String(h.company), department: h.department ? String(h.department) : null, employee: id }, company: String(h.company), department: h.department ? String(h.department) : null });
    }
    return out;
  }
  if (type === "DESIGNATION") {
    const ds = new Map((await DpmsDesignation.find({ tenant: tenant(), _id: { $in: ids.filter(isId).map((x) => oidOf(x!)) } }).select("code name").lean()).map((d) => [String(d._id), d]));
    if (company && org.unit(company)?.type !== "COMPANY") { for (const id of ids) fail(id, "That isn't a company"); return out; }
    for (const id of ids) {
      const d = id ? ds.get(id) : null;
      if (!d) { fail(id, "Designation not found in the HRMS master", 404); continue; }
      await allow(id, { target: id, label: `${d.name}${company ? ` in ${org.unit(company)!.name}` : " (every company)"}`, scope: { company, department: null }, company, department: null });
    }
    return out;
  }
  for (const id of ids) {
    const u = org.unit(id);
    if (!u) { fail(id, "Unit not found", 404); continue; }
    if (type === "TEAM") {
      if (u.type !== "TEAM") { fail(id, "That isn't a team"); continue; }
      if (org.derivedTeam(id)) { fail(id, "This team is derived from HRMS names, not a permanent team ID (DEP-02): it can't carry a plan", 409); continue; }
    }
    if (type === "DEPARTMENT" && !["DEPARTMENT", "SUBDEPARTMENT"].includes(u.type)) { fail(id, "That isn't a department"); continue; }
    if (type === "COMPANY" && u.type !== "COMPANY") { fail(id, "That isn't a company"); continue; }
    const c = type === "COMPANY" ? id : org.companyOf(id!, at);
    const dept = type === "DEPARTMENT" ? id : type === "TEAM" ? org.chain(id!, at).find((x) => ["DEPARTMENT", "SUBDEPARTMENT"].includes(org.unit(x)?.type ?? "")) ?? null : null;
    await allow(id, { target: id, label: u.name, scope: { company: c, department: dept }, company: c, department: dept });
  }
  return out;
}

/** The template may be assigned there: a published version in force, the right level, and the template's own company. */
function templateFits(t: IDpmsTemplateVersion | null, code: string, type: string, d: Described, org: OrgAt, at: Date, role: string): string | null {
  if (!t) return `Template ${code} has no published version in force on ${dayOf(at)}`;
  if (t.demonstration?.is) return "A demonstration template is never assigned";
  if (!TARGETS_FOR_LEVEL[t.level]?.includes(type)) return `A ${t.level.toLowerCase()}-level template can't be assigned to a ${type.toLowerCase()}`;
  if (role === "ADDITIONAL" && (type !== "EMPLOYEE" || t.level !== "EMPLOYEE")) return "An additional responsibility is a person's own plan: assign it to the person";
  if (t.ownerScopeType === "COMPANY" && t.ownerScope) {
    if (d.company !== String(t.ownerScope)) return `${t.versionId} belongs to ${org.unit(String(t.ownerScope))?.name ?? "another company"}: it can't be assigned to another company or across companies`;
  }
  if (t.ownerScopeType === "DEPARTMENT" && t.ownerScope) {
    const inside = d.department && org.chain(d.department, at).includes(String(t.ownerScope));
    if (!inside) return `${t.versionId} belongs to ${org.unit(String(t.ownerScope))?.name ?? "one department"}: it can only be assigned inside it`;
  }
  return null;
}

// Rules clash only for plans at the same assessment level: an employee plan and a department plan for the same company
// are for different subjects.
const clashFilter = (type: string, target: string | null, role: string, templateCode: string, company: string | null, validFrom: Date, validTo: Date | null, level: string) => ({
  tenant: tenant(), targetType: type, target: target ? oidOf(target) : null, status: { $in: OPEN }, role, templateLevel: level,
  ...(role === "ADDITIONAL" ? { templateCode } : {}), ...(type === "DESIGNATION" ? { company: company ? oidOf(company) : null } : {}),
  ...(validTo ? { validFrom: { $lt: validTo } } : {}), $or: [{ validTo: null }, { validTo: { $gt: validFrom } }],
});

/**
 * Concurrency: after writing, any other open, overlapping rule for the same target and role written earlier wins;
 * this one is cancelled. Two simultaneous assignments can't both stand, and the outcome doesn't depend on timing.
 */
async function settle(created: IDpmsPlanAssignment[]): Promise<IDpmsPlanAssignment[]> {
  const lost: IDpmsPlanAssignment[] = [];
  for (const a of created) {
    const earlier = await DpmsPlanAssignment.findOne({ ...clashFilter(a.targetType, a.target ? String(a.target) : null, a.role, a.templateCode, a.company ? String(a.company) : null, a.validFrom, a.validTo, a.templateLevel), _id: { $lt: a._id } }).select("versionId").lean();
    if (earlier) lost.push(a);
  }
  if (lost.length) {
    const now = new Date();
    for (const a of lost) await DpmsPlanAssignment.updateOne({ _id: a._id }, { $set: { status: "CANCELLED", inactiveFrom: now, closeReason: "Another assignment for the same target was recorded first" } });
  }
  return lost;
}
async function activate(ids: unknown[]) {
  const now = new Date();
  await Promise.all(ids.map((id) => DpmsPlanAssignment.updateOne({ _id: id, status: "ACTIVE", activeFrom: null }, { $set: { activeFrom: now } })));
}

interface Prepared { doc: Partial<IDpmsPlanAssignment>; template: IDpmsTemplateVersion; needsApproval: boolean }

async function prepare(acc: Access, org: OrgAt, input: AssignInput, ids: (string | null)[]) {
  const templateCode = String(input.templateCode ?? "").trim().toUpperCase();
  const type = String(input.targetType ?? "").toUpperCase();
  const role = input.role === "ADDITIONAL" ? "ADDITIONAL" : "PRIMARY";
  const { fromDay, validFrom, validTo } = dates(input);
  const reason = reasonOf(input.reason, 10);
  const company = isId(input.company) ? String(input.company) : null;
  let allocationPercent: string | null = null;
  if (role === "ADDITIONAL") {
    const w = weightOf(input.allocationPercent);
    if (!w || D.isZeroDec(w) || D.cmp(w, D.HUNDRED) >= 0) throw httpError("An additional responsibility needs its share of the assessment: a percentage above 0 and below 100");
    allocationPercent = D.str(w);
  }
  const sharedMetrics = Array.isArray(input.sharedMetrics) ? [...new Set(input.sharedMetrics.map((m) => String(m).trim().toUpperCase()).filter(Boolean))] : [];
  if (sharedMetrics.length && role !== "ADDITIONAL") throw httpError("Only an additional responsibility can share metrics with the person's other plans");
  if (sharedMetrics.some((m) => !/^[A-Z][A-Z0-9_]{1,60}$/.test(m))) throw httpError("Shared metrics are metric codes");
  const t = await templateAt(templateCode, validFrom);
  const described = await describeTargets(acc, org, type, ids, validFrom, company, "assignment.assign");
  const ok: Prepared[] = [];
  const refused: { target: string | null; label: string; error: string; status: number }[] = [];
  for (const id of ids) {
    const d = described.get(id);
    if (!d) { refused.push({ target: id, label: String(id), error: "Unknown target type", status: 422 }); continue; }
    if ("error" in d) { refused.push({ target: id, label: String(id), error: d.error, status: d.status }); continue; }
    const why = templateFits(t, templateCode, type, d, org, validFrom, role);
    if (why) { refused.push({ target: id, label: d.label, error: why, status: 422 }); continue; }
    ok.push({
      template: t!, needsApproval: role === "ADDITIONAL" || !!t!.review?.assignmentApproval,
      doc: {
        tenant: tenant(), targetType: type as IDpmsPlanAssignment["targetType"], target: d.target ? oidOf(d.target) : null, targetLabel: d.label,
        company: d.company ? oidOf(d.company) : null, department: d.department ? oidOf(d.department) : null,
        templateCode, templateLevel: t!.level, role, allocationPercent, sharedMetrics, validFrom, validTo, reason, createdByEmail: acc.principal.email,
      },
    });
  }
  // Clashes with what already exists.
  const conflicts: { target: string | null; label: string; existing: string; templateCode: string }[] = [];
  if (ok.length) {
    const existing = await DpmsPlanAssignment.find({
      tenant: tenant(), targetType: type, status: { $in: OPEN }, role, templateLevel: t!.level, ...(ok.some((p) => p.doc.target) ? { target: { $in: ok.map((p) => p.doc.target) } } : {}),
      ...(validTo ? { validFrom: { $lt: validTo } } : {}), $or: [{ validTo: null }, { validTo: { $gt: validFrom } }],
    }).select("target versionId templateCode company").lean();
    for (const p of ok) {
      const hit = existing.find((e) => String(e.target) === String(p.doc.target) && (type !== "DESIGNATION" || String(e.company) === String(p.doc.company)) && (role === "PRIMARY" || e.templateCode === templateCode));
      if (hit) conflicts.push({ target: p.doc.target ? String(p.doc.target) : null, label: p.doc.targetLabel!, existing: hit.versionId, templateCode: hit.templateCode });
    }
  }
  return { ok: ok.filter((p) => !conflicts.some((c) => c.target === (p.doc.target ? String(p.doc.target) : null))), refused, conflicts, fromDay, validFrom, validTo, templateCode, type, role, t };
}

async function historical(acc: Access, fromDay: string, validFrom: Date, templateCode: string, input: AssignInput, what: string) {
  if (validFrom >= todayStart()) return "";
  const used = await consumeHistorical(acc, { approvalId: input.historicalApprovalId, subjectType: "plan_assignment", subjectCode: templateCode, day: fromDay, usedFor: what, excluded: [acc.principal.email] });
  if (!used.ok) {
    await denied(acc, "assignment.backdate", { template: templateCode, from: fromDay, why: used.reason });
    throw httpError(`An assignment starting in the past changes history: it needs a verified historical-change approval for ${templateCode}. ${used.reason}.`, 403);
  }
  return used.approvalId;
}

async function write(acc: Access, prepared: Prepared[], extra: { mode: "MANUAL" | "BULK"; bulkId: string; historicalApprovalId: string }) {
  const now = new Date();
  const docs = prepared.map((p) => {
    const ruleId = `AR-${randomBytes(5).toString("hex").toUpperCase()}`;
    return { ...p.doc, ruleId, revision: 1, versionId: `${ruleId}-R1`, mode: extra.mode, bulkId: extra.bulkId, batched: extra.mode === "BULK", historicalApprovalId: extra.historicalApprovalId, recordedAt: now, status: p.needsApproval ? "PENDING_APPROVAL" : "ACTIVE", activeFrom: null };
  });
  const created = (await DpmsPlanAssignment.insertMany(docs, { ordered: true })).map((d) => d.toObject() as IDpmsPlanAssignment);
  const lost = await settle(created);
  return { created, lost };
}

/** One assignment: manual or rule-based (the target type decides how many people it reaches). */
export async function createAssignment(acc: Access, input: AssignInput) {
  const org = await new OrgAt().load();
  const id = String(input.targetType ?? "").toUpperCase() === "GROUP" ? null : (input.target as string | null) ?? null;
  const p = await prepare(acc, org, input, [id]);
  if (p.refused.length) throw httpError(p.refused[0].error, p.refused[0].status);
  if (p.conflicts.length) throw httpError(`${p.conflicts[0].label} already has ${p.conflicts[0].existing} (${p.conflicts[0].templateCode}) for some of those days. End it first: assignments never silently replace each other.`, 409, { conflicts: p.conflicts });
  const hist = await historical(acc, p.fromDay, p.validFrom, p.templateCode, input, `assign ${p.templateCode} to ${p.type} ${p.ok[0].doc.targetLabel} from ${p.fromDay}`);
  const { created, lost } = await write(acc, p.ok, { mode: "MANUAL", bulkId: "", historicalApprovalId: hist });
  if (lost.length) { if (hist) await releaseHistorical(hist); throw httpError("Somebody assigned the same target at the same moment: theirs was recorded first", 409); }
  await activate(created.filter((c) => c.status === "ACTIVE").map((c) => c._id));
  const a = (await DpmsPlanAssignment.findById(created[0]._id).lean())!;
  await audit(acc, "assignment.created", a, null, { rule: a.versionId, template: a.templateCode, target: `${a.targetType} ${a.targetLabel}`, role: a.role, allocation: a.allocationPercent, from: p.fromDay, to: dayOf(a.validTo), status: a.status, historicalApproval: hist || null }, a.reason);
  return a;
}

/** A pending assignment: approved or rejected by somebody other than whoever recorded it, and never the person it is for. */
export async function decideAssignment(acc: Access, id: string, input: { decision?: unknown; note?: unknown }) {
  const a = await loadAssignment(acc, id, "assignment.approve");
  await requireCommitted(a);
  if (a.status !== "PENDING_APPROVAL") throw httpError(`It is ${a.status.toLowerCase().replace("_", " ")}: only a pending assignment is decided`, 409);
  const note = reasonOf(input.note, 10);
  const me = acc.principal.email.toLowerCase();
  if (a.createdByEmail.toLowerCase() === me || (a.targetType === "EMPLOYEE" && String(a.target) === selfEmployee(acc))) {
    await denied(acc, "assignment.self_approve", { rule: a.versionId });
    throw httpError("Whoever recorded an assignment, or the person it is for, can't approve it", 403);
  }
  if (input.decision !== "approve" && input.decision !== "reject") throw httpError("The decision is approve or reject");
  const now = new Date();
  if (input.decision === "reject") {
    const r = await DpmsPlanAssignment.updateOne({ _id: a._id, status: "PENDING_APPROVAL" }, { $set: { status: "REJECTED", approvedByEmail: acc.principal.email, approvedAt: now, approvalNote: note, inactiveFrom: now } });
    if (!r.modifiedCount) throw httpError("It changed at the same moment", 409);
    await audit(acc, "assignment.rejected", a, { status: "PENDING_APPROVAL" }, { status: "REJECTED" }, note);
    return { status: "REJECTED" };
  }
  const clash = await DpmsPlanAssignment.findOne({ ...clashFilter(a.targetType, a.target ? String(a.target) : null, a.role, a.templateCode, a.company ? String(a.company) : null, a.validFrom, a.validTo, a.templateLevel), status: "ACTIVE", _id: { $ne: a._id } }).select("versionId").lean();
  if (clash) throw httpError(`${clash.versionId} now applies to the same target and days: end it or reject this one`, 409);
  const r = await DpmsPlanAssignment.updateOne({ _id: a._id, status: "PENDING_APPROVAL" }, { $set: { status: "ACTIVE", approvedByEmail: acc.principal.email, approvedAt: now, approvalNote: note, activeFrom: now } });
  if (!r.modifiedCount) throw httpError("It changed at the same moment", 409);
  await audit(acc, "assignment.approved", a, { status: "PENDING_APPROVAL" }, { status: "ACTIVE" }, note);
  return { status: "ACTIVE" };
}

/**
 * Ends an assignment from a day (the last day it applies), as a new revision; the old record is closed, not changed.
 * A pending or never-started assignment is cancelled instead. A past end changes history: it needs an approval.
 */
export async function endAssignment(acc: Access, id: string, input: { validTo?: unknown; reason?: unknown; historicalApprovalId?: unknown }) {
  const a = await loadAssignment(acc, id, "assignment.assign");
  await requireCommitted(a);
  if (!OPEN.includes(a.status)) throw httpError(`It is ${a.status.toLowerCase()}: only an open assignment can be ended`, 409);
  const reason = reasonOf(input.reason, 10);
  const now = new Date();
  const lastDay = String(input.validTo ?? "");
  if (a.status === "PENDING_APPROVAL" || (!lastDay && a.validFrom >= todayStart())) {
    const r = await DpmsPlanAssignment.updateOne({ _id: a._id, status: a.status }, { $set: { status: "CANCELLED", inactiveFrom: now, closedByEmail: acc.principal.email, closeReason: reason } });
    if (!r.modifiedCount) throw httpError("It changed at the same moment", 409);
    await audit(acc, "assignment.cancelled", a, { status: a.status }, { status: "CANCELLED" }, reason);
    return { status: "CANCELLED" };
  }
  if (!DAY.test(lastDay)) throw httpError("Give the last day it applies, YYYY-MM-DD");
  const validTo = endAfter(lastDay);
  if (validTo <= a.validFrom) throw httpError("It can't end before it starts: cancel it instead", 422);
  if (a.validTo && validTo >= a.validTo) throw httpError("It already ends by then", 409);
  let hist = "";
  if (validTo < todayStart()) hist = await historical(acc, lastDay, validTo, a.templateCode, input, `end ${a.versionId} after ${lastDay}`);
  const revision = a.revision + 1;
  const { _id: _ignore, createdAt: _c, updatedAt: _u, ...rest } = a;
  const next = await DpmsPlanAssignment.create({
    ...rest, batched: false, revision, versionId: `${a.ruleId}-R${revision}`, validTo, status: "ACTIVE", recordedAt: now, createdByEmail: acc.principal.email, reason,
    historicalApprovalId: hist, approvedByEmail: "", approvedAt: null, approvalNote: "", activeFrom: now, inactiveFrom: null, closedByEmail: "", closeReason: "", supersededBy: "",
  }).catch(async (e) => { if (hist) await releaseHistorical(hist); throw (e as { code?: number }).code === 11000 ? httpError("Somebody changed this assignment at the same moment", 409) : e; });
  const r = await DpmsPlanAssignment.updateOne({ _id: a._id, status: "ACTIVE" }, { $set: { status: "SUPERSEDED", inactiveFrom: now, closedByEmail: acc.principal.email, closeReason: reason, supersededBy: next.versionId } });
  if (!r.modifiedCount) {
    await DpmsPlanAssignment.updateOne({ _id: next._id }, { $set: { status: "CANCELLED", inactiveFrom: now, closeReason: "The previous revision changed at the same moment" } });
    if (hist) await releaseHistorical(hist);
    throw httpError("It changed at the same moment", 409);
  }
  await audit(acc, "assignment.ended", next, { rule: a.versionId, to: dayOf(a.validTo) }, { rule: next.versionId, lastDay, historicalApproval: hist || null }, reason);
  return next.toObject();
}

async function loadAssignment(acc: Access, id: string, permission: string) {
  const a = isId(id) ? await DpmsPlanAssignment.findOne({ _id: id, tenant: tenant() }).lean() : await DpmsPlanAssignment.findOne({ tenant: tenant(), versionId: id }).lean();
  if (!a) throw httpError("Assignment not found", 404);
  const scope: ScopeRef = a.targetType === "EMPLOYEE" ? { company: a.company ? String(a.company) : null, department: a.department ? String(a.department) : null, employee: String(a.target) } : { company: a.company ? String(a.company) : null, department: a.department ? String(a.department) : null };
  if (!(await covers(acc, "assignment.view", scope))) throw httpError("Assignment not found", 404);
  if (!(await covers(acc, permission, scope))) { await denied(acc, permission, { rule: a.versionId }); throw httpError("You do not have permission to do this for this assignment", 403); }
  return a;
}

/** Assignments the reader may see, filtered in the database by their scope. */
export async function listAssignments(acc: Access, q: Record<string, unknown>) {
  const org = await new OrgAt().load();
  const filter: Record<string, unknown> = { tenant: tenant(), ...(await scopeQuery(acc, "assignment.view", org, { selfField: "target" })) };
  if (q.status) filter.status = String(q.status);
  else if (q.all !== "1") filter.status = { $in: OPEN };
  if (q.templateCode) filter.templateCode = String(q.templateCode).toUpperCase();
  if (q.targetType) filter.targetType = String(q.targetType).toUpperCase();
  if (q.ruleId) filter.ruleId = String(q.ruleId);
  if (q.bulkId) filter.bulkId = String(q.bulkId);
  if (isId(q.target)) filter.target = oidOf(String(q.target));
  const pg = pageOf(q);
  const [items, total] = await Promise.all([DpmsPlanAssignment.find(filter).sort({ recordedAt: -1, _id: -1 }).skip(pg.skip).limit(pg.pageSize).lean(), DpmsPlanAssignment.countDocuments(filter)]);
  // The commit state of each bulk batch shown (A1): a staged or rolled-back batch's rows never apply.
  const bulkIds = [...new Set(items.filter((a) => a.batched).map((a) => a.bulkId))];
  const batches = new Map((bulkIds.length ? await DpmsAssignmentBatch.find({ tenant: tenant(), bulkId: { $in: bulkIds } }).select("bulkId status").lean() : []).map((b) => [b.bulkId, b.status]));
  return paged(items.map((a) => ({ ...a, batchStatus: a.batched ? batches.get(a.bulkId) ?? null : null })), total, pg);
}

/* ── Bulk ─────────────────────────────────────────────────────────────────── */

export interface BulkInput extends AssignInput { targets?: unknown; previewPeriod?: { from?: unknown; to?: unknown }; token?: unknown; changesPage?: Record<string, unknown> }

/** The people a set of rules could reach in a period: by their HRMS organization in it. */
async function peopleReached(org: OrgAt, type: string, targets: (string | null)[], company: string | null, from: Date, to: Date) {
  const overlap = { tenant: tenant(), supersededAt: null, validFrom: { $lt: to }, $or: [{ validTo: null }, { validTo: { $gt: from } }] };
  const ids = targets.filter(Boolean).map((t) => oidOf(t!));
  let q: Record<string, unknown> | null = null;
  if (type === "EMPLOYEE") return targets.filter(Boolean) as string[];
  if (type === "GROUP") q = overlap;
  if (type === "COMPANY") q = { ...overlap, company: { $in: ids } };
  if (type === "DEPARTMENT") q = { ...overlap, department: { $in: [...new Set(targets.flatMap((t) => org.descendants(t!)))].map(oidOf) } };
  if (type === "TEAM") q = { ...overlap, team: { $in: ids } };
  if (type === "DESIGNATION") q = { ...overlap, designation: { $in: ids }, ...(company ? { company: oidOf(company) } : {}) };
  if (!q) return [];
  return (await DpmsAssignment.distinct("employee", q)).map(String);
}

const monthOf = (day: string) => {
  const [y, m] = day.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${day.slice(0, 7)}-01`, to: `${day.slice(0, 7)}-${String(last).padStart(2, "0")}` };
};

/**
 * What a bulk assignment would do, without doing it: the rules it would create, the ones refused (and why), the
 * clashes with existing rules, and for every person it reaches, their plan state before and after, in a period.
 */
export async function bulkPreview(acc: Access, input: BulkInput) {
  const started = Date.now();
  const org = await new OrgAt().load();
  const type = String(input.targetType ?? "").toUpperCase();
  const raw = type === "GROUP" ? [null] : Array.isArray(input.targets) ? [...new Set((input.targets as unknown[]).map(String))] : [];
  if (!raw.length) throw httpError("Pick at least one target");
  if (raw.length > 10_000) throw httpError("At most 10,000 targets at once");
  const p = await prepare(acc, org, input, raw);
  const period = input.previewPeriod?.from && DAY.test(String(input.previewPeriod.from)) && DAY.test(String(input.previewPeriod.to))
    ? { from: String(input.previewPeriod.from), to: String(input.previewPeriod.to) } : monthOf(p.fromDay);
  const pf = startOfDubaiDay(period.from), pt = new Date(startOfDubaiDay(period.to).getTime() + 86_400_000);
  const people = await peopleReached(org, type, p.ok.map((x) => (x.doc.target ? String(x.doc.target) : null)), isId(input.company) ? String(input.company) : null, pf, pt);
  const hypothetical = p.ok.map((x, i) => ({ ...x.doc, ruleId: `PREVIEW-${i}`, revision: 1, versionId: `PREVIEW-${i}`, status: "ACTIVE", activeFrom: new Date(0), inactiveFrom: null } as Partial<IDpmsPlanAssignment>));
  const [before, after] = people.length ? await Promise.all([resolveMany(period, people), resolveMany(period, people, { extra: { assignments: hypothetical } })]) : [[], []];
  const was = new Map(before.map((b) => [b.subject, b]));
  const changes = after.map((a) => {
    const b = was.get(a.subject);
    const tpl = (x: ResolvedPlan | undefined) => [...new Set(x?.segments.flatMap((s) => s.plans.map((pl) => pl.templateCode)) ?? [])].join(", ");
    return { employee: a.subject, name: a.subjectLabel, code: a.employeeCode, before: b?.state ?? "UNASSIGNED", after: a.state, templateBefore: tpl(b), templateAfter: tpl(a), reasons: a.state === "RESOLVED" ? [] : [...a.reasons, ...a.segments.flatMap((s) => s.reasons)].slice(0, 6) };
  });
  const count = (xs: { after: PlanState }[], s: PlanState) => xs.filter((x) => x.after === s).length;
  const cp = pageOf(input.changesPage ?? {});
  const fingerprint = await DpmsPlanAssignment.countDocuments({ tenant: tenant(), status: { $in: OPEN } });
  const token = createHash("sha256").update(JSON.stringify({ templateCode: p.templateCode, type, raw: [...raw].sort(), from: p.fromDay, to: input.validTo ?? null, role: p.role, alloc: input.allocationPercent ?? null, company: input.company ?? null, fingerprint, ok: p.ok.length })).digest("hex").slice(0, 24);
  return {
    token, templateCode: p.templateCode, templateVersionId: p.t?.versionId ?? null, targetType: type, role: p.role, from: p.fromDay, to: input.validTo ?? null, period,
    willCreate: p.ok.length, needsApproval: p.ok.some((x) => x.needsApproval), backdated: p.validFrom < todayStart(),
    refused: p.refused, conflicts: p.conflicts,
    affected: changes.length,
    summary: {
      resolved: count(changes, "RESOLVED"), provisional: count(changes, "PROVISIONAL"), conflict: count(changes, "CONFLICT"), blocked: count(changes, "BLOCKED"),
      excluded: count(changes, "EXCLUDED"), unassigned: count(changes, "UNASSIGNED"), notInPeriod: count(changes, "NOT_IN_PERIOD"),
      changed: changes.filter((c) => c.templateBefore !== c.templateAfter || c.before !== c.after).length,
    },
    // Every affected person, a page at a time, with the exact total (A5).
    changes: paged(changes.slice(cp.skip, cp.skip + cp.pageSize), changes.length, cp),
    ms: Date.now() - started,
  };
}

/** Commits exactly what was previewed: refused if anything changed since, or if any target is refused or clashes. */
export async function bulkCommit(acc: Access, input: BulkInput) {
  await recoverBulkBatches(); // an interrupted batch's rows would otherwise look like clashes
  const preview = await bulkPreview(acc, input);
  if (String(input.token ?? "") !== preview.token) throw httpError("Assignments changed since the preview: preview again and check it", 409, { preview: { ...preview, changes: null } });
  if (preview.refused.length || preview.conflicts.length) throw httpError(`${preview.refused.length} target(s) refused and ${preview.conflicts.length} clash(es): a bulk assignment is all or nothing. Remove them and preview again.`, 422, { refused: preview.refused, conflicts: preview.conflicts });
  const org = await new OrgAt().load();
  const type = preview.targetType;
  const raw = type === "GROUP" ? [null] : [...new Set((input.targets as unknown[]).map(String))];
  const p = await prepare(acc, org, input, raw);
  const bulkId = `BULK-${randomBytes(5).toString("hex").toUpperCase()}`;
  const hist = await historical(acc, p.fromDay, p.validFrom, p.templateCode, input, `bulk ${bulkId}: ${p.templateCode} to ${p.ok.length} ${type.toLowerCase()} target(s) from ${p.fromDay}`);
  // 1. Stage: the batch record first, then its rows. Nothing is visible yet.
  const batch = await DpmsAssignmentBatch.create({ tenant: tenant(), bulkId, status: "STAGED", rows: p.ok.length, templateCode: p.templateCode, targetType: type, createdByEmail: acc.principal.email, stagedAt: new Date() });
  let created: IDpmsPlanAssignment[] = [], lost: IDpmsPlanAssignment[] = [];
  try {
    ({ created, lost } = await write(acc, p.ok, { mode: "BULK", bulkId, historicalApprovalId: hist }));
    crashPoint("afterRows");
  } catch (e) {
    if ((e as { simulatedCrash?: boolean }).simulatedCrash) throw e; // a crash leaves the batch STAGED, for recovery
    await rollBack(bulkId, `Writing the rows failed: ${(e as Error).message}`);
    if (hist) await releaseHistorical(hist);
    throw e;
  }
  if (lost.length) {
    await rollBack(bulkId, `${lost.length} target(s) were assigned by somebody else at the same moment`);
    if (hist) await releaseHistorical(hist);
    throw httpError(`${lost.length} target(s) were assigned by somebody else at the same moment; nothing was assigned`, 409);
  }
  // 2. Commit: one write makes every row visible at the same instant.
  const committedAt = new Date();
  const c = await DpmsAssignmentBatch.updateOne({ _id: batch._id, status: "STAGED" }, { $set: { status: "COMMITTED", committedAt } });
  if (!c.modifiedCount) { if (hist) await releaseHistorical(hist); throw httpError(`Batch ${bulkId} was rolled back while it was being written (it was taken for an interrupted batch); nothing was assigned`, 409); }
  crashPoint("afterCommit");
  // 3. Stamp the rows (tidiness: they are already visible through the batch).
  await finalise(bulkId, committedAt);
  await auditOf(acc, "assignment.bulk_created", "plan_assignment", bulkId, null, { bulkId, template: p.templateCode, targetType: type, targets: created.length, from: p.fromDay, to: input.validTo ?? null, affected: preview.affected, status: created[0]?.status ?? null, historicalApproval: hist || null, committedAt: committedAt.toISOString() }, String(input.reason ?? ""), bulkId);
  return { bulkId, created: created.length, status: created[0]?.status ?? null, affected: preview.affected };
}

/* ── Batch commit and recovery (Task 06 correction A1) ────────────────────── */

let crashAt: "afterRows" | "afterCommit" | null = null;
/** Isolated tests only: the next bulk commit stops as if the process died at that point. */
export function simulateBulkCrash(at: "afterRows" | "afterCommit" | null) {
  if (at && process.env.NODE_ENV !== "test") throw new Error("Crash simulation is for isolated tests only");
  crashAt = at;
}
function crashPoint(at: "afterRows" | "afterCommit") {
  if (crashAt !== at) return;
  crashAt = null;
  throw Object.assign(new Error(`Simulated crash ${at}`), { simulatedCrash: true });
}

async function requireCommitted(a: IDpmsPlanAssignment) {
  if (!a.batched) return;
  const b = await DpmsAssignmentBatch.findOne({ tenant: tenant(), bulkId: a.bulkId }).select("status").lean();
  if (b?.status !== "COMMITTED") throw httpError(`${a.versionId} belongs to bulk ${a.bulkId}, which ${b?.status === "ROLLED_BACK" ? "was rolled back" : "isn't committed yet"}: nothing can be done with it`, 409);
}

async function rollBack(bulkId: string, why: string) {
  const now = new Date();
  const r = await DpmsAssignmentBatch.updateOne({ tenant: tenant(), bulkId, status: "STAGED" }, { $set: { status: "ROLLED_BACK", rolledBackAt: now, rollbackReason: why } });
  if (!r.modifiedCount) return false;
  const rows = await DpmsPlanAssignment.find({ tenant: tenant(), bulkId, batched: true, status: { $in: OPEN } }).select("_id").lean();
  for (const row of rows) await DpmsPlanAssignment.updateOne({ _id: row._id, status: { $in: OPEN } }, { $set: { status: "CANCELLED", inactiveFrom: now, closeReason: `Bulk ${bulkId} rolled back: ${why}` } });
  return true;
}
async function finalise(bulkId: string, committedAt: Date) {
  const rows = await DpmsPlanAssignment.find({ tenant: tenant(), bulkId, batched: true, status: "ACTIVE", activeFrom: null }).select("_id").lean();
  for (const row of rows) await DpmsPlanAssignment.updateOne({ _id: row._id, status: "ACTIVE", activeFrom: null }, { $set: { activeFrom: committedAt } });
  await DpmsAssignmentBatch.updateOne({ tenant: tenant(), bulkId, status: "COMMITTED" }, { $set: { finalisedAt: new Date() } });
}

/**
 * Safe recovery after a crash: a batch STAGED for longer than `staleMs` was interrupted (a live commit takes
 * seconds), so it is rolled back and its rows cancelled; a COMMITTED batch whose rows weren't stamped is finished.
 * Idempotent; readers were never affected either way.
 */
export async function recoverBulkBatches(staleMs = Number(process.env.DPMS_BULK_STALE_MS ?? 10 * 60_000)) {
  const out = { rolledBack: [] as string[], finalised: [] as string[] };
  for (const b of await DpmsAssignmentBatch.find({ tenant: tenant(), status: "STAGED", stagedAt: { $lt: new Date(Date.now() - staleMs) } }).lean()) {
    if (await rollBack(b.bulkId, "interrupted before it was committed (recovered)")) {
      out.rolledBack.push(b.bulkId);
      await auditOf(null, "assignment.bulk_rolled_back", "plan_assignment", b.bulkId, { status: "STAGED" }, { status: "ROLLED_BACK", rows: b.rows }, "Recovery: interrupted before commit", b.bulkId);
    }
  }
  for (const b of await DpmsAssignmentBatch.find({ tenant: tenant(), status: "COMMITTED", finalisedAt: null }).lean()) {
    await finalise(b.bulkId, b.committedAt!);
    out.finalised.push(b.bulkId);
  }
  return out;
}
