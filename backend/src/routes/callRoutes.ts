import { Router, type Response, type NextFunction } from "express";
import { overview, recording } from "../controllers/callsController.js";
import { authenticate, requirePendingTab } from "../middleware/auth.js";
import { CALL_PORTALS } from "../services/callsService.js";
import type { AuthenticatedRequest } from "../types/index.js";
import { sendError } from "../utils/response.js";
import { lockFor } from "../lib/office.js";

const router = Router();

/*
 * Every portal's 3CX calls and their recordings (2026-10-14) — root admins
 * only, like the Salespeople page: it is everybody's calls, in every portal.
 * Guarded here as well as hidden in the menu.
 */
router.use(authenticate);

/** A sales CRM's portal code (never CS Portal's), as the calls route knows them. */
const isSalesPortal = (code: string): boolean => code !== "commission" && Boolean(CALL_PORTALS[code]);
/** Whether a sales CRM is somebody's to ask about: anybody's, unless they are kept to an office (2026-12-16) — then its own. */
const inOffice = (req: AuthenticatedRequest, code: string): boolean => {
  const lock = lockFor(req.admin);
  return !lock || lock.rule.salesCodes.includes(code);
};

/**
 * The calls list: root admins — and, since 2026-12-04, whoever has Salespeople access, for ONE salesperson of a sales
 * CRM (the salesperson page's card asks `?person=<crm>|u:<user id>`). Everybody's calls, a CRM's calls with nobody
 * on them, and CS Portal's calls stay root admins only.
 */
export const mayListCalls = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
  const a = req.admin;
  if (a?.role === "root_admin") return next();
  const person = typeof req.query.person === "string" ? req.query.person : "";
  const [code = "", ...rest] = person.split("|");
  if (a?.salespeopleAccess === true && isSalesPortal(code) && inOffice(req, code) && rest.join("|").startsWith("u:")) return next();
  sendError(res, "You do not have permission to perform this action", 403);
};
router.get("/", mayListCalls, overview);
// A recording also plays for somebody given that sales CRM's Pending tab, where its calls are listed (2026-10-24) — or
// its Reports tab, and CS Portal's for the CS portal's report (2026-10-27) — or Salespeople access, for a sales CRM's
// calls, which the salesperson page lists (2026-12-04).
export const mayPlay = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
  const portal = String(req.params.portal);
  // Kept to an office, a sales CRM's recording plays only for the office's own; CS Portal's only when the call was
  // taken by the office's staff (the controller asks CS Portal for that location, 2026-12-16).
  if (portal !== "commission" && !inOffice(req, portal)) { sendError(res, "This sales CRM is not part of your office", 403); return; }
  const report = req.admin?.reportAccess ?? [];
  if (report.includes(`sales:${portal}` as never) || (portal === "commission" && report.includes("cs"))) return next();
  if (req.admin?.salespeopleAccess === true && isSalesPortal(portal)) return next();
  requirePendingTab(`sales:${portal}`)(req, res, next);
};
router.get("/:portal/:id/recording-link", mayPlay, recording);

export default router;
