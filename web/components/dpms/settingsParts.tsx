"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarRange, Calculator, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, apiErrorMessage } from "@/lib/axios";
import { cn } from "@/lib/utils";
import { selectClass } from "./parts";
import { dubaiToday, get } from "./api";
import { WORD, type GradeBand, type Periods, type Preview } from "./settingsApi";

/* Pieces shared by the Settings and grades screens. None of them calculates: they ask the backend. */

/** The bands as a bar from the minimum to the maximum, each band as wide as its range. */
export function BandBar({ bands, min, max }: { bands: GradeBand[]; min: number; max: number }) {
  const valid = bands.filter((b) => typeof b.minScore === "number" && Number.isFinite(b.minScore));
  const sorted = [...valid].sort((a, b) => a.minScore - b.minScore);
  const span = max - min || 1;
  // Each segment is placed by its own position on the scale, so a gap shows as a gap and an overlap as a sliver.
  const segments: { key: string; from: number; to: number; code: string; label: string; color: string | null }[] = [];
  if (!sorted.length || sorted[0].minScore > min) {
    segments.push({ key: "gap", from: min, to: sorted[0]?.minScore ?? max, code: "", label: "No grade", color: null });
  }
  sorted.forEach((b, i) => {
    const to = i + 1 < sorted.length ? sorted[i + 1].minScore : max;
    segments.push({ key: `${b.code}-${i}`, from: b.minScore, to, code: b.code, label: b.label, color: b.color });
  });
  return (
    <div>
      <div className="relative h-8 overflow-hidden rounded-md border text-[11px] font-semibold">
        {segments.map((s) => (
          <div key={s.key} title={`${s.code ? `${s.code} ${s.label}` : s.label}: ${s.from} to ${s.to}`}
            className={cn("absolute inset-y-0 flex items-center justify-center overflow-hidden text-white", !s.color && "text-muted-foreground")}
            style={{
              left: `${((Math.max(min, s.from) - min) / span) * 100}%`,
              width: `${(Math.max(0, Math.min(max, s.to) - Math.max(min, s.from)) / span) * 100}%`,
              background: s.color ?? "repeating-linear-gradient(45deg, transparent 0 6px, hsl(var(--muted-foreground) / 0.35) 6px 8px)",
            }}>
            {s.code || "none"}
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
        <span>{min}</span>
        <span>{max}</span>
      </div>
    </div>
  );
}

/** Scores and a sample KPI set through a version, graded by the backend's own engine. */
export function GradePreview({ versionId, disabled }: { versionId: string; disabled?: string | null }) {
  const [scores, setScores] = useState("94.996, 95, 89.99, 72.4, 49.99, 104");
  const [items, setItems] = useState([
    { id: "Sales target", weight: "50", value: "88" },
    { id: "Calls", weight: "30", value: "0" },
    { id: "Customer feedback", weight: "20", value: "" },
  ]);
  const [result, setResult] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setError("");
    try {
      const body = {
        version: versionId,
        scores: scores.split(",").map((s) => s.trim()).filter(Boolean).map((s) => (/^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s)),
        items: items.filter((i) => i.id.trim()).map((i) => ({
          id: i.id.trim(), weight: Number(i.weight),
          value: i.value.trim().toUpperCase() === "NA" ? "NA" : i.value.trim() === "" ? null : Number(i.value),
        })),
      };
      setResult((await api.post("/dpms/settings/preview", body)).data.data as Preview);
    } catch (e) {
      setResult(null);
      setError(apiErrorMessage(e, "The preview didn't run"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base"><Calculator className="h-4 w-4 text-primary" /> Grading preview</CardTitle>
        <p className="text-sm text-muted-foreground">Try scores and a KPI set against this version. The server grades them with the same engine scorecards will use.</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <label className="block text-sm">
          <span className="text-muted-foreground">Scores, separated by commas</span>
          <Input value={scores} onChange={(e) => setScores(e.target.value)} className="mt-1" />
        </label>
        <div>
          <p className="text-sm text-muted-foreground">A KPI set. Leave a value blank for missing data; type NA for not applicable.</p>
          <div className="mt-2 space-y-2">
            {items.map((it, i) => (
              <div key={i} className="grid grid-cols-[1fr_5.5rem_5.5rem] gap-2">
                <Input aria-label="KPI" value={it.id} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, id: e.target.value } : x)))} />
                <Input aria-label="Weight" value={it.weight} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, weight: e.target.value } : x)))} />
                <Input aria-label="Value" placeholder="blank" value={it.value} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
              </div>
            ))}
          </div>
          <div className="mt-2 flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => setItems([...items, { id: "", weight: "", value: "" }])}>Add KPI</Button>
            {items.length > 1 && <Button variant="ghost" size="sm" onClick={() => setItems(items.slice(0, -1))}>Remove last</Button>}
          </div>
        </div>
        <Button onClick={run} disabled={busy || !!disabled}>{busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null} Run preview</Button>
        {disabled && <p className="text-sm text-amber-600 dark:text-amber-400">{disabled}</p>}
        {error && <p className="text-sm text-destructive">{error}</p>}
        {result && (
          <div className="space-y-3">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-1.5 pr-3 font-normal">Score</th>
                    <th className="py-1.5 pr-3 font-normal" title="Full calculation precision">Unrounded</th>
                    <th className="py-1.5 pr-3 font-normal">Shown as</th>
                    <th className="py-1.5 font-normal">Grade</th>
                  </tr>
                </thead>
                <tbody>
                  {result.scores.map((r, i) => (
                    <tr key={i} className="border-b last:border-0">
                      <td className="py-1.5 pr-3 tabular-nums">{String(r.input)}</td>
                      {r.ok ? (
                        <>
                          <td className="py-1.5 pr-3 tabular-nums">{r.unrounded}{r.capped && <Badge variant="warning" className="ml-2">{r.capped === "ABOVE_MAX" ? "Capped at max" : "Raised to min"}</Badge>}</td>
                          <td className="py-1.5 pr-3 tabular-nums">
                            {r.rounded.toFixed(result.config.scoring.precision)}
                            {r.displayNote && <span className="mt-0.5 block max-w-[14rem] text-[11px] leading-snug text-amber-600 dark:text-amber-400">{r.displayNote}</span>}
                          </td>
                          <td className="py-1.5">
                            {r.grade ? (
                              <span className="inline-flex items-center gap-2">
                                <span className="rounded px-1.5 py-0.5 text-xs font-semibold text-white" style={{ background: r.grade.color }}>{r.grade.code}</span>
                                {r.grade.label}
                              </span>
                            ) : "—"}
                          </td>
                        </>
                      ) : (
                        <td colSpan={3} className="py-1.5 text-destructive">{r.error}</td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {result.set && (
              <div className="rounded-md border p-3 text-sm">
                {result.set.ok ? (
                  <>
                    <p className="font-medium">
                      KPI set:{" "}
                      {result.set.status === "COMPLETE" && result.set.result ? (
                        <>
                          {result.set.result.rounded.toFixed(result.config.scoring.precision)}{" "}
                          <span className="rounded px-1.5 py-0.5 text-xs font-semibold text-white" style={{ background: result.set.result.grade?.color }}>{result.set.result.grade?.code}</span>
                        </>
                      ) : result.set.status === "INCOMPLETE" ? "Incomplete, no score" : "Not applicable"}
                    </p>
                    {result.set.notes.map((n) => <p key={n} className="text-muted-foreground">{n}</p>)}
                  </>
                ) : (
                  <p className="text-destructive">{result.set.error}</p>
                )}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** The periods of an entity's policy on a day: the official one and its live view, plus any type asked for. */
export function PeriodPreview({ entity }: { entity?: string | null }) {
  const [date, setDate] = useState(dubaiToday());
  const [type, setType] = useState("QUARTERLY");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const q = useQuery({
    queryKey: ["dpms", "periods", entity ?? "", date, type, from, to],
    queryFn: () => get<Periods>("/settings/periods", { entity: entity ?? undefined, date, type, from: type === "CUSTOM" ? from : undefined, to: type === "CUSTOM" ? to : undefined }),
    enabled: type !== "CUSTOM" || (!!from && !!to),
    retry: false,
  });
  const row = (label: string, p: Periods["asked"], extra?: string) => (
    <div className="py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="font-medium">{p.label}</span>
      </div>
      <p className="tabular-nums">{p.firstDay} → {p.lastDay}</p>
      <p className="break-all font-mono text-[11px] text-muted-foreground">{p.start} → {p.end}{extra}</p>
    </div>
  );
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base"><CalendarRange className="h-4 w-4 text-primary" /> Period boundaries</CardTitle>
        <p className="text-sm text-muted-foreground">Worked out by the server in the time zone and financial year that apply. Periods run from the first moment of the first day up to, not including, the start of the next.</p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value || dubaiToday())} className={selectClass} aria-label="Day" />
          <select className={selectClass} value={type} onChange={(e) => setType(e.target.value)} aria-label="Period type">
            {["DAILY", "WEEKLY", "MONTHLY", "QUARTERLY", "HALF_YEARLY", "ANNUAL", "YTD", "CUSTOM"].map((t) => <option key={t} value={t}>{WORD[t]}</option>)}
          </select>
          {type === "CUSTOM" && (
            <>
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={selectClass} aria-label="From" />
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={selectClass} aria-label="To" />
            </>
          )}
        </div>
        {q.error ? <p className="text-sm text-destructive">{apiErrorMessage(q.error, "Couldn't work the periods out")}</p> : null}
        {q.data && (
          <>
            <p className="text-xs text-muted-foreground">
              {q.data.context.timeZone} · financial year from {q.data.context.financialYearStart} · weeks from {["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][q.data.context.weekStartsOn]}
              {" · "}policy {q.data.policy.company ?? q.data.policy.group ?? "built-in defaults (nothing published yet)"}
            </p>
            <div className="divide-y text-sm">
              {row(WORD[q.data.asked.type] ?? q.data.asked.type, q.data.asked)}
              {row("Official assessment period", q.data.assessment.official)}
              {row("Live monitoring", q.data.assessment.live, ` · measured to ${q.data.assessment.live.asOf}`)}
            </div>
            <p className={cn("text-xs", q.data.assessment.live.complete ? "text-muted-foreground" : "text-amber-600 dark:text-amber-400")}>
              {q.data.assessment.live.complete
                ? "This assessment period has ended: live and official cover the same days."
                : `This assessment period is still running: live figures cover it up to now, and are recalculated ${WORD[q.data.calculationFrequency]?.toLowerCase() ?? ""}. Official results use the whole period.`}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
