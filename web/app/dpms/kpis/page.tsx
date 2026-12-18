"use client";

import { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { FlaskConical, Plus, Target } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { EmptyState, Notice, PageHeader, QueryState, Stat, selectClass } from "@/components/dpms/parts";
import { get, type Me } from "@/components/dpms/api";
import { post, useWrite } from "@/components/dpms/dataParts";
import { KPI_STATUS, METHOD_LABEL, type KpiListItem } from "@/components/dpms/kpiApi";

export default function KpisPage() {
  return <Suspense fallback={null}><Kpis /></Suspense>;
}

function Kpis() {
  const router = useRouter();
  const params = useSearchParams();
  const tab = params.get("tab") ?? "overview";
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  const perms = new Set(me.data?.permissions ?? []);
  const list = useQuery({ queryKey: ["dpms", "data", "kpis"], queryFn: () => get<KpiListItem[]>("/kpis") });
  const seed = useWrite(() => post("/kpis/demonstrations"), "Demonstration drafts created");
  return (
    <div className="space-y-6">
      <PageHeader icon={Target} title="KPIs" description="Define, test, review and publish KPI definitions: what each measures, its formula over the centralized metrics, its target and how it scores. No code, no department portal changes.">
        <Badge variant="outline">Task 05 · definitions only</Badge>
        {perms.has("kpi.create") && <Button size="sm" onClick={() => router.push("/dpms/kpis/new")}><Plus className="mr-1 h-4 w-4" /> Create a KPI</Button>}
      </PageHeader>
      <Notice icon={FlaskConical} title="Definitions only: nothing is assessed here" tone="warn">
        KPIs are defined, tested in the simulator, reviewed by someone else and published with a management approval reference. Assigning KPIs to people, scorecards and official assessments come in later tasks. The demonstration KPIs are drafts that can never be published.
      </Notice>
      <div className="flex gap-1 rounded-lg border p-1" role="tablist">
        {[["overview", "KPI overview"], ["library", "KPI library"]].map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => router.replace(`/dpms/kpis?tab=${k}`)} className={cn("rounded-md px-3 py-1.5 text-sm", tab === k ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted")}>{l}</button>)}
      </div>
      <QueryState query={list} what="the KPIs" retry={() => list.refetch()} />
      {list.data && tab === "overview" && <Overview items={list.data} canSeed={perms.has("kpi.create")} seed={() => seed.mutate(undefined)} />}
      {list.data && tab === "library" && <Library items={list.data} />}
    </div>
  );
}

function Overview({ items, canSeed, seed }: { items: KpiListItem[]; canSeed: boolean; seed: () => void }) {
  const by = (f: (k: KpiListItem) => string) => items.reduce<Record<string, number>>((m, k) => ({ ...m, [f(k)]: (m[f(k)] ?? 0) + 1 }), {});
  const status = by((k) => (k.live ? "published" : k.open?.status ?? k.current.status));
  const cats = by((k) => k.current.category || "Uncategorised");
  const demos = items.filter((k) => k.current.demonstration?.is);
  const blocked = demos.filter((k) => k.current.demonstration?.support === "BLOCKED");
  const invalid = items.filter((k) => k.open && (k.open.problems?.length ?? 0) > 0);
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="KPIs" value={items.length} />
        <Stat label="Published" value={status.published ?? 0} />
        <Stat label="Drafts" value={status.draft ?? 0} hint={`${invalid.length} with problems to fix`} tone={invalid.length ? "warn" : undefined} />
        <Stat label="In review or approved" value={(status.in_review ?? 0) + (status.approved ?? 0)} />
        <Stat label="Demonstrations" value={demos.length} hint="Never publishable" />
        <Stat label="Blocked demonstrations" value={blocked.length} hint="No verified metric yet" tone={blocked.length ? "warn" : undefined} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">By category</CardTitle></CardHeader><CardContent className="space-y-1 text-sm">{Object.entries(cats).sort().map(([c, n]) => <div key={c} className="flex justify-between"><span>{c}</span><span className="tabular-nums">{n}</span></div>)}{!items.length && <p className="text-muted-foreground">No KPI yet.</p>}</CardContent></Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-base">Demonstration KPIs</CardTitle></CardHeader><CardContent className="space-y-2 text-sm">
          <p className="text-muted-foreground">Examples of the generic engine for each department, not approved policies. Fixture-only ones use metrics from Task 04B fixtures; blocked ones name the verified metric they still need, and no data is invented for them.</p>
          {!demos.length && canSeed && <Button size="sm" variant="outline" onClick={seed}>Load the demonstration drafts</Button>}
          {demos.map((k) => <div key={k.code} className="flex flex-wrap items-center gap-2 border-b py-1 last:border-0"><Link href={`/dpms/kpis/${k.current._id}`} className="font-medium hover:underline">{k.current.name}</Link><span className="text-xs text-muted-foreground">{k.current.demonstration?.department}</span><Badge variant={k.current.demonstration?.support === "BLOCKED" ? "warning" : "outline"} className="ml-auto">{k.current.demonstration?.support === "BLOCKED" ? "Blocked" : "Fixture only"}</Badge></div>)}
        </CardContent></Card>
      </div>
    </div>
  );
}

function Library({ items }: { items: KpiListItem[] }) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [st, setSt] = useState("");
  const cats = useMemo(() => Array.from(new Set(items.map((k) => k.current.category).filter(Boolean))).sort(), [items]);
  const rows = items.filter((k) => (!q || `${k.code} ${k.current.name}`.toLowerCase().includes(q.toLowerCase())) && (!cat || k.current.category === cat) && (!st || (k.live ? "published" : k.current.status) === st));
  return (
    <Card>
      <CardContent className="space-y-3 pt-4">
        <div className="flex flex-wrap gap-2"><Input className="w-64" placeholder="Search code or name" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className={selectClass} value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category"><option value="">Every category</option>{cats.map((c) => <option key={c}>{c}</option>)}</select>
          <select className={selectClass} value={st} onChange={(e) => setSt(e.target.value)} aria-label="Status"><option value="">Every status</option>{Object.entries(KPI_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></div>
        {!rows.length ? <EmptyState title="No KPI matches">Create one, or load the demonstration drafts from the overview.</EmptyState> : (
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3 font-normal">KPI</th><th className="py-2 pr-3 font-normal">Formula</th><th className="py-2 pr-3 font-normal">Scoring</th><th className="py-2 pr-3 font-normal">Levels</th><th className="py-2 pr-3 font-normal">Status</th></tr></thead>
            <tbody>{rows.map((k) => { const v = k.open ?? k.live ?? k.current; return (
              <tr key={k.code} className="border-b align-top last:border-0">
                <td className="py-2 pr-3"><Link className="font-medium hover:underline" href={`/dpms/kpis/${v._id}`}>{v.name}</Link><div className="font-mono text-xs text-muted-foreground">{k.code} · {k.versions} version(s) · {v.category}</div></td>
                <td className="max-w-md py-2 pr-3 font-mono text-xs">{v.formulaText}</td>
                <td className="py-2 pr-3 text-xs">{METHOD_LABEL[v.scoring?.method]?.label ?? "—"} · {v.scoring?.maxPoints} pts<div className="text-muted-foreground">{v.direction.toLowerCase()} is better</div></td>
                <td className="py-2 pr-3 text-xs">{v.levels.join(", ").toLowerCase()}</td>
                <td className="py-2 pr-3"><div className="flex flex-wrap gap-1">{k.live && <Badge variant="success">{k.live.versionId} in force</Badge>}{k.open && <Badge variant={KPI_STATUS[k.open.status].variant}>{k.open.versionId} {KPI_STATUS[k.open.status].label.toLowerCase()}</Badge>}{!k.live && !k.open && <Badge variant="secondary">{KPI_STATUS[k.current.status].label}</Badge>}{v.demonstration?.is && <Badge variant="outline">demonstration</Badge>}{(k.open?.problems?.length ?? 0) > 0 && <Badge variant="warning">{k.open!.problems.length} problem(s)</Badge>}</div></td>
              </tr>); })}</tbody>
          </table></div>
        )}
      </CardContent>
    </Card>
  );
}
