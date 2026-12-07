import { env } from "../config/env.js";
import { httpError } from "./targetClient.js";

/*
 * Talking to Pocket's public API (2026-12-07) — https://docs.heypocketai.com/docs/api.
 *
 * Read only: the list of recordings, one recording with its transcript and summaries, and a signed link to its audio.
 * The key is POCKET_API_KEY, sent as `Authorization: Bearer pk_…`; it never appears in a message, a log line or an
 * answer — a refusal says what Pocket said, nothing about the key.
 *
 * Pocket's rate limit is per key and not published; each answer's X-RateLimit-* headers are kept so the Connection
 * tab can show what is left.
 */

const TIMEOUT_MS = 15_000;

export interface PocketRate { limit: number | null; remaining: number | null; reset: string; at: string }
let lastRate: PocketRate | null = null;
export const pocketRate = (): PocketRate | null => lastRate;

export const pocketConfigured = (): boolean => env.POCKET_API_KEY.trim().length > 0;

const headerNum = (v: string | null): number | null => {
  const n = Number(v);
  return v !== null && v !== "" && Number.isFinite(n) ? n : null;
};

function keepRate(h: Headers) {
  const limit = headerNum(h.get("x-ratelimit-limit"));
  const remaining = headerNum(h.get("x-ratelimit-remaining"));
  if (limit === null && remaining === null) return;
  lastRate = { limit, remaining, reset: h.get("x-ratelimit-reset") ?? "", at: new Date().toISOString() };
}

/** What Pocket said when it refused, as a sentence — its `error` / `message`, never anything of ours. */
function refusal(body: unknown, status: number): string {
  const b = (body ?? {}) as { error?: unknown; message?: unknown; error_code?: unknown };
  const pick = [b.error, b.message].find((v) => typeof v === "string" && v.trim());
  if (typeof pick === "string") return pick.trim().slice(0, 200);
  if (b.error && typeof b.error === "object" && typeof (b.error as { message?: unknown }).message === "string") {
    return String((b.error as { message: string }).message).slice(0, 200);
  }
  return `refused with ${status}`;
}

/** Our status for Pocket's refusal: its 404 and 429 carried through, a bad key a bad gateway, the rest 502. */
const statusFor = (s: number) => (s === 404 ? 404 : s === 429 ? 429 : 502);

async function ask<T>(path: string): Promise<T> {
  if (!pocketConfigured()) throw httpError("Pocket is not set up on this server — set POCKET_API_KEY", 503);
  const base = env.POCKET_API_URL.trim().replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${base}${path}`, {
      headers: { authorization: `Bearer ${env.POCKET_API_KEY.trim()}`, accept: "application/json" },
      signal: controller.signal,
    });
    keepRate(res.headers);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const why = res.status === 401 || res.status === 403 ? `the key was refused (${res.status}) — ${refusal(body, res.status)}` : refusal(body, res.status);
      throw httpError(`Pocket would not answer: ${why}`, statusFor(res.status));
    }
    return body as T;
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode) throw err;
    throw httpError("Pocket could not be reached", 502);
  } finally {
    clearTimeout(timer);
  }
}

/* ── Pocket's own shapes, as loose as they are documented ─────────────────────────────────────────────────────── */

export interface PocketListItem {
  id?: string;
  title?: string;
  recording_at?: string;
  created_at?: string;
  updated_at?: string;
  duration?: number;
  language?: string;
  state?: string;
  recorded_by?: { display_name?: string; email?: string; user_id?: string } | null;
  [k: string]: unknown;
}
export interface PocketPage {
  data?: PocketListItem[];
  pagination?: { has_more?: boolean; page?: number; limit?: number; total?: number; total_pages?: number };
}

/** GET /public/recordings — a page of recordings; dates are UTC days. */
export function listRecordings(q: { startDate?: string; endDate?: string; page?: number; limit?: number }): Promise<PocketPage> {
  const p = new URLSearchParams();
  if (q.startDate) p.set("start_date", q.startDate);
  if (q.endDate) p.set("end_date", q.endDate);
  p.set("page", String(Math.max(1, q.page ?? 1)));
  p.set("limit", String(Math.min(100, Math.max(1, q.limit ?? 100))));
  return ask<PocketPage>(`/public/recordings?${p}`);
}

/** GET /public/recordings/{id} — one recording with its transcript and summaries (`data`). */
export async function getRecording(id: string): Promise<Record<string, unknown>> {
  const body = await ask<{ data?: Record<string, unknown> }>(
    `/public/recordings/${encodeURIComponent(id)}?include_transcript=true&include_summarizations=true`,
  );
  if (!body?.data || typeof body.data !== "object") throw httpError("Pocket returned nothing for this recording", 502);
  return body.data;
}

/** GET /public/recordings/{id}/audio-url — a link Pocket signs; the answer's shape is not documented, so any of the likely names. */
export async function audioUrl(id: string, expiresIn = 600): Promise<{ url: string; expiresIn: number }> {
  const body = await ask<{ data?: unknown; url?: unknown }>(
    `/public/recordings/${encodeURIComponent(id)}/audio-url?expires_in=${Math.min(86_400, Math.max(60, expiresIn))}`,
  );
  const d = body?.data;
  const fromObj = (o: unknown): string => {
    if (!o || typeof o !== "object") return "";
    const r = o as Record<string, unknown>;
    const v = [r.url, r.audio_url, r.audioUrl, r.signed_url, r.signedUrl, r.download_url, r.downloadUrl].find((x) => typeof x === "string" && x);
    return typeof v === "string" ? v : "";
  };
  const url = typeof d === "string" ? d : fromObj(d) || fromObj(body);
  if (!/^https:\/\//.test(url)) throw httpError("Pocket did not give a link for this recording's audio", 502);
  return { url, expiresIn };
}
