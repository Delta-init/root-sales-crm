"use client";

import { createContext, useContext, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { ImpersonationBanner } from "@/components/shared/ImpersonationBanner";
import { ThemeToggle } from "@/components/shared/ThemeToggle";
import { cn } from "@/lib/utils";
import { useAuth } from "@/providers/AuthProvider";
import { keptToOffice } from "@/lib/types";
import { NAV, type CrmCode, type Currency } from "./data";
import { FinanceMenu } from "./finance/FinanceMenu";
import { CONTROLS, RECONCILIATION, type Category } from "./finance/catalog";

/** The sections with reports under them in the side menu (Phase 7: Reconciliation and Financial controls too). */
const TREES: Record<string, Category[] | undefined> = { finance: undefined, reconciliation: RECONCILIATION, controls: CONTROLS };

/*
 * The Report Org's own frame (2026-11-26).
 *
 * Deliberately not Root's: a menu down the side where Root has tabs along the
 * top, and green where Root is blue — the user asked for an org that sits
 * inside Root "but ui will be different". The green is set on this wrapper
 * alone, by overriding the two theme variables the shared buttons, links and
 * focus rings already read, so nothing outside the Report Org changes colour
 * and the shared components need no second variant.
 */
const ACCENT = { "--primary": "161 69% 37%", "--ring": "161 69% 37%" } as CSSProperties;

/** This month in Dubai, as YYYY-MM — the office's month, not the browser's. */
export const dubaiMonth = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai", year: "numeric", month: "2-digit" }).format(new Date());

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
}

/**
 * A period for the live reports: a whole month, a whole year, or two dates. Days are YYYY-MM-DD and both are
 * included, as finance reads them.
 */
export interface Range { mode: "day" | "month" | "quarter" | "year" | "custom"; from: string; to: string }

/** One day (Phase 7, 2026-11-28). */
export const dayRange = (day: string): Range => ({ mode: "day", from: day, to: day });

/** The quarter a month is in (Phase 7): Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec. */
export const quarterRange = (month: string): Range => {
  const [y, m] = month.split("-").map(Number);
  const first = Math.floor((m - 1) / 3) * 3 + 1;
  const last = new Date(Date.UTC(y, first + 2, 0)).getUTCDate();
  return { mode: "quarter", from: `${y}-${String(first).padStart(2, "0")}-01`, to: `${y}-${String(first + 2).padStart(2, "0")}-${String(last).padStart(2, "0")}` };
};

/** Today in Dubai, as YYYY-MM-DD. */
export const dubaiDay = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

const addDays = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
const daysIn = (r: { from: string; to: string }) => Math.round((Date.parse(`${r.to}T00:00:00Z`) - Date.parse(`${r.from}T00:00:00Z`)) / 86_400_000) + 1;

/** What a report is compared with (Phase 7): nothing, the period before, the same period a year earlier, or two dates. */
export type CompareMode = "none" | "previous" | "last_year" | "custom";

/** The comparison period for a range — null when nothing is compared. A whole month, quarter or year is compared with a whole one. */
export function comparePeriod(r: Range, mode: CompareMode, custom: { from: string; to: string }): { from: string; to: string } | null {
  if (mode === "none") return null;
  if (mode === "custom") return custom.from && custom.to ? custom : null;
  if (mode === "last_year") {
    const back = (d: string) => `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`;
    if (r.mode === "month") return monthRange(shiftMonth(r.from.slice(0, 7), -12));
    // 29 February a year back is the 28th.
    const to = back(r.to);
    return { from: back(r.from), to: to.endsWith("-02-29") ? `${to.slice(0, 8)}28` : to };
  }
  if (r.mode === "month") return monthRange(shiftMonth(r.from.slice(0, 7), -1));
  if (r.mode === "quarter") return quarterRange(shiftMonth(r.from.slice(0, 7), -3));
  if (r.mode === "year") return yearRange(Number(r.from.slice(0, 4)) - 1);
  const n = daysIn(r);
  return { from: addDays(r.from, -n), to: addDays(r.from, -1) };
}

export const monthRange = (month: string): Range => {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { mode: "month", from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
};

export const yearRange = (year: number): Range => ({ mode: "year", from: `${year}-01-01`, to: `${year}-12-31` });

const dayLabel = (day: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

/** "28 Nov 2026", "November 2026", "Q4 2026", "2026", or "3 Nov 2026 – 18 Nov 2026". */
export const rangeLabel = (r: Range) =>
  r.mode === "day" ? dayLabel(r.from)
    : r.mode === "month" ? monthLabel(r.from.slice(0, 7))
    : r.mode === "quarter" ? `Q${Math.floor((Number(r.from.slice(5, 7)) - 1) / 3) + 1} ${r.from.slice(0, 4)}`
    : r.mode === "year" ? r.from.slice(0, 4)
    : r.from === r.to ? dayLabel(r.from) : `${dayLabel(r.from)} – ${dayLabel(r.to)}`;

/** Any two dates as text. */
export const periodLabel = (p: { from: string; to: string }) => (p.from === p.to ? dayLabel(p.from) : `${dayLabel(p.from)} – ${dayLabel(p.to)}`);

interface Filters {
  crm: CrmCode;
  currency: Currency;
  month: string;
  thisMonth: string;
  setCrm: (crm: CrmCode) => void;
  setCurrency: (currency: Currency) => void;
  setMonth: (month: string) => void;
  reset: () => void;
  /** The live sections: which finance organization (null: the first finance lists), and the period. */
  entity: string | null;
  setEntity: (entity: string) => void;
  range: Range;
  setRange: (range: Range) => void;
  /**
   * What each filter of the live tables is set to — several values each — kept per kind of table ("revenue",
   * "expenses", "receivables", "payables"), since a salesperson picked for revenue means nothing to a list of bills.
   * Kept here so it stays as one report is left for the next of its kind.
   */
  picked: Record<string, Record<string, string[]>>;
  setPicked: (space: string, filter: string, values: string[]) => void;
  clearPicked: (space: string) => void;
  /** The comparison (Phase 7): kept with the period, used by the reports that offer one. */
  compare: CompareMode;
  setCompare: (mode: CompareMode) => void;
  compareCustom: { from: string; to: string };
  setCompareCustom: (p: { from: string; to: string }) => void;
}

const FiltersContext = createContext<Filters | null>(null);

/**
 * Which CRM, currency and month the Report Org is showing.
 *
 * Held here rather than on each page so that going from one section to the
 * next keeps what was picked: somebody looking at Draw in the sales section
 * means Draw in the finance one too.
 */
export function useReportOrgFilters(): Filters {
  const value = useContext(FiltersContext);
  if (!value) throw new Error("useReportOrgFilters must be used inside ReportOrgShell");
  return value;
}

/**
 * The same filters, held apart (2026-11-27): a breakdown opened from a headline card starts on the page's organization,
 * period and picks, and whatever is changed inside it stays inside it — the page behind keeps its own.
 */
export function FiltersScope({ children, carry = {} }: { children: ReactNode; carry?: Record<string, [string, string]> }) {
  const outer = useReportOrgFilters();
  const [entity, setEntity] = useState<string | null>(outer.entity);
  const [range, setRange] = useState<Range>(outer.range);
  // `carry`: a pick of one kind of table that starts another's — the page's CRM, for the open invoices and their VAT.
  const [picked, setPickedState] = useState<Record<string, Record<string, string[]>>>(() => {
    const all = { ...outer.picked };
    for (const [to, [from, filter]] of Object.entries(carry)) {
      const values = outer.picked[from]?.[filter];
      if (values?.length) all[to] = { ...(all[to] ?? {}), [filter]: values };
    }
    return all;
  });
  const filters = useMemo<Filters>(
    () => ({
      ...outer,
      entity, setEntity, range, setRange, picked,
      setPicked: (space, filter, values) => setPickedState((all) => ({ ...all, [space]: { ...(all[space] ?? {}), [filter]: values } })),
      clearPicked: (space) => setPickedState((all) => ({ ...all, [space]: {} })),
    }),
    [outer, entity, range, picked],
  );
  return <FiltersContext.Provider value={filters}>{children}</FiltersContext.Provider>;
}

function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground">
        R
      </span>
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold leading-tight text-foreground">Report Org</p>
        <p className="text-xs text-muted-foreground">Built in Root</p>
      </div>
    </div>
  );
}

export function ReportOrgShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  // Kept to an office (2026-12-16): the sections read live from finance, each for their office's organization. The
  // sample section is every CRM's made-up figures, so it is not offered.
  const { admin } = useAuth();
  const menu = keptToOffice(admin) ? NAV.filter((s) => s.live) : NAV;
  const [thisMonth] = useState(dubaiMonth);
  const [crm, setCrm] = useState<CrmCode>("all");
  const [currency, setCurrency] = useState<Currency>("AED");
  const [month, setMonth] = useState(thisMonth);
  const [entity, setEntity] = useState<string | null>(null);
  const [range, setRange] = useState<Range>(() => monthRange(thisMonth));
  const [picked, setPickedState] = useState<Record<string, Record<string, string[]>>>({});
  const [compare, setCompare] = useState<CompareMode>("none");
  const [compareCustom, setCompareCustom] = useState<{ from: string; to: string }>({ from: "", to: "" });

  const filters = useMemo<Filters>(
    () => ({
      crm, currency, month, thisMonth, setCrm, setCurrency, setMonth,
      reset: () => { setCrm("all"); setCurrency("AED"); setMonth(thisMonth); },
      entity, setEntity, range, setRange,
      picked,
      setPicked: (space, filter, values) => setPickedState((all) => ({ ...all, [space]: { ...(all[space] ?? {}), [filter]: values } })),
      clearPicked: (space) => setPickedState((all) => ({ ...all, [space]: {} })),
      compare, setCompare, compareCustom, setCompareCustom,
    }),
    [crm, currency, month, thisMonth, entity, range, picked, compare, compareCustom],
  );

  const isOn = (slug: string) => path === `/report-org/${slug}` || path.startsWith(`/report-org/${slug}/`);

  // Finance and revenue opens to its report groups in the side menu: open while one of its pages is, and whenever
  // it is opened by hand; closing it by hand keeps it closed until the section is left and come back to.
  const inTree = Object.keys(TREES).find((slug) => path === `/report-org/${slug}` || path.startsWith(`/report-org/${slug}/`)) ?? null;
  const [treeOpen, setTreeOpen] = useState<Record<string, boolean>>(() => (inTree ? { [inTree]: true } : {}));
  useEffect(() => { if (inTree) setTreeOpen((o) => (o[inTree] ? o : { ...o, [inTree]: true })); }, [inTree]);

  return (
    <FiltersContext.Provider value={filters}>
      <div className="min-h-screen bg-background text-foreground" style={ACCENT}>
        <ImpersonationBanner />
        <div className="md:grid md:grid-cols-[17rem_minmax(0,1fr)]">
          {/* Wide screens: the menu down the side, always in view. */}
          <aside className="hidden border-r border-border/60 bg-card/40 px-3 py-4 md:sticky md:top-0 md:flex md:h-screen md:flex-col">
            <div className="px-2 pb-5">
              <Brand />
            </div>
            <p className="px-2 pb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70">Reports</p>
            {/* The menu scrolls by itself: with a report group open it is longer than the screen, and the way back to
                Root stays in view under it. */}
            <nav className="-mr-2 min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-2" aria-label="Report Org sections">
              {menu.map((s) => {
                const on = isOn(s.slug);
                const Icon = s.icon;
                // The section with report groups under it: its own row is the page that is open only when no report is.
                const tree = s.slug in TREES;
                const treeIsOpen = !!treeOpen[s.slug];
                const here = on && (!tree || path === `/report-org/${s.slug}`);
                return (
                  <div key={s.slug}>
                    <div
                      className={cn(
                        "flex items-center rounded-md transition-colors",
                        here ? "bg-primary/10 font-medium text-primary" : on ? "font-medium text-foreground hover:bg-muted/60" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                      )}
                    >
                      <Link href={`/report-org/${s.slug}`} aria-current={here ? "page" : undefined} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2.5 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <Icon className="h-4 w-4 shrink-0" />
                        <span className="truncate">{s.label}</span>
                      </Link>
                      {tree && (
                        <button
                          type="button"
                          aria-expanded={treeIsOpen}
                          aria-label={treeIsOpen ? "Hide the reports" : "Show the reports"}
                          onClick={() => setTreeOpen((o) => ({ ...o, [s.slug]: !o[s.slug] }))}
                          className="mr-1 rounded p-1 text-muted-foreground transition-colors hover:bg-background/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <ChevronRight className={cn("h-4 w-4 transition-transform", treeIsOpen && "rotate-90")} />
                        </button>
                      )}
                    </div>
                    {tree && treeIsOpen && <FinanceMenu path={path} section={s.slug} categories={TREES[s.slug]} />}
                  </div>
                );
              })}
            </nav>
            <div className="mt-3 flex items-center justify-between border-t border-border/60 pt-3">
              <Link
                href="/dashboard"
                className="flex items-center gap-2 rounded-md px-2.5 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
              >
                <ArrowLeft className="h-4 w-4" />
                Back to Root
              </Link>
              <ThemeToggle />
            </div>
          </aside>

          <div className="min-w-0">
            {/* Phones: the same menu as a row that scrolls, under the org's name. */}
            <header className="pwa-safe-top sticky top-0 z-40 border-b border-border/60 bg-background/95 backdrop-blur md:hidden">
              <div className="flex items-center justify-between px-4 py-2.5">
                <Brand />
                <div className="flex items-center gap-1">
                  <ThemeToggle />
                  <Link
                    href="/dashboard"
                    className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Root
                  </Link>
                </div>
              </div>
              <nav className="overflow-x-auto px-3" aria-label="Report Org sections">
                <div className="flex w-max gap-1 pb-2">
                  {menu.map((s) => {
                    const on = isOn(s.slug);
                    const Icon = s.icon;
                    return (
                      <Link
                        key={s.slug}
                        href={`/report-org/${s.slug}`}
                        aria-current={on ? "page" : undefined}
                        className={cn(
                          "flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs transition-colors",
                          on ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <Icon className="h-3.5 w-3.5" />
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
    </FiltersContext.Provider>
  );
}
