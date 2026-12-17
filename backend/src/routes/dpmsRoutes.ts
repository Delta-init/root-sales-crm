import { Router } from "express";
import {
  getAuditEvents, getEmployee, getEmployees, getFacets, getOrganizations, getOverview,
  getRun, listItems, listRuns, syncStatus, triggerRun,
} from "../controllers/dpmsController.js";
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

// The Performance Org's screens: organization and people as of a day, and the audit trail.
router.get("/overview", getOverview);
router.get("/organizations", getOrganizations);
router.get("/facets", getFacets);
router.get("/employees", getEmployees);
router.get("/employees/:id", getEmployee);
router.get("/audit-events", getAuditEvents);

export default router;
