import type { Frequency, PeriodType } from "./types.js";

/**
 * Assessment periods (Task 02): where a day, a week, a month, a quarter, a half-year, a financial year, a custom
 * range or year-to-date starts and ends, in the company's time zone and financial year.
 *
 * Boundaries are local midnights turned into instants, so "March in Dubai" starts at 20:00 UTC on 28 February.
 * A period is half-open, [start, end): the end is the next period's start. Quarters, half-years and years are
 * counted from the financial year's start, not from January.
 *
 * An OFFICIAL period is the whole period, as a scorecard will be assessed on it. A LIVE period is the same period
 * up to now, for monitoring while it is still running. Nothing here closes or locks a period: that is the
 * scorecard workflow, which comes later.
 */

export interface PeriodContext {
  timeZone: string;
  /** MM-DD. */
  financialYearStart: string;
  /** ISO weekday, 1 Monday … 7 Sunday. */
  weekStartsOn: number;
}

export interface Period {
  type: PeriodType;
  kind: "OFFICIAL" | "LIVE";
  /** Stable key, such as "2026-03", "2026-W11", "FY2026-27-Q1". */
  key: string;
  label: string;
  /** Instants, half-open. */
  start: string;
  end: string;
  /** Local dates, both included. */
  firstDay: string;
  lastDay: string;
  timeZone: string;
  /** LIVE only: the moment it is measured to, and whether the period has finished. */
  asOf?: string;
  complete?: boolean;
}

interface Ymd { y: number; m: number; d: number }

const pad = (n: number) => String(n).padStart(2, "0");
const ymdText = (x: Ymd) => `${x.y}-${pad(x.m)}-${pad(x.d)}`;
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Calendar arithmetic on local dates, with no time zone involved. */
const fromUtcDate = (t: number): Ymd => {
  const d = new Date(t);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
};
const toUtcDate = (x: Ymd) => Date.UTC(x.y, x.m - 1, x.d);
export const addDays = (x: Ymd, n: number): Ymd => fromUtcDate(toUtcDate(x) + n * 86_400_000);
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** Months later, keeping the day where it exists and taking the month's last day where it doesn't (31 Jan + 1 → 28/29 Feb). */
export const addMonths = (x: Ymd, n: number): Ymd => {
  const total = x.y * 12 + (x.m - 1) + n;
  const y = Math.floor(total / 12), m = (total % 12) + 1;
  return { y, m, d: Math.min(x.d, daysInMonth(y, m)) };
};
const cmp = (a: Ymd, b: Ymd) => toUtcDate(a) - toUtcDate(b);

/** The wall-clock parts of an instant in a time zone. */
function zoned(t: number, tz: string): Ymd & { h: number; mi: number; s: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(t));
  const get = (k: string) => Number(parts.find((p) => p.type === k)?.value);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour"), mi: get("minute"), s: get("second") };
}

/** How far a time zone is ahead of UTC at an instant, in milliseconds. */
function offsetAt(t: number, tz: string): number {
  const z = zoned(t, tz);
  return Date.UTC(z.y, z.m - 1, z.d, z.h, z.mi, z.s) - Math.floor(t / 1000) * 1000;
}

/** The instant a local date's midnight happens in a time zone (after a daylight-saving jump, the first moment that exists). */
export function localMidnight(x: Ymd, tz: string): number {
  const guess = Date.UTC(x.y, x.m - 1, x.d);
  let t = guess - offsetAt(guess, tz);
  const again = guess - offsetAt(t, tz);
  if (again !== t) t = again;
  // A midnight skipped by daylight saving: the first local moment of that day.
  const z = zoned(t, tz);
  if (z.d !== x.d) t += 3_600_000;
  return t;
}

/** Today's date in a time zone, or the date at an instant. */
export function localDate(t: number, tz: string): Ymd {
  const z = zoned(t, tz);
  return { y: z.y, m: z.m, d: z.d };
}

export function parseDay(s: string): Ymd {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw Object.assign(new Error("A date is YYYY-MM-DD"), { statusCode: 400 });
  const x = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  if (x.m < 1 || x.m > 12 || x.d < 1 || x.d > daysInMonth(x.y, x.m)) throw Object.assign(new Error(`${s} isn't a date`), { statusCode: 400 });
  return x;
}

/** The financial year's first day that falls on or before a date. */
export function financialYearStart(on: Ymd, mmdd: string): Ymd {
  const [fm, fd] = mmdd.split("-").map(Number);
  const thisYear = { y: on.y, m: fm, d: Math.min(fd, daysInMonth(on.y, fm)) };
  return cmp(on, thisYear) >= 0 ? thisYear : { y: on.y - 1, m: fm, d: Math.min(fd, daysInMonth(on.y - 1, fm)) };
}

const fyLabel = (start: Ymd, mmdd: string) => (mmdd === "01-01" ? `FY${start.y}` : `FY${start.y}-${String(start.y + 1).slice(2)}`);

/** ISO week number and its year, for a date (weeks start on Monday for the number). */
function isoWeek(x: Ymd): { year: number; week: number } {
  const t = toUtcDate(x);
  const dow = new Date(t).getUTCDay() || 7;
  const thursday = t + (4 - dow) * 86_400_000;
  const year = new Date(thursday).getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  return { year, week: Math.ceil(((thursday - jan1) / 86_400_000 + 1) / 7) };
}

function build(type: PeriodType, first: Ymd, endExclusive: Ymd, key: string, label: string, ctx: PeriodContext): Period {
  return {
    type, kind: "OFFICIAL", key, label,
    start: new Date(localMidnight(first, ctx.timeZone)).toISOString(),
    end: new Date(localMidnight(endExclusive, ctx.timeZone)).toISOString(),
    firstDay: ymdText(first),
    lastDay: ymdText(addDays(endExclusive, -1)),
    timeZone: ctx.timeZone,
  };
}

/**
 * The official period of a type that contains an instant. CUSTOM needs `custom` (two local dates, both included).
 * YTD runs from the financial year's start to the end of the instant's local day.
 */
export function periodAt(type: PeriodType, at: Date, ctx: PeriodContext, custom?: { from: string; to: string }): Period {
  const day = localDate(at.getTime(), ctx.timeZone);
  switch (type) {
    case "DAILY":
      return build(type, day, addDays(day, 1), ymdText(day), `${day.d} ${MONTH[day.m - 1]} ${day.y}`, ctx);
    case "WEEKLY": {
      const dow = new Date(toUtcDate(day)).getUTCDay() || 7;
      const first = addDays(day, -((dow - ctx.weekStartsOn + 7) % 7));
      const w = isoWeek(first);
      return build(type, first, addDays(first, 7), `${w.year}-W${pad(w.week)}`, `Week of ${first.d} ${MONTH[first.m - 1]} ${first.y}`, ctx);
    }
    case "MONTHLY": {
      const first = { y: day.y, m: day.m, d: 1 };
      return build(type, first, addMonths(first, 1), `${day.y}-${pad(day.m)}`, `${MONTH[day.m - 1]} ${day.y}`, ctx);
    }
    case "QUARTERLY": case "HALF_YEARLY": case "ANNUAL": {
      const fy = financialYearStart(day, ctx.financialYearStart);
      const step = type === "QUARTERLY" ? 3 : type === "HALF_YEARLY" ? 6 : 12;
      let first = fy, n = 1;
      while (cmp(addMonths(fy, step * n), day) <= 0) { first = addMonths(fy, step * n); n++; }
      const label = fyLabel(fy, ctx.financialYearStart);
      const key = type === "ANNUAL" ? label : `${label}-${type === "QUARTERLY" ? "Q" : "H"}${n}`;
      return build(type, first, addMonths(fy, step * n), key, type === "ANNUAL" ? label : `${type === "QUARTERLY" ? "Q" : "H"}${n} ${label}`, ctx);
    }
    case "YTD": {
      const fy = financialYearStart(day, ctx.financialYearStart);
      return build(type, fy, addDays(day, 1), `${fyLabel(fy, ctx.financialYearStart)}-YTD-${ymdText(day)}`, `${fyLabel(fy, ctx.financialYearStart)} to ${day.d} ${MONTH[day.m - 1]} ${day.y}`, ctx);
    }
    case "CUSTOM": {
      if (!custom) throw Object.assign(new Error("A custom period needs from and to dates"), { statusCode: 400 });
      const from = parseDay(custom.from), to = parseDay(custom.to);
      if (cmp(to, from) < 0) throw Object.assign(new Error("A custom period's end can't be before its start"), { statusCode: 400 });
      if (cmp(to, from) > 366 * 3 * 86_400_000) throw Object.assign(new Error("A custom period is at most three years"), { statusCode: 400 });
      return build(type, from, addDays(to, 1), `CUSTOM-${custom.from}-${custom.to}`, `${from.d} ${MONTH[from.m - 1]} ${from.y} to ${to.d} ${MONTH[to.m - 1]} ${to.y}`, ctx);
    }
  }
  throw Object.assign(new Error("Unknown period type"), { statusCode: 400 });
}

/** The same period measured up to now (or `asOf`): for live monitoring while it runs. */
export function livePeriod(official: Period, asOf: Date): Period {
  const end = Math.min(Date.parse(official.end), asOf.getTime());
  return { ...official, kind: "LIVE", asOf: new Date(end).toISOString(), complete: asOf.getTime() >= Date.parse(official.end) };
}

/** Both views of the period of a policy's assessment frequency that contains a moment. */
export function assessmentPeriods(freq: Frequency, at: Date, ctx: PeriodContext, now = new Date()) {
  const official = periodAt(freq, at, ctx);
  return { official, live: livePeriod(official, now) };
}
