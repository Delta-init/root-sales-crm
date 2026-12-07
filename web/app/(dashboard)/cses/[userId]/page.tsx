"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { AlertTriangle, ArrowLeft, ArrowUpCircle, CalendarClock, CircleDollarSign, Coins, Gift, GraduationCap, HandCoins, PhoneCall, UserX, Wallet } from "lucide-react";
import { AxiosError } from "axios";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CseStatCard } from "@/components/cses/CseStatCard";
import { AED_PER_USD, FundingTable, money, moneyOfUsd } from "@/components/cses/CseFunding";
import { RangePicker, resolveRange, REPORT_TZ_LABEL, type Range, type RangeKey } from "@/components/reports/RangePicker";
import { api } from "@/lib/axios";
import { cn } from "@/lib/utils";
import type { CseDetail, EnrolmentFlow, MoneyByCurrency } from "@/lib/types";
import { CseEnrolments } from "@/components/pending/EnrolmentFlow";
import { MeetingsBookedCard } from "@/components/mentors/MeetingsBookedCard";
import { PersonCallsCard } from "@/components/calls/PersonCallsCard";
import { PersonPocketCard } from "@/components/pocket/PersonPocketCard";

/**
 * One CSE (the user, 2026-10-11): their figures and the lists behind them —
 * today's and overdue follow-ups, instalments due and overdue, bonuses waiting,
 * students not onboarded, and the period's deposits, commission and course
 * upgrades (2026-10-11). Gulf time.
 */

const moneyList = (m: MoneyByCurrency) =>
  Object.entries(m).filter(([, v]) => v).map(([c, v]) => `${c} ${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`).join(" · ") || "—";
const gst = (iso: string | null, withTime = false) => {
  if (!iso) return "—";
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00+04:00`) : new Date(iso);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dubai", day: "2-digit", month: "short", year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", hour12: true } : {}),
  }).format(d) + (withTime ? " GST" : "");
};
const UPGRADE_STATUS: Record<string, string> = { open: "In progress", done: "Paid in full", cancelled: "Cancelled" };
const STAGE: Record<string, string> = {
  sent_back: "Sent back to the CSE", needs_call: "Needs call + MT5", with_finance: "With finance", waiting_broker: "Waiting for broker admin",
};

export default function CsePage() {
  const { userId } = useParams<{ userId: string }>();
  const [range, setRange] = useState<RangeKey>("month");
  const [custom, setCustom] = useState<Range>({});
  const period = resolveRange(range, custom);
  const q = useQuery({
    queryKey: ["cse", userId, period],
    queryFn: async () => (await api.get(`/cses/${userId}`, { params: period })).data.data as CseDetail,
  });
  const d = q.data;
  /** A card opens its breakdown: the list for it below, brought into view and lit for a moment (2026-10-14). */
  const show = (id: string) => () => {
    const el = document.getElementById(`section-${id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.add("ring-2", "ring-primary");
    setTimeout(() => el.classList.remove("ring-2", "ring-primary"), 1600);
  };
  // The sales CRMs' enrolments waiting on them (2026-10-14), matched by name.
  const flow = useQuery({
    queryKey: ["pending-enrolments"],
    queryFn: async () => (await api.get("/pending/enrolments")).data.data as EnrolmentFlow,
    refetchInterval: 3 * 60_000,
  });
  // Their money in their currency (2026-10-14): AED, or INR for a Bangalore team's CSE — as CS Portal shows it them.
  const loc = d?.person.location ?? "dubai";
  const inLocal = (aedAmount: number) => money(aedAmount, loc);
  const inLocalUsd = (usdAmount: number) => moneyOfUsd(usdAmount, loc);
  const student = (r: { studentId: string; student: string; code?: string }) => {
    const label = <>{r.student || "—"}{r.code ? <span className="ml-1 text-xs text-muted-foreground">{r.code}</span> : null}</>;
    return d?.studentLink && r.studentId
      ? <a href={`${d.studentLink}${r.studentId}`} target="_blank" rel="noreferrer" className="font-medium hover:underline">{label}</a>
      : <span className="font-medium">{label}</span>;
  };

  return (
    <div className="space-y-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2"><Link href="/cses"><ArrowLeft /> CSEs</Link></Button>
      {q.isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : q.isError || !d ? (
        <Card className="border-rose-500/40 bg-rose-500/5">
          <CardContent className="flex gap-3 pt-6 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
            {(q.error as AxiosError<{ message?: string }>)?.response?.data?.message ?? "Could not load this CSE. Refresh in a moment."}
          </CardContent>
        </Card>
      ) : (
        <>
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className={cn("text-2xl font-bold", !d.person.active && "text-muted-foreground")}>
                {d.person.name}{!d.person.active && <span className="ml-2 text-base font-normal">(left)</span>}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">{d.person.email}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Badge variant="secondary">CS Portal</Badge>
                {d.person.team && <Badge variant="outline">{d.person.team}</Badge>}
                {d.person.location === "bangalore" && <Badge variant="outline" className="border-amber-500/40 text-amber-500">Bangalore · money in INR</Badge>}
              </div>
            </div>
            <div className="flex flex-col items-end gap-1">
              <RangePicker value={range} custom={custom} onChange={(k, c) => { setRange(k); if (c) setCustom(c); }} />
              <span className="text-xs text-muted-foreground">Deposits, commission and upgrades in the period · the rest as of now · {REPORT_TZ_LABEL}</span>
            </div>
          </motion.div>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <CseStatCard icon={CircleDollarSign} accent="emerald" title="Total deposits" onClick={show("deposits")} value={inLocal(d.summary.deposits.aed ?? d.summary.deposits.usd * AED_PER_USD)} hint={`${d.summary.deposits.count} in the period`} delay={0.05} />
            <CseStatCard icon={Coins} accent="cyan" title="Commission earned" onClick={show("commission")} value={inLocalUsd(d.summary.commissionUsd)} hint="credited in the period" delay={0.1} />
            <CseStatCard icon={ArrowUpCircle} accent="violet" title="Course upgrades" onClick={show("upgrades")} value={d.summary.upgrades ? String(d.summary.upgrades.count) : "—"}
              hint={d.summary.upgrades ? `started · ${inLocal(d.summary.upgrades.paidAed)} paid in the period` : "after CS Portal's update"} delay={0.15} />
            <CseStatCard icon={GraduationCap} title="Students" value={String(d.summary.students)} hint="theirs now, Common CS too" delay={0.2} />
            <CseStatCard icon={PhoneCall} title="Follow-ups today" onClick={show("followups")} value={String(d.summary.followupsToday)}
              hint={d.summary.followupsOverdue ? `${d.summary.followupsOverdue} overdue` : "none overdue"} alert={!!d.summary.followupsOverdue} delay={0.25} />
            <CseStatCard icon={CalendarClock} accent="amber" title={`Due in ${d.upcomingDays} days`} onClick={show("dues")} value={String(d.summary.upcoming.count)}
              hint={`${moneyList(d.summary.upcoming.amount)}${d.summary.overdueDues.count ? ` · ${d.summary.overdueDues.count} overdue` : ""}`}
              alert={!!d.summary.overdueDues.count} delay={0.3} />
            <CseStatCard icon={Wallet} accent="amber" title="Balance due" onClick={show("dues")} value={moneyList(d.summary.balance.amount)} hint={`${d.summary.balance.students} students owing`} delay={0.35} />
            <CseStatCard icon={Gift} accent="rose" title="Bonus due" onClick={show("bonus")} value={inLocalUsd(d.summary.bonus.usd)}
              hint={`${d.summary.bonus.clients} clients · ${d.summary.bonus.needsCall} need a call · ${d.summary.bonus.withFinance} with finance · ${d.summary.bonus.waitingBroker} with a broker admin`} delay={0.4} />
            <CseStatCard icon={UserX} accent="amber" title="Not onboarded" onClick={show("notOnboarded")} value={String(d.summary.notOnboarded)}
              hint={d.summary.notOnboardedLate ? `${d.summary.notOnboardedLate} waiting 6h+` : "none waiting 6h+"} alert={!!d.summary.notOnboardedLate} delay={0.45} />
            {d.summary.funding && (
              <CseStatCard icon={HandCoins} accent="violet" title="Funding requests waiting" onClick={show("funding")} value={String(d.summary.funding.pending)}
                hint={`${inLocal(d.summary.funding.pendingAed)} — ${d.summary.funding.withFinance} with finance · ${d.summary.funding.waitingBroker} broker admin · ${d.summary.funding.sentBack} sent back`}
                alert={!!d.summary.funding.sentBack} delay={0.5} />
            )}
          </div>

          {flow.data && (
            <Card id="section-enrolments" className="scroll-mt-24 transition-shadow">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base"><UserX className="h-4 w-4" /> Enrolments waiting on them</CardTitle>
                <p className="text-xs text-muted-foreground">Sales CRM closes whose next step is theirs — the welcome, the MT5 to log — or with a broker admin for their bonus.</p>
              </CardHeader>
              <CardContent><CseEnrolments flow={flow.data} only={d.person.name} /></CardContent>
            </Card>
          )}

          {d.funding && (
            <Card id="section-funding" className="scroll-mt-24 transition-shadow">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base"><HandCoins className="h-4 w-4" /> Funding requests</CardTitle>
                <p className="text-xs text-muted-foreground">Theirs still waiting, from any date, and those raised in the period — with the commission each earned, and their own share.</p>
              </CardHeader>
              <CardContent>
                <FundingTable rows={d.funding.rows} total={d.funding.total} showCs={false} location={loc}
                  studentHref={(id) => (d.studentLink && id ? `${d.studentLink}${id}` : null)} />
              </CardContent>
            </Card>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <Section id="followups" title={`Follow-ups — today and overdue · ${d.followups.length}`} empty="No follow-ups due." rows={d.followups.length}>
              <thead><tr><Th>Student</Th><Th>Stage</Th><Th>Due</Th></tr></thead>
              <tbody>{d.followups.map((f, i) => (
                <tr key={i} className="border-b border-border/20 last:border-0">
                  <Td>{student(f)}<div className="text-xs text-muted-foreground">{f.title}</div></Td>
                  <Td>{f.stage}</Td>
                  <Td className={f.overdue ? "text-rose-500" : ""}>{f.overdue ? `Overdue · ${gst(f.due)}` : "Today"}</Td>
                </tr>
              ))}</tbody>
            </Section>

            <Section id="dues" title={`Instalments and balances · ${d.dues.length}`} empty="Nobody owes anything." rows={d.dues.length}>
              <thead><tr><Th>Student</Th><Th right>Balance</Th><Th>Next due</Th></tr></thead>
              <tbody>{d.dues.map((x, i) => (
                <tr key={i} className="border-b border-border/20 last:border-0">
                  <Td>{student(x)}<div className="text-xs text-muted-foreground">{x.course}</div></Td>
                  <Td right>{x.currency} {x.balance.toLocaleString("en-US", { maximumFractionDigits: 2 })}</Td>
                  <Td className={x.state === "overdue" ? "text-rose-500" : x.daysLeft !== null && x.daysLeft <= d.upcomingDays ? "text-amber-500" : "text-muted-foreground"}>
                    {x.nextDueOn ? `${gst(x.nextDueOn)} · ${x.state === "overdue" ? `${-(x.daysLeft ?? 0)} days overdue` : x.daysLeft === 0 ? "today" : `in ${x.daysLeft} days`}` : "No date yet"}
                  </Td>
                </tr>
              ))}</tbody>
            </Section>

            <Section id="bonus" title={`Bonus due · ${d.bonus.length} clients`} empty="No bonuses waiting." rows={d.bonus.length}>
              <thead><tr><Th>Client</Th><Th right>Bonus</Th><Th>Where it waits</Th></tr></thead>
              <tbody>{d.bonus.map((x, i) => (
                <tr key={i} className="border-b border-border/20 last:border-0">
                  <Td>{student(x)}</Td>
                  <Td right>{inLocalUsd(x.usd)}{x.count > 1 ? <span className="ml-1 text-xs text-muted-foreground">({x.count})</span> : null}</Td>
                  <Td>{STAGE[x.stage] ?? x.stage}</Td>
                </tr>
              ))}</tbody>
            </Section>

            <Section id="notOnboarded" title={`Not onboarded · ${d.notOnboarded.length}`} empty="Everyone is onboarded." rows={d.notOnboarded.length}>
              <thead><tr><Th>Student</Th><Th>Waiting since</Th></tr></thead>
              <tbody>{d.notOnboarded.map((x, i) => (
                <tr key={i} className="border-b border-border/20 last:border-0">
                  <Td>{student(x)}</Td>
                  <Td className={x.late ? "text-rose-500" : ""}>{gst(x.since, true)}{x.late ? " · 6h+" : ""}</Td>
                </tr>
              ))}</tbody>
            </Section>

            <Section id="deposits" title={`Deposits in the period · ${inLocal(d.summary.deposits.aed ?? d.summary.deposits.usd * AED_PER_USD)}`} empty="No deposits in this period." rows={d.deposits.length}>
              <thead><tr><Th>Student</Th><Th right>Amount</Th><Th>Approved</Th></tr></thead>
              <tbody>{d.deposits.map((x, i) => (
                <tr key={i} className="border-b border-border/20 last:border-0">
                  <Td>{student(x)}</Td><Td right>{inLocal(x.aed ?? x.usd * AED_PER_USD)}</Td><Td>{gst(x.at, true)}</Td>
                </tr>
              ))}</tbody>
            </Section>

            {d.upgrades && (
              <Section id="upgrades" title={`Course upgrades · ${d.upgrades.length}`} empty="No course upgrades started or paid on in this period." rows={d.upgrades.length}>
                <thead><tr><Th>Student</Th><Th right>Paid in period</Th><Th>Started</Th></tr></thead>
                <tbody>{d.upgrades.map((x, i) => (
                  <tr key={i} className="border-b border-border/20 last:border-0">
                    <Td>{student(x)}<div className="text-xs text-muted-foreground">
                      {[x.course, x.plan === "full" ? "full payment" : "instalments", UPGRADE_STATUS[x.status] ?? x.status].filter(Boolean).join(" · ")}
                    </div></Td>
                    <Td right>{inLocal(x.paidAed)}<div className="text-xs text-muted-foreground">of {inLocal(x.dueAed)}</div></Td>
                    <Td>{gst(x.at)}{x.startedBy && <div className="text-xs text-muted-foreground">by {x.startedBy}</div>}</Td>
                  </tr>
                ))}</tbody>
              </Section>
            )}

            <Section id="commission" title={`Commission in the period · ${inLocalUsd(d.summary.commissionUsd)}`} empty="No commission credited in this period." rows={d.commission.length}>
              <thead><tr><Th>Student</Th><Th right>Commission</Th><Th>Credited</Th></tr></thead>
              <tbody>{d.commission.map((x, i) => (
                <tr key={i} className="border-b border-border/20 last:border-0">
                  <Td>{student(x)}<div className="text-xs text-muted-foreground">{[x.type, x.level ? `level ${x.level}` : "", x.status].filter(Boolean).join(" · ")}</div></Td>
                  <Td right>{inLocalUsd(x.usd)}</Td><Td>{gst(x.at, true)}</Td>
                </tr>
              ))}</tbody>
            </Section>
          </div>

          {/* Their 3CX calls in the period, from CS Portal (2026-11-18). */}
          <PersonCallsCard portal="commission" userId={userId} period={period} />

          {/* Their Pocket recordings in the period (2026-12-07): root admins only — the card draws nothing for anybody else. */}
          <PersonPocketCard portal="commission" userId={userId} email={d.person.email} period={period} />

          {/* The meetings they booked with the mentors, how each went, and the notes (2026-11-18). */}
          <MeetingsBookedCard email={d.person.email} period={period} />
        </>
      )}
    </div>
  );
}

function Section({ id, title, empty, rows, children }: { id?: string; title: string; empty: string; rows: number; children: ReactNode }) {
  return (
    <Card id={id ? `section-${id}` : undefined} className="scroll-mt-24 transition-shadow">
      <CardHeader className="pb-3"><CardTitle className="text-base">{title}</CardTitle></CardHeader>
      <CardContent className="max-h-[420px] overflow-auto">
        {rows === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p> : <table className="w-full text-sm">{children}</table>}
      </CardContent>
    </Card>
  );
}
const Th = ({ children, right }: { children: ReactNode; right?: boolean }) => (
  <th className={cn("border-b border-border/40 pb-2 pr-2 text-xs font-medium text-muted-foreground", right ? "text-right" : "text-left")}>{children}</th>
);
const Td = ({ children, right, className }: { children: ReactNode; right?: boolean; className?: string }) => (
  <td className={cn("py-2 pr-2 align-top", right && "text-right tabular-nums", className)}>{children}</td>
);
