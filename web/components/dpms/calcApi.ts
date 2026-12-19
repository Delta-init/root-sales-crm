/*
 * DPMS Task 07 API shapes: calculation runs, results and schedules. The server calculates, scopes and audits
 * everything; these types only describe what it sends. Nothing on the screen scores anyone.
 */
import { toast } from "sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiErrorMessage } from "@/lib/axios";
import type { Paged } from "./Pager";
export type { Paged };

export type RunStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
export type ResultState = "CALCULATED" | "PROVISIONAL" | "INCOMPLETE" | "BLOCKED" | "FAILED";
type Tone = "success" | "warning" | "destructive" | "secondary" | "outline";

export const RUN_STATUS: Record<RunStatus, { label: string; variant: Tone }> = {
  QUEUED: { label: "Pending", variant: "outline" }, RUNNING: { label: "Calculating", variant: "warning" }, COMPLETED: { label: "Completed", variant: "success" },
  FAILED: { label: "Failed", variant: "destructive" }, CANCELLED: { label: "Cancelled", variant: "secondary" },
};
export const RESULT_STATE: Record<ResultState | "SUPERSEDED", { label: string; variant: Tone; meaning: string }> = {
  CALCULATED: { label: "Calculated", variant: "success", meaning: "Every input present; scored" },
  PROVISIONAL: { label: "Provisional", variant: "warning", meaning: "Scored, but something it depends on is unconfirmed" },
  INCOMPLETE: { label: "Incomplete", variant: "warning", meaning: "Data is missing: no score, never a zero" },
  BLOCKED: { label: "Blocked", variant: "destructive", meaning: "The plan can't be determined (conflict, unassigned, shared metric)" },
  FAILED: { label: "Failed", variant: "destructive", meaning: "The calculation itself failed for this entity" },
  SUPERSEDED: { label: "Superseded", variant: "secondary", meaning: "A newer revision replaced it" },
};
export const KIND_LABEL: Record<string, string> = { MANUAL: "Manual", BULK: "Bulk", SCHEDULED: "Scheduled", HISTORICAL: "Historical", AFFECTED: "Affected only" };
export const STATE_BAR: Record<ResultState, string> = { CALCULATED: "bg-emerald-500", PROVISIONAL: "bg-amber-500", INCOMPLETE: "bg-amber-300", BLOCKED: "bg-rose-600", FAILED: "bg-red-800" };

export interface Progress { total: number; done: number; skipped: number; failed: number; byState: Record<string, number>; skippedByReason: Record<string, number> }
export interface Cause { kind: string; detail: string; entities: number }
export interface Run {
  _id: string; runId: string; runSeq: number; kind: string; mode: string; level: string;
  periodType: string; periodFrom: string; periodTo: string; periodKey: string; status: RunStatus;
  progress: Progress; requestedByEmail: string; reason: string; queuedAt: string; startedAt: string | null; completedAt: string | null; finishedAt: string | null; durationMs: number | null;
  recalcOf: string | null; causes: Cause[]; scheduleId: string | null; attempts: number; maxAttempts?: number; cancelRequested: boolean; error: string;
  dataSeq: number; knownAt?: string; orgSnapshotId: string | null; engineVersion: string; options: { prorateBasis: string };
  entities?: string[]; excludedSelf?: string | null; cancelledByEmail?: string; cancelReason?: string; heartbeatAt?: string | null; lease?: { owner: string | null; until: string | null };
}
export interface Overview {
  runs: Partial<Record<RunStatus, number>>; recent: Run[]; enabledSchedules: number;
  worker: { enabled: boolean; note: string }; scheduler: { enabled: boolean; note: string }; engineVersion: string; blockers: string[];
}
export interface CalcOptions {
  levels: string[]; modes: string[]; kinds: string[]; periodTypes: string[]; prorateBases: string[]; frequencies: string[];
  units: { id: string; name: string; type: "COMPANY" | "DEPARTMENT"; company: string | null }[];
}
export interface ReadinessCheck { key: string; ok: boolean; severity: "BLOCKER" | "WARNING" | "INFO"; message: string }
export interface Readiness { period: { from: string; to: string; complete?: boolean; label?: string }; level: string; mode: string; entities: number; plans: Record<string, number>; dataSeq: number; checks: ReadinessCheck[]; ready: boolean }

export interface Score { unrounded: string | null; rounded: string | null; grade: string | null; gradeLabel: string | null; minScore: number; maxScore: number; precision: number; rounding: string; gradeOn: string; clamped: string | null; coverage: string | null }
export interface CalcItem {
  kpi: string; kpiVersionId: string; name: string; category: string; mandatory: boolean; weight: string; maxPoints: string;
  target: { value: string | null; state: string; source: string; prorated: string | null; reasons: string[] };
  inputs: Record<string, unknown>; result: { value: string | null; state: string; reasons: string[] };
  points: string | null; unroundedPoints: string | null; achievement: string | null; capped: string | null; normalized: string | null; contribution: string | null;
  state: string; included: "SCORED" | "MISSING" | "NOT_APPLICABLE" | "BLOCKED"; official: { eligible: boolean; reasons: string[] }; explanation: string[];
}
export interface CalcPlanPart { templateCode: string; templateVersionId: string | null; ruleVersionId: string; role: string; allocationPercent: string; items: CalcItem[]; score: string | null; weightWithData: string; weightTotal: string; redistributed: boolean; state: string; reasons: string[] }
export interface CalcSegment { from: string; to: string; days: number; eligibleDays: number; share: string | null; planState: string; org: { company?: string; department?: string | null; team?: string | null } | null; policyKey: string | null; scored: boolean; plans: CalcPlanPart[]; score: string | null; reasons: string[]; redacted?: boolean }
export interface ResultRow {
  _id: string; runId: string; runSeq: number; mode: string; entityType: string; entity: string; entityLabel: string; employeeCode: string;
  company: string | null; department: string | null; periodFrom: string; periodTo: string; periodKey: string; state: ResultState;
  official: { eligible: boolean; reasons: string[] }; score: Score; reasons: string[]; limitations: string[]; engineVersion: string; hash: string; revisions?: number;
}
export interface ResultDetail extends ResultRow {
  segments: CalcSegment[]; redactedSegments: number; superseded: boolean;
  references: { frozenPlanHash: string | null; officialPlanSnapshotId: string | null; orgSnapshotId: string | null; dataSeq: number; knownAt: string; kpiVersions: string[]; templateVersions: string[]; policies: string[]; assignmentRules: string[]; overrides: string[]; prorateBasis: string };
  run: { status: string; runSeq: number; kind: string; recalcOf: string | null; causes: Cause[]; requestedByEmail: string; reason: string; completedAt: string | null };
  durationMs: number;
}
export type ResultPage = Paged<ResultRow> & { byState?: Record<string, number>; officiallyEligible?: number; current?: boolean; note?: string; status?: string };
export interface HistoryRow extends ResultRow { current: boolean; superseded: boolean; runInfo?: { kind: string; recalcOf: string | null; causes: Cause[]; reason: string; requestedByEmail: string; completedAt: string; dataSeq: number } }
export interface CompareRow { _id: string; label: string; change: "SAME" | "CHANGED" | "ONLY_A" | "ONLY_B"; a?: { id: string; state: string; score: string | null; rounded: string | null; grade: string | null; official: boolean }; b?: CompareRow["a"] }
export interface Compare extends Paged<CompareRow> { a: { runId: string; dataSeq: number; completedAt: string }; b: { runId: string; dataSeq: number; completedAt: string }; byChange: Record<string, number> }
export interface Schedule { _id: string; scheduleId: string; name: string; enabled: boolean; frequency: string; atHour: number; timeZone: string; periodType: string; mode: string; level: string; scope: { company: string | null; department: string | null }; lastRunAt: string | null; lastRunId: string | null; revision: number; updatedByEmail?: string }
export interface Affected { runId: string; entities: string[]; causes: Cause[] }
export interface Reproduction { reproduces: boolean; stored: { hash: string; score: string | null; state: string }; recalculated: { hash: string; score: string | null; state: string } | null; pinned: { orgSnapshotId: string | null; dataSeq: number; knownAt: string } }

export function useCalcWrite<T = unknown>(fn: (x: T) => Promise<unknown>, ok: string, after?: (data: unknown) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (data) => { toast.success(ok); qc.invalidateQueries({ queryKey: ["dpms", "calc"] }); after?.(data); },
    onError: (e) => toast.error(apiErrorMessage(e, "Refused")),
  });
}

/** "88.00 (B)", or why there is no score. */
export function scoreText(r: Pick<ResultRow, "score" | "state">) {
  if (r.score.rounded === null) return r.state === "INCOMPLETE" ? "No score: data missing" : r.state === "BLOCKED" ? "No score: blocked" : "No score";
  return `${r.score.rounded}${r.score.grade ? ` (${r.score.grade})` : ""}`;
}
export const pct = (p: Progress) => (p.total ? Math.round(((p.done + p.skipped) / p.total) * 100) : 0);
export const ms = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`);
