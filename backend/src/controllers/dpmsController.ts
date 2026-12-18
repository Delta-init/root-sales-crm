import type { Response, NextFunction } from "express";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { DpmsSyncRun, DpmsSyncItem, outcomeOf, warningsOf, type IDpmsSyncRun } from "../models/dpms/syncModels.js";
import { startSync } from "../services/dpms/syncService.js";
import * as read from "../services/dpms/readService.js";
import * as authz from "../services/dpms/authz/admin.js";
import { denied } from "../services/dpms/authz/admin.js";
import { PERMISSIONS, ROLE_TEMPLATES, SCOPE_TYPES as AUTHZ_SCOPES } from "../services/dpms/authz/permissions.js";
import type { Access } from "../services/dpms/authz/engine.js";
import type { DpmsRequest } from "../middleware/dpmsAuth.js";
import { DpmsAudit } from "../models/dpms/syncModels.js";
import { DpmsSettingsVersion } from "../models/dpms/configModels.js";
import { DpmsGrant } from "../models/dpms/accessModels.js";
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

/** The signed-in user's DPMS access, set by the dpmsAccess middleware on every DPMS route. */
const accOf = (req: AuthenticatedRequest): Access => (req as DpmsRequest).dpms!;
const forbidden = () => Object.assign(new Error("You do not have permission to perform this action"), { statusCode: 403 });

/** GET /dpms/overview?as_of= — cut to what the user's scopes reach. */
export const getOverview = answer("DPMS overview", (req) => read.overview(read.parseAsOf(req.query.as_of), accOf(req)));
/** GET /dpms/organizations?as_of=&company=&status= */
export const getOrganizations = answer("DPMS organization", (req) => read.organizations(read.parseAsOf(req.query.as_of), req.query, accOf(req)));
/** GET /dpms/facets?as_of= — the values the Employees filters offer, inside the user's scopes. */
export const getFacets = answer("DPMS filters", (req) => read.facets(read.parseAsOf(req.query.as_of), accOf(req)));
/** GET /dpms/employees?as_of=&company=&department=&team=&designation=&status=&q=&cursor=&limit= */
export const getEmployees = answer("DPMS employees", (req) => read.employees(read.parseAsOf(req.query.as_of), req.query as Record<string, unknown>, accOf(req)));
/** GET /dpms/employees/:id */
export const getEmployee = answer("DPMS employee", (req) => read.employee(req.params.id, accOf(req)));
/** GET /dpms/audit-events?action=&entity_type=&actor=&from=&to=&cursor= */
export const getAuditEvents = answer("DPMS audit", (req) => read.auditEvents(req.query as Record<string, unknown>, accOf(req)));

/** GET /dpms/employees/export — the same list as CSV, the same scopes, every row; the export itself is audited. */
export const exportEmployees = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const acc = accOf(req);
    const t = read.parseAsOf(req.query.as_of);
    const data = await read.employees(t, { ...(req.query as Record<string, unknown>), export: true, limit: 10_000, cursor: 0 }, acc);
    const cell = (v: unknown) => {
      const x = v === null || v === undefined ? "" : String(v);
      // Quoted, and a leading = + - @ neutralised so a spreadsheet never runs it as a formula.
      return `"${(/^[=+\-@]/.test(x) ? `'${x}` : x).replace(/"/g, '""')}"`;
    };
    const lines = [["HRMS ID", "Code", "Name", "Company", "Department", "Team", "Designation", "Manager", "Status"].map(cell).join(",")];
    for (const e of data.items) {
      lines.push([e.hrmsId, e.employeeCode, e.name, e.company?.name, e.department?.name, e.team?.name, e.designation, e.manager?.name, e.status].map(cell).join(","));
    }
    await DpmsAudit.create({
      tenant: tenant(), actor: new mongoose.Types.ObjectId(acc.principal.adminId), actorLabel: acc.principal.email,
      action: "report.exported", entityType: "report", entityId: "employees", before: null,
      after: { rows: data.items.length, asOf: data.as_of, filters: JSON.stringify(req.query) }, reason: "", correlationId: "", at: new Date(),
    });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="dpms-employees-${data.as_of.slice(0, 10)}.csv"`);
    res.send("\uFEFF" + lines.join("\r\n"));
  } catch (error) {
    next(error);
  }
};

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
/*
 * Policy scope (Task 03): the group's policy is read by anybody holding policy.view (a company inherits it) and
 * changed only with policy.manage over the whole group. A company's override is read and changed only with the
 * permission over that company.
 */
async function policyGuard(req: AuthenticatedRequest, permission: "policy.view" | "policy.manage", scopeType: string, scopeId: string | null) {
  const acc = accOf(req);
  if (scopeType === "GROUP") {
    if (permission === "policy.view" ? acc.has(permission) : acc.hasGroup(permission)) return;
  } else if (scopeId && mongoose.isValidObjectId(scopeId) && (await acc.coversCompany(permission, scopeId))) return;
  if (permission === "policy.manage") await denied(acc, "policy.outside_scope", { scopeType, scope: scopeId }).catch(() => undefined);
  throw forbidden();
}
async function versionGuard(req: AuthenticatedRequest, permission: "policy.view" | "policy.manage", id: string) {
  if (!mongoose.isValidObjectId(id)) throw Object.assign(new Error("Version not found"), { statusCode: 404 });
  const v = await DpmsSettingsVersion.findOne({ _id: id, tenant: tenant() }).select("scopeType scope").lean();
  if (!v) throw Object.assign(new Error("Version not found"), { statusCode: 404 });
  await policyGuard(req, permission, v.scopeType, String(v.scope));
}

/** GET /dpms/settings/versions?scope_type=GROUP|COMPANY&scope= */
export const listPolicyVersions = answer("DPMS policy versions", async (req) => {
  const scopeType = scopeTypeOf(req.query.scope_type);
  await policyGuard(req, "policy.view", scopeType, req.query.scope ? String(req.query.scope) : null);
  return policy.listVersions(scopeType, req.query.scope ? String(req.query.scope) : null);
});
/** GET /dpms/settings/versions/:id */
export const getPolicyVersion = answer("DPMS policy version", async (req) => {
  await versionGuard(req, "policy.view", req.params.id);
  return policy.getVersion(req.params.id);
});
/** POST /dpms/settings/versions { scope_type, scope, from } — a new draft, from the latest published version or the defaults. */
export const createPolicyDraft = withProblems(async (req) => {
  const b = (req.body ?? {}) as { scope_type?: unknown; scope?: unknown; from?: unknown };
  const scopeType = scopeTypeOf(b.scope_type);
  await policyGuard(req, "policy.manage", scopeType, b.scope ? String(b.scope) : null);
  return policy.createDraft(actorOf(req), { scopeType, scopeId: b.scope ? String(b.scope) : null, from: b.from ? String(b.from) : null });
}, "Draft created", 201);
/** PUT /dpms/settings/versions/:id { config, expected_revision } — saves a draft, and answers with its problems. */
export const updatePolicyDraft = withProblems(async (req) => {
  await versionGuard(req, "policy.manage", req.params.id);
  const b = (req.body ?? {}) as { config?: unknown; expected_revision?: unknown };
  return policy.updateDraft(actorOf(req), req.params.id, { config: b.config, expectedRevision: Number(b.expected_revision) });
}, "Draft saved");
/** DELETE /dpms/settings/versions/:id — discards a draft. */
export const discardPolicyDraft = withProblems(async (req) => {
  await versionGuard(req, "policy.manage", req.params.id);
  return policy.discardDraft(actorOf(req), req.params.id);
}, "Draft discarded");
/** POST /dpms/settings/versions/:id/publish { effective_from, effective_to?, reason, expected_revision } */
export const publishPolicy = withProblems(async (req) => {
  await versionGuard(req, "policy.manage", req.params.id);
  const b = (req.body ?? {}) as { effective_from?: unknown; effective_to?: unknown; reason?: unknown; expected_revision?: unknown };
  return policy.publish(actorOf(req), req.params.id, {
    effectiveFrom: String(b.effective_from ?? ""), effectiveTo: b.effective_to ? String(b.effective_to) : null,
    reason: String(b.reason ?? ""), expectedRevision: Number(b.expected_revision),
  });
}, "Version published");
/** POST /dpms/settings/versions/:id/retire { reason } */
export const retirePolicy = withProblems(async (req) => {
  await versionGuard(req, "policy.manage", req.params.id);
  return policy.retire(actorOf(req), req.params.id, { reason: String((req.body ?? {}).reason ?? "") });
}, "Version retired");
/** GET /dpms/settings/resolve?entity=&date= — the policy for a company, unit, person or subject on a day. */
export const resolvePolicy = answer("DPMS resolved policy", async (req) => {
  const day = req.query.date ? String(req.query.date) : "";
  const at = day ? read.parseAsOf(day) : new Date();
  const r = await policy.resolve(req.query.entity ? String(req.query.entity) : null, at);
  // An entity in a company the user doesn't cover is "not found".
  if (r.company ? !(await accOf(req).coversCompany("policy.view", r.company.id)) : !accOf(req).has("policy.view")) {
    throw Object.assign(new Error("No such company, unit, person or assessment subject"), { statusCode: 404 });
  }
  return r;
});
/** POST /dpms/settings/preview { version, scores: number[], items: [{ id, weight, value }] } */
export const previewPolicy = withProblems(async (req) => {
  const b = (req.body ?? {}) as { version?: unknown; scores?: unknown; items?: unknown };
  await versionGuard(req, "policy.view", String(b.version ?? ""));
  return policy.preview({
    versionId: b.version ? String(b.version) : undefined,
    scores: Array.isArray(b.scores) ? b.scores : [],
    items: Array.isArray(b.items) ? (b.items as policy.PreviewItem[]).map((i) => ({ id: String(i?.id ?? ""), weight: Number(i?.weight), value: i?.value === "NA" ? NOT_APPLICABLE : i?.value })) : [],
  });
}, "DPMS preview");
/** GET /dpms/settings/periods?entity=&date=&type=&from=&to= */
export const policyPeriods = answer("DPMS periods", async (req) => {
  const p = await policy.periods({
  entity: req.query.entity ? String(req.query.entity) : null,
  date: req.query.date ? String(req.query.date) : undefined,
  type: req.query.type ? String(req.query.type).toUpperCase() : undefined,
  from: req.query.from ? String(req.query.from) : undefined,
    to: req.query.to ? String(req.query.to) : undefined,
  });
  const company = req.query.entity ? (await policy.resolve(String(req.query.entity), new Date())).company : null;
  if (company ? !(await accOf(req).coversCompany("policy.view", company.id)) : !accOf(req).has("policy.view")) {
    throw Object.assign(new Error("No such company, unit, person or assessment subject"), { statusCode: 404 });
  }
  return p;
});

/* ── Permissions and access (Task 03, 2026-12-17) ─────────────────────────── */

/** GET /dpms/me — who the user is in DPMS and what they hold. The screens use it to show menus; the API decides. */
export const me = answer("DPMS identity", async (req) => {
  const acc = accOf(req);
  return {
    mode: acc.mode,
    rootAdminBypass: acc.bypass,
    principal: acc.principal,
    grants: acc.grants,
    permissions: acc.bypass ? PERMISSIONS.map((p) => p.key) : [...new Set(acc.grants.flatMap((g) => g.permissions))],
  };
});
/** GET /dpms/security/permissions — every permission and the starting roles. */
export const permissionRegistry = answer("DPMS permissions", async () => ({ permissions: PERMISSIONS, scopes: AUTHZ_SCOPES, templates: ROLE_TEMPLATES }));
/** GET /dpms/security/roles */
export const listRolesHandler = answer("DPMS roles", async () => {
  const roles = await authz.listRoles();
  const holders = await DpmsGrant.aggregate<{ _id: unknown; n: number }>([
    { $match: { tenant: tenant(), revokedAt: null, $or: [{ validTo: null }, { validTo: { $gt: new Date() } }] } },
    { $group: { _id: "$role", n: { $sum: 1 } } },
  ]);
  const count = new Map(holders.map((h) => [String(h._id), h.n]));
  return roles.map((r) => ({ ...r, activeGrants: count.get(String(r._id)) ?? 0 }));
});
const groupSecurity = async (req: AuthenticatedRequest) => {
  const acc = accOf(req);
  if (!acc.hasGroup("security.manage")) {
    await denied(acc, "roles.change_without_group_scope", { path: req.originalUrl.split("?")[0] }).catch(() => undefined);
    throw forbidden();
  }
  return acc;
};
/** POST /dpms/security/roles { key?, name, description, permissions[], scopes[] } — roles are group-wide: group security admins only. */
export const createRoleHandler = withProblems(async (req) => authz.createRole(await groupSecurity(req), req.body ?? {}), "Role created", 201);
/** PUT /dpms/security/roles/:id { name, description, permissions[], scopes[], expected_revision } */
export const updateRoleHandler = withProblems(async (req) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  return authz.updateRole(await groupSecurity(req), req.params.id, { ...b, expectedRevision: Number(b.expected_revision) });
}, "Role saved");
/** POST /dpms/security/roles/:id/archive { reason } */
export const archiveRoleHandler = withProblems(async (req) => authz.archiveRole(await groupSecurity(req), req.params.id, String((req.body ?? {}).reason ?? "")), "Role archived");
/** GET /dpms/security/grants?principal= — every grant the user's security scope reaches, with its status. */
export const listGrantsHandler = answer("DPMS access grants", async (req) => {
  const acc = accOf(req);
  const all = await authz.listGrants({ principal: req.query.principal ? String(req.query.principal) : null });
  const out = [];
  for (const g of all) if (await authz.grantVisibleTo(acc, g.scopeType, g.scope ? String(g.scope) : null)) out.push(g);
  return out;
});
/** POST /dpms/security/grants { principal, role, scope_type, scope?, valid_from?, valid_to?, history_access?, history_approval_ref?, reason } */
export const createGrantHandler = withProblems(async (req) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  return authz.createGrant(accOf(req), {
    principal: String(b.principal ?? ""), role: String(b.role ?? ""), scopeType: String(b.scope_type ?? ""),
    scope: b.scope ? String(b.scope) : null, validFrom: b.valid_from ? String(b.valid_from) : null, validTo: b.valid_to ? String(b.valid_to) : null,
    historyAccess: b.history_access ? String(b.history_access) : undefined, historyApprovalRef: b.history_approval_ref ? String(b.history_approval_ref) : "",
    reason: String(b.reason ?? ""),
  });
}, "Access granted", 201);
/** POST /dpms/security/grants/:id/revoke { reason } */
export const revokeGrantHandler = withProblems(async (req) => authz.revokeGrant(accOf(req), req.params.id, String((req.body ?? {}).reason ?? "")), "Access revoked");
/** POST /dpms/security/grants/:id/approve-history { note } — a second administrator approves full-history access. */
export const approveHistoryHandler = withProblems(async (req) => authz.approveHistory(accOf(req), req.params.id, String((req.body ?? {}).note ?? "")), "Full-history access approved");
/** GET /dpms/security/identity-links — every verified, suspended and removed link. */
export const listIdentityLinksHandler = answer("DPMS identity links", async (req) => {
  if (!accOf(req).hasGroup("security.manage")) throw forbidden();
  return authz.listIdentityLinks();
});
/** POST /dpms/security/identity-links { principal, employee, reason } */
export const verifyIdentityLinkHandler = withProblems(async (req) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  return authz.verifyIdentityLink(accOf(req), { principal: String(b.principal ?? ""), employee: String(b.employee ?? ""), reason: String(b.reason ?? "") });
}, "Identity link verified", 201);
/** POST /dpms/security/identity-links/:id/remove { reason } */
export const removeIdentityLinkHandler = withProblems(async (req) => authz.removeIdentityLink(accOf(req), req.params.id, String((req.body ?? {}).reason ?? "")), "Identity link removed");
/** GET /dpms/security/principals?q= — Root users, with the HRMS employee each is matched to. */
export const listPrincipalsHandler = answer("Root users", (req) => authz.listPrincipals(String(req.query.q ?? "")));
/** GET /dpms/security/effective?principal=&permission=&employee=&unit=&date= — what a person can reach, and why. */
export const effectiveHandler = answer("DPMS effective access", (req) => authz.effectiveAccess(accOf(req), String(req.query.principal ?? ""), req.query.permission ? {
  permission: String(req.query.permission),
  employee: req.query.employee ? String(req.query.employee) : undefined,
  unit: req.query.unit ? String(req.query.unit) : undefined,
  date: req.query.date ? read.parseAsOf(req.query.date) : undefined,
} : undefined));
