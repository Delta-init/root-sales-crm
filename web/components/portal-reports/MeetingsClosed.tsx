"use client";

import { Fragment, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AxiosError } from "axios";
import { AlertTriangle, Download, Loader2, RefreshCw, Search } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/axios";
import { cn } from "@/lib/utils";
import { downloadXlsx, type Cell } from "@/lib/xlsx";

/**
 * Reports → Mentors → Meetings → Closed or not (the user, 2026-12-04: "see the meeting done by and meeting closed or
 * not, from the CS Portal and the sales CRM portals also, month wise and all"). Every mentor meeting in the months
 * picked — who held it, who booked it and from which portal, and whether the client closed — month by month, by
 * mentor, by portal and by who booked it; the list; closes that name a mentor with no meeting in these months; an
 * Excel of all of it. GET /portal-reports/mentors/meetings (backend services/meetingsReportService.ts). Dubai months.
 */

type Status = "upcoming" | "done" | "waiting" | "cancelled";
type How = "linked" | "mentor_after" | "name";
interface Close {
  portal: string; how: How; status: "approved" | "pending"; date: string; course: string; amount: number; currency: string;
  paid: number | null; client: string; code: string; closer: string; saidNoMeeting?: boolean;
}
interface Meeting {
  id: string; startsAt: string; month: string; title: string; kind: string; category: string; course: string; status: Status;
  mentor: { name: string; email: string }; bookedBy: { email: string; name: string; where: string; role: string | null };
  source: string; client: string; outcome: { stage: string; summary: string } | null; closed: boolean; pending: boolean;
  closes: Close[]; cancelReason: string;
}
interface OtherClose {
  portal: string; why: "no_calendar_meeting" | "meeting_outside_dates"; date: string; month: string; mentor: { name: string; email: string };
  meetingAt: string | null; client: string; code: string; course: string; amount: number; currency: string; status: "approved" | "pending"; closer: string;
}
interface Report {
  from: string; to: string; generatedAt: string; closeWindowDays: number; meetings: Meeting[]; otherCloses: OtherClose[]; truncated: boolean;
  sources: { lms: { ok: boolean; error?: string }; cs: { ok: boolean; error?: string }; crms: { code: string; name: string; ok: boolean; error?: string; asksMeetingDoneBy: boolean }[] };
}

const dubaiToday = () => new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 10);
const addMonths = (ym: string, n: number) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y!, m! - 1 + n, 1)).toISOString().slice(0, 7); };
const lastDayOf = (ym: string) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10); };
const monthsBetween = (a: string, b: string) => { const out: string[] = []; for (let m = a; m <= b && out.length < 14; m = addMonths(m, 1)) out.push(m); return out; };
const monthLabel = (ym: string) => (ym ? new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }) : "—");
const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Dubai" }) : "—");
const dayOf = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Dubai" }) : "");
const num = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");
const message = (e: unknown, fallback: string) => (e instanceof AxiosError && (e.response?.data as { message?: string } | undefined)?.message) || fallback;

const STATUS: Record<Status, [string, string]> = {
  done: ["Done", "bg-emerald-500/10 text-emerald-500"], waiting: ["Done · outcome not filled", "bg-amber-500/10 text-amber-500"],
  upcoming: ["Upcoming", "bg-sky-500/10 text-sky-500"], cancelled: ["Cancelled", "bg-rose-500/10 text-rose-500"],
};
const HOW: Record<How, string> = { linked: "Picked at the close", mentor_after: "Same mentor, after it", name: "Matched by name" };
const HOW_TIP: Record<How, string> = {
  linked: "The close / course payment names this very meeting",
  mentor_after: "CS Portal: an approved course payment naming this mentor, raised after the meeting (its Converted)",
  name: "No meeting picked at the close: the salesperson who booked it closed a client of this name within 60 days after it",
};
const STAGE: Record<string, string> = { not_interested: "Not interested", interested: "Interested", upgrade: "Upgrade", follow_up: "Follow up" };
const stageLabel = (s?: string) => (s ? STAGE[s] ?? s.replace(/_/g, " ") : "");
const held = (m: Meeting) => m.status === "done" || m.status === "waiting";

type Dim = "month" | "mentor" | "source" | "booker";
const DIMS: [Dim, string][] = [["month", "Month by month"], ["mentor", "By mentor (done by)"], ["source", "By portal"], ["booker", "By who booked"]];
const keyOf = (m: Meeting, d: Dim) => (d === "month" ? m.month : d === "mentor" ? m.mentor.name || m.mentor.email || "—" : d === "source" ? m.source : m.bookedBy.email || "—");
const bookerLabel = (m: Meeting) => `${m.bookedBy.name || m.bookedBy.email || "—"}${m.bookedBy.where ? ` · ${m.bookedBy.where}` : ""}`;

interface Tally { meetings: number; held: number; cancelled: number; upcoming: number; closed: number; pending: number; money: Record<string, number> }
function tally(list: Meeting[]): Tally {
  const t: Tally = { meetings: 0, held: 0, cancelled: 0, upcoming: 0, closed: 0, pending: 0, money: {} };
  for (const m of list) {
    t.meetings++;
    if (held(m)) t.held++;
    if (m.status === "cancelled") t.cancelled++;
    if (m.status === "upcoming") t.upcoming++;
    if (m.closed) t.closed++;
    if (m.pending) t.pending++;
    for (const c of m.closes) if (c.status === "approved") t.money[c.currency] = (t.money[c.currency] ?? 0) + (Number(c.amount) || 0);
  }
  return t;
}
const moneyText = (money: Record<string, number>) =>
  Object.entries(money).filter(([, v]) => v).sort((a, b) => (a[0] === "AED" ? -1 : b[0] === "AED" ? 1 : a[0].localeCompare(b[0]))).map(([c, v]) => `${c} ${num(v)}`).join(" · ") || "—";

interface Filter { month: string; mentor: string; source: string; booker: string; status: "" | Status; closed: "" | "yes" | "no" | "pending" }
const NO_FILTER: Filter = { month: "", mentor: "", source: "", booker: "", status: "", closed: "" };
const FILTER_OF: Record<Dim, keyof Filter> = { month: "month", mentor: "mentor", source: "source", booker: "booker" };

const Pill = ({ tone, title, children }: { tone?: string; title?: string; children: ReactNode }) => <span title={title} className={cn("whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium", tone)}>{children}</span>;
const Muted = ({ children }: { children: ReactNode }) => <span className="block text-xs text-muted-foreground">{children}</span>;
const Select = ({ value, onChange, label, children }: { value: string; onChange: (v: string) => void; label: string; children: ReactNode }) => (
  <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className="h-9 max-w-[13rem] rounded-md border border-input bg-background px-2 text-sm">{children}</select>
);

export function MeetingsClosedView() {
  const thisMonth = dubaiToday().slice(0, 7);
  const [range, setRange] = useState<[string, string]>(() => [addMonths(thisMonth, -2), thisMonth]);
  const [dim, setDim] = useState<Dim>("month");
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [needle, setNeedle] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [fromM, toM] = range;
  const from = `${fromM}-01`;
  // The whole of the last month, this one too — its meetings still to come show as upcoming.
  const to = lastDayOf(toM);
  const q = useQuery({
    queryKey: ["portal-reports", "mentors", "meetings-closed", from, to],
    queryFn: async () => (await api.get("/portal-reports/mentors/meetings", { params: { from, to } })).data.data as Report,
    retry: 1,
    staleTime: 60_000,
  });
  const data = q.data;
  const months = useMemo(() => monthsBetween(fromM, toM), [fromM, toM]);
  const setMonth = (i: 0 | 1, v: string) => {
    if (!v) return;
    setShowAll(false);
    setRange((r) => {
      const next: [string, string] = [...r];
      next[i] = v > thisMonth ? thisMonth : v;
      if (next[0] > next[1]) next[i === 0 ? 1 : 0] = next[i];
      // At most 13 months at a time (the report's 400 days).
      if (monthsBetween(next[0], next[1]).length > 13) next[i === 0 ? 1 : 0] = addMonths(next[i], i === 0 ? 12 : -12);
      return next;
    });
  };

  const all = useMemo(() => data?.meetings ?? [], [data]);
  const find = needle.trim().toLowerCase();
  const shown = useMemo(() => all.filter((m) =>
    (!filter.month || m.month === filter.month) && (!filter.mentor || keyOf(m, "mentor") === filter.mentor)
    && (!filter.source || m.source === filter.source) && (!filter.booker || keyOf(m, "booker") === filter.booker)
    && (!filter.status || m.status === filter.status)
    && (!filter.closed || (filter.closed === "yes" ? m.closed : filter.closed === "pending" ? m.pending : !m.closed && !m.pending))
    && (!find || `${m.client} ${m.title} ${m.mentor.name} ${m.bookedBy.name} ${m.bookedBy.email} ${m.closes.map((c) => `${c.client} ${c.code} ${c.course}`).join(" ")}`.toLowerCase().includes(find)),
  ), [all, filter, find]);
  const options = useMemo(() => {
    const of = (d: Dim) => {
      const seen = new Map<string, string>();
      for (const m of all) seen.set(keyOf(m, d), d === "booker" ? bookerLabel(m) : keyOf(m, d));
      return Array.from(seen.entries()).sort((a, b) => a[1].localeCompare(b[1]));
    };
    return { mentor: of("mentor"), source: of("source"), booker: of("booker") };
  }, [all]);
  const total = useMemo(() => tally(shown), [shown]);
  const groups = useMemo(() => {
    const by = new Map<string, Meeting[]>();
    for (const m of shown) { const k = keyOf(m, dim); by.set(k, [...(by.get(k) ?? []), m]); }
    const rows = Array.from(by.entries()).map(([key, list]) => ({
      key, label: dim === "month" ? monthLabel(key) : dim === "booker" ? bookerLabel(list[0]!) : key, list, t: tally(list),
      perMonth: new Map(months.map((mo) => [mo, tally(list.filter((m) => m.month === mo))])),
    }));
    return dim === "month" ? rows.sort((a, b) => a.key.localeCompare(b.key)) : rows.sort((a, b) => b.t.held - a.t.held || b.t.meetings - a.t.meetings);
  }, [shown, dim, months]);
  const others = useMemo(() => (data?.otherCloses ?? []).filter((o) => (!filter.month || o.month === filter.month)
    && (!filter.mentor || (o.mentor.name || o.mentor.email) === filter.mentor) && (!filter.source || o.portal === filter.source)), [data, filter]);

  const filtered = JSON.stringify(filter) !== JSON.stringify(NO_FILTER) || !!find;
  const toggle = (d: Dim, key: string) => { setShowAll(false); setFilter((f) => ({ ...f, [FILTER_OF[d]]: f[FILTER_OF[d]] === key ? "" : key })); };
  const list = showAll ? shown : shown.slice(0, 300);

  const exportXlsx = () => {
    if (!data) return;
    const head = (t: Tally): Cell[] => [t.meetings, t.held, t.cancelled, t.upcoming, t.closed, t.held ? Math.round((t.closed / t.held) * 1000) / 10 : null, t.pending, t.money.AED ?? 0, t.money.INR ?? 0];
    const H = ["Meetings", "Held", "Cancelled", "Upcoming", "Closed", "% closed of held", "Waiting approval", "Closed AED", "Closed INR"];
    const byMonth = monthsBetween(fromM, toM).map((mo) => [monthLabel(mo), ...head(tally(shown.filter((m) => m.month === mo)))]);
    const pivot = (d: Dim, title: string) => {
      const by = new Map<string, Meeting[]>();
      for (const m of shown) { const k = keyOf(m, d); by.set(k, [...(by.get(k) ?? []), m]); }
      const rows = Array.from(by.values()).map((l) => {
        const t = tally(l);
        return [d === "booker" ? l[0]!.bookedBy.name || l[0]!.bookedBy.email : keyOf(l[0]!, d), ...(d === "booker" ? [l[0]!.bookedBy.where] : []),
          ...months.flatMap((mo) => { const x = tally(l.filter((m) => m.month === mo)); return [x.held, x.closed]; }), ...head(t)] as Cell[];
      }).sort((a, b) => Number(b[b.length - 8]) - Number(a[a.length - 8]));
      return { name: title, rows: [[d === "booker" ? "Booked by" : d === "mentor" ? "Mentor (done by)" : "Portal", ...(d === "booker" ? ["From"] : []),
        ...months.flatMap((mo) => [`${monthLabel(mo)} held`, `${monthLabel(mo)} closed`]), ...H], ...rows], bold: [0], money: [] as number[] };
    };
    const meetingRows = shown.map((m) => {
      const ok = m.closes.filter((c) => c.status === "approved");
      const cs = ok.length ? ok : m.closes;
      return [dayOf(m.startsAt), monthLabel(m.month), m.mentor.name, m.mentor.email, m.bookedBy.name, m.bookedBy.email, m.source, m.bookedBy.role ?? "", m.client, m.kind,
        m.category.replace(/_/g, " "), m.course, STATUS[m.status][0], stageLabel(m.outcome?.stage), m.closed ? "Yes" : m.pending ? "Waiting approval" : "No",
        Array.from(new Set(cs.map((c) => HOW[c.how]))).join(", "), Array.from(new Set(cs.map((c) => c.portal))).join(", "), cs.map((c) => c.course).join(", "),
        cs.length ? cs.reduce((s, c) => s + (Number(c.amount) || 0), 0) : null, cs[0]?.currency ?? "", cs.some((c) => c.paid !== null) ? cs.reduce((s, c) => s + (Number(c.paid) || 0), 0) : null,
        cs.map((c) => dayOf(c.date)).join(", "), cs.map((c) => c.closer).join(", "), cs.map((c) => c.code).filter(Boolean).join(", "),
        [m.cancelReason ? `Cancelled: ${m.cancelReason}` : "", cs.some((c) => c.saidNoMeeting) ? "The close said no meeting" : ""].filter(Boolean).join("; ")] as Cell[];
    });
    const otherRows = others.map((o) => [dayOf(o.date), o.why === "no_calendar_meeting" ? "No meeting on the calendar" : "Its meeting is in other months", o.portal, o.mentor.name,
      o.meetingAt ? dayOf(o.meetingAt) : "", o.client, o.code, o.course, o.amount, o.currency, o.status === "approved" ? "Approved" : "Waiting approval", o.closer] as Cell[]);
    downloadXlsx(`mentor-meetings-${fromM}-to-${toM}`, [
      { name: "By month", rows: [["Month", ...H], ...byMonth, ["Total", ...head(total)]], bold: [0, byMonth.length + 1], money: [8, 9] },
      pivot("mentor", "By mentor"), pivot("source", "By portal"), pivot("booker", "By booked by"),
      { name: "Meetings", rows: [["Date", "Month", "Mentor (done by)", "Mentor email", "Booked by", "Booked by email", "Booked from", "Role", "Client", "Kind", "Category", "Course",
        "Status", "Outcome", "Closed", "How", "Closed in", "Course closed", "Amount", "Currency", "Paid at the close", "Closed on", "Closed by / CS", "Code", "Note"], ...meetingRows], bold: [0], money: [18, 20] },
      { name: "Closes, no meeting", rows: [["Date", "Why", "Portal", "Mentor named", "Meeting date", "Client", "Code", "Course", "Amount", "Currency", "Status", "Closed by / CS"], ...otherRows], bold: [0], money: [8] },
    ]);
  };

  if (q.error instanceof AxiosError && q.error.response?.status === 403) {
    return <Card><CardContent className="pt-6 text-sm text-muted-foreground">You do not have the Mentors report.</CardContent></Card>;
  }
  const notes: ReactNode[] = [];
  if (data && !data.sources.cs.ok) notes.push(<>CS Portal&apos;s closes aren&apos;t in: {data.sources.cs.error}. Its meetings show, not whether they closed.</>);
  for (const c of data?.sources.crms ?? []) if (!c.ok) notes.push(<>{c.name}&apos;s closes aren&apos;t in: {c.error}. Its meetings show as not closed.</>);
  const nameOnly = (data?.sources.crms ?? []).filter((c) => c.ok && !c.asksMeetingDoneBy).map((c) => c.name);
  if (nameOnly.length) notes.push(<>{nameOnly.join(", ")} never ask{nameOnly.length === 1 ? "s" : ""} &quot;Meeting done by&quot; at the close — matched by name only.</>);
  if (data?.truncated) notes.push(<>Too many meetings — only the latest 5,000 are here. Pick fewer months.</>);
  const cards: [string, ReactNode, string][] = [
    ["Meetings", total.meetings, `${total.cancelled} cancelled · ${total.upcoming} upcoming`],
    ["Held", total.held, "done, outcome filled or not"],
    ["Closed", <span key="c" className="text-emerald-500">{total.closed}</span>, `${pct(total.closed, total.held)} of held`],
    ["Not closed", total.held - Math.min(total.held, total.closed), "held, nothing came of it yet"],
    ["Waiting approval", total.pending, "CS Portal payment on it"],
    ["Closed value", <span key="v" className="text-base">{moneyText(total.money)}</span>, "CRM fee / CS Portal payment"],
  ];
  const head = "whitespace-nowrap px-3 py-3 font-semibold";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">Months</span>
        <Input type="month" value={fromM} max={toM} onChange={(e) => setMonth(0, e.target.value)} className="h-9 w-[10rem]" aria-label="From month" />
        <span className="text-muted-foreground">–</span>
        <Input type="month" value={toM} min={fromM} max={thisMonth} onChange={(e) => setMonth(1, e.target.value)} className="h-9 w-[10rem]" aria-label="To month" />
        <div className="flex flex-wrap gap-1">
          {([["This month", 0], ["Last 3 months", 2], ["Last 6 months", 5]] as const).map(([l, n]) => (
            <Button key={l} size="sm" variant={fromM === addMonths(thisMonth, -n) && toM === thisMonth ? "default" : "outline"} onClick={() => { setShowAll(false); setRange([addMonths(thisMonth, -n), thisMonth]); }}>{l}</Button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Dubai months</span>
          <Button variant="outline" size="sm" onClick={exportXlsx} disabled={!data || q.isFetching} title="Excel of what is shown — summaries, every meeting, closes with no meeting"><Download /> Excel</Button>
          <Button variant="outline" size="sm" onClick={() => q.refetch()} disabled={q.isFetching}><RefreshCw className={cn(q.isFetching && "animate-spin")} /> Refresh</Button>
        </div>
      </div>

      {q.isError ? (
        <Card className="border-amber-500/40 bg-amber-500/5"><CardContent className="flex gap-3 pt-6 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
          {message(q.error, q.error instanceof AxiosError && q.error.response?.status === 404 ? "Root's server is still on the previous version — this shows once it is updated." : "Could not load the meetings. Refresh in a moment.")}
        </CardContent></Card>
      ) : q.isLoading ? (
        <div className="flex justify-center py-16 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>
      ) : (
        <>
          {notes.map((n, i) => <p key={i} className="flex gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 px-4 py-2.5 text-sm"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" /><span>{n}</span></p>)}

          <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
            {cards.map(([l, v, sub]) => (
              <Card key={l} className="h-full"><CardContent className="p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{l}</p>
                <p className="mt-1 text-2xl font-bold">{v}</p>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</p>
              </CardContent></Card>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-1" role="group" aria-label="Summary">
              {DIMS.map(([k, l]) => <Button key={k} size="sm" variant={dim === k ? "default" : "outline"} onClick={() => setDim(k)}>{l}</Button>)}
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Select value={filter.source} onChange={(v) => setFilter((f) => ({ ...f, source: v }))} label="Portal"><option value="">Every portal</option>{options.source.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
              <Select value={filter.mentor} onChange={(v) => setFilter((f) => ({ ...f, mentor: v }))} label="Mentor"><option value="">Every mentor</option>{options.mentor.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
              <Select value={filter.booker} onChange={(v) => setFilter((f) => ({ ...f, booker: v }))} label="Booked by"><option value="">Anybody booked</option>{options.booker.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
              <Select value={filter.status} onChange={(v) => setFilter((f) => ({ ...f, status: v as Filter["status"] }))} label="Status"><option value="">Any status</option>{(Object.keys(STATUS) as Status[]).map((s) => <option key={s} value={s}>{STATUS[s][0]}</option>)}</Select>
              <Select value={filter.closed} onChange={(v) => setFilter((f) => ({ ...f, closed: v as Filter["closed"] }))} label="Closed"><option value="">Closed or not</option><option value="yes">Closed</option><option value="no">Not closed</option><option value="pending">Waiting approval</option></Select>
              {filtered && <button type="button" onClick={() => { setFilter(NO_FILTER); setNeedle(""); }} className="text-xs text-primary hover:underline">Show all</button>}
            </div>
          </div>

          <Card className="overflow-hidden"><CardContent className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                {dim === "month" ? (
                  <tr>{["Month", "Meetings", "Held", "Cancelled", "Upcoming", "Closed", "% closed", "Waiting approval", "Closed value"].map((h) => <th key={h} className={head}>{h}</th>)}</tr>
                ) : (
                  <tr>
                    <th className={head}>{DIMS.find((d) => d[0] === dim)![1].replace(/^By /, "")}</th>
                    {months.map((mo) => <th key={mo} className={cn(head, "text-center")} title="Closed / held that month">{monthLabel(mo)}<span className="block font-normal normal-case">closed / held</span></th>)}
                    {["Held", "Closed", "% closed", "Waiting", "Closed value"].map((h) => <th key={h} className={head}>{h}</th>)}
                  </tr>
                )}
              </thead>
              <tbody className="divide-y divide-border/40">
                {!groups.length && <tr><td colSpan={12} className="px-4 py-10 text-center text-muted-foreground">No meetings in these months.</td></tr>}
                {groups.map((g) => {
                  const on = filter[FILTER_OF[dim]] === g.key;
                  return (
                    <tr key={g.key} className={cn("cursor-pointer hover:bg-muted/40", on && "bg-muted/40")} onClick={() => toggle(dim, g.key)} title="Show these meetings below">
                      <td className="px-3 py-2.5 font-medium">{g.label}</td>
                      {dim === "month" ? <>
                        <td className="px-3 py-2.5">{g.t.meetings}</td><td className="px-3 py-2.5">{g.t.held}</td>
                        <td className="px-3 py-2.5 text-rose-500">{g.t.cancelled || "—"}</td><td className="px-3 py-2.5 text-sky-500">{g.t.upcoming || "—"}</td>
                        <td className="px-3 py-2.5 font-semibold text-emerald-500">{g.t.closed}</td><td className="px-3 py-2.5">{pct(g.t.closed, g.t.held)}</td>
                        <td className="px-3 py-2.5 text-amber-500">{g.t.pending || "—"}</td><td className="whitespace-nowrap px-3 py-2.5">{moneyText(g.t.money)}</td>
                      </> : <>
                        {months.map((mo) => { const x = g.perMonth.get(mo)!; return <td key={mo} className="px-3 py-2.5 text-center">{x.meetings ? <><span className="font-semibold text-emerald-500">{x.closed}</span><span className="text-muted-foreground"> / {x.held}</span></> : <span className="text-muted-foreground/50">—</span>}</td>; })}
                        <td className="px-3 py-2.5">{g.t.held}</td><td className="px-3 py-2.5 font-semibold text-emerald-500">{g.t.closed}</td>
                        <td className="px-3 py-2.5">{pct(g.t.closed, g.t.held)}</td><td className="px-3 py-2.5 text-amber-500">{g.t.pending || "—"}</td>
                        <td className="whitespace-nowrap px-3 py-2.5">{moneyText(g.t.money)}</td>
                      </>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </CardContent></Card>
          <p className="text-xs text-muted-foreground">
            Closed — CS Portal: its Converted (an approved course payment linked to the meeting, or naming the meeting&apos;s mentor after it). Sales CRMs: the close that
            picked the meeting as &quot;Meeting done by&quot; (asked since 18 Nov); a close before that is matched by name — the salesperson who booked it closed a client
            of that name within {data?.closeWindowDays ?? 60} days after it. Held = done, outcome filled or not. Closed value: the course fee of a CRM close, the payment of a CS Portal one.
          </p>

          <div>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium">{filtered ? "The meetings picked" : "Every meeting"} <span className="font-normal text-muted-foreground">· {shown.length}</span></p>
              <div className="relative ml-auto w-full max-w-xs">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={needle} onChange={(e) => setNeedle(e.target.value)} placeholder="Find a client, code, course…" className="h-9 pl-9" />
              </div>
            </div>
            <Card className="overflow-hidden"><CardContent className="max-h-[70vh] overflow-auto p-0">
              <table className="w-full text-sm">
                <thead className="sticky top-0 z-10 bg-muted text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                  <tr>{["When", "Done by", "Booked by", "Client", "Meeting", "Status", "Closed", "What closed"].map((h) => <th key={h} className={head}>{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-border/40">
                  {!shown.length && <tr><td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">No meetings to show.</td></tr>}
                  {list.map((m) => (
                    <tr key={m.id} className="align-top hover:bg-muted/30">
                      <td className="whitespace-nowrap px-3 py-2.5">{when(m.startsAt)}</td>
                      <td className="px-3 py-2.5">{m.mentor.name || "—"}<Muted>{m.mentor.email}</Muted></td>
                      <td className="px-3 py-2.5">{m.bookedBy.name || m.bookedBy.email || "—"}<Muted>{[m.source, m.bookedBy.role].filter(Boolean).join(" · ")}</Muted></td>
                      <td className="max-w-[14rem] px-3 py-2.5">{m.client || "—"}</td>
                      <td className="max-w-[14rem] px-3 py-2.5">{m.title}<Muted>{[m.kind, m.category.replace(/_/g, " "), m.course].filter(Boolean).join(" · ")}</Muted></td>
                      <td className="px-3 py-2.5">
                        <Pill tone={STATUS[m.status][1]} title={m.cancelReason || undefined}>{STATUS[m.status][0]}</Pill>
                        {m.outcome?.stage && <Muted>{stageLabel(m.outcome.stage)}</Muted>}
                      </td>
                      <td className="px-3 py-2.5">
                        {m.closed ? <Pill tone="bg-emerald-500/10 text-emerald-500">Yes</Pill> : m.pending ? <Pill tone="bg-amber-500/10 text-amber-500">Waiting approval</Pill> : <span className="text-muted-foreground">No</span>}
                      </td>
                      <td className="min-w-[14rem] px-3 py-2.5">
                        {m.closes.length ? m.closes.map((c, i) => (
                          <Fragment key={i}>
                            <span className={cn("block", i && "mt-1.5")}>{c.course || "—"} · <span className="font-medium">{c.currency} {num(c.amount)}</span>{c.paid !== null && c.paid !== c.amount ? <span className="text-muted-foreground"> ({c.currency} {num(c.paid)} paid)</span> : null}</span>
                            <Muted>{[c.portal, dayOf(c.date), c.closer, c.code].filter(Boolean).join(" · ")}</Muted>
                            <span className="mt-0.5 flex flex-wrap gap-1">
                              <Pill tone={c.how === "name" ? "bg-violet-500/10 text-violet-500" : "bg-muted text-muted-foreground"} title={HOW_TIP[c.how]}>{HOW[c.how]}</Pill>
                              {c.saidNoMeeting && <Pill tone="bg-amber-500/10 text-amber-500" title="The salesperson picked None at the close">close said no meeting</Pill>}
                            </span>
                          </Fragment>
                        )) : <span className="text-muted-foreground/50">—</span>}
                      </td>
                    </tr>
                  ))}
                  {!showAll && shown.length > list.length && (
                    <tr><td colSpan={8} className="px-4 py-3 text-center"><button type="button" onClick={() => setShowAll(true)} className="text-sm text-primary hover:underline">Show all {shown.length} (the first {list.length} are shown)</button></td></tr>
                  )}
                </tbody>
              </table>
            </CardContent></Card>
          </div>

          <div>
            <p className="mb-1 text-sm font-medium">Closes naming a mentor with no meeting in these months <span className="font-normal text-muted-foreground">· {others.length}</span></p>
            <p className="mb-2 text-xs text-muted-foreground">CS Portal course payments that name a &quot;Meeting Conducted By&quot; mentor but no meeting on the calendar, and CRM closes whose picked meeting was in other months.</p>
            <Card className="overflow-hidden"><CardContent className="max-h-[50vh] overflow-auto p-0">
              <table className="w-full text-sm">
                <thead className="sticky top-0 z-10 bg-muted text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                  <tr>{["Date", "Mentor named", "Portal", "Client", "Course", "Amount", "Why"].map((h) => <th key={h} className={head}>{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-border/40">
                  {!others.length && <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">None.</td></tr>}
                  {others.map((o, i) => (
                    <tr key={i} className="hover:bg-muted/30">
                      <td className="whitespace-nowrap px-3 py-2.5">{dayOf(o.date)}</td>
                      <td className="px-3 py-2.5">{o.mentor.name || o.mentor.email || "—"}</td>
                      <td className="px-3 py-2.5">{o.portal}<Muted>{o.closer}</Muted></td>
                      <td className="px-3 py-2.5">{o.client || "—"}<Muted>{o.code}</Muted></td>
                      <td className="px-3 py-2.5">{o.course || "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2.5">{o.currency} {num(o.amount)}{o.status === "pending" && <Muted>waiting approval</Muted>}</td>
                      <td className="px-3 py-2.5 text-muted-foreground">{o.why === "no_calendar_meeting" ? "No meeting on the calendar" : `Its meeting was ${o.meetingAt ? dayOf(o.meetingAt) : "in other months"}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent></Card>
          </div>
        </>
      )}
    </div>
  );
}
