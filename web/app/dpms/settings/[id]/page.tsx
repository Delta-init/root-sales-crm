"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, ArrowDown, ArrowLeft, ArrowUp, FilePlus2, Plus, Save, Send, Trash2, Undo2, X } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, apiErrorMessage } from "@/lib/axios";
import { cn } from "@/lib/utils";
import { Notice, PageHeader, QueryState, selectClass } from "@/components/dpms/parts";
import { AuditList } from "@/components/dpms/AuditList";
import { BandBar, GradePreview } from "@/components/dpms/settingsParts";
import { day, dubaiToday, get, when, type AuditEvent } from "@/components/dpms/api";
import {
  FIELDS, STATUS_BADGE, WEEKDAY, WORD, pathOf, showSetting, versionRange,
  type FieldSpec, type GradeBand, type Options, type PolicyVersion, type Problem, type Resolved,
} from "@/components/dpms/settingsApi";
import { AxiosError } from "axios";

type Loaded = PolicyVersion & { scopeName: string; history: AuditEvent[] };
type AnyConfig = Record<string, Record<string, unknown>> & { grading: { bands: GradeBand[] | null } };

const problemsOf = (e: unknown): Problem[] =>
  e instanceof AxiosError ? ((e.response?.data as { errors?: { problems?: Problem[] } })?.errors?.problems ?? []) : [];

export default function VersionPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["dpms", "settings", "version", id], queryFn: () => get<Loaded>(`/settings/versions/${id}`) });
  const options = useQuery({ queryKey: ["dpms", "settings", "options"], queryFn: () => get<Options>("/settings/options") });
  const group = useQuery({ queryKey: ["dpms", "settings", "resolve", ""], queryFn: () => get<Resolved>("/settings/resolve") });
  const v = q.data;
  const isCompany = v?.scopeType === "COMPANY";
  const editable = v?.status === "draft";

  const [config, setConfig] = useState<AnyConfig | null>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [from, setFrom] = useState(dubaiToday());
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (v) {
      setConfig(JSON.parse(JSON.stringify(v.config)));
      setProblems(v.problems);
    }
  }, [v]);
  const dirty = useMemo(() => !!v && !!config && JSON.stringify(config) !== JSON.stringify(v.config), [v, config]);

  const refresh = () => qc.invalidateQueries({ queryKey: ["dpms", "settings"] });
  const save = useMutation({
    mutationFn: async () => (await api.put(`/dpms/settings/versions/${id}`, { config, expected_revision: v!.revision })).data.data as Loaded,
    onSuccess: (saved) => {
      toast.success(saved.problems.length ? `Saved, with ${saved.problems.length} to fix before publishing` : "Draft saved");
      refresh();
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't save the draft")),
  });
  const publish = useMutation({
    mutationFn: async () => (await api.post(`/dpms/settings/versions/${id}/publish`, { effective_from: from, effective_to: to || undefined, reason, expected_revision: v!.revision })).data.data,
    onSuccess: () => {
      toast.success(`${v!.versionId} published`);
      setPublishing(false);
      refresh();
    },
    onError: (e) => {
      const p = problemsOf(e);
      if (p.length) setProblems(p);
      toast.error(apiErrorMessage(e, "Couldn't publish"));
    },
  });
  const discard = useMutation({
    mutationFn: async () => (await api.delete(`/dpms/settings/versions/${id}`)).data,
    onSuccess: () => {
      toast.success("Draft discarded");
      refresh();
      router.push(isCompany ? `/dpms/settings?scope=${v!.scope}` : "/dpms/settings");
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't discard the draft")),
  });
  const retire = useMutation({
    mutationFn: async (why: string) => (await api.post(`/dpms/settings/versions/${id}/retire`, { reason: why })).data,
    onSuccess: () => {
      toast.success(`${v!.versionId} retired`);
      refresh();
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't retire it")),
  });
  const copy = useMutation({
    mutationFn: async () => (await api.post("/dpms/settings/versions", { scope_type: v!.scopeType, scope: isCompany ? v!.scope : undefined, from: v!.versionId })).data.data as PolicyVersion,
    onSuccess: (d) => router.push(`/dpms/settings/${d._id}`),
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't create the draft")),
  });

  const set = (f: FieldSpec, value: unknown) =>
    setConfig((c) => (c ? { ...c, [f.section]: { ...c[f.section], [f.key]: value } } : c));
  const bands = config?.grading.bands ?? null;
  const setBands = (b: GradeBand[] | null) => setConfig((c) => (c ? { ...c, grading: { bands: b } } : c));
  const groupBands = group.data?.config.grading.bands ?? [];
  const effectiveMax = Number((config?.scoring.maxScore as number | null) ?? group.data?.config.scoring.maxScore ?? 100);
  const effectiveMin = Number((config?.scoring.minScore as number | null) ?? group.data?.config.scoring.minScore ?? 0);
  const fieldProblems = (path: string) => problems.filter((p) => p.field === path);

  const input = (f: FieldSpec) => {
    const value = config?.[f.section]?.[f.key];
    const inherited = isCompany && value === null;
    const disabled = !editable || inherited;
    const groupValue = group.data ? (group.data.config[f.section] as Record<string, unknown>)[f.key] : undefined;
    const common = "h-9 w-full";
    let control;
    if (f.kind === "boolean") {
      control = (
        <select className={cn(selectClass, "w-full")} disabled={disabled} value={value === true ? "yes" : value === false ? "no" : ""} onChange={(e) => set(f, e.target.value === "yes")}>
          {inherited && <option value="">—</option>}
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      );
    } else if (f.kind === "select") {
      const list = f.key === "weekStartsOn" ? ["1", "2", "3", "4", "5", "6", "7"] : ((options.data?.[f.options!] as string[] | undefined) ?? []);
      control = (
        <select className={cn(selectClass, "w-full")} disabled={disabled} value={value === null || value === undefined ? "" : String(value)}
          onChange={(e) => set(f, f.key === "weekStartsOn" ? Number(e.target.value) : e.target.value)}>
          {inherited && <option value="">—</option>}
          {list.map((o) => <option key={o} value={o}>{f.key === "weekStartsOn" ? WEEKDAY[Number(o)] : WORD[o] ?? o}</option>)}
        </select>
      );
    } else {
      control = (
        <Input className={common} disabled={disabled} value={value === null || value === undefined ? "" : String(value)}
          placeholder={f.nullable ? "Each company's own, from HRMS" : f.kind === "monthday" ? "MM-DD" : ""}
          inputMode={f.kind === "number" || f.kind === "integer" ? "decimal" : undefined}
          onChange={(e) => {
            const raw = e.target.value;
            if (f.nullable && raw.trim() === "") return set(f, null);
            set(f, f.kind === "number" || f.kind === "integer" ? (raw.trim() === "" ? "" : Number(raw)) : raw);
          }} />
      );
    }
    return (
      <div key={pathOf(f)} className="grid gap-1 sm:grid-cols-[13rem_minmax(0,1fr)] sm:items-start sm:gap-3">
        <div className="pt-2 text-sm">
          <p className="font-medium">{f.label}</p>
          {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
        </div>
        <div>
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">{control}</div>
            {isCompany && editable && (
              <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                <input type="checkbox" checked={inherited} onChange={(e) => set(f, e.target.checked ? null : groupValue ?? null)} />
                Inherit
              </label>
            )}
          </div>
          {isCompany && inherited && (
            <p className="mt-1 text-xs text-muted-foreground">
              {/* The group sets no time zone or currency: each company then has its own, from its HRMS record. */}
              {f.nullable && group.data?.sources[pathOf(f)]?.source !== "GROUP"
                ? "From the group: the company's own, from its HRMS record"
                : `From the group: ${showSetting(f.key, groupValue)}`}
            </p>
          )}
          {fieldProblems(pathOf(f)).map((p) => <p key={p.message} className="mt-1 text-xs text-destructive">{p.message}</p>)}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <Link href={isCompany ? `/dpms/settings?scope=${v?.scope}` : "/dpms/settings"} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Settings and grades
      </Link>
      <QueryState query={q} what="this version" retry={() => q.refetch()} />
      {v && config && (
        <>
          <PageHeader icon={Send} title={`${v.versionId} · ${v.scopeName}`}
            description={editable
              ? `Draft, ${isCompany ? "overriding the group's policy where a setting isn't inherited" : "for every company"}. Nothing applies until it is published.`
              : `${STATUS_BADGE[v.status].label}: ${versionRange(v)} (${v.timeZone}). Published versions can't be changed.`}>
            <Badge variant={STATUS_BADGE[v.status].variant}>{STATUS_BADGE[v.status].label}</Badge>
            {v.inForce && <Badge variant="outline" className="border-primary/50 text-primary">In force</Badge>}
          </PageHeader>

          {!editable && (
            <Card>
              <CardContent className="grid gap-3 py-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
                <div><p className="text-xs text-muted-foreground">Version ID</p><p className="font-mono">{v.versionId}</p></div>
                <div><p className="text-xs text-muted-foreground">Created</p><p>{when(v.createdAt)} · {v.createdByEmail || "—"}</p></div>
                <div><p className="text-xs text-muted-foreground">Published</p><p>{when(v.publishedAt)} · {v.publishedByEmail || "—"}</p></div>
                <div><p className="text-xs text-muted-foreground">Change reason</p><p>{v.changeReason || "—"}</p></div>
                {v.status === "retired" && <div className="sm:col-span-2"><p className="text-xs text-muted-foreground">Retired</p><p>{when(v.retiredAt)} · {v.retiredByEmail} · {v.retireReason}</p></div>}
                {v.basedOn && <div><p className="text-xs text-muted-foreground">Based on</p><p className="font-mono">{v.basedOn}</p></div>}
              </CardContent>
            </Card>
          )}

          {editable && problems.length > 0 && (
            <Notice icon={AlertTriangle} title={`${problems.length} ${problems.length === 1 ? "thing" : "things"} to fix before publishing`} tone="warn">
              <ul className="list-disc pl-4">{problems.map((p) => <li key={p.field + p.message}>{p.message}</li>)}</ul>
            </Notice>
          )}

          {editable && (
            <div className="sticky top-14 z-20 flex flex-wrap items-center gap-2 rounded-lg border bg-background/95 p-2 backdrop-blur md:top-2">
              <Button size="sm" onClick={() => save.mutate()} disabled={!dirty || save.isPending}><Save className="mr-1.5 h-3.5 w-3.5" /> Save draft</Button>
              <Button size="sm" variant="outline" onClick={() => setConfig(JSON.parse(JSON.stringify(v.config)))} disabled={!dirty}><Undo2 className="mr-1.5 h-3.5 w-3.5" /> Undo changes</Button>
              <Button size="sm" variant="outline" onClick={() => setPublishing(true)} disabled={dirty || problems.length > 0}><Send className="mr-1.5 h-3.5 w-3.5" /> Publish…</Button>
              <Button size="sm" variant="ghost" className="ml-auto text-destructive" onClick={() => window.confirm(`Discard draft ${v.versionId}? It has never applied to anything.`) && discard.mutate()}>
                <Trash2 className="mr-1.5 h-3.5 w-3.5" /> Discard
              </Button>
              <span className="w-full text-xs text-muted-foreground">
                {dirty ? "Unsaved changes. Save to have the server check them." : problems.length ? "Saved. Fix what's listed above, then publish." : "Saved and valid: ready to publish."}
              </span>
            </div>
          )}

          {publishing && (
            <Card className="border-primary/50">
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-base">Publish {v.versionId}</CardTitle>
                <Button variant="ghost" size="sm" onClick={() => setPublishing(false)} aria-label="Close"><X className="h-4 w-4" /></Button>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <p className="text-muted-foreground">
                  It applies from the start of the day you pick, in {isCompany ? "the company's" : "the group's"} time zone. The version in force now ends that day and stays on record.
                  Once {v.scopeType === "GROUP" ? "the group has" : "a company has"} a version, a new one can&apos;t start in the past or before a later one.
                </p>
                <div className="flex flex-wrap gap-3">
                  <label className="text-muted-foreground">Effective from<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={cn(selectClass, "mt-1 block")} /></label>
                  {isCompany && <label className="text-muted-foreground">Ends (optional)<input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={cn(selectClass, "mt-1 block")} /></label>}
                </div>
                <label className="block text-muted-foreground">Reason for the change
                  <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className="mt-1 block w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground" placeholder="Approved by the HR committee on 15 Dec" />
                </label>
                <Button onClick={() => publish.mutate()} disabled={publish.isPending || reason.trim().length < 5 || !from}>Publish</Button>
              </CardContent>
            </Card>
          )}

          {v.status === "published" && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => copy.mutate()} disabled={copy.isPending}><FilePlus2 className="mr-1.5 h-3.5 w-3.5" /> New draft from this version</Button>
              <Button size="sm" variant="ghost" className="text-destructive" onClick={() => {
                const why = window.prompt(`Why retire ${v.versionId}? (at least 5 characters)`);
                if (why) retire.mutate(why);
              }}>Retire…</Button>
            </div>
          )}

          <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <div className="space-y-6">
              {FIELDS.map((g) => (
                <Card key={g.title}>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base">{g.title}</CardTitle>
                    <p className="text-sm text-muted-foreground">{g.description}</p>
                  </CardHeader>
                  <CardContent className="space-y-3">{g.fields.map(input)}</CardContent>
                </Card>
              ))}

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">Grading policy</CardTitle>
                  <p className="text-sm text-muted-foreground">Highest grade first. Each grade runs from its starting score up to the next grade&apos;s; the top one includes the maximum. Bands must cover every score with no gap or overlap.</p>
                </CardHeader>
                <CardContent className="space-y-3">
                  {isCompany && editable && (
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={bands === null} onChange={(e) => setBands(e.target.checked ? null : JSON.parse(JSON.stringify(groupBands)))} />
                      Use the group&apos;s grades
                    </label>
                  )}
                  {(bands ?? groupBands).length > 0 && <BandBar bands={bands ?? groupBands} min={effectiveMin} max={effectiveMax} />}
                  {bands === null ? (
                    <p className="text-sm text-muted-foreground">Inherited from the group: {groupBands.map((b) => `${b.code} ${b.minScore}+`).join(" · ")}</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b text-left text-xs text-muted-foreground">
                            <th className="py-1.5 pr-2 font-normal">Grade</th>
                            <th className="py-1.5 pr-2 font-normal">Name</th>
                            <th className="py-1.5 pr-2 font-normal">From score</th>
                            <th className="py-1.5 pr-2 font-normal">Colour</th>
                            <th className="py-1.5 pr-2 font-normal">Description</th>
                            {editable && <th />}
                          </tr>
                        </thead>
                        <tbody>
                          {bands.map((b, i) => {
                            const upd = (patch: Partial<GradeBand>) => setBands(bands.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                            return (
                              <tr key={i} className="border-b align-top last:border-0">
                                <td className="py-1.5 pr-2"><Input className="h-8 w-16" disabled={!editable} value={b.code} onChange={(e) => upd({ code: e.target.value })} aria-label="Grade code" /></td>
                                <td className="py-1.5 pr-2"><Input className="h-8 min-w-[8rem]" disabled={!editable} value={b.label} onChange={(e) => upd({ label: e.target.value })} aria-label="Grade name" /></td>
                                <td className="py-1.5 pr-2"><Input className="h-8 w-20" disabled={!editable} inputMode="decimal" value={String(b.minScore)} onChange={(e) => upd({ minScore: e.target.value === "" ? ("" as unknown as number) : Number(e.target.value) })} aria-label="From score" /></td>
                                <td className="py-1.5 pr-2">
                                  <div className="flex items-center gap-1">
                                    <input type="color" disabled={!editable} value={/^#[0-9a-f]{6}$/i.test(b.color) ? b.color : "#000000"} onChange={(e) => upd({ color: e.target.value.toUpperCase() })} className="h-8 w-8 rounded border" aria-label="Colour" />
                                    <Input className="h-8 w-24 font-mono text-xs" disabled={!editable} value={b.color} onChange={(e) => upd({ color: e.target.value })} aria-label="Colour code" />
                                  </div>
                                </td>
                                <td className="py-1.5 pr-2"><Input className="h-8 min-w-[10rem]" disabled={!editable} value={b.description} onChange={(e) => upd({ description: e.target.value })} aria-label="Description" /></td>
                                {editable && (
                                  <td className="whitespace-nowrap py-1.5">
                                    <Button variant="ghost" size="sm" className="h-8 px-1.5" disabled={i === 0} aria-label="Move up" onClick={() => { const n = [...bands]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; setBands(n); }}><ArrowUp className="h-3.5 w-3.5" /></Button>
                                    <Button variant="ghost" size="sm" className="h-8 px-1.5" disabled={i === bands.length - 1} aria-label="Move down" onClick={() => { const n = [...bands]; [n[i + 1], n[i]] = [n[i], n[i + 1]]; setBands(n); }}><ArrowDown className="h-3.5 w-3.5" /></Button>
                                    <Button variant="ghost" size="sm" className="h-8 px-1.5 text-destructive" aria-label="Remove grade" onClick={() => setBands(bands.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                      {editable && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          <Button variant="outline" size="sm" onClick={() => setBands([...bands, { code: "", label: "", description: "", color: "#64748B", minScore: effectiveMin }])}><Plus className="mr-1 h-3.5 w-3.5" /> Add grade</Button>
                          {options.data && <Button variant="ghost" size="sm" onClick={() => setBands(JSON.parse(JSON.stringify(options.data!.defaults.grading.bands)))}>Reset to the proposed defaults</Button>}
                        </div>
                      )}
                    </div>
                  )}
                  {fieldProblems("grading.bands").map((p) => <p key={p.message} className="text-xs text-destructive">{p.message}</p>)}
                </CardContent>
              </Card>
            </div>

            <div className="space-y-6">
              <GradePreview versionId={v._id} disabled={dirty ? "Save the draft first: the preview uses what is saved." : problems.length ? "Fix the problems first." : null} />
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">History of this version</CardTitle></CardHeader>
                <CardContent>
                  {v.history.length ? <AuditList items={v.history} compact /> : <p className="text-sm text-muted-foreground">Nothing yet.</p>}
                  <Link href="/dpms/audit?entity_type=settings_version" className="mt-2 inline-block text-xs text-primary hover:underline">All settings changes in the audit history</Link>
                </CardContent>
              </Card>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

