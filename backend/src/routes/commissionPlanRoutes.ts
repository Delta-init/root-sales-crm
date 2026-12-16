import { Router } from "express";
import {
  applyFrom, compare, postStart, csPortal, deleteTeamCourse, deleteTeamSlabs, plans, previewApplyFrom, previewTeamApplyFrom, putCourse, putSettings, putSlabs,
  putTeamCourse, putTeamSlabs, teamApplyFrom,
} from "../controllers/commissionPlanController.js";
import { authenticate, requireRole } from "../middleware/auth.js";

const router = Router();

/*
 * Root admins only (the user, 2026-10-09). Since 2026-11-01 the plan kept in Root is edited here — by portal, a
 * course's row, a position's slabs, the Sales Manager and who earns nothing. The CRMs' own plans stay read only.
 */
router.use(authenticate, requireRole("root_admin"));

router.get("/", plans);
// CS Portal's plans as they pay, read only (2026-12-07) — before the /:code routes.
router.get("/cs-portal", csPortal);
// Root's figures beside the CRM's for a month (stage 2) — before a CRM is switched to Root's.
router.get("/:code/compare", compare);
// The Banglore CRM's plan, started here in rupees (2026-12-16) — there is nothing in the CRM to copy.
router.post("/:code/start", postStart);
router.put("/:code/courses/:courseId", putCourse);
router.put("/:code/slabs/:role", putSlabs);
// Today's slabs applied to an earlier month: a preview of whose pay moves, then the change (2026-11-01).
router.get("/:code/slabs/apply-from", previewApplyFrom);
router.post("/:code/slabs/apply-from", applyFrom);
router.put("/:code/settings", putSettings);
// A team on a plan of its own (2026-11-03): its amounts for a course, its slab for a position — or back on the portal's.
router.put("/:code/teams/:teamId/courses/:courseId", putTeamCourse);
router.delete("/:code/teams/:teamId/courses/:courseId", deleteTeamCourse);
// A team's slab of today made the one in force from an earlier month (2026-12-08) — before the :role routes.
router.get("/:code/teams/:teamId/slabs/apply-from", previewTeamApplyFrom);
router.post("/:code/teams/:teamId/slabs/apply-from", teamApplyFrom);
router.put("/:code/teams/:teamId/slabs/:role", putTeamSlabs);
router.delete("/:code/teams/:teamId/slabs/:role", deleteTeamSlabs);

export default router;
