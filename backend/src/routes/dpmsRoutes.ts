import { Router } from "express";
import {
  getAuditEvents, getEmployee, getEmployees, getFacets, getOrganizations, getOverview, exportEmployees,
  getRun, listItems, listRuns, syncStatus, triggerRun,
  settingsOptions, listPolicyVersions, getPolicyVersion, createPolicyDraft, updatePolicyDraft, discardPolicyDraft,
  publishPolicy, retirePolicy, resolvePolicy, previewPolicy, policyPeriods,
  me, permissionRegistry, listRolesHandler, createRoleHandler, updateRoleHandler, archiveRoleHandler,
  listGrantsHandler, createGrantHandler, revokeGrantHandler, listPrincipalsHandler, approveHistoryHandler, listIdentityLinksHandler, verifyIdentityLinkHandler, removeIdentityLinkHandler, effectiveHandler,
} from "../controllers/dpmsController.js";
import * as data from "../controllers/dpmsDataController.js";
import * as kpi from "../controllers/dpmsKpiController.js";
import * as sc from "../controllers/dpmsScorecardController.js";
import * as calc from "../controllers/dpmsCalcController.js";
import * as view from "../controllers/dpmsScorecardViewController.js";
import { authenticate } from "../middleware/auth.js";
import { dpmsAccess, notImpersonating, requirePermission as need } from "../middleware/dpmsAuth.js";

const router = Router();

/*
 * DPMS (Task 03, 2026-12-17): every route signs in through Root, then through DPMS's own authorization.
 *
 * DPMS_AUTHZ_MODE=root_only (default, and production's until Task 03 is approved): only Root root admins, as
 * before. DPMS_AUTHZ_MODE=grants: each user's DPMS grants decide, deny by default. Each route names the
 * permission it needs; each handler then cuts its answer to the user's scopes.
 */
router.use(authenticate, dpmsAccess);

router.get("/me", me);

// HRMS sync (group-wide).
router.get("/sync-status", need("sync.view"), syncStatus);
router.get("/sync-runs", need("sync.view"), listRuns);
router.post("/sync-runs", need("sync.run"), triggerRun);
router.get("/sync-runs/:id", need("sync.view"), getRun);
router.get("/sync-items", need("sync.view"), listItems);

// Organization and people, as of a day, inside the user's scopes.
router.get("/overview", need("org.view"), getOverview);
router.get("/organizations", need("org.view"), getOrganizations);
router.get("/facets", need("org.view"), getFacets);
router.get("/employees/export", need("report.export"), need("org.view"), exportEmployees);
router.get("/employees", need("org.view"), getEmployees);
router.get("/employees/:id", need("org.view"), getEmployee);
router.get("/audit-events", need("audit.view"), getAuditEvents);

// Performance settings and grading (Task 02). Scope is checked per version and per company in the handlers.
router.get("/settings/options", need("policy.view"), settingsOptions);
router.get("/settings/versions", need("policy.view"), listPolicyVersions);
router.post("/settings/versions", need("policy.manage"), createPolicyDraft);
router.get("/settings/versions/:id", need("policy.view"), getPolicyVersion);
router.put("/settings/versions/:id", need("policy.manage"), updatePolicyDraft);
router.delete("/settings/versions/:id", need("policy.manage"), discardPolicyDraft);
router.post("/settings/versions/:id/publish", need("policy.manage"), publishPolicy);
router.post("/settings/versions/:id/retire", need("policy.manage"), retirePolicy);
router.get("/settings/resolve", need("policy.view"), resolvePolicy);
router.post("/settings/preview", need("policy.view"), previewPolicy);
router.get("/settings/periods", need("policy.view"), policyPeriods);

// Permissions and access (Task 03). Changes refused while viewing as somebody else.
router.get("/security/permissions", need("security.manage"), permissionRegistry);
router.get("/security/roles", need("security.manage"), listRolesHandler);
router.post("/security/roles", need("security.manage"), notImpersonating, createRoleHandler);
router.put("/security/roles/:id", need("security.manage"), notImpersonating, updateRoleHandler);
router.post("/security/roles/:id/archive", need("security.manage"), notImpersonating, archiveRoleHandler);
router.get("/security/grants", need("security.manage"), listGrantsHandler);
router.post("/security/grants", need("security.manage"), notImpersonating, createGrantHandler);
router.post("/security/grants/:id/revoke", need("security.manage"), notImpersonating, revokeGrantHandler);
router.post("/security/grants/:id/approve-history", need("security.manage"), notImpersonating, approveHistoryHandler);
router.get("/security/identity-links", need("security.manage"), listIdentityLinksHandler);
router.post("/security/identity-links", need("security.manage"), notImpersonating, verifyIdentityLinkHandler);
router.post("/security/identity-links/:id/remove", need("security.manage"), notImpersonating, removeIdentityLinkHandler);
router.get("/security/principals", need("security.manage"), listPrincipalsHandler);
router.get("/security/effective", need("security.manage"), effectiveHandler);

// Task 04A: the data source engine. Writes are refused while impersonating (dpmsAccess); each service checks the
// source's or company's scope again.
router.get("/data/overview", need("datasource.view"), data.dataOverview);
router.get("/data/sources", need("datasource.view"), data.listSourcesH);
router.post("/data/sources", need("datasource.manage"), data.createSourceH);
router.get("/data/sources/:id", need("datasource.view"), data.getSourceH);
router.put("/data/sources/:id", need("datasource.manage"), data.updateSourceH);
router.post("/data/sources/:id/status", need("datasource.manage"), data.sourceStatusH);
router.put("/data/sources/:id/credential", need("datasource.credentials"), data.credentialH);
router.post("/data/sources/:id/test", need("datasource.manage"), data.testConnectionH);
router.post("/data/sources/:id/collect", need("datasource.sync"), data.collectH);
router.post("/data/sources/:id/import", need("datasource.sync"), data.importH);
router.post("/data/sources/:id/manual", need("datasource.sync"), data.manualH);
router.get("/data/batches", need("datasource.view"), data.listBatchesH);
router.get("/data/batches/:id", need("datasource.view"), data.getBatchH);
router.post("/data/batches/:id/verify", need("data.approve"), data.verifyBatchH);
router.post("/data/batches/:id/reject", need("data.approve"), data.rejectBatchH);
router.post("/data/batches/:id/reprocess", need("datasource.sync"), data.reprocessBatchH);
router.get("/data/exceptions", need("datasource.view"), data.listExceptionsH);
router.post("/data/exceptions/:id/ignore", need("data.approve"), data.ignoreExceptionH);
router.get("/data/observations", need("data.view"), data.listObservationsH);
router.get("/data/observations/:id/history", need("data.view"), data.observationHistoryH);
router.get("/data/metrics", need("datasource.view"), data.listMetricsH);
router.post("/data/metrics", need("datasource.manage"), data.createMetricH);
router.put("/data/metrics/:id", need("datasource.manage"), data.updateMetricH);
router.post("/data/metrics/:id/publish", need("datasource.manage"), data.publishMetricH);
router.post("/data/metrics/:id/retire", need("datasource.manage"), data.retireMetricH);
router.delete("/data/metrics/:id", need("datasource.manage"), data.discardMetricH);
router.get("/data/mappings/:kind", need("datasource.view"), data.listMappingsH);
router.post("/data/mappings/identity", need("mapping.manage"), data.createIdentityH);
router.post("/data/mappings/org", need("mapping.manage"), data.createOrgMapH);
router.post("/data/mappings/campaign", need("mapping.manage"), data.createCampaignH);
router.post("/data/mappings/:kind/:id/verify", need("mapping.manage"), data.verifyMappingH);
router.post("/data/mappings/:kind/:id/close", need("mapping.manage"), data.closeMappingH);
router.get("/data/currency", need("datasource.view"), data.currencyH);
router.post("/data/currency/currencies", need("datasource.manage"), data.addCurrencyH);
router.post("/data/currency/rates", need("datasource.manage"), data.addRateH);
router.post("/data/currency/rates/:id/withdraw", need("datasource.manage"), data.withdrawRateH);
router.put("/data/currency/weekend", need("datasource.manage"), data.weekendH);
// Task 04B
router.post("/data/currency/currencies/:code/verify", need("datasource.manage"), data.verifyCurrencyH);
router.post("/data/sources/:id/import-excel", need("datasource.sync"), data.excelH);
router.post("/data/sources/:id/preview", need("datasource.sync"), data.previewH);
router.post("/data/sources/:id/reattribute", need("data.approve"), data.reattributeH);
router.post("/data/batches/:id/coverage/:metric/accept", need("data.approve"), data.acceptCoverageH);
router.get("/data/observations/:id/lineage", need("data.view"), data.lineageH);
router.get("/data/aggregate", need("data.view"), data.aggregateH);
router.get("/data/coverage", need("datasource.view"), data.coverageH);
router.get("/data/snapshot", need("data.view"), data.snapshotH);
router.get("/data/readiness", need("datasource.view"), data.readinessH);
router.get("/data/marketing-readiness", need("data.view"), data.marketingReadinessH);
router.get("/data/alert-rules", need("datasource.view"), data.listAlertRulesH);
router.post("/data/alert-rules", need("datasource.manage"), data.createAlertRuleH);
router.put("/data/alert-rules/:id", need("datasource.manage"), data.updateAlertRuleH);
router.get("/data/alerts", need("datasource.view"), data.listAlertsH);

// KPI definitions (Task 05). The route names the permission; the service checks it against the KPI's own scope.
router.get("/kpis/options", need("kpi.view"), kpi.kpiOptions);
router.get("/kpis", need("kpi.view"), kpi.listKpisH);
router.post("/kpis", need("kpi.create"), kpi.createKpiH);
router.post("/kpis/validate", need("kpi.view"), kpi.validateKpiH);
router.post("/kpis/simulate", need("kpi.test"), kpi.simulateKpiH);
router.post("/kpis/demonstrations", need("kpi.create"), kpi.seedDemoKpisH);
router.get("/kpis/compare", need("kpi.history"), kpi.compareKpiH);
router.post("/kpis/code/:code/versions", need("kpi.create"), kpi.newVersionH);
router.get("/kpis/:id", need("kpi.view"), kpi.getKpiH);
router.put("/kpis/:id", need("kpi.edit"), kpi.updateKpiH);
router.delete("/kpis/:id", need("kpi.edit"), kpi.discardKpiH);
router.post("/kpis/:id/submit", need("kpi.edit"), kpi.submitKpiH);
router.post("/kpis/:id/review", need("kpi.review"), kpi.reviewKpiH);
router.post("/kpis/:id/publish", need("kpi.publish"), kpi.publishKpiH);
router.post("/kpis/:id/retire", need("kpi.retire"), kpi.retireKpiH);
router.get("/kpis/:id/audit", need("kpi.audit"), kpi.kpiAuditH);
router.get("/approvals", need("approval.view"), kpi.listApprovalsH);
router.post("/approvals", need("approval.record"), kpi.recordApprovalH);
router.post("/approvals/:id/verify", need("approval.verify"), kpi.verifyApprovalH);
router.post("/approvals/:id/revoke", need("approval.verify"), kpi.revokeApprovalH);

// Task 06: scorecard templates, plan assignment, overrides and resolved plans. No scoring.
router.get("/scorecards/options", need("template.view"), sc.options);
router.get("/scorecards/templates", need("template.view"), sc.listTemplatesH);
router.post("/scorecards/templates", need("template.create"), sc.createTemplateH);
router.post("/scorecards/templates/validate", need("template.view"), sc.validateTemplateH);
router.post("/scorecards/templates/demonstrations", need("template.create"), sc.seedDemoTemplatesH);
router.get("/scorecards/templates/compare", need("template.history"), sc.compareTemplatesH);
router.get("/scorecards/templates/:id", need("template.view"), sc.getTemplateH);
router.put("/scorecards/templates/:id", need("template.edit"), sc.updateTemplateH);
router.delete("/scorecards/templates/:id", need("template.edit"), sc.discardTemplateH);
router.post("/scorecards/templates/:id/clone", need("template.create"), sc.cloneTemplateH);
router.post("/scorecards/templates/:id/submit", need("template.edit"), sc.submitTemplateH);
router.post("/scorecards/templates/:id/review", need("template.review"), sc.reviewTemplateH);
router.post("/scorecards/templates/:id/publish", need("template.publish"), sc.publishTemplateH);
router.post("/scorecards/templates/:id/retire", need("template.publish"), sc.retireTemplateH);
router.get("/scorecards/templates/:id/audit", need("template.history"), sc.templateAuditH);
router.get("/scorecards/assignments", need("assignment.view"), sc.listAssignmentsH);
router.post("/scorecards/assignments", need("assignment.assign"), sc.createAssignmentH);
router.post("/scorecards/assignments/bulk/preview", need("assignment.assign"), sc.bulkPreviewH);
router.post("/scorecards/assignments/bulk", need("assignment.assign"), sc.bulkCommitH);
router.post("/scorecards/assignments/:id/decide", need("assignment.approve"), sc.decideAssignmentH);
router.post("/scorecards/assignments/:id/end", need("assignment.assign"), sc.endAssignmentH);
router.get("/scorecards/overrides", need("plan.view"), sc.listOverridesH);
router.post("/scorecards/overrides", need("override.manage"), sc.requestOverrideH);
router.post("/scorecards/overrides/:id/decide", need("override.approve"), sc.decideOverrideH);
router.post("/scorecards/overrides/:id/revoke", need("override.manage"), sc.revokeOverrideH);
router.get("/scorecards/coverage", need("assignment.view"), sc.coverageH);
router.get("/scorecards/plans/employees/:id", need("plan.view"), sc.employeePlanH);
router.get("/scorecards/plans/units/:id", need("plan.view"), sc.unitPlanH);
router.get("/scorecards/snapshots", need("plan.view"), sc.listSnapshotsH);
router.post("/scorecards/snapshots", need("assignment.assign"), sc.freezePlanH);
router.get("/scorecards/snapshots/:id", need("plan.view"), sc.getSnapshotH);
router.post("/scorecards/snapshots/:id/reproduce", need("plan.view"), sc.reproduceSnapshotH);
router.get("/scorecards/audit", need("template.history"), sc.scorecardAuditH);

// Calculations (Task 07). The worker and schedules are off unless the environment switches them on.
router.get("/calculations/options", need("calc.view"), calc.optionsH);
router.get("/calculations/overview", need("calc.view"), calc.overviewH);
router.post("/calculations/readiness", need("calc.run"), calc.readinessH);
router.get("/calculations/runs", need("calc.view"), calc.listRunsH);
router.post("/calculations/runs", need("calc.view"), calc.createRunH);
router.get("/calculations/runs/:id", need("calc.view"), calc.getRunH);
router.post("/calculations/runs/:id/cancel", need("calc.cancel"), calc.cancelRunH);
router.post("/calculations/runs/:id/retry", need("calc.run"), calc.retryRunH);
router.get("/calculations/runs/:id/affected", need("calc.recalculate"), calc.affectedH);
router.post("/calculations/runs/:id/recalculate", need("calc.recalculate"), calc.recalculateH);
router.get("/calculations/results", need("calc.view"), calc.listResultsH);
router.get("/calculations/results/:id", need("calc.view"), calc.getResultH);
router.post("/calculations/results/:id/reproduce", need("calc.view"), calc.reproduceResultH);
router.get("/calculations/entities/:id/history", need("calc.history"), calc.historyH);
router.get("/calculations/compare", need("calc.history"), calc.compareH);
router.get("/calculations/schedules", need("calc.view"), calc.listSchedulesH);
router.post("/calculations/schedules", need("calc.schedule"), calc.createScheduleH);
router.put("/calculations/schedules/:id", need("calc.schedule"), calc.updateScheduleH);
router.get("/calculations/audit", need("calc.audit"), calc.calcAuditH);

// Employee scorecards (Task 08A). Read-only: stored results only, never recalculated on open. "My Performance" explains
// a missing identity link or permission instead of refusing, so it needs no permission to ask.
router.get("/me/performance", view.myPerformanceH);
router.get("/me/scorecards/:id", need("perf.employee.view"), view.myScorecardH);
router.get("/scorecards/results/:id", need("perf.employee.view"), view.scorecardH);
// Task 08B: history, revisions, the scoped directory and comparisons. Each service checks scope per result.
router.get("/me/history", need("perf.employee.view"), view.myHistoryH);
router.get("/me/scorecards/:id/revisions", need("perf.employee.view"), view.myRevisionsH);
router.get("/performance/directory", need("perf.employee.view"), view.directoryH);
router.get("/performance/options", need("perf.employee.view"), view.directoryOptionsH);
router.get("/performance/employees/:id/history", view.historyH);
router.get("/performance/results/:id/revisions", view.revisionsH);
router.get("/performance/compare", need("perf.compare"), view.compareH);

export default router;
