import { Router } from "express";
import { getRun, listItems, listRuns, syncStatus, triggerRun } from "../controllers/dpmsController.js";
import { authenticate, requireRole } from "../middleware/auth.js";

const router = Router();

/*
 * DPMS (Task 001, 2026-12-17). Root admins only for now: DPMS's own scoped
 * grants (company, department and team roles) are phase 4, and until then the
 * door stays shut to everybody else rather than open to everybody signed in.
 */
router.use(authenticate, requireRole("root_admin"));

router.get("/sync-status", syncStatus);
router.get("/sync-runs", listRuns);
router.post("/sync-runs", triggerRun);
router.get("/sync-runs/:id", getRun);
router.get("/sync-items", listItems);

export default router;
