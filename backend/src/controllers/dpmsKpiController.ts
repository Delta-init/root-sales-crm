/**
 * DPMS Task 05: KPI definition engine endpoints. Every handler works for the signed-in user's DPMS access; the route
 * names the permission, and the service checks it again against the KPI's own scope.
 */
import type { Response, NextFunction } from "express";
import { sendError, sendSuccess } from "../utils/response.js";
import type { AuthenticatedRequest } from "../types/index.js";
import type { DpmsRequest } from "../middleware/dpmsAuth.js";
import type { Access } from "../services/dpms/authz/engine.js";
import * as kpi from "../services/dpms/kpi/service.js";
import { METRIC_AGGS, FNS, OPS, CMPS, STATES } from "../services/dpms/kpi/formula.js";
import { TARGET_TYPES, DIRECTIONS } from "../services/dpms/kpi/targets.js";
import { SCORING_METHODS } from "../services/dpms/kpi/scoring.js";
import { KPI_AGGREGATIONS, KPI_FREQUENCIES, KPI_LEVELS } from "../models/dpms/kpiModels.js";
import { MISSING_BEHAVIOURS } from "../services/dpms/kpi/eligibility.js";
import { DpmsMetricVersion } from "../models/dpms/dataModels.js";
import { tenant } from "../services/dpms/data/common.js";

const accOf = (req: AuthenticatedRequest): Access => (req as DpmsRequest).dpms!;
const body = (req: AuthenticatedRequest) => (req.body ?? {}) as Record<string, unknown>;
const handle = (message: string, fn: (req: AuthenticatedRequest) => Promise<unknown>, status = 200) =>
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      sendSuccess(res, message, await fn(req), status);
    } catch (error) {
      const e = error as { statusCode?: number; problems?: unknown; message: string };
      if (e.statusCode && e.problems) return sendError(res, e.message, e.statusCode, { problems: e.problems });
      next(error);
    }
  };


export const kpiOptions = handle("KPI options", async () => ({
  // The metric registry, read-only, so KPI authors can pick metrics without data-source rights.
  metrics: (await DpmsMetricVersion.find({ tenant: tenant(), live: true }).sort({ code: 1 }).lean()).map((m) => ({
    code: m.code, name: m.name, description: m.description, dataType: m.dataType, unit: m.unit, aggregation: m.aggregation, additive: m.additive,
    businessKeyed: !!m.businessKeyed, levels: m.levels, versionId: m.versionId, sourceSystem: m.sourceSystem, attribution: m.attribution,
  })),
  levels: KPI_LEVELS, frequencies: KPI_FREQUENCIES, aggregations: KPI_AGGREGATIONS, metricAggs: METRIC_AGGS, ops: OPS, fns: FNS, comparisons: CMPS,
  targetTypes: TARGET_TYPES, directions: DIRECTIONS, scoringMethods: SCORING_METHODS, states: STATES, missingBehaviours: MISSING_BEHAVIOURS,
}));
export const listKpisH = handle("KPIs", (req) => kpi.listKpis(accOf(req), req.query as Record<string, unknown>));
export const getKpiH = handle("KPI", (req) => kpi.getKpi(accOf(req), req.params.id));
export const createKpiH = handle("KPI draft created", (req) => kpi.createKpi(accOf(req), body(req)), 201);
export const updateKpiH = handle("KPI draft saved", (req) => kpi.updateDraft(accOf(req), req.params.id, body(req)));
export const newVersionH = handle("New version started", (req) => kpi.newVersion(accOf(req), req.params.code), 201);
export const discardKpiH = handle("Draft discarded", (req) => kpi.discardDraft(accOf(req), req.params.id));
export const submitKpiH = handle("Submitted for review", (req) => kpi.submitForReview(accOf(req), req.params.id, body(req).note));
export const reviewKpiH = handle("Review recorded", (req) => kpi.review(accOf(req), req.params.id, body(req)));
export const publishKpiH = handle("KPI published", (req) => kpi.publish(accOf(req), req.params.id, body(req)));
export const retireKpiH = handle("KPI retired", (req) => kpi.retire(accOf(req), req.params.id, body(req).reason));
export const compareKpiH = handle("Version comparison", (req) => kpi.compareVersions(accOf(req), String(req.query.a ?? ""), String(req.query.b ?? "")));
export const kpiAuditH = handle("KPI audit history", (req) => kpi.kpiAudit(accOf(req), req.params.id));
export const simulateKpiH = handle("Simulation (nothing saved)", (req) => kpi.simulate(accOf(req), body(req)));
export const validateKpiH = handle("Validation", async (req) => ({ problems: await kpi.definitionProblems(body(req) as never, String(body(req).code ?? "").toUpperCase() || undefined) }));
export const seedDemoKpisH = handle("Demonstration drafts created", (req) => kpi.seedDemonstrations(accOf(req)), 201);

/* Task 05 review (A2, A4): change approvals, recorded by one person and verified by another. */
import * as approvals from "../services/dpms/approvals.js";
export const listApprovalsH = handle("Change approvals", (req) => approvals.listApprovals(accOf(req), req.query as Record<string, unknown>));
export const recordApprovalH = handle("Change approval recorded (it authorizes nothing until verified)", (req) => approvals.recordApproval(accOf(req), body(req)), 201);
export const verifyApprovalH = handle("Change approval decided", (req) => approvals.verifyApproval(accOf(req), req.params.id, body(req)));
export const revokeApprovalH = handle("Change approval revoked", (req) => approvals.revokeApproval(accOf(req), req.params.id, body(req).reason));
