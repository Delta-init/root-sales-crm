"use client";

import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { toast } from "sonner";
import {
  AlertTriangle, ChevronLeft, ChevronRight, Clock, Loader2, Mic, RefreshCw, Search, UserCheck, UserX, Wifi,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/axios";
import { cn } from "@/lib/utils";
import { CALL_PERIODS, periodDays, talkTime, type CallPeriod } from "@/lib/calls";
import {
  POCKET_CLIENT_FILTERS, POCKET_PORTALS, isForbidden, isOldServer, pocketError,
  type PocketList, type PocketPerson, type PocketStatus,
} from "@/lib/pocket";
import { RecordingDialog } from "@/components/pocket/RecordingDialog";
import { RecordingLine } from "@/components/pocket/RecordingLine";
import { PocketConnection } from "@/components/pocket/PocketConnection";

/**
 * Pocket recordings (the user, 2026-12-07: "only in root"): every call and meeting recorded on Pocket, kept by Root
 * with its transcript, summary and action items, who made it and who it was with. Two tabs — the recordings, and how
 * the link with Pocket is doing (with who each Pocket user is). Root admins only: the menu hides it and the API
 * refuses anybody else.
 */

const PAGE = 50;
const selectClass = "h-9 rounded-md border border-input bg-background px-2 text-sm";

export default function PocketPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"recordings" | "connection">("recordings");
  const [period, setPeriod] = useState<CallPeriod>("7d");
  const [custom, setCustom] = useState<{ from?: string; to?: string }>({});
  const [portal, setPortal] = useState("all");
  const [person, setPerson] = useState("");
  const [client, setClient] = useState("all");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  // Opened on a tab, or on one recording, from a link.
  useEffect(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      if (p.get("tab") === "connection") setTab("connection");
      if (p.get("id")) setOpen(p.get("id"));
    } catch { /* no URL to read */ }
  }, []);
  // Search as you type, a moment after the typing stops.
  useEffect(() => {
    const t = setTimeout(() => { setSearch(typed.trim()); setPage(1); }, 350);
    return () => clearTimeout(t);
  }, [typed]);

  const days = useMemo(() => periodDays(period, custom), [period, custom]);
  const params = {
    ...days, portal, client, page: String(page), limit: String(PAGE),
    ...(person ? { person } : {}), ...(search ? { search } : {}),
  };
  const q = useQuery({
    queryKey: ["pocket-list", params],
    queryFn: async () => (await api.get("/pocket/recordings", { params })).data.data as PocketList,
    placeholderData: keepPreviousData,
    refetchInterval: 2 * 60_000,
  });
  const status = useQuery({
    queryKey: ["pocket-status"],
    queryFn: async () => (await api.get("/pocket/status")).data.data as PocketStatus,
    retry: false,
  });
  const people = useQuery({
    queryKey: ["pocket-people"],
    queryFn: async () => (await api.get("/pocket/people")).data.data.people as PocketPerson[],
    retry: false,
  });

  if (isForbidden(q.error) || isForbidden(status.error)) {
    return <Card><CardContent className="pt-6 text-sm text-muted-foreground">Pocket recordings is for root admins.</CardContent></Card>;
  }

  const old = isOldServer(q.error) || isOldServer(status.error);
  const data = q.data;
  const t = data?.totals;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const st = status.data;
  const notSetUp = st ? !st.configured.key : data ? !data.configured : false;
  const reset = () => setPage(1);
  const pickClient = (k: string) => { setClient(client === k ? "all" : k); reset(); };

  const syncNow = async () => {
    setSyncing(true);
    try {
      const r = (await api.post("/pocket/sync")).data.data as { ran: boolean; error: string; message: string };
      if (r.error) toast.error(r.message); else toast.success(r.message);
      qc.invalidateQueries({ queryKey: ["pocket-list"] });
      qc.invalidateQueries({ queryKey: ["pocket-status"] });
      qc.invalidateQueries({ queryKey: ["pocket-people"] });
    } catch (e) { toast.error(pocketError(e)); } finally { setSyncing(false); }
  };

  return (
    <div className="space-y-6">
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }} className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-2xl font-bold text-foreground">
            <Mic className="h-6 w-6 text-primary" /> Pocket recordings
          </h2>
          <p className="mt-1 max-w-3xl text-muted-foreground">
            Calls and meetings recorded on Pocket — the transcript, the summary and the action items, who recorded it and who it was with.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={syncNow} disabled={syncing || old || notSetUp}>
            {syncing ? <Loader2 className="animate-spin" /> : <Wifi />} Ask Pocket now
          </Button>
          <Button variant="outline" size="sm" onClick={() => { q.refetch(); status.refetch(); people.refetch(); }} disabled={q.isFetching}>
            <RefreshCw className={cn(q.isFetching && "animate-spin")} /> Refresh
          </Button>
        </div>
      </motion.div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Pocket">
        <Button role="tab" aria-selected={tab === "recordings"} size="sm" variant={tab === "recordings" ? "default" : "outline"} onClick={() => setTab("recordings")}>
          Recordings{t ? <span className="rounded-full bg-background/30 px-1.5 text-xs tabular-nums">{t.recordings}</span> : null}
        </Button>
        <Button role="tab" aria-selected={tab === "connection"} size="sm" variant={tab === "connection" ? "default" : "outline"} onClick={() => setTab("connection")} className="gap-2">
          Connection
          {(notSetUp || (st && st.configured.key && !st.configured.webhookSecret) || (st?.lastPoll.at && !st.lastPoll.ok)) && <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />}
        </Button>
      </div>

      {old ? (
        <Banner tone="rose">Root&apos;s server is still on the previous version, so it cannot answer this page yet. It works once the server is updated.</Banner>
      ) : notSetUp ? (
        <Banner tone="amber">
          Pocket isn&apos;t set up on Root&apos;s server yet — it needs POCKET_API_KEY (and POCKET_WEBHOOK_SECRET for the webhook).
          {tab === "recordings" && <Button size="sm" variant="outline" className="ml-2 h-7" onClick={() => setTab("connection")}>See the Connection tab</Button>}
        </Banner>
      ) : null}

      {tab === "connection" ? <PocketConnection /> : (
        <>
          {/* Period */}
          <div className="flex flex-wrap items-center gap-2">
            {CALL_PERIODS.map((p) => (
              <Button key={p.key} size="sm" variant={period === p.key ? "default" : "outline"} onClick={() => { setPeriod(p.key); reset(); }}>{p.label}</Button>
            ))}
            <Button size="sm" variant={period === "custom" ? "default" : "outline"} onClick={() => { setPeriod("custom"); setCustom({ from: days.from, to: days.to }); reset(); }}>Custom</Button>
            {period === "custom" && (
              <span className="flex items-center gap-1.5">
                <Input type="date" className="h-9 w-40" value={custom.from ?? ""} max={custom.to} onChange={(e) => { setCustom((c) => ({ ...c, from: e.target.value })); reset(); }} aria-label="From" />
                <span className="text-muted-foreground">→</span>
                <Input type="date" className="h-9 w-40" value={custom.to ?? ""} min={custom.from} onChange={(e) => { setCustom((c) => ({ ...c, to: e.target.value })); reset(); }} aria-label="To" />
              </span>
            )}
            <span className="text-xs text-muted-foreground">{days.from === days.to ? days.from : `${days.from} → ${days.to}`} (Dubai)</span>
          </div>

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <select className={selectClass} value={portal} onChange={(e) => { setPortal(e.target.value); setPerson(""); reset(); }} aria-label="Portal">
              {POCKET_PORTALS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
            <select className={cn(selectClass, "max-w-[16rem]")} value={person} onChange={(e) => { setPerson(e.target.value); reset(); }} aria-label="Person">
              <option value="">Everybody</option>
              {(people.data ?? []).filter((p) => p.email).map((p) => (
                <option key={p.email} value={p.email}>{p.name}{p.portalName ? ` · ${p.portalName}` : ""}</option>
              ))}
            </select>
            <select className={selectClass} value={client} onChange={(e) => { setClient(e.target.value); reset(); }} aria-label="Client">
              {POCKET_CLIENT_FILTERS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
            <span className="relative min-w-[14rem] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search titles, summaries, transcripts, clients, people" className="h-9 pl-8" />
            </span>
          </div>

          {/* Totals: a card narrows the list to its recordings. */}
          {q.isLoading ? (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-24" />)}</div>
          ) : t ? (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
              <Stat icon={Mic} label="Recordings" value={t.recordings.toLocaleString("en-US")} active={client === "all"} onClick={() => pickClient("all")} />
              <Stat icon={Clock} label="Recorded" value={talkTime(t.seconds)} />
              <Stat icon={UserCheck} label="With a client" value={t.matched.toLocaleString("en-US")} tone="text-emerald-500" active={client === "matched"} onClick={() => pickClient("matched")} />
              <Stat icon={UserX} label="Without a client" value={t.unmatched.toLocaleString("en-US")} tone="text-amber-500" active={client === "unmatched"} onClick={() => pickClient("unmatched")} />
              <Stat icon={AlertTriangle} label="Couldn't fetch" value={t.failed.toLocaleString("en-US")} tone={t.failed ? "text-rose-500" : ""} active={client === "failed"} onClick={() => pickClient("failed")} />
            </div>
          ) : null}

          {/* The recordings */}
          <Card>
            <CardContent className="pt-4">
              {q.isLoading ? <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
                : q.isError ? (old ? null : <p className="py-6 text-center text-sm text-amber-400">{pocketError(q.error)}</p>)
                : !data?.rows.length ? (
                  <p className="py-10 text-center text-sm text-muted-foreground">
                    {search || person || portal !== "all" || client !== "all" ? "No recordings match these filters." : "No recordings in this period."}
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-border/40 text-left text-xs text-muted-foreground">
                          <th className="pb-2 pr-3 font-medium">When (Dubai)</th>
                          <th className="pb-2 pr-3 font-medium">Recording</th>
                          <th className="pb-2 pr-3 font-medium">Made by</th>
                          <th className="pb-2 pr-3 font-medium">With</th>
                          <th className="pb-2 pr-3 text-right font-medium">Length</th>
                          <th className="pb-2 text-right font-medium">To do</th>
                        </tr>
                      </thead>
                      <tbody>{data.rows.map((r) => <RecordingLine key={r.id} r={r} onOpen={() => setOpen(r.id)} />)}</tbody>
                    </table>
                  </div>
                )}
              {data && data.total > data.limit && (
                <div className="flex items-center justify-between gap-3 pt-3 text-xs text-muted-foreground">
                  <span>{((data.page - 1) * data.limit + 1).toLocaleString("en-US")}–{Math.min(data.total, data.page * data.limit).toLocaleString("en-US")} of {data.total.toLocaleString("en-US")}</span>
                  <span className="flex items-center gap-2">
                    <Button size="sm" variant="outline" disabled={page <= 1 || q.isFetching} onClick={() => setPage((p) => p - 1)}><ChevronLeft /> Newer</Button>
                    <span>Page {page} of {pages}</span>
                    <Button size="sm" variant="outline" disabled={page >= pages || q.isFetching} onClick={() => setPage((p) => p + 1)}>Older <ChevronRight /></Button>
                  </span>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <RecordingDialog id={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function Stat({ icon: Icon, label, value, tone, active, onClick }: { icon: React.ElementType; label: string; value: string; tone?: string; active?: boolean; onClick?: () => void }) {
  return (
    <Card
      className={cn("min-w-0", onClick && "cursor-pointer transition-colors hover:border-primary/40", active && onClick && "border-primary/60")}
      {...(onClick ? { role: "button", tabIndex: 0, onClick, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } } } : {})}
    >
      <CardContent className="p-4">
        <div className="flex items-center gap-2 text-xs text-muted-foreground"><Icon className={cn("h-4 w-4", tone)} /> {label}</div>
        <div className={cn("mt-1 text-2xl font-bold tabular-nums", tone)}>{value}</div>
      </CardContent>
    </Card>
  );
}

function Banner({ tone, children }: { tone: "amber" | "rose"; children: React.ReactNode }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm",
      tone === "amber" ? "border-amber-500/40 bg-amber-500/5" : "border-rose-500/40 bg-rose-500/5")}>
      <AlertTriangle className={cn("h-4 w-4 shrink-0", tone === "amber" ? "text-amber-500" : "text-rose-500")} />
      <span className="text-muted-foreground">{children}</span>
    </div>
  );
}
