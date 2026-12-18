/**
 * DPMS Task 04B, D: freshness and exception alerts. Rules are configurable (kind, source, threshold, recipients,
 * cool-down); evaluation raises an alert when a rule is breached and its cool-down has passed, and hands it to the
 * notification transport. No transport sends real mail yet: the default keeps alerts in DPMS (outbox), and the checks
 * install an isolated fixture transport. A delivery failure is recorded, never lost.
 */
import mongoose from "mongoose";
import type { Access } from "../authz/engine.js";
import {
  ALERT_KINDS, DpmsAlert, DpmsAlertRule, DpmsCollectionBatch, DpmsDataException, DpmsDataSource, type IDpmsAlertRule,
} from "../../../models/dpms/dataModels.js";
import { coversSource, dataAudit, httpError, isId, reasonOf, requireSource, tenant } from "./common.js";

export interface AlertTransport {
  name: string;
  send(alert: { recipients: string[]; subject: string; message: string }): Promise<void>;
}
/** Keeps the alert in DPMS only: the screen lists it; nothing leaves the server. */
const outbox: AlertTransport = { name: "outbox", async send() {} };
let transport: AlertTransport = outbox;
/** For the checks and for a future mail transport. */
export function setAlertTransport(t: AlertTransport | null) { transport = t ?? outbox; }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RULE_FIELDS = ["name", "kind", "source", "threshold", "recipients", "cooldownHours", "active"] as const;

function ruleProblems(r: Partial<IDpmsAlertRule> & { source?: unknown }) {
  const p: string[] = [];
  if (!r.name || String(r.name).length > 120) p.push("A name of up to 120 characters is required");
  if (!ALERT_KINDS.includes(r.kind as never)) p.push(`kind must be one of ${ALERT_KINDS.join(", ")}`);
  if (typeof r.threshold !== "number" || !(r.threshold >= 0) || r.threshold > 100_000) p.push("threshold must be a number from 0");
  if (!Array.isArray(r.recipients) || !r.recipients.length || r.recipients.length > 20 || r.recipients.some((x) => !EMAIL.test(String(x)))) p.push("1 to 20 recipient email addresses are required");
  if (r.cooldownHours != null && (typeof r.cooldownHours !== "number" || r.cooldownHours < 0 || r.cooldownHours > 720)) p.push("cooldownHours must be 0 to 720");
  return p;
}

async function ruleSource(acc: Access, source: unknown) {
  if (source == null || source === "") {
    if (!acc.bypass && !acc.hasGroup("datasource.manage")) throw httpError("A rule over every source needs group-wide permission", 403);
    return null;
  }
  if (!isId(source)) throw httpError("Unknown source", 422);
  const src = await DpmsDataSource.findOne({ _id: source, tenant: tenant() }).lean();
  if (!src) throw httpError("Unknown source", 422);
  await requireSource(acc, "datasource.manage", src);
  return src._id;
}

export async function listAlertRules(acc: Access) {
  const rules = await DpmsAlertRule.find({ tenant: tenant() }).sort({ name: 1 }).lean();
  const sources = new Map((await DpmsDataSource.find({ tenant: tenant() }).lean()).map((s) => [String(s._id), s]));
  const out = [];
  for (const r of rules) {
    const s = r.source ? sources.get(String(r.source)) : null;
    if (s ? await coversSource(acc, "datasource.view", s) : acc.bypass || acc.hasGroup("datasource.view")) out.push({ ...r, sourceCode: s?.code ?? null });
  }
  return out;
}

export async function saveAlertRule(acc: Access, id: string | null, input: Record<string, unknown>) {
  const reason = reasonOf(input.reason);
  const doc: Record<string, unknown> = {};
  for (const k of RULE_FIELDS) if (k in input) doc[k] = input[k];
  const before = id ? (isId(id) ? await DpmsAlertRule.findOne({ _id: id, tenant: tenant() }).lean() : null) : null;
  if (id && !before) throw httpError("Alert rule not found", 404);
  if (before) await ruleSource(acc, before.source ? String(before.source) : null);
  const merged = { ...(before ?? { cooldownHours: 24, active: true }), ...doc } as Partial<IDpmsAlertRule> & { source?: unknown };
  merged.source = await ruleSource(acc, merged.source == null ? null : String(merged.source));
  const p = ruleProblems(merged);
  if (p.length) throw httpError("The alert rule isn't valid", 422, { problems: p });
  const set = { name: merged.name, kind: merged.kind, source: merged.source, threshold: merged.threshold, recipients: (merged.recipients ?? []).map((x) => String(x).toLowerCase()), cooldownHours: merged.cooldownHours ?? 24, active: merged.active !== false };
  const saved = before
    ? await DpmsAlertRule.findOneAndUpdate({ _id: before._id, revision: before.revision }, { $set: set, $inc: { revision: 1 } }, { new: true }).lean()
    : (await DpmsAlertRule.create({ tenant: tenant(), ...set, createdByEmail: acc.principal.email })).toObject();
  if (!saved) throw httpError("The rule was changed meanwhile: reload and try again", 409);
  await dataAudit(acc, before ? "alert_rule.updated" : "alert_rule.created", "alert_rule", String(saved._id), before as never, set as never, reason);
  return saved;
}

/** What a rule finds breached now: one finding per source. */
async function breaches(rule: IDpmsAlertRule, now: Date): Promise<{ source: mongoose.Types.ObjectId | null; sourceCode: string; message: string }[]> {
  const sources = await DpmsDataSource.find({ tenant: tenant(), status: "active", ...(rule.source ? { _id: rule.source } : {}) }).lean();
  const out: { source: mongoose.Types.ObjectId | null; sourceCode: string; message: string }[] = [];
  const hoursAgo = new Date(now.getTime() - rule.threshold * 3_600_000);
  for (const s of sources) {
    if (rule.kind === "FRESHNESS") {
      const last = await DpmsCollectionBatch.findOne({ source: s._id, readiness: "READY" }).sort({ finishedAt: -1 }).select("finishedAt").lean();
      if (!last?.finishedAt || last.finishedAt < hoursAgo) out.push({ source: s._id, sourceCode: s.code, message: `${s.code}: no ready data for more than ${rule.threshold} h (last ${last?.finishedAt?.toISOString() ?? "never"})` });
    } else if (rule.kind === "OPEN_EXCEPTIONS") {
      const n = await DpmsDataException.countDocuments({ source: s._id, status: "OPEN" });
      if (n > rule.threshold) out.push({ source: s._id, sourceCode: s.code, message: `${s.code}: ${n} open data exceptions (threshold ${rule.threshold})` });
    } else if (rule.kind === "BATCH_NOT_READY") {
      const n = await DpmsCollectionBatch.countDocuments({ source: s._id, readiness: { $in: ["NOT_READY", "AWAITING_VERIFICATION"] }, status: { $ne: "RUNNING" }, finishedAt: { $lt: hoursAgo } });
      if (n > 0) out.push({ source: s._id, sourceCode: s.code, message: `${s.code}: ${n} batch(es) not ready for more than ${rule.threshold} h` });
    } else if (rule.kind === "COVERAGE_INCOMPLETE") {
      const n = await DpmsCollectionBatch.countDocuments({ source: s._id, readiness: "READY", finishedAt: { $lt: hoursAgo }, metricCoverage: { $elemMatch: { status: "INCOMPLETE" } } });
      if (n > 0) out.push({ source: s._id, sourceCode: s.code, message: `${s.code}: ${n} ready batch(es) with incomplete metric coverage for more than ${rule.threshold} h` });
    }
  }
  return out;
}

/** Evaluates every active rule; raises each breach once per cool-down. Returns the alerts raised. */
export async function evaluateAlerts(now = new Date()) {
  const raised = [];
  for (const rule of await DpmsAlertRule.find({ tenant: tenant(), active: true }).lean()) {
    for (const b of await breaches(rule, now)) {
      const recent = await DpmsAlert.findOne({ rule: rule._id, source: b.source, raisedAt: { $gt: new Date(now.getTime() - rule.cooldownHours * 3_600_000) } }).lean();
      if (recent) continue;
      let delivered = true, deliveryError = "";
      try { await transport.send({ recipients: rule.recipients, subject: `DPMS data alert: ${rule.name}`, message: b.message }); }
      catch (e) { delivered = false; deliveryError = String((e as Error).message ?? e).slice(0, 300); }
      raised.push((await DpmsAlert.create({ tenant: tenant(), rule: rule._id, kind: rule.kind, source: b.source, sourceCode: b.sourceCode, message: b.message.slice(0, 500), recipients: rule.recipients, transport: transport.name, delivered, deliveryError, raisedAt: now })).toObject());
    }
  }
  return raised;
}

export async function listAlerts(acc: Access, q: Record<string, unknown>) {
  const limit = Math.min(200, Math.max(1, Number(q.limit) || 50));
  const rows = await DpmsAlert.find({ tenant: tenant() }).sort({ raisedAt: -1 }).limit(limit).lean();
  const sources = new Map((await DpmsDataSource.find({ tenant: tenant() }).lean()).map((s) => [String(s._id), s]));
  const out = [];
  for (const a of rows) {
    const s = a.source ? sources.get(String(a.source)) : null;
    if (s ? await coversSource(acc, "datasource.view", s) : acc.bypass || acc.hasGroup("datasource.view")) out.push(a);
  }
  return out;
}
