/**
 * DPMS Task 07: calculation endpoints. Each route names a permission; every service checks it again against the
 * run's or result's own scope (the companies and departments it covers, historically).
 */
import type { Response, NextFunction } from "express";
import { sendError, sendSuccess } from "../utils/response.js";
import type { AuthenticatedRequest } from "../types/index.js";
import type { DpmsRequest } from "../middleware/dpmsAuth.js";
import type { Access } from "../services/dpms/authz/engine.js";
import * as R from "../services/dpms/calc/runs.js";

const accOf = (req: AuthenticatedRequest): Access => (req as DpmsRequest).dpms!;
const body = (req: AuthenticatedRequest) => (req.body ?? {}) as Record<string, unknown>;
const q = (req: AuthenticatedRequest) => req.query as Record<string, unknown>;
const id = (req: AuthenticatedRequest) => String(req.params.id);
const handle = (message: string, fn: (req: AuthenticatedRequest) => Promise<unknown>, status = 200) =>
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      sendSuccess(res, message, await fn(req), status);
    } catch (error) {
      const e = error as { statusCode?: number; message: string };
      if (e.statusCode && e.statusCode < 500) return sendError(res, e.message, e.statusCode);
      next(error);
    }
  };

export const optionsH = handle("Calculation options", (req) => R.calcOptions(accOf(req)));
export const overviewH = handle("Calculation overview", (req) => R.overview(accOf(req)));
export const readinessH = handle("Readiness", (req) => R.readiness(accOf(req), body(req)));
export const createRunH = handle("Run queued", (req) => R.createRun(accOf(req), body(req)), 201);
export const listRunsH = handle("Runs", (req) => R.listRuns(accOf(req), q(req)));
export const getRunH = handle("Run", (req) => R.getRun(accOf(req), id(req)));
export const cancelRunH = handle("Cancellation recorded", (req) => R.cancelRun(accOf(req), id(req), body(req).reason));
export const retryRunH = handle("Run queued again", (req) => R.retryRun(accOf(req), id(req), body(req).reason));
export const affectedH = handle("Affected entities", (req) => R.affected(accOf(req), id(req)));
export const recalculateH = handle("Recalculation queued", (req) => R.recalculate(accOf(req), id(req), body(req)), 201);
export const listResultsH = handle("Results", (req) => R.listResults(accOf(req), q(req)));
export const getResultH = handle("Result", (req) => R.getResult(accOf(req), id(req)));
export const reproduceResultH = handle("Reproduction", (req) => R.reproduceResult(accOf(req), id(req)));
export const historyH = handle("Result history", (req) => R.resultHistory(accOf(req), id(req), q(req)));
export const compareH = handle("Run comparison", (req) => R.compareRuns(accOf(req), String(q(req).a ?? ""), String(q(req).b ?? ""), q(req)));
export const listSchedulesH = handle("Schedules", (req) => R.listSchedules(accOf(req)));
export const createScheduleH = handle("Schedule saved (disabled)", (req) => R.saveSchedule(accOf(req), null, body(req)), 201);
export const updateScheduleH = handle("Schedule saved", (req) => R.saveSchedule(accOf(req), id(req), body(req)));
export const calcAuditH = handle("Calculation audit", (req) => R.calcAudit(accOf(req), q(req)));
