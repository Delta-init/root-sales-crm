/**
 * DPMS Task 06: scorecard template and plan assignment endpoints. Each route names a permission; every service checks
 * it again against the record's own scope (company, department or person).
 */
import type { Response, NextFunction } from "express";
import { sendError, sendSuccess } from "../utils/response.js";
import type { AuthenticatedRequest } from "../types/index.js";
import type { DpmsRequest } from "../middleware/dpmsAuth.js";
import type { Access } from "../services/dpms/authz/engine.js";
import * as T from "../services/dpms/scorecard/templates.js";
import * as A from "../services/dpms/scorecard/assignments.js";
import * as O from "../services/dpms/scorecard/overrides.js";
import * as P from "../services/dpms/scorecard/plans.js";
import { seedTemplateDemonstrations } from "../services/dpms/scorecard/demonstrations.js";
import { PRECEDENCE, OVERRIDE_ORDER, PLAN_STATES } from "../services/dpms/scorecard/resolve.js";
import { ASSESSMENT_LEVELS, ASSIGNMENT_TARGETS, OVERRIDE_LAYERS, TEMPLATE_FREQUENCIES } from "../models/dpms/scorecardModels.js";
import { DpmsKpiVersion } from "../models/dpms/kpiModels.js";
import { DpmsDesignation } from "../models/dpms/peopleModels.js";
import { tenant } from "../services/dpms/data/common.js";

const accOf = (req: AuthenticatedRequest): Access => (req as DpmsRequest).dpms!;
const body = (req: AuthenticatedRequest) => (req.body ?? {}) as Record<string, unknown>;
const q = (req: AuthenticatedRequest) => req.query as Record<string, unknown>;
const id = (req: AuthenticatedRequest) => String(req.params.id);
const handle = (message: string, fn: (req: AuthenticatedRequest) => Promise<unknown>, status = 200) =>
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      sendSuccess(res, message, await fn(req), status);
    } catch (error) {
      const e = error as { statusCode?: number; problems?: unknown; refused?: unknown; conflicts?: unknown; reasons?: unknown; readiness?: unknown; message: string };
      if (e.statusCode && (e.problems || e.refused || e.conflicts || e.reasons || e.readiness)) return sendError(res, e.message, e.statusCode, { problems: e.problems, refused: e.refused, conflicts: e.conflicts, reasons: e.reasons, readiness: e.readiness });
      next(error);
    }
  };

export const options = handle("Scorecard options", async () => ({
  levels: ASSESSMENT_LEVELS, frequencies: TEMPLATE_FREQUENCIES, targets: ASSIGNMENT_TARGETS, overrideLayers: OVERRIDE_LAYERS,
  precedence: PRECEDENCE, overrideOrder: OVERRIDE_ORDER, states: PLAN_STATES,
  // Published KPIs, for the KPI selector (read-only; no KPI rights needed to see what can be used).
  kpis: (await DpmsKpiVersion.find({ tenant: tenant(), status: { $in: ["published", "retired"] } }).sort({ code: 1, version: -1 }).select("code versionId name category unit levels direction target scoring live effectiveFrom effectiveTo status demonstration").lean()),
  demonstrationKpis: (await DpmsKpiVersion.find({ tenant: tenant(), "demonstration.is": true }).select("code name category levels demonstration").lean()),
  designations: (await DpmsDesignation.find({ tenant: tenant(), status: "active" }).sort({ name: 1 }).select("code name").lean()),
}));

export const listTemplatesH = handle("Templates", (req) => T.listTemplates(accOf(req), q(req)));
export const getTemplateH = handle("Template", (req) => T.getTemplate(accOf(req), id(req)));
export const createTemplateH = handle("Template drafted", (req) => T.createTemplate(accOf(req), body(req)), 201);
export const validateTemplateH = handle("Template checked", async (req) => { const r = await T.templateProblems(body(req) as never); return { problems: r.problems, warnings: r.warnings, readiness: r.readiness, policy: { policyKey: r.policy.policyKey, weightage: r.policy.config.weightage } }; });
export const updateTemplateH = handle("Template saved", (req) => T.updateTemplate(accOf(req), id(req), body(req)));
export const discardTemplateH = handle("Draft discarded", (req) => T.discardTemplate(accOf(req), id(req)));
export const cloneTemplateH = handle("Template cloned", (req) => T.cloneTemplate(accOf(req), id(req), body(req)), 201);
export const submitTemplateH = handle("Submitted for review", (req) => T.submitTemplate(accOf(req), id(req), body(req).note));
export const reviewTemplateH = handle("Review recorded", (req) => T.reviewTemplate(accOf(req), id(req), body(req)));
export const publishTemplateH = handle("Template published", (req) => T.publishTemplate(accOf(req), id(req), body(req)));
export const retireTemplateH = handle("Template retired", (req) => T.retireTemplate(accOf(req), id(req), body(req)));
export const compareTemplatesH = handle("Comparison", (req) => T.compareTemplates(accOf(req), String(q(req).a ?? ""), String(q(req).b ?? "")));
export const templateAuditH = handle("Template audit", (req) => T.templateAudit(accOf(req), id(req), req.query as Record<string, unknown>));
export const seedDemoTemplatesH = handle("Demonstration templates", (req) => seedTemplateDemonstrations(accOf(req)));

export const listAssignmentsH = handle("Assignments", (req) => A.listAssignments(accOf(req), q(req)));
export const createAssignmentH = handle("Assigned", (req) => A.createAssignment(accOf(req), body(req)), 201);
export const decideAssignmentH = handle("Decision recorded", (req) => A.decideAssignment(accOf(req), id(req), body(req)));
export const endAssignmentH = handle("Assignment ended", (req) => A.endAssignment(accOf(req), id(req), body(req)));
export const bulkPreviewH = handle("Bulk preview", (req) => A.bulkPreview(accOf(req), body(req)));
export const bulkCommitH = handle("Bulk assignment recorded", (req) => A.bulkCommit(accOf(req), body(req)), 201);

export const listOverridesH = handle("Overrides", (req) => O.listOverrides(accOf(req), q(req)));
export const requestOverrideH = handle("Override requested", (req) => O.requestOverride(accOf(req), body(req)), 201);
export const decideOverrideH = handle("Decision recorded", (req) => O.decideOverride(accOf(req), id(req), body(req)));
export const revokeOverrideH = handle("Override closed", (req) => O.revokeOverride(accOf(req), id(req), body(req)));

export const employeePlanH = handle("Plan", (req) => P.employeePlan(accOf(req), id(req), q(req)));
export const unitPlanH = handle("Plan", (req) => P.unitPlan(accOf(req), id(req), q(req)));
export const coverageH = handle("Coverage", (req) => P.coverage(accOf(req), q(req)));
export const freezePlanH = handle("Plan frozen", (req) => P.freezePlan(accOf(req), body(req)), 201);
export const listSnapshotsH = handle("Frozen plans", (req) => P.listSnapshots(accOf(req), q(req)));
export const getSnapshotH = handle("Frozen plan", (req) => P.getSnapshot(accOf(req), id(req)));
export const reproduceSnapshotH = handle("Reproduction", (req) => P.reproduceSnapshot(accOf(req), id(req)));
export const scorecardAuditH = handle("Plan history", (req) => P.scorecardAudit(accOf(req), q(req)));
