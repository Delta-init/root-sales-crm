/**
 * Checks Root's Pocket recordings (2026-12-07) against a scratch database, with Pocket's API, CS Portal and the LMS as
 * stand-ins in this check and a scratch Sales CRM database (its users, 3CX calls and leads):
 *
 *   - root admins only; the webhook needs no sign-in but a good signature over the exact bytes sent, a fresh
 *     timestamp, and JSON; a bad, tampered, stale or missing one is refused and keeps nothing;
 *   - the webhook: a new recording fetched from Pocket's API; Pocket's API down → the webhook's own copy kept and
 *     asked again later; one from before POCKET_SYNC_FROM not kept; an event Root doesn't use left alone;
 *   - the poll (POST /pocket/sync): every page of the last few days; new, changed and failed ones fetched, unchanged
 *     ones not; a failed one shows with the list's date and title, and is fetched once Pocket answers;
 *   - who made it: a Sales CRM user (by address), a CS Portal account (its id learned from its calls), a Root admin,
 *     nobody; who it was with: one 3CX call's lead (the lead's own name when the call has none), several → candidates,
 *     a CS Portal student, an LMS meeting's attendees, nobody;
 *   - the list: totals, newest first, portal / person / client / search / period / paging, bad filters refused;
 *     one in full; its audio link;
 *   - a client by hand: kept over matching, refetch and Pocket's changes; cleared → matched again; the audit never
 *     carries the client's name;
 *   - "not work": wiped, never brought back by the poll or the webhook; deleted in Pocket → gone here;
 *   - people: who the recordings came from, mapped by hand to a portal and back;
 *   - one person's recordings; the status; Root's other public routes untouched.
 *
 * Run by pocket-check.sh. Scratch databases only. Placeholder names only.
 */
import crypto from "node:crypto";
import mongoose, { Types } from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
for (const [name, value] of [["MONGODB_URI", uri], ["DELTA_MONGODB_URI", process.env.DELTA_MONGODB_URI ?? ""]] as const) {
  if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*e2e/.test(value)) {
    console.error(`Refusing to run: ${name} must be a scratch e2e database on 127.0.0.1, got "${value}"`);
    process.exit(1);
  }
}
if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(process.env.POCKET_API_URL ?? "")) {
  console.error("Refusing to run: POCKET_API_URL must be the check's stand-in on 127.0.0.1");
  process.exit(1);
}
const API = `http://127.0.0.1:${process.env.E2E_API_PORT}`;
const ROOT = `${API}/api/v1`;
const KEY = process.env.POCKET_API_KEY ?? "";
const SECRET = process.env.POCKET_WEBHOOK_SECRET ?? "";
const SYNC_FROM = process.env.POCKET_SYNC_FROM ?? "";
const PASSWORD = "PocketE2e!pass1";

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const step = (name: string) => console.log(`\n\x1b[1m${name}\x1b[0m`);
const show = (v: unknown) => JSON.stringify(v).slice(0, 500);
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000, UAE = 4 * HOUR;
const NOW = Math.floor(Date.now() / MIN) * MIN;
const ago = (ms: number) => new Date(NOW - ms);
const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);
const iso = (d: Date) => d.toISOString();
const dubaiHM = (d: Date) => new Date(d.getTime() + UAE).toISOString().slice(11, 16);
const today = new Date(Date.now() + UAE).toISOString().slice(0, 10);
const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/* ── the people ── */
const SALES_A = "sales.a@delta-e2e.test";
const CS_ONE = "cs.one@cs-e2e.test";
const MENTOR = "mentor.m@lms-e2e.test";
const STRANGER = "stranger@else-e2e.test";
const ROOT_ADMIN = "root@pocket-e2e.test";
const MEMBER = "member@pocket-e2e.test";

/* ── Pocket's recordings, as its stand-in holds them ── */
interface Summ { id: string; status: string; updated: Date; markdown: string; bullets?: string[]; items?: Json[] }
interface PRec {
  id: string; title: string; at: Date; duration: number; email: string; name: string; userId: string; updated: Date;
  inList: boolean; down: boolean; audioHttp?: boolean; segments: Json[]; speakers?: Json; summaries: Summ[]; listShape?: boolean;
}
const summarizations = (r: PRec): Json => {
  const one = (s: Summ) => ({
    id: s.id, processingStatus: s.status, updatedAt: iso(s.updated),
    v2: { summary: { title: `Summary of ${r.title}`, markdown: s.markdown, bulletPoints: s.bullets ?? [] }, actionItems: { actionItems: s.items ?? [] } },
  });
  return r.listShape ? r.summaries.map(one) : Object.fromEntries(r.summaries.map((s) => [s.id, one(s)]));
};
const listItem = (r: PRec) => ({
  id: r.id, title: r.title, recording_at: iso(r.at), created_at: iso(plus(r.at, r.duration * 1000)), updated_at: iso(r.updated),
  duration: r.duration, language: "en", state: "completed", tags: [{ name: "e2e" }],
  recorded_by: { display_name: r.name, email: r.email, user_id: r.userId },
});
const detailOf = (r: PRec) => ({
  ...listItem(r), transcript: { segments: r.segments }, summarizations: summarizations(r), ...(r.speakers ? { speakers: r.speakers } : {}),
});
const seg = (start: number, speaker: string, text: string) => ({ start, end: start + 4, speaker, text });

const T1 = ago(5 * HOUR), T2 = ago(4 * HOUR), T3 = ago(3 * HOUR), T4 = ago(150 * MIN), T5 = ago(2 * HOUR), T6 = ago(90 * MIN);
const T7 = ago(HOUR), T9 = ago(50 * MIN), T10 = ago(40 * MIN), T8 = ago(12 * DAY);
const done = (id: string, updated: Date, markdown: string, extra: Partial<Summ> = {}): Summ => ({ id, status: "completed", updated, markdown, ...extra });

const RECS: PRec[] = [
  {
    id: "pr-1", title: "Call one", at: T1, duration: 300, email: SALES_A, name: "Sales A in Pocket", userId: "pu-a", updated: plus(T1, 20 * MIN),
    inList: true, down: false,
    segments: [seg(0, "SPEAKER_0", "Hello, thanks for taking the call"), seg(4, "SPEAKER_1", "Tell me about the course")],
    speakers: { SPEAKER_0: { name: "Sales Person A" } },
    summaries: [
      done("s1", plus(T1, 10 * MIN), "Quarterly plan discussed for the course", {
        bullets: ["Wants the course", "Call back Monday", "Sends documents", "Fourth point"],
        items: [{ id: "a1", title: "Send the brochure", isCompleted: false }, { id: "a2", title: "Book a meeting", isCompleted: true }],
      }),
      { id: "s2", status: "processing", updated: plus(T1, 20 * MIN), markdown: "Draft still being written" },
    ],
  },
  {
    id: "pr-2", title: "Call two", at: T2, duration: 240, email: SALES_A, name: "Sales A in Pocket", userId: "pu-a", updated: plus(T2, 10 * MIN),
    inList: true, down: false, audioHttp: true, listShape: true,
    segments: [seg(0, "SPEAKER_0", "Two people on the line")], summaries: [done("s", plus(T2, 5 * MIN), "Two leads on the line")],
  },
  {
    id: "pr-3", title: "Call three", at: T3, duration: 120, email: SALES_A, name: "Sales A in Pocket", userId: "pu-a", updated: plus(T3, 10 * MIN),
    inList: true, down: false,
    segments: [seg(0, "SPEAKER_0", "This is a blue whale of a deal")], summaries: [done("s", plus(T3, 5 * MIN), "Big deal talk")],
  },
  {
    id: "pr-4", title: "Student call", at: T4, duration: 180, email: CS_ONE, name: "CS One in Pocket", userId: "pu-c", updated: plus(T4, 10 * MIN),
    inList: true, down: false, segments: [seg(0, "SPEAKER_0", "How are your classes going")], summaries: [done("s", plus(T4, 5 * MIN), "Classes check-in")],
  },
  {
    id: "pr-5", title: "Mentor meeting", at: T5, duration: 1800, email: MENTOR, name: "Mentor M", userId: "pu-m", updated: plus(T5, 40 * MIN),
    inList: true, down: false, segments: [seg(0, "SPEAKER_0", "Let us look at the chart")], summaries: [done("s", plus(T5, 35 * MIN), "Strategy review")],
  },
  {
    id: "pr-6", title: "Something else", at: T6, duration: 60, email: STRANGER, name: "", userId: "pu-s", updated: plus(T6, 5 * MIN),
    inList: true, down: false, segments: [seg(0, "SPEAKER_0", "Personal reminder")], summaries: [done("s", plus(T6, 3 * MIN), "A note to self")],
  },
  {
    id: "pr-7", title: "Call seven", at: T7, duration: 90, email: SALES_A, name: "Sales A in Pocket", userId: "pu-a", updated: plus(T7, 5 * MIN),
    inList: true, down: true, segments: [seg(0, "SPEAKER_0", "Following up")], summaries: [done("s", plus(T7, 3 * MIN), "Follow-up")],
  },
  {
    id: "pr-8", title: "Old call", at: T8, duration: 100, email: SALES_A, name: "Sales A in Pocket", userId: "pu-a", updated: plus(T8, 5 * MIN),
    inList: true, down: false, segments: [seg(0, "SPEAKER_0", "Long ago")], summaries: [done("s", plus(T8, 3 * MIN), "Before Pocket was on")],
  },
  {
    id: "pr-9", title: "Admin call", at: T9, duration: 60, email: ROOT_ADMIN, name: "Root in Pocket", userId: "pu-r", updated: plus(T9, 5 * MIN),
    inList: false, down: false, segments: [seg(0, "SPEAKER_0", "Admin speaking")], summaries: [done("s", plus(T9, 3 * MIN), "Admin notes")],
  },
  {
    id: "pr-10", title: "Field call", at: T10, duration: 75, email: STRANGER, name: "", userId: "pu-s", updated: plus(T10, 5 * MIN),
    inList: false, down: true, segments: [seg(0, "SPEAKER_0", "Line from Pocket's API")], summaries: [done("s", plus(T10, 3 * MIN), "From the API")],
  },
];
const rec = (id: string) => RECS.find((r) => r.id === id)!;

async function main() {
  await mongoose.connect(uri);
  if (mongoose.connection.host !== "127.0.0.1") throw new Error("not a local database");
  const db = mongoose.connection.db!;
  const deltaDb = (await mongoose.createConnection(process.env.DELTA_MONGODB_URI!).asPromise()).db!;
  const kept = (pocketId: string) => db.collection("pocketrecordings").findOne({ pocketId });

  /* ── Pocket, CS Portal and the LMS, as one stand-in ── */
  const SECRETS: Record<string, string> = { commission: "pocket-e2e-commission-secret", lms: "pocket-e2e-lms-secret" };
  const PAGE_CAP = 4; // Pocket gives fewer than asked: the poll must follow has_more
  const asked = { list: [] as Record<string, string>[], detail: [] as string[], audio: [] as Record<string, string>[], cs: [] as Record<string, string>[], lms: 0, auth: [] as string[] };
  let keyRefused = false;
  const { createServer } = await import("node:http");
  const standin = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const portal = url.pathname.split("/")[1] ?? "";
    const q = Object.fromEntries(url.searchParams);
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    if (portal === "pocket") {
      asked.auth.push(String(req.headers.authorization ?? ""));
      if (req.headers.authorization !== `Bearer ${KEY}` || keyRefused) return send(401, { success: false, error: "Invalid API key", error_code: "UNAUTHORIZED" });
      const rate = { "x-ratelimit-limit": "600", "x-ratelimit-remaining": "598", "x-ratelimit-reset": "1700000000" };
      const rest = url.pathname.slice("/pocket/api/v1".length);
      if (rest === "/public/recordings") {
        asked.list.push(q);
        const since = q.start_date ? Date.parse(`${q.start_date}T00:00:00Z`) : 0;
        const all = RECS.filter((r) => r.inList && r.at.getTime() >= since).sort((a, b) => b.at.getTime() - a.at.getTime());
        const page = Number(q.page) || 1;
        const limit = Math.min(Number(q.limit) || 20, PAGE_CAP);
        const items = all.slice((page - 1) * limit, page * limit).map(listItem);
        return send(200, { success: true, data: items, pagination: { page, limit, total: all.length, total_pages: Math.ceil(all.length / limit), has_more: page * limit < all.length } }, rate);
      }
      const audio = rest.match(/^\/public\/recordings\/([^/]+)\/audio-url$/);
      if (audio) {
        const r = RECS.find((x) => x.id === audio[1]);
        asked.audio.push({ id: audio[1]!, ...q });
        if (!r) return send(404, { success: false, error: "Recording not found" });
        return send(200, { success: true, data: { url: `${r.audioHttp ? "http" : "https"}://audio.pocket-e2e.test/${r.id}.m4a?sig=e2e`, expires_in: Number(q.expires_in) } }, rate);
      }
      const one = rest.match(/^\/public\/recordings\/([^/]+)$/);
      if (one) {
        const r = RECS.find((x) => x.id === one[1]);
        asked.detail.push(one[1]!);
        if (!r) return send(404, { success: false, error: "Recording not found" });
        if (r.down) return send(503, { success: false, error: "Service unavailable" });
        if (q.include_transcript !== "true" || q.include_summarizations !== "true") return send(400, { success: false, error: "asked without the transcript" });
        return send(200, { success: true, data: detailOf(r) }, rate);
      }
      return send(404, { success: false, error: "Not found" });
    }
    if (String(req.headers["x-portal-secret"] ?? "") !== SECRETS[portal]) return send(401, { success: false, message: "Bad secret" });
    const rest = url.pathname.slice(portal.length + 1);
    if (portal === "commission" && rest === "/api/v1/service/user") {
      return send(200, { success: true, data: (q.email ?? "").toLowerCase() === CS_ONE ? { exists: true, name: "CS Person One", roleName: "CS Executive" } : { exists: false } });
    }
    if (portal === "commission" && rest === "/api/v1/service/calls") {
      asked.cs.push(q);
      if (q.list === "0") return send(200, { success: true, data: { people: [{ key: "u:cs1", email: "CS.One@cs-e2e.test" }, { key: "-", email: "" }], calls: [] } });
      if (q.person === "u:cs1") {
        return send(200, { success: true, data: { calls: [
          { startedAt: iso(plus(T4, 10_000)), contact: "Student Sigma · STU-9" },
          { startedAt: iso(plus(T4, -2 * HOUR)), contact: "Student Far · STU-2" },
        ] } });
      }
      return send(200, { success: true, data: { calls: [] } });
    }
    if (portal === "lms" && rest === "/api/v1/service/mentors") {
      asked.lms++;
      return send(200, { success: true, data: { mentors: [
        { email: "Mentor.M@lms-e2e.test", name: "Mentor Em", meetings: [
          { id: "mt-1", title: "Strategy session", startsAt: iso(plus(T5, -2 * MIN)), durationMins: 30, attendeeNames: ["Attendee Alpha"], bookedByEmail: "cs.two@cs-e2e.test" },
        ] },
        { email: "other.mentor@lms-e2e.test", name: "Other Mentor", meetings: [
          { id: "mt-2", title: "Unrelated", startsAt: iso(plus(T6, -5 * HOUR)), durationMins: 30, attendeeNames: ["Attendee Far"], bookedByEmail: "" },
        ] },
      ] } });
    }
    return send(404, { success: false, message: "Route not found" });
  });
  await new Promise<void>((ok) => standin.listen(Number(process.env.E2E_STANDIN_PORT), "127.0.0.1", ok));

  step("Setting up: the registry, two admins, the Sales CRM's people, calls and leads");
  const { AdminUser } = await import("../models/AdminUser.js");
  const { Organization } = await import("../models/Organization.js");
  for (const [code, kind, name, sortOrder] of [
    ["delta", "crm", "Sales CRM", 1], ["draw", "crm", "Draw CRM", 3], ["commission", "commission", "CS Portal", 5],
    ["lms", "lms", "LMS", 6], ["finance-hq", "finance", "Finance HQ", 7],
  ] as [string, string, string, number][]) {
    await Organization.create({ code, kind, name, timezone: "Asia/Dubai", currency: "AED", fxToBase: 1, isActive: true, sortOrder, accent: "#2563eb" });
  }
  await AdminUser.create({ name: "Root E2E", email: ROOT_ADMIN, password: PASSWORD, role: "root_admin", status: "active" });
  await AdminUser.create({ name: "Member E2E", email: MEMBER, password: PASSWORD, role: "member", status: "active" });
  const salesA = new Types.ObjectId(), salesB = new Types.ObjectId();
  await deltaDb.collection("users").insertMany([
    { _id: salesA, name: "Sales Person A", email: SALES_A, status: "active" },
    { _id: salesB, name: "Sales Person B", email: "sales.b@delta-e2e.test", status: "active" },
  ]);
  const [L1, L2, L3, L4, L5, L9] = Array.from({ length: 6 }, () => new Types.ObjectId());
  await deltaDb.collection("leads").insertMany([{ _id: L4!, name: "Lead Four" }]);
  await deltaDb.collection("threecxcalls").insertMany([
    { user: salesA, startedAt: plus(T1, 20_000), lead: L1, leadName: "Lead One" },
    { user: salesA, startedAt: plus(T1, 200_000), lead: L1, leadName: "Lead One" }, // the same lead again: still one
    { user: salesA, startedAt: plus(T1, -30 * MIN), lead: L9, leadName: "Lead Far" }, // before the recording
    { user: salesB, startedAt: plus(T1, 30_000), lead: L5, leadName: "Lead Of Another Rep" }, // somebody else's
    { user: salesA, startedAt: plus(T1, 40_000), lead: null, leadName: "" }, // no lead
    { user: salesA, startedAt: plus(T2, 10_000), lead: L2, leadName: "Lead Two" },
    { user: salesA, startedAt: plus(T2, 60_000), lead: L3, leadName: "Lead Three" },
    { user: salesA, startedAt: plus(T3, 5_000), lead: L4, leadName: "" }, // the lead's own name, from leads
  ]);

  const login = async (email: string) => (await (await fetch(`${ROOT}/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: PASSWORD }),
  })).json())?.data?.accessToken as string;
  const root = { authorization: `Bearer ${await login(ROOT_ADMIN)}` };
  const member = { authorization: `Bearer ${await login(MEMBER)}` };
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = root): Promise<{ status: number; body: Json }> => {
    const r = await fetch(`${ROOT}${path}`, {
      method, headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const get = (path: string, headers: Record<string, string> = root) => call("GET", path, undefined, headers);
  const sync = async () => (await call("POST", "/pocket/sync")).body?.data;

  const sign = (ts: string, body: string, secret = SECRET) => crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
  const hook = async (body: string, o: { ts?: string; sig?: string; unsigned?: boolean; signedBody?: string } = {}) => {
    const ts = o.ts ?? String(Date.now());
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (!o.unsigned) {
      headers["x-heypocket-timestamp"] = ts;
      headers["x-heypocket-signature"] = o.sig ?? sign(ts, o.signedBody ?? body);
    }
    const r = await fetch(`${API}/api/v1/public/pocket/webhook`, { method: "POST", headers, body });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  // Pretty-printed on purpose: signed as sent, so a server that re-serialized the JSON before checking would fail.
  const payload = (event: string, r: PRec, extra: Record<string, unknown> = {}) => JSON.stringify({
    event, user: { id: r.userId, email: r.email },
    recording: { id: r.id, title: r.title, duration: r.duration, language: "en", recordingAt: iso(r.at), createdAt: iso(r.at) }, ...extra,
  }, null, 2);
  const waitFor = async <T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 5000): Promise<T> => {
    const end = Date.now() + ms;
    let v = await read();
    while (!ok(v) && Date.now() < end) { await sleep(100); v = await read(); }
    return v;
  };
  const lastWebhookEvent = async () => (await get("/pocket/status")).body?.data?.lastWebhook?.event as string;

  step("Root admins only");
  check("no session: 401; a member: 403 on every route", (await get("/pocket/recordings", {})).status === 401
    && (await get("/pocket/recordings", member)).status === 403 && (await get("/pocket/status", member)).status === 403
    && (await call("POST", "/pocket/sync", undefined, member)).status === 403 && (await call("PUT", "/pocket/people", { email: STRANGER }, member)).status === 403
    && (await get("/pocket/person?email=a@b.test", member)).status === 403 && (await call("PATCH", `/pocket/recordings/${"a".repeat(24)}/client`, { name: "x" }, member)).status === 403);

  step("The status before anything");
  let r = await get("/pocket/status");
  let st = r.body.data;
  check("key and webhook secret set; the webhook's path; the stand-in's host; nothing kept", r.status === 200 && st.configured.key === true
    && st.configured.webhookSecret === true && st.webhookPath === "/api/v1/public/pocket/webhook" && st.apiHost === `127.0.0.1:${process.env.E2E_STANDIN_PORT}`
    && st.worker === false && st.counts.stored === 0 && st.counts.failed === 0, show(st));
  check("taken from POCKET_SYNC_FROM, a Dubai day", st.syncFrom === new Date(Date.parse(`${SYNC_FROM}T00:00:00Z`) - UAE).toISOString(), show(st.syncFrom));
  check("the status never carries the key or the secret", !JSON.stringify(r.body).includes(KEY) && !JSON.stringify(r.body).includes(SECRET));

  step("Testing the connection");
  r = await call("POST", "/pocket/status/test");
  check("connected: 8 recordings in 30 days (not the two Pocket hasn't listed), by who; the rate limit kept", r.status === 200 && r.body.data?.ok === true
    && r.body.data.recordings === 8 && /^Connected — 8 recordings in the last 30 days/.test(r.body.data.message) && r.body.data.people.length >= 1
    && r.body.data.rate?.limit === 600 && r.body.data.rate.remaining === 598, show(r.body.data));
  check("the key went as a Bearer token", asked.auth.length > 0 && asked.auth.every((a) => a === `Bearer ${KEY}`));
  keyRefused = true;
  r = await call("POST", "/pocket/status/test");
  check("a refused key: not connected, Pocket's own words, never the key", r.body.data?.ok === false && /key was refused \(401\)/.test(r.body.data.message)
    && /Invalid API key/.test(r.body.data.message) && !JSON.stringify(r.body).includes(KEY), show(r.body.data));
  let p = await sync();
  check("…and the poll says so, keeping nothing", p?.ran === true && /refused \(401\)/.test(p.error) && (await db.collection("pocketrecordings").countDocuments()) === 0, show(p));
  st = (await get("/pocket/status")).body.data;
  check("the status shows the failed poll and the failed test", st.lastPoll.ok === false && /refused/.test(st.lastPoll.error) && st.lastTest.ok === false, show(st.lastPoll));
  keyRefused = false;

  step("The webhook: only signed, fresh, JSON deliveries");
  const testBody = JSON.stringify({ event: "test", message: "hello" }, null, 2);
  check("no signature: 401", (await hook(testBody, { unsigned: true })).status === 401);
  check("signed with another secret: 401", (await hook(testBody, { sig: sign(String(Date.now()), testBody, "not-the-secret") })).status === 401);
  check("signed, then changed on the way: 401", (await hook(testBody.replace("hello", "hullo"), { signedBody: testBody })).status === 401);
  const oldTs = String(Date.now() - 10 * MIN), futureTs = String(Date.now() + 10 * MIN);
  r = await hook(testBody, { ts: oldTs });
  check("ten minutes old: 401, too old", r.status === 401 && /too old/i.test(r.body.message ?? ""), show(r.body));
  check("ten minutes ahead: 401", (await hook(testBody, { ts: futureTs })).status === 401);
  check("a garbled signature or timestamp: 401", (await hook(testBody, { sig: "zz" })).status === 401 && (await hook(testBody, { ts: "soon" })).status === 401);
  check("signed but not JSON: 400", (await hook("not json at all")).status === 400);
  check("nothing kept from any of those", (await db.collection("pocketrecordings").countDocuments()) === 0);
  const secTs = String(Math.floor(Date.now() / 1000));
  r = await hook(testBody, { ts: secTs, sig: `sha256=${sign(secTs, testBody)}` });
  check("Pocket's test, a sha256= signature and a timestamp in seconds: received", r.status === 200 && r.body.success === true, show(r.body));
  check("…and the status shows it came", (await waitFor(lastWebhookEvent, (e) => e === "test")) === "test");
  check("the webhook's address answers only POST", (await fetch(`${API}/api/v1/public/pocket/webhook`)).status === 404);

  step("The webhook: a new recording, Pocket's API down, an old one, an event not used");
  asked.detail.length = 0;
  r = await hook(payload("summary.completed", rec("pr-9")));
  check("answered at once", r.status === 200);
  let d9 = await waitFor(() => kept("pr-9"), (x) => x?.state === "stored");
  check("fetched from Pocket's API in full, by the webhook; a Root admin made it", d9?.state === "stored" && d9.via === "webhook" && asked.detail.includes("pr-9")
    && d9.transcript?.[0]?.text === "Admin speaking" && d9.fetchedAt && d9.needsFetch === false && d9.lastEvent === "summary.completed"
    && d9.recorder?.portal === "root" && d9.recorder.name === "Root E2E", show(d9));
  r = await hook(payload("summary.completed", rec("pr-10"), {
    summarizations: { sw: { v2: { summary: { title: "Hook summary", markdown: "Pricing questions from the webhook", bulletPoints: ["Asked about pricing"] },
      actionItems: { actionItems: [{ globalActionItemId: "g1", title: "Send pricing", isCompleted: false }] } } } },
    transcript: [{ start: 0, end: 3, speaker: "SPEAKER_0", text: "Line from the webhook" }],
    speakers: { SPEAKER_0: { name: "Field Rep" } },
  }));
  const d10 = await waitFor(() => kept("pr-10"), (x) => !!x);
  check("Pocket's API down: the webhook's own copy kept, to be asked again", r.status === 200 && d10?.state === "stored" && d10.needsFetch === true
    && /Pocket would not answer/.test(d10.lastError) && d10.summary?.markdown === "Pricing questions from the webhook" && d10.actionItems?.[0]?.title === "Send pricing"
    && d10.transcript?.[0]?.name === "Field Rep" && d10.recorder?.email === STRANGER && d10.attempts === 1, show(d10));
  await hook(payload("summary.completed", rec("pr-8")));
  await waitFor(async () => asked.detail.includes("pr-8"), (x) => x);
  await hook(payload("mindmap.completed", rec("pr-1")));
  await waitFor(lastWebhookEvent, (e) => e === "mindmap.completed");
  await sleep(400);
  check("one recorded before POCKET_SYNC_FROM: not kept", !(await kept("pr-8")));
  check("an event Root doesn't use: left alone, Pocket not asked", !(await kept("pr-1")) && !asked.detail.includes("pr-1"));

  step("The poll");
  rec("pr-9").inList = true;
  asked.list.length = 0; asked.detail.length = 0;
  const before = Date.now();
  p = await sync();
  const sinceDays = [before, Date.now()].map((t) => new Date(Math.max(Date.parse(`${SYNC_FROM}T00:00:00Z`) - UAE, t - 3 * DAY) - DAY).toISOString().slice(0, 10));
  check("every page of the last few days (Pocket gave 4 a page)", p?.ran === true && p.error === "" && p.seen === 8 && asked.list.length === 2
    && asked.list.map((x) => x.page).join() === "1,2" && asked.list.every((x) => x.limit === "100" && sinceDays.includes(x.start_date!)), show({ p, list: asked.list }));
  check("new ones fetched; the one the webhook already brought not asked again; the one the webhook kept without the API asked again",
    p.fetched === 8 && !asked.detail.includes("pr-9") && asked.detail.includes("pr-10") && ["pr-1", "pr-2", "pr-3", "pr-4", "pr-5", "pr-6", "pr-7"].every((id) => asked.detail.includes(id)),
    show({ fetched: p.fetched, detail: asked.detail }));

  r = await get("/pocket/recordings?limit=100");
  const L = r.body.data;
  const row = (id: string) => L.rows.find((x: Json) => x.pocketId === id);
  check("nine kept, newest first", r.status === 200 && L.total === 9 && L.rows.map((x: Json) => x.pocketId).join() === "pr-10,pr-9,pr-7,pr-6,pr-5,pr-4,pr-3,pr-2,pr-1",
    show(L?.rows?.map((x: Json) => x.pocketId)));
  check("totals: 4 with a client, 4 without, 1 failed, 2835 seconds", L.totals.recordings === 9 && L.totals.matched === 4 && L.totals.unmatched === 4
    && L.totals.failed === 1 && L.totals.seconds === 2835, show(L.totals));
  check("the list carries no transcript; three bullets at most", L.rows.every((x: Json) => !("transcript" in x)) && row("pr-1")?.bullets?.length === 3);
  const r7 = row("pr-7");
  check("Pocket couldn't give one: failed, with the list's date and title, to be asked again", r7?.state === "fetch_failed" && r7.title === "Call seven"
    && r7.recordingAt === iso(T7) && r7.needsFetch === true && /Pocket would not answer/.test(r7.lastError), show(r7));

  step("Who made each, and who it was with");
  const r1 = row("pr-1");
  check("a Sales CRM user, by address", r1?.recorder?.portal === "delta" && r1.recorder.userId === String(salesA) && r1.recorder.name === "Sales Person A"
    && r1.recorder.role === "Salesperson" && r1.recorder.how === "email" && r1.recorder.portalName === "Sales CRM", show(r1?.recorder));
  check("…their one 3CX call then: its lead (not the earlier call, not another rep's, not a call with no lead)", r1?.client?.kind === "lead"
    && r1.client.portal === "delta" && r1.client.id === String(L1) && r1.client.name === "Lead One" && r1.client.by === "3cx"
    && r1.client.detail === `3CX call ${dubaiHM(plus(T1, 20_000))}`, show(r1?.client));
  const r2 = row("pr-2");
  check("two leads called then: nobody picked, both kept as candidates", r2?.client === null && r2.candidates === 2, show(r2));
  check("a call with no name: the lead's own name", row("pr-3")?.client?.name === "Lead Four" && row("pr-3").client.id === String(L4));
  const r4 = row("pr-4");
  check("a CS Portal account: its name and role; its id learned from its calls", r4?.recorder?.portal === "commission" && r4.recorder.name === "CS Person One"
    && r4.recorder.role === "CS Executive" && r4.recorder.userId === "cs1", show(r4?.recorder));
  check("…the student on its call then (not the earlier one)", r4?.client?.kind === "student" && r4.client.name === "Student Sigma · STU-9" && r4.client.portal === "commission"
    && r4.client.by === "3cx" && asked.cs.some((x) => x.list === "0") && asked.cs.some((x) => x.person === "u:cs1"), show({ c: r4?.client, cs: asked.cs }));
  const r5 = row("pr-5");
  check("nobody Root knows, but the mentor of an LMS meeting then: its attendees", r5?.recorder?.portal === "" && r5.recorder.name === "Mentor M"
    && r5.client?.kind === "meeting" && r5.client.portal === "lms" && r5.client.id === "mt-1" && r5.client.name === "Attendee Alpha"
    && r5.client.by === "lms_meeting" && /Strategy session with Mentor Em/.test(r5.client.detail), show(r5));
  check("nobody at all: no client, no candidates", row("pr-6")?.client === null && row("pr-6").candidates === 0 && row("pr-9")?.client === null);

  step("The list's filters");
  const ids = async (qs: string) => ((await get(`/pocket/recordings?${qs}`)).body.data?.rows ?? []).map((x: Json) => x.pocketId).sort().join();
  check("by portal: the Sales CRM, CS Portal, Root", (await ids("portal=delta")) === "pr-1,pr-2,pr-3" && (await ids("portal=commission")) === "pr-4" && (await ids("portal=root")) === "pr-9");
  check("by portal: nobody known", (await ids("portal=none")) === "pr-10,pr-5,pr-6,pr-7", await ids("portal=none"));
  check("by person: an address (any case), a portal's id, a CS Portal id learned", (await ids(`person=${encodeURIComponent(SALES_A.toUpperCase())}`)) === "pr-1,pr-2,pr-3"
    && (await ids(`person=${encodeURIComponent(`delta|${salesA}`)}`)) === "pr-1,pr-2,pr-3" && (await ids(`person=${encodeURIComponent("commission|cs1")}`)) === "pr-4");
  check("by client: with, without, failed", (await ids("client=matched")) === "pr-1,pr-3,pr-4,pr-5" && (await ids("client=unmatched")) === "pr-10,pr-2,pr-6,pr-9"
    && (await ids("client=failed")) === "pr-7");
  check("search: the summary, the transcript, the client, the recorder", (await ids("search=quarterly")) === "pr-1" && (await ids("search=blue%20whale")) === "pr-3"
    && (await ids("search=Lead%20One")) === "pr-1" && (await ids("search=Sales%20Person%20A")) === "pr-1,pr-2,pr-3");
  r = await get("/pocket/recordings?search=(%5B*");
  check("search with regex characters: taken as text", r.status === 200 && r.body.data.rows.length === 0);
  r = await get("/pocket/recordings?limit=2&page=2");
  check("paged: page 2 of 2 a page", r.body.data?.rows?.map((x: Json) => x.pocketId).join() === "pr-7,pr-6" && r.body.data.total === 9 && r.body.data.page === 2);
  check("another period: none", (await get(`/pocket/recordings?from=${day(-30)}&to=${day(-20)}`)).body.data?.total === 0);
  check("a bad portal, person or date: 400", (await get("/pocket/recordings?portal=NOPE!")).status === 400 && (await get("/pocket/recordings?person=nope")).status === 400
    && (await get("/pocket/recordings?from=yesterday")).status === 400 && (await get(`/pocket/recordings?from=${today}&to=${day(-1)}`)).status === 400);

  step("One in full, and its audio");
  r = await get(`/pocket/recordings/${r1.id}`);
  const D1 = r.body.data;
  check("the finished summary (not the newer draft), its bullets and action items", r.status === 200 && D1.summary.markdown === "Quarterly plan discussed for the course"
    && D1.summary.bullets.length === 4 && D1.actionItems.length === 2 && D1.actionItems[0].done === false && D1.actionItems[1].done === true, show(D1?.summary));
  check("the transcript with the speaker's name where Pocket has one; tags; language", D1.transcript.length === 2 && D1.transcript[0].name === "Sales Person A"
    && D1.transcript[1].name === "" && D1.speakers[0]?.label === "SPEAKER_0" && D1.tags.join() === "e2e" && D1.language === "en" && D1.via === "poll", show(D1?.transcript));
  r = await get(`/pocket/recordings/${r2.id}`);
  check("candidates in full; a summary from a list of them", r.body.data?.candidates?.map((c: Json) => c.name).sort().join() === "Lead Three,Lead Two"
    && r.body.data.summary.markdown === "Two leads on the line", show(r.body.data?.candidates));
  check("no such recording: 404", (await get("/pocket/recordings/nope")).status === 404 && (await get(`/pocket/recordings/${new Types.ObjectId()}`)).status === 404);
  r = await get(`/pocket/recordings/${r1.id}/audio-link`);
  check("Pocket's signed link, for 10 minutes; nothing downloaded", r.status === 200 && r.body.data?.url === "https://audio.pocket-e2e.test/pr-1.m4a?sig=e2e"
    && r.body.data.expiresIn === 600 && asked.audio.at(-1)?.expires_in === "600", show(r.body));
  check("a link that isn't https: refused", (await get(`/pocket/recordings/${r2.id}/audio-link`)).status === 502);

  step("Polling again");
  asked.detail.length = 0;
  p = await sync();
  check("nothing changed: only the two Pocket couldn't give are asked again", p?.error === "" && asked.detail.slice().sort().join() === "pr-10,pr-7", show(asked.detail));
  check("the webhook's copy stays while Pocket's API is down", (await kept("pr-10"))?.summary?.markdown === "Pricing questions from the webhook");
  rec("pr-7").down = false; rec("pr-10").down = false;
  const r1v = rec("pr-1");
  r1v.updated = new Date();
  r1v.summaries.push(done("s3", new Date(), "Quarterly plan, revised"));
  asked.detail.length = 0;
  p = await sync();
  check("changed in Pocket: asked again; Pocket back: both fetched", asked.detail.slice().sort().join() === "pr-1,pr-10,pr-7", show(asked.detail));
  const k1 = await kept("pr-1");
  check("the new summary; the client it had kept, not matched again", k1?.summary?.markdown === "Quarterly plan, revised" && k1.client?.name === "Lead One" && k1.matchTries === 1, show(k1?.summary));
  const k7 = await kept("pr-7"), k10 = await kept("pr-10");
  check("the failed one now kept in full, its maker found", k7?.state === "stored" && k7.needsFetch === false && k7.recorder?.portal === "delta" && k7.transcript?.[0]?.text === "Following up", show(k7));
  check("the webhook's copy replaced by Pocket's", k10?.needsFetch === false && k10.transcript?.[0]?.text === "Line from Pocket's API" && k10.summary?.markdown === "From the API", show(k10?.transcript));

  step("A client by hand");
  r = await call("PATCH", `/pocket/recordings/${r2.id}/client`, { name: "Lead Two", kind: "lead", portal: "delta", id: String(L2) });
  check("one of the candidates picked: kept as by hand, with who did it", r.status === 200 && r.body.data?.client?.by === "hand" && r.body.data.client.name === "Lead Two"
    && r.body.data.client.portalName === "Sales CRM" && r.body.data.client.id === String(L2) && r.body.data.client.setBy === ROOT_ADMIN && r.body.data.candidates.length === 0, show(r.body));
  rec("pr-2").updated = new Date();
  await sync();
  await call("POST", `/pocket/recordings/${r2.id}/refetch`);
  const k2 = await kept("pr-2");
  check("changed in Pocket and asked again: still by hand", k2?.client?.by === "hand" && k2.client.name === "Lead Two", show(k2?.client));
  r = await call("PATCH", `/pocket/recordings/${row("pr-6").id}/client`, { name: "Walk-in visitor" });
  check("a name typed: kept as typed", r.body.data?.client?.kind === "manual" && r.body.data.client.name === "Walk-in visitor" && r.body.data.client.portal === "", show(r.body.data?.client));
  await call("PATCH", `/pocket/recordings/${r1.id}/client`, { name: "Somebody Typed" });
  r = await call("PATCH", `/pocket/recordings/${r1.id}/client`, { name: "" });
  check("cleared: matched again from the call", r.status === 200 && r.body.data?.client?.by === "3cx" && r.body.data.client.name === "Lead One", show(r.body.data?.client));
  check("a bad portal: 400; no such recording: 404", (await call("PATCH", `/pocket/recordings/${r2.id}/client`, { name: "X", portal: "NOPE!" })).status === 400
    && (await call("PATCH", `/pocket/recordings/${new Types.ObjectId()}/client`, { name: "X" })).status === 404);
  const audits = await db.collection("auditlogs").find({ action: "pocket_client_set" }).toArray();
  check("each one audited, by recording, never with the client's name", audits.length === 4 && audits.some((a) => a.detail === "pr-2: named by hand")
    && audits.some((a) => a.detail === "pr-1: cleared") && audits.every((a) => a.adminEmail === ROOT_ADMIN && !/Lead Two|Walk-in|Somebody/.test(a.detail)), show(audits.map((a) => a.detail)));

  step("Not work");
  const id6 = row("pr-6").id;
  r = await call("DELETE", `/pocket/recordings/${id6}`);
  const k6 = await kept("pr-6");
  check("taken out: everything about it wiped, the row kept", r.status === 200 && r.body.data?.pocketId === "pr-6" && k6?.state === "ignored" && k6.title === ""
    && k6.transcript.length === 0 && k6.summary.markdown === "" && k6.recorder.email === "" && k6.client === null && k6.removedBy === ROOT_ADMIN, show(k6));
  check("gone from the page", (await get(`/pocket/recordings/${id6}`)).status === 404 && !(await ids("")).includes("pr-6"));
  check("audited", (await db.collection("auditlogs").countDocuments({ action: "pocket_recording_removed", detail: "pr-6: not work" })) === 1);
  rec("pr-6").updated = new Date();
  asked.detail.length = 0;
  await sync();
  await hook(payload("summary.updated", rec("pr-6")));
  await waitFor(lastWebhookEvent, (e) => e === "summary.updated");
  await hook(payload("recording.deleted", rec("pr-6")));
  await waitFor(lastWebhookEvent, (e) => e === "recording.deleted");
  await sleep(400);
  check("never brought back: not by the poll, a webhook, or Pocket deleting it", !asked.detail.includes("pr-6") && (await kept("pr-6"))?.state === "ignored"
    && (await kept("pr-6"))?.title === "", show(asked.detail));
  rec("pr-3").inList = false;
  await hook(payload("recording.deleted", rec("pr-3")));
  check("deleted in Pocket: gone here", (await waitFor(() => kept("pr-3"), (x) => !x)) === null);

  step("People");
  r = await get("/pocket/people");
  const person = (email: string) => r.body.data?.people?.find((x: Json) => x.email === email);
  check("who the recordings came from, and who Root takes them to be", r.status === 200 && person(SALES_A)?.total === 3 && person(SALES_A).portal === "delta"
    && person(STRANGER)?.total === 1 && person(STRANGER).portal === "" && person(STRANGER).mapped === false && person(CS_ONE)?.name === "CS Person One", show(r.body.data?.people));
  const drawUser = String(new Types.ObjectId());
  r = await call("PUT", "/pocket/people", { email: "Stranger@else-e2e.test", portal: "draw", userId: drawUser, name: "Draw Person", role: "Salesperson" });
  const k10m = await kept("pr-10");
  check("mapped to a Draw salesperson: their recordings taken as theirs", r.status === 200 && r.body.data?.recordings === 1 && k10m?.recorder?.portal === "draw"
    && k10m.recorder.portalName === "Draw CRM" && k10m.recorder.how === "map" && k10m.recorder.name === "Draw Person" && k10m.recorder.userId === drawUser, show(k10m?.recorder));
  check("…matched again, saying Draw's database isn't set up here", /DRAW_MONGODB_URI/.test(k10m?.matchError ?? ""), show(k10m?.matchError));
  r = await get("/pocket/people");
  check("shown as mapped", person(STRANGER)?.mapped === true && person(STRANGER).portal === "draw");
  check("a portal not in the registry, a bad address, no name, a bad id: 400",
    (await call("PUT", "/pocket/people", { email: STRANGER, portal: "nope-portal", name: "X" })).status === 400
    && (await call("PUT", "/pocket/people", { email: "nope", portal: "draw", name: "X" })).status === 400
    && (await call("PUT", "/pocket/people", { email: STRANGER, portal: "draw" })).status === 400
    && (await call("PUT", "/pocket/people", { email: STRANGER, portal: "draw", name: "X", userId: "bad id!" })).status === 400);
  r = await call("PUT", "/pocket/people", { email: MENTOR, portal: "root", name: "Mentor As Root" });
  const k5 = await kept("pr-5");
  check("mapped to Root: taken again, and its meeting found again", r.status === 200 && k5?.recorder?.portal === "root" && k5.recorder.portalName === "Root"
    && k5.client?.name === "Attendee Alpha", show(k5));
  r = await call("DELETE", `/pocket/people?email=${encodeURIComponent(STRANGER)}`);
  const k10u = await kept("pr-10");
  check("the mapping taken away: back to nobody known", r.status === 200 && r.body.data?.recordings === 1 && k10u?.recorder?.portal === "" && k10u.recorder.how === "", show(k10u?.recorder));
  check("taking it away twice: 404", (await call("DELETE", `/pocket/people?email=${encodeURIComponent(STRANGER)}`)).status === 404);
  await call("DELETE", `/pocket/people?email=${encodeURIComponent(MENTOR)}`);
  check("mappings audited", (await db.collection("auditlogs").countDocuments({ action: "pocket_person_mapped" })) === 4);

  step("One person's recordings");
  r = await get(`/pocket/person?portal=delta&userId=${salesA}`);
  check("a salesperson's: theirs only, with totals", r.status === 200 && r.body.data?.rows?.map((x: Json) => x.pocketId).sort().join() === "pr-1,pr-2,pr-7"
    && r.body.data.totals.recordings === 3 && r.body.data.totals.matched === 2 && r.body.data.totals.seconds === 630, show(r.body.data?.totals));
  r = await get(`/pocket/person?email=${encodeURIComponent(CS_ONE)}`);
  check("by address", r.body.data?.rows?.length === 1 && r.body.data.rows[0].pocketId === "pr-4");
  check("nobody said, or a bad address: 400", (await get("/pocket/person")).status === 400 && (await get("/pocket/person?email=nope")).status === 400);

  step("The status after");
  st = (await get("/pocket/status")).body.data;
  check("what is kept; the last poll fine; the last delivery", st.counts.stored === 7 && st.counts.failed === 0 && st.counts.ignored === 1
    && st.lastPoll.ok === true && st.lastPoll.seen > 0 && st.lastWebhook.event === "recording.deleted" && st.lastTest.at, show(st));

  step("Root's other routes, untouched");
  check("health; a public TV route answers as before", (await fetch(`${ROOT}/health`)).status === 200
    && typeof (await (await fetch(`${API}/api/v1/public/tv/no-such-screen`)).json().catch(() => ({})))?.success === "boolean");
  check("other paths under /public/pocket: not found", (await fetch(`${API}/api/v1/public/pocket/anything`)).status === 404);

  standin.close();
}

main()
  .then(async () => {
    console.log(`\n${checks - failures}/${checks} checks passed`);
    await mongoose.disconnect();
    process.exit(failures ? 1 : 0);
  })
  .catch(async (err) => {
    console.error(err);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  });
