import type { Types } from "mongoose";
import { callTarget, resolveTarget, httpError } from "../lib/targetClient.js";
import { getSources, type CrmSource } from "./crmConnections.js";
import { bookerNames, type Booker } from "./bookerNames.js";
import { COUNTED_STUDENT } from "./bangaloreRevenue.js";

/*
 * The meetings report (the user, 2026-12-04: "see the meeting done by and meeting closed or not, from the CS Portal
 * and the sales CRM portals also, month wise and all") — Reports → Mentors → Meetings. Every mentor meeting in the
 * days asked (staff meetings left out), who held it, who booked it and from where, and whether the client closed:
 *
 *   • CS Portal's student meetings — its own Converted (GET /service/meetings-closed there, as its Meetings done
 *     page works it out): an approved course payment linked to the meeting, or not linked and naming the meeting's
 *     mentor as "Meeting Conducted By" after it. A linked payment still waiting for approval shows as waiting.
 *   • A sales CRM's meeting — the close that picked it as "Meeting done by" (the close form asks since 2026-11-18).
 *     A close from before that, or one that didn't pick it (the Banglore CRM never asks), is matched by name the way
 *     the close form offers meetings: a close by the person who booked it, within CLOSE_WINDOW_DAYS after it, whose
 *     client's name is an attendee's (one holds the other, letters only) — the latest such meeting before the close,
 *     marked "matched by name".
 *
 * Beside them, closes that name a mentor but whose meeting is not among these days' meetings: CS Portal's course
 * payments with a "Meeting Conducted By" and no meeting, and CRM closes whose picked meeting fell in other days.
 *
 * Read only — the LMS (GET /service/meetings-booked?all=1), CS Portal and each CRM's database. One answer per period,
 * kept 5 minutes (30 for days long gone, 1 when a part could not be asked). A part that can't be asked is said in
 * `sources`; the rest still shows.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const MAX_DAYS = 400;
/** How long after a meeting its close is looked for — as the CRMs' close form (HELD_MEETING_DAYS). */
export const CLOSE_WINDOW_DAYS = 60;
const KEEP_MS = 5 * 60_000;
const KEEP_PAST_MS = 30 * 60_000;
const KEEP_PARTIAL_MS = 60_000;

const lower = (v: unknown) => String(v ?? "").trim().toLowerCase();
const gulfDay = (t: number) => new Date(t + 4 * 3_600_000).toISOString().slice(0, 10);
const monthOf = (iso: string) => (iso ? gulfDay(Date.parse(iso)).slice(0, 7) : "");

export type MeetingStatus = "upcoming" | "done" | "waiting" | "cancelled";
export type CloseHow = "linked" | "mentor_after" | "name";

export interface ReportClose {
  /** "CS Portal", or the CRM's name. */
  portal: string;
  how: CloseHow;
  /** Approved (CS Portal) / a CRM close; "pending" only for CS Portal's payment waiting for approval. */
  status: "approved" | "pending";
  date: string;
  course: string;
  amount: number;
  currency: string;
  /** Paid at the close (CRM). */
  paid: number | null;
  client: string;
  code: string;
  /** The salesperson who closed (CRM) or the student's CS (CS Portal). */
  closer: string;
  /** The close form said no meeting was held (a name match only). */
  saidNoMeeting?: boolean;
}

export interface ReportMeeting {
  id: string;
  startsAt: string;
  month: string;
  title: string;
  kind: string;
  category: string;
  course: string;
  status: MeetingStatus;
  mentor: { name: string; email: string };
  bookedBy: { email: string; name: string; where: string; role: string | null };
  /** Where it was booked: "CS Portal", a CRM's name, "Root", "LMS" or "Unknown". */
  source: string;
  client: string;
  outcome: { stage: string; summary: string } | null;
  /** At least one close (approved course payment / counted CRM close) came of it. */
  closed: boolean;
  /** Not closed, but a CS Portal payment linked to it waits for approval. */
  pending: boolean;
  /** What came of it — usually one; a CS Portal meeting with two students can have two. */
  closes: ReportClose[];
  cancelReason: string;
}

export interface ReportOtherClose {
  portal: string;
  why: "no_calendar_meeting" | "meeting_outside_dates";
  date: string;
  month: string;
  mentor: { name: string; email: string };
  meetingAt: string | null;
  client: string;
  code: string;
  course: string;
  amount: number;
  currency: string;
  status: "approved" | "pending";
  closer: string;
}

export interface MeetingsReport {
  from: string;
  to: string;
  generatedAt: string;
  closeWindowDays: number;
  meetings: ReportMeeting[];
  otherCloses: ReportOtherClose[];
  truncated: boolean;
  sources: {
    lms: { ok: boolean; error?: string };
    cs: { ok: boolean; error?: string };
    crms: { code: string; name: string; ok: boolean; error?: string; asksMeetingDoneBy: boolean }[];
  };
}

/* ── What the other systems answer ── */
interface LmsMeeting {
  id: string; title: string; kind: string; category: string; course?: string; startsAt: string; durationMins: number;
  attendees: { name: string; email: string }[]; bookedByEmail: string; bookedVia: string | null;
  mentor: { id?: string; name: string; email: string }; status: MeetingStatus; cancelReason?: string;
  outcome: { stage?: string } | null;
}
interface CsPayment { id: string; aed: number; product: string; date: string; status: "approved" | "pending"; linked: boolean }
interface CsRow {
  meeting_id: string; starts_at: string; mentor: { name: string; email: string }; attendee: string;
  student: { id: string; code: string; name: string; cs: string; team: string } | null;
  stage: string; summary: string; converted: boolean; payment: CsPayment | null;
}
interface CsUnbooked {
  id: string; date: string; product: string; aed: number; status: "approved" | "pending";
  mentor: { id: string; name: string; email: string }; student: { code: string; name: string; cs: string }; requested_by: string;
}

/** A close in one CRM, as this report needs it. */
export interface CrmClose {
  id: string; portal: string; date: Date; client: string; code: string; closerEmail: string; closerName: string;
  course: string; amount: number; paid: number; currency: string;
  meeting: { id: string; mentorName: string; mentorEmail: string; at: string | null } | null; saidNoMeeting: boolean;
}

/* ── Matching by name — the CRMs' isClientMeeting (services/mentorService.ts there) ── */
const nameKey = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z0-9؀-ۿऀ-ॿ]+/g, "");
export function isClientMeeting(attendeeNames: string[], clientName: string): boolean {
  const c = nameKey(clientName);
  if (c.length < 3) return false;
  return attendeeNames.some((n) => {
    const a = nameKey(n);
    return a.length >= 3 && (a.includes(c) || c.includes(a));
  });
}

/**
 * The join, apart from any system so the check can feed it: each LMS meeting with who booked it, CS Portal's rows and
 * payments, and the CRMs' closes. Pure.
 */
export function buildReport(input: {
  from: string; to: string;
  meetings: LmsMeeting[];
  bookers: Map<string, Booker>;
  crmNames: string[];
  cs: { rows: CsRow[]; unbooked: CsUnbooked[] } | null;
  closes: CrmClose[];
}): { meetings: ReportMeeting[]; otherCloses: ReportOtherClose[] } {
  const crmNames = new Set(input.crmNames);
  const csRows = new Map<string, CsRow[]>();
  for (const r of input.cs?.rows ?? []) csRows.set(r.meeting_id, [...(csRows.get(r.meeting_id) ?? []), r]);

  const meetings: ReportMeeting[] = input.meetings
    .filter((m) => m.kind !== "staff")
    .map((m) => {
      const email = lower(m.bookedByEmail);
      const who = input.bookers.get(email);
      const rows = csRows.get(m.id);
      const source = rows ? "CS Portal" : who?.where ?? (m.bookedVia === "lms" ? "LMS" : "Unknown");
      return {
        id: m.id, startsAt: m.startsAt, month: monthOf(m.startsAt), title: m.title, kind: m.kind, category: m.category ?? "",
        course: m.course ?? "", status: m.status,
        mentor: { name: m.mentor?.name ?? "", email: lower(m.mentor?.email) },
        bookedBy: { email, name: who?.name ?? email, where: who?.where ?? source, role: who?.role ?? null },
        source,
        client: (m.attendees ?? []).map((a) => a.name).filter(Boolean).join(", ") || (rows?.map((r) => r.student?.name || r.attendee).join(", ") ?? ""),
        outcome: m.outcome?.stage || rows?.[0]?.stage ? { stage: String(m.outcome?.stage || rows?.[0]?.stage || ""), summary: rows?.[0]?.summary ?? "" } : null,
        closed: false, pending: false, closes: [], cancelReason: m.cancelReason ?? "",
      };
    });
  const byId = new Map(meetings.map((m) => [m.id, m]));
  const attendeesOf = new Map(input.meetings.map((m) => [m.id, (m.attendees ?? []).map((a) => a.name)]));

  // CS Portal's meetings: its Converted.
  for (const m of meetings) {
    const rows = csRows.get(m.id);
    if (!rows) continue;
    const seen = new Set<string>();
    for (const r of rows) {
      const p = r.payment;
      if (!p || seen.has(p.id)) continue;
      const approved = r.converted;
      // A payment that isn't Converted counts only while it waits for approval on this very meeting.
      if (!approved && !(p.status === "pending" && p.linked)) continue;
      seen.add(p.id);
      m.closes.push({
        portal: "CS Portal", how: p.linked ? "linked" : "mentor_after", status: approved ? "approved" : "pending", date: p.date,
        course: p.product, amount: p.aed, currency: "AED", paid: null,
        client: r.student?.name || r.attendee, code: r.student?.code ?? "", closer: r.student?.cs ?? "",
      });
    }
  }

  const closeOf = (c: CrmClose, how: CloseHow): ReportClose => ({
    portal: c.portal, how, status: "approved", date: c.date.toISOString(), course: c.course, amount: c.amount, currency: c.currency,
    paid: c.paid, client: c.client, code: c.code, closer: c.closerName, ...(how === "name" && c.saidNoMeeting ? { saidNoMeeting: true } : {}),
  });

  const otherCloses: ReportOtherClose[] = [];
  const fromMs = Date.parse(`${input.from}T00:00:00+04:00`);
  const toMs = Date.parse(`${input.to}T00:00:00+04:00`) + DAY_MS;
  const inDays = (d: Date) => d.getTime() >= fromMs && d.getTime() < toMs;

  // CRM closes that picked their meeting.
  const unlinked: CrmClose[] = [];
  for (const c of input.closes) {
    if (!c.meeting?.id) { unlinked.push(c); continue; }
    const m = byId.get(c.meeting.id);
    if (m) { m.closes.push(closeOf(c, "linked")); continue; }
    if (!m && inDays(c.date)) {
      otherCloses.push({
        portal: c.portal, why: "meeting_outside_dates", date: c.date.toISOString(), month: monthOf(c.date.toISOString()),
        mentor: { name: c.meeting.mentorName, email: lower(c.meeting.mentorEmail) }, meetingAt: c.meeting.at, client: c.client, code: c.code,
        course: c.course, amount: c.amount, currency: c.currency, status: "approved", closer: c.closerName,
      });
    }
  }

  // The rest, by name: the latest meeting before the close, booked from that CRM by the closer, not closed already.
  const windowMs = CLOSE_WINDOW_DAYS * DAY_MS;
  for (const c of unlinked.sort((a, b) => a.date.getTime() - b.date.getTime())) {
    const t = c.date.getTime();
    const pick = meetings
      .filter((m) => !m.closes.some((x) => x.status === "approved") && m.status !== "cancelled" && crmNames.has(m.source) && m.source === c.portal
        && m.bookedBy.email === c.closerEmail && c.closerEmail !== "")
      .filter((m) => { const s = Date.parse(m.startsAt); return s <= t && s >= t - windowMs; })
      .filter((m) => isClientMeeting(attendeesOf.get(m.id) ?? [], c.client))
      .sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt))[0];
    if (pick) pick.closes.push(closeOf(c, "name"));
  }

  for (const m of meetings) {
    m.closed = m.closes.some((x) => x.status === "approved");
    m.pending = !m.closed && m.closes.length > 0;
  }

  // CS Portal's course payments naming a mentor and no meeting.
  for (const u of input.cs?.unbooked ?? []) {
    otherCloses.push({
      portal: "CS Portal", why: "no_calendar_meeting", date: u.date, month: monthOf(u.date), mentor: { name: u.mentor.name, email: lower(u.mentor.email) },
      meetingAt: null, client: u.student.name, code: u.student.code, course: u.product, amount: u.aed, currency: "AED", status: u.status, closer: u.student.cs,
    });
  }

  meetings.sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt));
  otherCloses.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  return { meetings, otherCloses };
}

/* ── Reading each CRM ── */
async function crmCloses(src: CrmSource, from: Date, until: Date, meetingIds: string[]): Promise<{ closes: CrmClose[]; asks: boolean }> {
  const db = src.conn;
  const docs = await db.collection("students").find(
    // Counted closes only, as the sales report counts them: not dropped, not "Don't count in sales".
    { status: { $ne: "dropped" }, ...COUNTED_STUDENT,
      $or: [{ enrollmentDate: { $gte: from, $lt: until } }, ...(meetingIds.length ? [{ "mentorMeeting.meetingId": { $in: meetingIds } }] : [])] },
    { projection: { name: 1, enrollmentNumber: 1, enrollmentDate: 1, assignedTo: 1, course: 1, courses: 1, totalFee: 1, paidAmount: 1, academy: 1, mentorMeeting: 1 }, maxTimeMS: 20_000 },
  ).toArray();
  const asks = !!(await db.collection("students").findOne({ mentorMeeting: { $exists: true } }, { projection: { _id: 1 }, maxTimeMS: 5_000 }).catch(() => null));
  const userIds = [...new Set(docs.map((d) => d.assignedTo).filter(Boolean).map(String))];
  const users = userIds.length
    ? await db.collection("users").find({ _id: { $in: docs.map((d) => d.assignedTo).filter(Boolean) as Types.ObjectId[] } }, { projection: { name: 1, email: 1 }, maxTimeMS: 10_000 }).toArray()
    : [];
  const userOf = new Map(users.map((u) => [String(u._id), u]));
  const courseIds = [...new Set(docs.flatMap((d) => [d.course, ...(Array.isArray(d.courses) ? d.courses : [])]).filter(Boolean).map(String))];
  const courses = courseIds.length
    ? await db.collection("courses").find({ _id: { $in: docs.flatMap((d) => [d.course, ...(Array.isArray(d.courses) ? d.courses : [])]).filter(Boolean) as Types.ObjectId[] } }, { projection: { name: 1 }, maxTimeMS: 10_000 }).toArray()
    : [];
  const courseOf = new Map(courses.map((c) => [String(c._id), String(c.name ?? "")]));
  const orgCurrency = String(src.org.currency ?? "AED").toUpperCase();
  const closes: CrmClose[] = docs.map((d) => {
    const u = d.assignedTo ? userOf.get(String(d.assignedTo)) : undefined;
    const ids = [d.course, ...(Array.isArray(d.courses) ? d.courses : [])].filter(Boolean).map(String);
    const mm = d.mentorMeeting as { none?: boolean; meetingId?: string; mentorName?: string; mentorEmail?: string; at?: Date } | undefined;
    return {
      id: String(d._id), portal: src.org.name || src.org.code, date: new Date(d.enrollmentDate), client: String(d.name ?? "").trim(),
      code: String(d.enrollmentNumber ?? ""), closerEmail: lower(u?.email), closerName: String(u?.name ?? ""),
      course: [...new Set(ids.map((i) => courseOf.get(i) ?? "").filter(Boolean))].join(", "),
      amount: Number(d.totalFee) || 0, paid: Number(d.paidAmount) || 0,
      // A Bangalore-academy close in an AED CRM is in rupees (Root's bangaloreRevenue.ts); the Banglore CRM is all rupees.
      currency: orgCurrency === "AED" && d.academy === "bangalore" ? "INR" : orgCurrency,
      meeting: mm?.meetingId ? { id: String(mm.meetingId), mentorName: String(mm.mentorName ?? ""), mentorEmail: String(mm.mentorEmail ?? ""), at: mm.at ? new Date(mm.at).toISOString() : null } : null,
      saidNoMeeting: mm?.none === true,
    };
  });
  return { closes, asks };
}

/* ── The answer, kept a while per period ── */
const kept = new Map<string, { at: number; keepMs: number; data: MeetingsReport }>();
const inflight = new Map<string, Promise<MeetingsReport>>();

export function periodOfQuery(q: Record<string, unknown>, now = new Date()): { from: string; to: string } {
  let from = String(q.from ?? ""), to = String(q.to ?? "");
  if (!from && !to) { to = gulfDay(now.getTime()); from = `${to.slice(0, 7)}-01`; }
  if (!DAY.test(from) || !DAY.test(to)) throw httpError("from and to are days (YYYY-MM-DD)", 400);
  if (to < from) throw httpError("from is after to", 400);
  if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > (MAX_DAYS - 1) * DAY_MS) throw httpError(`At most ${MAX_DAYS} days at a time`, 400);
  return { from, to };
}

export async function meetingsReport(q: Record<string, unknown>): Promise<MeetingsReport> {
  const now = new Date();
  const { from, to } = periodOfQuery(q, now);
  const key = `${from}|${to}`;
  const had = kept.get(key);
  if (had && Date.now() - had.at < had.keepMs && q.fresh !== "1") return had.data;
  const running = inflight.get(key);
  if (running) return running;
  const job = build(from, to, now).then((data) => {
    // A part that couldn't be asked: kept a minute, so it shows again soon once that part is back.
    const partial = !data.sources.cs.ok || data.sources.crms.some((c) => !c.ok);
    kept.set(key, { at: Date.now(), keepMs: partial ? KEEP_PARTIAL_MS : to < gulfDay(now.getTime() - 2 * DAY_MS) ? KEEP_PAST_MS : KEEP_MS, data });
    return data;
  }).finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

/** For the check: forget every kept answer. */
export function resetMeetingsReportForTests(): void { kept.clear(); }

async function build(from: string, to: string, now: Date): Promise<MeetingsReport> {
  const sources: MeetingsReport["sources"] = { lms: { ok: true }, cs: { ok: true }, crms: [] };

  // 1. Every meeting in the days, from the LMS.
  const lms = await resolveTarget("lms");
  let lmsData: { meetings?: LmsMeeting[]; truncated?: boolean };
  try {
    lmsData = await callTarget(lms, `/meetings-booked?${new URLSearchParams({ all: "1", from, to })}`, { method: "GET", verb: "list the meetings" });
  } catch (err) {
    const msg = (err as Error).message ?? "";
    if (/404|not found|whose meetings|emails/i.test(msg)) throw httpError("The LMS's server needs updating — it can't list everybody's meetings yet", 409);
    throw err;
  }
  const lmsMeetings = (lmsData.meetings ?? []).filter((m) => m.kind !== "staff");

  // 2. Who booked each, and CS Portal's half — side by side.
  const emails = [...new Set(lmsMeetings.map((m) => lower(m.bookedByEmail)).filter((e) => e.includes("@")))];
  const namesJob = (async () => {
    for (let i = 0; i < Math.ceil(emails.length / 60) + 1; i++) await bookerNames(emails);
    return bookerNames(emails);
  })();
  const csJob = (async () => {
    try {
      const cs = await resolveTarget("commission");
      return await callTarget<{ rows: CsRow[]; unbooked: CsUnbooked[] }>(cs, `/meetings-closed?${new URLSearchParams({ from, to })}`, { method: "GET", verb: "say which meetings closed" });
    } catch (err) {
      const msg = (err as Error).message ?? "";
      sources.cs = { ok: false, error: /404|not found/i.test(msg) ? "CS Portal's server needs updating — it can't say which meetings closed yet" : msg || "CS Portal could not be asked" };
      return null;
    }
  })();

  // 3. The CRMs' closes: from the first day to CLOSE_WINDOW_DAYS after the last (no later than now), and any close
  //    that picked one of these meetings.
  const fromDate = new Date(`${from}T00:00:00+04:00`);
  const until = new Date(Math.min(Date.parse(`${to}T00:00:00+04:00`) + DAY_MS + CLOSE_WINDOW_DAYS * DAY_MS, now.getTime() + DAY_MS));
  const ids = lmsMeetings.map((m) => m.id);
  const { sources: crms, failures } = await getSources();
  const closes: CrmClose[] = [];
  await Promise.all(crms.map(async (src) => {
    try {
      const r = await crmCloses(src, fromDate, until, ids);
      closes.push(...r.closes);
      sources.crms.push({ code: src.org.code, name: src.org.name || src.org.code, ok: true, asksMeetingDoneBy: r.asks });
    } catch (err) {
      sources.crms.push({ code: src.org.code, name: src.org.name || src.org.code, ok: false, error: (err as Error).message || "Could not be read", asksMeetingDoneBy: false });
    }
  }));
  for (const f of failures) sources.crms.push({ code: f.code, name: f.name, ok: false, error: f.error, asksMeetingDoneBy: false });

  const [bookers, cs] = await Promise.all([namesJob, csJob]);
  const built = buildReport({ from, to, meetings: lmsMeetings, bookers, crmNames: crms.map((s) => s.org.name || s.org.code), cs, closes });
  return {
    from, to, generatedAt: new Date().toISOString(), closeWindowDays: CLOSE_WINDOW_DAYS,
    ...built, truncated: lmsData.truncated === true, sources,
  };
}
