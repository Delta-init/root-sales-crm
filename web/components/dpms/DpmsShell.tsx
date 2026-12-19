"use client";

import { createContext, useContext, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowLeft, Award, Building2, Calculator, ClipboardList, Database, FileCheck2, FileSignature, History, LayoutDashboard, RefreshCw, ShieldCheck,
  SlidersHorizontal, Target, Users, Users2,
} from "lucide-react";
import { ImpersonationBanner } from "@/components/shared/ImpersonationBanner";
import { ThemeToggle } from "@/components/shared/ThemeToggle";
import { cn } from "@/lib/utils";
import { dubaiToday } from "./api";

/*
 * DPMS's own frame: Delta Performance Management System (2026-12-17).
 *
 * An org that lives inside Root, like the Report Org: a menu down the side and
 * its own colour, violet, set on this wrapper alone by overriding the theme
 * variables the shared components already read. Nothing outside it changes.
 *
 * The day everything is shown "as of" lives here, so moving between screens
 * keeps it.
 */
const ACCENT = { "--primary": "262 83% 58%", "--ring": "262 83% 58%" } as CSSProperties;

/** Each section shows for the permission its API needs. Hiding is courtesy; the API refuses regardless. */
const ALL_SECTIONS = [
  { href: "/dpms", label: "Overview", icon: LayoutDashboard, needs: "org.view" },
  { href: "/dpms/my-performance", label: "My Performance", icon: Award, needs: "perf.employee.view" },
  { href: "/dpms/performance", label: "People performance", icon: Users2, needs: "perf.history.view" },
  { href: "/dpms/organization", label: "Organization", icon: Building2, needs: "org.view" },
  { href: "/dpms/employees", label: "Employees", icon: Users, needs: "org.view" },
  { href: "/dpms/sync", label: "HRMS sync", icon: RefreshCw, needs: "sync.view" },
  { href: "/dpms/settings", label: "Settings and grades", icon: SlidersHorizontal, needs: "policy.view" },
  { href: "/dpms/data-sources", label: "Data sources", icon: Database, needs: "datasource.view" },
  { href: "/dpms/kpis", label: "KPIs", icon: Target, needs: "kpi.view" },
  { href: "/dpms/scorecards", label: "Scorecards", icon: ClipboardList, needs: "template.view" },
  { href: "/dpms/calculations", label: "Calculations", icon: Calculator, needs: "calc.view" },
  { href: "/dpms/approvals", label: "Change approvals", icon: FileSignature, needs: "approval.view" },
  { href: "/dpms/permissions", label: "Permissions", icon: ShieldCheck, needs: "security.manage" },
  { href: "/dpms/audit", label: "Audit history", icon: History, needs: "audit.view" },
];

/** Reserved for the phases after this one: shown, so the shape is clear, and not clickable. */
const LATER = [
  { label: "Report cards", icon: FileCheck2 },
];

interface AsOf {
  /** YYYY-MM-DD, Dubai. */
  asOf: string;
  setAsOf: (d: string) => void;
  today: string;
  /** For the API: nothing when it is today, so the answer is "now". */
  param: string | undefined;
}

const AsOfContext = createContext<AsOf | null>(null);

export function useAsOf(): AsOf {
  const v = useContext(AsOfContext);
  if (!v) throw new Error("useAsOf must be used inside DpmsShell");
  return v;
}

function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
        <Award className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold leading-tight text-foreground">DPMS</p>
        <p className="text-xs leading-tight text-muted-foreground">Delta Performance Management System</p>
      </div>
    </div>
  );
}

export function DpmsShell({ children, permissions = [] }: { children: ReactNode; permissions?: string[] }) {
  const path = usePathname();
  const SECTIONS = ALL_SECTIONS.filter((s) => permissions.includes(s.needs));
  const [today] = useState(dubaiToday);
  const [asOf, setAsOfState] = useState(today);
  /*
   * One day for Overview, Organization and Employees together, kept for this browser tab so a reload or a
   * drill-down from one screen to another stays on the same day (Task 01 review: "consistent across").
   */
  useEffect(() => {
    const saved = sessionStorage.getItem("dpms:asOf");
    if (saved && /^\d{4}-\d{2}-\d{2}$/.test(saved) && saved <= today) setAsOfState(saved);
  }, [today]);
  useEffect(() => {
    document.title = "DPMS — Delta Performance Management System";
  }, []);
  const value = useMemo<AsOf>(() => ({
    asOf,
    setAsOf: (d: string) => {
      const next = d && d <= today ? d : today;
      setAsOfState(next);
      if (next === today) sessionStorage.removeItem("dpms:asOf");
      else sessionStorage.setItem("dpms:asOf", next);
    },
    today,
    param: asOf === today ? undefined : asOf,
  }), [asOf, today]);
  const isOn = (href: string) => (href === "/dpms" ? path === "/dpms" : path === href || path.startsWith(`${href}/`));

  return (
    <AsOfContext.Provider value={value}>
      <div className="min-h-screen bg-background text-foreground" style={ACCENT}>
        <ImpersonationBanner />
        <div className="md:grid md:grid-cols-[16rem_minmax(0,1fr)]">
          <aside className="hidden border-r border-border/60 bg-card/40 px-3 py-4 md:sticky md:top-0 md:flex md:h-screen md:flex-col">
            <div className="px-2 pb-5"><Brand /></div>
            <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto" aria-label="DPMS sections">
              <p className="px-2 pb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70">Foundation</p>
              {SECTIONS.map((s) => {
                const on = isOn(s.href);
                return (
                  <Link
                    key={s.href}
                    href={s.href}
                    aria-current={on ? "page" : undefined}
                    className={cn(
                      "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      on ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                  >
                    <s.icon className="h-4 w-4 shrink-0" />
                    {s.label}
                  </Link>
                );
              })}
              <p className="px-2 pb-1.5 pt-5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70">Coming in later tasks</p>
              {LATER.map((s) => (
                <div key={s.label} aria-disabled className="flex cursor-default items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-muted-foreground/50">
                  <s.icon className="h-4 w-4 shrink-0" />
                  {s.label}
                </div>
              ))}
            </nav>
            <div className="mt-3 flex items-center justify-between border-t border-border/60 pt-3">
              <Link href="/dashboard" className="flex items-center gap-2 rounded-md px-2.5 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground">
                <ArrowLeft className="h-4 w-4" />
                Back to Root
              </Link>
              <ThemeToggle />
            </div>
          </aside>

          <div className="min-w-0">
            <header className="pwa-safe-top sticky top-0 z-40 border-b border-border/60 bg-background/95 backdrop-blur md:hidden">
              <div className="flex items-center justify-between px-4 py-2.5">
                <Brand />
                <div className="flex items-center gap-1">
                  <ThemeToggle />
                  <Link href="/dashboard" className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:text-foreground">
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Root
                  </Link>
                </div>
              </div>
              <nav className="overflow-x-auto px-3" aria-label="DPMS sections">
                <div className="flex w-max gap-1 pb-2">
                  {SECTIONS.map((s) => {
                    const on = isOn(s.href);
                    return (
                      <Link
                        key={s.href}
                        href={s.href}
                        aria-current={on ? "page" : undefined}
                        className={cn(
                          "flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs transition-colors",
                          on ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <s.icon className="h-3.5 w-3.5" />
                        {s.label}
                      </Link>
                    );
                  })}
                </div>
              </nav>
            </header>
            <main className="mx-auto max-w-6xl px-4 pb-12 pt-5 md:px-8 md:pt-8">{children}</main>
          </div>
        </div>
      </div>
    </AsOfContext.Provider>
  );
}
