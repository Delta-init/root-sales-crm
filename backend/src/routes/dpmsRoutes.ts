import { Router } from "express";
import {
  getAuditEvents, getEmployee, getEmployees, getFacets, getOrganizations, getOverview,
  getRun, listItems, listRuns, syncStatus, triggerRun,
  settingsOptions, listPolicyVersions, getPolicyVersion, createPolicyDraft, updatePolicyDraft, discardPolicyDraft,
  publishPolicy, retirePolicy, resolvePolicy, previewPolicy, policyPeriods,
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

// Performance settings and grading (Task 02). Still root admins only (the router's guard above) until Task 03.
router.get("/settings/options", settingsOptions);
router.get("/settings/versions", listPolicyVersions);
router.post("/settings/versions", createPolicyDraft);
router.get("/settings/versions/:id", getPolicyVersion);
router.put("/settings/versions/:id", updatePolicyDraft);
router.delete("/settings/versions/:id", discardPolicyDraft);
router.post("/settings/versions/:id/publish", publishPolicy);
router.post("/settings/versions/:id/retire", retirePolicy);
router.get("/settings/resolve", resolvePolicy);
router.post("/settings/preview", previewPolicy);
router.get("/settings/periods", policyPeriods);

export default router;
