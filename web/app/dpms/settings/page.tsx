"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, FilePlus2, SlidersHorizontal } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api, apiErrorMessage } from "@/lib/axios";
import { cn } from "@/lib/utils";
import { EmptyState, Notice, PageHeader, QueryState } from "@/components/dpms/parts";
import { BandBar, PeriodPreview } from "@/components/dpms/settingsParts";
import { day, get, type Facets } from "@/components/dpms/api";
import { FIELDS, SOURCE_LABEL, STATUS_BADGE, pathOf, showSetting, versionRange, type PolicyVersion, type Resolved, type Source } from "@/components/dpms/settingsApi";

export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <Settings />
    </Suspense>
  );
}

const SOURCE_TONE: Record<Source, string> = {
  COMPANY: "border-primary/50 bg-primary/10 text-primary",
  GROUP: "border-border text-muted-foreground",
  HRMS_COMPANY: "border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-400",
  SYSTEM_DEFAULT: "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400",
};

function Settings() {
  const router = useRouter();
  const params = useSearchParams();
  const scope = params.get("scope") ?? ""; // "" = the Group, else a company's DPMS id
  const facets = useQuery({ queryKey: ["dpms", "facets", "today"], queryFn: () => get<Facets>("/facets") });
  const versions = useQuery({
    queryKey: ["dpms", "settings", "versions", scope],
    queryFn: () => get<{ scope: { id: string; name: string; code: string }; items: PolicyVersion[] }>("/settings/versions", { scope_type: scope ? "COMPANY" : "GROUP", scope: scope || undefined }),
  });
  const resolved = useQuery({
    queryKey: ["dpms", "settings", "resolve", scope],
    queryFn: () => get<Resolved>("/settings/resolve", { entity: scope || undefined }),
  });
  const draft = versions.data?.items.find((v) => v.status === "draft");
  const create = useMutation({
    mutationFn: async () => (await api.post("/dpms/settings/versions", { scope_type: scope ? "COMPANY" : "GROUP", scope: scope || undefined })).data.data as PolicyVersion,
    onSuccess: (v) => {
      toast.success(`Draft ${v.versionId} created`);
      router.push(`/dpms/settings/${v._id}`);
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't create the draft")),
  });

  const r = resolved.data;
  const scopeName = scope ? facets.data?.companies.find((c) => c.id === scope)?.name ?? "Company" : "Group";

  return (
    <div className="space-y-6">
      <PageHeader icon={SlidersHorizontal} title="Settings and grades" description="The one place scores, grades, weightage, missing data and assessment periods are set. Every future scorecard reads its rules from here. Published versions never change: a change is a new version.">
        {draft ? (
          <Button asChild><Link href={`/dpms/settings/${draft._id}`}>Continue draft {draft.versionId}</Link></Button>
        ) : (
          <Button onClick={() => create.mutate()} disabled={create.isPending || !versions.data}>
            <FilePlus2 className="mr-1.5 h-4 w-4" /> New draft for {scopeName}
          </Button>
        )}
      </PageHeader>

      <div className="flex flex-wrap gap-1 rounded-lg border p-1" role="tablist" aria-label="Scope">
        {[{ id: "", name: "Group defaults" }, ...(facets.data?.companies ?? []).map((c) => ({ id: c.id, name: c.name }))].map((s) => (
          <button
            key={s.id || "group"}
            role="tab"
            aria-selected={scope === s.id}
            onClick={() => router.replace(s.id ? `/dpms/settings?scope=${s.id}` : "/dpms/settings")}
            className={cn("rounded-md px-3 py-1.5 text-sm transition-colors", scope === s.id ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground")}
          >
            {s.name}
          </button>
        ))}
      </div>
      <p className="-mt-3 text-xs text-muted-foreground">
        {scope ? "A company's version overrides only the settings it sets; everything else comes from the group's." : "The group's version applies to every company, except where a company overrides a setting."}
        {" "}Department and scorecard-template policies are planned for a later task.
      </p>

      <QueryState query={resolved} what="the settings in force" retry={() => resolved.refetch()} />
      {r?.unconfigured && (
        <Notice icon={AlertTriangle} title="No policy is published yet" tone="warn">
          What&apos;s shown below are the built-in proposed defaults, for preview only. Nothing is official until the group&apos;s first version is published.
        </Notice>
      )}

      {r && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">In force today{scope ? ` for ${r.company?.name}` : " for the group"}</CardTitle>
              <p className="text-sm text-muted-foreground">
                {r.versions.company ? `${r.versions.company} on top of ${r.versions.group}` : r.versions.group ?? "Built-in defaults"}. Each setting says where its value comes from.
                {" "}A scorecard assessed today would cite <span className="font-mono text-foreground">{r.policyKey}</span>.
              </p>
            </CardHeader>
            <CardContent className="space-y-5">
              {FIELDS.map((g) => (
                <div key={g.title}>
                  <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">{g.title}</p>
                  <dl className="divide-y rounded-md border">
                    {g.fields.map((f) => {
                      const src = r.sources[pathOf(f)];
                      return (
                        <div key={pathOf(f)} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                          <dt className="text-muted-foreground">{f.label}</dt>
                          <dd className="flex items-center gap-2">
                            <span className="font-medium">{showSetting(f.key, (r.config[f.section] as Record<string, unknown>)[f.key])}</span>
                            {src && <span className={cn("rounded-full border px-2 py-0.5 text-[11px]", SOURCE_TONE[src.source])}>{SOURCE_LABEL[src.source]}{src.versionId ? ` · ${src.versionId}` : ""}</span>}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </div>
              ))}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Grading policy</p>
                  {r.sources["grading.bands"] && (
                    <span className={cn("rounded-full border px-2 py-0.5 text-[11px]", SOURCE_TONE[r.sources["grading.bands"].source])}>
                      {SOURCE_LABEL[r.sources["grading.bands"].source]}{r.sources["grading.bands"].versionId ? ` · ${r.sources["grading.bands"].versionId}` : ""}
                    </span>
                  )}
                </div>
                <BandBar bands={r.config.grading.bands} min={r.config.scoring.minScore} max={r.config.scoring.maxScore} />
                <table className="mt-3 w-full text-sm">
                  <tbody>
                    {r.config.grading.bands.map((b, i) => (
                      <tr key={b.code} className="border-b last:border-0">
                        <td className="py-1.5 pr-3"><span className="rounded px-1.5 py-0.5 text-xs font-semibold text-white" style={{ background: b.color }}>{b.code}</span></td>
                        <td className="py-1.5 pr-3 font-medium">{b.label}</td>
                        <td className="py-1.5 pr-3 tabular-nums text-muted-foreground">
                          {b.minScore} to {i === 0 ? r.config.scoring.maxScore : `below ${r.config.grading.bands[i - 1].minScore}`}
                        </td>
                        <td className="py-1.5 text-muted-foreground">{b.description}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          <div className="space-y-6">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Version history: {versions.data?.scope.name ?? scopeName}</CardTitle>
              </CardHeader>
              <CardContent>
                <QueryState query={versions} what="the versions" retry={() => versions.refetch()} />
                {versions.data && (versions.data.items.length === 0 ? (
                  <EmptyState title="No versions yet">{scope ? "This company uses the group's policy throughout. Create a draft to override any setting." : "Create the group's first draft from the proposed defaults."}</EmptyState>
                ) : (
                  <ul className="divide-y">
                    {versions.data.items.map((v) => (
                      <li key={v._id}>
                        <Link href={`/dpms/settings/${v._id}`} className="flex items-center gap-3 py-2.5 hover:text-primary">
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-sm">{v.versionId}</span>
                              <Badge variant={STATUS_BADGE[v.status].variant}>{STATUS_BADGE[v.status].label}</Badge>
                              {v.inForce && <Badge variant="outline" className="border-primary/50 text-primary">In force</Badge>}
                            </span>
                            <span className="mt-0.5 block text-sm text-muted-foreground">
                              {v.status === "draft" ? `Started ${day(v.createdAt)}${v.problems.length ? ` · ${v.problems.length} to fix` : " · valid"}` : `${versionRange(v)} · ${v.changeReason}`}
                            </span>
                          </span>
                          <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                ))}
                <p className="mt-3 text-xs text-muted-foreground">A version ends on the day the next one starts. Ended and retired versions stay on record, so past days keep the policy they were assessed under.</p>
              </CardContent>
            </Card>
            <PeriodPreview entity={scope || null} />
          </div>
        </div>
      )}
    </div>
  );
}
