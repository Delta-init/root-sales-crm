/**
 * DPMS Task 08A: employee scorecards and "My Performance". Read-only endpoints over stored results; the service
 * checks every request against the reader's scope and the verified identity link.
 */
import type { Response, NextFunction } from "express";
import { sendError, sendSuccess } from "../utils/response.js";
import type { AuthenticatedRequest } from "../types/index.js";
import type { DpmsRequest } from "../middleware/dpmsAuth.js";
import type { Access } from "../services/dpms/authz/engine.js";
import * as S from "../services/dpms/scorecard/employeeScorecard.js";

const accOf = (req: AuthenticatedRequest): Access => (req as DpmsRequest).dpms!;
const handle = (message: string, fn: (req: AuthenticatedRequest) => Promise<unknown>) =>
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      sendSuccess(res, message, await fn(req));
    } catch (error) {
      const e = error as { statusCode?: number; message: string };
      if (e.statusCode && e.statusCode < 500) return sendError(res, e.message, e.statusCode);
      next(error);
    }
  };

export const myPerformanceH = handle("My performance", (req) => S.myPerformance(accOf(req)));
export const myScorecardH = handle("Scorecard", (req) => S.getScorecard(accOf(req), String(req.params.id), { self: true }));
export const scorecardH = handle("Scorecard", (req) => S.getScorecard(accOf(req), String(req.params.id)));
