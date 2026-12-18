"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CalendarDays, History, Info, Loader2, Lock, RotateCcw, ServerCrash } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorMessage } from "@/lib/axios";
import { cn } from "@/lib/utils";
import { useAsOf } from "./DpmsShell";
import { ago, day, get, isForbidden, isMissingApi, type Me, type SyncStatus } from "./api";

export const selectClass = "h-9 rounded-md border border-input bg-background px-2 text-sm";

export function PageHeader({ icon: Icon, title, description, children }: { icon: LucideIcon; title: string; description: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="flex items-center gap-2 text-2xl font-bold text-foreground">
          <Icon className="h-6 w-6 text-primary" /> {title}
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{description}</p>
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** The day the screen is shown as of. Shared by every screen through the shell. */
export function AsOfPicker() {
  const { asOf, setAsOf, today } = useAsOf();
  return (
    <div className="flex items-center gap-2">
      <label className="flex items-center gap-1.5 text-sm text-muted-foreground" htmlFor="dpms-as-of">
        <CalendarDays className="h-4 w-4" /> As of
      </label>
      <input
        id="dpms-as-of"
        type="date"
        max={today}
        value={asOf}
        onChange={(e) => setAsOf(e.target.value || today)}
        className={cn(selectClass, "w-[9.5rem]")}
      />
      {asOf !== today && (
        <Button variant="ghost" size="sm" onClick={() => setAsOf(today)}>
          Today
        </Button>
      )}
    </div>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: string; tone?: "warn" | "bad" }) {
  return (
    <div className="rounded-lg bg-muted/50 px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("mt-1 text-2xl font-semibold tabular-nums", tone === "warn" && "text-amber-500", tone === "bad" && "text-destructive")}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function StatGridSkeleton({ n = 5 }: { n?: number }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {Array.from({ length: n }).map((_, i) => <Skeleton key={i} className="h-[76px] rounded-lg" />)}
    </div>
  );
}

/**
 * Loading, forbidden, an API from before these screens, and any other error, said the same way on every screen.
 * Returns null when there is data to show.
 */
export function QueryState({ query, what, retry }: { query: { isLoading: boolean; error: unknown; data?: unknown }; what: string; retry?: () => void }) {
  if (query.isLoading) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading {what}…
      </div>
    );
  }
  if (!query.error) return null;
  if (isForbidden(query.error)) {
    return (
      <Notice icon={Lock} title="Not yours to open">
        Your DPMS access doesn&apos;t cover this. A DPMS security administrator can grant it under Permissions.
      </Notice>
    );
  }
  if (isMissingApi(query.error)) {
    return (
      <Notice icon={ServerCrash} title="The Root API needs updating">
        This screen needs the DPMS endpoints, which the Root server doesn't have yet. Deploy the backend and reload.
      </Notice>
    );
  }
  return (
    <Notice icon={AlertTriangle} title={`Couldn't load ${what}`} tone="bad">
      {apiErrorMessage(query.error, "The server didn't answer.")}
      {retry && (
        <Button variant="outline" size="sm" className="mt-3" onClick={retry}>
          <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Try again
        </Button>
      )}
    </Notice>
  );
}

export function Notice({ icon: Icon, title, children, tone }: { icon: LucideIcon; title: string; children: ReactNode; tone?: "warn" | "bad" }) {
  return (
    <Card className={cn(tone === "warn" && "border-amber-500/40", tone === "bad" && "border-destructive/40")}>
      <CardContent className="flex gap-3 py-5">
        <Icon className={cn("mt-0.5 h-5 w-5 shrink-0 text-muted-foreground", tone === "warn" && "text-amber-500", tone === "bad" && "text-destructive")} />
        <div className="min-w-0 text-sm">
          <p className="font-medium text-foreground">{title}</p>
          <div className="mt-1 text-muted-foreground">{children}</div>
        </div>
      </CardContent>
    </Card>
  );
}

export function EmptyState({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-border px-6 py-10 text-center">
      <p className="font-medium text-foreground">{title}</p>
      <div className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{children}</div>
    </div>
  );
}

/** The sync's status, for people who may see it (sync.view); for anybody else it never asks. */
export const useSyncStatus = () => {
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me"), staleTime: 60_000 });
  const allowed = !!me.data?.permissions.includes("sync.view");
  const q = useQuery({
    queryKey: ["dpms", "sync-status"],
    queryFn: () => get<SyncStatus>("/sync-status"),
    refetchInterval: (q) => ((q.state.data as SyncStatus | undefined)?.running ? 2000 : 60_000),
    enabled: allowed,
  });
  return { ...q, allowed };
};

/**
 * Said on Overview, Organization and Employees alike whenever the day picked isn't today, so nobody mistakes a
 * past day's figures for today's.
 */
export function HistoricalBanner() {
  const { asOf, today, setAsOf } = useAsOf();
  if (asOf === today) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
      <History className="h-4 w-4 shrink-0 text-primary" />
      <span>
        <span className="font-medium">Historical view: {day(`${asOf}T12:00:00Z`)}.</span>{" "}
        <span className="text-muted-foreground">Units and people are shown as they were on that day. Employment status is today&apos;s; HRMS doesn&apos;t date it.</span>
      </span>
      <Button variant="outline" size="sm" className="ml-auto h-7" onClick={() => setAsOf(today)}>Back to today</Button>
    </div>
  );
}

/** A line above the figures when they may be out of date, or when the day asked is before DPMS's records. */
export function FreshnessBanner({ assumedBefore }: { assumedBefore?: string | null }) {
  const s = useSyncStatus();
  const st = s.data;
  return (
    <div className="space-y-2">
      {st && !st.configured && (
        <Notice icon={AlertTriangle} title="HRMS isn't linked" tone="warn">
          Root has no HRMS settings, so nothing can be synced. Set HRMS_API_URL, HRMS_CLIENT_ID and HRMS_INTEGRATION_SECRET on the server.
        </Notice>
      )}
      {st && st.configured && !st.lastSuccessAt && !st.running && (
        <Notice icon={Info} title="Nothing synced yet" tone="warn">
          The organization fills in after the first sync from HRMS. <Link href="/dpms/sync" className="text-primary hover:underline">Run it from HRMS sync</Link>.
        </Notice>
      )}
      {st?.lastSuccessAt && st.stale && (
        <div className="flex items-center gap-2 rounded-md bg-amber-500/10 px-3 py-2 text-sm text-amber-600 dark:text-amber-400">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Last successful sync was {ago(st.lastSuccessAt)}. Figures may be out of date.
          <Link href="/dpms/sync" className="ml-auto shrink-0 font-medium hover:underline">Open sync</Link>
        </div>
      )}
      {assumedBefore && (
        <div className="flex items-center gap-2 rounded-md bg-muted/60 px-3 py-2 text-sm text-muted-foreground">
          <Info className="h-4 w-4 shrink-0" />
          DPMS's records of the structure start on {day(assumedBefore)}. Before that, each unit is shown where it was first recorded; people are shown only where HRMS has history.
        </div>
      )}
    </div>
  );
}
