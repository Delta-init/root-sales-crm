"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Copy, Loader2, PlugZap, UserCog, Users2, X, XCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api, API_URL } from "@/lib/axios";
import { cn } from "@/lib/utils";
import { pocketError, pocketWhen, type PocketPerson, type PocketStatus, type PocketTest } from "@/lib/pocket";
import type { Organization } from "@/lib/types";

/*
 * The Pocket recordings page's Connection tab (2026-12-07): whether Pocket is set up on Root's server, the address to
 * paste into Pocket for its webhook, how the webhook and the poll are doing, a test of the key, and everybody
 * recordings came from — with "Say who this is" for a Pocket user Root can't find by address. Root admins only.
 */

const selectClass = "h-9 rounded-md border border-input bg-background px-2 text-sm";
/** Root's API server, without /api/v1: where Pocket sends its webhook. */
const API_ORIGIN = API_URL.replace(/\/api\/v1\/?$/, "");

export function PocketConnection() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["pocket-status"], queryFn: async () => (await api.get("/pocket/status")).data.data as PocketStatus, retry: false });
  const people = useQuery({ queryKey: ["pocket-people"], queryFn: async () => (await api.get("/pocket/people")).data.data.people as PocketPerson[], retry: false });
  const [test, setTest] = useState<PocketTest | null>(null);
  const [testing, setTesting] = useState(false);
  const [mapping, setMapping] = useState<PocketPerson | null>(null);

  const runTest = async () => {
    setTesting(true);
    try {
      const r = (await api.post("/pocket/status/test")).data.data as PocketTest;
      setTest(r);
      qc.invalidateQueries({ queryKey: ["pocket-status"] });
    } catch (e) { toast.error(pocketError(e)); } finally { setTesting(false); }
  };
  const unmap = async (email: string) => {
    try {
      await api.delete("/pocket/people", { params: { email } });
      toast.success("Mapping removed — found by address again");
      qc.invalidateQueries({ queryKey: ["pocket-people"] });
      qc.invalidateQueries({ queryKey: ["pocket-list"] });
    } catch (e) { toast.error(pocketError(e)); }
  };

  if (status.isPending) return <div className="grid gap-4 md:grid-cols-2"><Skeleton className="h-64" /><Skeleton className="h-64" /></div>;
  if (status.isError || !status.data) return <p className="text-sm text-amber-400">{pocketError(status.error)}</p>;
  const s = status.data;
  const webhook = `${API_ORIGIN}${s.webhookPath}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(webhook); toast.success("Webhook address copied"); } catch { toast.error("Could not copy — select it instead"); }
  };

  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><PlugZap className="h-4 w-4 text-primary" /> Set-up on Root&apos;s server</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <Check ok={s.configured.key} label="Pocket key" hint={s.configured.key ? "POCKET_API_KEY is set" : "Set POCKET_API_KEY to the key made in Pocket"} />
            <Check ok={s.configured.webhookSecret} label="Webhook secret" hint={s.configured.webhookSecret ? "POCKET_WEBHOOK_SECRET is set" : "Set POCKET_WEBHOOK_SECRET to the secret Pocket shows when the webhook is made"} />
            <div>
              <p className="text-xs text-muted-foreground">Webhook address — paste into Pocket</p>
              <div className="mt-1 flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{webhook}</code>
                <Button size="sm" variant="outline" className="h-7" onClick={copy}><Copy className="h-3.5 w-3.5" /> Copy</Button>
              </div>
            </div>
            <Row label="Pocket's API" value={s.apiHost || "—"} />
            <Row label="Recordings taken from" value={s.syncFrom ? `${pocketWhen(s.syncFrom)} (Dubai)` : "The first time Pocket is switched on"}
              hint={s.syncFromSetting ? "POCKET_SYNC_FROM" : "fixed when first switched on — set POCKET_SYNC_FROM to choose"} />
            <Row label="Asks Pocket" value={s.worker ? `every ${s.pollMinutes} minutes` : "not on this server (POCKET_WORKER=false)"} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-base">How it is doing</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <Row label="Last asked Pocket" value={s.lastPoll.at ? pocketWhen(s.lastPoll.at) : "Not yet"}
              hint={s.lastPoll.at ? (s.lastPoll.ok ? `fine — looked at ${s.lastPoll.seen}, fetched ${s.lastPoll.fetched}` : s.lastPoll.error) : undefined}
              bad={!!s.lastPoll.at && !s.lastPoll.ok} />
            <Row label="Last webhook delivery" value={s.lastWebhook.at ? pocketWhen(s.lastWebhook.at) : "None yet"} hint={s.lastWebhook.event || undefined} />
            <Row label="Last test" value={s.lastTest.at ? pocketWhen(s.lastTest.at) : "Not yet"} hint={s.lastTest.at ? s.lastTest.message : undefined} bad={!!s.lastTest.at && !s.lastTest.ok} />
            <Row label="Pocket's rate limit" value={s.rate && s.rate.remaining !== null ? `${s.rate.remaining}${s.rate.limit !== null ? ` of ${s.rate.limit}` : ""} left` : "—"} />
            <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-4">
              {([["Kept", s.counts.stored, ""], ["Without a client", s.counts.unmatched, "text-amber-500"], ["Couldn't fetch", s.counts.failed, s.counts.failed ? "text-rose-500" : ""], ["Taken out", s.counts.ignored, "text-muted-foreground"]] as const).map(([l, v, tone]) => (
                <div key={l} className="rounded-md border border-border/60 px-3 py-2">
                  <p className="text-[11px] text-muted-foreground">{l}</p>
                  <p className={cn("text-lg font-semibold tabular-nums", tone)}>{v.toLocaleString("en-US")}</p>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-border/40 pt-3">
              <Button size="sm" variant="outline" onClick={runTest} disabled={testing || !s.configured.key}>
                {testing && <Loader2 className="animate-spin" />} Test the connection
              </Button>
              {test && <span className={cn("text-xs", test.ok ? "text-emerald-500" : "text-amber-400")}>{test.message}</span>}
            </div>
            {test?.ok && test.people.length > 0 && (
              <div className="rounded-md border border-border/60 p-2 text-xs">
                <p className="mb-1 text-muted-foreground">The key reads recordings by:</p>
                <ul className="space-y-0.5">{test.people.map((p) => <li key={p.email || p.name}>{p.name}{p.email && p.email !== p.name ? ` · ${p.email}` : ""} — {p.recordings}</li>)}</ul>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base"><Users2 className="h-4 w-4" /> Who the recordings came from{people.data ? ` · ${people.data.length}` : ""}</CardTitle>
          <p className="text-xs text-muted-foreground">Found by the address Pocket gives — a sales CRM user, a CS Portal account or a Root admin. Somebody Root can&apos;t find can be said by hand.</p>
        </CardHeader>
        <CardContent>
          {people.isPending ? <Skeleton className="h-24 w-full" />
            : people.isError ? <p className="text-sm text-amber-400">{pocketError(people.error)}</p>
            : !people.data?.length ? <p className="py-6 text-center text-sm text-muted-foreground">No recordings yet.</p>
            : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border/40 text-left text-xs text-muted-foreground">
                      <th className="pb-2 pr-3 font-medium">In Pocket</th>
                      <th className="pb-2 pr-3 font-medium">Root takes them as</th>
                      <th className="pb-2 pr-3 text-right font-medium">Recordings</th>
                      <th className="pb-2 pr-3 text-right font-medium">Last 7 days</th>
                      <th className="pb-2 pr-3 font-medium">Last</th>
                      <th className="pb-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {people.data.map((p) => (
                      <tr key={p.email || "none"} className="border-b border-border/20 align-top last:border-0">
                        <td className="py-2 pr-3"><div>{p.pocketName || p.email || "No address"}</div>{p.pocketName && <div className="text-xs text-muted-foreground">{p.email}</div>}</td>
                        <td className="py-2 pr-3">
                          {p.portal ? (
                            <>
                              <div className="flex flex-wrap items-center gap-1.5">{p.name}{p.mapped && <Badge variant="secondary" className="py-0 text-[11px]">by hand</Badge>}</div>
                              <div className="text-xs text-muted-foreground">{[p.portalName, p.role].filter(Boolean).join(" · ")}</div>
                            </>
                          ) : <span className="text-amber-500">Nobody Root knows</span>}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">{p.total}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{p.week || <span className="text-muted-foreground/60">—</span>}</td>
                        <td className="whitespace-nowrap py-2 pr-3 text-xs">{p.last ? pocketWhen(p.last, false) : "—"}</td>
                        <td className="whitespace-nowrap py-2 text-right">
                          {p.email && (
                            <span className="flex justify-end gap-1">
                              <Button size="sm" variant="outline" className="h-7" onClick={() => setMapping(p)}><UserCog className="h-3.5 w-3.5" /> {p.mapped ? "Change" : "Say who this is"}</Button>
                              {p.mapped && <Button size="sm" variant="ghost" className="h-7" onClick={() => unmap(p.email)}>Remove mapping</Button>}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          {mapping && <MapForm person={mapping} onDone={() => setMapping(null)} />}
        </CardContent>
      </Card>
    </div>
  );
}

/** Say who a Pocket user is: a portal (or Root), their id there if known, their name and role. */
function MapForm({ person, onDone }: { person: PocketPerson; onDone: () => void }) {
  const qc = useQueryClient();
  const orgs = useQuery({ queryKey: ["orgs"], queryFn: async () => (await api.get("/orgs")).data.data as Organization[] });
  const [portal, setPortal] = useState(person.mapped ? person.portal : "");
  const [userId, setUserId] = useState(person.mapped ? person.userId : "");
  const [name, setName] = useState(person.mapped ? person.name : person.pocketName);
  const [role, setRole] = useState(person.mapped ? person.role : "");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const r = (await api.put("/pocket/people", { email: person.email, portal, userId: userId.trim(), name: name.trim(), role: role.trim() })).data.data as { recordings: number };
      toast.success(`Saved — ${r.recordings} recording${r.recordings === 1 ? "" : "s"} taken as theirs`);
      qc.invalidateQueries({ queryKey: ["pocket-people"] });
      qc.invalidateQueries({ queryKey: ["pocket-list"] });
      onDone();
    } catch (e) { toast.error(pocketError(e)); } finally { setSaving(false); }
  };
  return (
    <form className="mt-4 space-y-3 rounded-md border border-primary/40 bg-primary/5 p-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">Who is {person.email} in Pocket?</p>
        <Button type="button" size="icon" variant="ghost" className="h-7 w-7" onClick={onDone} aria-label="Cancel"><X className="h-4 w-4" /></Button>
      </div>
      <div className="grid gap-2 sm:grid-cols-4">
        <select className={selectClass} value={portal} onChange={(e) => setPortal(e.target.value)} aria-label="Portal" required>
          <option value="" disabled>Where they work</option>
          <option value="root">Root</option>
          {(orgs.data ?? []).map((o) => <option key={o.code} value={o.code}>{o.name}</option>)}
        </select>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Their name" maxLength={120} required />
        <Input value={role} onChange={(e) => setRole(e.target.value)} placeholder="Role (optional)" maxLength={80} />
        <Input value={userId} onChange={(e) => setUserId(e.target.value)} placeholder="Their id there (optional)" maxLength={64} />
      </div>
      <p className="text-xs text-muted-foreground">Their recordings are taken as this person&apos;s, and matched again to their calls — with their id in a sales CRM, or CS Portal, the calls can be found.</p>
      <Button size="sm" type="submit" disabled={saving || !portal || !name.trim()}>{saving && <Loader2 className="animate-spin" />} Save</Button>
    </form>
  );
}

function Check({ ok, label, hint }: { ok: boolean; label: string; hint: string }) {
  return (
    <div className="flex items-start gap-2">
      {ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />}
      <div><p className="font-medium">{label}</p><p className="text-xs text-muted-foreground">{hint}</p></div>
    </div>
  );
}

function Row({ label, value, hint, bad }: { label: string; value: string; hint?: string; bad?: boolean }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-right">
        <span className={cn("font-medium", bad && "text-rose-500")}>{value}</span>
        {hint && <span className={cn("block text-xs", bad ? "text-rose-400" : "text-muted-foreground")}>{hint}</span>}
      </span>
    </div>
  );
}
