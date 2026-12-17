import type { Response, NextFunction } from "express";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { DpmsSyncRun, DpmsSyncItem, outcomeOf, warningsOf, type IDpmsSyncRun } from "../models/dpms/syncModels.js";
import { startSync } from "../services/dpms/syncService.js";
import * as read from "../services/dpms/readService.js";
import * as policy from "../services/dpms/policy/service.js";
import { DEFAULT_POLICY } from "../services/dpms/policy/defaults.js";
import { NOT_APPLICABLE } from "../services/dpms/policy/scoring.js";
import {
  ACTIVE_SCOPE_TYPES, CALCULATION_FREQUENCIES, CAPPING_MODES, FREQUENCIES, GRADE_ON, MISSING_DATA_POLICIES,
  NOT_APPLICABLE_POLICIES, PERIOD_TYPES, ROUNDING_METHODS, SCOPE_TYPES, type ScopeType,
} from "../services/dpms/policy/types.js";
import { hrmsSigningConfigured } from "../lib/hrmsClient.js";
import { sendError, sendSuccess } from "../utils/response.js";
import type { AuthenticatedRequest } from "../types/index.js";

/**
 * DPMS synchronization API (Task 001, phase 3, 2026-12-17). Root admins only
 * until DPMS's own scoped grants arrive (phase 4); see dpmsRoutes.ts.
 */

const STALE_AFTER_MS = 26 * 60 * 60 * 1000;
const tenant = () => env.DPMS_TENANT;

const pageSize = (raw: unknown, max = 100) => Math.min(max, Math.max(1, Number(raw) || 20));

/** Every run with its outcome and warnings, worked out for runs saved before those were stored. */
const withOutcome = <T extends Pick<IDpmsSyncRun, "status"> & Partial<IDpmsSyncRun>>(r: T) => ({
  ...r,
  outcome: outcomeOf(r),
  warnings: r.warnings?.length ? r.warnings : warningsOf(r),
});

/** GET /dpms/sync-status — the health line for the Overview and Sync screens. */
export const syncStatus = async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const [lastSuccess, running, latest, openQuarantine, openReview] = await Promise.all([
      // Successful, with or without warnings. A run where a company failed isn't a success for the screens.
      DpmsSyncRun.findOne({ tenant: tenant(), source: "hrms", status: "succeeded" }).sort({ finishedAt: -1 }).lean(),
      DpmsSyncRun.findOne({ tenant: tenant(), source: "hrms", status: "running" }).lean(),
      DpmsSyncRun.findOne({ tenant: tenant(), source: "hrms" }).sort({ startedAt: -1 }).lean(),
      DpmsSyncItem.countDocuments({ tenant: tenant(), status: "open", kind: "quarantine" }),
      DpmsSyncItem.countDocuments({ tenant: tenant(), status: "open", kind: "review" }),
    ]);
    const asOf = new Date();
    sendSuccess(res, "DPMS sync status", {
      as_of: asOf.toISOString(),
      configured: hrmsSigningConfigured(),
      source: "hrms",
      lastSuccessAt: lastSuccess?.finishedAt ?? null,
      stale: !lastSuccess?.finishedAt || asOf.getTime() - lastSuccess.finishedAt.getTime() > STALE_AFTER_MS,
      running: running ? { id: running._id, startedAt: running.startedAt, mode: running.mode } : null,
      latest: latest ? withOutcome(latest) : null,
      open: { quarantined: openQuarantine, review: openReview },
    });
  } catch (error) {
    next(error);
  }
};

/** GET /dpms/sync-runs?status=&cursor=&limit= — newest first; cursor is the last row's id. */
export const listRuns = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const filter: Record<string, unknown> = { tenant: tenant(), source: "hrms" };
    const status = String(req.query.status ?? "");
    if (status) {
      if (!["running", "succeeded", "partial", "failed"].includes(status)) return sendError(res, "Unknown status", 400);
      filter.status = status;
    }
    const cursor = String(req.query.cursor ?? "");
    if (cursor) {
      if (!mongoose.isValidObjectId(cursor)) return sendError(res, "Invalid cursor", 400);
      filter._id = { $lt: new mongoose.Types.ObjectId(cursor) };
    }
    const limit = pageSize(req.query.limit);
    const items = await DpmsSyncRun.find(filter).sort({ _id: -1 }).limit(limit + 1).lean();
    const more = items.length > limit;
    const page = items.slice(0, limit);
    sendSuccess(res, "DPMS sync runs", {
      items: page.map(withOutcome),
      cursor: more ? String(page[page.length - 1]._id) : null,
      as_of: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /dpms/sync-runs { mode?: "incremental" | "full", idempotency_key?: string }
 * 202 with the run's id; it carries on in the background. The same key twice
 * answers the first run (200) instead of starting another.
 */
export const triggerRun = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const body = (req.body ?? {}) as { mode?: unknown; idempotency_key?: unknown };
    const mode = body.mode === undefined ? "incremental" : body.mode;
    if (mode !== "incremental" && mode !== "full") return sendError(res, "mode is incremental or full", 422);
    let key: string | null = null;
    if (body.idempotency_key !== undefined) {
      if (typeof body.idempotency_key !== "string" || !/^[\w.:-]{8,100}$/.test(body.idempotency_key)) {
        return sendError(res, "idempotency_key is 8–100 letters, digits or . _ : -", 422);
      }
      key = body.idempotency_key;
    }
    // The person really at the keyboard, when a root admin is looking as somebody else.
    const who = req.admin!.impersonatedBy ?? { id: req.admin!.adminId, email: req.admin!.email };
    const { run, reused } = await startSync({
      mode,
      trigger: "manual",
      requestedBy: new mongoose.Types.ObjectId(who.id),
      requestedByEmail: who.email,
      idempotencyKey: key,
    });
    sendSuccess(res, reused ? "That sync was already started" : "Sync started", { id: run._id, status: run.status, mode: run.mode }, reused ? 200 : 202);
  } catch (error) {
    next(error);
  }
};

/** GET /dpms/sync-runs/:id — counts, reconciliation and the rows this run set aside. */
export const getRun = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return sendError(res, "Sync run not found", 404);
    const run = await DpmsSyncRun.findOne({ _id: req.params.id, tenant: tenant() }).lean();
    if (!run) return sendError(res, "Sync run not found", 404);
    const items = await DpmsSyncItem.find({ tenant: tenant(), lastRun: run._id }).sort({ lastSeenAt: -1 }).limit(500).lean();
    sendSuccess(res, "DPMS sync run", { run: withOutcome(run), items });
  } catch (error) {
    next(error);
  }
};

/** GET /dpms/sync-items?status=open&kind=quarantine|review&entity=&cursor=&limit= */
export const listItems = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const filter: Record<string, unknown> = { tenant: tenant() };
    const status = String(req.query.status ?? "open");
    if (!["open", "resolved"].includes(status)) return sendError(res, "status is open or resolved", 400);
    filter.status = status;
    const kind = String(req.query.kind ?? "");
    if (kind) {
      if (!["quarantine", "review"].includes(kind)) return sendError(res, "kind is quarantine or review", 400);
      filter.kind = kind;
    }
    const entity = String(req.query.entity ?? "");
    if (entity) {
      if (!["organization", "department", "employee", "history"].includes(entity)) return sendError(res, "Unknown entity", 400);
      filter.entity = entity;
    }
    const cursor = String(req.query.cursor ?? "");
    if (cursor) {
      if (!mongoose.isValidObjectId(cursor)) return sendError(res, "Invalid cursor", 400);
      filter._id = { $lt: new mongoose.Types.ObjectId(cursor) };
    }
    const limit = pageSize(req.query.limit, 200);
    const items = await DpmsSyncItem.find(filter).sort({ _id: -1 }).limit(limit + 1).lean();
    const more = items.length > limit;
    const page = items.slice(0, limit);
    sendSuccess(res, "DPMS sync items", { items: page, cursor: more ? String(page[page.length - 1]._id) : null, as_of: new Date().toISOString() });
  } catch (error) {
    next(error);
  }
};

/* ── The Performance Org's read screens (2026-12-17) ───────────────────────── */


type Handler = (req: AuthenticatedRequest) => Promise<unknown>;
const answer = (message: string, fn: Handler) => async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, message, await fn(req));
  } catch (error) {
    next(error);
  }
};

/** GET /dpms/overview?as_of= */
export const getOverview = answer("DPMS overview", (req) => read.overview(read.parseAsOf(req.query.as_of)));
/** GET /dpms/organizations?as_of=&company=&status= */
export const getOrganizations = answer("DPMS organization", (req) => read.organizations(read.parseAsOf(req.query.as_of), req.query));
/** GET /dpms/facets?as_of= — the values the Employees filters offer. */
export const getFacets = answer("DPMS filters", (req) => read.facets(read.parseAsOf(req.query.as_of)));
/** GET /dpms/employees?as_of=&company=&department=&team=&designation=&status=&q=&cursor=&limit= */
export const getEmployees = answer("DPMS employees", (req) => read.employees(read.parseAsOf(req.query.as_of), req.query as Record<string, unknown>));
/** GET /dpms/employees/:id */
export const getEmployee = answer("DPMS employee", (req) => read.employee(req.params.id));
/** GET /dpms/audit-events?action=&entity_type=&actor=&from=&to=&cursor= */
export const getAuditEvents = answer("DPMS audit", (req) => read.auditEvents(req.query as Record<string, unknown>));

/* ── Performance settings and grading (Task 02, 2026-12-17) ────────────────── */

const actorOf = (req: AuthenticatedRequest): policy.Actor => {
  const who = req.admin!.impersonatedBy ?? { id: req.admin!.adminId, email: req.admin!.email };
  return { id: new mongoose.Types.ObjectId(who.id), email: who.email };
};
const scopeTypeOf = (raw: unknown): ScopeType => {
  const s = String(raw ?? "GROUP").toUpperCase();
  if (!(SCOPE_TYPES as readonly string[]).includes(s)) throw Object.assign(new Error("scope_type is GROUP or COMPANY"), { statusCode: 400 });
  return s as ScopeType;
};
/** A 422 with the field-by-field problems the engine found, so the screen can put each one by its field. */
const withProblems = (fn: (req: AuthenticatedRequest) => Promise<unknown>, message: string, status = 200) =>
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      sendSuccess(res, message, await fn(req), status);
    } catch (error) {
      const e = error as { statusCode?: number; problems?: unknown; conflict?: unknown; currentRevision?: unknown; message: string };
      if (e.statusCode && (e.problems || e.conflict || e.currentRevision)) {
        return sendError(res, e.message, e.statusCode, { problems: e.problems, conflict: e.conflict, currentRevision: e.currentRevision });
      }
      next(error);
    }
  };

/** GET /dpms/settings/options — the choices each setting offers, and the proposed defaults. */
export const settingsOptions = answer("DPMS settings options", async () => ({
  defaults: DEFAULT_POLICY,
  frequencies: FREQUENCIES, calculationFrequencies: CALCULATION_FREQUENCIES, periodTypes: PERIOD_TYPES,
  rounding: ROUNDING_METHODS, capping: CAPPING_MODES, gradeOn: GRADE_ON,
  missingData: MISSING_DATA_POLICIES, notApplicable: NOT_APPLICABLE_POLICIES,
  scopeTypes: { active: ACTIVE_SCOPE_TYPES, reserved: SCOPE_TYPES.filter((s) => !ACTIVE_SCOPE_TYPES.includes(s)) },
}));
/** GET /dpms/settings/versions?scope_type=GROUP|COMPANY&scope= */
export const listPolicyVersions = answer("DPMS policy versions", (req) => policy.listVersions(scopeTypeOf(req.query.scope_type), req.query.scope ? String(req.query.scope) : null));
/** GET /dpms/settings/versions/:id */
export const getPolicyVersion = answer("DPMS policy version", (req) => policy.getVersion(req.params.id));
/** POST /dpms/settings/versions { scope_type, scope, from } — a new draft, from the latest published version or the defaults. */
export const createPolicyDraft = withProblems((req) => {
  const b = (req.body ?? {}) as { scope_type?: unknown; scope?: unknown; from?: unknown };
  return policy.createDraft(actorOf(req), { scopeType: scopeTypeOf(b.scope_type), scopeId: b.scope ? String(b.scope) : null, from: b.from ? String(b.from) : null });
}, "Draft created", 201);
/** PUT /dpms/settings/versions/:id { config, expected_revision } — saves a draft, and answers with its problems. */
export const updatePolicyDraft = withProblems((req) => {
  const b = (req.body ?? {}) as { config?: unknown; expected_revision?: unknown };
  return policy.updateDraft(actorOf(req), req.params.id, { config: b.config, expectedRevision: Number(b.expected_revision) });
}, "Draft saved");
/** DELETE /dpms/settings/versions/:id — discards a draft. */
export const discardPolicyDraft = withProblems((req) => policy.discardDraft(actorOf(req), req.params.id), "Draft discarded");
/** POST /dpms/settings/versions/:id/publish { effective_from, effective_to?, reason, expected_revision } */
export const publishPolicy = withProblems((req) => {
  const b = (req.body ?? {}) as { effective_from?: unknown; effective_to?: unknown; reason?: unknown; expected_revision?: unknown };
  return policy.publish(actorOf(req), req.params.id, {
    effectiveFrom: String(b.effective_from ?? ""), effectiveTo: b.effective_to ? String(b.effective_to) : null,
    reason: String(b.reason ?? ""), expectedRevision: Number(b.expected_revision),
  });
}, "Version published");
/** POST /dpms/settings/versions/:id/retire { reason } */
export const retirePolicy = withProblems((req) => policy.retire(actorOf(req), req.params.id, { reason: String((req.body ?? {}).reason ?? "") }), "Version retired");
/** GET /dpms/settings/resolve?entity=&date= — the policy for a company, unit, person or subject on a day. */
export const resolvePolicy = answer("DPMS resolved policy", (req) => {
  const day = req.query.date ? String(req.query.date) : "";
  const at = day ? read.parseAsOf(day) : new Date();
  return policy.resolve(req.query.entity ? String(req.query.entity) : null, at);
});
/** POST /dpms/settings/preview { version, scores: number[], items: [{ id, weight, value }] } */
export const previewPolicy = withProblems((req) => {
  const b = (req.body ?? {}) as { version?: unknown; scores?: unknown; items?: unknown };
  return policy.preview({
    versionId: b.version ? String(b.version) : undefined,
    scores: Array.isArray(b.scores) ? b.scores : [],
    items: Array.isArray(b.items) ? (b.items as policy.PreviewItem[]).map((i) => ({ id: String(i?.id ?? ""), weight: Number(i?.weight), value: i?.value === "NA" ? NOT_APPLICABLE : i?.value })) : [],
  });
}, "DPMS preview");
/** GET /dpms/settings/periods?entity=&date=&type=&from=&to= */
export const policyPeriods = answer("DPMS periods", (req) => policy.periods({
  entity: req.query.entity ? String(req.query.entity) : null,
  date: req.query.date ? String(req.query.date) : undefined,
  type: req.query.type ? String(req.query.type).toUpperCase() : undefined,
  from: req.query.from ? String(req.query.from) : undefined,
  to: req.query.to ? String(req.query.to) : undefined,
}));
