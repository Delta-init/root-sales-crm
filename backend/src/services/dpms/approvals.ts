/**
 * DPMS change approvals (Task 05 review A2 and A4; reused by Task 06). A typed reference proves nothing: an approval
 * is recorded by one person and verified, against the management decision, by a different person with the right to
 * verify over the subject's company (or the group). Only a verified record authorizes a historical change or lets an
 * accepted coverage gap count officially. A historical-change approval is used once. Everything is audited.
 */
import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import type { Access } from "./authz/engine.js";
import { denied } from "./authz/admin.js";
import { DpmsChangeApproval, APPROVAL_KINDS, APPROVAL_SUBJECTS, type IDpmsChangeApproval } from "../../models/dpms/approvalModels.js";
import { DpmsCollectionBatch, DpmsDataSource } from "../../models/dpms/dataModels.js";
import { DAY, dataAudit, httpError, isId, oid, reasonOf, tenant } from "./data/common.js";

const audit = (acc: Access | null, action: string, a: IDpmsChangeApproval, before: Record<string, unknown> | null, after: Record<string, unknown> | null, reason = "") =>
  dataAudit(acc, action, "change_approval", String(a._id), before, after, reason, a.approvalId);

/** Holds the permission over a company, or over the group when the subject belongs to none. */
async function coversCompany(acc: Access, permission: string, company: string | null) {
  if (acc.bypass) return true;
  return company ? acc.coversCompany(permission, company) : acc.hasGroup(permission);
}

export interface RecordInput {
  kind?: unknown; subjectType?: unknown; subjectCode?: unknown; subjectVersionId?: unknown; batch?: unknown; metric?: unknown;
  earliestDay?: unknown; decisionRef?: unknown; description?: unknown; company?: unknown;
}

/** Records what management decided. It authorizes nothing until somebody else verifies it. */
export async function recordApproval(acc: Access, input: RecordInput) {
  const kind = String(input.kind ?? "") as IDpmsChangeApproval["kind"];
  const subjectType = String(input.subjectType ?? "") as IDpmsChangeApproval["subjectType"];
  if (!APPROVAL_KINDS.includes(kind)) throw httpError(`The kind is one of ${APPROVAL_KINDS.join(", ")}`);
  if (!APPROVAL_SUBJECTS.includes(subjectType)) throw httpError(`The subject is one of ${APPROVAL_SUBJECTS.join(", ")}`);
  const decisionRef = String(input.decisionRef ?? "").trim();
  if (decisionRef.length < 5) throw httpError("Give the management decision's reference (at least 5 characters)");
  const description = reasonOf(input.description, 10);
  let company: string | null = isId(input.company) ? String(input.company) : null;
  const doc: Partial<IDpmsChangeApproval> = { kind, subjectType, decisionRef, description, subjectCode: "", subjectVersionId: "", batch: null, metric: "", earliestDay: "" };
  if (kind === "GAP_ELIGIBILITY") {
    if (subjectType !== "batch_metric") throw httpError("A gap eligibility approval is for a batch and a metric");
    if (!isId(input.batch)) throw httpError("Pick the batch");
    const metric = String(input.metric ?? "").trim().toUpperCase();
    const b = await DpmsCollectionBatch.findOne({ _id: input.batch, tenant: tenant() }).select("source metricCoverage batchId").lean();
    if (!b) throw httpError("Batch not found", 404);
    const cov = b.metricCoverage?.find((c) => c.metric === metric);
    if (!cov || cov.status !== "ACCEPTED") throw httpError(`${metric || "That metric"} has no accepted coverage gap in ${b.batchId}: there is nothing to make eligible`, 409);
    const src = await DpmsDataSource.findById(b.source).select("authorizedScopeType authorizedScope").lean();
    company = src?.authorizedScopeType === "COMPANY" ? String(src.authorizedScope) : null;
    // Whoever accepted the gap for collection can't also make it count officially.
    if (cov.acceptedByEmail.toLowerCase() === acc.principal.email.toLowerCase()) {
      await denied(acc, "approval.gap_self", { batch: b.batchId, metric });
      throw httpError("Whoever accepted the coverage gap can't record its official eligibility", 403);
    }
    Object.assign(doc, { batch: b._id, metric, subjectCode: b.batchId });
  } else {
    if (subjectType === "batch_metric") throw httpError("A historical change is for a KPI, template, assignment or override");
    const code = String(input.subjectCode ?? "").trim();
    if (!code) throw httpError("Name what it authorizes (the code or id)");
    const day = String(input.earliestDay ?? "");
    if (!DAY.test(day)) throw httpError("Give the earliest day the change may take effect, YYYY-MM-DD");
    Object.assign(doc, { subjectCode: code.slice(0, 80), subjectVersionId: String(input.subjectVersionId ?? "").trim().slice(0, 80), earliestDay: day });
  }
  if (!(await coversCompany(acc, "approval.record", company))) {
    await denied(acc, "approval.record", { kind, subject: doc.subjectCode });
    throw httpError("You do not have permission to record approvals there", 403);
  }
  const a = await DpmsChangeApproval.create({
    tenant: tenant(), approvalId: `CA-${randomBytes(4).toString("hex").toUpperCase()}`, ...doc, company: company ? oid(company) : null,
    status: "RECORDED", recordedByEmail: acc.principal.email, recordedAt: new Date(),
  });
  await audit(acc, "approval.recorded", a, null, { kind, subject: `${subjectType} ${doc.subjectCode}${doc.subjectVersionId ? ` ${doc.subjectVersionId}` : ""}`, decisionRef, earliestDay: doc.earliestDay, metric: doc.metric });
  return a.toObject();
}

async function loadApproval(acc: Access, id: string, permission: string) {
  if (!isId(id)) throw httpError("Approval not found", 404);
  const a = await DpmsChangeApproval.findOne({ _id: id, tenant: tenant() }).lean();
  if (!a) throw httpError("Approval not found", 404);
  if (!(await coversCompany(acc, permission, a.company ? String(a.company) : null))) {
    await denied(acc, permission, { approval: a.approvalId });
    throw httpError("You do not have permission to do this for this approval", 403);
  }
  return a;
}

/** A second person checks the record against the decision: verified, or rejected. Never the recorder. */
export async function verifyApproval(acc: Access, id: string, input: { decision?: unknown; note?: unknown }) {
  const a = await loadApproval(acc, id, "approval.verify");
  if (a.status !== "RECORDED") throw httpError(`It is ${a.status.toLowerCase()}: only a recorded approval can be verified`, 409);
  const note = reasonOf(input.note, 10);
  if (a.recordedByEmail.toLowerCase() === acc.principal.email.toLowerCase()) {
    await denied(acc, "approval.self_verify", { approval: a.approvalId });
    throw httpError("Whoever recorded an approval can't verify it. Another person must.", 403);
  }
  if (a.kind === "GAP_ELIGIBILITY" && a.batch) {
    const b = await DpmsCollectionBatch.findById(a.batch).select("metricCoverage").lean();
    const cov = b?.metricCoverage?.find((c) => c.metric === a.metric);
    if (cov?.acceptedByEmail.toLowerCase() === acc.principal.email.toLowerCase()) {
      await denied(acc, "approval.gap_self", { approval: a.approvalId });
      throw httpError("Whoever accepted the coverage gap can't verify its official eligibility", 403);
    }
  }
  const verify = input.decision === "verify";
  if (input.decision !== "verify" && input.decision !== "reject") throw httpError("The decision is verify or reject");
  const r = await DpmsChangeApproval.updateOne({ _id: a._id, status: "RECORDED" }, { $set: { status: verify ? "VERIFIED" : "REJECTED", verifiedByEmail: acc.principal.email, verifiedAt: new Date(), verifyNote: note } });
  if (!r.modifiedCount) throw httpError("It changed at the same moment", 409);
  await audit(acc, verify ? "approval.verified" : "approval.rejected", a, { status: "RECORDED" }, { status: verify ? "VERIFIED" : "REJECTED" }, note);
  return { approvalId: a.approvalId, status: verify ? "VERIFIED" : "REJECTED" };
}

export async function revokeApproval(acc: Access, id: string, reason: unknown) {
  const a = await loadApproval(acc, id, "approval.verify");
  if (!["RECORDED", "VERIFIED"].includes(a.status)) throw httpError(`A ${a.status.toLowerCase()} approval can't be revoked`, 409);
  const why = reasonOf(reason, 10);
  const r = await DpmsChangeApproval.updateOne({ _id: a._id, status: a.status }, { $set: { status: "REVOKED", revokedByEmail: acc.principal.email, revokedAt: new Date(), revokeReason: why } });
  if (!r.modifiedCount) throw httpError("It changed at the same moment", 409);
  await audit(acc, "approval.revoked", a, { status: a.status }, { status: "REVOKED" }, why);
  return { approvalId: a.approvalId, status: "REVOKED" };
}

/** Approvals the reader may see, filtered in the database by the companies they hold the permission over. */
export async function listApprovals(acc: Access, q: Record<string, unknown>) {
  const filter: Record<string, unknown> = { tenant: tenant() };
  if (q.kind) filter.kind = String(q.kind);
  if (q.status) filter.status = String(q.status);
  if (q.subjectCode) filter.subjectCode = String(q.subjectCode);
  if (!acc.bypass && !acc.hasGroup("approval.view")) {
    const companies = acc.grantsFor("approval.view").filter((g) => g.scopeType === "COMPANY" && g.scope).map((g) => oid(g.scope!));
    filter.company = { $in: companies };
  }
  return DpmsChangeApproval.find(filter).sort({ recordedAt: -1 }).limit(500).lean();
}

/**
 * Uses a verified historical-change approval for one change, once. It must name the same subject (and version, when
 * the record names one), allow the day, and have been verified by somebody other than the person now making the
 * change and other than anyone in `excluded` (the subject's authors). Refusals are audited by the caller.
 */
export async function consumeHistorical(acc: Access, input: { approvalId: unknown; subjectType: IDpmsChangeApproval["subjectType"]; subjectCode: string; subjectVersionId?: string; day: string; usedFor: string; excluded?: string[] }): Promise<{ ok: true; approvalId: string } | { ok: false; reason: string }> {
  const ref = String(input.approvalId ?? "").trim();
  if (!ref) return { ok: false, reason: "No historical-change approval was given" };
  const a = await DpmsChangeApproval.findOne({ tenant: tenant(), ...(isId(ref) ? { _id: ref } : { approvalId: ref }) }).lean();
  if (!a || a.kind !== "HISTORICAL_CHANGE") return { ok: false, reason: `${ref} isn't a historical-change approval` };
  if (a.status !== "VERIFIED") return { ok: false, reason: `${a.approvalId} is ${a.status.toLowerCase()}, not verified` };
  if (a.subjectType !== input.subjectType || a.subjectCode !== input.subjectCode) return { ok: false, reason: `${a.approvalId} authorizes ${a.subjectType} ${a.subjectCode}, not this` };
  if (a.subjectVersionId && input.subjectVersionId && a.subjectVersionId !== input.subjectVersionId) return { ok: false, reason: `${a.approvalId} authorizes ${a.subjectVersionId}, not ${input.subjectVersionId}` };
  if (input.day < a.earliestDay) return { ok: false, reason: `${a.approvalId} allows effect from ${a.earliestDay} at the earliest` };
  const me = acc.principal.email.toLowerCase();
  const others = new Set((input.excluded ?? []).map((e) => e.toLowerCase()));
  if (a.verifiedByEmail.toLowerCase() === me || others.has(a.verifiedByEmail.toLowerCase())) return { ok: false, reason: `${a.approvalId} was verified by somebody involved in this change: it isn't independent` };
  const r = await DpmsChangeApproval.updateOne({ _id: a._id, status: "VERIFIED" }, { $set: { status: "USED", usedByEmail: acc.principal.email, usedAt: new Date(), usedFor: input.usedFor.slice(0, 200) } });
  if (!r.modifiedCount) return { ok: false, reason: `${a.approvalId} was used at the same moment` };
  await audit(acc, "approval.used", a, { status: "VERIFIED" }, { status: "USED", usedFor: input.usedFor });
  return { ok: true, approvalId: a.approvalId };
}

/** Puts a consumed approval back (when the change it was used for failed after all). */
export async function releaseHistorical(approvalId: string) {
  await DpmsChangeApproval.updateOne({ tenant: tenant(), approvalId, status: "USED" }, { $set: { status: "VERIFIED", usedByEmail: "", usedAt: null, usedFor: "" } });
}

/** Which of these batches have a verified official-eligibility approval for the metric's accepted gap. */
export async function verifiedGapBatches(batchIds: (string | mongoose.Types.ObjectId)[], metric: string): Promise<Set<string>> {
  if (!batchIds.length) return new Set();
  const rows = await DpmsChangeApproval.find({ tenant: tenant(), kind: "GAP_ELIGIBILITY", status: "VERIFIED", metric, batch: { $in: batchIds.map((b) => (typeof b === "string" ? oid(b) : b)) } }).select("batch").lean();
  return new Set(rows.map((r) => String(r.batch)));
}
