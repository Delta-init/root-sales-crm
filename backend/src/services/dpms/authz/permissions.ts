/**
 * DPMS permissions and scopes (Task 03, 2026-12-17).
 *
 * Every permission DPMS knows, including those of modules that don't exist yet: they are registered now so roles
 * can be designed once, and they grant nothing until their module checks them. `live` says which are enforced
 * by an API today.
 */

export interface PermissionDef {
  key: string;
  label: string;
  module: "Organization" | "Performance" | "KPIs" | "Assessments" | "Reports" | "Policy" | "Security" | "Sync" | "Data sources" | "Scorecards" | "Calculations";
  /** Enforced by an endpoint today. False: registered for a later task's module. */
  live: boolean;
  /** Which scopes the permission makes sense at. SELF/EMPLOYEE grants of a unit-level permission grant nothing. */
  scopes: ScopeType[];
}

export const SCOPE_TYPES = ["SELF", "EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];

const ALL: ScopeType[] = [...SCOPE_TYPES];
const UNITS: ScopeType[] = ["TEAM", "DEPARTMENT", "COMPANY", "GROUP"];

export const PERMISSIONS: PermissionDef[] = [
  { key: "org.view", label: "View organization records", module: "Organization", live: true, scopes: ALL },
  { key: "sync.view", label: "View HRMS sync status", module: "Sync", live: true, scopes: ["GROUP"] },
  { key: "sync.run", label: "Run the HRMS sync", module: "Sync", live: true, scopes: ["GROUP"] },
  { key: "perf.employee.view", label: "View employee scorecards (SELF: one's own, by a verified identity link)", module: "Performance", live: true, scopes: ALL },
  // Task 08B: history and comparison are separate from viewing a scorecard.
  { key: "perf.history.view", label: "View other employees' performance history and calculation revisions", module: "Performance", live: true, scopes: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "perf.compare", label: "Compare employees' results (comparable ones only; no rankings)", module: "Performance", live: true, scopes: ["TEAM", "DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "perf.team.view", label: "View team performance", module: "Performance", live: false, scopes: UNITS },
  { key: "perf.department.view", label: "View department performance", module: "Performance", live: false, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "perf.company.view", label: "View company performance", module: "Performance", live: false, scopes: ["COMPANY", "GROUP"] },
  { key: "perf.group.view", label: "View group performance", module: "Performance", live: false, scopes: ["GROUP"] },
  { key: "kpi.manage", label: "Manage KPI definitions (Task 03 placeholder; Task 05 splits it below)", module: "KPIs", live: false, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  // Task 05: the KPI definition engine. Drafting, testing, reviewing, publishing and retiring are separate, so nobody
  // has to hold the power to publish what they wrote; publication also refuses the author and the reviewer.
  { key: "kpi.view", label: "View KPI definitions", module: "KPIs", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "kpi.create", label: "Create KPI drafts", module: "KPIs", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "kpi.edit", label: "Edit KPI drafts", module: "KPIs", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "kpi.test", label: "Test KPI formulas in the simulator", module: "KPIs", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "kpi.review", label: "Review KPI definitions", module: "KPIs", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "kpi.publish", label: "Publish KPI definitions", module: "KPIs", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "kpi.retire", label: "Retire KPI definitions", module: "KPIs", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "kpi.history", label: "View KPI version history", module: "KPIs", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "kpi.audit", label: "View KPI audit history", module: "KPIs", live: true, scopes: ["COMPANY", "GROUP"] },
  // Task 07 A5: recording and approving the evidence that an organization snapshot is fit for official results.
  { key: "orgsnapshot.verify", label: "Record and approve organization snapshot evidence", module: "Organization", live: true, scopes: ["GROUP"] },
  // Task 05 review (A2, A4): change approvals are records, recorded by one person and verified by another.
  { key: "approval.view", label: "View change approvals", module: "Policy", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "approval.record", label: "Record management change approvals", module: "Policy", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "approval.verify", label: "Verify or revoke change approvals (never one's own)", module: "Policy", live: true, scopes: ["COMPANY", "GROUP"] },
  // Task 04A: the data source engine. Least privilege: seeing, configuring, credentials, collecting, reading the
  // collected data, approving hand-entered data and verifying mappings are separate permissions.
  { key: "datasource.view", label: "View data sources and collection history", module: "Data sources", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "datasource.manage", label: "Manage data sources, metrics and currency rates", module: "Data sources", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "datasource.credentials", label: "Manage data source credential references", module: "Data sources", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "datasource.sync", label: "Run data collection", module: "Data sources", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "data.view", label: "View collected data", module: "Data sources", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "data.approve", label: "Approve imported and hand-entered data", module: "Data sources", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "mapping.manage", label: "Verify identity, organization and campaign mappings", module: "Data sources", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "template.manage", label: "Manage scorecard templates (Task 03 placeholder; Task 06 splits it below)", module: "Scorecards", live: false, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "assignment.manage", label: "Manage assignments and targets (Task 03 placeholder; Task 06 splits it below)", module: "Scorecards", live: false, scopes: UNITS },
  // Task 06: scorecard templates and plan assignment. Drafting, reviewing and publishing templates, assigning them,
  // approving assignments, requesting and approving overrides, and reading history are separate permissions. Team
  // scope isn't offered: teams are derived until HRMS has permanent team IDs (DEP-02).
  { key: "template.view", label: "View scorecard templates", module: "Scorecards", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "template.create", label: "Create and clone scorecard template drafts", module: "Scorecards", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "template.edit", label: "Edit scorecard template drafts", module: "Scorecards", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "template.review", label: "Review scorecard templates (never one's own)", module: "Scorecards", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "template.publish", label: "Publish and retire scorecard templates", module: "Scorecards", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "template.history", label: "View template versions, plan history and their audit", module: "Scorecards", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "assignment.view", label: "View plan assignments, coverage and conflicts", module: "Scorecards", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "assignment.assign", label: "Assign templates (manual, rule-based and bulk)", module: "Scorecards", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "assignment.approve", label: "Approve assignments that need a second person (never one's own)", module: "Scorecards", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "override.manage", label: "Request target and weight overrides", module: "Scorecards", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "override.approve", label: "Approve target and weight overrides (never one's own)", module: "Scorecards", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "plan.view", label: "View resolved KPI plans", module: "Scorecards", live: true, scopes: ["SELF", "EMPLOYEE", "DEPARTMENT", "COMPANY", "GROUP"] },
  // Task 07: the calculation engine. Viewing, starting, cancelling, recalculating, scheduling and reading history and
  // audit are separate. A run never includes the requester's own result; schedules are group-wide only.
  { key: "calc.view", label: "View calculation runs and results", module: "Calculations", live: true, scopes: ["SELF", "EMPLOYEE", "DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "calc.run", label: "Start calculation runs (never for one's own result)", module: "Calculations", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "calc.cancel", label: "Cancel calculation runs", module: "Calculations", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "calc.recalculate", label: "Recalculate (historical and affected entities)", module: "Calculations", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "calc.schedule", label: "Configure calculation schedules", module: "Calculations", live: true, scopes: ["GROUP"] },
  { key: "calc.history", label: "View recalculation history and compare runs", module: "Calculations", live: true, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "calc.audit", label: "View the calculation audit", module: "Calculations", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "policy.view", label: "View grading and performance policies", module: "Policy", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "policy.manage", label: "Manage grading and performance policies", module: "Policy", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "assessment.submit", label: "Submit manual assessments", module: "Assessments", live: false, scopes: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "assessment.review", label: "Review assessments", module: "Assessments", live: false, scopes: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "assessment.approve", label: "Approve assessments", module: "Assessments", live: false, scopes: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "reportcard.publish", label: "Publish report cards", module: "Reports", live: false, scopes: ["DEPARTMENT", "COMPANY", "GROUP"] },
  { key: "period.manage", label: "Close and reopen periods", module: "Assessments", live: false, scopes: ["COMPANY", "GROUP"] },
  { key: "report.export", label: "Export reports", module: "Reports", live: true, scopes: ALL },
  { key: "audit.view", label: "View audit records", module: "Security", live: true, scopes: ["COMPANY", "GROUP"] },
  { key: "security.manage", label: "Manage roles and permissions", module: "Security", live: true, scopes: ["COMPANY", "GROUP"] },
];

export const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);
export const permissionDef = (key: string) => PERMISSIONS.find((p) => p.key === key);

/** The starting roles. Configurable after seeding: names, permissions and scopes are data, not code. */
export const ROLE_TEMPLATES: { key: string; name: string; description: string; permissions: string[]; scopes: ScopeType[] }[] = [
  {
    key: "dpms_super_admin", name: "DPMS Super Admin", description: "Everything in DPMS, including roles and permissions.",
    permissions: PERMISSION_KEYS, scopes: ["GROUP"],
  },
  {
    key: "group_management", name: "Group Management", description: "Sees every company's organization and performance; exports; reviews and publishes KPI definitions.",
    permissions: ["org.view", "sync.view", "perf.employee.view", "perf.team.view", "perf.department.view", "perf.company.view", "perf.group.view", "policy.view", "report.export", "audit.view", "kpi.view", "kpi.test", "kpi.review", "kpi.publish", "kpi.retire", "kpi.history", "kpi.audit", "approval.view", "approval.record", "approval.verify", "template.view", "template.review", "template.publish", "template.history", "assignment.view", "assignment.approve", "override.approve", "plan.view", "calc.view", "calc.history", "calc.audit", "perf.history.view", "perf.compare"],
    scopes: ["GROUP"],
  },
  {
    key: "company_admin", name: "Company Administrator", description: "Runs DPMS for one company: its people, policies, assignments and access.",
    permissions: ["org.view", "perf.employee.view", "perf.team.view", "perf.department.view", "perf.company.view", "policy.view", "policy.manage", "assignment.manage", "report.export", "audit.view", "security.manage", "datasource.view", "data.view", "data.approve", "approval.view", "approval.record", "template.view", "template.history", "assignment.view", "assignment.assign", "assignment.approve", "override.manage", "override.approve", "plan.view", "calc.view", "calc.run", "calc.cancel", "calc.recalculate", "calc.history", "calc.audit", "perf.history.view", "perf.compare"],
    scopes: ["COMPANY"],
  },
  {
    key: "kpi_admin", name: "KPI Administrator", description: "Defines KPIs, data sources and scorecard templates.",
    permissions: ["org.view", "kpi.manage", "kpi.view", "kpi.create", "kpi.edit", "kpi.test", "kpi.history", "datasource.view", "datasource.manage", "datasource.sync", "data.view", "template.manage", "policy.view", "template.view", "template.create", "template.edit", "template.history", "calc.view", "calc.run", "calc.history"],
    scopes: ["DEPARTMENT", "COMPANY", "GROUP"],
  },
  {
    key: "hr_admin", name: "HR Administrator", description: "Organization records, assignments and HR exports.",
    permissions: ["org.view", "perf.employee.view", "assignment.manage", "report.export", "datasource.view", "mapping.manage", "template.view", "assignment.view", "assignment.assign", "override.manage", "plan.view", "calc.view", "perf.history.view", "perf.compare"],
    scopes: ["DEPARTMENT", "COMPANY", "GROUP"],
  },
  {
    key: "department_hod", name: "Department HOD", description: "Their department's people and performance; reviews assessments.",
    permissions: ["org.view", "perf.employee.view", "perf.team.view", "perf.department.view", "assessment.review", "kpi.view", "kpi.test", "kpi.history", "template.view", "assignment.view", "plan.view", "calc.view", "calc.history", "perf.history.view", "perf.compare"],
    scopes: ["DEPARTMENT"],
  },
  {
    key: "team_manager", name: "Team Manager", description: "Their team's people and performance; submits assessments.",
    permissions: ["org.view", "perf.employee.view", "perf.team.view", "assessment.submit", "perf.history.view"],
    scopes: ["TEAM"],
  },
  {
    key: "employee", name: "Employee", description: "Their own record and performance only.",
    permissions: ["org.view", "perf.employee.view", "plan.view"],
    scopes: ["SELF"],
  },
  {
    key: "reviewer", name: "Reviewer", description: "Reviews assessments in the assigned scope.",
    permissions: ["org.view", "perf.employee.view", "assessment.review"],
    scopes: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY"],
  },
  {
    key: "approver", name: "Approver", description: "Approves assessments in the assigned scope (never their own).",
    permissions: ["org.view", "perf.employee.view", "assessment.approve"],
    scopes: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY"],
  },
  {
    key: "auditor", name: "Auditor", description: "Reads audit records and organization data; changes nothing.",
    permissions: ["org.view", "audit.view", "sync.view", "policy.view", "datasource.view", "data.view", "kpi.view", "kpi.history", "kpi.audit", "approval.view", "template.view", "template.history", "assignment.view", "plan.view", "calc.view", "calc.history", "calc.audit", "perf.history.view"],
    scopes: ["COMPANY", "GROUP"],
  },
];
