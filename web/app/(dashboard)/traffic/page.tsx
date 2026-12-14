"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, Check, ChevronDown, Eye, Layers, Loader2, PauseCircle, PlayCircle, RotateCcw, Settings2, Shuffle } from "lucide-react";
import { AxiosError } from "axios";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { gulfToday } from "@/components/tracker/DayPicker";
import { SplitDialog } from "@/components/traffic/SplitDialog";
import { LeadCrmDialog } from "@/components/traffic/LeadCrmDialog";
import {
  LeadFiltersBar, NO_FILTERS, anyFilter, crmFilterOn, filtersFromUrl, filtersQs, filtersToUrl,
  type FilterOptions, type LeadTableFilters,
} from "@/components/traffic/LeadFilters";
import { api, apiErrorMessage } from "@/lib/axios";
import { useAuth } from "@/providers/AuthProvider";
import { cn } from "@/lib/utils";
import type {
  TrafficAllSummary, TrafficLeadPage, TrafficLeadRow, TrafficOrg, TrafficRules, TrafficSummary, TrafficTab, TrafficTotals,
} from "@/lib/types";

/** The days the page looks at, in Gulf time: the last few, this month so far, or any two dates. */
const RANGES = [
  { key: "today", label: "Today" },
  { key: "7d", label: "7 days" },
  { key: "30d", label: "30 days" },
  { key: "month", label: "This month" },
  { key: "custom", label: "Custom" },
] as const;
type RangeKey = (typeof RANGES)[number]["key"];
const LAST_DAYS: Partial<Record<RangeKey, number>> = { today: 0, "7d": 6, "30d": 29 };


const shiftDay = (date: string, days: number) =>
  new Date(new Date(`${date}T12:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);

const when = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dubai", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
  }).format(new Date(iso));

const statusTone = (s: TrafficLeadRow["status"]): "success" | "warning" | "destructive" | "secondary" | "outline" => {
  if (s === "sent") return "success";
  if (s === "duplicate") return "secondary";
  if (s === "invalid" || s === "failed") return "destructive";
  if (s === "held") return "warning";
  return "outline";
};

const forbidden = (e: unknown) => e instanceof AxiosError && e.response?.status === 403;
/** The All tab's answer, or one sheet's. */
const isAll = (s: TrafficSummary | TrafficAllSummary | undefined): s is TrafficAllSummary => s?.sheet === "all";
const isOneSheet = (s: TrafficSummary | TrafficAllSummary | undefined): s is TrafficSummary => !!s && s.sheet !== "all";
/** The portal's server from before the All tab: it answers "all" with an unknown sheet. */
const noAllYet = (e: unknown) =>
  e instanceof AxiosError && e.response?.status === 400 && /unknown sheet "all"/i.test(String(e.response?.data?.message ?? ""));

/** A colour per team, in the order the split lists them. */
const TEAM_COLOURS = ["bg-primary", "bg-violet-500", "bg-amber-500", "bg-emerald-500", "bg-sky-500", "bg-rose-500"];

/**
 * Each CRM as the team it is, for the All tab's All sources card (the user,
 * 2026-10-07): the Delta Sales CRM is Abrar's team, the Draw CRM the Draw team.
 */
const TEAMS: { org: TrafficOrg; label: string; colour: string }[] = [
  { org: "delta", label: "Abrar team", colour: "bg-primary" },
  { org: "draw", label: "Draw team", colour: "bg-violet-500" },
  { org: "remote", label: "Remote CRM", colour: "bg-amber-500" },
];

/** The tab last looked at, so whoever looks after one sheet — or all of them — lands on it. */
const SHEET_STORE = "root.traffic.sheet";
const SHEET_KEYS: TrafficTab[] = ["all", "abhin", "shoaib", "trading-leads-nitro"];

/**
 * Lead traffic.
 *
 * Where each lead sheet's leads went, a sheet at a time: how each segment was
 * split between its teams against the target, and every lead with what became
 * of it. The split itself is changed from here, and a lead a CRM could not
 * take can be sent again by hand — the worker would get to it anyway, this
 * just does not make anybody wait for it.
 *
 * The All tab (the user, 2026-10-06) is every sheet together: the totals, all
 * of them by the team their leads went to (2026-10-07), each sheet's own with
 * the CRMs its leads went to, and one list of every lead.
 */
export default function TrafficPage() {
  const qc = useQueryClient();
  const { admin } = useAuth();
  // Looking is enough to be here; changing the split and sending by hand is more.
  const canManage = admin?.role === "root_admin" || admin?.trafficAccess === "manage";
  const [sheet, setSheet] = useState<TrafficTab>("abhin");
  const [range, setRange] = useState<RangeKey>("today");
  // The two dates of Custom, filled from whatever was on show when it is picked.
  const [custom, setCustom] = useState({ from: "", to: "" });
  // The same hours of every day on show (the user, 2026-10-13), Gulf time — used once both are filled.
  const [hours, setHours] = useState({ from: "", to: "" });
  const hoursOn = Boolean(hours.from && hours.to && hours.from !== hours.to);
  const hoursQs = hoursOn ? `&fromTime=${hours.from}&toTime=${hours.to}` : "";
  // The Leads table's own filters (2026-12-14), in the address too.
  const [tf, setTf] = useState<LeadTableFilters>(NO_FILTERS);
  const [wantOptions, setWantOptions] = useState(false);
  // One CRM, and of it any of its split teams (the user, 2026-12-14: "multi select"); "none" = its leads that were
  // already there. None ticked is every team. In the address.
  const [org, setOrg] = useState<"all" | TrafficOrg>("all");
  const [team, setTeam] = useState<string[]>([]);
  const scopeQs = org === "all" ? "" : `&org=${org}${team.length ? `&team=${team.join(",")}` : ""}`;
  const [page, setPage] = useState(1);
  const [opened, setOpened] = useState<{ id: string; name: string } | null>(null);
  const [editing, setEditing] = useState(false);

  // Read after the first render, so the server's and the browser's first render agree.
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(SHEET_STORE);
      const known = SHEET_KEYS.find((k) => k === saved);
      if (known) setSheet(known);
    } catch {
      /* private window or blocked storage: start on the first sheet */
    }
  }, []);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setTf(filtersFromUrl(q));
    const o = q.get("crm");
    if (o === "delta" || o === "draw" || o === "remote") {
      setOrg(o);
      const t = (q.get("team") ?? "").split(",").filter((k) => /^[a-z0-9-]{1,40}$/.test(k));
      setTeam(t.filter((k, i) => t.indexOf(k) === i).slice(0, 30));
    }
  }, []);
  const chooseScope = (o: "all" | TrafficOrg, t: string[]) => {
    setOrg(o);
    setTeam(o === "all" ? [] : t);
    setPage(1);
    const q = new URLSearchParams(window.location.search);
    if (o === "all") q.delete("crm"); else q.set("crm", o);
    if (o === "all" || !t.length) q.delete("team"); else q.set("team", t.join(","));
    const qs = q.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
  };

  const chooseFilters = (f: LeadTableFilters) => {
    setTf(f);
    setPage(1);
    const q = new URLSearchParams(window.location.search);
    filtersToUrl(q, f);
    const qs = q.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
  };

  const chooseSheet = (key: TrafficTab) => {
    setSheet(key);
    setPage(1);
    try {
      window.localStorage.setItem(SHEET_STORE, key);
    } catch {
      /* not remembered, and nothing else lost */
    }
  };

  const today = gulfToday();
  const { from, to } =
    range === "custom" && custom.from && custom.to
      ? custom
      : range === "month"
        ? { from: `${today.slice(0, 8)}01`, to: today }
        : { from: shiftDay(today, -(LAST_DAYS[range] ?? 0)), to: today };
  // The leads below keep to the same days, from their first page.
  const chooseRange = (key: RangeKey) => {
    if (key === "custom") setCustom({ from, to });
    setRange(key);
    setPage(1);
  };
  // A From after To moves To along with it, and the other way round.
  const setCustomDay = (side: "from" | "to", day: string) => {
    if (!day) return;
    setCustom((c) => (side === "from" ? { from: day, to: day > c.to ? day : c.to } : { from: day < c.from ? day : c.from, to: day }));
    setPage(1);
  };

  const rules = useQuery({
    queryKey: ["traffic-rules"],
    queryFn: async () => (await api.get("/traffic/rules")).data.data as TrafficRules,
  });
  const summary = useQuery({
    queryKey: ["traffic-summary", sheet, from, to, hoursQs, scopeQs],
    queryFn: async () =>
      (await api.get(`/traffic/summary?sheet=${sheet}&from=${from}&to=${to}${hoursQs}${scopeQs}`)).data.data as TrafficSummary | TrafficAllSummary,
    refetchInterval: 30_000,
  });
  const leads = useQuery({
    queryKey: ["traffic-leads", sheet, filtersQs(tf), scopeQs, from, to, hoursQs, page],
    queryFn: async () =>
      (await api.get(`/traffic/leads?sheet=${sheet}${filtersQs(tf)}${scopeQs}&from=${from}&to=${to}${hoursQs}&page=${page}&limit=25`))
        .data.data as TrafficLeadPage,
    refetchInterval: 30_000,
  });

  // What the CRM status and Assigned picks can be, read from the CRMs once one of them is opened.
  const filterOptions = useQuery({
    queryKey: ["traffic-leads-options", sheet, filtersQs(tf, false), scopeQs, from, to, hoursQs],
    queryFn: async () =>
      (await api.get(`/traffic/leads/options?sheet=${sheet}${filtersQs(tf, false)}${scopeQs}&from=${from}&to=${to}${hoursQs}`)).data.data as FilterOptions,
    enabled: wantOptions || crmFilterOn(tf),
    staleTime: 60_000,
  });

  // What happened to the leads on screen in their CRMs: status, holder, calls, latest note (read from the CRMs).
  const shownIds = (leads.data?.items ?? []).map((l) => l.id).join(",");
  const crmCols = useQuery({
    queryKey: ["traffic-leads-crm", shownIds],
    queryFn: async () => (await api.get(`/traffic/leads/crm?ids=${shownIds}`)).data.data as Record<string, LeadCrmRow>,
    enabled: !!shownIds,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

  const retry = useMutation({
    mutationFn: async (id: string) => (await api.post(`/traffic/leads/${id}/retry`)).data,
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["traffic-leads"] });
      qc.invalidateQueries({ queryKey: ["traffic-summary"] });
      if (res?.data?.status === "sent") toast.success("Sent");
      else toast.warning(res?.message ?? "Tried again");
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Could not send it")),
  });

  if (forbidden(rules.error) || forbidden(summary.error)) {
    return (
      <Card>
        <CardContent className="pt-6 text-sm text-muted-foreground">
          You do not have access to lead traffic. A root admin can give it to you from your page under Users.
        </CardContent>
      </Card>
    );
  }

  // Straight after a release the page can be ahead of the portal's server for a
  // few minutes; its older answers have no sheets in them.
  if (rules.data && !Array.isArray(rules.data.sheets)) {
    return (
      <Card>
        <CardContent className="pt-6 text-sm text-muted-foreground">
          The portal&apos;s server is still on the previous version of lead traffic. Once it is updated, this page
          shows each lead sheet — refresh in a few minutes.
        </CardContent>
      </Card>
    );
  }

  const current = rules.data?.sheets.find((s) => s.key === sheet);
  const sheetName = new Map((rules.data?.sheets ?? []).map((s) => [s.key, s.name]));
  // What came back is for the tab on show: one sheet's split, or every sheet's totals.
  const answer = summary.data;
  const one = answer?.sheet === sheet && isOneSheet(answer) ? answer : null;
  const all = sheet === "all" && isAll(answer) ? answer : null;
  // Every sheet's leads added up by the team they went to; the invalid ones went to none.
  const crmName = new Map((rules.data?.crms ?? []).map((c) => [c.code, c.name]));
  const teams = TEAMS.map((t) => {
    const went = (all?.sheets ?? []).flatMap((s) => s.crms.filter((c) => c.org === t.org));
    const sum = (k: keyof TrafficTotals) => went.reduce((n, c) => n + c[k], 0);
    return {
      ...t,
      crm: crmName.get(t.org) ?? went[0]?.name ?? "",
      received: sum("received"),
      sent: sum("sent"),
      duplicates: sum("duplicates"),
      waiting: sum("waiting"),
      failed: sum("failed"),
      invalid: sum("invalid"),
    };
  });
  const toNoTeam = (all?.totals.received ?? 0) - teams.reduce((n, t) => n + t.received, 0);
  // The CRM picked: its split teams for the team filter, and whether a share or a known line is in view.
  const orgTeams = rules.data?.crms.find((c) => c.code === org)?.teams ?? [];
  const shareInScope = (s: { org: TrafficOrg; key: string }) => org === "all" || (s.org === org && (!team.length || team.includes(s.key)));
  const teamName = (k: string) => (k === "none" ? "Already in the CRM" : orgTeams.find((t) => t.key === k)?.name ?? k);
  const teamsLabel = !team.length ? "Every team" : team.length === 1 ? teamName(team[0]) : `${teamName(team[0])} +${team.length - 1} more`;
  const scopeName = org === "all" ? "" : [crmName.get(org) ?? org, team.length ? teamsLabel : ""].filter(Boolean).join(" · ");
  // Tick or untick one team.
  const toggleTeam = (k: string) => chooseScope(org, team.includes(k) ? team.filter((x) => x !== k) : [...team, k]);
  const allUnavailable = sheet === "all" && (noAllYet(summary.error) || noAllYet(leads.error));
  // The CRMs the tab sends to: this sheet's, or on All every sheet's.
  const uses = new Set(sheet === "all" ? (rules.data?.sheets ?? []).flatMap((s) => s.uses) : current?.uses ?? []);
  const setup = [
    ...(rules.data && !rules.data.sheetKeySet ? ["The sheets have no key to post with — set LEAD_TRAFFIC_SHEET_KEY on the portal's server."] : []),
    // Only the CRMs this sheet sends to: another CRM not being set up yet is
    // not this sheet's problem.
    ...(rules.data?.crms ?? []).filter((c) => uses.has(c.code)).flatMap((c) => [
      ...(c.active ? [] : [`${c.name} is not active in the registry.`]),
      ...(c.missing.length ? [`${c.name} cannot be sent leads yet — set ${c.missing.join(" and ")}.`] : []),
    ]),
  ];

  return (
    <div className="space-y-8">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35 }}
        className="flex flex-wrap items-start justify-between gap-4"
      >
        <div>
          <h2 className="flex items-center gap-2 text-2xl font-bold text-foreground">
            <Shuffle className="h-6 w-6 text-primary" /> Lead traffic
          </h2>
          <p className="mt-1 text-muted-foreground">
            Leads from the lead sheets, split between teams in the Delta and Draw CRMs.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {current && (
            <Badge variant={current.paused ? "warning" : "success"} className="gap-1 py-1">
              {current.paused ? <PauseCircle className="h-3.5 w-3.5" /> : <PlayCircle className="h-3.5 w-3.5" />}
              {current.paused ? "Paused" : "Routing"}
            </Badge>
          )}
          {/* A split is one sheet's: nothing to edit on All. */}
          {canManage && sheet !== "all" && (
            <Button variant="outline" size="sm" onClick={() => setEditing(true)} disabled={!current}>
              <Settings2 /> Edit split
            </Button>
          )}
        </div>
      </motion.div>

      {/* Which sheet */}
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Lead sheet">
          <Button
            role="tab"
            aria-selected={sheet === "all"}
            size="sm"
            variant={sheet === "all" ? "default" : "outline"}
            onClick={() => chooseSheet("all")}
          >
            <Layers /> All
          </Button>
          {(rules.data?.sheets ?? []).map((s) => (
            <Button
              key={s.key}
              role="tab"
              aria-selected={sheet === s.key}
              size="sm"
              variant={sheet === s.key ? "default" : "outline"}
              onClick={() => chooseSheet(s.key)}
            >
              {s.name}
              {s.paused && <PauseCircle className="text-amber-500" aria-label="paused" />}
            </Button>
          ))}
          {rules.isLoading && [0, 1].map((i) => <Skeleton key={i} className="h-9 w-40" />)}
        </div>
        {current && <p className="text-sm text-muted-foreground">{current.about}</p>}
        {sheet === "all" && (
          <p className="text-sm text-muted-foreground">
            Every lead sheet together. A sheet&apos;s split — and changing it — is on its own tab.
          </p>
        )}
      </div>

      {setup.length > 0 && (
        <Card className="border-amber-500/40 bg-amber-500/5">
          <CardContent className="flex gap-3 pt-6 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <div>
              <p className="font-medium">Not everything is set up</p>
              <ul className="mt-1 space-y-0.5 text-muted-foreground">
                {setup.map((s) => <li key={s}>{s}</li>)}
              </ul>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {RANGES.map((r) => (
          <Button key={r.key} size="sm" variant={range === r.key ? "default" : "outline"} onClick={() => chooseRange(r.key)}>
            {r.label}
          </Button>
        ))}
        {range === "custom" && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <input
              type="date"
              value={from}
              max={today}
              onChange={(e) => setCustomDay("from", e.target.value)}
              className="rounded-md border border-border bg-background px-2 py-1 text-sm outline-none focus:border-primary"
              aria-label="From"
            />
            <span className="text-muted-foreground">to</span>
            <input
              type="date"
              value={to}
              max={today}
              onChange={(e) => setCustomDay("to", e.target.value)}
              className="rounded-md border border-border bg-background px-2 py-1 text-sm outline-none focus:border-primary"
              aria-label="To"
            />
          </div>
        )}
        {/* The same hours on every day on show: 09:00 → 14:00 is the mornings; 22:00 → 06:00 runs overnight. */}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Hours</span>
          <input
            type="time"
            value={hours.from}
            onChange={(e) => { setHours((h) => ({ ...h, from: e.target.value })); setPage(1); }}
            className="rounded-md border border-border bg-background px-2 py-1 text-sm outline-none focus:border-primary"
            aria-label="From time (Gulf)"
          />
          <span className="text-muted-foreground">to</span>
          <input
            type="time"
            value={hours.to}
            onChange={(e) => { setHours((h) => ({ ...h, to: e.target.value })); setPage(1); }}
            className="rounded-md border border-border bg-background px-2 py-1 text-sm outline-none focus:border-primary"
            aria-label="To time (Gulf)"
          />
          {(hours.from || hours.to) && (
            <button
              type="button"
              onClick={() => { setHours({ from: "", to: "" }); setPage(1); }}
              className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              All day
            </button>
          )}
        </div>
        <span className="text-xs text-muted-foreground">
          {from === to ? from : `${from} → ${to}`}
          {hoursOn ? `, ${hours.from}–${hours.to} each day${hours.from > hours.to ? " (overnight)" : ""}` : ""} · Gulf time
        </span>
      </div>

      {/* CRM, then one of its split teams (the user, 2026-12-14) — for everything below. */}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">CRM</span>
        <Button size="sm" variant={org === "all" ? "default" : "outline"} onClick={() => chooseScope("all", [])}>All CRMs</Button>
        {(rules.data?.crms ?? []).map((c) => (
          <Button key={c.code} size="sm" variant={org === c.code ? "default" : "outline"} onClick={() => chooseScope(c.code, [])}>
            {c.name}
          </Button>
        ))}
        {org !== "all" && (
          <>
            <span className="ml-2 text-muted-foreground">Team</span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" aria-label="Teams">
                  {teamsLabel} <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64">
                <DropdownMenuItem onSelect={(e) => { e.preventDefault(); chooseScope(org, []); }}>
                  <Check className={cn("h-4 w-4", team.length ? "opacity-0" : "")} /> Every team
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {[...orgTeams, { key: "none", name: "Already in the CRM (duplicates)" }].map((t) => (
                  <DropdownMenuItem key={t.key} onSelect={(e) => { e.preventDefault(); toggleTeam(t.key); }}>
                    <Check className={cn("h-4 w-4", team.includes(t.key) ? "" : "opacity-0")} /> {t.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
        {org !== "all" && (
          <button
            type="button"
            onClick={() => chooseScope("all", [])}
            className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            Clear
          </button>
        )}
      </div>

      {allUnavailable && (
        <Card>
          <CardContent className="pt-6 text-sm text-muted-foreground">
            The portal&apos;s server is still on the previous version of lead traffic, so All has nothing to show yet.
            Each sheet&apos;s own tab works as before; All works once the server is updated.
          </CardContent>
        </Card>
      )}

      {!allUnavailable && (<>
      {/* Totals */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {(
          [
            ["Received", summary.data?.totals.received, ""],
            ["Sent", summary.data?.totals.sent, "text-emerald-500"],
            ["Duplicates", summary.data?.totals.duplicates, ""],
            ["Waiting", summary.data?.totals.waiting, "text-amber-500"],
            ["Failed", summary.data?.totals.failed, "text-rose-500"],
            ["Invalid", summary.data?.totals.invalid, ""],
          ] as const
        ).map(([label, value, tone]) => (
          <Card key={label}>
            <CardContent className="pt-5">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
              {summary.isLoading ? (
                <Skeleton className="mt-2 h-7 w-12" />
              ) : (
                <p className={cn("mt-1 text-2xl font-bold", value ? tone : "")}>{value ?? 0}</p>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      {/* All: every sheet together, by the team its leads went to */}
      {sheet === "all" && all && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-baseline justify-between gap-2 text-base">
              <span>{scopeName ? `All sources · ${scopeName}` : "All sources"}</span>
              <span className="shrink-0 text-sm font-normal text-muted-foreground">{all.totals.received} received</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-xs text-muted-foreground">
              Every lead sheet together, by the team its leads went to.
              {org === "all" && toNoTeam > 0 ? ` ${toNoTeam} invalid went to no team.` : null}
            </p>
            {org !== "all" ? (
              (all.teams ?? []).length === 0 ? (
                <p className="text-sm text-muted-foreground">No leads for this CRM on these dates.</p>
              ) : (
                <div className="grid gap-5 md:grid-cols-3">
                  {(all.teams ?? []).map((t, i) => {
                    const pct = all.totals.received ? Math.round((t.received / all.totals.received) * 1000) / 10 : 0;
                    return (
                      <button
                        key={`${t.org}:${t.key}`}
                        type="button"
                        onClick={() => toggleTeam(t.key)}
                        className="space-y-1.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        title={team.includes(t.key) ? `Take ${t.name} out of the filter` : `Add ${t.name} to the filter`}
                      >
                        <div className="flex items-baseline justify-between gap-2 text-sm">
                          <span className="min-w-0 truncate font-medium">{t.name}</span>
                          <span className="shrink-0 font-semibold">
                            {t.received} <span className="text-xs font-normal text-muted-foreground">({pct}%)</span>
                          </span>
                        </div>
                        <div className="h-2 overflow-hidden rounded-full bg-muted">
                          <div className={cn("h-full rounded-full", TEAM_COLOURS[i % TEAM_COLOURS.length])} style={{ width: `${pct}%` }} />
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {t.sent} sent · {t.duplicates} duplicates
                          {t.waiting ? <span className="text-amber-500"> · {t.waiting} waiting</span> : null}
                          {t.failed ? <span className="text-rose-500"> · {t.failed} failed</span> : null}
                          {t.invalid ? ` · ${t.invalid} turned down` : null}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )
            ) : (
            <div className="grid gap-5 md:grid-cols-3">
              {teams.map((t) => {
                const pct = all.totals.received ? Math.round((t.received / all.totals.received) * 1000) / 10 : 0;
                return (
                  <div key={t.org} className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-2 text-sm">
                      <span className="min-w-0 truncate">
                        <span className="font-medium">{t.label}</span>
                        {t.crm && t.crm.toLowerCase() !== t.label.toLowerCase() && (
                          <span className="ml-1.5 text-xs text-muted-foreground">{t.crm}</span>
                        )}
                      </span>
                      <span className="shrink-0 font-semibold">
                        {t.received} <span className="text-xs font-normal text-muted-foreground">({pct}%)</span>
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-muted">
                      <div className={cn("h-full rounded-full", t.colour)} style={{ width: `${pct}%` }} />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {t.sent} sent · {t.duplicates} duplicates
                      {t.waiting ? <span className="text-amber-500"> · {t.waiting} waiting</span> : null}
                      {t.failed ? <span className="text-rose-500"> · {t.failed} failed</span> : null}
                      {t.invalid ? ` · ${t.invalid} turned down` : null}
                    </p>
                  </div>
                );
              })}
            </div>
            )}
          </CardContent>
        </Card>
      )}
      {sheet === "all" && !all && summary.isLoading && <Skeleton className="h-36 w-full" />}

      {/* All: each sheet, and the CRMs its leads went to */}
      {sheet === "all" && (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {(all?.sheets ?? []).filter((s) => org === "all" || s.totals.received > 0).map((s) => (
            <Card key={s.key}>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-baseline justify-between gap-2 text-base">
                  <span>{s.name}</span>
                  <span className="shrink-0 text-sm font-normal text-muted-foreground">{s.totals.received} received</span>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-xs text-muted-foreground">
                  {s.totals.sent} sent · {s.totals.duplicates} duplicates
                  {s.totals.waiting ? <span className="text-amber-500"> · {s.totals.waiting} waiting</span> : null}
                  {s.totals.failed ? <span className="text-rose-500"> · {s.totals.failed} failed</span> : null}
                  {s.totals.invalid ? ` · ${s.totals.invalid} invalid` : null}
                </p>
                {s.crms.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No leads on these dates.</p>
                ) : (
                  s.crms.map((c, i) => {
                    const pct = s.totals.received ? Math.round((c.received / s.totals.received) * 1000) / 10 : 0;
                    return (
                      <div key={c.org} className="space-y-1.5">
                        <div className="flex items-baseline justify-between gap-2 text-sm">
                          <span className="font-medium">{c.name}</span>
                          <span className="shrink-0 font-semibold">
                            {c.received} <span className="text-xs font-normal text-muted-foreground">({pct}%)</span>
                          </span>
                        </div>
                        <div className="h-2 overflow-hidden rounded-full bg-muted">
                          <div className={cn("h-full rounded-full", TEAM_COLOURS[i % TEAM_COLOURS.length])} style={{ width: `${pct}%` }} />
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {c.sent} sent · {c.duplicates} duplicates
                          {c.waiting ? <span className="text-amber-500"> · {c.waiting} waiting</span> : null}
                          {c.failed ? <span className="text-rose-500"> · {c.failed} failed</span> : null}
                          {c.invalid ? ` · ${c.invalid} turned down` : null}
                        </p>
                      </div>
                    );
                  })
                )}
                <div className="flex items-center justify-between gap-2 pt-1">
                  <Badge variant={s.paused ? "warning" : "success"} className="gap-1">
                    {s.paused ? <PauseCircle className="h-3.5 w-3.5" /> : <PlayCircle className="h-3.5 w-3.5" />}
                    {s.paused ? "Paused" : "Routing"}
                  </Badge>
                  <Button size="sm" variant="ghost" onClick={() => chooseSheet(s.key)}>
                    Open <ArrowRight />
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
          {summary.isLoading && [0, 1, 2].map((i) => <Skeleton key={i} className="h-44 w-full" />)}
        </div>
      )}

      {/* The split, per segment */}
      {sheet !== "all" && (
      <div className={cn("grid gap-4", (current?.segments.length ?? 3) > 1 ? "md:grid-cols-2 xl:grid-cols-3" : "max-w-3xl")}>
        {(one?.segments ?? []).map((seg) => (
          <Card key={seg.key}>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-baseline justify-between gap-2 text-base">
                <span>{seg.label}</span>
                <span className="text-sm font-normal text-muted-foreground">
                  {seg.split} split · {seg.received} received
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {seg.shares.filter(shareInScope).map((s, i) => {
                const off = !s.removed && s.actual !== null && Math.abs(s.actual - s.target) > 10;
                return (
                  <div key={s.key} className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-2 text-sm">
                      <span className="min-w-0">
                        <span className="block font-medium">{s.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {s.crm}
                          {s.assignTo && <> → {s.assignTo.name || "one person"}</>}
                          {s.removed && " · no longer in the split"}
                        </span>
                      </span>
                      <span className="shrink-0">
                        <span className={cn("font-semibold", off && "text-amber-500")}>
                          {s.split} {s.actual === null ? "" : `(${s.actual}%)`}
                        </span>
                        {!s.removed && <span className="ml-1 text-xs text-muted-foreground">target {s.target}%</span>}
                      </span>
                    </div>
                    <div className="relative h-2 overflow-hidden rounded-full bg-muted">
                      <div
                        className={cn("h-full rounded-full", TEAM_COLOURS[i % TEAM_COLOURS.length])}
                        style={{ width: `${s.actual ?? 0}%` }}
                      />
                      {/* Where the target is, so a drift is visible without reading numbers. */}
                      <div className="absolute inset-y-0 w-0.5 bg-foreground/60" style={{ left: `${s.target}%` }} />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {s.sent} sent · {s.duplicates} duplicates
                      {s.waiting ? <span className="text-amber-500"> · {s.waiting} waiting</span> : null}
                      {s.failed ? <span className="text-rose-500"> · {s.failed} failed</span> : null}
                      {s.invalid ? ` · ${s.invalid} turned down` : null}
                    </p>
                  </div>
                );
              })}
              {seg.known.some((k) => k.count > 0 && (org === "all" || (k.org === org && (!team.length || team.includes("none"))))) && (
                <p className="text-xs text-muted-foreground">
                  Already in a CRM, sent back there outside the split:{" "}
                  {seg.known.filter((k) => k.count > 0 && (org === "all" || k.org === org)).map((k) => `${k.name} ${k.count}`).join(" · ")}
                </p>
              )}
              {seg.invalid > 0 && (
                <p className="text-xs text-muted-foreground">{seg.invalid} row(s) could not be sent anywhere — see Invalid below.</p>
              )}
            </CardContent>
          </Card>
        ))}
        {summary.isLoading && [0, 1, 2].map((i) => <Skeleton key={i} className="h-44 w-full" />)}
      </div>
      )}

      {/* Every lead */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-3">
          <CardTitle className="text-base">Leads</CardTitle>
          <LeadFiltersBar
            value={tf}
            onChange={chooseFilters}
            sheets={sheet === "all" ? (rules.data?.sheets ?? []).map((x) => ({ key: x.key, name: x.name })) : []}
            options={filterOptions.data}
            optionsLoading={filterOptions.isFetching}
            onWantOptions={() => setWantOptions(true)}
          />
        </CardHeader>
        <CardContent>
          {leads.isLoading ? (
            <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          ) : !leads.data?.items.length ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {leads.isError ? apiErrorMessage(leads.error, "Couldn't load the leads") : anyFilter(tf) ? "No leads match these filters." : "No leads here for these dates."}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border/40 text-left text-muted-foreground">
                    <th className="pb-2 pr-3 font-medium">Received</th>
                    <th className="pb-2 pr-3 font-medium">Lead</th>
                    <th className="pb-2 pr-3 font-medium">From</th>
                    <th className="pb-2 pr-3 font-medium">Went to</th>
                    <th className="pb-2 pr-3 font-medium">Status</th>
                    <th className="pb-2 pr-3 font-medium">CRM status</th>
                    <th className="pb-2 pr-3 font-medium">Assigned</th>
                    <th className="pb-2 pr-3 font-medium">Calls</th>
                    <th className="pb-2 pr-3 font-medium">Last note</th>
                    <th className="pb-2 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {leads.data.items.map((l) => (
                    <tr key={l.id} className="border-b border-border/20 align-top">
                      <td className="whitespace-nowrap py-2.5 pr-3 text-muted-foreground">{when(l.receivedAt)}</td>
                      <td className="py-2.5 pr-3">
                        <div className="font-medium">{l.name || "—"}</div>
                        <div className="font-mono text-xs text-muted-foreground">{l.phone}</div>
                      </td>
                      <td className="py-2.5 pr-3">
                        {sheet === "all" && <div className="text-xs font-medium text-primary">{sheetName.get(l.sheet) ?? l.sheet}</div>}
                        <div>{l.segmentLabel}</div>
                        <div className="max-w-56 truncate text-xs text-muted-foreground" title={l.tab}>{l.tab}</div>
                      </td>
                      <td className="py-2.5 pr-3">
                        {l.destination ? (
                          <>
                            <div className="capitalize">{l.destination}{l.assignTo ? <span className="text-muted-foreground"> → {l.assignTo}</span> : null}</div>
                            <div className="text-xs text-muted-foreground">
                              {l.reason === "known" ? "already there" : l.team ? `${l.team}, by the split` : "by the split"}
                            </div>
                          </>
                        ) : "—"}
                      </td>
                      <td className="py-2.5 pr-3">
                        <Badge variant={statusTone(l.status)}>{l.label}</Badge>
                        {(l.lastError || (l.note && l.status !== "invalid")) && (
                          <p className="mt-1 max-w-72 text-xs text-muted-foreground">
                            {l.lastError || l.note}
                            {l.nextAttemptAt && ["retrying"].includes(l.status) ? ` · next try ${when(l.nextAttemptAt)}` : ""}
                          </p>
                        )}
                      </td>
                      <CrmCells row={crmCols.data?.[l.id]} loading={crmCols.isLoading} />
                      <td className="space-y-1 py-2.5 text-right">
                        <Button size="sm" variant="ghost" onClick={() => setOpened({ id: l.id, name: l.name })}>
                          <Eye /> Open
                        </Button>
                        {canManage && l.canRetry && (
                          <Button size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate(l.id)}>
                            {retry.isPending && retry.variables === l.id ? <Loader2 className="animate-spin" /> : <RotateCcw />}
                            Send now
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {leads.data && leads.data.total > leads.data.limit && (
            <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
              <span>
                {(page - 1) * leads.data.limit + 1}–{Math.min(page * leads.data.limit, leads.data.total)} of {leads.data.total}
              </span>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
                <Button size="sm" variant="outline" disabled={page * leads.data.limit >= leads.data.total} onClick={() => setPage((p) => p + 1)}>Next</Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      </>)}

      {current && (
        <p className="text-xs text-muted-foreground">
          Source each CRM records: {current.segments.map((s) => `${s.label} — ${s.source}`).join("; ")}.
        </p>
      )}

      <LeadCrmDialog leadId={opened?.id ?? null} name={opened?.name ?? ""} onClose={() => setOpened(null)} />

      {canManage && rules.data && current && (
        <SplitDialog open={editing} onOpenChange={setEditing} sheet={current} crms={rules.data.crms} />
      )}
    </div>
  );
}

/** One lead's CRM columns (backend services/trafficLeadDetailService.ts crmColumns). */
interface LeadCrmRow {
  crm: "delta" | "draw" | "remote" | null;
  unreadable?: boolean;
  status?: string;
  assignedTo?: string;
  team?: string;
  calls?: number;
  lastNote?: string;
}

function CrmCells({ row, loading }: { row?: LeadCrmRow; loading: boolean }) {
  if (!row) {
    return (
      <>
        {[0, 1, 2, 3].map((i) => (
          <td key={i} className="py-2.5 pr-3 text-muted-foreground">{loading ? <Skeleton className="h-4 w-14" /> : "—"}</td>
        ))}
      </>
    );
  }
  if (!row.crm || row.unreadable) {
    return (
      <td colSpan={4} className="py-2.5 pr-3 text-xs text-muted-foreground">
        {row.unreadable ? "CRM can't be read just now" : "Not found in any CRM"}
      </td>
    );
  }
  return (
    <>
      <td className="py-2.5 pr-3">{row.status ? <Badge variant="outline">{row.status}</Badge> : "—"}</td>
      <td className="py-2.5 pr-3">
        <div>{row.assignedTo || <span className="text-muted-foreground">Nobody yet</span>}</div>
        {row.team && <div className="text-xs text-muted-foreground">{row.team}</div>}
      </td>
      <td className="py-2.5 pr-3 tabular-nums">{row.calls ?? 0}</td>
      <td className="py-2.5 pr-3">
        <p className="line-clamp-2 max-w-56 text-xs text-muted-foreground" title={row.lastNote}>{row.lastNote || "—"}</p>
      </td>
    </>
  );
}
