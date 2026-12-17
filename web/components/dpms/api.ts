import { AxiosError } from "axios";
import { api } from "@/lib/axios";

/* What the Performance Org's screens read from /api/v1/dpms (2026-12-17). */

export type UnitType = "GROUP" | "COMPANY" | "BRANCH" | "BUSINESS_UNIT" | "DEPARTMENT" | "SUBDEPARTMENT" | "TEAM";

export interface StructureNode {
  id: string;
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
  assumedBefore: string | null;
  group: StructureNode | null;
  totals: { companies: number; departments: number; teams: number; employees: number; active: number; unassigned: number; missing: number };
  companies: StructureNode[];
  subjects: Record<string, number>;
}

export interface Ref { id: string; name: string }

export interface EmployeeRow {
  id: string;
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

export interface Facets {
  companies: (Ref & { companyId: string | null })[];
  departments: (Ref & { companyId: string | null })[];
  teams: (Ref & { companyId: string | null; departmentId: string | null })[];
  designations: Ref[];
}

export interface EmployeeDetail {
  employee: {
    id: string; employeeCode: string; name: string; status: string; left: boolean; missingSince: string | null;
    company: string | null; joiningDate: string | null; coverageFrom: string | null; firstSeenAt: string; lastSeenAt: string;
  };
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
  startedAt: string;
  finishedAt: string | null;
  counts: { created: number; updated: number; unchanged: number; quarantined: number; missing: number };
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

export interface AuditEvent {
  _id: string;
  actorLabel: string;
  action: string;
  entityType: string;
  entityId: string;
  entityName?: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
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
/** A Root API from before the Performance Org's screens answers "Route not found". */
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
