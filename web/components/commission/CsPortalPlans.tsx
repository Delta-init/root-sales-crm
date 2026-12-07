"use client";

import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ExternalLink, Gem, Info, Users } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, apiErrorMessage } from "@/lib/axios";

/**
 * CS Portal's commission plans, as they pay (the user, 2026-12-07: "we need to show as plan in commission portal and
 * root as well … we can see this plan"): who gets each position — the CS who raised the payment, the team's CS Manager
 * and Chief, the mentor who held the student's meeting instead of the Junior and Senior levels, the pool — the staff on
 * each plan and the courses' loyalty rows. Read only: CS Portal works it out (backend services/csPortalPlanService.ts
 * asks it) and the plans are changed on its Commission Plans page.
 */

type Row = { level: number | null; position: string; pct: number; who: string; kind: "raiser" | "role" | "uphead" | "pool" | "meeting"; note?: string };
type Method = { keys: string[]; label: string; rows: Row[]; total: number; nothing: string[] };
type Plan = {
  id: string; name: string; active: boolean; by_role: boolean; meeting_mentor_pct: number | null; methods: Method[];
  people: Array<{ id: string; name: string; role_label: string; team: string }>; inactive_people: number;
};
type Loyalty = { id: string; course: string; name: string; role_label: string; pct: number; active: boolean };
type Answer = { portal: string; editUrl: string; plans: Plan[]; loyalty: Loyalty[]; rules: string[] };

const EXAMPLE_AED = 12000;
const aed = (n: number) => `AED ${Math.round(n).toLocaleString("en-US")}`;

export default function CsPortalPlans() {
  const q = useQuery({
    queryKey: ["commission-plans", "cs-portal"],
    queryFn: async () => (await api.get("/commission-plans/cs-portal")).data.data as Answer,
  });

  if (q.isLoading) return <div className="space-y-4">{[0, 1].map((i) => <Skeleton key={i} className="h-64 w-full" />)}</div>;
  if (q.error || !q.data) {
    return (
      <Card className="border-amber-500/40 bg-amber-500/5">
        <CardContent className="flex gap-3 pt-6 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
          <div>
            <p className="font-medium">CS Portal&apos;s plans could not be read</p>
            <p className="mt-1 text-muted-foreground">{apiErrorMessage(q.error, "Try again in a moment.")}</p>
          </div>
        </CardContent>
      </Card>
    );
  }
  const { plans, loyalty, rules, editUrl } = q.data;

  return (
    <div className="space-y-6">
      <Card className="border-primary/30 bg-primary/5">
        <CardContent className="flex flex-col gap-3 pt-6 text-sm sm:flex-row sm:items-center sm:justify-between">
          <p className="flex gap-2">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span>
              The CS Portal&apos;s plans, the way its commission is worked out today: a course payment or deposit is paid on the plan of the staff who
              raised it. Read only here — the plans are changed on the CS Portal&apos;s Commission Plans page.
            </span>
          </p>
          {editUrl && (
            <Button asChild size="sm" variant="outline" className="shrink-0">
              <a href={editUrl} target="_blank" rel="noreferrer"><ExternalLink className="mr-1.5 h-3.5 w-3.5" /> Change in CS Portal</a>
            </Button>
          )}
        </CardContent>
      </Card>

      {plans.length === 0 && (
        <Card><CardContent className="pt-6 text-sm text-muted-foreground">The CS Portal has no commission plans yet.</CardContent></Card>
      )}

      {plans.map((p) => (
        <Card key={p.id}>
          <CardHeader className="pb-3">
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
              <span>{p.name}</span>
              <Badge variant={p.active ? "default" : "secondary"}>{p.active ? "Active" : "Inactive"}</Badge>
              <Badge variant="outline">{p.by_role ? "Paid by role, in the team" : "Paid up the Up Head chain"}</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 xl:grid-cols-2">
              {p.methods.map((m) => <MethodTable key={m.keys.join("-")} method={m} />)}
            </div>
            <div className="flex flex-wrap items-start gap-1.5 text-xs">
              <span className="mr-1 inline-flex items-center gap-1 font-medium"><Users className="h-3.5 w-3.5" /> On this plan ({p.people.length}):</span>
              {p.people.length === 0 ? <span className="text-muted-foreground">nobody yet</span> : p.people.map((u) => (
                <span key={u.id} className="rounded-full border border-border px-2 py-0.5">
                  {u.name}<span className="text-muted-foreground"> · {u.role_label}{u.team ? ` · ${u.team}` : ""}</span>
                </span>
              ))}
              {p.inactive_people > 0 && <span className="px-1 py-0.5 text-muted-foreground">+ {p.inactive_people} who left</span>}
            </div>
          </CardContent>
        </Card>
      ))}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base"><Gem className="h-4 w-4 text-fuchsia-500" /> Loyalty commission</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <p className="mb-3 text-sm text-muted-foreground">
            On top of the plans: a course&apos;s own people get their % of every approved payment for it, whoever raised it.
          </p>
          {loyalty.length === 0 ? (
            <p className="text-sm text-muted-foreground">No loyalty commission yet.</p>
          ) : (
            <table className="w-full min-w-[480px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="pb-2 pr-3 font-medium">Course</th>
                  <th className="pb-2 pr-3 font-medium">Gets it</th>
                  <th className="pb-2 pr-3 text-right font-medium">%</th>
                  <th className="pb-2 pr-3 text-right font-medium">On {aed(EXAMPLE_AED)}</th>
                  <th className="pb-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {loyalty.map((l) => (
                  <tr key={l.id} className={`border-b border-border/50 last:border-0 ${l.active ? "" : "text-muted-foreground"}`}>
                    <td className="py-2 pr-3 font-medium">{l.course}</td>
                    <td className="py-2 pr-3">{l.name}<span className="ml-1 text-xs text-muted-foreground">{l.role_label}</span></td>
                    <td className="py-2 pr-3 text-right font-semibold">{l.pct}%</td>
                    <td className="whitespace-nowrap py-2 pr-3 text-right">{aed((EXAMPLE_AED * l.pct) / 100)}</td>
                    <td className="py-2"><Badge variant={l.active ? "default" : "secondary"}>{l.active ? "Active" : "Off"}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {rules.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
          {rules.map((r) => <li key={r}>{r}</li>)}
        </ul>
      )}
    </div>
  );
}

function MethodTable({ method }: { method: Method }) {
  const bonus = !method.keys.includes("deposit");
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <div className={`flex items-center justify-between px-3 py-2 text-sm font-semibold ${bonus ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-sky-500/10 text-sky-700 dark:text-sky-400"}`}>
        <span>{method.label}{bonus && <span className="ml-1 font-normal opacity-80">— bonuses and course payments</span>}</span>
        <span>Total {method.total}%</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[460px] text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th className="px-3 py-2 font-medium">Position</th>
              <th className="px-3 py-2 text-right font-medium">%</th>
              <th className="px-3 py-2 font-medium">Who gets it</th>
              {bonus && <th className="whitespace-nowrap px-3 py-2 text-right font-medium">On {aed(EXAMPLE_AED)}</th>}
            </tr>
          </thead>
          <tbody>
            {method.rows.length === 0 ? (
              <tr><td colSpan={bonus ? 4 : 3} className="px-3 py-4 text-center text-muted-foreground">{method.nothing.length ? "Every position is 0% — pays nobody" : "No positions set — pays nobody"}</td></tr>
            ) : method.rows.map((r) => (
              <tr key={`${r.position}-${r.level}`} className={`border-b border-border/50 last:border-0 ${r.kind === "meeting" ? "bg-violet-500/10" : ""}`}>
                <td className="px-3 py-2 font-medium">{r.position}</td>
                <td className={`px-3 py-2 text-right font-semibold ${r.kind === "meeting" ? "text-violet-600 dark:text-violet-400" : ""}`}>{r.pct}%</td>
                <td className="px-3 py-2 text-muted-foreground">
                  {r.who}
                  {r.note && <span className="mt-0.5 block text-xs text-violet-600 dark:text-violet-400">{r.note}</span>}
                </td>
                {bonus && <td className="whitespace-nowrap px-3 py-2 text-right">{aed((EXAMPLE_AED * r.pct) / 100)}</td>}
              </tr>
            ))}
            {bonus && method.rows.length > 0 && (
              <tr className="bg-muted/40">
                <td className="px-3 py-2 font-semibold" colSpan={3}>Total</td>
                <td className="whitespace-nowrap px-3 py-2 text-right font-semibold">{aed((EXAMPLE_AED * method.total) / 100)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {method.nothing.length > 0 && <div className="border-t border-border px-3 py-1.5 text-xs text-muted-foreground">Nothing for: {method.nothing.join(", ")}</div>}
    </div>
  );
}
