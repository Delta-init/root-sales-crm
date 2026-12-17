/**
 * Checks the DPMS foundation (Task 001, phases 2–3): the data model's rules and
 * the HRMS sync.
 *
 * HRMS is a stand-in inside this file, serving the four directory calls the
 * sync makes, with paging and `updatedSince`, and able to fail on demand. The
 * people are invented. Run by dpms-check.sh: scratch database on 127.0.0.1
 * only, and HRMS_API_URL must be the stand-in.
 */
import { createServer } from "node:http";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(e2e|scratch)/.test(uri)) {
  console.error("Refusing to run: MONGODB_URI must be a scratch database on 127.0.0.1. Run ./scripts/dpms-check.sh.");
  process.exit(1);
}
const STANDIN_PORT = Number(process.env.E2E_STANDIN_PORT);
if (!STANDIN_PORT || process.env.HRMS_API_URL !== `http://127.0.0.1:${STANDIN_PORT}`) {
  console.error("Refusing to run: HRMS_API_URL must be the stand-in. Run ./scripts/dpms-check.sh.");
  process.exit(1);
}

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
function step(n: string) { console.log(`\n\x1b[1m${n}\x1b[0m`); }
const eq = (label: string, got: unknown, want: unknown) => check(label, got === want, `got ${String(got)}, wanted ${String(want)}`);

/* ── The stand-in HRMS ─────────────────────────────────────────────────────── */

const OLD = "2026-01-01T00:00:00.000Z";
const nowIso = () => new Date().toISOString();

interface Emp {
  id: string; organizationId: string; employeeCode: string; name: string; email: string;
  departmentId: string | null; designation: string; status: string; joiningDate: string | null;
  reportingToId: string | null; updatedAt: string;
}
interface Hist {
  id: string; organizationId: string; employeeId: string; kind: string; value: string;
  departmentId: string | null; managerId: string | null; from: string; to: string | null; updatedAt: string;
}
const emp = (id: string, org: string, name: string, dept: string | null, designation: string, extra: Partial<Emp> = {}): Emp => ({
  id, organizationId: org, employeeCode: id.toUpperCase(), name, email: name ? `${id}@e2e-test.com` : "",
  departmentId: dept, designation, status: "active", joiningDate: "2024-03-01T00:00:00.000Z", reportingToId: null, updatedAt: OLD, ...extra,
});
const hist = (id: string, employeeId: string, kind: string, value: string, from: string, to: string | null, extra: Partial<Hist> = {}): Hist => ({
  id, organizationId: "orgA", employeeId, kind, value, departmentId: null, managerId: null,
  from: `${from}T00:00:00.000Z`, to: to ? `${to}T00:00:00.000Z` : null, updatedAt: OLD, ...extra,
});

const hrms = {
  orgs: [
    { id: "orgA", name: "Alpha Academy", code: "ALPHA", currency: "AED", timeZone: "Asia/Dubai", status: "active" },
    { id: "orgB", name: "Beta Bangalore", code: "BETA", currency: "INR", timeZone: "Asia/Kolkata", status: "active" },
  ],
  depts: [
    { id: "dSales", organizationId: "orgA", name: "Sales", code: "SAL", status: "active" },
    { id: "dMkt", organizationId: "orgA", name: "Marketing", code: "MKT", status: "active" },
    { id: "dIT", organizationId: "orgA", name: "IT", code: "IT", status: "active" },
    // Listed under Alpha but says it belongs elsewhere: must be set aside, not taken.
    { id: "dBad", organizationId: "orgZ", name: "Stray", code: "STR", status: "active" },
    { id: "dOps", organizationId: "orgB", name: "Operations", code: "OPS", status: "active" },
  ],
  emps: [
    emp("e1", "orgA", "Asha Example", "dMkt", "Senior Executive", { reportingToId: "e2" }),
    // Reports to somebody in the other company.
    emp("e2", "orgA", "Kiran Example", "dSales", "Sales Manager", { reportingToId: "e9" }),
    emp("e3", "orgA", "Neha Example", "dIT", "Developer"),
    emp("e4", "orgA", "Omar Example", "dSales", "BDE", { status: "resigned" }),
    emp("eBad", "orgA", "", "dSales", "BDE"),
    emp("e9", "orgB", "Ravi Example", "dOps", "Director"),
    emp("e10", "orgB", "Sana Example", "dOps", "Executive", { reportingToId: "e9" }),
  ] as Emp[],
  hist: [
    hist("h1", "e1", "department", "Sales", "2024-03-01", "2025-06-15", { departmentId: "dSales" }),
    hist("h2", "e1", "department", "Marketing", "2025-06-15", null, { departmentId: "dMkt" }),
    hist("h3", "e1", "designation", "Executive", "2024-03-01", "2025-01-01"),
    hist("h4", "e1", "designation", "Senior Executive", "2025-01-01", null),
    hist("h5", "e1", "team", "Team North", "2025-06-15", null),
    hist("h6", "e1", "manager", "Kiran Example", "2024-03-01", null, { managerId: "e2" }),
    hist("hCo", "e1", "company", "Alpha Academy", "2024-03-01", null),
    hist("hBadDates", "e3", "designation", "Developer", "2025-05-01", "2025-04-01"),
    hist("hGhost", "eGhost", "designation", "Nobody", "2025-01-01", null),
  ] as Hist[],
};
const failing = new Set<string>();
/** Every HTTP method DPMS used against HRMS, over the whole run: the read-only check. */
const methodsSeen = new Set<string>();
const calls: { path: string; org: string; updatedSince: string | null; limit: number }[] = [];

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const path = url.pathname.replace("/api/v1/integrations/directory/", "");
  const org = url.searchParams.get("organizationId") ?? "";
  const since = url.searchParams.get("updatedSince");
  calls.push({ path, org, updatedSince: since, limit: Number(url.searchParams.get("limit")) || 0 });
  methodsSeen.add(req.method ?? "?");
  const send = (status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  // Signed like the real one; the stand-in only checks the headers are there.
  if (req.method !== "GET") return send(405, { success: false, message: "The stand-in HRMS only answers reads" });
  if (!req.headers["x-delta-signature"] || !req.headers["x-delta-nonce"]) return send(401, { success: false });
  if (failing.has(path) || failing.has(`${path}:${org}`)) return send(500, { success: false });

  const paged = <T extends { updatedAt: string }>(all: T[]) => {
    const rows = since ? all.filter((r) => r.updatedAt >= since) : all;
    const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
    // Capped at 3 a page whatever was asked, so the client's paging is exercised.
    const limit = Math.min(3, Math.max(1, Number(url.searchParams.get("limit")) || 200));
    send(200, { success: true, data: rows.slice((page - 1) * limit, page * limit), pagination: { total: rows.length, page, limit } });
  };
  if (path === "organizations") return send(200, { success: true, data: hrms.orgs });
  // Like the real one, this answers whatever is listed for the organization asked — including the stray.
  if (path === "departments") return send(200, { success: true, data: hrms.depts.filter((d) => d.organizationId === org || (org === "orgA" && d.id === "dBad")) });
  if (path === "employees") return paged(hrms.emps.filter((e) => e.organizationId === org));
  if (path === "employment-history") return paged(hrms.hist.filter((h) => h.organizationId === org));
  send(404, { success: false });
});
await new Promise<void>((r) => server.listen(STANDIN_PORT, "127.0.0.1", r));

/* ── The system under test ─────────────────────────────────────────────────── */

await mongoose.connect(uri);
await mongoose.connection.dropDatabase();

const M = await import("../models/dpms/index.js");
const { runSync, ensureGroup, nextDailySlot } = await import("../services/dpms/syncService.js");
const { buildTimeline, overlapping } = await import("../services/dpms/timeline.js");
const { settingsProblems, DEFAULT_GRADE_BANDS, DEFAULT_SETTINGS, gradeFor } = await import("../services/dpms/settingsRules.js");
for (const m of M.DPMS_MODELS) await (m as unknown as mongoose.Model<unknown>).syncIndexes();

const T = "e2e";
const snapshot = async () => ({
  units: await M.DpmsOrgUnit.countDocuments({}),
  links: await M.DpmsOrgLink.countDocuments({}),
  employees: await M.DpmsEmployee.countDocuments({}),
  raw: await M.DpmsHistoryRaw.countDocuments({}),
  assignments: await M.DpmsAssignment.countDocuments({}),
  superseded: await M.DpmsAssignment.countDocuments({ supersededAt: { $ne: null } }),
  designations: await M.DpmsDesignation.countDocuments({}),
  subjects: await M.DpmsSubject.countDocuments({}),
});
const person = (sourceId: string) => M.DpmsEmployee.findOne({ tenant: T, sourceId }).lean();
const unit = (sourceId: string) => M.DpmsOrgUnit.findOne({ tenant: T, sourceId }).lean();
const active = async (sourceId: string) => {
  const p = await person(sourceId);
  return M.DpmsAssignment.find({ employee: p!._id, supersededAt: null }).sort({ validFrom: 1 }).lean();
};
/** The assignment in force on a day, the way a report "as of" that day would read it. */
const asOf = async (sourceId: string, day: string | Date) => {
  const t = typeof day === "string" ? new Date(`${day}T00:00:00.000Z`) : day;
  return (await active(sourceId)).find((a) => a.validFrom <= t && (a.validTo === null || a.validTo > t)) ?? null;
};
const nameOf = async (id: unknown) => (id ? (await M.DpmsOrgUnit.findById(id).lean())?.name ?? null : null);
const desigOf = async (id: unknown) => (id ? (await M.DpmsDesignation.findById(id).lean())?.name ?? null : null);
const openItems = (filter: Record<string, unknown> = {}) => M.DpmsSyncItem.find({ status: "open", ...filter }).lean();
const pause = (ms = 15) => new Promise((r) => setTimeout(r, ms));

/* ── 1. First import ───────────────────────────────────────────────────────── */

step("1. First import");
const run1 = await runSync({ mode: "incremental", trigger: "manual" });
eq("the first run reads everything, whatever was asked", run1.mode, "full");
check("it finishes", run1.status === "succeeded", `${run1.status}: ${run1.message} ${JSON.stringify(run1.failedScopes)}`);
eq("one Group", await M.DpmsOrgUnit.countDocuments({ type: "GROUP" }), 1);
eq("the Group takes its name from the setting", (await M.DpmsOrgUnit.findOne({ type: "GROUP" }).lean())?.name, "E2E Group");
eq("two companies", await M.DpmsOrgUnit.countDocuments({ type: "COMPANY" }), 2);
eq("four departments (the stray one left out)", await M.DpmsOrgUnit.countDocuments({ type: "DEPARTMENT" }), 4);
eq("a company keeps HRMS's currency", (await unit("orgB"))?.currency, "INR");
eq("six people (the nameless one left out)", await M.DpmsEmployee.countDocuments({}), 6);
eq("the pages were followed to the end (5 Alpha rows at 3 a page)", calls.filter((c) => c.path === "employees" && c.org === "orgA").length, 2);

const aside1 = await openItems({ kind: "quarantine" });
eq("four rows set aside", aside1.length, 4);
eq("the run says so", run1.counts.quarantined, 4);
check("the stray department: belongs elsewhere", aside1.some((i) => i.sourceId === "dBad" && i.errorCode === "INVALID_ROW" && /different organization/.test(i.message)));
check("the nameless employee", aside1.some((i) => i.sourceId === "eBad" && i.entity === "employee"));
check("history that ends before it starts", aside1.some((i) => i.sourceId === "hBadDates" && i.errorCode === "INVALID_DATES"));
check("history for somebody unknown", aside1.some((i) => i.sourceId === "hGhost" && i.errorCode === "EMPLOYEE_NOT_FOUND"));

const rec1 = run1.reconciliation;
const recOf = (r: typeof rec1, company: string, entity: string) => r.find((x) => x.company === company && x.entity === entity);
check("reconciliation shows Alpha one person short", recOf(rec1, "Alpha Academy", "employees")?.source === 5 && recOf(rec1, "Alpha Academy", "employees")?.local === 4 && recOf(rec1, "Alpha Academy", "employees")?.ok === false);
check("and one department short", recOf(rec1, "Alpha Academy", "departments")?.source === 4 && recOf(rec1, "Alpha Academy", "departments")?.local === 3);
check("Beta reconciles", recOf(rec1, "Beta Bangalore", "employees")?.ok === true && recOf(rec1, "Beta Bangalore", "departments")?.ok === true);

step("   Dated history");
const a1 = await active("e1");
eq("Asha has three periods", a1.length, 3);
check("none overlap", !overlapping(a1));
eq("in December 2024 she was in Sales", await nameOf((await asOf("e1", "2024-12-01"))?.department), "Sales");
eq("as an Executive", await desigOf((await asOf("e1", "2024-12-01"))?.designation), "Executive");
eq("in March 2025 still Sales, now Senior Executive", `${await nameOf((await asOf("e1", "2025-03-01"))?.department)} / ${await desigOf((await asOf("e1", "2025-03-01"))?.designation)}`, "Sales / Senior Executive");
const nowA1 = await asOf("e1", new Date());
eq("today she is in Marketing", await nameOf(nowA1?.department), "Marketing");
eq("in Team North", await nameOf(nowA1?.team), "Team North");
eq("the team was made as a unit under Marketing", (await M.DpmsOrgLink.findOne({ child: nowA1?.team, isOpen: true }).lean())?.parent?.toString(), (await unit("dMkt"))?._id.toString());
eq("reporting to Kiran", String(nowA1?.manager), String((await person("e2"))?._id));
eq("nothing before her first HRMS row", await asOf("e1", "2024-01-01"), null);
eq("her record starts at her first HRMS row", (await person("e1"))?.coverageFrom?.toISOString(), "2024-03-01T00:00:00.000Z");

const a3 = await active("e3");
eq("Neha, with no usable history, has one period", a3.length, 1);
eq("starting when DPMS first saw her, not at her joining date", a3[0]?.validFrom.toISOString(), run1.startedAt.toISOString());
eq("so nothing is claimed for last year", await asOf("e3", "2025-06-01"), null);
eq("a manager in another company resolves", String((await asOf("e2", new Date()))?.manager), String((await person("e9"))?._id));
eq("no manager was left unresolved", (await openItems({ errorCode: "MANAGER_NOT_FOUND" })).length, 0);

step("   Subjects");
const levels = async (level: string) => M.DpmsSubject.countDocuments({ level });
eq("GROUP", await levels("GROUP"), 1);
eq("COMPANY", await levels("COMPANY"), 2);
eq("DEPARTMENT", await levels("DEPARTMENT"), 4);
eq("TEAM", await levels("TEAM"), 1);
eq("EMPLOYEE", await levels("EMPLOYEE"), 6);
eq("somebody who resigned is an inactive subject", (await M.DpmsSubject.findOne({ ref: (await person("e4"))!._id }).lean())?.status, "inactive");
eq("and is still on record as resigned", (await person("e4"))?.employmentStatus, "resigned");

/* ── 2. Again ──────────────────────────────────────────────────────────────── */

step("2. The same import again");
const before2 = await snapshot();
await pause();
const run2 = await runSync({ mode: "full", trigger: "manual" });
const after2 = await snapshot();
eq("it finishes", run2.status, "succeeded");
eq("nothing new anywhere", JSON.stringify(after2), JSON.stringify(before2));
eq("nothing created", run2.counts.created, 0);
eq("nothing changed", run2.counts.updated, 0);
eq("the same four rows are still aside, not eight", (await openItems({ kind: "quarantine" })).length, 4);
eq("each tried a second time", (await openItems({ sourceId: "eBad" }))[0]?.retryCount, 1);

/* ── 3. The source is fixed ────────────────────────────────────────────────── */

step("3. HRMS fixes its rows");
hrms.emps.find((e) => e.id === "eBad")!.name = "Bela Example";
hrms.emps.find((e) => e.id === "eBad")!.updatedAt = nowIso();
hrms.depts.find((d) => d.id === "dBad")!.organizationId = "orgA";
hrms.hist = hrms.hist.filter((h) => h.id !== "hBadDates" && h.id !== "hGhost");
await pause();
calls.length = 0;
const run3 = await runSync({ mode: "incremental", trigger: "manual" });
check("with rows waiting, an incremental run reads people in full", calls.some((c) => c.path === "employees" && c.org === "orgA" && !c.updatedSince));
eq("the employee and the department are taken", (await openItems({ sourceId: { $in: ["eBad", "dBad"] } })).length, 0);
eq("seven people, five departments", `${await M.DpmsEmployee.countDocuments({})}, ${await M.DpmsOrgUnit.countDocuments({ type: "DEPARTMENT" })}`, "7, 5");
check("everything reconciles", run3.reconciliation.length === 4 && run3.reconciliation.every((r) => r.ok), JSON.stringify(run3.reconciliation));
eq("rows HRMS withdrew stop waiting to be retried", (await openItems({ sourceId: { $in: ["hBadDates", "hGhost"] } })).length, 0);
eq("nothing is left set aside", (await openItems({ kind: "quarantine" })).length, 0);

/* ── 4. Incremental ────────────────────────────────────────────────────────── */

step("4. A new department and a new employee");
hrms.depts.push({ id: "dProc", organizationId: "orgA", name: "Procurement", code: "PRC", status: "active" });
hrms.emps.push(emp("e5", "orgA", "Rohan Example", "dProc", "Buyer", { updatedAt: nowIso() }));
await pause();
calls.length = 0;
const before4 = await snapshot();
const run4 = await runSync({ mode: "incremental", trigger: "manual" });
eq("it runs incrementally", run4.mode, "incremental");
// limit=1 is the head-count call, which reads no rows.
const reads4 = calls.filter((c) => (c.path === "employees" || c.path === "employment-history") && c.limit !== 1);
check("asking HRMS only for what changed", reads4.length === 4 && reads4.every((c) => !!c.updatedSince), JSON.stringify(reads4));
check("the new employee is there", !!(await person("e5")));
eq("in the new department", await nameOf((await asOf("e5", new Date()))?.department), "Procurement");
check("both are assessable", !!(await M.DpmsSubject.exists({ ref: (await person("e5"))!._id })) && !!(await M.DpmsSubject.exists({ ref: (await unit("dProc"))!._id })));
eq("exactly one person added", (await snapshot()).employees, before4.employees + 1);
check("reconciles, counting HRMS's total without reading it all", run4.reconciliation.every((r) => r.ok), JSON.stringify(run4.reconciliation));

/* ── 5. Transfer and promotion ─────────────────────────────────────────────── */

step("5. A transfer HRMS wrote no history for, and a promotion it did");
const beforeTransfer = new Date();
await pause();
const e3 = hrms.emps.find((e) => e.id === "e3")!;
e3.departmentId = "dSales"; e3.updatedAt = nowIso();
const h4 = hrms.hist.find((h) => h.id === "h4")!;
h4.to = "2026-06-01T00:00:00.000Z"; h4.updatedAt = nowIso();
hrms.hist.push(hist("h8", "e1", "designation", "Team Lead", "2026-06-01", null, { updatedAt: nowIso() }));
const e1 = hrms.emps.find((e) => e.id === "e1")!;
e1.designation = "Team Lead"; e1.updatedAt = nowIso();
const run5 = await runSync({ mode: "incremental", trigger: "manual" });
const n3 = await active("e3");
eq("Neha now has two periods", n3.length, 2);
eq("the old one is closed when the move was seen", n3[0]?.validTo?.toISOString(), run5.startedAt.toISOString());
eq("before the move she was in IT", await nameOf((await asOf("e3", beforeTransfer))?.department), "IT");
eq("now she is in Sales", await nameOf((await asOf("e3", new Date()))?.department), "Sales");
eq("her earlier period was kept, not replaced", await M.DpmsAssignment.countDocuments({ employee: (await person("e3"))!._id, supersededAt: { $ne: null } }), 0);
const p1 = await active("e1");
eq("Asha has four periods", p1.length, 4);
check("none overlap", !overlapping(p1));
eq("in January 2026 she was still Senior Executive", await desigOf((await asOf("e1", "2026-01-01"))?.designation), "Senior Executive");
eq("today she is Team Lead", await desigOf((await asOf("e1", new Date()))?.designation), "Team Lead");
eq("still in Marketing and Team North", `${await nameOf((await asOf("e1", new Date()))?.department)} / ${await nameOf((await asOf("e1", new Date()))?.team)}`, "Marketing / Team North");
check("the correction to the old row is audited with before and after", !!(await M.DpmsAudit.exists({ action: "history.corrected", entityId: "h4" })));

/* ── 6. Missing in HRMS ────────────────────────────────────────────────────── */

step("6. Records HRMS stops returning");
const before6 = await snapshot();
hrms.depts = hrms.depts.filter((d) => d.id !== "dIT");
const e4 = hrms.emps.find((e) => e.id === "e4")!;
hrms.emps = hrms.emps.filter((e) => e.id !== "e4");
await pause();
const inc6 = await runSync({ mode: "incremental", trigger: "manual" });
eq("an incremental run can't tell somebody is gone, and doesn't guess", (await person("e4"))?.missingSince ?? null, null);
check("but its reconciliation shows HRMS one short", recOf(inc6.reconciliation, "Alpha Academy", "employees")?.ok === false);
await pause();
const run6 = await runSync({ mode: "full", trigger: "manual" });
check("a full run flags the department", (await unit("dIT"))?.missingSince instanceof Date);
eq("and leaves it active", (await unit("dIT"))?.status, "active");
check("flags the person", (await person("e4"))?.missingSince instanceof Date);
eq("and leaves their status as it was", (await person("e4"))?.employmentStatus, "resigned");
eq("nothing was deleted", JSON.stringify({ ...(await snapshot()) }), JSON.stringify(before6));
eq("both are listed for review", (await openItems({ errorCode: "NOT_SEEN_IN_SOURCE", kind: "review" })).length, 2);
eq("the run counts two missing", run6.counts.missing, 2);
check("and is audited", !!(await M.DpmsAudit.exists({ action: "record.missing_in_source" })));
hrms.emps.push({ ...e4, updatedAt: nowIso() });
await pause();
await runSync({ mode: "full", trigger: "manual" });
eq("when the person comes back the flag clears", (await person("e4"))?.missingSince ?? null, null);
eq("and so does the review note", (await openItems({ sourceId: "e4" })).length, 0);

/* ── 7. Failure and recovery ───────────────────────────────────────────────── */

step("7. HRMS fails for one company");
const cpBefore = await M.DpmsSyncCheckpoint.findOne({ scope: "orgB", entity: "employees" }).lean();
const cpABefore = await M.DpmsSyncCheckpoint.findOne({ scope: "orgA", entity: "employees" }).lean();
failing.add("employees:orgB");
hrms.emps.push(emp("e11", "orgB", "Tara Example", "dOps", "Analyst", { updatedAt: nowIso() }));
hrms.emps.push(emp("e6", "orgA", "Uma Example", "dSales", "BDE", { updatedAt: nowIso() }));
await pause();
calls.length = 0;
const run7 = await runSync({ mode: "incremental", trigger: "manual" });
eq("the run is partial, not a success", run7.status, "partial");
check("it names the company", run7.failedScopes.length === 1 && run7.failedScopes[0].company === "Beta Bangalore");
eq("it tried three times before giving up", calls.filter((c) => c.path === "employees" && c.org === "orgB").length, 3);
check("the other company carried on", !!(await person("e6")));
check("Alpha's checkpoint moved", (await M.DpmsSyncCheckpoint.findOne({ scope: "orgA", entity: "employees" }).lean())!.cursor > cpABefore!.cursor);
eq("Beta's checkpoint did not", (await M.DpmsSyncCheckpoint.findOne({ scope: "orgB", entity: "employees" }).lean())!.cursor.toISOString(), cpBefore!.cursor.toISOString());
eq("Beta's new employee isn't in yet", await person("e11"), null);
failing.clear();
await pause();
const run7b = await runSync({ mode: "incremental", trigger: "manual" });
eq("once HRMS answers, the run succeeds", run7b.status, "succeeded");
eq("and the employee the failed run missed arrives, once", await M.DpmsEmployee.countDocuments({ sourceId: "e11" }), 1);
eq("with one assignment", (await active("e11")).length, 1);
failing.add("organizations");
await pause();
const run7c = await runSync({ mode: "full", trigger: "manual" });
eq("with HRMS down altogether the run fails", run7c.status, "failed");
check("and says why", /HRMS/.test(run7c.message));
failing.clear();
const good = await M.DpmsSyncRun.findOne({ status: "succeeded" }).sort({ finishedAt: -1 }).lean();
eq("the last good run is still the one before", String(good?._id), String(run7b._id));

/* ── 8. One at a time ──────────────────────────────────────────────────────── */

step("8. One run at a time");
const base = { tenant: T, source: "hrms", mode: "full", trigger: "manual", counts: {}, correlationId: "check" };
const held = await M.DpmsSyncRun.create({ ...base, status: "running", startedAt: new Date(), heartbeatAt: new Date() });
let refused: { statusCode?: number } | null = null;
await runSync({ mode: "full", trigger: "manual" }).catch((e) => { refused = e; });
eq("a second run is refused while one is going", (refused as { statusCode?: number } | null)?.statusCode, 409);
await M.DpmsSyncRun.updateOne({ _id: held._id }, { $set: { heartbeatAt: new Date(Date.now() - 31 * 60 * 1000) } });
const run8 = await runSync({ mode: "full", trigger: "manual" });
eq("a run that died is closed after half an hour, and the next goes ahead", run8.status, "succeeded");
eq("the dead one is marked failed", (await M.DpmsSyncRun.findById(held._id).lean())?.status, "failed");
const runsBefore = await M.DpmsSyncRun.countDocuments({});
await pause();
const k1 = await runSync({ mode: "full", trigger: "manual", idempotencyKey: "check-key-0001" });
const k2 = await runSync({ mode: "full", trigger: "manual", idempotencyKey: "check-key-0001" });
eq("the same key twice is the same run", String(k2._id), String(k1._id));
eq("so only one was started", await M.DpmsSyncRun.countDocuments({}), runsBefore + 1);

/* ── 9. Structure rules ────────────────────────────────────────────────────── */

step("9. Structure rules");
const sales = await unit("dSales");
const beta = await unit("orgB");
let dup: { code?: number } | null = null;
await M.DpmsOrgLink.create({ tenant: T, parent: beta!._id, child: sales!._id, validFrom: new Date(), validTo: null, isOpen: true, primary: true, recordedAt: new Date() }).catch((e) => { dup = e; });
eq("a unit can't have two current parents", (dup as { code?: number } | null)?.code, 11000);
let dupUnit: { code?: number } | null = null;
await M.DpmsOrgUnit.create({ tenant: T, sourceSystem: "hrms", type: "DEPARTMENT", sourceId: "dSales", name: "Sales again", firstSeenAt: new Date(), lastSeenAt: new Date() }).catch((e) => { dupUnit = e; });
eq("the same HRMS department can't be stored twice", (dupUnit as { code?: number } | null)?.code, 11000);
let dupEmp: { code?: number } | null = null;
await M.DpmsEmployee.create({ tenant: T, sourceSystem: "hrms", sourceId: "e1", company: beta!._id, name: "Asha twice", firstSeenAt: new Date(), lastSeenAt: new Date() }).catch((e) => { dupEmp = e; });
eq("nor the same employee", (dupEmp as { code?: number } | null)?.code, 11000);
// A department HRMS moves to another company: the old link is closed, a new one opened.
hrms.depts.find((d) => d.id === "dProc")!.organizationId = "orgB";
await pause();
await runSync({ mode: "full", trigger: "manual" });
const procLinks = await M.DpmsOrgLink.find({ child: (await unit("dProc"))!._id }).sort({ validFrom: 1 }).lean();
check("a department that moves company keeps its old link, closed", procLinks.length === 2 && procLinks[0].validTo instanceof Date && procLinks[1].isOpen);
eq("and now sits under the other company", String(procLinks[1]?.parent), String(beta!._id));
eq("without ever being flagged missing", (await unit("dProc"))?.missingSince ?? null, null);
const all = await M.DpmsOrgUnit.find({}).lean();
const parents = new Map((await M.DpmsOrgLink.find({ isOpen: true }).lean()).map((l) => [String(l.child), String(l.parent)]));
const reachesGroup = (id: string) => { let c: string | undefined = id; for (let i = 0; c && i < 10; i++) { const u = all.find((x) => String(x._id) === c); if (u?.type === "GROUP") return true; c = parents.get(c); } return false; };
check("every unit leads up to the Group, with no loops", all.every((u) => reachesGroup(String(u._id))));

step("   Timeline");
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const tl = buildTimeline([
  { id: "a", kind: "department", value: "Sales", refId: "1", from: d("2024-01-01"), to: null },
  { id: "b", kind: "department", value: "IT", refId: "2", from: d("2025-01-01"), to: null },
  { id: "c", kind: "designation", value: "Dev", refId: null, from: d("2025-06-01"), to: d("2025-03-01") },
]);
check("two open rows of one kind are reported", tl.problems.some((p) => p.code === "OVERLAPPING_HISTORY" && p.rowId === "b"));
eq("and the later one is used", tl.periods[tl.periods.length - 1]?.department?.value, "IT");
check("a row ending before it starts is reported and left out", tl.problems.some((p) => p.code === "INVALID_DATES" && p.rowId === "c") && tl.periods.every((p) => p.designation === null));
check("the periods never overlap", !overlapping(tl.periods));
check("an overlapping list is recognised", overlapping([{ validFrom: d("2024-01-01"), validTo: null }, { validFrom: d("2025-01-01"), validTo: null }]));
const gap = buildTimeline([
  { id: "a", kind: "department", value: "Sales", refId: "1", from: d("2024-01-01"), to: d("2024-06-01") },
  { id: "b", kind: "department", value: "Sales", refId: "1", from: d("2025-01-01"), to: null },
]);
check("a gap in the history stays a gap", gap.periods.length === 2 && gap.periods[0].validTo?.getTime() === d("2024-06-01").getTime());
const join = buildTimeline([
  { id: "a", kind: "department", value: "Sales", refId: "1", from: d("2024-01-01"), to: d("2024-06-01") },
  { id: "b", kind: "department", value: "Sales", refId: "1", from: d("2024-06-01"), to: null },
]);
eq("identical neighbouring periods are joined", join.periods.length, 1);

/* ── 10. Settings and grades ───────────────────────────────────────────────── */

step("10. Settings and grade bands");
const group = await ensureGroup();
const valid = { ...DEFAULT_SETTINGS, effectiveFrom: d("2027-01-01"), gradeBands: DEFAULT_GRADE_BANDS };
eq("the proposed defaults are valid", settingsProblems(valid).length, 0);
const bad = (over: Record<string, unknown>) => settingsProblems({ ...valid, ...over } as never).map((p) => p.field);
check("grades that don't reach 0 are refused", bad({ gradeBands: [{ grade: "A", lowerBound: 90 }, { grade: "B", lowerBound: 10 }] }).includes("gradeBands"));
check("grades that overlap are refused", bad({ gradeBands: [{ grade: "A", lowerBound: 80 }, { grade: "B", lowerBound: 80 }, { grade: "F", lowerBound: 0 }] }).includes("gradeBands"));
check("a grade used twice is refused", bad({ gradeBands: [{ grade: "A", lowerBound: 80 }, { grade: "A", lowerBound: 0 }] }).includes("gradeBands"));
check("a grade above the maximum is refused", bad({ gradeBands: [{ grade: "A", lowerBound: 120 }, { grade: "F", lowerBound: 0 }] }).includes("gradeBands"));
check("no grades at all is refused", bad({ gradeBands: [] }).includes("gradeBands"));
check("an unknown time zone is refused", bad({ timeZone: "Dubai" }).includes("timeZone"));
check("an unknown currency is refused", bad({ currency: "DHS" }).includes("currency"));
check("five decimal places is refused", bad({ precision: 5 }).includes("precision"));
check("a financial year starting on 13-01 is refused", bad({ fiscalYearStart: "13-01" }).includes("fiscalYearStart"));
check("an end date before the start is refused", bad({ effectiveTo: d("2026-01-01") }).includes("effectiveTo"));
eq("94.99 is an A, 95 an A+, 0 an F", `${gradeFor(94.99, DEFAULT_GRADE_BANDS)} ${gradeFor(95, DEFAULT_GRADE_BANDS)} ${gradeFor(0, DEFAULT_GRADE_BANDS)}`, "A A+ F");

let refusedSave: Error | null = null;
await M.DpmsSettingsVersion.create({ tenant: T, scope: group._id, version: 1, ...valid, gradeBands: [{ grade: "A", lowerBound: 50 }] }).catch((e) => { refusedSave = e; });
check("the database refuses what the rules refuse", refusedSave !== null);
const v1 = await M.DpmsSettingsVersion.create({ tenant: T, scope: group._id, version: 1, ...valid });
v1.maxScore = 100; v1.precision = 1;
await v1.save();
eq("a draft can be edited", (await M.DpmsSettingsVersion.findById(v1._id).lean())?.precision, 1);
v1.status = "published"; v1.publishedAt = new Date(); v1.publishReason = "Check";
await v1.save();
const again = await M.DpmsSettingsVersion.findById(v1._id);
again!.precision = 3;
let locked: { statusCode?: number } | null = null;
await again!.save().catch((e) => { locked = e; });
eq("a published version can't be edited", (locked as { statusCode?: number } | null)?.statusCode, 409);
let viaUpdate: Error | null = null;
await M.DpmsSettingsVersion.updateOne({ _id: v1._id }, { $set: { precision: 3 } }).catch((e) => { viaUpdate = e; });
check("not through an update either", viaUpdate !== null);
eq("it still reads as published", (await M.DpmsSettingsVersion.findById(v1._id).lean())?.precision, 1);
const close = await M.DpmsSettingsVersion.findById(v1._id);
close!.status = "superseded"; close!.effectiveTo = d("2028-01-01");
await close!.save();
eq("it can be closed off by a later version", (await M.DpmsSettingsVersion.findById(v1._id).lean())?.status, "superseded");
let dupVersion: { code?: number } | null = null;
await M.DpmsSettingsVersion.create({ tenant: T, scope: group._id, version: 1, ...valid }).catch((e) => { dupVersion = e; });
eq("two versions can't share a number", (dupVersion as { code?: number } | null)?.code, 11000);

/* ── 11. Audit ─────────────────────────────────────────────────────────────── */

step("11. Audit trail");
const audits = await M.DpmsAudit.find({}).lean();
check("runs are recorded start and finish", audits.some((a) => a.action === "sync.started") && audits.some((a) => a.action === "sync.finished"));
const upd = audits.find((a) => a.action === "employee.updated" && a.before && "departmentSourceId" in a.before);
check("a change carries before and after", upd?.before?.departmentSourceId === "dIT" && upd?.after?.departmentSourceId === "dSales");
check("every entry has a time and a run id", audits.every((a) => a.at instanceof Date && typeof a.correlationId === "string"));
check("no email address is in the audit", !JSON.stringify(audits).includes("@"));
let edit: Error | null = null, wipe: Error | null = null, resave: Error | null = null;
await M.DpmsAudit.updateOne({ _id: audits[0]._id }, { $set: { action: "nothing" } }).catch((e) => { edit = e; });
await M.DpmsAudit.deleteMany({}).catch((e) => { wipe = e; });
const doc = await M.DpmsAudit.findOne({});
doc!.action = "nothing";
await doc!.save().catch((e) => { resave = e; });
check("an entry can't be edited", edit !== null && resave !== null);
check("or deleted", wipe !== null);
eq("the trail is intact", await M.DpmsAudit.countDocuments({}), audits.length);

step("12. The daily slot");
eq("01:00 in Dubai waits for 02:00 the same night", nextDailySlot("02:00", new Date("2026-12-17T21:00:00Z"))?.toISOString(), "2026-12-17T22:00:00.000Z");
eq("02:30 waits for tomorrow", nextDailySlot("02:00", new Date("2026-12-17T22:30:00Z"))?.toISOString(), "2026-12-18T22:00:00.000Z");
eq("a time that isn't one is refused", nextDailySlot("25:00"), null);

step("13. What the screens read");
const R = await import("../services/dpms/readService.js");
const ov = await R.overview(new Date());
eq("the overview counts two companies", ov.totals.companies, 2);
eq("and every person once", ov.totals.employees, await M.DpmsEmployee.countDocuments({}));
eq("current staff leaves out who has left", ov.totals.active, ov.totals.employees - (await M.DpmsEmployee.countDocuments({ employmentStatus: { $in: ["resigned", "terminated"] } })));
const alphaNode = ov.companies.find((c) => c.name === "Alpha Academy");
const alphaPeople = (await R.employees(new Date(), { company: alphaNode!.id, status: "all", limit: 200 })).total;
eq("a company's count matches its list of people", alphaNode?.counts.employees, alphaPeople);
const tree = await R.organizations(new Date(), { company: alphaNode!.id });
check("the tree for one company holds only it, the Group and what is under it", tree.items.every((n) => n.type === "GROUP" || n.id === alphaNode!.id || n.parentId !== null) && !tree.items.some((n) => n.name === "Beta Bangalore"));
const salesNode = tree.items.find((n) => n.name === "Sales");
eq("a department counts its people", salesNode?.counts.employees, (await R.employees(new Date(), { department: salesNode!.id, status: "all", limit: 200 })).total);
const past = await R.employees(new Date("2024-12-01T23:59:59Z"), { q: "asha", status: "all" });
eq("as of 1 December 2024, Asha is in Sales", past.items[0]?.department?.name, "Sales");
eq("as an Executive", past.items[0]?.designation, "Executive");
eq("today she is Team Lead in Marketing", (await R.employees(new Date(), { q: "asha" })).items.map((e) => `${e.designation} / ${e.department?.name}`)[0], "Team Lead / Marketing");
const early = await R.organizations(new Date("2024-12-01T23:59:59Z"), {});
check("a day before DPMS recorded the structure says so", !!early.assumedBefore && early.items.some((n) => n.assumed));
const leftOnly = await R.employees(new Date(), { status: "left" });
check("the status filter keeps to people who left", leftOnly.items.length > 0 && leftOnly.items.every((e) => e.left));
const paged = await R.employees(new Date(), { status: "all", limit: 3 });
check("the list pages", paged.items.length === 3 && paged.cursor === "3" && paged.total > 3);
const detail = await R.employee(String((await person("e1"))!._id));
eq("a person's page lists every period", detail.assignments.filter((x) => !x.superseded).length, (await active("e1")).length);
let badDay: { statusCode?: number } | null = null;
try { R.parseAsOf("17/12/2026"); } catch (e) { badDay = e as { statusCode?: number }; }
eq("a date that isn't YYYY-MM-DD is refused", badDay?.statusCode, 400);
const future = R.parseAsOf("2999-01-01");
check("a future day is read as now", future.getTime() <= Date.now());
const aud = await R.auditEvents({ action: "sync" });
check("the audit filters by kind of action", aud.items.length > 0 && aud.items.every((x) => x.action.startsWith("sync.")));
const audEmp = await R.auditEvents({ entity_type: "employee" });
check("and names the person an entry is about", audEmp.items.length > 0 && audEmp.items.every((x) => !!x.entityName));

step("14. Task 01 review: outcomes, transfers, changes, resignations, IDs, concurrency, read-only");
const { outcomeOf } = await import("../models/dpms/syncModels.js");
const { env: ENV } = await import("../config/env.js");
const outcomeDetail = (r: { outcome?: string | null; warnings?: string[]; counts?: unknown; reconciliation?: unknown }) => `${r.outcome}: ${JSON.stringify(r.warnings)} ${JSON.stringify(r.counts)}`;

// Outcomes: every run so far, read the way the screens read them.
eq("a run where a company failed reads as Failed", outcomeOf(run7), "failed");
eq("a run where HRMS was down reads as Failed", outcomeOf(run7c), "failed");
eq("a run that is still going reads as In progress", outcomeOf({ status: "running" }), "in_progress");
eq("the first import, with rows set aside, reads as Successful with warnings", outcomeOf(run1), "successful_with_warnings");
hrms.emps.push(emp("eNoName2", "orgA", "", "dSales", "BDE", { updatedAt: nowIso() }));
await pause();
const warned = await runSync({ mode: "full", trigger: "manual" });
eq("a finished run with a row set aside is Successful with warnings", warned.outcome, "successful_with_warnings");
check("and says why", warned.warnings.some((w) => /set aside/.test(w)), JSON.stringify(warned.warnings));
hrms.emps = hrms.emps.filter((e) => e.id !== "eNoName2");
// IT was taken out of HRMS in step 6 and is still flagged missing, which is a warning of its own. Back it comes.
hrms.depts.push({ id: "dIT", organizationId: "orgA", name: "IT", code: "IT", status: "active" });
await pause();
const clean = await runSync({ mode: "full", trigger: "manual" });
eq("a department back in HRMS is no longer flagged missing", (await unit("dIT"))?.missingSince ?? null, null);
check("a run with nothing set aside, nothing to review and matching counts is Successful", clean.outcome === "successful", outcomeDetail(clean));
check("Successful with warnings is still a success: the last successful sync moves", (await M.DpmsSyncRun.findOne({ status: "succeeded" }).sort({ finishedAt: -1 }).lean())?._id.toString() === clean._id.toString());

// Company transfer: Sana moves from Beta to Alpha's Sales department.
const beforeMove = new Date();
await pause();
const sana = hrms.emps.find((e) => e.id === "e10")!;
sana.organizationId = "orgA"; sana.departmentId = "dSales"; sana.updatedAt = nowIso();
await pause();
const moveRun = await runSync({ mode: "incremental", trigger: "manual" });
const alphaUnit = await unit("orgA"), betaUnit = await unit("orgB");
eq("after a company transfer the person belongs to the new company", String((await person("e10"))?.company), String(alphaUnit!._id));
eq("before the transfer the record says the old company", String((await asOf("e10", beforeMove))?.company), String(betaUnit!._id));
eq("and the old department", await nameOf((await asOf("e10", beforeMove))?.department), "Operations");
eq("after it, the new company", String((await asOf("e10", new Date()))?.company), String(alphaUnit!._id));
eq("and the new department", await nameOf((await asOf("e10", new Date()))?.department), "Sales");
eq("the earlier period is kept, not replaced", await M.DpmsAssignment.countDocuments({ employee: (await person("e10"))!._id, supersededAt: { $ne: null } }), 0);
eq("a person who moved company isn't flagged missing", (await person("e10"))?.missingSince ?? null, null);
const sanaId = String((await person("e10"))!._id);
const moveAudit = (await R.auditEvents({ entity_type: "employee", limit: 200 })).items.find((x) => x.entityId === sanaId && x.changes.some((c) => c.field === "company"));
const companyChange = moveAudit?.changes.find((c) => c.field === "company");
check("the audit names both companies of the transfer", companyChange?.before === "Beta Bangalore" && companyChange?.after === "Alpha Academy", JSON.stringify(companyChange));
const deptChange = moveAudit?.changes.find((c) => c.field === "departmentSourceId");
check("and each department with its company, since names repeat", deptChange?.before === "Operations (Beta Bangalore)" && deptChange?.after === "Sales (Alpha Academy)", JSON.stringify(deptChange));
check("both companies still reconcile", moveRun.reconciliation.every((r) => r.ok), JSON.stringify(moveRun.reconciliation));
const orgBefore = await R.organizations(new Date(beforeMove.getTime()), {});
const orgNow = await R.organizations(new Date(), {});
const countOf = (items: { name: string; counts: { employees: number } }[], name: string) => items.find((n) => n.name === name)?.counts.employees;
eq("asked about the day before, Beta still counts her", (countOf(orgBefore.items, "Beta Bangalore") ?? 0) - (countOf(orgNow.items, "Beta Bangalore") ?? 0), 1);
eq("and today Alpha does", (countOf(orgNow.items, "Alpha Academy") ?? 0) - (countOf(orgBefore.items, "Alpha Academy") ?? 0), 1);

// Designation and reporting-manager change that HRMS wrote no history for.
const beforePromo = new Date();
await pause();
const kiran = hrms.emps.find((e) => e.id === "e2")!;
kiran.designation = "Head of Sales"; kiran.reportingToId = "e1"; kiran.updatedAt = nowIso();
await pause();
await runSync({ mode: "incremental", trigger: "manual" });
const kBefore = await asOf("e2", beforePromo), kNow = await asOf("e2", new Date());
eq("before the change Kiran was Sales Manager", await desigOf(kBefore?.designation), "Sales Manager");
eq("reporting to Ravi", String(kBefore?.manager), String((await person("e9"))?._id));
eq("now Head of Sales", await desigOf(kNow?.designation), "Head of Sales");
eq("reporting to Asha", String(kNow?.manager), String((await person("e1"))?._id));
const kiranId = String((await person("e2"))!._id);
const kAudit = (await R.auditEvents({ entity_type: "employee", limit: 200 })).items.find((x) => x.entityId === kiranId && x.changes.some((c) => c.field === "managerSourceId"));
const mgrChange = kAudit?.changes.find((c) => c.field === "managerSourceId");
check("the audit shows the manager change by name, not id", mgrChange?.before === "Ravi Example" && mgrChange?.after === "Asha Example", JSON.stringify(mgrChange));

// Resignation: history stays.
const nehaBefore = await active("e3");
const beforeResign = new Date();
await pause();
const neha = hrms.emps.find((e) => e.id === "e3")!;
neha.status = "resigned"; neha.updatedAt = nowIso();
await pause();
await runSync({ mode: "incremental", trigger: "manual" });
eq("a resignation keeps every period", (await active("e3")).length, nehaBefore.length);
eq("and replaces none", await M.DpmsAssignment.countDocuments({ employee: (await person("e3"))!._id, supersededAt: { $ne: null } }), 0);
eq("the record says resigned", (await person("e3"))?.employmentStatus, "resigned");
eq("and is no longer assessable", (await M.DpmsSubject.findOne({ ref: (await person("e3"))!._id }).lean())?.status, "inactive");
check("listed under people who left", (await R.employees(new Date(), { status: "left" })).items.some((e) => e.hrmsId === "e3"));
check("and still there on a day before she left", (await R.employees(new Date(beforeResign.getTime()), { status: "all" })).items.some((e) => e.hrmsId === "e3" && e.assigned));
const nehaId = String((await person("e3"))!._id);
const resignAudit = (await R.auditEvents({ entity_type: "employee", limit: 200 })).items.find((x) => x.entityId === nehaId && x.changes.some((c) => c.field === "employmentStatus"));
check("the resignation is in the audit", resignAudit?.changes.find((c) => c.field === "employmentStatus")?.after === "resigned");

// IDs, not names: a history row naming "Sales" without HRMS's department id is not matched to Sales.
hrms.hist.push(hist("hNoId", "e6", "department", "Sales", "2025-01-01", null, { updatedAt: nowIso() }));
await pause();
await runSync({ mode: "incremental", trigger: "manual" });
check("it is reported for review", (await openItems({ errorCode: "DEPARTMENT_UNRESOLVED" })).some((i) => i.sourceId.startsWith("e6:")));
eq("and the period it covers has no department, not a guessed one", (await asOf("e6", "2025-06-01"))?.department ?? null, null);
check("every unit from HRMS is keyed by its HRMS id", (await M.DpmsOrgUnit.find({ sourceSystem: "hrms" }).lean()).every((u) => hrms.orgs.some((o) => o.id === u.sourceId) || hrms.depts.some((x) => x.id === u.sourceId)));
check("every person is keyed by their HRMS id", (await M.DpmsEmployee.find({}).lean()).every((p) => hrms.emps.some((x) => x.id === p.sourceId) || p.missingSince));
check("teams carry their department's identity, so two Team Norths stay apart", (await M.DpmsOrgUnit.find({ type: "TEAM" }).lean()).every((t) => t.sourceSystem === "hrms-team" && t.sourceId.includes(":")));

// Employees without a team.
const noTeam = (await R.employees(new Date(), { status: "all" })).items.filter((e) => e.assigned && !e.team);
check("people without a team are listed, with their department", noTeam.length > 0 && noTeam.every((e) => e.department !== null || e.company !== null));

// Failure part-way through a company, and recovery. There is no database transaction: the company's checkpoint
// doesn't move, and the next run reads the same rows again and finishes the job.
const cpA = await M.DpmsSyncCheckpoint.findOne({ scope: "orgA", entity: "history" }).lean();
failing.add("employment-history:orgA");
hrms.emps.push(emp("e7", "orgA", "Vik Example", "dIT", "Analyst", { updatedAt: nowIso() }));
await pause();
const mid = await runSync({ mode: "incremental", trigger: "manual" });
eq("a failure after people were read, before history, fails the run", mid.outcome, "failed");
check("naming the company", mid.warnings.some((w) => w.startsWith("Alpha Academy didn't finish")), JSON.stringify(mid.warnings));
eq("the company's checkpoint stays where it was", (await M.DpmsSyncCheckpoint.findOne({ scope: "orgA", entity: "history" }).lean())?.cursor.toISOString(), cpA?.cursor.toISOString());
eq("the person read before the failure is saved once", await M.DpmsEmployee.countDocuments({ sourceId: "e7" }), 1);
eq("but has no assignment yet", (await active("e7")).length, 0);
failing.clear();
await pause();
const healed = await runSync({ mode: "incremental", trigger: "manual" });
check("the next run finishes", healed.outcome === "successful" || healed.outcome === "successful_with_warnings", outcomeDetail(healed));
eq("and gives the person their assignment", await nameOf((await asOf("e7", new Date()))?.department), "IT");
eq("still once", await M.DpmsEmployee.countDocuments({ sourceId: "e7" }), 1);

// Two runs started at the same moment.
const both = await Promise.allSettled([runSync({ mode: "full", trigger: "manual" }), runSync({ mode: "full", trigger: "manual" })]);
eq("of two runs started together, one runs", both.filter((r) => r.status === "fulfilled").length, 1);
eq("and the other is refused as already running", (both.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined)?.reason?.statusCode, 409);

// Read-only HRMS integration.
check("DPMS only ever read from HRMS (GET), across every run in this check", methodsSeen.size === 1 && methodsSeen.has("GET"), [...methodsSeen].join(","));
const { readFileSync } = await import("node:fs");
const clientSrc = readFileSync(new URL("../lib/hrmsClient.ts", import.meta.url), "utf8");
const dpmsPart = clientSrc.slice(clientSrc.indexOf("/* ── DPMS"));
check("and its HRMS client has no way to write: only signed GETs", dpmsPart.includes("signedGet") && !/signedCall|"POST"|"PUT"|"PATCH"|"DELETE"/.test(dpmsPart));

// The schedule.
eq("the sync time is 02:00 unless set otherwise", ENV.DPMS_SYNC_TIME, "02:00");
const dubai = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dubai", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
const samples = ["2026-12-17T21:59:00Z", "2026-12-17T22:00:30Z", "2027-03-28T01:00:00Z", "2027-06-30T12:00:00Z"].map((x) => nextDailySlot("02:00", new Date(x))!);
check("every next run falls on 02:00 Asia/Dubai, checked with the time-zone database", samples.every((d) => dubai(d) === "02:00"), samples.map((d) => `${d.toISOString()}=${dubai(d)}`).join(" "));
check("always in the future, at most a day ahead", samples.every((d, i) => {
  const from = new Date(["2026-12-17T21:59:00Z", "2026-12-17T22:00:30Z", "2027-03-28T01:00:00Z", "2027-06-30T12:00:00Z"][i]);
  return d > from && d.getTime() - from.getTime() <= 86_400_000;
}));

// Counts against HRMS after all of the above.
const last = await runSync({ mode: "full", trigger: "manual" });
check("after everything, both companies' departments and people reconcile with HRMS", last.reconciliation.length === 4 && last.reconciliation.every((r) => r.ok), JSON.stringify(last.reconciliation));
const totalHrms = hrms.emps.filter((e) => e.name).length;
eq("and DPMS holds exactly HRMS's people, none twice", await M.DpmsEmployee.countDocuments({ missingSince: null }), totalHrms);

const cols = (await mongoose.connection.db!.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
check("every collection made is named dpms_*", cols.length > 0 && cols.every((c) => c.startsWith("dpms_")), cols.join(", "));

server.close();
await mongoose.disconnect();
console.log(`\n${failures ? `\x1b[31m${failures} of ${checks} checks failed\x1b[0m` : `\x1b[32mAll ${checks} checks passed\x1b[0m`}`);
process.exit(failures ? 1 : 0);
