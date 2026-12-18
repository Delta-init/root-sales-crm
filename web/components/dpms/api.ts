import { AxiosError } from "axios";
import { api } from "@/lib/axios";
import { WEEKDAY, WORD } from "./settingsApi";

/* What DPMS's screens read from /api/v1/dpms (2026-12-17). */

export type UnitType = "GROUP" | "COMPANY" | "BRANCH" | "BUSINESS_UNIT" | "DEPARTMENT" | "SUBDEPARTMENT" | "TEAM";

export interface StructureNode {
  id: string;
  /** The HRMS id DPMS matches this record on. Teams have no id in HRMS: theirs is derived (department's HRMS id and name). */
  hrmsId: string;
  hrmsIdKind: "hrms" | "derived" | "dpms";
  type: UnitType;
  name: string;
  code: string;
  status: "active" | "inactive";
  missing: boolean;
  parentId: string | null;
  assumed: boolean;
  counts: { employees: number; active: number; departments: number; teams: number };
}

export interface Overview {
  as_of: string;
  scope?: "GROUP" | "PARTIAL";
  historical: boolean;
  assumedBefore: string | null;
  group: StructureNode | null;
  totals: { companies: number; departments: number; teams: number; employees: number; active: number; unassigned: number; missing: number };
  companies: StructureNode[];
  subjects: Record<string, number>;
}

export interface Ref { id: string; name: string }

export interface EmployeeRow {
  id: string;
  hrmsId: string;
  employeeCode: string;
  name: string;
  status: string;
  left: boolean;
  missing: boolean;
  company: Ref | null;
  department: Ref | null;
  team: Ref | null;
  designation: string | null;
  manager: Ref | null;
  assigned: boolean;
  coverageFrom: string | null;
}

type FacetUnit = Ref & { hrmsId: string; companyId: string | null; departmentId: string | null; companyName: string | null; departmentName: string | null };

export interface Facets {
  companies: FacetUnit[];
  departments: FacetUnit[];
  teams: FacetUnit[];
  designations: Ref[];
}

export interface EmployeeDetail {
  employee: {
    id: string; hrmsId: string; employeeCode: string; name: string; status: string; left: boolean; missingSince: string | null;
    company: string | null; joiningDate: string | null; coverageFrom: string | null; firstSeenAt: string; lastSeenAt: string;
  };
  hiddenPeriods?: number;
  auditShown?: boolean;
  assignments: {
    id: string; validFrom: string; validTo: string | null; company: string | null; department: string | null; team: string | null;
    designation: string | null; manager: string | null; recordedAt: string; superseded: boolean;
  }[];
  audit: AuditEvent[];
}

export interface SyncRun {
  _id: string;
  mode: "full" | "incremental";
  trigger: "schedule" | "manual" | "startup";
  requestedByEmail: string;
  status: "running" | "succeeded" | "partial" | "failed";
  outcome: SyncOutcome;
  warnings: string[];
  startedAt: string;
  finishedAt: string | null;
  counts: { created: number; updated: number; unchanged: number; quarantined: number; review?: number; missing: number };
  reconciliation: { company: string; entity: "departments" | "employees"; source: number; local: number; ok: boolean }[];
  failedScopes: { company: string; message: string }[];
  message: string;
}

export interface SyncStatus {
  as_of: string;
  configured: boolean;
  lastSuccessAt: string | null;
  stale: boolean;
  running: { id: string; startedAt: string; mode: string } | null;
  latest: SyncRun | null;
  open: { quarantined: number; review: number };
}

export interface SyncItem {
  _id: string;
  entity: "organization" | "department" | "employee" | "history";
  sourceId: string;
  errorCode: string;
  message: string;
  kind: "quarantine" | "review";
  retryCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export type SyncOutcome = "in_progress" | "successful" | "successful_with_warnings" | "failed";

/** The four results the screens show (Task 01 review). */
export const OUTCOME: Record<SyncOutcome, { label: string; variant: "success" | "warning" | "destructive" | "secondary" }> = {
  successful: { label: "Successful", variant: "success" },
  successful_with_warnings: { label: "Successful with warnings", variant: "warning" },
  failed: { label: "Failed", variant: "destructive" },
  in_progress: { label: "In progress", variant: "secondary" },
};

export interface AuditChange { field: string; before: unknown; after: unknown }

export interface AuditEvent {
  _id: string;
  actorLabel: string;
  action: string;
  entityType: string;
  entityId: string;
  entityName?: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  /** Before and after, field by field, with ids already turned into names. */
  changes?: AuditChange[];
  reason: string;
  correlationId: string;
  at: string;
}

export interface Page<T> { items: T[]; cursor: string | null; as_of: string; total?: number }

export const get = async <T,>(path: string, params?: Record<string, string | undefined>): Promise<T> => {
  const clean = Object.fromEntries(Object.entries(params ?? {}).filter(([, v]) => v !== undefined && v !== ""));
  return (await api.get(`/dpms${path}`, { params: clean })).data.data as T;
};

export const isForbidden = (e: unknown) => e instanceof AxiosError && e.response?.status === 403;
/** A Root API from before DPMS's screens answers "Route not found". */
export const isMissingApi = (e: unknown) =>
  e instanceof AxiosError && e.response?.status === 404 && (e.response?.data as { message?: string } | undefined)?.message === "Route not found";

/** Today in Dubai, YYYY-MM-DD. */
export const dubaiToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

export const day = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Dubai" }).format(new Date(iso)) : "—";

export const when = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Dubai" }).format(new Date(iso)) : "—";

export const ago = (iso: string) => {
  const h = (Date.now() - new Date(iso).getTime()) / 3_600_000;
  return h < 1 ? `${Math.max(1, Math.round(h * 60))} min ago` : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`;
};

export const TYPE_LABEL: Record<UnitType, string> = {
  GROUP: "Group", COMPANY: "Company", BRANCH: "Branch", BUSINESS_UNIT: "Business unit",
  DEPARTMENT: "Department", SUBDEPARTMENT: "Sub-department", TEAM: "Team",
};

/** HRMS's employee statuses, as people say them. */
export const STATUS_LABEL: Record<string, string> = {
  active: "Active", probation: "Probation", on_leave: "On leave", notice_period: "Notice period", terminated: "Terminated", resigned: "Resigned",
};

/** What the audit's actions mean, in words. */
export const ACTION_LABEL: Record<string, string> = {
  "sync.started": "Sync started",
  "sync.finished": "Sync finished",
  "unit.updated": "Unit changed",
  "unit.moved": "Unit moved",
  "unit.returned": "Unit back in HRMS",
  "employee.updated": "Employee changed",
  "employee.returned": "Employee back in HRMS",
  "history.corrected": "HRMS history corrected",
  "assignment.superseded": "Assignment replaced",
  "record.missing_in_source": "No longer in HRMS",
  "settings.draft_created": "Settings draft created",
  "settings.draft_updated": "Settings draft edited",
  "settings.draft_discarded": "Settings draft discarded",
  "settings.published": "Settings version published",
  "settings.version_closed": "Settings version ended",
  "settings.version_reopened": "Settings version runs on again",
  "settings.retired": "Settings version retired",
  "grant.created": "Access granted",
  "grant.revoked": "Access revoked",
  "role.created": "Role created",
  "role.updated": "Role changed",
  "role.archived": "Role archived",
  "security.denied": "Refused: privileged attempt",
  "report.exported": "Report exported",
  "grant.history_approved": "Full-history access approved",
  "identity.verified": "Identity link verified",
  "identity.removed": "Identity link removed",
  "security.impersonated_access": "Viewed as somebody else",
  "security.impersonation_refused": "Refused while viewing as somebody else",
  "security.mode_changed": "Access-control mode changed",
};

export const ERROR_LABEL: Record<string, string> = {
  INVALID_ROW: "Incomplete row",
  INVALID_DATES: "Dates don't make sense",
  EMPLOYEE_NOT_FOUND: "Unknown employee",
  INVALID_PARENT: "Wrong kind of parent",
  CYCLE: "Would loop",
  NOT_SEEN_IN_SOURCE: "No longer in HRMS",
  OVERLAPPING_HISTORY: "Overlapping history",
  DEPARTMENT_UNRESOLVED: "Department not found",
  MANAGER_NOT_FOUND: "Manager not found",
};

/** What each audited field is called on screen. */
export const FIELD_LABEL: Record<string, string> = {
  name: "Name",
  code: "Code",
  status: "Status",
  employmentStatus: "Employment status",
  employeeCode: "Employee code",
  joiningDate: "Joining date",
  company: "Company",
  parent: "Sits under",
  department: "Department",
  departmentSourceId: "Department",
  designation: "Designation",
  managerSourceId: "Reports to",
  email: "Work email",
  currency: "Currency",
  timeZone: "Time zone",
  missingSince: "Missing from HRMS since",
  value: "Value",
  from: "From",
  to: "To",
  validFrom: "From",
  validTo: "To",
  supersededAt: "Replaced on",
  outcome: "Result",
  counts: "Records",
  warnings: "Warnings",
  message: "Message",
  mode: "Kind of run",
  trigger: "Started by",
  versionId: "Version",
  basedOn: "Based on",
  previousVersion: "Replaces",
  effectiveFrom: "Effective from",
  effectiveTo: "Effective until",
  closedBy: "Ended by",
  because: "Because",
  "general.assessmentFrequency": "Assessment frequency",
  "general.calculationFrequency": "Calculation frequency",
  "general.financialYearStart": "Financial year starts",
  "general.timeZone": "Time zone",
  "general.currency": "Currency",
  "general.displayPrecision": "Display precision",
  "general.approvalRequired": "Approval required",
  "general.lockingEnabled": "Period locking",
  "general.weekStartsOn": "Weeks start on",
  "scoring.minScore": "Minimum score",
  "scoring.maxScore": "Maximum score",
  "scoring.precision": "Score precision",
  "scoring.rounding": "Rounding",
  "scoring.capping": "Outside the range",
  "scoring.gradeOn": "Grade on",
  "weightage.total": "Weights must total",
  "weightage.tolerance": "Weightage tolerance",
  "missingData.missing": "A KPI with no data",
  "missingData.redistributionApproved": "Redistribution approved",
  "missingData.redistributionApprovalRef": "Approved by",
  "missingData.notApplicable": "A KPI that doesn't apply",
  "grading.bands": "Grade bands",
  principal: "Person",
  role: "Role",
  scopeType: "Scope",
  scope: "Covers",
  scopeId: "Covers (id)",
  viewingAs: "Viewing as",
  impersonatedBy: "Really",
  authzMode: "Mode",
  person: "Person",
  employee: "Employee",
  historyAccess: "History access",
  permissions: "Permissions",
  scopes: "Can be granted at",
  description: "Description",
  attempted: "Attempted",
  missing: "Lacking",
  grant: "Grant",
  path: "Request",
  method: "Method",
  bootstrap: "Made by the bootstrap script",
  rows: "Rows",
  asOf: "As of",
  filters: "Filters",
};

const ISO = /^\d{4}-\d{2}-\d{2}T/;
const COUNT_LABEL: Record<string, string> = {
  created: "new", updated: "changed", unchanged: "unchanged", quarantined: "set aside", review: "to review", missing: "missing in HRMS",
};

/** One audited value as words: dates as dates, results as their labels, run counts as a sentence. */
/** What a refused privileged attempt (security.denied) tried to do, in words. */
const ATTEMPT: Record<string, string> = {
  "grant.self": "Granting themselves access",
  "grant.outside_scope": "Granting access outside the scope they manage",
  "grant.escalation": "Granting permissions they don't hold themselves",
  "revoke.outside_scope": "Revoking access outside the scope they manage",
  "revoke.last_admin": "Removing the last security administrator",
  "revoke.last_admin_race": "Removing the last security administrator (at the same moment as another removal)",
  "role.self_escalation": "Widening a role they hold",
  "role.indirect_escalation": "Adding to a shared role permissions they don't hold",
  "history.self_approval": "Approving full-history access they granted or receive",
  "history.outside_scope": "Approving full-history access outside their scope",
  "identity.self_verify": "Verifying their own identity link",
  "identity.without_group_scope": "Verifying an identity link without group-wide security access",
  "role.remove_last_admin": "Taking security management from the last administrators' role",
  "role.archive_last_admin": "Archiving the last security administrators' role",
  "roles.change_without_group_scope": "Changing roles without group-wide security access",
  "policy.outside_scope": "Changing performance settings outside their scope",
};

export function showValue(field: string, v: unknown): string {
  if (field === "attempted" && typeof v === "string") return ATTEMPT[v] ?? (v.startsWith("permission.") ? `Using ${v.slice(11)} without holding it` : v);
  // A settings field left empty in a version inherits (a company's override) or takes HRMS's (time zone, currency).
  if ((v === null || v === undefined) && /^(general|scoring|weightage|missingData|grading)\./.test(field)) return "Not set (inherited)";
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "string" && /^(general|scoring|missingData)\./.test(field) && WORD[v]) return WORD[v];
  if (field === "general.weekStartsOn" && typeof v === "number") return WEEKDAY[v] ?? String(v);
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string") {
    if (ISO.test(v)) return day(v);
    if (field === "outcome" && v in OUTCOME) return OUTCOME[v as SyncOutcome].label;
    if (field === "employmentStatus" && STATUS_LABEL[v]) return STATUS_LABEL[v];
    if (field === "mode") return v === "full" ? "Full" : "Changes only";
    if (field === "trigger") return v === "manual" ? "A person" : v === "schedule" ? "The nightly schedule" : "Server start-up";
    if (field === "status") return v.charAt(0).toUpperCase() + v.slice(1);
    return v;
  }
  if (typeof v === "number") return field === "warnings" ? `${v} ${v === 1 ? "warning" : "warnings"}` : v.toLocaleString("en-GB");
  if (typeof v === "object") {
    return Object.entries(v as Record<string, unknown>)
      .filter(([, n]) => n !== 0)
      .map(([k, n]) => `${typeof n === "number" ? n.toLocaleString("en-GB") : String(n)} ${COUNT_LABEL[k] ?? k}`)
      .join(", ") || "None";
  }
  return String(v);
}

/** GET /dpms/me: who the signed-in user is in DPMS and what they hold. */
export interface Me {
  mode: "root_only" | "grants";
  rootAdminBypass: boolean;
  principal: { adminId: string; email: string; rootRole: string; employee: { id: string; hrmsId: string; name: string } | null; suggested: { id: string; hrmsId: string; name: string } | null; identityNote: string };
  grants: { grantId: string; roleKey: string; roleName: string; permissions: string[]; scopeType: string; scope: string | null; validFrom: string; validTo: string | null; historyAccess: string }[];
  permissions: string[];
}
