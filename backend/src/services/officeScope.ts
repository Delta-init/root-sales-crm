import { ORG_ID, refused, type OfficeLock } from "../lib/office.js";
import { csPending, csReport, csStudentWorkflow, csStudentWorkflowStudents, mentorReport } from "./cseService.js";
import { meetingsReport } from "./meetingsReportService.js";
import { enrolmentFlow } from "./enrolmentFlowService.js";
import { financeReport } from "./financeReportService.js";
import { hrmsReport } from "./hrmsReportService.js";
import { courseProgress, studentReport } from "./studentReportService.js";
import { financeWatch, hrmsWatch } from "./salesPendingService.js";
import { listSalespeople, type Period } from "./salespersonService.js";
import { getSources } from "./crmConnections.js";
import { financeOrganizations } from "./reportOrgFinanceService.js";

/*
 * What a page answers for somebody kept to an office (2026-12-16; the rule is lib/office.ts). Each of these is the
 * page's own service with the office put in front of it — and nobody kept to none passes straight through, so the
 * pages of everybody else are exactly what they were.
 *
 * Two ways a page is cut, and which one a portal allows decides it:
 *   asked    the portal is asked for the one office (finance's and the HRMS's organization, CS Portal's location,
 *            the LMS's academy). What the person sent is overwritten, never read; and where the portal says back
 *            which one it answered for, anything but the one asked is refused whole.
 *   cut      the portal only answers for everybody (finance's and CS Portal's Pending). Root keeps the office's
 *            rows, counts again from them, and builds the answer from the parts it knows — a part the portal adds
 *            later is left out until somebody cuts it here.
 * A page that can be neither is not in the office's rule, and the gate refuses it before it gets here.
 */
type Q = Record<string, unknown>;
type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const rows = (v: unknown): Rec[] => (Array.isArray(v) ? (v as unknown[]).filter((x) => x && typeof x === "object") as Rec[] : []);

/** The office's organization in a portal, or the reason there is none to ask for. */
function orgOf(id: string, portal: string): string {
  if (!ORG_ID.test(id)) {
    throw refused(`No ${portal} organization is chosen for this person's office yet — a root admin picks it on Users → their page`, 409);
  }
  return id.toLowerCase();
}
const locationOf = (lock: OfficeLock) => {
  if (!lock.rule.csLocation) throw refused("The CS portal is not part of your office");
  return lock.rule.csLocation;
};
const academyOf = (lock: OfficeLock) => {
  if (!lock.rule.academy) throw refused("Students are not part of your office");
  return lock.rule.academy;
};

/** A report answered for one organization: refused unless it is the one asked, and the others are not named. */
function oneOrganization(data: Rec, org: string, portal: string): Rec {
  if (String(rec(data.org).id ?? "").toLowerCase() !== org) throw refused(`${portal} answered for another organization — nothing is shown`, 409);
  return { ...data, organizations: rows(data.organizations).filter((o) => String(o.id ?? "").toLowerCase() === org) };
}

/* ── Reports ─────────────────────────────────────────────────────────────── */

export async function officeFinanceReport(lock: OfficeLock | null, q: Q) {
  if (!lock) return financeReport(q);
  const org = orgOf(lock.financeOrg, "finance");
  return oneOrganization(await financeReport({ ...q, org }), org, "Finance");
}

export async function officeHrmsReport(lock: OfficeLock | null, q: Q) {
  if (!lock) return hrmsReport(q);
  const org = orgOf(lock.hrmsOrg, "HRMS");
  return oneOrganization(await hrmsReport({ ...q, org }), org, "HRMS");
}

/**
 * Every list of people, teams or students in a CS Portal answer, kept to one location. CS Portal already answers
 * for the location asked — this is the second lock on the same door: a row that names another location never
 * leaves Root, whatever CS Portal sent.
 */
function keepLocation<T>(v: T, location: string): T {
  if (Array.isArray(v)) {
    return v
      .filter((x) => !(x && typeof x === "object" && typeof (x as Rec).location === "string" && (x as Rec).location !== location))
      .map((x) => keepLocation(x, location)) as unknown as T;
  }
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Rec).map(([k, x]) => [k, keepLocation(x, location)])) as T;
  return v;
}

export async function officeCsReport(lock: OfficeLock | null, q: Q) {
  if (!lock) return csReport(q);
  const location = locationOf(lock);
  const data = keepLocation(await csReport({ ...q, location }), location) as Rec;
  // The filter's own lists: the office's teams, and the people in them.
  const filters = rec(data.filters);
  const teams = rows(filters.teams);
  const mine = new Set(teams.map((t) => String(t.id ?? "")));
  return { ...data, filters: { ...filters, teams, people: rows(filters.people).filter((p) => mine.has(String(p.team_id ?? ""))) }, office: lock.office };
}

export async function officeCsWorkflow(lock: OfficeLock | null, q: Q) {
  if (!lock) return csStudentWorkflow(q);
  const location = locationOf(lock);
  return { ...(keepLocation(await csStudentWorkflow({ ...q, location }), location) as Rec), office: lock.office };
}

export async function officeCsWorkflowStudents(lock: OfficeLock | null, q: Q) {
  if (!lock) return csStudentWorkflowStudents(q);
  const location = locationOf(lock);
  return { ...(keepLocation(await csStudentWorkflowStudents({ ...q, location }), location) as Rec), office: lock.office };
}

/** The LMS says back which academy it answered for: anything but the office's is refused. */
function oneAcademy(data: Rec, academy: string): Rec {
  if (String(data.academy ?? "") !== academy) throw refused("The LMS answered for another academy — nothing is shown", 409);
  return { ...data, ...(Array.isArray(data.academies) ? { academies: rows(data.academies).filter((a) => a.slug === academy) } : {}) };
}

export async function officeStudentReport(lock: OfficeLock | null, q: Q) {
  if (!lock) return studentReport(q);
  const academy = academyOf(lock);
  return { ...oneAcademy(await studentReport({ ...q, academy }), academy), office: lock.office };
}

export async function officeCourseProgress(lock: OfficeLock | null, q: Q) {
  if (!lock) return courseProgress(q);
  const academy = academyOf(lock);
  return { ...oneAcademy(await courseProgress({ ...q, academy }), academy), office: lock.office };
}

/* ── The Mentors report (step 3, 2026-12-16) ─────────────────────────────── */

/** A browser never says which office: only the lock does. */
const noLocation = (q: Q): Q => { const { location: _asked, ...rest } = q; return rest; };
const NOT_CUT = "CS Portal answered for every office — its server needs updating; nothing is shown";

/**
 * One of the Mentors report's answers from CS Portal (the report, what is behind a number, a mentor's reviews): kept
 * to an office, its location is put on the question and the answer must say that location back — an older CS Portal
 * does not know the question and would answer for everybody, so its answer is refused whole.
 */
export async function officeMentors(lock: OfficeLock | null, run: (q: Q) => Promise<Rec>, q: Q) {
  if (!lock) return run(noLocation(q));
  const location = locationOf(lock);
  const data = rec(await run({ ...q, location }));
  if (data.location !== location) throw refused(NOT_CUT, 409);
  return { ...data, office: lock.office };
}

/**
 * The meetings report, which Root builds itself from the LMS, CS Portal and the CRMs: kept to an office, only the
 * meetings (and the closes beside them) whose mentor is one of the office's — CS Portal says who they are.
 */
export async function officeMeetingsReport(lock: OfficeLock | null, q: Q) {
  if (!lock) return meetingsReport(q);
  const location = locationOf(lock);
  const today = new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 10);
  const list = rec(await mentorReport({ from: today, to: today, location }));
  if (list.location !== location) throw refused(NOT_CUT, 409);
  const mine = new Set(rows(list.mentors).map((m) => String(m.email ?? "").trim().toLowerCase()).filter(Boolean));
  const held = (m: { mentor: { email: string } }) => mine.has(String(m.mentor?.email ?? "").trim().toLowerCase());
  const data = await meetingsReport(q);
  return { ...data, meetings: data.meetings.filter(held), otherCloses: data.otherCloses.filter(held), office: lock.office };
}

/* ── The Report Org: finance's deep reports ──────────────────────────────── */

/**
 * One of the Report Org's reports (2026-12-16). Each is finance's answer for one organization, and finance says
 * which: kept to an office, the office's organization is put in front of whatever was asked for, and an answer for
 * any other is refused whole — whichever report it is, and whichever is added later.
 */
export async function officeReportOrg(lock: OfficeLock | null, run: (q: Q) => Promise<unknown>, q: Q) {
  if (!lock) return run(q);
  const org = orgOf(lock.financeOrg, "finance");
  const data = rec(await run({ ...q, org }));
  if (String(rec(data.org).id ?? "").toLowerCase() !== org) throw refused("Finance answered for another organization — nothing is shown", 409);
  return { ...data, office: lock.office };
}

/** The Report Org's organizations to pick from: every one of finance's — kept to an office, its own and no other. */
export async function officeReportOrgOrganizations(lock: OfficeLock | null) {
  if (!lock) return financeOrganizations();
  const org = orgOf(lock.financeOrg, "finance");
  const data = await financeOrganizations();
  const organizations = rows(data.organizations).filter((o) => String(o.id ?? "").toLowerCase() === org);
  if (!organizations.length) throw refused("Finance does not list this office's organization — nothing is shown", 409);
  return { ...data, organizations, office: lock.office };
}

/* ── Pending ─────────────────────────────────────────────────────────────── */

/** Finance's approvals waiting and late entries, one organization's: its rows, and the counts made again from them. */
export async function officeFinanceWatch(lock: OfficeLock | null) {
  const data = (await financeWatch()) as Rec;
  if (!lock) return data;
  const org = orgOf(lock.financeOrg, "finance");
  const organizations = rows(data.organizations).filter((o) => String(o.id ?? "").toLowerCase() === org);
  if (!organizations.length) throw refused("Finance does not list this office's organization — nothing is shown", 409);
  const name = String(organizations[0]!.name ?? "");
  const mine = (list: unknown) => rows(list).filter((r) => String(r.orgId ?? "").toLowerCase() === org);
  const approvals = rec(data.approvals), backdated = rec(data.backdated);
  const waiting = mine(approvals.rows), entries = mine(backdated.rows);

  const byType = new Map<string, { type: string; label: string; total: number; delayed: number }>();
  for (const a of waiting) {
    const k = byType.get(String(a.type)) ?? { type: String(a.type), label: String(a.kind ?? a.type), total: 0, delayed: 0 };
    k.total++;
    if (a.delayed === true) k.delayed++;
    byType.set(k.type, k);
  }
  // The label of an entry's kind is finance's own, so it is taken from finance's list rather than written again here.
  const labels = new Map(rows(backdated.byKind).map((k) => [String(k.kind), String(k.label ?? k.kind)]));
  const byKind = new Map<string, { kind: string; label: string; total: number; typed: number }>();
  for (const e of entries) {
    const k = byKind.get(String(e.kind)) ?? { kind: String(e.kind), label: labels.get(String(e.kind)) ?? String(e.kind), total: 0, typed: 0 };
    k.total++;
    if (e.origin === "typed") k.typed++;
    byKind.set(k.kind, k);
  }
  return {
    generatedAt: data.generatedAt, rules: data.rules, appUrl: data.appUrl,
    organizations,
    approvals: {
      total: waiting.length,
      delayed: waiting.filter((a) => a.delayed === true).length,
      byKind: [...byType.values()].sort((a, b) => b.total - a.total),
      // "<organization> — <what could not be read>", as finance writes it.
      unavailable: (Array.isArray(approvals.unavailable) ? approvals.unavailable : []).filter((u) => typeof u === "string" && u.startsWith(`${name} — `)),
      rows: waiting,
    },
    backdated: {
      total: entries.length,
      typed: entries.filter((e) => e.origin === "typed").length,
      lateWaiting: entries.filter((e) => rec(e.late).state === "pending").length,
      byKind: [...byKind.values()].sort((a, b) => b.total - a.total),
      rows: entries,
    },
    office: lock.office,
  };
}

/** What waits on the CSs of one location: its people and lists, and the totals CS Portal keeps for that location. */
/**
 * Pending → HRMS (step 3, 2026-12-16): kept to an office, the HRMS is asked for the office's organization and must
 * name it in the answer — an older HRMS answers for every organization and names none, and is refused whole.
 */
export async function officeHrmsWatch(lock: OfficeLock | null) {
  if (!lock) return hrmsWatch();
  const org = orgOf(lock.hrmsOrg, "HRMS");
  const data = rec(await hrmsWatch(org));
  if (String(rec(data.org).id ?? "").toLowerCase() !== org) throw refused("The HRMS answered for every organization — its server needs updating; nothing is shown", 409);
  return { ...data, office: lock.office };
}

/** Pending → Enrolments (step 3): kept to an office, the office's own sales CRM and no other. */
export async function officeEnrolments(lock: OfficeLock | null) {
  if (!lock) return enrolmentFlow();
  const [code, ...more] = lock.rule.salesCodes;
  if (!code || more.length) throw refused("Enrolments are not part of your office");
  const data = await enrolmentFlow(code);
  return { ...data, portals: data.portals.filter((p) => p.code === code), office: lock.office };
}

export async function officeCsPending(lock: OfficeLock | null) {
  const data = (await csPending()) as Rec;
  if (!lock) return data;
  const location = locationOf(lock);
  const totals = rec(data.totalsByLocation)[location];
  if (!totals || typeof totals !== "object") throw refused("CS Portal did not split what is waiting by location — nothing is shown", 409);
  const items = rec(data.items);
  return {
    today: data.today, generatedAt: data.generatedAt, studentLink: data.studentLink, tickets: data.tickets,
    totals,
    totalsByLocation: { [location]: totals },
    people: rows(data.people).filter((p) => p.location === location),
    // Students with no CS are counted with Dubai, there and here.
    noCs: location === "dubai" ? data.noCs ?? null : null,
    items: Object.fromEntries(Object.entries(items).map(([k, list]) => [k, rows(list).filter((r) => r.location === location)])),
    office: lock.office,
  };
}

/* ── Salespeople ─────────────────────────────────────────────────────────── */

/** A sales CRM somebody kept to an office may ask about: the office's own, or refused. */
export function officeSalesCode(lock: OfficeLock | null, code: string): string {
  if (lock && !lock.rule.salesCodes.includes(code)) throw refused("This sales CRM is not part of your office");
  return code;
}

export const officeSalespeople = (lock: OfficeLock | null, period: Period) =>
  listSalespeople(period, lock ? lock.rule.salesCodes : undefined);

/** Whether an email is somebody's in one of the office's own sales CRMs — whose booked meetings may be asked for. */
export async function officeHasSalesperson(lock: OfficeLock, email: string): Promise<boolean> {
  const e = String(email ?? "").trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(e)) return false;
  const exact = new RegExp(`^${e.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
  const { sources } = await getSources();
  for (const src of sources) {
    if (!lock.rule.salesCodes.includes(src.org.code)) continue;
    if (await src.conn.collection("users").findOne({ email: exact }, { projection: { _id: 1 }, maxTimeMS: 8000 })) return true;
  }
  return false;
}

/* ── Users → a person's page: which organization is the office's ─────────── */

type OrgChoice = { id: string; name: string; currency: string };
const choices = (list: unknown): OrgChoice[] =>
  rows(list).filter((o) => ORG_ID.test(String(o.id ?? ""))).map((o) => ({ id: String(o.id), name: String(o.name ?? ""), currency: String(o.currency ?? "") }));
const said = (error: unknown) => (error instanceof Error ? error.message : "Could not be read");

/**
 * Finance's and the HRMS's organizations, to pick an office's from. Each is asked on its own and one that cannot be
 * read says why — the other is still offered.
 */
export async function officeOrganizationChoices() {
  const day = new Date().toISOString();
  const [finance, hrms] = await Promise.all([
    financeOrganizations().then((d) => ({ organizations: choices(d.organizations), error: "" }))
      // A finance server from before the Report Org has no list of its own: its report names them too.
      .catch(() => financeReport({ from: day, to: day }).then((d) => ({ organizations: choices((d as Rec).organizations), error: "" })))
      .catch((error) => ({ organizations: [] as OrgChoice[], error: said(error) })),
    // The HRMS has no list of its own: its report names them, so a report of no days is asked for.
    hrmsReport({ from: day, to: day }).then((d) => ({ organizations: choices((d as Rec).organizations), error: "" }))
      .catch((error) => ({ organizations: [] as OrgChoice[], error: said(error) })),
  ]);
  return { finance, hrms };
}
