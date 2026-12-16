/**
 * Checks the office lock (2026-12-16; lib/office.ts, services/officeScope.ts).
 *
 * Somebody kept to Bangalore must get Bangalore's figures on every page they were given, and nothing else — and the
 * failure this exists to prevent would not announce itself: Dubai's finance report would simply open, because it is
 * the same tab with another organization asked for. So this tries every door as that person, asking for the other
 * office by address each time, and reads what Root asked the portal for as well as what it answered.
 *
 *   Case 1  the switch: who may set it, what it gives and takes, what it refuses
 *   Case 2  no organization picked yet: Finance and HRMS stay closed, and nothing is asked of them
 *   Case 3  Reports, kept to Bangalore — the office is put in front of whatever was asked for
 *   Case 4  Pending, kept to Bangalore — cut here, counted again
 *   Case 5  Salespeople, calls, booked meetings; and everything that is not the office's
 *   Case 5b the Report Org — finance's deep reports — given apart, and every report for the office's organization
 *   Case 6  nobody else changed: the same ticks without the lock, and a root admin
 *   Case 7  viewing as them; let out again; a root admin; an office nobody wrote a rule for
 *
 * Finance, the HRMS, CS Portal, the LMS and the two CRMs' own servers are one stand-in here; it records what it was
 * asked, and can be told to answer for the wrong office. Run through scripts/office-lock-check.sh — scratch databases
 * on 127.0.0.1 only, and none of the real settings.
 */
import mongoose, { Types } from "mongoose";
import { createServer } from "node:http";

const uri = process.env.MONGODB_URI ?? "";
for (const [name, value] of [["MONGODB_URI", uri], ["DELTA_MONGODB_URI", process.env.DELTA_MONGODB_URI ?? ""], ["BANGLORE_MONGODB_URI", process.env.BANGLORE_MONGODB_URI ?? ""]] as const) {
  if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*e2e/.test(value)) {
    // Not echoed: it may be a real one, password and all.
    console.error(`Refusing to run: ${name} must be a scratch e2e database on 127.0.0.1. Run ./scripts/office-lock-check.sh.`);
    process.exit(1);
  }
}
const elsewhere = Object.entries(process.env)
  .filter(([k, v]) => /_(API_URL|MONGODB_URI)$/.test(k) && (v ?? "").trim() !== "" && !/^(https?|mongodb):\/\/127\.0\.0\.1[:/]/.test(v ?? ""))
  .map(([k]) => k);
if (elsewhere.length) {
  console.error(`Refusing to run: these point somewhere other than 127.0.0.1 (${elsewhere.join(", ")}). Run ./scripts/office-lock-check.sh.`);
  process.exit(1);
}
const ROOT = `http://127.0.0.1:${process.env.E2E_API_PORT}/api/v1`;
const PASSWORD = "OfficeLockE2e!pass1";

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const same = (label: string, got: unknown, want: unknown) => check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const step = (name: string) => console.log(`\n\x1b[1m${name}\x1b[0m`);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
type Auth = Record<string, string>;
async function send(method: string, path: string, body: unknown, headers: Auth = {}): Promise<{ status: number; body: Json }> {
  const r = await fetch(`${ROOT}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const call = (path: string, headers: Auth = {}) => send("GET", path, undefined, headers);

/* ── The portals, as one stand-in ────────────────────────────────────────── */
const F_HQ = "a".repeat(24), F_BLR = "b".repeat(24), H_HQ = "c".repeat(24), H_BLR = "d".repeat(24);
const T_DXB = "1".repeat(24), T_BLR = "2".repeat(24);
const financeOrgs = [{ id: F_HQ, name: "Head Office", currency: "AED" }, { id: F_BLR, name: "South Branch", currency: "INR" }];
const hrmsOrgs = [{ id: H_HQ, name: "Head Office", currency: "AED" }, { id: H_BLR, name: "South Branch", currency: "INR" }];
/** What each portal was asked, by route: the query as it arrived. */
const asked: Record<string, Record<string, string>[]> = {};
const log = (key: string, q: URLSearchParams) => { (asked[key] ??= []).push(Object.fromEntries(q)); };
const last = (key: string) => asked[key]?.at(-1) ?? null;
const count = (key: string) => asked[key]?.length ?? 0;
/** What finance's deep reports (the Report Org's) were asked: which, and every organization named in the question. */
const reportAsks: { path: string; orgs: string[] }[] = [];
/** Ways the stand-in can misbehave: answer for the wrong office, or not at all. */
const wrong = { finance: false, hrms: false, lms: false, csLeak: false, csNoSplit: false, hrmsDown: false, noOrgList: false, hrmsOld: false, csOld: false };
/** Step 3: a mentor of each office (as CS Portal's teams say), their LMS ids, and a CS Portal call taken in each. */
const M_DXB = "dxb.mentor@cs-e2e.test", M_BLR = "blr.mentor@cs-e2e.test", L_DXB = "3".repeat(24), L_BLR = "4".repeat(24);
const CALL_DXB = "5".repeat(24), CALL_BLR = "6".repeat(24);

const csRow = (location: string, cs: string, team: string) => ({ at: "2026-12-10T08:00:00.000Z", cs, team, location, deposit_aed: location === "dubai" ? 9000 : 700 });
const pendingItem = (location: string, student: string) => ({ studentId: new Types.ObjectId().toString(), student, code: "S-1", csIds: [], cs: [], location });
const counts = (n: number) => ({ onboarding: n, onboarding_late: 0, bonus: 0, bonus_usd: 0, tickets_open: 0, tickets_waiting: 0, followups_today: 0, followups_overdue: 0, completions: 0, total: n });

const stand = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const reply = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  const ok = (data: unknown) => reply(200, { success: true, data });
  const [, portal = ""] = url.pathname.split("/");
  if (String(req.headers["x-portal-secret"] ?? "") !== `office-e2e-${portal}-secret`) return reply(401, { success: false, message: "Bad secret" });
  const path = url.pathname.replace(`/${portal}/api/v1/service`, "");
  const q = url.searchParams;
  log(`${portal}${path}`, q);

  // "Has this person an account here?" — a person's page asks every portal.
  if (path === "/user") return ok({ exists: false, inOrganization: false, status: "", membershipStatus: null });

  if (portal === "finance") {
    if (path === "/reports/organizations") return wrong.noOrgList ? reply(404, { success: false, message: "Route not found" }) : ok(financeOrgs);
    if (path === "/finance-report") {
      const want = q.get("org");
      const org = wrong.finance ? financeOrgs[0]! : want ? financeOrgs.find((o) => o.id === want) : financeOrgs[0]!;
      if (!org) return reply(422, { success: false, message: "No such organization" });
      return ok({ org, organizations: financeOrgs, expenses: { total: { amount: org.id === F_BLR ? 500 : 9000 }, rows: [] } });
    }
    if (path.startsWith("/reports/")) {
      // Every deep report: one organization's, named in the answer — the one asked for, or the first when none is.
      reportAsks.push({ path, orgs: q.getAll("org") });
      const want = q.get("org");
      const org = wrong.finance ? financeOrgs[0]! : want ? financeOrgs.find((o) => o.id === want) : financeOrgs[0]!;
      if (!org) return reply(422, { success: false, message: "No such organization" });
      return ok({ generatedAt: "2026-12-16T08:00:00.000Z", org, period: { from: q.get("from"), to: q.get("to") }, figure: org.id === F_BLR ? 500 : 9000 });
    }
    if (path === "/finance-watch") {
      const row = (id: string, type: string, orgId: string, delayed: boolean) => ({ id, type, kind: type === "invoice" ? "Enrolment invoices" : "Bills", waitingMinutes: delayed ? 90 : 5, delayed, orgId, orgName: orgId === F_BLR ? "South Branch" : "Head Office" });
      const entry = (number: string, kind: string, origin: string, orgId: string, late: unknown = null) => ({ kind, number, origin, daysBack: 4, enteredAt: "2026-12-10T08:00:00.000Z", orgId, late });
      return ok({
        generatedAt: "2026-12-16T08:00:00.000Z", rules: { delayMinutes: 30, backdateMinDays: 1, enteredWithinDays: 30 },
        organizations: financeOrgs.map(({ id, name }) => ({ id, name })),
        approvals: { total: 3, delayed: 2, byKind: [{ type: "invoice", label: "Enrolment invoices", total: 2, delayed: 1 }, { type: "bill", label: "Bills", total: 1, delayed: 1 }],
          unavailable: ["Head Office — bills could not be read", "South Branch — payroll could not be read"],
          rows: [row("a1", "invoice", F_HQ, true), row("a2", "invoice", F_HQ, false), row("a3", "bill", F_BLR, true)] },
        backdated: { total: 3, typed: 2, lateWaiting: 1, byKind: [{ kind: "expense", label: "Expenses", total: 2, typed: 2 }, { kind: "invoice", label: "Invoices", total: 1, typed: 0 }],
          rows: [entry("EXP-1", "expense", "typed", F_HQ), entry("EXP-2", "expense", "typed", F_HQ), entry("INV-9", "invoice", "import", F_BLR, { state: "pending" })] },
        // A part finance might add one day, for every organization: it must not reach somebody kept to one.
        everyOrganization: { waitingAed: 123456 },
      });
    }
  }
  if (portal === "hrms") {
    if (wrong.hrmsDown) { req.socket.destroy(); return; }
    if (path === "/hrms-report") {
      const want = q.get("org");
      const org = wrong.hrms ? hrmsOrgs[0]! : want ? hrmsOrgs.find((o) => o.id === want) : hrmsOrgs[0]!;
      if (!org) return reply(400, { success: false, message: "No such organization" });
      return ok({ org, organizations: hrmsOrgs, payroll: { total: { net: org.id === H_BLR ? 40000 : 900000 }, rows: [] } });
    }
    if (path === "/hrms-watch") {
      // An HRMS from before step 3 does not know ?org: it answers for everybody and names no organization.
      const want = wrong.hrmsOld ? null : q.get("org");
      const org = !want ? null : wrong.hrms ? hrmsOrgs[0]! : hrmsOrgs.find((o) => o.id === want);
      if (want && !org) return reply(400, { success: false, message: "No such organization" });
      const leave = [{ id: "l1", person: "Dxb Person", department: "Sales", org: H_HQ }, { id: "l2", person: "Blr Person", department: "Sales", org: H_BLR }].filter((x) => !org || x.org === org.id);
      return ok({ today: "2026-12-16", ...(wrong.hrmsOld ? {} : { org }), counts: { leave: leave.length }, items: { leave } });
    }
  }
  if (portal === "commission") {
    const location = q.get("location");
    const both = !location || wrong.csLeak;
    if (path === "/cs-report") {
      return ok({
        period: "all",
        filters: { teams: [{ id: T_DXB, name: "Falcons", location: "dubai" }, { id: T_BLR, name: "Tigers", location: "bangalore" }],
          people: [{ id: "p-dana", name: "Dana", team_id: T_DXB }, { id: "p-bala", name: "Bala", team_id: T_BLR }] },
        revenue: { total: { deposit_aed: both ? 9700 : location === "bangalore" ? 700 : 9000 },
          rows: [...(both || location === "dubai" ? [csRow("dubai", "Dana", "Falcons")] : []), ...(both || location === "bangalore" ? [csRow("bangalore", "Bala", "Tigers")] : [])] },
      });
    }
    if (path === "/student-workflow") {
      return ok({ totals: { came: both ? 5 : 2 },
        teams: [...(both || location === "dubai" ? [{ id: T_DXB, name: "Falcons", location: "dubai", came: 3 }] : []), ...(both || location === "bangalore" ? [{ id: T_BLR, name: "Tigers", location: "bangalore", came: 2 }] : [])],
        people: [...(both || location === "dubai" ? [{ id: "p-dana", name: "Dana", team: "Falcons", location: "dubai", came: 3 }] : []), ...(both || location === "bangalore" ? [{ id: "p-bala", name: "Bala", team: "Tigers", location: "bangalore", came: 2 }] : [])] });
    }
    if (path === "/student-workflow/students") {
      return ok({ students: [...(both || location === "dubai" ? [{ id: "s1", name: "Dubai Dev", location: "dubai" }] : []), ...(both || location === "bangalore" ? [{ id: "s2", name: "Blr Bhavna", location: "bangalore" }] : [])] });
    }
    if (path === "/cs-pending") {
      return ok({
        today: "2026-12-16", generatedAt: "2026-12-16T08:00:00.000Z",
        totals: counts(5),
        ...(wrong.csNoSplit ? {} : { totalsByLocation: { dubai: counts(3), bangalore: counts(2) } }),
        people: [{ id: "p-dana", name: "Dana", email: "dana@cs-e2e.test", team: "Falcons", location: "dubai", counts: counts(2), total: 2 },
          { id: "p-bala", name: "Bala", email: "bala@cs-e2e.test", team: "Tigers", location: "bangalore", counts: counts(2), total: 2 }],
        noCs: { counts: counts(1), total: 1 },
        tickets: { available: true },
        items: { onboarding: [pendingItem("dubai", "Dubai Dev"), pendingItem("dubai", "Dubai Dee"), pendingItem("bangalore", "Blr Bhavna")], bonus: [],
          tickets: [pendingItem("dubai", "Dubai Dev")], followups: [pendingItem("bangalore", "Blr Bhavna")], completions: [] },
        everyLocation: { waiting: 5 },
      });
    }
    // The Mentors report (step 3): one location's mentors when asked, and it says so — a CS Portal from before does neither.
    const mLoc = wrong.csOld ? null : location;
    const said = wrong.csOld ? {} : { location: mLoc };
    const mentors = [{ id: "m-dxb", name: "Dxb Mentor", email: M_DXB, lms_id: L_DXB, total: { held: 7 } }, { id: "m-blr", name: "Blr Mentor", email: M_BLR, lms_id: L_BLR, total: { held: 2 } }]
      .filter((m) => !mLoc || (mLoc === "bangalore") === (m.email === M_BLR));
    if (path === "/mentor-report") return ok({ from: q.get("from"), to: q.get("to"), everyone: !mLoc, ...said, mentors, lms: { available: true } });
    if (path === "/mentor-report/details") return ok({ kind: q.get("kind"), total: mentors.length, rows: mentors.map((m) => ({ id: m.id, mentor: m.name })), ...(mLoc ? { location: mLoc } : {}) });
    if (path === "/mentor-reviews") {
      if (mLoc && (mLoc === "bangalore") !== (q.get("instructorId") === L_BLR)) return reply(404, { success: false, error: { message: "No such mentor in this location" } });
      return ok({ reviews: [{ _id: "r1", rating: 5, comment: q.get("instructorId") === L_BLR ? "Blr review" : "Dxb review" }], total: 1, ...(mLoc ? { location: mLoc } : {}) });
    }
    const rec = path.match(/^\/calls\/([0-9a-f]{24})\/recording-link$/);
    if (rec) {
      if (mLoc && (mLoc === "bangalore") !== (rec[1] === CALL_BLR)) return reply(404, { success: false, error: { message: "No recording for this call" } });
      return ok({ path: `/api/calls/recording?call=${rec[1]}`, expiresIn: 600, ...(mLoc ? { location: mLoc } : {}) });
    }
  }
  if (portal === "lms") {
    const academy = wrong.lms ? "dubai" : q.get("academy") || "all";
    const academies = [{ slug: "dubai", name: "Dubai" }, { slug: "bangalore", name: "Bangalore" }];
    if (path === "/student-report") return ok({ from: q.get("from"), to: q.get("to"), academy, academies, bookings: { total: academy === "bangalore" ? 4 : 40 }, classes: [], students: [] });
    if (path === "/course-progress") return ok({ academy, program: "all", academies, courses: [] });
    // Everybody's meetings, for the Meetings view: one held by each office's mentor.
    if (path === "/meetings-booked" && q.get("all") === "1") {
      const meeting = (id: string, email: string, name: string) => ({ id, title: "Course pitch", kind: "client", category: "course_pitch", startsAt: "2026-12-10T08:00:00.000Z", durationMins: 60,
        attendees: [{ name: "A Client", email: "client@e2e.test" }], bookedByEmail: "dina@delta-e2e.test", bookedVia: null, mentor: { name, email }, status: "done", outcome: null });
      return ok({ meetings: [meeting("mt-dxb", M_DXB, "Dxb Mentor"), meeting("mt-blr", M_BLR.toUpperCase(), "Blr Mentor")] });
    }
    if (path === "/meetings-booked") return ok({ meetings: [], people: [] });
  }
  if (portal === "delta" || portal === "banglore") {
    if (path === "/calls") return ok({ stats: { calls: 0 }, people: [], calls: [], total: 0 });
    // Each CRM's enrolment workflow: one close still open.
    if (path === "/enrolment-flow") return ok({ total: 3, finished: 2, financeAnswered: true, open: [{ id: `${portal}-1`, name: portal === "banglore" ? "Blr Bhavna" : "Dubai Dev", course: "DWT",
      academy: portal === "banglore" ? "bangalore" : "dubai", stage: "finance", stageState: "waiting", waitingOn: { role: "finance", name: "" }, closedBy: { id: "u1", name: portal === "banglore" ? "Ravi" : "Dina", email: "" }, closedAt: "2026-12-10T08:00:00.000Z", steps: [] }] });
  }
  return reply(404, { success: false, message: "Route not found" });
});
await new Promise<void>((ok) => stand.listen(Number(process.env.E2E_STANDIN_PORT), "127.0.0.1", ok));

async function main() {
  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);
  await mongoose.connect(uri);
  if (mongoose.connection.host !== "127.0.0.1") throw new Error("not a local database");
  await mongoose.connection.db!.dropDatabase();
  const deltaDb = (await mongoose.createConnection(process.env.DELTA_MONGODB_URI!).asPromise()).db!;
  const blrDb = (await mongoose.createConnection(process.env.BANGLORE_MONGODB_URI!).asPromise()).db!;
  await deltaDb.dropDatabase();
  await blrDb.dropDatabase();

  step("Setting up: the registry, four people, a Dubai CRM and the Banglore CRM with one salesperson each");
  const { AdminUser } = await import("../models/AdminUser.js");
  const { Organization } = await import("../models/Organization.js");
  const { capGrants, lockOf, officeRule } = await import("../lib/office.js");
  for (const [code, kind, name, sortOrder, currency] of [["delta", "crm", "Delta CRM", 1, "AED"], ["banglore", "crm", "Banglore CRM", 2, "INR"], ["finance-hq", "finance", "Finance", 3, "AED"],
    ["hrms", "hrms", "HRMS", 4, "AED"], ["commission", "commission", "CS Portal", 5, "AED"], ["lms", "lms", "LMS", 6, "AED"]] as [string, string, string, number, string][]) {
    await Organization.create({ code, kind, name, timezone: "Asia/Dubai", currency, fxToBase: 1, isActive: true, sortOrder, accent: "#2563eb" });
  }
  const EVERY_REPORT = ["cs", "sales:delta", "sales:banglore", "finance", "hrms", "mentors", "students"];
  const EVERY_PENDING = ["cs", "sales:delta", "sales:banglore", "finance", "hrms", "media", "enrolments"];
  await AdminUser.create({ name: "Root E2E", email: "root@office-e2e.test", password: PASSWORD, role: "root_admin", status: "active" });
  // Blr: about to be kept to Bangalore — and holding everything first, to see what the lock takes.
  const blr = await AdminUser.create({ name: "Blr Admin", email: "blr@office-e2e.test", password: PASSWORD, role: "member", status: "active",
    trafficAccess: "manage", reportAccess: EVERY_REPORT, pendingAccess: EVERY_PENDING, salespeopleAccess: true });
  // Free: the same ticks, kept to no office — nothing of theirs may change.
  const free = await AdminUser.create({ name: "Free Member", email: "free@office-e2e.test", password: PASSWORD, role: "member", status: "active",
    trafficAccess: "view", reportAccess: EVERY_REPORT, pendingAccess: EVERY_PENDING, salespeopleAccess: true });
  const plain = await AdminUser.create({ name: "Plain Member", email: "plain@office-e2e.test", password: PASSWORD, role: "member", status: "active" });

  const dina = new Types.ObjectId(), ravi = new Types.ObjectId();
  await deltaDb.collection("users").insertOne({ _id: dina, name: "Dina", email: "dina@delta-e2e.test", status: "active" });
  await blrDb.collection("users").insertOne({ _id: ravi, name: "Ravi", email: "Ravi@blr-e2e.test", status: "active" });

  const login = async (email: string) => (await send("POST", "/auth/login", { email, password: PASSWORD })).body?.data?.accessToken as string;
  const auth = async (email: string): Promise<Auth> => ({ authorization: `Bearer ${await login(email)}` });
  const root = await auth("root@office-e2e.test");
  const kept = await auth("blr@office-e2e.test");
  const open = await auth("free@office-e2e.test");
  const nobody = await auth("plain@office-e2e.test");
  const office = (id: unknown, body: unknown, who = root) => send("PATCH", `/access/${String(id)}/office`, body, who);
  const reportOrg = (id: unknown, on: unknown, who = root) => send("PATCH", `/access/${String(id)}/report-org`, { on }, who);
  const REPORTS = ["overview", "revenue", "expenses", "aging", "commission", "payroll", "vat", "pl", "pl-lines", "management-profit", "management-profit-lines", "financial", "financial-lines",
    "reconciliation", "reconciliation-lines", "controls", "controls-lines", "executive"];

  step("Case 1 — the switch");
  let r = await office(blr._id, { office: "mars" });
  check("an office that is not one: refused", r.status === 400, `${r.status}`);
  r = await office(blr._id, { office: "bangalore", financeOrg: "not-an-id" });
  check("an organization that is not an id: refused", r.status === 400, `${r.status}`);
  r = await office(blr._id, { office: "bangalore" }, open);
  check("somebody who is not a root admin cannot set it", r.status === 403, `${r.status}`);
  r = await office(new Types.ObjectId(), { office: "bangalore" });
  check("nobody to set it for: 404", r.status === 404, `${r.status}`);
  const rootId = (await AdminUser.findOne({ email: "root@office-e2e.test" }))!._id;
  r = await office(rootId, { office: "bangalore" });
  check("a root admin cannot be kept to an office", r.status === 409 && /Member first/.test(r.body?.message ?? ""), `${r.status} ${r.body?.message}`);
  check("…and nothing was written", (await AdminUser.findById(rootId))!.office === "all");

  r = await office(blr._id, { office: "bangalore" });
  check("kept to Bangalore", r.status === 200 && r.body?.data?.office === "bangalore", `${r.status} ${JSON.stringify(r.body)}`);
  same("given every Reports tab Bangalore has — and none of the others held before", r.body?.data?.reportAccess, ["cs", "sales:banglore", "finance", "hrms", "mentors", "students"]);
  same("given every Pending tab Bangalore has — and none of the others", r.body?.data?.pendingAccess, ["cs", "sales:banglore", "finance", "hrms", "enrolments"]);
  check("Salespeople on, Lead traffic taken away", r.body?.data?.salespeopleAccess === true && r.body?.data?.trafficAccess === "none");
  check("the Report Org is not one of the pages an office starts with", r.body?.data?.reportOrgAccess === false);
  r = await call("/auth/me", kept);
  check("their own screens are told so", r.body?.data?.office === "bangalore" && r.body?.data?.trafficAccess === "none" && !("password" in (r.body?.data ?? {})), JSON.stringify(r.body?.data));
  r = await call(`/access/person/${blr._id}`, root);
  same("their page shows the office and the tabs it allows", [r.status, r.body?.data?.person?.office, r.body?.data?.person?.officeTabs],
    [200, "bangalore", { reports: ["sales:banglore", "finance", "hrms", "cs", "students", "mentors"], pending: ["sales:banglore", "finance", "cs", "hrms", "enrolments"], reportOrg: true }]);
  r = await call("/access/people", root);
  same("the Users list says who is kept to an office", (r.body?.data ?? []).map((p: Json) => [p.email, p.office]).sort(),
    [["blr@office-e2e.test", "bangalore"], ["free@office-e2e.test", "all"], ["plain@office-e2e.test", "all"], ["root@office-e2e.test", "all"]]);

  r = await send("PATCH", `/access/${blr._id}/pending`, { tabs: ["finance", "media"] }, root);
  check("a Pending tab that cannot be cut to one office (Media ERP) cannot be ticked", r.status === 409 && /media/.test(r.body?.message ?? ""), `${r.status} ${r.body?.message}`);
  r = await send("PATCH", `/access/${blr._id}/reports`, { tabs: ["sales:delta"] }, root);
  check("…nor another office's sales CRM", r.status === 409, `${r.status}`);
  r = await send("PATCH", `/access/${blr._id}/traffic`, { access: "view" }, root);
  check("Lead traffic cannot be given", r.status === 409, `${r.status}`);
  r = await send("PATCH", `/access/${blr._id}/role`, { role: "root_admin" }, root);
  check("they cannot be made a root admin while kept to an office", r.status === 409 && /All offices first/.test(r.body?.message ?? ""), `${r.status} ${r.body?.message}`);
  same("…and none of those changed anything", [(await AdminUser.findById(blr._id))!.role, [...(await AdminUser.findById(blr._id))!.reportAccess]],
    ["member", ["cs", "sales:banglore", "finance", "hrms", "mentors", "students"]]);
  r = await send("PATCH", `/access/${blr._id}/reports`, { tabs: ["sales:banglore", "finance", "hrms", "cs", "mentors"] }, root);
  check("a tab the office has can be unticked", r.status === 200 && !(r.body?.data?.reportAccess ?? []).includes("students"), `${r.status}`);

  r = await call("/access/office-choices", root);
  same("the organizations to pick from: finance's and the HRMS's own", [r.status, r.body?.data?.finance, r.body?.data?.hrms],
    [200, { organizations: financeOrgs, error: "" }, { organizations: hrmsOrgs, error: "" }]);
  wrong.noOrgList = true; wrong.hrmsDown = true;
  r = await call("/access/office-choices", root);
  check("a finance server with no list of its own: its report names them", r.body?.data?.finance?.organizations?.length === 2 && r.body?.data?.finance?.error === "", JSON.stringify(r.body?.data?.finance));
  check("the HRMS not answering says so, and finance is still offered", r.status === 200 && r.body?.data?.hrms?.organizations?.length === 0 && !!r.body?.data?.hrms?.error, JSON.stringify(r.body?.data?.hrms));
  wrong.noOrgList = false; wrong.hrmsDown = false;
  check("…and it is a root admin's list only", (await call("/access/office-choices", kept)).status === 403);

  step("Case 2 — no organization picked yet");
  const before = [count("finance/finance-report"), count("finance/finance-watch"), count("hrms/hrms-report")];
  r = await call("/portal-reports/finance", kept);
  check("Reports → Finance stays closed, and says what is missing", r.status === 409 && /organization is chosen/.test(r.body?.message ?? ""), `${r.status} ${r.body?.message}`);
  r = await call(`/portal-reports/finance?org=${F_HQ}`, kept);
  check("…also when an organization is asked for by address", r.status === 409, `${r.status}`);
  check("Reports → HRMS stays closed", (await call("/portal-reports/hrms", kept)).status === 409);
  const watchAsks = count("hrms/hrms-watch");
  r = await call("/pending/hrms", kept);
  check("Pending → HRMS stays closed too, and the HRMS is not asked", r.status === 409 && /organization is chosen/.test(r.body?.message ?? "") && !r.body?.data && count("hrms/hrms-watch") === watchAsks, `${r.status} ${r.body?.message}`);
  r = await call("/pending/finance", kept);
  check("Pending → Finance stays closed", r.status === 409 && !r.body?.data, `${r.status}`);
  same("finance and the HRMS's reports were not even asked", [count("finance/finance-report"), count("hrms/hrms-report")], [before[0], before[2]]);
  r = await reportOrg(blr._id, true);
  const asksBefore = reportAsks.length;
  r = await call(`/report-org/finance/overview?org=${F_HQ}`, kept);
  check("given the Report Org, with no organization picked: a report stays closed and says what is missing", r.status === 409 && /organization is chosen/.test(r.body?.message ?? "") && !r.body?.data, `${r.status} ${r.body?.message}`);
  check("…and so does its list of organizations — and finance is asked nothing", (await call("/report-org/finance/organizations", kept)).status === 409 && reportAsks.length === asksBefore);

  r = await office(blr._id, { office: "bangalore", financeOrg: F_BLR.toUpperCase(), hrmsOrg: H_BLR });
  same("the organizations picked — and the ticks left as they were", [r.status, r.body?.data?.officeFinanceOrg, r.body?.data?.officeHrmsOrg, r.body?.data?.reportAccess],
    [200, F_BLR, H_BLR, ["cs", "sales:banglore", "finance", "hrms", "mentors"]]);
  check("…the Report Org tick too", r.body?.data?.reportOrgAccess === true);
  await reportOrg(blr._id, false);
  await send("PATCH", `/access/${blr._id}/reports`, { tabs: ["sales:banglore", "finance", "hrms", "cs", "students", "mentors"] }, root);

  step("Case 3 — Reports, kept to Bangalore");
  for (const [label, path] of [["nothing asked", "/portal-reports/finance"], ["Dubai's organization asked", `/portal-reports/finance?org=${F_HQ}`], ["no such organization asked", `/portal-reports/finance?org=${"0".repeat(24)}`]] as const) {
    r = await call(path, kept);
    same(`Finance, ${label}: Bangalore's organization is asked for and answered, and no other is named`,
      [r.status, last("finance/finance-report")?.org, r.body?.data?.org?.id, r.body?.data?.organizations, r.body?.data?.expenses?.total?.amount],
      [200, F_BLR, F_BLR, [financeOrgs[1]], 500]);
  }
  wrong.finance = true;
  r = await call("/portal-reports/finance", kept);
  check("finance answering for another organization: refused whole", r.status === 409 && !r.body?.data && /another organization/.test(r.body?.message ?? ""), `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  wrong.finance = false;
  for (const [label, path] of [["nothing asked", "/portal-reports/hrms"], ["Dubai's organization asked", `/portal-reports/hrms?org=${H_HQ}`]] as const) {
    r = await call(path, kept);
    same(`HRMS, ${label}: Bangalore's organization only`, [r.status, last("hrms/hrms-report")?.org, r.body?.data?.org?.id, r.body?.data?.organizations, r.body?.data?.payroll?.total?.net],
      [200, H_BLR, H_BLR, [hrmsOrgs[1]], 40000]);
  }
  wrong.hrms = true;
  check("the HRMS answering for another organization: refused whole", (await call("/portal-reports/hrms", kept)).status === 409);
  wrong.hrms = false;

  for (const [label, path] of [["nothing asked", "/portal-reports/cs"], ["Dubai asked", "/portal-reports/cs?location=dubai"], ["a Dubai team asked", `/portal-reports/cs?team=${T_DXB}`]] as const) {
    r = await call(path, kept);
    same(`CS portal, ${label}: Bangalore is asked for; its teams, people and rows only`,
      [r.status, last("commission/cs-report")?.location, (r.body?.data?.filters?.teams ?? []).map((t: Json) => t.name), (r.body?.data?.filters?.people ?? []).map((p: Json) => p.name), (r.body?.data?.revenue?.rows ?? []).map((x: Json) => x.cs)],
      [200, "bangalore", ["Tigers"], ["Bala"], ["Bala"]]);
  }
  wrong.csLeak = true;
  r = await call("/portal-reports/cs", kept);
  same("CS Portal sending Dubai's rows anyway: they never leave Root", [(r.body?.data?.revenue?.rows ?? []).map((x: Json) => x.location), (r.body?.data?.filters?.teams ?? []).length], [["bangalore"], 1]);
  r = await call("/portal-reports/cs/workflow?location=dubai", kept);
  same("the student workflow: Bangalore asked for, Bangalore's teams and people only", [r.status, last("commission/student-workflow")?.location, (r.body?.data?.teams ?? []).map((t: Json) => t.name), (r.body?.data?.people ?? []).map((p: Json) => p.name)],
    [200, "bangalore", ["Tigers"], ["Bala"]]);
  r = await call("/portal-reports/cs/workflow/students?box=came&location=dubai", kept);
  same("…and the students behind a box", [r.status, last("commission/student-workflow/students")?.location, (r.body?.data?.students ?? []).map((s: Json) => s.name)], [200, "bangalore", ["Blr Bhavna"]]);
  wrong.csLeak = false;

  for (const [label, path] of [["nothing asked", "/portal-reports/students?from=2026-12-01&to=2026-12-16"], ["Dubai asked", "/portal-reports/students?from=2026-12-01&to=2026-12-16&academy=dubai"]] as const) {
    r = await call(path, kept);
    same(`Students, ${label}: Bangalore's academy`, [r.status, last("lms/student-report")?.academy, r.body?.data?.academy, r.body?.data?.bookings?.total, r.body?.data?.academies], [200, "bangalore", "bangalore", 4, [{ slug: "bangalore", name: "Bangalore" }]]);
  }
  r = await call("/portal-reports/students/courses?academy=dubai", kept);
  same("course progress: Bangalore's academy", [r.status, last("lms/course-progress")?.academy, r.body?.data?.academy], [200, "bangalore", "bangalore"]);
  wrong.lms = true;
  check("the LMS answering for another academy: refused whole", (await call("/portal-reports/students?from=2026-12-01&to=2026-12-16", kept)).status === 409 && (await call("/portal-reports/students/courses", kept)).status === 409);
  wrong.lms = false;

  r = await call("/portal-reports/sales", kept);
  same("the sales CRMs: the Banglore CRM only", (r.body?.data ?? []).map((x: Json) => x.code), ["banglore"]);
  check("the Banglore CRM's report opens (not a refusal)", (await call("/portal-reports/sales/banglore", kept)).status !== 403);
  const closedReports = ["/portal-reports/sales/delta", "/portal-reports/sales/delta/workflow", "/portal-reports/sales/delta/workflow/leads"];
  let leaked: string[] = [];
  for (const path of closedReports) if ((await call(path, kept)).status !== 403) leaked.push(path);
  check("Dubai's sales CRM: refused", leaked.length === 0, leaked.join(", "));

  step("Case 3b — the Mentors report, kept to Bangalore's mentors (step 3)");
  const D = "from=2026-12-01&to=2026-12-16";
  for (const [label, path] of [["nothing asked", `/portal-reports/mentors?${D}`], ["Dubai asked", `/portal-reports/mentors?${D}&location=dubai`]] as const) {
    r = await call(path, kept);
    same(`Mentors, ${label}: CS Portal asked for Bangalore, and Bangalore's mentors come back`, [r.status, last("commission/mentor-report")?.location, r.body?.data?.location, (r.body?.data?.mentors ?? []).map((m: Json) => m.name), r.body?.data?.office],
      [200, "bangalore", "bangalore", ["Blr Mentor"], "bangalore"]);
  }
  r = await call(`/portal-reports/mentors/details?kind=classes&${D}&location=dubai`, kept);
  same("what is behind a number: Bangalore's too", [r.status, last("commission/mentor-report/details")?.location, (r.body?.data?.rows ?? []).map((x: Json) => x.mentor)], [200, "bangalore", ["Blr Mentor"]]);
  r = await call(`/portal-reports/mentors/reviews?instructorId=${L_BLR}`, kept);
  same("a Bangalore mentor's reviews open", [r.status, last("commission/mentor-reviews")?.location, r.body?.data?.reviews?.[0]?.comment], [200, "bangalore", "Blr review"]);
  r = await call(`/portal-reports/mentors/reviews?instructorId=${L_DXB}&location=dubai`, kept);
  check("a Dubai mentor's reviews, asked by their id: nothing comes back", r.status !== 200 && !r.body?.data?.reviews && last("commission/mentor-reviews")?.location === "bangalore", `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  r = await call(`/portal-reports/mentors/meetings?${D}`, kept);
  same("the Meetings view: only the meeting a Bangalore mentor held (address case aside)", [r.status, (r.body?.data?.meetings ?? []).map((m: Json) => m.id), r.body?.data?.office], [200, ["mt-blr"], "bangalore"]);
  wrong.csOld = true;
  leaked = [];
  for (const path of [`/portal-reports/mentors?${D}`, `/portal-reports/mentors/details?kind=classes&${D}`, `/portal-reports/mentors/reviews?instructorId=${L_DXB}`, `/portal-reports/mentors/meetings?${D}&fresh=1`]) {
    const x = await call(path, kept);
    if (x.status !== 409 || x.body?.data) leaked.push(`${path} (${x.status})`);
  }
  check("a CS Portal not yet updated (answers for everybody, names no office): all four refused whole", leaked.length === 0, leaked.join(", "));
  wrong.csOld = false;

  step("Case 4 — Pending, kept to Bangalore");
  r = await call("/pending/finance", kept);
  const fw = r.body?.data ?? {};
  same("Finance: Bangalore's organization, its approvals and late entries only", [r.status, fw.organizations, (fw.approvals?.rows ?? []).map((a: Json) => a.id), (fw.backdated?.rows ?? []).map((e: Json) => e.number)],
    [200, [{ id: F_BLR, name: "South Branch" }], ["a3"], ["INV-9"]]);
  same("…counted again from them", [fw.approvals?.total, fw.approvals?.delayed, fw.approvals?.byKind, fw.backdated?.total, fw.backdated?.typed, fw.backdated?.lateWaiting, fw.backdated?.byKind],
    [1, 1, [{ type: "bill", label: "Bills", total: 1, delayed: 1 }], 1, 0, 1, [{ kind: "invoice", label: "Invoices", total: 1, typed: 0 }]]);
  same("…what could not be read: Bangalore's own only", fw.approvals?.unavailable, ["South Branch — payroll could not be read"]);
  check("…and a part finance sends for every organization is left out", !("everyOrganization" in fw) && !JSON.stringify(fw).includes("Head Office") && !JSON.stringify(fw).includes(F_HQ), JSON.stringify(fw).slice(0, 300));

  r = await call("/pending/cs", kept);
  const cp = r.body?.data ?? {};
  same("CS portal: Bangalore's CSs, its totals, its lists", [r.status, (cp.people ?? []).map((p: Json) => p.name), cp.totals?.total, Object.keys(cp.totalsByLocation ?? {}), cp.noCs,
    (cp.items?.onboarding ?? []).map((i: Json) => i.student), (cp.items?.tickets ?? []).length, (cp.items?.followups ?? []).length],
    [200, ["Bala"], 2, ["bangalore"], null, ["Blr Bhavna"], 0, 1]);
  check("…and nothing of Dubai's in it", !/Dana|Dubai|everyLocation/.test(JSON.stringify(cp)), JSON.stringify(cp).slice(0, 300));
  wrong.csNoSplit = true;
  check("CS Portal not splitting by location: refused, not shown in full", (await call("/pending/cs", kept)).status === 409);
  wrong.csNoSplit = false;

  r = await call("/pending/sales", kept);
  same("the sales CRMs: the Banglore CRM only", (r.body?.data ?? []).map((x: Json) => x.code), ["banglore"]);
  check("its Pending tab opens (not a refusal)", (await call("/pending/sales/banglore", kept)).status !== 403);
  leaked = [];
  for (const path of ["/pending", "/pending/calls", "/pending/sales/delta", "/pending/media"]) if ((await call(path, kept)).status !== 403) leaked.push(path);
  check("All portals, Dubai's sales CRM and Media ERP: refused", leaked.length === 0, leaked.join(", "));

  step("Case 4b — Pending → HRMS and Enrolments, kept to Bangalore (step 3)");
  r = await call(`/pending/hrms?org=${H_HQ}`, kept);
  same("HRMS: asked for Bangalore's organization (whatever the address says), and only its people wait", [r.status, last("hrms/hrms-watch")?.org, r.body?.data?.org?.id, (r.body?.data?.items?.leave ?? []).map((x: Json) => x.person), r.body?.data?.counts?.leave, r.body?.data?.office],
    [200, H_BLR, H_BLR, ["Blr Person"], 1, "bangalore"]);
  wrong.hrms = true;
  r = await call("/pending/hrms", kept);
  check("the HRMS answering for another organization: refused whole", r.status === 409 && !r.body?.data, `${r.status}`);
  wrong.hrms = false; wrong.hrmsOld = true;
  r = await call("/pending/hrms", kept);
  check("an HRMS not yet updated (answers for everybody, names no organization): refused whole", r.status === 409 && !r.body?.data && /needs updating/.test(r.body?.message ?? ""), `${r.status} ${r.body?.message}`);
  wrong.hrmsOld = false;
  const deltaAsks = count("delta/enrolment-flow");
  r = await call("/pending/enrolments", kept);
  same("Enrolments: the Banglore CRM's only — the Dubai CRM is not even asked", [r.status, (r.body?.data?.portals ?? []).map((x: Json) => x.code), (r.body?.data?.open ?? []).map((x: Json) => x.name), r.body?.data?.all?.total, count("delta/enrolment-flow") - deltaAsks],
    [200, ["banglore"], ["Blr Bhavna"], 3, 0]);

  step("Case 5 — Salespeople, calls and booked meetings; and everything that is not the office's");
  r = await call("/salespeople", kept);
  same("Salespeople: the Banglore CRM's people only", [r.status, (r.body?.data?.crms ?? []).map((c: Json) => c.code), (r.body?.data?.crms ?? []).flatMap((c: Json) => (c.people ?? []).map((p: Json) => p.name))],
    [200, ["banglore"], ["Ravi"]]);
  check("a Banglore salesperson's page opens (not a refusal)", (await call(`/salespeople/banglore/${ravi}`, kept)).status !== 403);
  leaked = [];
  for (const path of [`/salespeople/delta/${dina}`, `/salespeople/delta/${dina}/leads`, `/salespeople/delta/${dina}/breakdown/leads`, `/calls?person=delta|u:${dina}`, "/calls/delta/c1/recording-link", "/calls"]) {
    if ((await call(path, kept)).status !== 403) leaked.push(path);
  }
  check("a Dubai salesperson's page, leads, breakdown, calls and recordings: refused", leaked.length === 0, leaked.join(", "));
  check("a Banglore salesperson's calls and recordings are not refused", (await call(`/calls?person=banglore|u:${ravi}`, kept)).status !== 403 && (await call("/calls/banglore/c1/recording-link", kept)).status !== 403);
  // CS Portal's recordings (step 3): only a call taken by the office's own staff.
  r = await call(`/calls/commission/${CALL_BLR}/recording-link`, kept);
  check("a CS Portal call taken in Bangalore plays, CS Portal asked for Bangalore", r.status === 200 && String(r.body?.data?.url ?? "").includes(CALL_BLR) && last(`commission/calls/${CALL_BLR}/recording-link`)?.location === "bangalore", `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  r = await call(`/calls/commission/${CALL_DXB}/recording-link`, kept);
  check("…one taken in Dubai does not, even by its id", r.status === 404 && !r.body?.data?.url, `${r.status}`);
  wrong.csOld = true;
  r = await call(`/calls/commission/${CALL_BLR}/recording-link`, kept);
  check("…and a CS Portal not yet updated (does not check the office): nothing plays", r.status === 409 && !r.body?.data?.url, `${r.status}`);
  wrong.csOld = false;
  const meetings = count("lms/meetings-booked");
  r = await call("/meetings-booked?email=ravi@blr-e2e.test", kept);
  check("the meetings a Banglore salesperson booked: shown (their address in any case)", r.status === 200 && count("lms/meetings-booked") === meetings + 1, `${r.status} ${r.body?.message ?? ""}`);
  r = await call("/meetings-booked?email=dina@delta-e2e.test", kept);
  check("a Dubai salesperson's: refused, and the LMS is not asked", r.status === 403 && count("lms/meetings-booked") === meetings + 1, `${r.status}`);
  check("an address that is nobody's: refused", (await call("/meetings-booked?email=.*@blr-e2e.test", kept)).status === 403);

  leaked = [];
  for (const path of ["/traffic/summary", "/traffic/rules", "/traffic/crm-moves", "/reports/overview", "/report-org/finance/overview", "/report-org/finance/organizations", "/manager-tv", "/sales-tv", "/cses",
    "/access/people", `/access/person/${blr._id}`, "/commission-plans", "/backups", "/tracker/group", "/rewards", "/mentor-kpis/plans", "/pocket/recordings", "/cs-tv-amounts", "/orgs/all"]) {
    if ((await call(path, kept)).status !== 403) leaked.push(path);
  }
  check("Lead traffic and every root-admin page: refused", leaked.length === 0, leaked.join(", "));
  check("they cannot let themselves out", (await office(blr._id, { office: "all" }, kept)).status === 403 && (await AdminUser.findById(blr._id))!.office === "bangalore");

  step("Case 5b — the Report Org: given apart, and every report for the office's organization");
  leaked = [];
  for (const path of ["organizations", ...REPORTS]) if ((await call(`/report-org/finance/${path}`, kept)).status !== 403) leaked.push(path);
  check("kept to Bangalore and not given it: all 18 reports and the list of organizations are refused", leaked.length === 0, leaked.join(", "));
  check("a tick that is not yes or no: refused", (await reportOrg(blr._id, "yes")).status === 400);
  check("somebody who is not a root admin cannot give it", (await reportOrg(blr._id, true, open)).status === 403);
  r = await reportOrg(free._id, true);
  check("it cannot be given to somebody kept to no office — that would be every organization's books", r.status === 409 && /kept to an office/.test(r.body?.message ?? ""), `${r.status} ${r.body?.message}`);
  check("…nor to a root admin, who has it", (await reportOrg(rootId, true)).status === 409);
  check("nobody to give it to: 404", (await reportOrg(new Types.ObjectId(), true)).status === 404);
  check("…and none of those wrote anything", (await AdminUser.findById(free._id))!.reportOrgAccess !== true && (await AdminUser.findById(blr._id))!.reportOrgAccess !== true);
  r = await reportOrg(blr._id, true);
  check("given to the person kept to Bangalore", r.status === 200 && r.body?.data?.reportOrgAccess === true, `${r.status} ${JSON.stringify(r.body)}`);
  check("their own screens are told so", (await call("/auth/me", kept)).body?.data?.reportOrgAccess === true);
  r = await call(`/access/person/${blr._id}`, root);
  same("their page shows the tick, and that their office can have it", [r.body?.data?.person?.reportOrgAccess, r.body?.data?.person?.officeTabs?.reportOrg], [true, true]);

  let wrongOnes: string[] = [];
  for (const path of REPORTS) {
    const n = reportAsks.length;
    r = await call(`/report-org/finance/${path}?org=${F_HQ}&from=2026-12-01&to=2026-12-16`, kept);
    const asked = reportAsks.slice(n);
    if (r.status !== 200 || r.body?.data?.org?.id !== F_BLR || r.body?.data?.figure !== 500 || r.body?.data?.office !== "bangalore"
      || asked.length !== 1 || JSON.stringify(asked[0]!.orgs) !== JSON.stringify([F_BLR])) wrongOnes.push(`${path} (${r.status}, asked ${JSON.stringify(asked.map((a) => a.orgs))})`);
  }
  check("all 18 reports, Dubai's organization asked for by address: finance is asked for Bangalore's, and Bangalore's is what comes back", wrongOnes.length === 0, wrongOnes.join("; "));
  let n = reportAsks.length;
  r = await call(`/report-org/finance/revenue?org=${F_HQ}&org=${"0".repeat(24)}`, kept);
  same("two organizations asked for at once: still Bangalore's alone", [r.status, r.body?.data?.org?.id, reportAsks.slice(n).map((a) => a.orgs)], [200, F_BLR, [[F_BLR]]]);
  r = await call("/report-org/finance/organizations", kept);
  same("the organizations to pick from: Bangalore's only", [r.status, r.body?.data?.organizations], [200, [financeOrgs[1]]]);
  wrong.finance = true;
  wrongOnes = [];
  for (const path of REPORTS) {
    r = await call(`/report-org/finance/${path}`, kept);
    if (r.status !== 409 || r.body?.data || JSON.stringify(r.body).includes("Head Office")) wrongOnes.push(`${path} (${r.status})`);
  }
  check("finance answering for another organization: all 18 refused whole, and nothing of it shown", wrongOnes.length === 0, wrongOnes.join("; "));
  wrong.finance = false;
  wrong.noOrgList = true;
  check("finance not listing its organizations: nothing is listed for them", (await call("/report-org/finance/organizations", kept)).status === 409);
  wrong.noOrgList = false;
  r = await send("POST", `/access/person/${blr._id}/impersonate`, {}, root);
  check("a root admin viewing as them gets the same: Bangalore's organization only",
    (await call(`/report-org/finance/pl?org=${F_HQ}`, { authorization: `Bearer ${r.body?.data?.token}` })).body?.data?.org?.id === F_BLR
    && ((await call("/report-org/finance/organizations", { authorization: `Bearer ${r.body?.data?.token}` })).body?.data?.organizations ?? []).length === 1);
  r = await reportOrg(blr._id, false);
  check("taken away: refused at once", r.status === 200 && r.body?.data?.reportOrgAccess === false && (await call("/report-org/finance/overview", kept)).status === 403);
  await reportOrg(blr._id, true);

  // A tick on the record of somebody kept to no office — written past the switch — opens nothing.
  await AdminUser.updateOne({ _id: plain._id }, { $set: { reportOrgAccess: true } });
  check("a Report Org tick on somebody kept to no office is not obeyed", (await call("/report-org/finance/overview", nobody)).status === 403
    && (await call("/report-org/finance/organizations", nobody)).status === 403 && (await call("/auth/me", nobody)).body?.data?.reportOrgAccess === false);
  check("a member with every Reports tick and no office still cannot open it", (await call("/report-org/finance/overview", open)).status === 403);
  n = reportAsks.length;
  r = await call("/report-org/finance/overview", root);
  same("a root admin, nothing asked: finance is asked for none and answers for its first — as before", [r.status, r.body?.data?.org?.id, reportAsks.slice(n).map((a) => a.orgs), "office" in (r.body?.data ?? {})], [200, F_HQ, [[]], false]);
  r = await call(`/report-org/finance/payroll?org=${F_BLR}`, root);
  same("…and for the one they ask for", [r.body?.data?.org?.id, reportAsks.at(-1)?.orgs], [F_BLR, [F_BLR]]);
  r = await call("/report-org/finance/organizations", root);
  same("…with every organization to pick from", [r.status, (r.body?.data?.organizations ?? []).length, "office" in (r.body?.data ?? {})], [200, 2, false]);

  step("Case 6 — nobody else changed");
  r = await call("/portal-reports/finance", open);
  same("the same ticks with no office: Finance answers for the first organization and names them all", [r.status, last("finance/finance-report")?.org ?? null, r.body?.data?.org?.id, (r.body?.data?.organizations ?? []).length], [200, null, F_HQ, 2]);
  r = await call(`/portal-reports/finance?org=${F_BLR}`, open);
  same("…and for the one they ask for", [last("finance/finance-report")?.org, r.body?.data?.org?.id], [F_BLR, F_BLR]);
  r = await call("/portal-reports/cs?location=dubai", open);
  same("CS portal: the location they asked for, every team in the filter", [last("commission/cs-report")?.location, (r.body?.data?.filters?.teams ?? []).length, (r.body?.data?.revenue?.rows ?? []).map((x: Json) => x.cs)], ["dubai", 2, ["Dana"]]);
  r = await call("/portal-reports/cs", open);
  same("…and everybody when none is asked", [last("commission/cs-report")?.location ?? null, (r.body?.data?.revenue?.rows ?? []).length, "office" in (r.body?.data ?? {})], [null, 2, false]);
  r = await call("/portal-reports/students?from=2026-12-01&to=2026-12-16", open);
  same("Students: both academies", [last("lms/student-report")?.academy ?? null, r.body?.data?.academy, (r.body?.data?.academies ?? []).length], [null, "all", 2]);
  r = await call("/pending/finance", open);
  same("Pending → Finance: every organization, exactly as finance sent it", [r.body?.data?.approvals?.total, (r.body?.data?.approvals?.rows ?? []).length, (r.body?.data?.organizations ?? []).length, r.body?.data?.everyOrganization], [3, 3, 2, { waitingAed: 123456 }]);
  r = await call("/pending/cs", open);
  same("Pending → CS portal: everybody", [(r.body?.data?.people ?? []).length, r.body?.data?.totals?.total, r.body?.data?.noCs?.total, Object.keys(r.body?.data?.totalsByLocation ?? {})], [2, 5, 1, ["dubai", "bangalore"]]);
  r = await call("/salespeople", open);
  same("Salespeople: every CRM", (r.body?.data?.crms ?? []).map((c: Json) => c.code).sort(), ["banglore", "delta"]);
  check("Mentors, a Dubai salesperson, their booked meetings and Lead traffic still open for them",
    (await call("/portal-reports/mentors", open)).status !== 403 && (await call(`/salespeople/delta/${dina}`, open)).status !== 403
    && (await call("/meetings-booked?email=dina@delta-e2e.test", open)).status === 200 && (await call("/traffic/summary", open)).status !== 403);
  // Step 3's tabs, for somebody kept to no office: everybody, and the portals are asked as before — no office named.
  r = await call("/portal-reports/mentors?from=2026-12-01&to=2026-12-16&location=bangalore", open);
  same("Mentors: every mentor, CS Portal asked for no office (one typed into the address is dropped)", [r.status, last("commission/mentor-report")?.location ?? null, (r.body?.data?.mentors ?? []).length, "office" in (r.body?.data ?? {})], [200, null, 2, false]);
  r = await call("/portal-reports/mentors/meetings?from=2026-12-01&to=2026-12-16", open);
  same("…the Meetings view: both offices' meetings", (r.body?.data?.meetings ?? []).map((m: Json) => m.id).sort(), ["mt-blr", "mt-dxb"]);
  r = await call("/pending/hrms", open);
  same("Pending → HRMS: every organization, the HRMS asked for none", [r.status, last("hrms/hrms-watch")?.org ?? null, r.body?.data?.counts?.leave, r.body?.data?.org], [200, null, 2, null]);
  r = await call("/pending/enrolments", open);
  same("Pending → Enrolments: every sales CRM", [(r.body?.data?.portals ?? []).map((x: Json) => x.code), (r.body?.data?.open ?? []).length], [["delta", "banglore"], 2]);
  r = await call(`/calls/commission/${CALL_DXB}/recording-link`, open);
  check("a CS Portal recording: plays as before, no office asked", r.status === 200 && (last(`commission/calls/${CALL_DXB}/recording-link`)?.location ?? null) === null, `${r.status}`);
  check("somebody given nothing still opens nothing", (await call("/portal-reports/finance", nobody)).status === 403 && (await call("/salespeople", nobody)).status === 403 && (await call("/pending/cs", nobody)).status === 403);
  r = await call("/portal-reports/sales", root);
  check("a root admin: every sales CRM, every organization, every location", (r.body?.data ?? []).length === 2 && ((await call("/portal-reports/finance", root)).body?.data?.organizations ?? []).length === 2
    && ((await call("/pending/cs", root)).body?.data?.people ?? []).length === 2 && (await call("/portal-reports/mentors", root)).status !== 403);

  step("Case 7 — viewing as them; let out again; a root admin; an office nobody wrote a rule for");
  r = await send("POST", `/access/person/${blr._id}/impersonate`, {}, root);
  const as: Auth = { authorization: `Bearer ${r.body?.data?.token}` };
  check("a root admin viewing as them sees what they see: Bangalore, and no more", r.status === 200
    && ((await call("/portal-reports/sales", as)).body?.data ?? []).map((x: Json) => x.code).join() === "banglore"
    && (await call(`/portal-reports/finance?org=${F_HQ}`, as)).body?.data?.org?.id === F_BLR
    && ((await call("/portal-reports/mentors?from=2026-12-01&to=2026-12-16", as)).body?.data?.mentors ?? []).map((m: Json) => m.name).join() === "Blr Mentor"
    && (await call("/pending/media", as)).status === 403 && (await call("/access/people", as)).status === 403, `${r.status}`);

  r = await office(blr._id, { office: "all" });
  same("let out: no office, no organizations — and the tabs that would have widened are unticked", [r.status, r.body?.data?.office, r.body?.data?.officeFinanceOrg, r.body?.data?.officeHrmsOrg, r.body?.data?.reportAccess, r.body?.data?.pendingAccess, r.body?.data?.salespeopleAccess],
    [200, "all", "", "", ["sales:banglore"], ["sales:banglore"], false]);
  check("…and the Report Org tick is taken off: it never opens every organization", r.body?.data?.reportOrgAccess === false && (await AdminUser.findById(blr._id))!.reportOrgAccess === false
    && (await call("/report-org/finance/overview", kept)).status === 403);
  check("…so Finance, the CS portal and Salespeople are closed until ticked again", (await call("/portal-reports/finance", kept)).status === 403 && (await call("/pending/cs", kept)).status === 403 && (await call("/salespeople", kept)).status === 403);
  await send("PATCH", `/access/${blr._id}/reports`, { tabs: ["sales:banglore", "finance", "mentors"] }, root);
  r = await call("/portal-reports/finance", kept);
  check("ticked again by a root admin, with no office: every organization — the tick now means what it means for anybody", r.status === 200 && (r.body?.data?.organizations ?? []).length === 2 && (await call("/portal-reports/mentors", kept)).status !== 403);
  r = await send("PATCH", `/access/${blr._id}/role`, { role: "root_admin" }, root);
  check("and now they can be made a root admin", r.status === 200 && r.body?.data?.role === "root_admin", `${r.status}`);
  check("…who has the Report Org for every organization", ((await call("/report-org/finance/organizations", kept)).body?.data?.organizations ?? []).length === 2);

  // Written straight into the database, past the switch: what the gates make of records nobody should have.
  await AdminUser.updateOne({ _id: blr._id }, { $set: { office: "bangalore", officeFinanceOrg: F_BLR, officeHrmsOrg: H_BLR } });
  r = await call("/portal-reports/finance", kept);
  check("a root admin whose record names an office still sees every office (the switch refuses the pair; the record is not obeyed)",
    r.status === 200 && (r.body?.data?.organizations ?? []).length === 2 && (await call("/auth/me", kept)).body?.data?.office === "all" && (await call("/access/people", kept)).status === 200);
  await AdminUser.collection.updateOne({ _id: free._id }, { $set: { office: "atlantis", reportOrgAccess: true, officeFinanceOrg: F_BLR } });
  leaked = [];
  for (const path of ["/portal-reports/finance", "/portal-reports/cs", "/portal-reports/sales", "/portal-reports/sales/banglore", "/portal-reports/students?from=2026-12-01&to=2026-12-16", "/portal-reports/mentors",
    "/pending/finance", "/pending/cs", "/pending/sales", "/pending/hrms", "/salespeople", `/salespeople/banglore/${ravi}`, "/meetings-booked?email=ravi@blr-e2e.test", "/traffic/summary",
    "/report-org/finance/overview", "/report-org/finance/organizations"]) {
    if ((await call(path, open)).status !== 403) leaked.push(path);
  }
  check("an office nobody wrote a rule for opens nothing — never everything", leaked.length === 0, leaked.join(", "));
  r = await call("/auth/me", open);
  same("…and their screens are told they hold nothing", [r.body?.data?.reportAccess, r.body?.data?.pendingAccess, r.body?.data?.salespeopleAccess, r.body?.data?.trafficAccess], [[], [], false, "none"]);

  same("the rule, read directly: no office and \"all\" keep nobody; a root admin is kept to none", [officeRule(""), officeRule(undefined), officeRule("all"), lockOf({ role: "root_admin", office: "bangalore" })], [null, null, null, null]);
  same("…and a member's ticks cut to Bangalore", capGrants(officeRule("bangalore"), { trafficAccess: "manage", pendingAccess: ["cs", "hrms", "sales:delta", "sales:banglore"], reportAccess: ["mentors", "students", "sales:draw"], salespeopleAccess: true, reportOrgAccess: true }),
    { trafficAccess: "none", pendingAccess: ["cs", "hrms", "sales:banglore"], reportAccess: ["mentors", "students"], salespeopleAccess: true, reportOrgAccess: true });
  same("…the Report Org tick read as off for anybody kept to no office, and for an office with no rule",
    [capGrants(null, { trafficAccess: "view", pendingAccess: [], reportAccess: ["finance"], salespeopleAccess: false, reportOrgAccess: true }).reportOrgAccess,
      capGrants(officeRule("atlantis"), { trafficAccess: "none", pendingAccess: [], reportAccess: [], salespeopleAccess: false, reportOrgAccess: true }).reportOrgAccess], [false, false]);

  console.log(`\n${checks - failures}/${checks} checks passed`);
}

main()
  .catch((err) => { console.error(err); failures++; })
  .finally(async () => {
    stand.close();
    await mongoose.disconnect().catch(() => {});
    process.exit(failures ? 1 : 0);
  });
