import crypto from "node:crypto";
import { Types } from "mongoose";
import { env } from "../config/env.js";
import {
  PocketRecording, PocketSyncState,
  type IPocketActionItem, type IPocketClient, type IPocketRecorder, type IPocketRecording, type IPocketSegment, type PocketClientKind,
} from "../models/PocketRecording.js";
import { PocketPerson } from "../models/PocketPerson.js";
import { AdminUser } from "../models/AdminUser.js";
import { Organization } from "../models/Organization.js";
import { getSources } from "./crmConnections.js";
import { periodOf } from "./callsService.js";
import { callTarget, httpError, resolveTarget } from "../lib/targetClient.js";
import * as pocket from "../lib/pocketClient.js";

/*
 * Pocket recordings in Root (the user, 2026-12-07: "only i need only in root"). Pocket — a recorder on the back of a
 * phone, or its desktop app on a Zoom / Meet / Teams call — turns a meeting into a transcript, a summary and action
 * items. Root keeps its own copy of each and shows it on Root's pages only; no other portal is changed, and Root only
 * ever *reads* from them.
 *
 * How a recording gets here:
 *   - Pocket's webhook (routes/pocketWebhookRoutes.ts), signed with POCKET_WEBHOOK_SECRET. Pocket waits 30 seconds at
 *     most and never sends a failed delivery again, so the work happens after the answer;
 *   - and every POCKET_POLL_MINUTES, the last few days of recordings asked of Pocket — the safety net for whatever
 *     the webhook missed, and a second try for anything Pocket could not be asked for.
 * Either way the recording itself is then asked of Pocket's API, so there is one shape to read; the webhook's own copy
 * is used only when Pocket's API cannot be reached. Nothing recorded before POCKET_SYNC_FROM is taken.
 *
 * Who recorded it — by the address Pocket gives, the way Root already puts people together across portals:
 *   1. a Pocket user mapped by hand (PocketPerson);
 *   2. a sales CRM's user (each CRM's database, read only, as the Salespeople pages read it);
 *   3. a CS Portal account (its /service/user?email=);
 *   4. a Root admin.
 *
 * Who it was with — only when exactly one fits, otherwise the ones that fit are kept as candidates:
 *   1. that person's call at the same time: Sales CRM's and Draw's 3CX calls and Banglore's click-to-calls from their
 *      databases (read only), which give the lead; CS Portal's 3CX calls through its /service/calls, the route the
 *      3CX calls page uses, which gives the student's name;
 *   2. else an LMS meeting then, with that person as the mentor or as the one who booked it (the LMS's /service/mentors,
 *      as the Mentor calendar reads it), which gives the attendees' names;
 *   3. else nobody — a root admin can type the client, and that is never replaced by a match.
 */

const UAE_MS = 4 * 3_600_000;
const STATE_ID = "pocket";
/** How far back each poll looks, in days — a recording can reach Pocket a day or two after it was made. */
const POLL_DAYS = 3;
const MAX_POLL_PAGES = 10;
const MAX_FETCH_TRIES = 20;
/** Matching is tried again on each poll for two days: the call can reach its CRM after the recording reaches us. */
const MAX_MATCH_TRIES = 6;
const MATCH_BEFORE_MS = 3 * 60_000;
const MATCH_AFTER_MS = 60_000;
/** A webhook delivery older (or newer) than this is refused: a replayed one, or a clock gone wrong. */
const FRESH_MS = 5 * 60_000;
const PERSON_KEEP_MS = 10 * 60_000;
const PERSON_KEEP_UNKNOWN_MS = 60_000;
const QUERY_MS = 5_000;

const MAX_SEGMENTS = 8_000;
const MAX_SEGMENT_TEXT = 4_000;
const MAX_MARKDOWN = 100_000;
const MAX_ITEMS = 300;

/* ── small readers ─────────────────────────────────────────────────────────────────────────────────────────────── */

type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose => (v && typeof v === "object" && !Array.isArray(v) ? (v as Loose) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, max = 500): string => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};
const date = (v: unknown): Date | null => {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? null : t;
};
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const dubaiTime = (t: Date) => new Date(t.getTime() + UAE_MS).toISOString().slice(11, 16);
const dubaiDay = (t: Date) => new Date(t.getTime() + UAE_MS).toISOString().slice(0, 10);
const dayStart = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - UAE_MS);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* ── the webhook's signature ───────────────────────────────────────────────────────────────────────────────────── */

/**
 * Pocket signs `${X-HeyPocket-Timestamp}.${raw body}` with HMAC-SHA256 under the webhook's secret, hex, in
 * X-HeyPocket-Signature. Checked on the exact bytes received, before anything parses them; the timestamp (ms) must be
 * within five minutes, so a captured delivery cannot be sent again later.
 */
export function verifyPocketSignature(raw: Buffer, tsHeader: string, sigHeader: string, now = Date.now()): "ok" | "no_secret" | "bad" | "stale" {
  const secret = env.POCKET_WEBHOOK_SECRET.trim();
  if (!secret) return "no_secret";
  const ts = tsHeader.trim();
  const sig = sigHeader.trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^\d{9,16}$/.test(ts) || !/^[0-9a-f]{64}$/.test(sig)) return "bad";
  const expected = crypto.createHmac("sha256", secret).update(`${ts}.`).update(raw).digest("hex");
  if (!crypto.timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(sig, "utf8"))) return "bad";
  const ms = Number(ts) < 1e12 ? Number(ts) * 1000 : Number(ts);
  return Math.abs(now - ms) > FRESH_MS ? "stale" : "ok";
}

/* ── Pocket's recording, read into ours ────────────────────────────────────────────────────────────────────────── */

interface Normalized {
  pocketId: string;
  title: string;
  recordingAt: Date | null;
  durationSec: number;
  language: string;
  pocketState: string;
  tags: string[];
  summary: { title: string; markdown: string; bullets: string[] };
  actionItems: IPocketActionItem[];
  transcript: IPocketSegment[];
  speakers: { label: string; name: string }[];
  pocketCreatedAt: Date | null;
  pocketUpdatedAt: Date | null;
  recorderEmail: string;
  recorderName: string;
  pocketUserId: string;
}

/** The newest finished summarization, from either an object keyed by its id (the webhook's) or a list. */
function pickSummary(raw: unknown): { title: string; markdown: string; bullets: string[]; actionItems: IPocketActionItem[] } {
  const all = (Array.isArray(raw) ? raw : Object.values(obj(raw))).map(obj).filter((e) => Object.keys(e).length);
  const when = (e: Loose) => date(e.updatedAt ?? e.updated_at ?? e.createdAt ?? e.created_at)?.getTime() ?? 0;
  const done = (e: Loose) => /complete/i.test(str(e.processingStatus ?? e.processing_status, 40));
  all.sort((a, b) => Number(done(b)) - Number(done(a)) || when(b) - when(a));
  const e = all[0] ?? {};
  const v = Object.keys(obj(e.v2)).length ? obj(e.v2) : e;
  const summary = obj(v.summary);
  const items = obj(v.actionItems ?? v.action_items);
  const list = arr(items.actionItems ?? items.action_items ?? (Array.isArray(v.actionItems) ? v.actionItems : []));
  return {
    title: str(summary.title, 300),
    markdown: str(summary.markdown ?? v.markdown, MAX_MARKDOWN),
    bullets: arr(summary.bulletPoints ?? summary.bullet_points).map((b) => str(b, 1000)).filter(Boolean).slice(0, 50),
    actionItems: list.map(obj).slice(0, MAX_ITEMS).map((a) => ({
      id: str(a.id ?? a.globalActionItemId, 120),
      title: str(a.title ?? a.text, 1000),
      dueDate: str(a.dueDate ?? a.due_date, 40),
      status: str(a.status, 40),
      done: a.isCompleted === true || a.is_completed === true || /^(done|completed?)$/i.test(str(a.status, 40)),
    })).filter((a) => a.title),
  };
}

/** Pocket's API answer (`data`) or its webhook payload — the two spell things differently, so both spellings. */
function normalize(raw: unknown): Normalized | null {
  const top = obj(raw);
  const rec = Object.keys(obj(top.recording)).length ? obj(top.recording) : top;
  const pocketId = str(rec.id, 120);
  if (!pocketId) return null;
  const by = obj(rec.recorded_by ?? rec.recordedBy);
  const user = obj(top.user);
  const speakerMap = obj(top.speakers ?? rec.speakers);
  const speakers = Object.entries(speakerMap).map(([label, v]) => ({ label: label.slice(0, 80), name: str(obj(v).name, 120) })).filter((x) => x.name);
  const nameOf = new Map(speakers.map((x) => [x.label, x.name]));
  const tSrc = top.transcript ?? rec.transcript;
  const segments = Array.isArray(tSrc) ? tSrc : arr(obj(tSrc).segments);
  const summary = pickSummary(top.summarizations ?? rec.summarizations);
  return {
    pocketId,
    title: str(rec.title, 300),
    recordingAt: date(rec.recording_at ?? rec.recordingAt ?? rec.created_at ?? rec.createdAt),
    durationSec: Math.max(0, Math.round(num(rec.duration))),
    language: str(rec.language, 60),
    pocketState: str(rec.state, 40),
    tags: arr(rec.tags).map((t) => (typeof t === "string" ? str(t, 80) : str(obj(t).name, 80))).filter(Boolean).slice(0, 30),
    summary: { title: summary.title, markdown: summary.markdown, bullets: summary.bullets },
    actionItems: summary.actionItems,
    transcript: segments.map(obj).slice(0, MAX_SEGMENTS).map((s) => {
      const speaker = str(s.speaker, 80);
      return { start: num(s.start), end: num(s.end), speaker, name: str(s.speakerName ?? s.speaker_name, 120) || nameOf.get(speaker) || "", text: str(s.text, MAX_SEGMENT_TEXT) };
    }).filter((s) => s.text),
    speakers,
    pocketCreatedAt: date(rec.created_at ?? rec.createdAt),
    pocketUpdatedAt: date(rec.updated_at ?? rec.updatedAt),
    recorderEmail: str(by.email ?? user.email, 200).toLowerCase(),
    recorderName: str(by.display_name ?? by.displayName, 120),
    pocketUserId: str(by.user_id ?? by.userId ?? user.id, 120),
  };
}

/* ── where Pocket starts counting ──────────────────────────────────────────────────────────────────────────────── */

async function syncFrom(): Promise<Date> {
  const set = env.POCKET_SYNC_FROM.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(set) && !Number.isNaN(Date.parse(`${set}T00:00:00Z`))) return dayStart(set);
  const had = await PocketSyncState.findById(STATE_ID).lean();
  if (had?.syncFrom) return had.syncFrom;
  const now = new Date();
  await PocketSyncState.updateOne({ _id: STATE_ID }, { $setOnInsert: { syncFrom: now } }, { upsert: true });
  await PocketSyncState.updateOne({ _id: STATE_ID, syncFrom: null }, { $set: { syncFrom: now } });
  return (await PocketSyncState.findById(STATE_ID).lean())?.syncFrom ?? now;
}

/* ── who recorded it ───────────────────────────────────────────────────────────────────────────────────────────── */

type Who = Omit<IPocketRecorder, "email" | "pocketUserId" | "pocketName">;
const personCache = new Map<string, { at: number; who: Who | null }>();

async function lookupPerson(email: string): Promise<Who | null> {
  // 1. The sales CRMs, in the registry's order; an active account before an inactive one.
  try {
    const { sources } = await getSources();
    const found: { who: Who; active: boolean }[] = [];
    for (const src of sources) {
      const u = await src.conn.collection("users")
        .findOne({ email }, { projection: { name: 1, status: 1 }, maxTimeMS: QUERY_MS }).catch(() => null);
      if (u) {
        found.push({
          who: { portal: src.org.code, portalName: src.org.name || src.org.code, userId: String(u._id), name: str(u.name, 120) || email, role: "Salesperson", how: "email" },
          active: u.status !== "inactive",
        });
      }
    }
    const pick = found.find((f) => f.active) ?? found[0];
    if (pick) return pick.who;
  } catch { /* a CRM that can't be read: try the others */ }
  // 2. CS Portal.
  try {
    const target = await resolveTarget("commission");
    const a = await callTarget<{ exists?: boolean; name?: string; roleName?: string | null }>(
      target, `/user?email=${encodeURIComponent(email)}`, { method: "GET", verb: "say who made a Pocket recording" },
    );
    if (a?.exists) return { portal: "commission", portalName: target.name || "CS Portal", userId: "", name: str(a.name, 120) || email, role: str(a.roleName, 80), how: "email" };
  } catch { /* CS Portal not set up here, or not answering */ }
  // 3. Root's own admins.
  const admin = await AdminUser.findOne({ email }).select("name").lean<{ _id: Types.ObjectId; name?: string } | null>().catch(() => null);
  if (admin) return { portal: "root", portalName: "Root", userId: String(admin._id), name: str(admin.name, 120) || email, role: "", how: "email" };
  return null;
}

async function resolvePerson(emailRaw: string, pocketName: string, pocketUserId: string): Promise<IPocketRecorder> {
  const email = emailRaw.trim().toLowerCase();
  const base: IPocketRecorder = { email, pocketUserId, pocketName, portal: "", portalName: "", userId: "", name: pocketName || email, role: "", how: "" };
  if (!email) return base;
  const map = await PocketPerson.findOne({ email }).lean();
  if (map) return { ...base, portal: map.portal, portalName: map.portalName, userId: map.userId, name: map.name, role: map.role, how: "map" };
  const had = personCache.get(email);
  if (had && Date.now() - had.at < (had.who ? PERSON_KEEP_MS : PERSON_KEEP_UNKNOWN_MS)) return had.who ? { ...base, ...had.who } : base;
  const who = await lookupPerson(email);
  personCache.set(email, { at: Date.now(), who });
  return who ? { ...base, ...who } : base;
}

/** For the check script: forget every person looked up. */
export function resetPocketPeopleForTests(): void { personCache.clear(); }

/* ── who it was with ───────────────────────────────────────────────────────────────────────────────────────────── */

interface Found { kind: PocketClientKind; portal: string; portalName: string; id: string; name: string; detail: string; by: "3cx" | "lms_meeting" }

/** Where each sales CRM keeps its calls, and what its fields are called. Remote has no calls. */
const CRM_CALLS: Record<string, { coll: string; user: string; at: string; lead: string; name: string; label: string }> = {
  delta: { coll: "threecxcalls", user: "user", at: "startedAt", lead: "lead", name: "leadName", label: "3CX call" },
  draw: { coll: "leadcalls", user: "user", at: "startedAt", lead: "lead", name: "leadName", label: "3CX call" },
  banglore: { coll: "calllogs", user: "initiatedBy", at: "callDate", lead: "leadId", name: "contactName", label: "Call" },
};

async function crmCallClients(rec: IPocketRecording, from: Date, to: Date): Promise<Found[]> {
  const cfg = CRM_CALLS[rec.recorder.portal];
  if (!cfg || !Types.ObjectId.isValid(rec.recorder.userId)) return [];
  const { sources, failures } = await getSources();
  const src = sources.find((s) => s.org.code === rec.recorder.portal);
  if (!src) throw new Error(failures.find((f) => f.code === rec.recorder.portal)?.error ?? `${rec.recorder.portalName || rec.recorder.portal}'s database is not configured on this server`);
  const calls = await src.conn.collection(cfg.coll).find(
    { [cfg.user]: new Types.ObjectId(rec.recorder.userId), [cfg.at]: { $gte: from, $lte: to }, [cfg.lead]: { $ne: null } },
    { projection: { [cfg.at]: 1, [cfg.lead]: 1, [cfg.name]: 1 }, sort: { [cfg.at]: 1 }, limit: 30, maxTimeMS: QUERY_MS },
  ).toArray();
  const byLead = new Map<string, { name: string; at: Date | null }>();
  for (const c of calls) {
    const id = String(c[cfg.lead] ?? "");
    if (!id || byLead.has(id)) continue;
    byLead.set(id, { name: str(c[cfg.name], 160), at: c[cfg.at] instanceof Date ? c[cfg.at] : date(c[cfg.at]) });
  }
  // A call that carries no name: the lead's own, from the same database.
  const nameless = [...byLead.entries()].filter(([id, v]) => !v.name && Types.ObjectId.isValid(id)).map(([id]) => new Types.ObjectId(id));
  if (nameless.length) {
    const leads = await src.conn.collection("leads").find({ _id: { $in: nameless } }, { projection: { name: 1 }, maxTimeMS: QUERY_MS }).toArray().catch(() => []);
    for (const l of leads) { const v = byLead.get(String(l._id)); if (v) v.name = str(l.name, 160); }
  }
  return [...byLead.entries()].map(([id, v]) => ({
    kind: "lead" as const, portal: src.org.code, portalName: src.org.name || src.org.code, id, name: v.name || "Lead",
    detail: `${cfg.label} ${v.at ? dubaiTime(v.at) : ""}`.trim(), by: "3cx" as const,
  }));
}

/** CS Portal's 3CX calls of that person around the recording — through its calls route, which names the student. */
async function csCallClients(rec: IPocketRecording, from: Date, to: Date): Promise<{ found: Found[]; userId: string }> {
  const target = await resolveTarget("commission");
  const q = (extra: Record<string, string>) => new URLSearchParams({ from: dubaiDay(from), to: dubaiDay(to), ...extra }).toString();
  let key = rec.recorder.userId ? `u:${rec.recorder.userId}` : "";
  if (!key) {
    const a = await callTarget<{ people?: { key?: string; email?: string }[] }>(target, `/calls?${q({ list: "0" })}`, { method: "GET", verb: "share its calls" });
    key = str(arr(a.people).map(obj).find((p) => str(p.email, 200).toLowerCase() === rec.recorder.email)?.key, 80);
  }
  if (!key.startsWith("u:")) return { found: [], userId: "" };
  const b = await callTarget<{ calls?: unknown[] }>(target, `/calls?${q({ person: key, limit: "200" })}`, { method: "GET", verb: "share its calls" });
  const byName = new Map<string, Found>();
  for (const c of arr(b.calls).map(obj)) {
    const at = date(c.startedAt);
    const name = str(c.contact, 160);
    if (!at || at < from || at > to || !name || byName.has(name)) continue;
    byName.set(name, { kind: "student", portal: "commission", portalName: target.name || "CS Portal", id: "", name, detail: `3CX call ${dubaiTime(at)}`, by: "3cx" });
  }
  return { found: [...byName.values()], userId: key.slice(2) };
}

/** An LMS meeting at the time, with that person as its mentor or as the one who booked it. */
async function lmsMeetingClients(rec: IPocketRecording, from: Date, to: Date): Promise<Found[]> {
  if (!rec.recorder.email) return [];
  const target = await resolveTarget("lms");
  const params = new URLSearchParams({ from: new Date(from.getTime() - 3_600_000).toISOString(), to: new Date(to.getTime() + 3_600_000).toISOString() });
  if (target.remoteOrgId) params.set("remoteOrgId", target.remoteOrgId);
  const data = await callTarget<{ mentors?: unknown[] }>(target, `/mentors?${params}`, { method: "GET", verb: "list its mentors" });
  const out = new Map<string, Found>();
  for (const m of arr(data.mentors).map(obj)) {
    const mentorIsMe = str(m.email, 200).toLowerCase() === rec.recorder.email;
    for (const v of arr(m.meetings).map(obj)) {
      if (!mentorIsMe && str(v.bookedByEmail, 200).toLowerCase() !== rec.recorder.email) continue;
      const start = date(v.startsAt);
      if (!start) continue;
      const end = new Date(start.getTime() + Math.max(1, num(v.durationMins)) * 60_000);
      if (!(start < to && end > from)) continue;
      const id = str(v.id, 120) || `${str(m.email, 200)}|${start.toISOString()}`;
      if (out.has(id)) continue;
      const names = arr(v.attendeeNames).map((n) => str(n, 120)).filter(Boolean);
      const title = str(v.title, 200) || "Meeting";
      out.set(id, {
        kind: "meeting", portal: "lms", portalName: target.name || "LMS", id: str(v.id, 120), name: names.join(", ") || title,
        detail: `${title} with ${str(m.name, 120) || "a mentor"}, ${dubaiTime(start)}`.slice(0, 300), by: "lms_meeting",
      });
    }
  }
  return [...out.values()];
}

/** Puts the client on a recording when exactly one fits; never touches one named by hand. */
async function matchRecording(rec: IPocketRecording): Promise<void> {
  if (rec.state !== "stored" || rec.client?.by === "hand" || !rec.recordingAt) return;
  const start = new Date(rec.recordingAt).getTime();
  const from = new Date(start - MATCH_BEFORE_MS);
  const to = new Date(start + Math.max(0, rec.durationSec) * 1000 + MATCH_AFTER_MS);
  const errors: string[] = [];
  let found: Found[] = [];
  let learnedUserId = "";
  if (CRM_CALLS[rec.recorder.portal]) {
    try { found = await crmCallClients(rec, from, to); } catch (e) { errors.push(message(e)); }
  } else if (rec.recorder.portal === "commission") {
    try { const r = await csCallClients(rec, from, to); found = r.found; learnedUserId = r.userId; } catch (e) { errors.push(message(e)); }
  }
  if (!found.length && rec.recorder.email) {
    try { found = await lmsMeetingClients(rec, from, to); } catch (e) { errors.push(message(e)); }
  }
  const now = new Date();
  const one = found.length === 1 ? found[0] : null;
  const client: IPocketClient | null = one
    ? { kind: one.kind, portal: one.portal, portalName: one.portalName, id: one.id, name: one.name, by: one.by, detail: one.detail, setBy: "", at: now }
    : null;
  await PocketRecording.updateOne(
    { _id: rec._id, "client.by": { $ne: "hand" } },
    {
      $set: {
        client,
        candidates: found.length > 1 ? found.slice(0, 10).map(({ kind, portal, id, name, detail }) => ({ kind, portal, id, name, detail })) : [],
        matchError: errors.join("; ").slice(0, 300),
        matchedAt: now,
        ...(learnedUserId && !rec.recorder.userId ? { "recorder.userId": learnedUserId } : {}),
      },
      $inc: { matchTries: 1 },
    },
  );
}

/* ── storing one recording ─────────────────────────────────────────────────────────────────────────────────────── */

const hasContent = (n: Normalized) => Boolean(n.summary.markdown || n.summary.bullets.length || n.transcript.length || n.actionItems.length || n.title);

/**
 * Asks Pocket for one recording and keeps it. `fromHook` is the webhook's own copy, used only when Pocket's API cannot
 * be asked — then `needsFetch` stays on, so the poll asks again. `hint` is what Pocket's list said of it (its time and
 * title), so one that could not be asked for still has a date and shows on the page as failed.
 */
export async function syncRecording(
  pocketId: string,
  via: "webhook" | "poll" | "hand",
  fromHook?: { event: string; payload: unknown },
  hint?: { at: Date | null; title: string },
): Promise<IPocketRecording | null> {
  const existing = await PocketRecording.findOne({ pocketId }).lean<IPocketRecording | null>();
  if (existing?.state === "ignored") return null;
  const now = new Date();
  const eventSet = fromHook ? { lastEvent: fromHook.event.slice(0, 60), lastEventAt: now } : {};

  let raw: Loose | null = null;
  let fetchError = "";
  let fetchStatus = 0;
  try {
    raw = await pocket.getRecording(pocketId);
  } catch (e) {
    fetchError = message(e);
    fetchStatus = (e as { statusCode?: number }).statusCode ?? 0;
  }
  const n = normalize(raw ?? fromHook?.payload ?? null);
  // Nothing recorded before Pocket was switched on here, unless it is already kept.
  const when = n?.recordingAt ?? hint?.at ?? null;
  if (!existing && when && when < (await syncFrom())) return null;

  if (!n || (!raw && !hasContent(n)) || n.pocketId !== pocketId) {
    const title = (n?.title || hint?.title || "").slice(0, 300);
    await PocketRecording.updateOne(
      { pocketId },
      {
        $set: {
          state: existing?.state === "stored" ? "stored" : "fetch_failed",
          needsFetch: fetchStatus !== 404,
          lastError: fetchError || "Pocket gave nothing to keep",
          ...eventSet,
        },
        // A date even so (the list's, else now), or a failed one would never show in a period on the page.
        $setOnInsert: { via, recordingAt: when ?? now, ...(title ? { title } : {}) },
        $inc: { attempts: 1 },
      },
      { upsert: true },
    );
    return null;
  }

  const recorder = await resolvePerson(n.recorderEmail || existing?.recorder?.email || "", n.recorderName, n.pocketUserId);
  // A CS Portal person's id is learned while matching; keep it while they are the same person.
  if (!recorder.userId && existing?.recorder?.userId && existing.recorder.email === recorder.email && existing.recorder.portal === recorder.portal) {
    recorder.userId = existing.recorder.userId;
  }
  const set: Loose = {
    title: n.title,
    recordingAt: n.recordingAt,
    durationSec: n.durationSec,
    language: n.language,
    pocketState: n.pocketState,
    tags: n.tags,
    summary: n.summary,
    actionItems: n.actionItems,
    transcript: n.transcript,
    speakers: n.speakers,
    pocketCreatedAt: n.pocketCreatedAt,
    pocketUpdatedAt: n.pocketUpdatedAt,
    recorder,
    state: "stored",
    needsFetch: !raw && fetchStatus !== 404,
    lastError: raw ? "" : fetchError,
    ...eventSet,
  };
  if (raw) {
    set.fetchedAt = now;
    set.attempts = 0;
  } else {
    // Only the webhook's copy: it may leave out the transcript, so what it lacks is not wiped.
    for (const k of ["transcript", "actionItems", "speakers", "tags"] as const) if (!n[k].length) delete set[k];
    if (!n.summary.markdown && !n.summary.bullets.length) delete set.summary;
    for (const k of ["title", "language", "pocketState"] as const) if (!n[k]) delete set[k];
    if (!n.durationSec) delete set.durationSec;
    for (const k of ["recordingAt", "pocketCreatedAt", "pocketUpdatedAt"] as const) if (!n[k]) delete set[k];
  }
  const update = { $set: set, $setOnInsert: { via }, ...(raw ? {} : { $inc: { attempts: 1 } }) };
  let doc: IPocketRecording | null;
  try {
    doc = await PocketRecording.findOneAndUpdate({ pocketId }, update, { upsert: true, new: true }).lean<IPocketRecording | null>();
  } catch (e) {
    // The webhook and the poll took the same new recording at once: the other one made the row.
    if ((e as { code?: number }).code !== 11000) throw e;
    doc = await PocketRecording.findOneAndUpdate({ pocketId }, update, { new: true }).lean<IPocketRecording | null>();
  }
  if (doc && !doc.client) {
    await matchRecording(doc).catch((e) => console.error("🎙️ Pocket: matching failed —", message(e)));
    doc = await PocketRecording.findById(doc._id).lean<IPocketRecording | null>();
  }
  return doc;
}

/* ── the webhook ───────────────────────────────────────────────────────────────────────────────────────────────── */

/** The events that change what Root keeps. The rest (mind maps, translations, the first upload) are left alone. */
const SYNC_EVENTS = new Set([
  "summary.completed", "summary.updated", "summary.regenerated",
  "action_items.updated", "action_items.regenerated",
  "transcript.edited", "speakers.labeled", "recording.merged",
]);

/** One delivery, already verified — run after Pocket has its answer. */
export async function handleWebhook(payload: unknown): Promise<string> {
  const p = obj(payload);
  const event = str(p.event, 60);
  await PocketSyncState.updateOne({ _id: STATE_ID }, { $set: { lastWebhookAt: new Date(), lastWebhookEvent: event } }, { upsert: true });
  if (event === "test") return "test";
  const id = str(obj(p.recording).id ?? p.recording_id ?? p.recordingId, 120);
  if (!id) return "no recording";
  if (event === "recording.deleted") {
    // Deleted in Pocket: our copy goes too. One taken out as not work stays, so the poll never brings it back.
    await PocketRecording.deleteOne({ pocketId: id, state: { $ne: "ignored" } });
    return "deleted";
  }
  if (!SYNC_EVENTS.has(event)) return "not used";
  await syncRecording(id, "webhook", { event, payload });
  return "kept";
}

/* ── the poll ──────────────────────────────────────────────────────────────────────────────────────────────────── */

let polling = false;

export interface PollResult { ran: boolean; seen: number; fetched: number; error: string; message: string }

/** The last few days asked of Pocket; whatever is new or changed is fetched, and recent unmatched ones matched again. */
export async function pollOnce(): Promise<PollResult> {
  if (!pocket.pocketConfigured()) return { ran: false, seen: 0, fetched: 0, error: "", message: "Pocket is not set up on this server — set POCKET_API_KEY" };
  if (polling) return { ran: false, seen: 0, fetched: 0, error: "", message: "Already asking Pocket" };
  polling = true;
  const startedAt = new Date();
  let seen = 0, fetched = 0, error = "";
  try {
    const from = await syncFrom();
    // A day of slack: Pocket's dates are UTC days.
    const since = new Date(Math.max(from.getTime(), Date.now() - POLL_DAYS * 86_400_000) - 86_400_000);
    for (let page = 1; page <= MAX_POLL_PAGES; page++) {
      const r = await pocket.listRecordings({ startDate: since.toISOString().slice(0, 10), page, limit: 100 });
      const items = Array.isArray(r.data) ? r.data : [];
      seen += items.length;
      const ids = items.map((i) => str(i.id, 120)).filter(Boolean);
      const have = new Map(
        (await PocketRecording.find({ pocketId: { $in: ids } }).select("pocketId state needsFetch pocketUpdatedAt").lean<IPocketRecording[]>())
          .map((d) => [d.pocketId, d]),
      );
      for (const it of items) {
        const id = str(it.id, 120);
        if (!id) continue;
        const h = have.get(id);
        if (h?.state === "ignored") continue;
        const at = date(it.recording_at ?? it.created_at);
        if (!h && at && at < from) continue;
        const changed = date(it.updated_at);
        const fresh = h && h.state === "stored" && !h.needsFetch && (!changed || (h.pocketUpdatedAt && changed <= new Date(h.pocketUpdatedAt)));
        if (fresh) continue;
        await syncRecording(id, "poll", undefined, { at, title: str(it.title, 300) });
        fetched++;
      }
      if (!r.pagination?.has_more) break;
    }
    // The ones Pocket named but could not be asked for — asked again.
    const stuck = await PocketRecording.find({ needsFetch: true, state: { $ne: "ignored" }, attempts: { $lt: MAX_FETCH_TRIES }, updatedAt: { $lt: startedAt } })
      .select("pocketId").limit(50).lean<IPocketRecording[]>();
    for (const x of stuck) { await syncRecording(x.pocketId, "poll"); fetched++; }
    // Recent ones with nobody on them: the call may have reached its CRM since.
    const loose = await PocketRecording.find({
      state: "stored", client: null, recordingAt: { $gte: new Date(Date.now() - 2 * 86_400_000) }, matchTries: { $lt: MAX_MATCH_TRIES },
    }).select("-transcript").limit(50).lean<IPocketRecording[]>();
    for (const x of loose) await matchRecording(x).catch(() => undefined);
  } catch (e) {
    error = message(e);
  } finally {
    polling = false;
    await PocketSyncState.updateOne(
      { _id: STATE_ID },
      { $set: { lastPollAt: new Date(), lastPollOk: !error, lastPollError: error, lastPollSeen: seen, lastPollFetched: fetched } },
      { upsert: true },
    ).catch(() => undefined);
  }
  return { ran: true, seen, fetched, error, message: error ? `Pocket: ${error}` : `Looked at ${seen}, fetched ${fetched}` };
}

/** Every POCKET_POLL_MINUTES while a key is set. POCKET_WORKER=false for a second process sharing the database. */
export function startPocketWorker(): void {
  if (env.POCKET_WORKER === "false") return;
  const minutes = Math.min(120, Math.max(1, Number(env.POCKET_POLL_MINUTES) || 10));
  const tick = async () => {
    if (!pocket.pocketConfigured()) return;
    try {
      const r = await pollOnce();
      if (r.error) console.error("🎙️ Pocket: asking Pocket failed —", r.error);
    } catch (e) {
      console.error("🎙️ Pocket: the poll failed —", message(e));
    }
  };
  setTimeout(tick, 30_000).unref?.();
  setInterval(tick, minutes * 60_000).unref?.();
}

/* ── the pages ─────────────────────────────────────────────────────────────────────────────────────────────────── */

const LIST_FIELDS = "-transcript -speakers -summary.markdown";

function recorderDTO(r: IPocketRecorder | undefined) {
  return {
    email: r?.email ?? "", name: r?.name || r?.pocketName || r?.email || "Unknown", pocketName: r?.pocketName ?? "",
    portal: r?.portal ?? "", portalName: r?.portalName ?? "", userId: r?.userId ?? "", role: r?.role ?? "", how: r?.how ?? "",
  };
}

function rowDTO(d: IPocketRecording) {
  const items = d.actionItems ?? [];
  return {
    id: String(d._id),
    pocketId: d.pocketId,
    state: d.state,
    title: d.title || d.summary?.title || "Untitled recording",
    recordingAt: d.recordingAt,
    durationSec: d.durationSec ?? 0,
    language: d.language ?? "",
    recorder: recorderDTO(d.recorder),
    client: d.client
      ? { kind: d.client.kind, portal: d.client.portal, portalName: d.client.portalName, id: d.client.id, name: d.client.name, by: d.client.by, detail: d.client.detail }
      : null,
    candidates: (d.candidates ?? []).length,
    bullets: (d.summary?.bullets ?? []).slice(0, 3),
    actionItems: items.length,
    openActionItems: items.filter((a) => !a.done).length,
    needsFetch: d.needsFetch ?? false,
    lastError: d.lastError ?? "",
  };
}

function detailDTO(d: IPocketRecording) {
  return {
    ...rowDTO(d),
    summary: { title: d.summary?.title ?? "", markdown: d.summary?.markdown ?? "", bullets: d.summary?.bullets ?? [] },
    actionItems: d.actionItems ?? [],
    transcript: d.transcript ?? [],
    speakers: d.speakers ?? [],
    tags: d.tags ?? [],
    candidates: d.candidates ?? [],
    client: d.client ? { ...rowDTO(d).client!, setBy: d.client.setBy, at: d.client.at } : null,
    matchError: d.matchError ?? "",
    fetchedAt: d.fetchedAt,
    lastEvent: d.lastEvent ?? "",
    via: d.via,
  };
}

const q1 = (v: unknown, max = 120) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const CODE = /^[a-z][a-z0-9-]{1,29}$/;

function periodFilter(q: Loose) {
  const period = periodOf({ from: q1(q.from, 10), to: q1(q.to, 10) });
  return { period, recordingAt: { $gte: dayStart(period.from), $lt: dayStart(addDays(period.to, 1)) } };
}

/** GET /pocket/recordings — a period's recordings (Dubai days, the last 7 by default), filtered, newest first. */
export async function listPocketRecordings(q: Loose) {
  const { period, recordingAt } = periodFilter(q);
  const filter: Loose = { state: { $ne: "ignored" }, recordingAt };
  const portal = q1(q.portal, 30);
  // Nobody known — including one Pocket could not give yet, whose maker is not known either.
  if (portal === "none") filter["recorder.portal"] = { $in: ["", null] };
  else if (portal && portal !== "all") {
    if (!CODE.test(portal)) throw httpError("Unknown portal", 400);
    filter["recorder.portal"] = portal;
  }
  const person = q1(q.person, 200).toLowerCase();
  if (person && person !== "all") {
    if (EMAIL.test(person)) filter["recorder.email"] = person;
    else {
      const [code = "", userId = ""] = person.split("|");
      if (!CODE.test(code) || !userId) throw httpError("person is an address or portal|id", 400);
      Object.assign(filter, { "recorder.portal": code, "recorder.userId": userId.slice(0, 64) });
    }
  }
  const client = q1(q.client, 20);
  if (client === "matched") filter.client = { $ne: null };
  else if (client === "unmatched") Object.assign(filter, { client: null, state: "stored" });
  else if (client === "failed") filter.state = "fetch_failed";
  const search = q1(q.search, 100);
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = [{ title: rx }, { "summary.markdown": rx }, { "summary.bullets": rx }, { "client.name": rx }, { "recorder.name": rx }, { "transcript.text": rx }];
  }
  const limit = Math.min(100, Math.max(1, Number(q.limit) || 50));
  const page = Math.max(1, Math.floor(Number(q.page) || 1));
  const [rows, total, sums] = await Promise.all([
    PocketRecording.find(filter).sort({ recordingAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).select(LIST_FIELDS).maxTimeMS(10_000).lean<IPocketRecording[]>(),
    PocketRecording.countDocuments(filter).maxTimeMS(10_000),
    PocketRecording.aggregate<{ seconds: number; matched: number; unmatched: number; failed: number }>([
      { $match: filter },
      {
        $group: {
          _id: null,
          seconds: { $sum: "$durationSec" },
          matched: { $sum: { $cond: [{ $ifNull: ["$client", false] }, 1, 0] } },
          unmatched: { $sum: { $cond: [{ $and: [{ $eq: ["$state", "stored"] }, { $not: [{ $ifNull: ["$client", false] }] }] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $eq: ["$state", "fetch_failed"] }, 1, 0] } },
        },
      },
    ]).option({ maxTimeMS: 10_000 }),
  ]);
  const s = sums[0] ?? { seconds: 0, matched: 0, unmatched: 0, failed: 0 };
  return {
    period,
    totals: { recordings: total, seconds: s.seconds, matched: s.matched, unmatched: s.unmatched, failed: s.failed },
    rows: rows.map(rowDTO),
    total,
    page,
    limit,
    configured: pocket.pocketConfigured(),
  };
}

async function findKept(id: string): Promise<IPocketRecording> {
  if (!Types.ObjectId.isValid(id)) throw httpError("No such recording", 404);
  const d = await PocketRecording.findOne({ _id: id, state: { $ne: "ignored" } }).lean<IPocketRecording | null>();
  if (!d) throw httpError("No such recording", 404);
  return d;
}

/** GET /pocket/recordings/:id — one recording in full. */
export async function getPocketRecording(id: string) {
  return detailDTO(await findKept(id));
}

/** GET /pocket/recordings/:id/audio-link — Pocket's signed link to the audio, for 10 minutes. Nothing is downloaded. */
export async function pocketAudioLink(id: string) {
  const d = await findKept(id);
  return pocket.audioUrl(d.pocketId, 600);
}

/**
 * PATCH /pocket/recordings/:id/client — the client typed by a root admin (kept over any match), or one of the
 * candidates picked (its kind, portal and id carried); an empty name clears it and lets matching try again.
 */
export async function setPocketClient(id: string, body: Loose, adminEmail: string) {
  const d = await findKept(id);
  const name = q1(body.name, 160);
  if (!name) {
    await PocketRecording.updateOne({ _id: d._id }, { $set: { client: null, candidates: [], matchTries: 0, matchError: "" } });
    const fresh = await PocketRecording.findById(d._id).lean<IPocketRecording | null>();
    if (fresh) await matchRecording(fresh).catch(() => undefined);
    return { recording: detailDTO(await findKept(id)), cleared: true };
  }
  const kind = (["lead", "student", "meeting"] as const).find((k) => k === body.kind) ?? "manual";
  const portal = q1(body.portal, 30);
  if (portal && !CODE.test(portal)) throw httpError("Unknown portal", 400);
  const org = portal ? await Organization.findOne({ code: portal }).select("name").lean<{ name?: string } | null>() : null;
  const client: IPocketClient = {
    kind, portal, portalName: org?.name || (portal === "lms" ? "LMS" : portal), id: q1(body.id, 120), name,
    by: "hand", detail: "Named by hand", setBy: adminEmail, at: new Date(),
  };
  await PocketRecording.updateOne({ _id: d._id }, { $set: { client, candidates: [] } });
  return { recording: detailDTO(await findKept(id)), cleared: false };
}

/** DELETE /pocket/recordings/:id — not work: everything about it wiped; the row kept so the poll never brings it back. */
export async function removePocketRecording(id: string, adminEmail: string) {
  const d = await findKept(id);
  await PocketRecording.updateOne({ _id: d._id }, {
    $set: {
      state: "ignored", needsFetch: false, title: "", recordingAt: null, durationSec: 0, language: "", pocketState: "", tags: [],
      summary: { title: "", markdown: "", bullets: [] }, actionItems: [], transcript: [], speakers: [],
      recorder: { email: "", pocketUserId: "", pocketName: "", portal: "", portalName: "", userId: "", name: "", role: "", how: "" },
      client: null, candidates: [], lastError: "", matchError: "", removedBy: adminEmail, removedAt: new Date(),
    },
  });
  return { pocketId: d.pocketId };
}

/** POST /pocket/recordings/:id/refetch — asked of Pocket again now. */
export async function refetchPocketRecording(id: string) {
  const d = await findKept(id);
  await syncRecording(d.pocketId, "hand");
  return detailDTO(await findKept(id));
}

/** GET /pocket/person?portal&userId&email&from&to — one person's recordings, for their Salesperson or CSE page. */
export async function personPocketRecordings(q: Loose) {
  const { period, recordingAt } = periodFilter(q);
  const portal = q1(q.portal, 30), userId = q1(q.userId, 64), email = q1(q.email, 200).toLowerCase();
  const who: Loose[] = [];
  if (portal && userId) {
    if (!CODE.test(portal)) throw httpError("Unknown portal", 400);
    who.push({ "recorder.portal": portal, "recorder.userId": userId });
  }
  if (email) {
    if (!EMAIL.test(email)) throw httpError("Not an address", 400);
    who.push({ "recorder.email": email });
  }
  if (!who.length) throw httpError("Say whose: portal and userId, or email", 400);
  const filter = { state: { $ne: "ignored" }, recordingAt, $or: who };
  const rows = await PocketRecording.find(filter).sort({ recordingAt: -1 }).limit(200).select(LIST_FIELDS).maxTimeMS(10_000).lean<IPocketRecording[]>();
  return {
    period,
    totals: { recordings: rows.length, seconds: rows.reduce((s, r) => s + (r.durationSec ?? 0), 0), matched: rows.filter((r) => r.client).length },
    rows: rows.map(rowDTO),
  };
}

/* ── the Connection tab ────────────────────────────────────────────────────────────────────────────────────────── */

const host = (u: string) => { try { return new URL(u).host; } catch { return ""; } };

/** GET /pocket/status — whether Pocket is set up, how the webhook and the poll are doing, what is kept. */
export async function pocketStatus() {
  const [st, stored, failed, unmatched, ignored] = await Promise.all([
    PocketSyncState.findById(STATE_ID).lean(),
    PocketRecording.countDocuments({ state: "stored" }),
    PocketRecording.countDocuments({ state: "fetch_failed" }),
    PocketRecording.countDocuments({ state: "stored", client: null }),
    PocketRecording.countDocuments({ state: "ignored" }),
  ]);
  const setFrom = env.POCKET_SYNC_FROM.trim();
  return {
    configured: { key: pocket.pocketConfigured(), webhookSecret: env.POCKET_WEBHOOK_SECRET.trim().length > 0 },
    webhookPath: "/api/v1/public/pocket/webhook",
    apiHost: host(env.POCKET_API_URL),
    syncFrom: /^\d{4}-\d{2}-\d{2}$/.test(setFrom) ? dayStart(setFrom) : st?.syncFrom ?? null,
    syncFromSetting: setFrom,
    pollMinutes: Math.min(120, Math.max(1, Number(env.POCKET_POLL_MINUTES) || 10)),
    worker: env.POCKET_WORKER !== "false",
    lastPoll: { at: st?.lastPollAt ?? null, ok: st?.lastPollOk ?? false, error: st?.lastPollError ?? "", seen: st?.lastPollSeen ?? 0, fetched: st?.lastPollFetched ?? 0 },
    lastWebhook: { at: st?.lastWebhookAt ?? null, event: st?.lastWebhookEvent ?? "" },
    lastTest: { at: st?.lastTestAt ?? null, ok: st?.lastTestOk ?? false, message: st?.lastTestMessage ?? "" },
    rate: pocket.pocketRate(),
    counts: { stored, failed, unmatched, ignored },
  };
}

/**
 * POST /pocket/status/test — one read of Pocket: is the key good, and whose recordings does it read (the latest 100 of
 * the last 30 days) — a key reads only its creator's unless an Enterprise superadmin made it.
 */
export async function testPocketConnection() {
  let out: { ok: boolean; message: string; recordings: number; people: { email: string; name: string; recordings: number }[] };
  try {
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    const r = await pocket.listRecordings({ startDate: since, limit: 100 });
    const items = Array.isArray(r.data) ? r.data : [];
    const people = new Map<string, { email: string; name: string; recordings: number }>();
    for (const it of items) {
      const email = str(it.recorded_by?.email, 200).toLowerCase();
      const key = email || str(it.recorded_by?.user_id, 120) || "unknown";
      const p = people.get(key) ?? { email, name: str(it.recorded_by?.display_name, 120) || email || "Unknown", recordings: 0 };
      p.recordings++;
      people.set(key, p);
    }
    const total = num(r.pagination?.total) || items.length;
    out = {
      ok: true,
      message: `Connected — ${total} recording${total === 1 ? "" : "s"} in the last 30 days, by ${people.size} ${people.size === 1 ? "person" : "people"}`,
      recordings: total,
      people: [...people.values()].sort((a, b) => b.recordings - a.recordings).slice(0, 50),
    };
  } catch (e) {
    out = { ok: false, message: message(e), recordings: 0, people: [] };
  }
  await PocketSyncState.updateOne(
    { _id: STATE_ID },
    { $set: { lastTestAt: new Date(), lastTestOk: out.ok, lastTestMessage: out.message } },
    { upsert: true },
  ).catch(() => undefined);
  return { ...out, rate: pocket.pocketRate() };
}

/** GET /pocket/people — everybody Pocket recordings came from, who Root takes them to be, and the hand mappings. */
export async function listPocketPeople() {
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  const [groups, maps] = await Promise.all([
    PocketRecording.aggregate<{ _id: string; recorder: IPocketRecorder; total: number; week: number; last: Date | null }>([
      { $match: { state: { $ne: "ignored" } } },
      { $sort: { recordingAt: -1 } },
      {
        $group: {
          _id: "$recorder.email",
          recorder: { $first: "$recorder" },
          total: { $sum: 1 },
          week: { $sum: { $cond: [{ $gte: ["$recordingAt", weekAgo] }, 1, 0] } },
          last: { $first: "$recordingAt" },
        },
      },
    ]),
    PocketPerson.find({}).lean(),
  ]);
  const mapped = new Map(maps.map((m) => [m.email, m]));
  const people = groups.map((g) => ({
    ...recorderDTO(g.recorder),
    email: g._id ?? "",
    total: g.total,
    week: g.week,
    last: g.last,
    mapped: mapped.has(g._id ?? ""),
  }));
  for (const m of maps) {
    if (groups.some((g) => g._id === m.email)) continue;
    people.push({ email: m.email, name: m.name, pocketName: "", portal: m.portal, portalName: m.portalName, userId: m.userId, role: m.role, how: "map", total: 0, week: 0, last: null, mapped: true });
  }
  people.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return { people };
}

/** Everything recorded by one address taken again as whoever it now is, and matched again unless named by hand. */
async function reResolve(email: string) {
  personCache.delete(email);
  const recs = await PocketRecording.find({ "recorder.email": email, state: { $ne: "ignored" } }).select("-transcript").limit(500).lean<IPocketRecording[]>();
  for (const r of recs) {
    const recorder = await resolvePerson(email, r.recorder?.pocketName ?? "", r.recorder?.pocketUserId ?? "");
    const rematch = r.client?.by !== "hand";
    await PocketRecording.updateOne(
      { _id: r._id },
      { $set: { recorder, ...(rematch ? { client: null, candidates: [], matchTries: 0, matchError: "" } : {}) } },
    );
    if (rematch && r.state === "stored") {
      const fresh = await PocketRecording.findById(r._id).select("-transcript").lean<IPocketRecording | null>();
      if (fresh) await matchRecording(fresh).catch(() => undefined);
    }
  }
  return recs.length;
}

/** PUT /pocket/people — say who a Pocket user is: { email, portal, userId?, name, role? }. */
export async function mapPocketPerson(body: Loose, adminEmail: string) {
  const email = q1(body.email, 200).toLowerCase();
  if (!EMAIL.test(email)) throw httpError("email must be the Pocket user's address", 400);
  const portal = q1(body.portal, 30);
  const name = q1(body.name, 120);
  const userId = q1(body.userId, 64);
  if (!name) throw httpError("name is required", 400);
  if (userId && !/^[A-Za-z0-9_-]+$/.test(userId)) throw httpError("userId is not an id", 400);
  let portalName = "Root";
  if (portal !== "root") {
    if (!CODE.test(portal)) throw httpError("portal must be a portal's code or root", 400);
    const org = await Organization.findOne({ code: portal }).select("name").lean<{ name?: string } | null>();
    if (!org) throw httpError("No such portal in the registry", 400);
    portalName = org.name || portal;
  }
  await PocketPerson.updateOne(
    { email },
    { $set: { portal, portalName, userId, name, role: q1(body.role, 80), setBy: adminEmail } },
    { upsert: true },
  );
  const recordings = await reResolve(email);
  return { email, portal, portalName, userId, name, recordings };
}

/** DELETE /pocket/people?email= — the hand mapping taken away; the address lookup again. */
export async function unmapPocketPerson(emailRaw: string) {
  const email = emailRaw.trim().toLowerCase().slice(0, 200);
  if (!EMAIL.test(email)) throw httpError("email must be the Pocket user's address", 400);
  const gone = await PocketPerson.deleteOne({ email });
  if (!gone.deletedCount) throw httpError("Nobody is mapped at that address", 404);
  const recordings = await reResolve(email);
  return { email, recordings };
}
