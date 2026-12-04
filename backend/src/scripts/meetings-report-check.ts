/**
 * The meetings report (2026-12-04): GET /portal-reports/mentors/meetings — every mentor meeting in the days, who held
 * and booked it, and whether it closed (services/meetingsReportService.ts):
 *
 *   Case 1  permission    no session 401; no Mentors tab 403; given the Mentors tab 200
 *   Case 2  the meetings  the LMS asked for everybody's (all=1) in those days; staff meetings left out; where each was
 *                         booked (CS Portal / the CRM / LMS / Unknown) and by whom
 *   Case 3  CRM closes    picked meeting = closed (linked); before that, by name — the closer booked it, within 60 days
 *                         before the close, the latest such; not a dropped or "Don't count" close, not a cancelled
 *                         meeting, not another person's booking, not a close before the meeting; a close next month
 *                         still counts on the meeting; "None" said is flagged; a Bangalore close is in rupees
 *   Case 4  CS Portal     its Converted (two students → two closes), a linked payment waiting = pending, the outcome
 *   Case 5  other closes  a CRM close whose meeting is in other days; CS Portal's payments naming a mentor, no meeting
 *   Case 6  sources       Draw read and asks "Meeting done by"; Remote with no database said so
 *   Case 7  parts down    CS Portal from before its route: said, the rest shown; an LMS from before ?all=1: 409
 *   Case 8  dates         bad / wrong way round / over 400 days: 400; none: this month
 *
 * Run through scripts/meetings-report-check.sh. Scratch databases on 127.0.0.1 only; the LMS and CS Portal are stand-ins.
 * Names below are made up.
 */
import mongoose from "mongoose";
import { createServer } from "node:http";

const uri = process.env.MONGODB_URI ?? "";
const drawUri = process.env.E2E_DRAW_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*e2e/.test(uri) || !/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*e2e/.test(drawUri)) {
  console.error(`Refusing to run: needs scratch e2e databases on 127.0.0.1, got "${uri}" / "${drawUri}"`);
  process.exit(1);
}
const ROOT = `http://127.0.0.1:${process.env.E2E_API_PORT}/api/v1`;
const PASSWORD = "MeetingsReportE2e!pass1";

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const step = (name: string) => console.log(`\n\x1b[1m${name}\x1b[0m`);
const show = (v: unknown) => JSON.stringify(v).slice(0, 600);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
async function call(path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: Json }> {
  const r = await fetch(`${ROOT}${path}`, { headers });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

// ── The stand-ins ──
const SELLER = "seller@draw.e2e", SELLER2 = "seller2@draw.e2e", CS = "cs.person@portal.e2e";
const MENTOR = { id: "lm1", name: "Mentor One", email: "one@lms.e2e" };
const asked: string[] = [];
let oldLms = false, oldCs = false;
const mt = (id: string, startsAt: string, attendee: string, extra: Record<string, unknown> = {}) => ({
  id, title: `Meeting ${id}`, kind: "client", category: "Forex", course: "", startsAt: new Date(startsAt).toISOString(), endsAt: "",
  durationMins: 30, inPerson: false, attendees: [{ name: attendee, email: "" }], bookedByEmail: SELLER, bookedVia: "portal", notes: "",
  mentor: MENTOR, status: "done", cancelledAt: null, cancelReason: "", cancelledBy: "", outcome: null, ...extra,
});
const LMS_MEETINGS = [
  mt("mt-linked", "2026-11-18T10:00:00+04:00", "Client Linked"),
  mt("mt-name-early", "2026-11-02T10:00:00+04:00", "Bob Builder"),
  mt("mt-name", "2026-11-05T10:00:00+04:00", "bob builder"),
  mt("mt-dropped", "2026-11-06T10:00:00+04:00", "Carl Dropped"),
  mt("mt-notcounted", "2026-11-06T11:00:00+04:00", "Nora Notcounted"),
  mt("mt-inr", "2026-11-07T10:00:00+04:00", "Dina Rupee"),
  mt("mt-eve", "2026-11-08T10:00:00+04:00", "Eve Adams"),
  mt("mt-after", "2026-11-25T10:00:00+04:00", "Fay Later"),
  mt("mt-dec", "2026-11-28T10:00:00+04:00", "Gus December"),
  mt("mt-none", "2026-11-09T10:00:00+04:00", "Hal None"),
  mt("mt-cancel", "2026-11-10T10:00:00+04:00", "Ivy Cancel", { status: "cancelled", cancelReason: "Client busy" }),
  mt("mt-staff", "2026-11-11T10:00:00+04:00", "A Colleague", { kind: "staff" }),
  mt("cs-conv", "2026-11-12T10:00:00+04:00", "Student Pair", { kind: "student", bookedByEmail: CS, outcome: { stage: "upgrade" } }),
  mt("cs-pending", "2026-11-13T10:00:00+04:00", "Student Wait", { kind: "student", bookedByEmail: CS, status: "waiting" }),
  mt("cs-none", "2026-11-14T10:00:00+04:00", "Student Nothing", { kind: "student", bookedByEmail: CS, outcome: { stage: "not_interested" } }),
  mt("lms-1", "2026-11-15T10:00:00+04:00", "Walk In", { bookedByEmail: "desk@lms.e2e", bookedVia: "lms" }),
  mt("unk-1", "2026-11-16T10:00:00+04:00", "Someone", { bookedByEmail: "nobody@else.e2e" }),
];
const csRow = (meeting: string, student: string, code: string, extra: Record<string, unknown>) => ({
  meeting_id: meeting, starts_at: "", status: "done", title: "", category: "", mentor: { name: MENTOR.name, email: MENTOR.email }, booked_by: CS,
  attendee: student, student: { id: code, code, name: student, cs: "CS Person", team: "Team A" }, stage: "upgrade", summary: "Wants more",
  converted: false, payment: null, ...extra,
});
const CS_ANSWER = {
  rows: [
    csRow("cs-conv", "Student Pair One", "ST1", { converted: true, payment: { id: "p1", aed: 3000, product: "Upgrade A", date: "2026-11-14T08:00:00.000Z", status: "approved", linked: true } }),
    csRow("cs-conv", "Student Pair Two", "ST2", { converted: true, payment: { id: "p2", aed: 1000, product: "Upgrade B", date: "2026-11-15T08:00:00.000Z", status: "approved", linked: false } }),
    csRow("cs-pending", "Student Wait", "ST3", { payment: { id: "p3", aed: 500, product: "Upgrade C", date: "2026-11-16T08:00:00.000Z", status: "pending", linked: true } }),
    csRow("cs-none", "Student Nothing", "ST4", { stage: "not_interested" }),
  ],
  unbooked: [{ id: "p9", date: "2026-11-20T08:00:00.000Z", product: "DGMP", aed: 750, status: "approved", mentor: { id: "u1", name: MENTOR.name, email: MENTOR.email },
    student: { id: "ST9", code: "ST9", name: "Zed Nomeeting", cs: "CS Person", team: "Team A" }, requested_by: "CS Person" }],
};
const stand = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  asked.push(url.pathname + url.search);
  const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (url.pathname === "/lms/api/v1/service/meetings-booked") {
    if (oldLms) return send(400, { success: false, error: { code: "BAD_REQUEST", message: "Say whose meetings (emails)" } });
    const from = Date.parse(`${url.searchParams.get("from")}T00:00:00+04:00`), to = Date.parse(`${url.searchParams.get("to")}T00:00:00+04:00`) + 86_400_000;
    const meetings = LMS_MEETINGS.filter((m) => Date.parse(m.startsAt) >= from && Date.parse(m.startsAt) < to);
    return send(200, { success: true, data: { total: meetings.length, meetings, truncated: false } });
  }
  if (url.pathname === "/commission/api/v1/service/meetings-closed") {
    if (oldCs) return send(404, { success: false, message: "Route not found" });
    return send(200, { success: true, data: { from: url.searchParams.get("from"), to: url.searchParams.get("to"), ...CS_ANSWER } });
  }
  if (url.pathname === "/commission/api/v1/service/user") {
    const e = url.searchParams.get("email");
    if (e === CS) return send(200, { success: true, data: { exists: true, name: "CS Person", roleName: "CS Executive" } });
    return send(200, { success: true, data: { exists: false, name: "", roleName: null } });
  }
  send(404, { success: false, message: "Not found" });
});
await new Promise<void>((ok) => stand.listen(Number(process.env.E2E_STANDIN_PORT), "127.0.0.1", ok));

async function main() {
  mongoose.set("autoIndex", false);
  await mongoose.connect(uri);
  if (mongoose.connection.host !== "127.0.0.1") throw new Error("not a local database");
  await mongoose.connection.db!.dropDatabase();
  const draw = await mongoose.createConnection(drawUri).asPromise();
  await draw.db!.dropDatabase();

  // The Draw CRM: two salespeople, two courses, the closes.
  const id = () => new mongoose.Types.ObjectId();
  const seller = id(), seller2 = id(), forex = id(), dgmp = id();
  await draw.collection("users").insertMany([{ _id: seller, name: "Seller Draw", email: SELLER }, { _id: seller2, name: "Seller Two", email: SELLER2 }]);
  await draw.collection("courses").insertMany([{ _id: forex, name: "Forex Pro" }, { _id: dgmp, name: "DGMP" }]);
  const close = (name: string, day: string, extra: Record<string, unknown> = {}) => ({
    _id: id(), name, enrollmentNumber: `DR-${name.split(" ")[0]!.toUpperCase()}`, enrollmentDate: new Date(`${day}T12:00:00+04:00`), assignedTo: seller,
    course: forex, totalFee: 5000, paidAmount: 2000, status: "active", ...extra,
  });
  await draw.collection("students").insertMany([
    close("Client Linked", "2026-11-20", { mentorMeeting: { meetingId: "mt-linked", mentorEmail: MENTOR.email, mentorName: MENTOR.name, checked: true } }),
    close("Bob Builder", "2026-11-12", { course: dgmp, totalFee: 3000, paidAmount: 3000 }),
    close("Carl Dropped", "2026-11-12", { status: "dropped", mentorMeeting: { meetingId: "mt-dropped", mentorEmail: MENTOR.email, mentorName: MENTOR.name } }),
    close("Nora Notcounted", "2026-11-12", { notCountedInSales: { at: new Date(), by: "x", reason: "test" }, mentorMeeting: { meetingId: "mt-notcounted", mentorEmail: MENTOR.email, mentorName: MENTOR.name } }),
    close("Dina Rupee", "2026-11-10", { academy: "bangalore", totalFee: 90000, paidAmount: 30000 }),
    close("Eve Adams", "2026-11-10", { assignedTo: seller2 }),
    close("Fay Later", "2026-11-20"),
    close("Gus December", "2026-12-02"),
    close("Hal None", "2026-11-11", { mentorMeeting: { none: true } }),
    close("Ivy Cancel", "2026-11-12"),
    close("Olga Outside", "2026-11-15", { mentorMeeting: { meetingId: "mt-october", mentorEmail: MENTOR.email, mentorName: MENTOR.name, at: new Date("2026-10-20T10:00:00+04:00") } }),
    close("Old Close", "2026-10-01"),
  ]);

  step("Setting up: admins; LMS, CS Portal, Draw and Remote (no database) in the registry");
  const { AdminUser } = await import("../models/AdminUser.js");
  const { Organization } = await import("../models/Organization.js");
  await AdminUser.create({ name: "Root E2E", email: "root@meetings-report-e2e.test", password: PASSWORD, role: "root_admin", status: "active" });
  await AdminUser.create({ name: "Member E2E", email: "member@meetings-report-e2e.test", password: PASSWORD, role: "member", status: "active" });
  await AdminUser.create({ name: "Mentors E2E", email: "mentors@meetings-report-e2e.test", password: PASSWORD, role: "member", status: "active", reportAccess: ["mentors"] });
  await Organization.create({ code: "lms", kind: "lms", name: "LMS", timezone: "Asia/Dubai", currency: "AED", fxToBase: 1, isActive: true, sortOrder: 6, accent: "#7c3aed" });
  await Organization.create({ code: "commission", kind: "commission", name: "CS Portal", timezone: "Asia/Dubai", currency: "USD", fxToBase: 1, isActive: true, sortOrder: 5, accent: "#0d9488" });
  await Organization.create({ code: "draw", kind: "crm", name: "Draw", timezone: "Asia/Dubai", currency: "AED", fxToBase: 1, isActive: true, sortOrder: 2, accent: "#2563eb" });
  await Organization.create({ code: "remote", kind: "crm", name: "Remote CRM", timezone: "Asia/Dubai", currency: "AED", fxToBase: 1, isActive: true, sortOrder: 3, accent: "#16a34a" });
  const login = async (email: string) => (await (await fetch(`${ROOT}/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: PASSWORD }),
  })).json())?.data?.accessToken as string;
  const root = { authorization: `Bearer ${await login("root@meetings-report-e2e.test")}` };
  const member = { authorization: `Bearer ${await login("member@meetings-report-e2e.test")}` };
  const mentors = { authorization: `Bearer ${await login("mentors@meetings-report-e2e.test")}` };
  const NOV = "/portal-reports/mentors/meetings?from=2026-11-01&to=2026-11-30";

  step("Case 1 · permission");
  check("no session: 401", (await call(NOV)).status === 401);
  check("no Mentors tab: 403", (await call(NOV, member)).status === 403);
  let r = await call(NOV, mentors);
  check("given the Mentors tab: 200", r.status === 200, show(r.body));

  step("Case 2 · the meetings");
  r = await call(NOV, root);
  const d = r.body?.data ?? {};
  const ms: Json[] = d.meetings ?? [];
  const m = (mid: string) => ms.find((x) => x.id === mid);
  const lmsAsk = asked.filter((a) => a.startsWith("/lms/api/v1/service/meetings-booked")).at(-1) ?? "";
  check("asks the LMS for everybody's, those days", lmsAsk.includes("all=1") && lmsAsk.includes("from=2026-11-01") && lmsAsk.includes("to=2026-11-30"), lmsAsk);
  check("every meeting but the staff one, newest first", ms.length === LMS_MEETINGS.length - 1 && !m("mt-staff") && ms[0]?.id === "mt-dec", show(ms.map((x) => x.id)));
  check("a CRM booking: the CRM, the salesperson's name", m("mt-linked")?.source === "Draw" && m("mt-linked")?.bookedBy?.name === "Seller Draw" && m("mt-linked")?.bookedBy?.role === "Salesperson", show(m("mt-linked")?.bookedBy));
  check("a CS booking: CS Portal, the CS's name", m("cs-conv")?.source === "CS Portal" && m("cs-conv")?.bookedBy?.name === "CS Person", show(m("cs-conv")?.bookedBy));
  check("booked in the LMS: LMS; nobody known: Unknown", m("lms-1")?.source === "LMS" && m("unk-1")?.source === "Unknown" && m("unk-1")?.bookedBy?.name === "nobody@else.e2e", show([m("lms-1")?.source, m("unk-1")?.bookedBy]));
  check("who held it, the month (Dubai), the client", m("mt-linked")?.mentor?.name === "Mentor One" && m("mt-linked")?.month === "2026-11" && m("mt-linked")?.client === "Client Linked", show(m("mt-linked")));

  step("Case 3 · CRM closes");
  const c0 = (mid: string) => m(mid)?.closes?.[0];
  check("picked as its meeting: closed, linked, course + closer + amounts", m("mt-linked")?.closed === true && c0("mt-linked")?.how === "linked" && c0("mt-linked")?.course === "Forex Pro"
    && c0("mt-linked")?.closer === "Seller Draw" && c0("mt-linked")?.amount === 5000 && c0("mt-linked")?.paid === 2000 && c0("mt-linked")?.currency === "AED" && c0("mt-linked")?.portal === "Draw", show(c0("mt-linked")));
  check("before the form asked: by name (any case), the latest meeting before the close", c0("mt-name")?.how === "name" && c0("mt-name")?.course === "DGMP" && m("mt-name-early")?.closed === false, show([c0("mt-name"), m("mt-name-early")?.closes]));
  check("a dropped close and a \"Don't count\" close: not closed", m("mt-dropped")?.closed === false && m("mt-notcounted")?.closed === false, show([m("mt-dropped")?.closes, m("mt-notcounted")?.closes]));
  check("a Bangalore close: in rupees", c0("mt-inr")?.currency === "INR" && c0("mt-inr")?.amount === 90000, show(c0("mt-inr")));
  check("somebody else closed the client the seller booked: not matched", m("mt-eve")?.closed === false, show(m("mt-eve")?.closes));
  check("a close before the meeting: not matched", m("mt-after")?.closed === false, show(m("mt-after")?.closes));
  check("closed next month: counts on the November meeting", m("mt-dec")?.closed === true && String(c0("mt-dec")?.date).startsWith("2026-12-02"), show(c0("mt-dec")));
  check("\"None\" said at the close but the names match: matched, flagged", c0("mt-none")?.how === "name" && c0("mt-none")?.saidNoMeeting === true, show(c0("mt-none")));
  check("a cancelled meeting: never matched", m("mt-cancel")?.closed === false && m("mt-cancel")?.status === "cancelled" && m("mt-cancel")?.cancelReason === "Client busy", show(m("mt-cancel")));

  step("Case 4 · CS Portal");
  check("Converted twice (two students): two closes, linked + mentor after", m("cs-conv")?.closed === true && m("cs-conv")?.closes?.length === 2
    && m("cs-conv")?.closes?.[0]?.how === "linked" && m("cs-conv")?.closes?.[1]?.how === "mentor_after" && m("cs-conv")?.closes?.[1]?.amount === 1000, show(m("cs-conv")?.closes));
  check("a linked payment waiting: not closed, pending", m("cs-pending")?.closed === false && m("cs-pending")?.pending === true && m("cs-pending")?.closes?.[0]?.status === "pending", show(m("cs-pending")));
  check("no payment: not closed, the outcome shown", m("cs-none")?.closed === false && m("cs-none")?.pending === false && m("cs-none")?.outcome?.stage === "not_interested", show(m("cs-none")));

  step("Case 5 · closes with no meeting in these days");
  const others: Json[] = d.otherCloses ?? [];
  const outside = others.find((o) => o.why === "meeting_outside_dates");
  const unbooked = others.find((o) => o.why === "no_calendar_meeting");
  check("a CRM close whose meeting was in October", others.filter((o) => o.why === "meeting_outside_dates").length === 1 && outside?.client === "Olga Outside" && outside?.mentor?.name === "Mentor One" && String(outside?.meetingAt).startsWith("2026-10-20"), show(outside));
  check("CS Portal's payment naming a mentor and no meeting", unbooked?.client === "Zed Nomeeting" && unbooked?.amount === 750 && unbooked?.portal === "CS Portal", show(unbooked));
  check("nothing else (unlinked closes aren't \"no meeting\")", others.length === 2, show(others.map((o) => o.client)));

  step("Case 6 · sources");
  const crms: Json[] = d.sources?.crms ?? [];
  const drawSrc = crms.find((c) => c.code === "draw"), remoteSrc = crms.find((c) => c.code === "remote");
  check("Draw read, asks Meeting done by", drawSrc?.ok === true && drawSrc?.asksMeetingDoneBy === true, show(drawSrc));
  check("Remote with no database: said, with the setting to set", remoteSrc?.ok === false && /REMOTE_MONGODB_URI/.test(remoteSrc?.error ?? ""), show(remoteSrc));
  check("the LMS and CS Portal fine; not truncated", d.sources?.lms?.ok === true && d.sources?.cs?.ok === true && d.truncated === false, show(d.sources));

  step("Case 7 · parts down");
  oldCs = true;
  r = await call(`${NOV}&fresh=1`, root);
  check("CS Portal from before its route: said, the meetings still shown", r.status === 200 && r.body?.data?.sources?.cs?.ok === false
    && /needs updating/.test(r.body?.data?.sources?.cs?.error ?? "") && r.body?.data?.meetings?.length === LMS_MEETINGS.length - 1 && r.body?.data?.meetings?.find((x: Json) => x.id === "mt-linked")?.closed === true, show(r.body?.data?.sources));
  oldCs = false;
  oldLms = true;
  r = await call(`${NOV}&fresh=1`, root);
  check("an LMS from before ?all=1: 409, needs updating", r.status === 409 && /needs updating/.test(r.body?.message ?? ""), show(r.body));
  oldLms = false;
  r = await call(NOV, root);
  check("kept answer: asked again within 5 minutes, the LMS not asked", r.status === 200 && asked.filter((a) => a.startsWith("/lms/api/v1/service/meetings-booked")).length === 3, String(asked.filter((a) => a.startsWith("/lms/")).length));

  step("Case 8 · dates");
  check("not a day: 400", (await call("/portal-reports/mentors/meetings?from=2026-11&to=2026-11-30", root)).status === 400);
  check("the wrong way round: 400", (await call("/portal-reports/mentors/meetings?from=2026-11-30&to=2026-11-01", root)).status === 400);
  check("over 400 days: 400", (await call("/portal-reports/mentors/meetings?from=2025-01-01&to=2026-11-30", root)).status === 400);
  r = await call("/portal-reports/mentors/meetings", root);
  const today = new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 10);
  check("no days: this month (Dubai)", r.status === 200 && r.body?.data?.from === `${today.slice(0, 7)}-01` && r.body?.data?.to === today, show({ from: r.body?.data?.from, to: r.body?.data?.to }));

  await draw.dropDatabase().catch(() => {});
  await draw.close();
  console.log(`\n${checks - failures}/${checks} checks passed`);
}

main()
  .catch((err) => { failures++; console.error(err); })
  .finally(async () => { stand.close(); await mongoose.disconnect().catch(() => {}); process.exit(failures ? 1 : 0); });
