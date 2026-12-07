/*
 * Pocket recordings in Root (2026-12-07) — the shapes the backend's /pocket routes answer with, and the small helpers
 * the page, the recording view and the person card share. Root admins only.
 */
import { AxiosError } from "axios";

export type PocketState = "stored" | "fetch_failed" | "ignored";
export type PocketClientKind = "lead" | "student" | "meeting" | "manual";
export type PocketClientBy = "3cx" | "lms_meeting" | "hand";

export interface PocketRecorder {
  email: string;
  name: string;
  pocketName: string;
  /** A registry code, "root", or "" when nobody Root knows. */
  portal: string;
  portalName: string;
  userId: string;
  role: string;
  /** "email" found by address, "map" said by hand, "" nobody. */
  how: "email" | "map" | "";
}

export interface PocketClient {
  kind: PocketClientKind;
  portal: string;
  portalName: string;
  id: string;
  name: string;
  by: PocketClientBy;
  detail: string;
  setBy?: string;
  at?: string | null;
}

export interface PocketCandidate { kind: PocketClientKind; portal: string; id: string; name: string; detail: string }
export interface PocketActionItem { id: string; title: string; dueDate: string; status: string; done: boolean }
export interface PocketSegment { start: number; end: number; speaker: string; name: string; text: string }

export interface PocketRow {
  id: string;
  pocketId: string;
  state: PocketState;
  title: string;
  recordingAt: string | null;
  durationSec: number;
  language: string;
  recorder: PocketRecorder;
  client: PocketClient | null;
  /** How many fitted when more than one did. */
  candidates: number;
  bullets: string[];
  actionItems: number;
  openActionItems: number;
  needsFetch: boolean;
  lastError: string;
}

export interface PocketDetail extends Omit<PocketRow, "candidates" | "actionItems"> {
  summary: { title: string; markdown: string; bullets: string[] };
  actionItems: PocketActionItem[];
  transcript: PocketSegment[];
  speakers: { label: string; name: string }[];
  tags: string[];
  candidates: PocketCandidate[];
  matchError: string;
  fetchedAt: string | null;
  lastEvent: string;
  via: "webhook" | "poll" | "hand";
}

export interface PocketTotals { recordings: number; seconds: number; matched: number; unmatched: number; failed: number }

export interface PocketList {
  period: { from: string; to: string };
  totals: PocketTotals;
  rows: PocketRow[];
  total: number;
  page: number;
  limit: number;
  configured: boolean;
}

export interface PocketPersonList {
  period: { from: string; to: string };
  totals: { recordings: number; seconds: number; matched: number };
  rows: PocketRow[];
}

export interface PocketStatus {
  configured: { key: boolean; webhookSecret: boolean };
  webhookPath: string;
  apiHost: string;
  syncFrom: string | null;
  syncFromSetting: string;
  pollMinutes: number;
  worker: boolean;
  lastPoll: { at: string | null; ok: boolean; error: string; seen: number; fetched: number };
  lastWebhook: { at: string | null; event: string };
  lastTest: { at: string | null; ok: boolean; message: string };
  rate: { limit: number | null; remaining: number | null; reset: string; at: string } | null;
  counts: { stored: number; failed: number; unmatched: number; ignored: number };
}

export interface PocketTest {
  ok: boolean;
  message: string;
  recordings: number;
  people: { email: string; name: string; recordings: number }[];
}

export interface PocketPerson extends PocketRecorder {
  total: number;
  week: number;
  last: string | null;
  mapped: boolean;
}

/** Where a recording's maker works — the portals Root finds people in. */
export const POCKET_PORTALS = [
  { key: "all", label: "Every portal" },
  { key: "delta", label: "Sales CRM" },
  { key: "draw", label: "Draw" },
  { key: "banglore", label: "Banglore" },
  { key: "commission", label: "CS Portal" },
  { key: "root", label: "Root" },
  { key: "none", label: "Nobody known" },
] as const;

export const POCKET_CLIENT_FILTERS = [
  { key: "all", label: "With or without a client" },
  { key: "matched", label: "With a client" },
  { key: "unmatched", label: "Without a client" },
  { key: "failed", label: "Couldn't fetch" },
] as const;

export const CLIENT_KIND: Record<PocketClientKind, string> = { lead: "Lead", student: "Student", meeting: "Meeting", manual: "Typed" };
export const CLIENT_BY: Record<PocketClientBy, string> = { "3cx": "from their call", lms_meeting: "from the LMS meeting", hand: "named by hand" };

const UAE_MS = 4 * 3_600_000;
/** A page period's instant as its Dubai day. */
export const dubaiDay = (iso: string) => new Date(Date.parse(iso) + UAE_MS).toISOString().slice(0, 10);

/** "7 Dec 2026, 14:05" in Dubai. */
export const pocketWhen = (iso: string | null, withYear = true) =>
  iso
    ? new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Dubai", day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}), hour: "2-digit", minute: "2-digit",
    }).format(new Date(iso))
    : "—";

/** "12:04" into a recording — a transcript line's place. */
export const offset = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
};

/** What the server said, as a sentence; its 404 means Root's server is from before Pocket. */
export function pocketError(e: unknown): string {
  if (isOldServer(e)) return "Root's server is still on the previous version, so it cannot answer this yet. It works once the server is updated.";
  if (e instanceof AxiosError) return (e.response?.data as { message?: string })?.message ?? e.message;
  return e ? String(e) : "";
}

export const isForbidden = (e: unknown) => e instanceof AxiosError && e.response?.status === 403;
/** Root's own "Route not found": its server is from before Pocket (a recording not found says otherwise). */
export function isOldServer(e: unknown): boolean {
  return e instanceof AxiosError && e.response?.status === 404 && /route not found/i.test(String((e.response.data as { message?: string })?.message ?? ""));
}
