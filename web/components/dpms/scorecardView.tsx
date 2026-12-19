"use client";

import { useState } from "react";
import { AlertTriangle, ChevronDown, CircleSlash, Info, Lock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { QUALITY_LOOK, STATUS_LOOK, TARGET_LOOK, num, type KpiRow, type Scorecard, type ScorecardStatus } from "./performanceApi";

/*
 * Task 08A: the pieces of an employee scorecard, written for the employee, not the analyst. The server decides what
 * may be shown (a grade only when eligible for review, no score when incomplete or blocked, no totals for a partial
 * reader); these components never fill a gap with a number of their own.
 */

export function StatusBadge({ status, className }: { status: ScorecardStatus; className?: string }) {
  const l = STATUS_LOOK[status];
  return <Badge variant={l.variant} className={className}>{l.short}</Badge>;
}

/** The score as shown on a card or the scorecard: "88 / 100", or why there is none. */
export function ScoreFigure({ score, status, size = "lg" }: { score: { value: string; max: number } | null; status: ScorecardStatus; size?: "lg" | "sm" }) {
  if (!score) {
    return <p className={cn("font-semibold text-muted-foreground", size === "lg" ? "text-2xl" : "text-base")}>{status === "BLOCKED" ? "Not calculated" : "No score yet"}</p>;
  }
  return (
    <p className={cn("font-semibold tabular-nums text-foreground", size === "lg" ? "text-4xl" : "text-xl")}>
      {num(score.value)}<span className={cn("font-normal text-muted-foreground", size === "lg" ? "text-lg" : "text-sm")}> / {score.max}</span>
    </p>
  );
}

/** A thin bar of the score against the maximum; empty when there's no score to show. */
export function ScoreBar({ score, status }: { score: { value: string; max: number; min: number } | null; status: ScorecardStatus }) {
  const w = score ? Math.max(0, Math.min(100, ((Number(score.value) - score.min) / (score.max - score.min || 1)) * 100)) : 0;
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-muted" role="img" aria-label={score ? `Score ${num(score.value)} of ${score.max}` : "No score"}>
      <div className={cn("h-full rounded-full", STATUS_LOOK[status].bar)} style={{ width: `${w}%` }} />
    </div>
  );
}

/** What the status means for the reader, in one sentence; never says "official". */
export function StatusNote({ d }: { d: Pick<Scorecard, "status" | "statusMeaning" | "grade"> }) {
  const tone = d.status === "ELIGIBLE_FOR_REVIEW" ? "border-emerald-500/30 bg-emerald-500/5" : d.status === "BLOCKED" ? "border-destructive/30 bg-destructive/5" : "border-amber-500/30 bg-amber-500/5";
  return (
    <div className={cn("flex gap-2 rounded-md border px-3 py-2 text-sm", tone)}>
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
      <p className="text-foreground">
        {d.statusMeaning}
        {d.status !== "ELIGIBLE_FOR_REVIEW" && " The score isn't a grade, and no grade is given."}
        {d.status === "ELIGIBLE_FOR_REVIEW" && " The grade shown is what the score would earn; it becomes official only after approval."}
      </p>
    </div>
  );
}

/** One KPI: the headline numbers always visible, the explanation folded away. Cards on phones, rows on wider screens. */
export function KpiCard({ k, showContribution }: { k: KpiRow; showContribution: boolean }) {
  const [open, setOpen] = useState(false);
  const t = TARGET_LOOK[k.targetStatus];
  const q = QUALITY_LOOK[k.dataQuality];
  const pct = k.achievementPercent !== null ? Math.max(0, Math.min(100, Number(k.achievementPercent))) : null;
  const unit = !k.unit || k.unit === "number" ? "" : k.unit === "%" ? "%" : ` ${k.unit}`;
  return (
    <div className="rounded-lg border border-border bg-card" data-testid="kpi-row">
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-medium text-foreground">{k.name}{k.mandatory && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(required)</span>}</p>
            <p className="text-xs text-muted-foreground">{k.category || "KPI"} · {k.kpiVersionId}</p>
          </div>
          <div className="flex items-center gap-1.5">
            <span className={cn("text-xs font-medium", t.cls)}>{t.label}</span>
            <Badge variant={q.variant} className="text-[11px]">{q.label}</Badge>
          </div>
        </div>
        {k.description && <p className="text-sm text-muted-foreground">{k.description}</p>}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
          <Fact label="Target" value={k.target !== null ? `${num(k.target)}${unit}` : "—"} hint={k.targetProrated ? `Adjusted for days worked: ${num(k.targetProrated)}` : undefined} />
          <Fact label="Actual" value={k.actual !== null ? `${num(k.actual)}${unit}` : "No data"} />
          <Fact label="Achievement" value={k.achievementPercent !== null ? `${num(k.achievementPercent)}%` : "—"} />
          <Fact label="Points" value={k.earnedPoints !== null ? `${num(k.earnedPoints)} of ${num(k.maxPoints)}` : `— of ${num(k.maxPoints)}`} hint={k.cappedAt ? `Capped from ${num(k.cappedAt)}` : undefined} />
          <Fact label="Weight" value={`${num(k.weight)}%`} />
          {showContribution && <Fact label="Adds to your score" value={k.periodContribution !== null ? num(k.periodContribution) : "—"} hint="Weighted contribution" />}
        </dl>
        {pct !== null && (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
            <div className={cn("h-full rounded-full", k.targetStatus === "MET" ? "bg-emerald-500" : k.targetStatus === "CLOSE" ? "bg-amber-500" : "bg-rose-500")} style={{ width: `${pct}%` }} />
          </div>
        )}
        {k.missingReasons.length > 0 && (
          <div className="flex gap-2 rounded-md bg-amber-500/10 px-3 py-2 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <ul className="space-y-0.5 text-foreground">{k.missingReasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center justify-between border-t border-border px-4 py-2.5 text-left text-sm text-muted-foreground hover:bg-muted/40 hover:text-foreground"
      >
        How this was calculated
        <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="space-y-3 border-t border-border bg-muted/20 px-4 py-3 text-sm" data-testid="kpi-explanation">
          {k.measurement && <p><span className="font-medium text-foreground">How it's measured: </span><span className="text-muted-foreground">{k.measurement}</span></p>}
          {k.explanation.length > 0 ? (
            <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">{k.explanation.map((e, i) => <li key={i}>{e}</li>)}</ol>
          ) : <p className="text-muted-foreground">No calculation steps were recorded for this KPI.</p>}
          {!k.eligibility.eligible && k.eligibility.reasons.length > 0 && (
            <div>
              <p className="font-medium text-foreground">Why this KPI isn't eligible for review yet</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">{k.eligibility.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Fact({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums text-foreground">{value}</dd>
      {hint && <dd className="text-[11px] text-muted-foreground">{hint}</dd>}
    </div>
  );
}

/** Why there's no score, or why it isn't eligible: every reason the server gave, grouped for a non-specialist. */
export function MissingDataPanel({ d }: { d: Scorecard }) {
  const blocked = d.status === "BLOCKED" || d.status === "INCOMPLETE";
  const reasons = Array.from(new Set(d.calculation.reasons));
  const official = Array.from(new Set(d.calculation.officialReasons));
  if (!blocked && !d.missing.length && !official.length && !d.coverage?.days?.excluded.length) return null;
  return (
    <Card className={cn(blocked && "border-amber-500/40")} data-testid="missing-panel">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          {d.status === "BLOCKED" ? <CircleSlash className="h-4 w-4 text-destructive" /> : <AlertTriangle className="h-4 w-4 text-amber-500" />}
          {blocked ? "Why there's no score yet" : "What's missing or not yet confirmed"}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {d.missing.length > 0 && (
          <div>
            <p className="font-medium text-foreground">KPIs without usable data ({d.missing.length})</p>
            <ul className="mt-1 space-y-1.5">
              {d.missing.map((m) => (
                <li key={m.kpi} className="rounded-md bg-muted/40 px-3 py-2">
                  <span className="font-medium text-foreground">{m.name}</span>
                  <span className="text-muted-foreground"> — {m.reasons.length ? m.reasons.join("; ") : m.included === "BLOCKED" ? "blocked" : "no data received"}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {d.coverage?.days && d.coverage.days.excluded.length > 0 && (
          <div>
            <p className="font-medium text-foreground">Days not scored</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
              {d.coverage.days.excluded.map((e, i) => <li key={i}>{e.from} to {e.to} ({e.days} day{e.days === 1 ? "" : "s"}): {e.reason}</li>)}
            </ul>
          </div>
        )}
        {reasons.length > 0 && (
          <div>
            <p className="font-medium text-foreground">About this calculation</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">{reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
          </div>
        )}
        {official.length > 0 && (
          <div>
            <p className="font-medium text-foreground">Why it isn't eligible for official review</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">{official.map((r, i) => <li key={i}>{r}</li>)}</ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function ReadOnlyNote({ text }: { text: string }) {
  return (
    <p className="flex items-start gap-2 text-xs text-muted-foreground"><Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />{text}</p>
  );
}
