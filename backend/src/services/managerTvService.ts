import { callTarget, resolveTarget } from "../lib/targetClient.js";
import { crmsMonthToDay, FIRST_TV_MONTH, isPastTvMonth, monthToDay, salesTv, salesTvMonth, type SalesTvOptions } from "./salesTvService.js";
import { hiddenIdsFor } from "./tvHideService.js";
import { oldBooksNoCrmUser, type OldBooksLine } from "./oldBooksService.js";

/*
 * Manager TV (the user, 2026-10-23): "same as the Sales TV, only a new card for the CS, exactly like the CS
 * leaderboard" — Dubai Sales, Draw and Remote as the Sales TV has them (salesTvService.ts, its own cache), with the
 * team leaders, Sales Managers and Super Admins the Sales TV hides (and no On break / Latest closes cards), and a
 * fourth card: the CS team, as CS Portal's own CS leaderboard / CS TV ranks it — each CS by the course
 * payments they collected this month (approved, AED), with today's and how many, their HRMS photos and teams.
 *
 * The CS figures are CS Portal's open CS board (GET /api/public/cs-tv?location=dubai — the one behind its
 * /cs/dubai TV link: names, teams and amounts, never a student or an email), asked at most every 20 seconds
 * however many screens there are. A course payment approved since the screen opened is announced like a sale
 * ("CS payment"): it joins the closes with crm "cs".
 *
 * Asked with `real=1` (2026-11-14): the board without the amounts typed for the CS TV (the CS TV amounts page,
 * csTvAmountsService.ts) — managers read what was collected. A CS Portal server from before that takes no notice.
 *
 * The header's second pill (the user, 2026-12-15, picked from drawings: "a second pill beside the first" — "By the
 * 14th · Nov AED 310K · Best AED 402K Oct"): `byDay`, what each earlier month had reached by the end of today's date,
 * counted as the header counts this month. The screen shows last month's and the best of them. See "The earlier
 * months by this day" below.
 */

const CODE = "commission";
const CS_LOCATION = "dubai";
const EVERY_MS = 20_000;
const TIMEOUT_MS = 8_000;
const WAIT_MS = 3_000;
const KEEP_MS = 2 * 3_600_000;
/**
 * Not listed on the Manager TV (the user, 2026-10-31: "hide dilshad from the managers tv") — his money still counts in
 * the Remote card's total and the header's (salesTv `hide`). MANAGER_TV_HIDE (names or emails, comma-separated)
 * replaces the list on a server.
 */
const hidden = () => (process.env.MANAGER_TV_HIDE ?? "dilshad").split(",").map((v) => v.trim()).filter(Boolean);

interface CsPerson {
  id: string; name: string; team_id?: string; team: string; month_aed: number; today_aed: number;
  payments: number; today_payments: number; photo: string | null; rank?: number;
}
interface CsPayment { id: string; cs: string; team: string; aed: number; product: string; at: string }
interface CsAnswer {
  location?: string; month?: string; generated_at?: string;
  cs?: CsPerson[];
  teams?: Array<{ id?: string; team: string; month_aed: number; today_aed: number; payments: number; cs_count: number }>;
  totals?: { month_aed: number; today_aed: number; payments: number };
  recent?: CsPayment[];
}

const state: {
  data: CsAnswer | null; at: number; askedAt: number; error: string | null; inflight: Promise<void> | null;
  /** Each payment, and when Root first saw it — a screen asks only for what is new since its last answer. */
  seen: Map<string, { p: CsPayment; seenAt: string }>;
} = { data: null, at: 0, askedAt: 0, error: null, inflight: null, seen: new Map() };

const within = (p: Promise<unknown>, ms: number) => Promise.race([p, new Promise((ok) => setTimeout(ok, ms))]);

async function refreshCs(now: number): Promise<void> {
  if (state.inflight) return state.inflight;
  if (now - state.askedAt < EVERY_MS) return;
  state.askedAt = now;
  state.inflight = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const target = await resolveTarget(CODE);
      const res = await fetch(`${target.base}/api/public/cs-tv?location=${CS_LOCATION}&real=1`, { signal: controller.signal });
      const body = (await res.json().catch(() => ({}))) as CsAnswer & { error?: string; message?: string };
      if (res.status === 404) throw new Error("CS Portal's server needs updating — it has no CS board yet");
      if (!res.ok || !Array.isArray(body.cs)) throw new Error(body.error ?? body.message ?? `CS Portal answered ${res.status}`);
      state.data = body;
      state.at = Date.now();
      state.error = null;
      const seenAt = new Date().toISOString();
      for (const p of body.recent ?? []) if (p?.id && !state.seen.has(p.id)) state.seen.set(p.id, { p, seenAt });
      for (const [id, s] of state.seen) if (Date.now() - Date.parse(s.p.at) > KEEP_MS) state.seen.delete(id);
    } catch (err) {
      state.error = (err as Error)?.name === "AbortError" ? "CS Portal didn't answer in time" : (err as Error)?.message || "CS Portal can't be reached";
    } finally {
      clearTimeout(timer);
      state.inflight = null;
    }
  })();
  return state.inflight;
}

const validIso = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));

/** The CS card. A public screen gets a plain sentence for an error, never Root's own. */
function csCard(pub: boolean, from: { data: CsAnswer | null; error: string | null; at: number } = state) {
  const d = from.data;
  const status = from.error ? "error" : d ? "ok" : "loading";
  return {
    code: "cs",
    // The CS team on the Manager TV (the user, 2026-11-06).
    name: "Team Mafia",
    status,
    error: from.error ? (pub ? "The CS figures can't be reached right now." : from.error) : null,
    month: d?.month ?? null,
    updatedAt: from.at ? new Date(from.at).toISOString() : null,
    people: (d?.cs ?? []).map((p) => ({
      id: p.id, name: p.name, team: p.team, monthAed: p.month_aed, todayAed: p.today_aed,
      payments: p.payments, todayPayments: p.today_payments, photoUrl: p.photo ?? null,
    })),
    teams: (d?.teams ?? []).map((t) => ({ team: t.team, monthAed: t.month_aed, todayAed: t.today_aed, payments: t.payments, csCount: t.cs_count })),
    totals: { monthAed: d?.totals?.month_aed ?? 0, todayAed: d?.totals?.today_aed ?? 0, payments: d?.totals?.payments ?? 0 },
  };
}

/** The CS payments as closes — the board announces and lists them with the sales. */
function csCloses(since: number | null) {
  return [...state.seen.values()]
    .filter((s) => since === null || Date.parse(s.seenAt) > since)
    .map(({ p, seenAt }) => ({
      key: `cs:${p.id}`, id: p.id, crm: "cs", crmName: "Team Mafia", closer: p.cs, courses: p.product ? [p.product] : [],
      amount: p.aed, academy: "dubai" as const, currency: "AED" as const, at: p.at, seenAt, kind: "cs_payment" as const,
    }));
}

/** A month gone by: CS Portal's board for it, asked once and kept a few minutes. */
const csPast = new Map<string, { data: CsAnswer | null; error: string | null; at: number }>();
async function csMonth(month: string): Promise<{ data: CsAnswer | null; error: string | null; at: number }> {
  const had = csPast.get(month);
  if (had && !had.error && Date.now() - had.at < 5 * 60_000) return had;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let out: { data: CsAnswer | null; error: string | null; at: number };
  try {
    const target = await resolveTarget(CODE);
    const res = await fetch(`${target.base}/api/public/cs-tv?location=${CS_LOCATION}&month=${month}&real=1`, { signal: controller.signal });
    const body = (await res.json().catch(() => ({}))) as CsAnswer & { error?: string; message?: string };
    if (!res.ok || !Array.isArray(body.cs)) throw new Error(body.error ?? body.message ?? `CS Portal answered ${res.status}`);
    // A CS Portal from before the month switch answers with this month: not shown as if it were the one asked for.
    if (body.month !== month) throw new Error("CS Portal's server needs updating to show a past month");
    out = { data: { ...body, recent: [] }, error: null, at: Date.now() };
  } catch (err) {
    out = { data: null, error: (err as Error)?.name === "AbortError" ? "CS Portal didn't answer in time" : (err as Error)?.message || "CS Portal can't be reached", at: 0 };
  } finally {
    clearTimeout(timer);
  }
  csPast.set(month, out);
  return out;
}

/** The old-books line, waited for a few seconds at most: a slow finance never holds the screen (asked again next time). */
const OB_WAITING: OldBooksLine = { monthAed: 0, rows: [], status: "error", error: "Finance didn't answer in time" };
const oldBooksWithin = (month: string) => Promise.race([oldBooksNoCrmUser(month), new Promise<OldBooksLine>((ok) => setTimeout(() => ok(OB_WAITING), WAIT_MS))]);

/** This month in Dubai, YYYY-MM. */
const dubaiMonth = () => new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 7);

// ── The earlier months by this day (the user, 2026-12-15) ────────────────────────────────────────────────────────────

/*
 * What each earlier month had reached by the end of today's date — the 1st to the 14th of November on 14 December —
 * counted as the header counts this month: the three CRMs' people (salesTvService crmsMonthToDay), the CS team's
 * course payments by the moment each was approved (CS Portal's /service/cs-tv-payments, the list behind the Excel
 * export), and the old-books line by the day paid. Whole Dubai days: a day is all the CRMs and finance keep of a
 * payment.
 *
 * Months gone by hardly change, so they are counted at most every half hour (every five minutes while a part can't be
 * read) and a screen waits for them only while there is nothing to show yet. A month with a part that can't be read
 * carries no figure — the one already counted for this day stands, else none: never a total with a piece missing. The
 * last twelve months at most, none before the TVs' first (October 2026).
 */
const BY_DAY_MS = 30 * 60_000;
const BY_DAY_RETRY_MS = 5 * 60_000;
const BY_DAY_WAIT_MS = 1_500;
const BY_DAY_MONTHS = 12;

export interface TvByDay { day: number; months: Array<{ month: string; aed: number | null }> }
const byDay: { key: string | null; value: TvByDay | null; askedAt: number; inflight: Promise<void> | null } = { key: null, value: null, askedAt: 0, inflight: null };

/** Today in Dubai: its month and its date. */
const dubaiDate = (nowMs = Date.now()) => { const g = new Date(nowMs + 4 * 3_600_000); return { month: g.toISOString().slice(0, 7), day: g.getUTCDate() }; };

/** The months before `month` the TVs can show, oldest first — the last `count`, none before FIRST_TV_MONTH. */
export function monthsBefore(month: string, count = BY_DAY_MONTHS): string[] {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const out: string[] = [];
  for (let i = count; i >= 1; i--) {
    const v = new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7);
    if (v >= FIRST_TV_MONTH) out.push(v);
  }
  return out;
}

/** CS Portal writes a moment as a date's own text ("Sat Nov 14 2026 12:06:55 GMT+0000 (Coordinated Universal Time)"). */
const momentOf = (v: unknown) => {
  const t = Date.parse(String(v ?? ""));
  return Number.isNaN(t) ? Date.parse(String(v ?? "").replace(/\s*\(.*\)\s*$/, "")) : t;
};

/** The CS team's course payments of a month approved before `to`, AED — null when CS Portal can't say. */
export async function csMonthToDay(month: string, to: Date): Promise<number | null> {
  try {
    const target = await resolveTarget(CODE);
    const data = await callTarget<{ payments?: Array<{ aed?: number; at?: string }> }>(
      target, `/cs-tv-payments?location=${CS_LOCATION}&month=${month}`, { method: "GET", verb: "share its CS payments" },
    );
    if (!Array.isArray(data?.payments)) return null;
    let cents = 0;
    for (const p of data.payments) {
      const at = momentOf(p.at);
      // A moment that can't be read: no figure rather than one with payments missing.
      if (Number.isNaN(at)) return null;
      if (at < to.getTime()) cents += Math.round((Number(p.aed) || 0) * 100);
    }
    return cents / 100;
  } catch {
    return null;
  }
}

/** What of an old-books month had been paid by the end of a day of it. */
export function oldBooksToDay(rows: OldBooksLine["rows"], month: string, day: number): number {
  const last = `${month}-${String(Math.min(31, Math.max(1, Math.floor(day)))).padStart(2, "0")}`;
  return Math.round(rows.filter((r) => r.paidOn.slice(0, 7) === month && r.paidOn <= last).reduce((a, r) => a + r.amount * 100, 0)) / 100;
}

/** A total from its parts — none when any part is unknown. */
export function byDayTotal(parts: Array<number | null>): number | null {
  let cents = 0;
  for (const p of parts) {
    if (p === null) return null;
    cents += Math.round(p * 100);
  }
  return cents / 100;
}

const BY_DAY_READ = { crms: crmsMonthToDay, cs: csMonthToDay, oldBooks: oldBooksNoCrmUser };

/**
 * One month's money by the end of a day of it, as the header counts a month: the CRMs', the CS team's and the
 * old-books line. A CRM unknown: the month has no figure whatever the rest says, so nobody else is asked.
 */
export async function monthToDayTotal(month: string, day: number, read: typeof BY_DAY_READ = BY_DAY_READ): Promise<number | null> {
  const sales = byDayTotal(Object.values(await read.crms(month, day)));
  if (sales === null) return null;
  const [cs, ob] = await Promise.all([read.cs(month, monthToDay(month, day).to), read.oldBooks(month)]);
  return byDayTotal([sales, cs, ob.status === "ok" ? oldBooksToDay(ob.rows, month, day) : null]);
}

function refreshByDay(now: number): Promise<void> {
  if (byDay.inflight) return byDay.inflight;
  const { month, day } = dubaiDate(now);
  const key = `${month}:${day}`;
  // A new day: yesterday's figures are never shown as today's.
  if (byDay.key !== key) { byDay.key = key; byDay.value = null; byDay.askedAt = 0; }
  const whole = byDay.value !== null && byDay.value.months.every((m) => m.aed !== null);
  if (byDay.askedAt && now - byDay.askedAt < (whole ? BY_DAY_MS : BY_DAY_RETRY_MS)) return Promise.resolve();
  byDay.askedAt = now;
  byDay.inflight = (async () => {
    const had = new Map((byDay.value?.months ?? []).map((m) => [m.month, m.aed]));
    const months: TvByDay["months"] = [];
    // One month after another: the CRMs' databases are never asked for a year at once.
    for (const m of monthsBefore(month)) {
      const aed = await monthToDayTotal(m, day).catch(() => null);
      // Unreadable this time: the figure already counted for this day stands.
      months.push({ month: m, aed: aed ?? had.get(m) ?? null });
    }
    // Midnight passed meanwhile: these are yesterday's — the next screen has them counted again.
    if (byDay.key === key) byDay.value = { day, months };
  })().catch(() => undefined).finally(() => { byDay.inflight = null; });
  return byDay.inflight;
}

/** The earlier months by today's date, once counted for today. */
function byDayNow(): TvByDay | null {
  const { month, day } = dubaiDate();
  return byDay.value && byDay.key === `${month}:${day}` ? byDay.value : null;
}

/**
 * The old-books line (2026-11-25, oldBooksService.ts): finance's old books no CRM counts, in the header's total. A
 * public screen gets the salesperson and the amount, not the invoice, and a plain sentence for an error.
 */
function oldBooksCard(line: OldBooksLine, pub: boolean) {
  return {
    name: "Old books — no CRM user",
    status: line.status,
    error: line.error ? (pub ? "The old-books figures can't be reached right now." : line.error) : null,
    monthAed: line.monthAed,
    rows: line.rows.map((r) => ({ salesperson: r.salesperson, amount: r.amount, paidOn: r.paidOn, ...(pub ? {} : { invoiceNumber: r.invoiceNumber }) })),
  };
}

/**
 * The whole Manager TV: the Sales TV's answer, the CS card, and the CS payments among the closes. With `month` (a
 * month gone by, 2026-11-01: "switch months"), that month's standings as it ended — no closes, nothing of today.
 */
export async function managerTv(opts: SalesTvOptions & { month?: unknown } = {}) {
  // The people ticked off the Manager TV on its Root page (2026-12-09), with MANAGER_TV_HIDE's.
  const hideIds = await hiddenIdsFor("manager-tv");
  if (isPastTvMonth(opts.month)) {
    const [sales, cs, ob] = await Promise.all([salesTvMonth(opts.month, { ...opts, withBosses: true, hide: hidden(), hideIds }), csMonth(opts.month), oldBooksWithin(opts.month)]);
    return { ...sales, serverTime: new Date().toISOString(), past: true, cs: csCard(opts.publicView === true, cs), oldBooks: oldBooksCard(ob, opts.publicView === true) };
  }
  // Everybody in the CRMs' tables — dilshad, the Sales Managers and the team leaders too (2026-10-23); the Sales TV
  // hides them.
  // The earlier months by this day (2026-12-15): counted beside it, waited for only while there are none to show.
  const earlier = refreshByDay(Date.now());
  const [sales, , ob] = await Promise.all([
    salesTv({ ...opts, withBosses: true, hide: hidden(), hideIds }), within(refreshCs(Date.now()), WAIT_MS), oldBooksWithin(dubaiMonth()),
    byDayNow() ? null : within(earlier, BY_DAY_WAIT_MS),
  ]);
  const months = byDayNow();
  const since = validIso(opts.since) ? Date.parse(opts.since) : null;
  const closes = [...sales.closes, ...csCloses(since)].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  // Stamped after both: a payment Root first saw while the Sales TV was answering is in this answer, so the
  // screen's next ?since= must not bring it again.
  return {
    ...sales, serverTime: new Date().toISOString(), past: false, closes, cs: csCard(opts.publicView === true), oldBooks: oldBooksCard(ob, opts.publicView === true),
    ...(months ? { byDay: months } : {}),
  };
}

/** For the check script: forget what was asked. */
export function resetManagerTvForTests(): void {
  state.data = null; state.at = 0; state.askedAt = 0; state.error = null; state.inflight = null; state.seen.clear(); csPast.clear();
  byDay.key = null; byDay.value = null; byDay.askedAt = 0; byDay.inflight = null;
}
