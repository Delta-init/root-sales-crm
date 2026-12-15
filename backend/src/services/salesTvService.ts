import { Organization } from "../models/Organization.js";
import { resolveTarget, callTarget } from "../lib/targetClient.js";
import { workModes, hrmsSigningConfigured } from "../lib/hrmsClient.js";
import { getSources } from "./crmConnections.js";
import { bangaloreUnion, COUNTED_PAYMENT } from "./bangaloreRevenue.js";

/*
 * Sales TV (the user, 2026-10-20): the Dubai Sales CRM, Draw and Remote on one
 * screen — closings and calls per salesperson, who is on a break (with their
 * HRMS photo), and every close celebrated with its amount and a sound. A
 * signed-in page for root admins, and an open link for the office TVs.
 *
 * Every screen asks Root, never the CRMs: one shared aggregate, refreshed only
 * while somebody is asking (nothing runs on a timer), so the CRMs' load is
 * bounded whatever the number of screens —
 *
 *   people   (each CRM's GET /service/sales-tv)            at most every 30 s
 *   live     (GET /service/sales-tv?parts=live — onBreak    at most every 5 s
 *            and closes, with ?after= the newest close seen)
 *   photos   (HRMS work-modes, per email)                   at most every 10 min
 *
 * Each CRM keeps its own error: one that is down or older than this feature
 * shows on its own table, and the other two carry on.
 *
 * Only the people working this month are shown (the user, 2026-10-22: "only
 * this month's leads, inactive users not shown"): someone given a lead this
 * month — a lead reaches them at its createdAt, a hand-over included — or
 * credited with a close this month. The leads are counted here, read-only from
 * the CRM's own database (as the Salespeople page reads it), with the people.
 * A CRM whose leads can't be read shows everybody rather than nobody.
 */

export const SALES_TV_CRMS = ["delta", "draw", "remote"] as const;
export type CrmCode = (typeof SALES_TV_CRMS)[number];

const FULL_MS = 30_000;
const LIVE_MS = 5_000;
const CLOSES_KEEP_MS = 2 * 3_600_000;
const PHOTO_MS = 10 * 60_000;
const PHOTO_FAIL_MS = 2 * 60_000;
/** HRMS answers at most this many people per work-modes call. */
const PHOTO_BATCH = 300;
const NAMES_MS = 5 * 60_000;
/** How long a screen waits on a slow CRM before it gets what is already known. */
const WAIT_MS = 6_000;
const PHOTO_WAIT_MS = 2_500;
const LEADS_QUERY_MS = 10_000;
const DUBAI_OFFSET_MS = 4 * 3_600_000;
const MONTH = /^(19|20)\d{2}-(0[1-9]|1[0-2])$/;

const FALLBACK_NAMES: Record<CrmCode, string> = { delta: "Dubai Sales", draw: "Draw", remote: "Remote" };
/**
 * What each CRM is called on the TVs (the user, 2026-11-06): Dubai Sales is Team Cartel, Draw Team Syndicate, Remote
 * Team Avengers (the CS team, on the Manager TV, is Team Mafia — managerTvService). The organizations keep their names.
 */
export const TV_TEAM_NAMES: Record<CrmCode, string> = { delta: "Team Cartel", draw: "Team Syndicate", remote: "Team Avengers" };
/** Remote's people outside Team Avengers (AI Academy, Digital, CMA …): their own card, opened by its arrow. */
export const TV_REMOTE_OTHERS_NAME = "Remote others";
/**
 * Which of Remote's teams are Team Avengers, by name: SALES_TV_REMOTE_TEAMS (comma-separated), else "REMOTE TEAM" —
 * dilshad's (the user, 2026-11-06: "remote team only"; other teams are led by Super Admins too, so leadership can't
 * tell). Any case or spacing.
 */
const remoteTeamsSetting = () => (process.env.SALES_TV_REMOTE_TEAMS || "REMOTE TEAM").split(",").map((v) => v.trim().toLowerCase().replace(/\s+/g, " ")).filter(Boolean);

// ── What a CRM answers (its services/salesTvService.ts) ─────────────────────

interface CrmBreak { id: string; name: string; email: string; team: string; since: string; kind: string | null }
interface CrmClose { id: string; closer: string; closerEmail?: string; courses: string[]; amount: number; academy: "dubai" | "bangalore"; currency: "AED" | "INR"; at: string }
interface CrmPerson {
  id: string; name: string; email: string; team: string;
  closingsMonth: number; closingsToday: number; revenueMonth: number;
  callsToday: number; connectedToday: number; talkSecondsToday: number;
}
interface CrmAnswer { crm?: string; generatedAt?: string; month?: string; onBreak?: CrmBreak[]; closes?: CrmClose[]; people?: CrmPerson[] }

// ── What Root keeps ─────────────────────────────────────────────────────────

export interface TvClose extends CrmClose { key: string; crm: CrmCode; crmName: string; seenAt: string }
export interface TvBreak extends CrmBreak { crm: CrmCode; crmName: string; photoUrl: string | null }

interface CrmState {
  code: CrmCode;
  people: CrmPerson[] | null;
  month: string | null;
  /** Leads each person was given this month, by CRM user id — null while unknown (then nobody is hidden). */
  leadsMonth: Map<string, number> | null;
  /** Its team leaders, Sales Manager and Super Admins, by CRM user id — hidden on the Sales TV, shown on the
      Manager TV (the user, 2026-10-23). Null while unknown: then nobody is hidden. */
  bosses: Set<string> | null;
  /**
   * Team Avengers' people, by CRM user id: the leaders and members of the team(s) a Super Admin leads (or the ones
   * SALES_TV_REMOTE_TEAMS names) — by membership, not the one team name a person is shown with (2026-11-06: somebody
   * in two teams carries the first by name, so REMOTE TEAM's members were read as another team's). Null while unknown.
   */
  avengerIds: Set<string> | null;
  /** Payments collected today (Dubai day) on the leads each person holds, AED, by CRM user id — the Manager TV's
      "Today" (2026-10-31); null while unknown. `revenueDay` is the day it is for. */
  revenueToday: Map<string, number> | null;
  revenueDay: string | null;
  onBreak: CrmBreak[];
  /** When each part was last asked for (success or not) — what the windows are measured from. */
  fullAskedAt: number;
  liveAskedAt: number;
  /** When each part last arrived. */
  peopleAt: number;
  liveAt: number;
  error: string | null;
  /** Its server is from before Sales TV (answered not found). */
  outdated: boolean;
  /** The newest close seen from it — handed back as ?after= so live calls stay light. */
  newestClose: string | null;
  inflight: Promise<void> | null;
}

const state = new Map<CrmCode, CrmState>(
  SALES_TV_CRMS.map((code) => [code, {
    code, people: null, month: null, leadsMonth: null, bosses: null, avengerIds: null, revenueToday: null, revenueDay: null, onBreak: [], fullAskedAt: 0, liveAskedAt: 0, peopleAt: 0, liveAt: 0,
    error: null, outdated: false, newestClose: null, inflight: null,
  }]),
);
const closes = new Map<string, TvClose>();
const photos = new Map<string, { url: string | null; until: number }>();
let photoInflight: Promise<void> | null = null;
let names: { at: number; byCode: Map<string, string> } = { at: 0, byCode: new Map() };

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const validIso = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v));

async function crmNames(): Promise<Map<string, string>> {
  if (Date.now() - names.at < NAMES_MS) return names.byCode;
  try {
    const orgs = await Organization.find({ code: { $in: [...SALES_TV_CRMS] } }).select("code name").lean<Array<{ code: string; name: string }>>();
    names = { at: Date.now(), byCode: new Map(orgs.map((o) => [o.code, o.name])) };
  } catch {
    /* the last names, or the fallbacks */
  }
  return names.byCode;
}
// The TVs' own names (2026-11-06); the organizations' and the fallbacks stay for anything else.
const nameOf = (code: CrmCode) => TV_TEAM_NAMES[code] || names.byCode.get(code) || FALLBACK_NAMES[code];

function keepCloses(code: CrmCode, list: CrmClose[] | undefined, now: number): void {
  const s = state.get(code)!;
  for (const raw of list ?? []) {
    const id = str(raw?.id);
    if (!id || !validIso(raw.at)) continue;
    const key = `${code}:${id}`;
    if (!s.newestClose || Date.parse(raw.at) > Date.parse(s.newestClose)) s.newestClose = new Date(raw.at).toISOString();
    if (closes.has(key)) continue;
    closes.set(key, {
      key, crm: code, crmName: nameOf(code), seenAt: new Date(now).toISOString(),
      id, closer: str(raw.closer), closerEmail: str(raw.closerEmail),
      courses: Array.isArray(raw.courses) ? raw.courses.map(str).filter(Boolean) : [],
      amount: Math.max(0, num(raw.amount)),
      academy: raw.academy === "bangalore" ? "bangalore" : "dubai",
      currency: raw.currency === "INR" || raw.academy === "bangalore" ? "INR" : "AED",
      at: new Date(raw.at).toISOString(),
    });
  }
}

function dropOldCloses(now: number): void {
  for (const [key, c] of closes) if (now - Date.parse(c.at) > CLOSES_KEEP_MS) closes.delete(key);
}

function cleanPeople(list: CrmPerson[]): CrmPerson[] {
  return list.map((p) => ({
    id: str(p.id), name: str(p.name), email: str(p.email).toLowerCase(), team: str(p.team),
    closingsMonth: num(p.closingsMonth), closingsToday: num(p.closingsToday), revenueMonth: num(p.revenueMonth),
    callsToday: num(p.callsToday), connectedToday: num(p.connectedToday), talkSecondsToday: num(p.talkSecondsToday),
  }));
}

function cleanBreaks(list: CrmBreak[] | undefined): CrmBreak[] {
  return (list ?? []).filter((b) => b && validIso(b.since)).map((b) => ({
    id: str(b.id), name: str(b.name), email: str(b.email).toLowerCase(), team: str(b.team),
    since: new Date(b.since).toISOString(), kind: str(b.kind) || null,
  }));
}

/** "2026-10" (else the current Dubai month) → that Dubai month's instants. */
function dubaiMonth(month: string | null): { from: Date; to: Date } {
  const now = new Date(Date.now() + DUBAI_OFFSET_MS);
  const [y, m] = month && MONTH.test(month) ? month.split("-").map(Number) as [number, number] : [now.getUTCFullYear(), now.getUTCMonth() + 1];
  return { from: new Date(Date.UTC(y, m - 1, 1) - DUBAI_OFFSET_MS), to: new Date(Date.UTC(y, m, 1) - DUBAI_OFFSET_MS) };
}

/** Leads given to each person in the month, from the CRM's database; null when it can't be read. */
async function leadsThisMonth(code: CrmCode, month: string | null): Promise<Map<string, number> | null> {
  try {
    const { sources } = await getSources();
    const src = sources.find((x) => x.org.code === code);
    if (!src) return null;
    const { from, to } = dubaiMonth(month);
    const rows = await src.conn.collection("leads").aggregate<{ _id: unknown; n: number }>([
      { $match: { assignedTo: { $ne: null }, createdAt: { $gte: from, $lt: to } } },
      { $group: { _id: "$assignedTo", n: { $sum: 1 } } },
    ], { maxTimeMS: LEADS_QUERY_MS }).toArray();
    return new Map(rows.map((r) => [String(r._id), r.n]));
  } catch {
    return null;
  }
}

/** Today's Dubai day, "2026-10-31", and its instants. */
function dubaiToday(): { day: string; from: Date; to: Date } {
  const g = new Date(Date.now() + DUBAI_OFFSET_MS);
  const from = new Date(Date.UTC(g.getUTCFullYear(), g.getUTCMonth(), g.getUTCDate()) - DUBAI_OFFSET_MS);
  return { day: new Date(from.getTime() + DUBAI_OFFSET_MS).toISOString().slice(0, 10), from, to: new Date(from.getTime() + 86_400_000) };
}

/**
 * Payments collected today on the leads each person holds, AED — counted as the CRM's leaderboard counts the month's
 * revenue (a balance payment once finance approved it; a Bangalore enrolment's rupees in AED), from the CRM's
 * database; null when it can't be read.
 */
async function revenueTodayBy(code: CrmCode, range: { from: Date; to: Date }, maxTimeMS = LEADS_QUERY_MS): Promise<Map<string, number> | null> {
  try {
    const { sources } = await getSources();
    const src = sources.find((x) => x.org.code === code);
    if (!src) return null;
    const inDay = { $gte: range.from, $lt: range.to };
    const rows = await src.conn.collection("leads").aggregate<{ _id: unknown; n: number }>([
      ...(await bangaloreUnion(src)),
      { $match: { "payments.paidAt": inDay } },
      { $unwind: "$payments" },
      { $match: COUNTED_PAYMENT },
      { $match: { "payments.paidAt": inDay } },
      { $group: { _id: "$assignedTo", n: { $sum: "$payments.amount" } } },
    ], { maxTimeMS }).toArray();
    return new Map(rows.map((r) => [String(r._id), Number(r.n) || 0]));
  } catch {
    return null;
  }
}

/**
 * The people who aren't salespeople on the TV (the user, 2026-10-23: "in the normal TV hide dilshad, the sales
 * manager and the team leaders"): the leaders of the CRM's active teams, its Sales Manager (commission settings)
 * and its Super Admins — from the CRM's database; null when it can't be read.
 */
async function bossesOf(code: CrmCode): Promise<{ bosses: Set<string>; avengerIds: Set<string> } | null> {
  try {
    const { sources } = await getSources();
    const src = sources.find((x) => x.org.code === code);
    if (!src) return null;
    const db = src.conn;
    const opts = { maxTimeMS: LEADS_QUERY_MS };
    const [teams, settings, roles] = await Promise.all([
      db.collection("teams").find({ status: { $ne: "inactive" } }, { projection: { leaders: 1, members: 1, name: 1 }, ...opts }).toArray(),
      db.collection("commissionsettings").find({}, { projection: { salesManager: 1 }, ...opts }).toArray(),
      db.collection("roles").find({ isSystemRole: true, roleName: "Super Admin" }, { projection: { _id: 1 }, ...opts }).toArray(),
    ]);
    const admins = roles.length
      ? await db.collection("users").find({ role: { $in: roles.map((r) => r._id) } }, { projection: { _id: 1 }, ...opts }).toArray()
      : [];
    const ids = new Set<string>();
    for (const t of teams) for (const l of (t.leaders as unknown[] | undefined) ?? []) ids.add(String(l));
    for (const c of settings) if (c.salesManager) ids.add(String(c.salesManager));
    for (const a of admins) ids.add(String(a._id));
    const avengerIds = avengersOf(teams as never, new Set(admins.map((a) => String(a._id))), remoteTeamsSetting());
    return { bosses: ids, avengerIds };
  } catch {
    return null;
  }
}

/**
 * Who the TV shows: given a lead this month or credited with a close (everybody while the leads are unknown) — and
 * on the Sales TV, not the team leaders, the Sales Manager or the Super Admins (`withBosses`: the Manager TV).
 */
function shownPeople(s: CrmState, withBosses = true): CrmPerson[] {
  const leads = s.leadsMonth;
  const bosses = withBosses ? null : s.bosses;
  return (s.people ?? []).filter((p) =>
    (!leads || (leads.get(p.id) ?? 0) > 0 || p.closingsMonth > 0) && !(bosses && bosses.has(p.id))).sort(byStanding);
}

/**
 * The order of the podium and the standings, the same for every CRM (2026-10-26: each CRM broke ties its own way, and
 * Draw had Anagha, AED 4,500, on the podium above Jerin, AED 11,000). The user: "whoever has more revenue is on top —
 * revenue first, then the closings, then the calls": the month's revenue, then the month's closings, then today's
 * calls, then the name.
 */
function byStanding(a: CrmPerson, b: CrmPerson): number {
  return b.revenueMonth - a.revenueMonth || b.closingsMonth - a.closingsMonth || b.callsToday - a.callsToday
    || a.name.localeCompare(b.name);
}

/** One CRM, brought up to date if its window has passed. Concurrent screens share one call. */
function refreshCrm(code: CrmCode, now: number): Promise<void> {
  const s = state.get(code)!;
  if (s.inflight) return s.inflight;
  // Until the people have come once, they are asked again at the live pace, not every 30 s.
  const full = now - s.fullAskedAt >= (s.people ? FULL_MS : LIVE_MS);
  const live = now - s.liveAskedAt >= LIVE_MS;
  if (!full && !live) return Promise.resolve();
  // A server from before Sales TV won't have it in five seconds either: every 30 s is enough.
  if (s.outdated && now - s.fullAskedAt < FULL_MS) return Promise.resolve();

  s.liveAskedAt = now;
  if (full) s.fullAskedAt = now;
  const params = new URLSearchParams();
  if (s.newestClose) params.set("after", s.newestClose);
  if (!full) params.set("parts", "live");

  s.inflight = (async () => {
    try {
      const target = await resolveTarget(code);
      const data = await callTarget<CrmAnswer>(target, `/sales-tv${params.size ? `?${params}` : ""}`, { method: "GET", verb: "share its Sales TV" });
      const at = Date.now();
      s.onBreak = cleanBreaks(data.onBreak);
      s.liveAt = at;
      keepCloses(code, data.closes, at);
      if (full && Array.isArray(data.people)) {
        s.people = cleanPeople(data.people);
        s.month = str(data.month) || null;
        s.peopleAt = at;
        // Unreadable this time: the last counts stand (none yet → nobody hidden).
        s.leadsMonth = (await leadsThisMonth(code, s.month)) ?? s.leadsMonth;
        const b = await bossesOf(code);
        if (b) { s.bosses = b.bosses; s.avengerIds = b.avengerIds; }
        // Unreadable this time: the last figure stands for the same day, else it is unknown.
        const today = dubaiToday();
        const money = await revenueTodayBy(code, today);
        if (money) { s.revenueToday = money; s.revenueDay = today.day; }
        else if (s.revenueDay !== today.day) { s.revenueToday = null; s.revenueDay = null; }
      }
      s.error = null;
      s.outdated = false;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not be read";
      s.outdated = /not found/i.test(message);
      s.error = s.outdated ? `${nameOf(code)}'s server needs updating — it has no Sales TV yet.` : message;
      // Who was on a break a minute ago is not shown as still on it.
      if (Date.now() - s.liveAt > 60_000) s.onBreak = [];
    } finally {
      s.inflight = null;
    }
  })();
  return s.inflight;
}

/**
 * HRMS photos for whoever is on a break and everybody in the tables (the
 * podium shows the top three's faces, 2026-10-20); asked only for emails not
 * already known, at most HRMS's 300 at a time — breaks first.
 */
function refreshPhotos(now: number): Promise<void> {
  if (photoInflight) return photoInflight;
  if (!hrmsSigningConfigured()) return Promise.resolve();
  const want = new Map<string, string>();
  const ask = (email: string, name: string) => {
    if (!email || want.size >= PHOTO_BATCH) return;
    const known = photos.get(email);
    if (!known || known.until <= now) want.set(email, name);
  };
  for (const s of state.values()) for (const b of s.onBreak) ask(b.email, b.name);
  for (const s of state.values()) for (const p of shownPeople(s)) ask(p.email, p.name);
  if (!want.size) return Promise.resolve();
  const asked = [...want].map(([email, name]) => ({ email, name: name || undefined }));
  photoInflight = (async () => {
    try {
      const rows = await workModes(asked);
      const at = Date.now();
      asked.forEach((p, i) => {
        const row = rows[i];
        const url = row && typeof row.photoUrl === "string" && /^https?:\/\//.test(row.photoUrl) ? row.photoUrl : null;
        photos.set(p.email, { url, until: at + PHOTO_MS });
      });
    } catch {
      // Initials for now, and HRMS is not asked again for a couple of minutes.
      const at = Date.now();
      for (const p of asked) photos.set(p.email, { url: null, until: at + PHOTO_FAIL_MS });
    } finally {
      photoInflight = null;
    }
  })();
  return photoInflight;
}

const within = (p: Promise<unknown>, ms: number) => Promise.race([p, new Promise((ok) => setTimeout(ok, ms))]);

export interface SalesTvOptions {
  since?: unknown;
  publicView?: boolean;
  /** The Manager TV: team leaders, the Sales Manager and Super Admins in the tables too (the Sales TV hides them). */
  withBosses?: boolean;
  /** Not listed (the user, 2026-10-31: dilshad off the Manager TV) — CRM user names or emails, any case. Their figures
      still count in the CRM's totals, as `hidden`. */
  hide?: string[];
  /** Ticked off the screen on its Root page (models/TvHidden.ts, 2026-12-09), by CRM user id; treated as `hide`. */
  hideIds?: Partial<Record<CrmCode, Set<string>>>;
}

/**
 * The whole screen: the three CRMs' tables, who is on a break, and the closes
 * of the last two hours (newest first). `since` (an instant) keeps only closes
 * Root first saw after it — a screen passes the previous answer's serverTime.
 * The public view carries no email anywhere, and no CRM error beyond a plain
 * sentence.
 */
/** One CRM's card on the screen — its people as the TV shows them, today's money, anybody not listed. */
function crmCard(code: CrmCode, s: CrmState, opts: SalesTvOptions, pub: boolean) {
  const status = s.error ? (s.outdated ? "outdated" : "error") : s.people ? "ok" : "loading";
  const error = !s.error ? null : s.outdated ? s.error : pub ? `${nameOf(code)} can't be reached right now.` : s.error;
  const hide = new Set((opts.hide ?? []).map((v) => v.trim().toLowerCase()).filter(Boolean));
  const listed = shownPeople(s, opts.withBosses === true);
  const ticked = opts.hideIds?.[code];
  const hiddenOnes = listed.filter((p) => hide.has(p.name.toLowerCase()) || (p.email && hide.has(p.email)) || ticked?.has(p.id) === true);
  const sum = (k: keyof CrmPerson) => hiddenOnes.reduce((a, p) => a + (Number(p[k]) || 0), 0);
  // Today's money on the TV's people, the hidden ones too — unknown while the CRM's database can't be read.
  const revenueToday = s.revenueToday && s.revenueDay === dubaiToday().day
    ? Math.round(listed.reduce((a, p) => a + (s.revenueToday!.get(p.id) ?? 0), 0) * 100) / 100
    : null;
  const row = (p: CrmPerson) => {
    const photoUrl = (p.email && photos.get(p.email)?.url) || null;
    return pub ? {
      id: p.id, name: p.name, team: p.team, closingsMonth: p.closingsMonth, closingsToday: p.closingsToday,
      callsToday: p.callsToday, connectedToday: p.connectedToday, talkSecondsToday: p.talkSecondsToday, photoUrl,
      revenueMonth: p.revenueMonth,
    } : { ...p, photoUrl };
  };
  const people = listed.filter((p) => !hiddenOnes.includes(p)).map(row);
  // Remote: who is not in Team Avengers — their own card behind an arrow (2026-11-06).
  const otherIds = code === "remote"
    ? othersOf(listed.filter((p) => !hiddenOnes.includes(p)), s.avengerIds)
    : [];
  return {
    code, name: nameOf(code), status, error, month: s.month,
    peopleUpdatedAt: s.peopleAt ? new Date(s.peopleAt).toISOString() : null,
    liveUpdatedAt: s.liveAt ? new Date(s.liveAt).toISOString() : null,
    people,
    revenueToday,
    // The people the answer leaves out of the list, to show on a button (the Manager TV's "Show dilshad", 2026-11-06).
    ...(hiddenOnes.length ? { hiddenPeople: hiddenOnes.map(row) } : {}),
    ...(otherIds.length ? { split: { otherIds, otherName: TV_REMOTE_OTHERS_NAME } } : {}),
    ...(hiddenOnes.length ? {
      hidden: {
        count: hiddenOnes.length, closingsMonth: sum("closingsMonth"), closingsToday: sum("closingsToday"), revenueMonth: sum("revenueMonth"),
        callsToday: sum("callsToday"), connectedToday: sum("connectedToday"), talkSecondsToday: sum("talkSecondsToday"),
      },
    } : {}),
  };
}

/**
 * Team Avengers' people, by CRM user id (2026-11-06): everybody in the team(s) named — REMOTE TEAM — leaders and
 * members; only if no team has that name, the ones a Super Admin leads.
 */
export function avengersOf(
  teams: Array<{ name?: unknown; leaders?: unknown[]; members?: unknown[] }>,
  adminIds: Set<string>,
  names: string[],
): Set<string> {
  const named = new Set(names);
  const byName = teams.filter((t) => named.has(str(t.name).toLowerCase().replace(/\s+/g, " ")));
  const chosen = byName.length ? byName : teams.filter((t) => (t.leaders ?? []).some((l) => adminIds.has(String(l))));
  return new Set(chosen.flatMap((t) => [...(t.leaders ?? []), ...(t.members ?? [])].map(String)));
}

/**
 * Of Remote's people, the ones outside Team Avengers (`members`: its people's CRM user ids): their ids. Nobody while
 * its people are unknown or none — then the card is Remote's whole list, as before.
 */
export function othersOf(people: Array<{ id: string }>, members: Set<string> | null): string[] {
  if (!members || members.size === 0) return [];
  return people.filter((p) => !members.has(p.id)).map((p) => p.id);
}

export async function salesTv(opts: SalesTvOptions = {}) {
  const now = Date.now();
  await crmNames();
  await within(Promise.all(SALES_TV_CRMS.map((c) => refreshCrm(c, now))), WAIT_MS);
  await within(refreshPhotos(Date.now()), PHOTO_WAIT_MS);
  dropOldCloses(Date.now());

  const pub = opts.publicView === true;
  const since = validIso(opts.since) ? Date.parse(opts.since as string) : null;

  const crms = SALES_TV_CRMS.map((code) => crmCard(code, state.get(code)!, opts, pub));

  const onBreak = SALES_TV_CRMS.flatMap((code) => state.get(code)!.onBreak.map((b) => {
    const photoUrl = (b.email && photos.get(b.email)?.url) || null;
    const row = { ...b, crm: code, crmName: nameOf(code), photoUrl };
    if (!pub) return row;
    const { email: _email, ...open } = row;
    return open;
  })).sort((a, b) => Date.parse(a.since) - Date.parse(b.since));

  const closeList = [...closes.values()]
    .filter((c) => since === null || Date.parse(c.seenAt) > since)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .map((c) => {
      const row = { ...c, crmName: nameOf(c.crm) };
      if (!pub) return row;
      const { closerEmail: _email, ...open } = row;
      return open;
    });

  return { serverTime: new Date().toISOString(), crms, onBreak, closes: closeList };
}

// ── A month gone by (the user, 2026-11-01: "the October managers TV leaderboard — switch months") ─────────────────

/** The first month the TVs can show: commission and these boards began in October 2026. */
export const FIRST_TV_MONTH = "2026-10";
const PAST_KEEP_MS = 5 * 60_000;

/** This Dubai month, "2026-11". */
export function dubaiMonthNow(): string {
  return new Date(Date.now() + DUBAI_OFFSET_MS).toISOString().slice(0, 7);
}

/** A month the TV can show as it ended: a real month, from FIRST_TV_MONTH, before this one. */
export function isPastTvMonth(v: unknown): v is string {
  return typeof v === "string" && MONTH.test(v) && v >= FIRST_TV_MONTH && v < dubaiMonthNow();
}

const pastMonths = new Map<string, { at: number; states: Map<CrmCode, CrmState> | null; inflight: Promise<Map<CrmCode, CrmState>> | null }>();

/** Each CRM's standings for the month, asked once and kept a few minutes — a month gone by no longer changes much. */
async function pastStates(month: string): Promise<Map<CrmCode, CrmState>> {
  const had = pastMonths.get(month);
  if (had?.states && Date.now() - had.at < PAST_KEEP_MS) return had.states;
  if (had?.inflight) return had.inflight;
  const entry = { at: had?.at ?? 0, states: had?.states ?? null, inflight: null as Promise<Map<CrmCode, CrmState>> | null };
  entry.inflight = (async () => {
    const states = new Map<CrmCode, CrmState>();
    await Promise.all(SALES_TV_CRMS.map(async (code) => {
      const s: CrmState = {
        code, people: null, month, leadsMonth: null, bosses: null, avengerIds: null, revenueToday: null, revenueDay: null, onBreak: [], fullAskedAt: 0, liveAskedAt: 0, peopleAt: 0, liveAt: 0,
        error: null, outdated: false, newestClose: null, inflight: null,
      };
      try {
        const target = await resolveTarget(code);
        const data = await callTarget<CrmAnswer>(target, `/sales-tv?month=${month}`, { method: "GET", verb: "share its Sales TV" });
        // A CRM from before the month switch answers with this month: not shown as if it were the one asked for.
        if (str(data.month) !== month || !Array.isArray(data.people)) {
          s.outdated = true;
          s.error = `${nameOf(code)}'s server needs updating to show a past month.`;
        } else {
          s.people = cleanPeople(data.people).map((p) => ({ ...p, closingsToday: 0, callsToday: 0, connectedToday: 0, talkSecondsToday: 0 }));
          s.peopleAt = Date.now();
          s.leadsMonth = await leadsThisMonth(code, month);
          const b = await bossesOf(code);
          s.bosses = b?.bosses ?? null;
          s.avengerIds = b?.avengerIds ?? null;
        }
      } catch (error) {
        s.error = error instanceof Error ? error.message : "Could not be read";
      }
      states.set(code, s);
    }));
    pastMonths.set(month, { at: Date.now(), states, inflight: null });
    return states;
  })().finally(() => { const e = pastMonths.get(month); if (e) e.inflight = null; });
  pastMonths.set(month, entry);
  return entry.inflight;
}

/** The screen for a month gone by: each CRM's standings as the month ended — no breaks, no closes, nothing of today. */
export async function salesTvMonth(month: string, opts: SalesTvOptions = {}) {
  await crmNames();
  const states = await pastStates(month);
  const pub = opts.publicView === true;
  const crms = SALES_TV_CRMS.map((code) => crmCard(code, states.get(code)!, opts, pub));
  return { serverTime: new Date().toISOString(), month, crms, onBreak: [] as TvBreak[], closes: [] as TvClose[] };
}

// ── A month gone by, up to a day of it (the Manager TV's second pill, 2026-12-15) ────────────────────────────────────

const BY_DAY_QUERY_MS = 20_000;

/**
 * A month from its 1st to the end of a day of it, in whole Dubai days — the whole month when it has fewer days. Whole
 * days because a day is all the CRMs keep of a payment (00:00 UTC of the date typed in their forms, 00:00 in Dubai from
 * a close): both fall inside their own day here, and outside the next.
 */
export function monthToDay(month: string, day: number): { from: Date; to: Date } {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const to = Math.min(Date.UTC(y, m, 1), Date.UTC(y, m - 1, Math.max(1, Math.floor(day)) + 1));
  return { from: new Date(Date.UTC(y, m - 1, 1) - DUBAI_OFFSET_MS), to: new Date(to - DUBAI_OFFSET_MS) };
}

/**
 * Each CRM's money in a month gone by, up to the end of a day of it (AED): the payments collected by then on the leads
 * of the people that month's board lists — the bosses and the hidden too, as the Manager TV's header counts a month —
 * read from the CRM's database as "today" is. Null for a CRM whose board for that month, or whose database, can't be
 * read.
 */
export async function crmsMonthToDay(month: string, day: number): Promise<Record<CrmCode, number | null>> {
  const states = await pastStates(month);
  const range = monthToDay(month, day);
  const out = { delta: null, draw: null, remote: null } as Record<CrmCode, number | null>;
  await Promise.all(SALES_TV_CRMS.map(async (code) => {
    const s = states.get(code);
    if (!s?.people) return;
    const by = await revenueTodayBy(code, range, BY_DAY_QUERY_MS);
    if (by) out[code] = Math.round(shownPeople(s, true).reduce((a, p) => a + (by.get(p.id) ?? 0), 0) * 100) / 100;
  }));
  return out;
}

/** For the check script: forget the months asked for. */
export function resetPastMonthsForTests(): void {
  pastMonths.clear();
}
