"use client";

import { useEffect, useState } from "react";
import { Check, ChevronDown, Loader2, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * The Leads table's own filters (the user, 2026-12-14: "every option wise filter"). Search, sheets and statuses are
 * Root's own; CRM status, who holds it, calls and notes come from the CRMs (backend trafficService.listLeads).
 */
export interface LeadTableFilters {
  q: string;
  statuses: string[];
  sheets: string[];
  crmStatus: string[];
  assigned: string[];
  calls: "" | "none" | "some";
  note: "" | "yes" | "no";
}
export const NO_FILTERS: LeadTableFilters = { q: "", statuses: [], sheets: [], crmStatus: [], assigned: [], calls: "", note: "" };

export const STATUS_TABS = [
  { key: "waiting", label: "Waiting" },
  { key: "failed", label: "Failed" },
  { key: "sent", label: "Sent" },
  { key: "duplicate", label: "Duplicates" },
  { key: "invalid", label: "Invalid" },
] as const;

const enc = encodeURIComponent;
/** The query string the lead list (and its options) take. */
export function filtersQs(f: LeadTableFilters, withCrm = true): string {
  return [
    f.q.trim() ? `&q=${enc(f.q.trim())}` : "",
    f.statuses.length ? `&filters=${f.statuses.join(",")}` : "",
    f.sheets.length ? `&sheets=${f.sheets.join(",")}` : "",
    withCrm && f.crmStatus.length ? `&crmStatus=${enc(f.crmStatus.join("|"))}` : "",
    withCrm && f.assigned.length ? `&assigned=${enc(f.assigned.join("|"))}` : "",
    withCrm && f.calls ? `&calls=${f.calls}` : "",
    withCrm && f.note ? `&note=${f.note}` : "",
  ].join("");
}
export const anyFilter = (f: LeadTableFilters) => filtersQs(f) !== "";
export const crmFilterOn = (f: LeadTableFilters) => !!(f.crmStatus.length || f.assigned.length || f.calls || f.note);

/** Kept in the page address next to crm/team: lq, ls, lsh, lcs, la, lc, ln. */
export function filtersFromUrl(q: URLSearchParams): LeadTableFilters {
  const list = (k: string, sep: string) => (q.get(k) ?? "").split(sep).map((x) => x.trim()).filter(Boolean).slice(0, 50);
  const calls = q.get("lc"), note = q.get("ln");
  return {
    q: (q.get("lq") ?? "").slice(0, 100),
    statuses: list("ls", ",").filter((s) => STATUS_TABS.some((t) => t.key === s)),
    sheets: list("lsh", ","),
    crmStatus: list("lcs", "|"),
    assigned: list("la", "|"),
    calls: calls === "none" || calls === "some" ? calls : "",
    note: note === "yes" || note === "no" ? note : "",
  };
}
export function filtersToUrl(q: URLSearchParams, f: LeadTableFilters) {
  const set = (k: string, v: string) => (v ? q.set(k, v) : q.delete(k));
  set("lq", f.q.trim());
  set("ls", f.statuses.join(","));
  set("lsh", f.sheets.join(","));
  set("lcs", f.crmStatus.join("|"));
  set("la", f.assigned.join("|"));
  set("lc", f.calls);
  set("ln", f.note);
}

export interface FilterOptions { tooMany: boolean; crmStatuses: { name: string; count: number }[]; assigned: { name: string; count: number }[] }

export function LeadFiltersBar({
  value, onChange, sheets, options, optionsLoading, onWantOptions,
}: {
  value: LeadTableFilters;
  onChange: (f: LeadTableFilters) => void;
  /** The lead sheets, on the All tab; none on a sheet's own tab. */
  sheets: { key: string; name: string }[];
  options?: FilterOptions;
  optionsLoading: boolean;
  /** The CRM pick lists were opened: read them now. */
  onWantOptions: () => void;
}) {
  // Typed into, sent half a second after the last key.
  const [text, setText] = useState(value.q);
  useEffect(() => setText(value.q), [value.q]);
  useEffect(() => {
    if (text === value.q) return;
    const t = setTimeout(() => onChange({ ...value, q: text }), 500);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (patch: Partial<LeadTableFilters>) => onChange({ ...value, ...patch });
  const toggle = (list: string[], k: string) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);
  const crmList = (kind: "crmStatuses" | "assigned") =>
    options?.tooMany ? [] : (options?.[kind] ?? []);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Name or phone"
          aria-label="Search leads"
          className="h-8 w-44 rounded-md border border-border bg-background pl-7 pr-2 text-sm outline-none focus:border-primary"
        />
      </div>

      <Pick
        label="Status"
        picked={value.statuses}
        items={STATUS_TABS.map((t) => ({ key: t.key, name: t.label }))}
        onToggle={(k) => set({ statuses: toggle(value.statuses, k) })}
        onClear={() => set({ statuses: [] })}
      />
      {sheets.length > 0 && (
        <Pick
          label="From"
          picked={value.sheets}
          items={sheets}
          onToggle={(k) => set({ sheets: toggle(value.sheets, k) })}
          onClear={() => set({ sheets: [] })}
        />
      )}
      <Pick
        label="CRM status"
        picked={value.crmStatus}
        items={crmList("crmStatuses").map((o) => ({ key: o.name, name: o.name, count: o.count }))}
        loading={optionsLoading}
        tooMany={options?.tooMany}
        onOpen={onWantOptions}
        onToggle={(k) => set({ crmStatus: toggle(value.crmStatus, k) })}
        onClear={() => set({ crmStatus: [] })}
      />
      <Pick
        label="Assigned"
        picked={value.assigned}
        items={crmList("assigned").map((o) => ({ key: o.name, name: o.name, count: o.count }))}
        loading={optionsLoading}
        tooMany={options?.tooMany}
        onOpen={onWantOptions}
        onToggle={(k) => set({ assigned: toggle(value.assigned, k) })}
        onClear={() => set({ assigned: [] })}
      />
      <select
        value={value.calls}
        onChange={(e) => set({ calls: e.target.value as LeadTableFilters["calls"] })}
        className="h-8 rounded-md border border-border bg-background px-2 text-sm outline-none focus:border-primary"
        aria-label="Calls"
      >
        <option value="">Any calls</option>
        <option value="none">Not called yet</option>
        <option value="some">Called</option>
      </select>
      <select
        value={value.note}
        onChange={(e) => set({ note: e.target.value as LeadTableFilters["note"] })}
        className="h-8 rounded-md border border-border bg-background px-2 text-sm outline-none focus:border-primary"
        aria-label="Notes"
      >
        <option value="">Any notes</option>
        <option value="yes">Has a note</option>
        <option value="no">No note</option>
      </select>
      {anyFilter(value) && (
        <button
          type="button"
          onClick={() => { setText(""); onChange(NO_FILTERS); }}
          className="flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          <X className="h-3.5 w-3.5" /> Clear filters
        </button>
      )}
    </div>
  );
}

function Pick({
  label, picked, items, onToggle, onClear, onOpen, loading, tooMany,
}: {
  label: string;
  picked: string[];
  items: { key: string; name: string; count?: number }[];
  onToggle: (key: string) => void;
  onClear: () => void;
  onOpen?: () => void;
  loading?: boolean;
  tooMany?: boolean;
}) {
  const nameOf = (k: string) => items.find((i) => i.key === k)?.name ?? k;
  // Picked ones stay listed even when today's leads have none of them.
  const shown: { key: string; name: string; count?: number }[] = [
    ...items, ...picked.filter((k) => !items.some((i) => i.key === k)).map((k) => ({ key: k, name: k })),
  ];
  const caption = !picked.length ? label : picked.length === 1 ? nameOf(picked[0]) : `${nameOf(picked[0])} +${picked.length - 1}`;
  return (
    <DropdownMenu onOpenChange={(o) => { if (o) onOpen?.(); }}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant={picked.length ? "secondary" : "outline"} className="h-8 max-w-56" aria-label={label}>
          <span className="truncate">{caption}</span> <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{label}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={(e) => { e.preventDefault(); onClear(); }}>
          <Check className={cn("h-4 w-4", picked.length ? "opacity-0" : "")} /> Any
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {loading && !shown.length ? (
          <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading the CRMs…</div>
        ) : tooMany ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">Too many leads on these dates — narrow the dates to filter by this.</p>
        ) : !shown.length ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">Nothing on these dates.</p>
        ) : (
          shown.map((i) => (
            <DropdownMenuItem key={i.key} onSelect={(e) => { e.preventDefault(); onToggle(i.key); }}>
              <Check className={cn("h-4 w-4", picked.includes(i.key) ? "" : "opacity-0")} />
              <span className="flex-1 truncate">{i.name}</span>
              {i.count !== undefined && <span className="text-xs text-muted-foreground">{i.count}</span>}
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
