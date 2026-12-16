import { Router, type Response, type NextFunction } from "express";
import { authenticate, requireSalespeopleAccess } from "../middleware/auth.js";
import type { AuthenticatedRequest } from "../types/index.js";
import { sendSuccess, sendError } from "../utils/response.js";
import { periodOf } from "../controllers/salespersonController.js";
import { bookedMeetings } from "../services/bookedMeetingsService.js";
import { officeHasSalesperson } from "../services/officeScope.js";
import { lockFor } from "../lib/office.js";

/*
 * GET /meetings-booked?email=&from=&to= — the meetings this person booked with the mentors (2026-11-18), for the
 * salesperson and CS pages. Root admins, and whoever has Salespeople access (2026-12-04), like the salesperson page.
 * The period as theirs (Gulf time). Somebody kept to an office (2026-12-16) may ask only for a person of its own sales
 * CRMs — the address is looked up there first.
 */
const router = Router();
router.use(authenticate, requireSalespeopleAccess);

router.get("/", async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const { email, ...rest } = req.query as Record<string, unknown>;
  const period = periodOf(rest);
  if ("error" in period) return sendError(res, period.error, 400);
  try {
    const lock = lockFor(req.admin);
    if (lock && !(await officeHasSalesperson(lock, String(email ?? "")))) return sendError(res, "This person is not part of your office", 403);
    sendSuccess(res, "Meetings booked", await bookedMeetings(String(email ?? ""), period));
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    if (status) return sendError(res, (error as Error).message, status);
    next(error);
  }
});

export default router;
