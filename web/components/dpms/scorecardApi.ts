/*
 * DPMS Task 06 API shapes: scorecard templates, plan assignments, overrides and resolved plans. The server decides
 * everything (validation, precedence, permissions); these types only describe what it sends. Nothing here scores.
 */
import { toast } from "sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiErrorMessage } from "@/lib/axios";
import { showValue } from "./api";
import type { Paged } from "./Pager";
export type { Paged };

export type PlanState = "RESOLVED" | "PROVISIONAL" | "EXCLUDED" | "UNASSIGNED" | "CONFLICT" | "BLOCKED" | "NOT_IN_PERIOD";
export const STATE_LABEL: Record<PlanState, string> = {
  RESOLVED: "Resolved", PROVISIONAL: "Provisional", EXCLUDED: "Excluded", UNASSIGNED: "Unassigned", CONFLICT: "Conflict", BLOCKED: "Blocked", NOT_IN_PERIOD: "Not in period",
};
export const STATE_VARIANT: Record<PlanState, "success" | "warning" | "destructive" | "secondary" | "outline"> = {
  RESOLVED: "success", PROVISIONAL: "warning", EXCLUDED: "secondary", UNASSIGNED: "outline", CONFLICT: "destructive", BLOCKED: "destructive", NOT_IN_PERIOD: "secondary",
};
export const TEMPLATE_STATUS_VARIANT: Record<string, "success" | "warning" | "destructive" | "secondary" | "outline"> = {
  draft: "outline", in_review: "warning", approved: "secondary", published: "success", retired: "secondary", discarded: "secondary",
};

export interface Problem { path?: string; field?: string; message: string }
export interface TargetConfig { type: string; value?: string; min?: string; max?: string; [k: string]: unknown }
export interface TemplateCategory { key: string; name: string; order?: number; weight: string }
export interface TemplateItem { kpi: string; category: string; order?: number; weight: string; maxPoints: string; mandatory: boolean; target: TargetConfig | null; note?: string }
export interface Template {
  _id: string; code: string; version: number; versionId: string; status: string; open: boolean; live: boolean;
  name: string; description: string; ownerScopeType: string; ownerScope: string | null; level: string;
  departments: string[]; designations: string[]; cadres: string[]; frequency: string;
  categories: TemplateCategory[]; items: TemplateItem[]; totalPoints: string | null;
  requirements: { minWeightWithDataPercent: number; mandatoryNeedData: boolean; allowProvisionalHistory: boolean };
  review: { approvalsRequired: number; assignmentApproval: boolean };
  periodRules: { minDaysInPeriod: number; prorate: string; midPeriodChange: string };
  demonstration: { is: boolean; department?: string; note?: string; dependencies?: string[] };
  kpiPins: { code: string; versionId: string }[]; policyKey: string; policyCitation: { role: string; scopeName: string; versionId: string }[]; readinessAck: string; historicalApprovalId: string;
  effectiveFrom: string | null; effectiveTo: string | null; clonedFrom: { code: string; versionId: string } | null;
  problems: Problem[]; warnings: Problem[];
  reviews: { email: string; note: string; at: string }[];
  createdByEmail: string; publishedByEmail?: string; publishedAt?: string | null; approvalRef?: string; changeReason?: string; revision: number; createdAt: string; updatedAt: string;
}
export interface TemplateRow { code: string; current: Template; live: Template | null; open: Template | null; versions: number }
export interface Readiness { kpi: string; metric: string; ready: boolean; note: string }
export interface TemplateDetail {
  template: Template; versions: Template[]; problems: Problem[]; warnings: Problem[]; readiness: Readiness[] | null;
  kpis: { code: string; versionId: string; name: string; unit: string; direction: string; target: TargetConfig | null; scoring: Record<string, unknown>; levels: string[] }[];
  policy: { policyKey: string; weightage: { total: string; tolerance: string } | null };
}
export interface KpiOption { code: string; versionId: string; name: string; category: string; unit: string; levels: string[]; direction: string; target: TargetConfig | null; live: boolean; status: string; effectiveFrom: string | null; effectiveTo: string | null }
export interface Options {
  levels: string[]; frequencies: string[]; targets: string[]; overrideLayers: string[]; precedence: string[]; overrideOrder: string[]; states: PlanState[];
  kpis: KpiOption[]; demonstrationKpis: { code: string; name: string; category: string; levels: string[] }[]; designations: { _id: string; code: string; name: string }[];
}
export interface Assignment {
  _id: string; ruleId: string; revision: number; versionId: string; targetType: string; target: string | null; targetLabel: string;
  company: string | null; department: string | null; templateCode: string; templateLevel: string; role: "PRIMARY" | "ADDITIONAL"; allocationPercent: string | null;
  validFrom: string; validTo: string | null; mode: string; bulkId: string; status: string; reason: string; historicalApprovalId: string;
  createdByEmail: string; recordedAt: string; approvedByEmail: string; approvedAt: string | null; approvalNote: string; closedByEmail: string; closeReason: string;
}
export interface Override {
  _id: string; overrideId: string; versionId: string; layer: string; target: string; targetLabel?: string; templateCode: string; kind: "TARGET" | "WEIGHT";
  kpi: string; targetConfig: TargetConfig | null; categoryWeights: { key: string; weight: string }[]; itemWeights: { kpi: string; weight: string }[];
  validFrom: string; validTo: string; status: string; reason: string; requestedByEmail: string; approvedByEmail: string; approvalNote: string; expired?: boolean;
}
interface Layered<T> { template: T; inherited: T | null; override: T | null; final: T | null; source: string; overrideIds: string[] }
export interface PlanItem { kpi: string; kpiVersionId: string; name: string; category: string; order: number; mandatory: boolean; maxPoints: string; weight: Layered<string>; target: Layered<TargetConfig | null> & { kpiDefault: TargetConfig | null; problems: string[] } }
export interface ResolvedTemplatePlan { role: string; ruleVersionId: string; level: string; allocationPercent: string; templateCode: string; templateVersionId: string | null; templateName: string; categories: { key: string; name: string; weight: Layered<string> }[]; items: PlanItem[]; state: PlanState; reasons: string[] }
export interface Segment {
  from: string; to: string; days: number; share: string | null; belowMinimumDays: boolean;
  org: { company: string; department: string | null; designation: string | null; designationCode: string | null; team: string | null; teamDerived: boolean } | null; policyKey: string | null;
  candidates: { level: string; ruleVersionId: string; templateCode: string }[]; shadowed: { level: string; ruleVersionId: string; templateCode: string }[];
  plans: ResolvedTemplatePlan[]; state: PlanState; reasons: string[];
}
export interface ResolvedPlan {
  subjectType: string; subject: string; subjectLabel: string; employeeCode?: string; company: string | null; department: string | null;
  period: { from: string; to: string }; knownAt: string;
  lifecycle: { joiningDate: string | null; employmentStatus: string | null; coverageFrom: string | null; flags: string[] };
  segments: Segment[]; state: PlanState; reasons: string[];
  references: { templateVersions: string[]; kpiVersions: string[]; policies: string[]; assignmentRules: string[]; overrides: string[]; orgAssignments: string[] };
  hash: string;
}
export interface Snapshot { _id: string; snapshotId: string; periodFrom: string; periodTo: string; hash: string; state: PlanState; current: boolean; supersedes: string | null; supersededBy: string | null; reason: string; createdByEmail?: string; createdAt: string }
export interface EmployeePlan { plan: ResolvedPlan & { redactedSegments?: number }; rules: Paged<Assignment>; overrides: Paged<Override>; snapshots: Paged<Snapshot> }
export interface CoverageRow { employee: string; name: string; code?: string; company: string | null; department: string | null; state: PlanState; templates: string[]; reasons: string[]; candidates: { level: string; templateCode: string }[] }
export interface Coverage {
  period: { from: string; to: string }; people: number; byState: Record<PlanState, number>; activeRules: number; pendingRules: number;
  byTemplate: { template: string; people: number }[]; byCompany: { company: string; states: Record<PlanState, number> }[];
  conflicts: Paged<CoverageRow>; unassigned: Paged<CoverageRow>; excluded: Paged<CoverageRow>; blocked: Paged<CoverageRow>; provisional: Paged<CoverageRow>; ms: number;
}
export interface BulkPreview {
  token: string; templateCode: string; templateVersionId: string | null; targetType: string; role: string; from: string; to: string | null;
  willCreate: number; needsApproval: boolean; backdated: boolean;
  refused: { target: string | null; error: string; status: number }[]; conflicts: { target: string | null; label: string; existing: string; templateCode: string }[];
  affected: number; summary: Record<string, number>;
  changes: Paged<{ employee: string; name: string; code?: string; before: PlanState; after: PlanState; templateBefore: string | null; templateAfter: string | null; reasons: string[] }>;
}

/** Problems come as strings or { message } objects; either way the toast reads. */
export function useScWrite<T = unknown>(fn: (x: T) => Promise<unknown>, ok: string, after?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => { toast.success(ok); qc.invalidateQueries({ queryKey: ["dpms", "sc"] }); after?.(); },
    onError: (e) => {
      const d = (e as { response?: { data?: { problems?: (string | Problem)[]; refused?: { error: string }[]; conflicts?: { label: string; existing: string }[] } } }).response?.data;
      const more = [...(d?.problems ?? []).map((p) => (typeof p === "string" ? p : p.message)), ...(d?.refused ?? []).map((r) => r.error), ...(d?.conflicts ?? []).map((c) => `${c.label} already has ${c.existing}`)];
      toast.error(more.length ? `${apiErrorMessage(e, "Refused")}: ${more.slice(0, 4).join("; ")}` : apiErrorMessage(e, "Refused"));
    },
  });
}

export const targetText = (t: TargetConfig | null | undefined) => {
  if (!t) return "—";
  if (t.type === "RANGE") return `${t.min ?? "?"} to ${t.max ?? "?"}`;
  if (t.type === "ZERO_TOLERANCE") return "zero tolerance";
  return `${t.type.toLowerCase().replace(/_/g, " ")} ${t.value ?? ""}`.trim();
};
export const EMPTY_TEMPLATE = {
  code: "", name: "", description: "", level: "EMPLOYEE", frequency: "MONTHLY", ownerScopeType: "GROUP", ownerScope: null as string | null,
  departments: [] as string[], designations: [] as string[], cadres: [] as string[],
  categories: [{ key: "RESULTS", name: "Results", weight: "70" }, { key: "ACTIVITY", name: "Activity", weight: "30" }] as TemplateCategory[],
  items: [] as TemplateItem[], totalPoints: null as string | null,
  requirements: { minWeightWithDataPercent: 100, mandatoryNeedData: true, allowProvisionalHistory: false },
  review: { approvalsRequired: 1, assignmentApproval: false },
  periodRules: { minDaysInPeriod: 1, prorate: "NONE", midPeriodChange: "SPLIT" },
};
export type TemplateDraft = typeof EMPTY_TEMPLATE;

/** A stored instant as its Dubai day (YYYY-MM-DD): days start at Dubai midnight, so UTC slicing would show the day before. */
export const dubaiDay = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)) : "—";
/** Ends are stored exclusive (the next day's start); people read the last day included. */
export const lastDay = (exclusiveIso: string | null | undefined) => (exclusiveIso ? dubaiDay(new Date(new Date(exclusiveIso).getTime() - 1).toISOString()) : "open");

/** A template definition value as a reader sees it in a version comparison. */
export function showDefValue(field: string, v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (Array.isArray(v)) return v.length ? v.map((x) => showDefValue(field, x)).join(", ") : "none";
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("key" in o && "weight" in o) return `${o.key} ${o.weight}`;
    if ("kpi" in o && "weight" in o) return `${o.kpi} ${o.weight} in ${o.category}`;
    if ("type" in o) return targetText(o as never);
    return Object.entries(o).map(([k, x]) => `${k}: ${showDefValue(k, x)}`).join(", ");
  }
  return showValue(field, v);
}
