/**
 * Checks DPMS authorization (Task 03): every item of the brief's test list, positive and negative, through the
 * real routes and middleware, in grants mode. Run by dpms-access-check.sh: scratch database on 127.0.0.1 only.
 */
import { createServer, type Server } from "node:http";
import express from "express";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(e2e|scratch)/.test(uri)) {
  console.error("Refusing to run: MONGODB_URI must be a scratch database on 127.0.0.1. Run ./scripts/dpms-access-check.sh.");
  process.exit(1);
}
const API_PORT = Number(process.env.E2E_API_PORT);
if (!API_PORT || process.env.DPMS_AUTHZ_MODE !== "grants") { console.error("Refusing to run: needs E2E_API_PORT and DPMS_AUTHZ_MODE=grants."); process.exit(1); }

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
function step(n: string) { console.log(`\n\x1b[1m${n}\x1b[0m`); }
const eq = (label: string, got: unknown, want: unknown) => check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);

await mongoose.connect(uri);
await mongoose.connection.dropDatabase();

const M = await import("../models/dpms/index.js");
const { AdminUser } = await import("../models/AdminUser.js");
const { Access: RootAccess } = await import("../models/Access.js");
const authz = await import("../services/dpms/authz/admin.js");
const E = await import("../services/dpms/authz/engine.js");
const { signAccessToken } = await import("../utils/jwt.js");
const { default: dpmsRoutes } = await import("../routes/dpmsRoutes.js");
const { errorHandler } = await import("../middleware/errorHandler.js");
const { DEFAULT_POLICY } = await import("../services/dpms/policy/defaults.js");
for (const m of M.DPMS_MODELS) await (m as unknown as mongoose.Model<unknown>).syncIndexes();
await authz.seedRoleTemplates();

const T = process.env.DPMS_TENANT ?? "e2e";
const now = new Date();
const longAgo = new Date("2024-01-01T00:00:00Z");
const moved = new Date("2026-06-01T00:00:00Z");

/* ── The organization ─────────────────────────────────────────────────────── */

const unit = (type: string, name: string, sourceId: string, sourceSystem = "hrms") =>
  M.DpmsOrgUnit.create({ tenant: T, sourceSystem, sourceId, type, name, code: name.slice(0, 3).toUpperCase(), status: "active", firstSeenAt: longAgo, lastSeenAt: now });
const group = await unit("GROUP", "E2E Group", "group", "dpms");
const coA = await unit("COMPANY", "Academy", "orgA");
const coB = await unit("COMPANY", "Bangalore", "orgB");
const sales = await unit("DEPARTMENT", "Sales", "dSales");
const itDept = await unit("DEPARTMENT", "IT", "dIT");
const ops = await unit("DEPARTMENT", "Operations", "dOps");
// North stands for a team with a permanent HRMS id (what DEP-02 asks for); South is one DPMS derived from a name.
const north = await unit("TEAM", "North", "tNorth", "hrms");
const south = await unit("TEAM", "South", `${sales._id}:south`, "hrms-team");
for (const [child, parent] of [[coA, group], [coB, group], [sales, coA], [itDept, coA], [ops, coB], [north, sales], [south, sales]] as const) {
  await M.DpmsOrgLink.create({ tenant: T, parent: parent._id, child: child._id, validFrom: longAgo, validTo: null, isOpen: true, primary: true, recordedAt: now });
}
const person = async (key: string, name: string, company: typeof coA, periods: { from: Date; to: Date | null; company: typeof coA; dept: typeof sales; team?: typeof north; manager?: mongoose.Types.ObjectId }[], status = "active") => {
  const e = await M.DpmsEmployee.create({ tenant: T, sourceSystem: "hrms", sourceId: key, company: company._id, employeeCode: key.toUpperCase(), name, email: `${key}@e2e-test.com`, employmentStatus: status, firstSeenAt: longAgo, lastSeenAt: now });
  for (const p of periods) {
    await M.DpmsAssignment.create({ tenant: T, employee: e._id, company: p.company._id, department: p.dept._id, team: p.team?._id ?? null, manager: p.manager ?? null, validFrom: p.from, validTo: p.to, recordedAt: now });
  }
  return e;
};
const ali = await person("ali", "Ali", coA, [{ from: longAgo, to: null, company: coA, dept: sales, team: north }]);
const bea = await person("bea", "Bea", coA, [{ from: longAgo, to: null, company: coA, dept: sales, team: south }]);
const cam = await person("cam", "Cam", coA, [{ from: longAgo, to: null, company: coA, dept: itDept }]);
const dan = await person("dan", "Dan", coB, [{ from: longAgo, to: null, company: coB, dept: ops }]);
const eve = await person("eve", "Eve", coB, [
  { from: longAgo, to: moved, company: coA, dept: sales },
  { from: moved, to: null, company: coB, dept: ops },
]);
// Fay's manager sat in the other company: somebody who sees Fay but not Dan mustn't learn his name.
const fay = await person("fay", "Fay", coA, [{ from: longAgo, to: null, company: coA, dept: sales, manager: dan._id }], "resigned");

/* ── Root users and their grants ──────────────────────────────────────────── */

const users: Record<string, { id: string; token: string; email: string }> = {};
const rootUser = async (key: string, role: "root_admin" | "member" | "viewer" = "member", email = `${key}@e2e-test.com`) => {
  const u = await AdminUser.create({ name: key, email, password: "e2e-only-not-a-password-1", role, status: "active" });
  users[key] = { id: String(u._id), email: u.email, token: signAccessToken({ adminId: String(u._id), email: u.email, role } as never) };
  return users[key];
};
const role = async (key: string) => (await M.DpmsRole.findOne({ tenant: T, key }).lean())!;
const sec = await rootUser("sec");
// The first security admin is made the way the bootstrap script makes it: the only grant not made through the API.
step("0. Switching grants mode on");
check("grants mode can't be switched on before a lasting security administrator exists", await (async () => {
  try { await authz.setAuthzMode("grants", "the check", "Switching on for the check"); return false; } catch (e) { return (e as { statusCode?: number }).statusCode === 409; }
})());
await M.DpmsGrant.create({ tenant: T, principal: sec.id, principalEmail: sec.email, role: (await role("dpms_super_admin"))._id, roleKey: "dpms_super_admin", scopeType: "GROUP", scope: group._id, validFrom: longAgo, reason: "Bootstrap for the check", grantedByEmail: "bootstrap script" });
await authz.setAuthzMode("grants", "the check", "Switching on for the check");
const accOf = async (u: { id: string; email: string }, rootRole = "member") => E.accessFor({ adminId: u.id, email: u.email, role: rootRole }, "grants");
const grant = async (by: { id: string; email: string }, to: { id: string }, roleKey: string, scopeType: string, scope: unknown, extra: Record<string, unknown> = {}) =>
  authz.createGrant(await accOf(by), { principal: to.id, role: String((await role(roleKey))._id), scopeType, scope: scope ? String((scope as { _id: unknown })._id ?? scope) : null, reason: "Granted for the check", ...extra });

const hod = await rootUser("hod");
const mgr = await rootUser("mgr");
const empAli = await rootUser("ali");             // Ali's own Root account: matched to Ali by work email
const coAdminA = await rootUser("coadmina");
const coAdminB = await rootUser("coadminb");
const grp = await rootUser("grp");
const auditorA = await rootUser("auditora");
const multi = await rootUser("multi");
const nobody = await rootUser("nobody");
const rootAdmin = await rootUser("rootadmin", "root_admin");
const approverBea = await rootUser("bea");         // Bea's own Root account, an approver in Sales

// A second lasting security administrator, so one can verify and approve what the other does.
const sec2 = await rootUser("sec2");
const sec2Grant = await grant(sec, sec2, "dpms_super_admin", "GROUP", group);
// Verified identity links (A1): a security administrator who isn't the person confirms who each Root user is.
const link = async (by: { id: string; email: string }, u: { id: string }, emp: { _id: unknown }) =>
  authz.verifyIdentityLink(await accOf(by), { principal: u.id, employee: String(emp._id), reason: "Checked against HR records" });
await link(sec, empAli, ali);
await link(sec, approverBea, bea);

await grant(sec, hod, "department_hod", "DEPARTMENT", sales);
await grant(sec, mgr, "team_manager", "TEAM", north);
await grant(sec, empAli, "employee", "SELF", null);
await grant(sec, coAdminA, "company_admin", "COMPANY", coA);
await grant(sec, coAdminB, "company_admin", "COMPANY", coB);
await grant(sec, grp, "group_management", "GROUP", group);
await grant(sec, auditorA, "auditor", "COMPANY", coA);
await grant(sec, multi, "department_hod", "DEPARTMENT", itDept);
await grant(sec, multi, "reviewer", "EMPLOYEE", dan);
await grant(sec, approverBea, "approver", "DEPARTMENT", sales);

/* ── The API ──────────────────────────────────────────────────────────────── */

const app = express();
app.use(express.json());
app.use("/api/v1/dpms", dpmsRoutes);
app.use(errorHandler);
const server: Server = createServer(app);
await new Promise<void>((r) => server.listen(API_PORT, "127.0.0.1", r));
type Res = { status: number; body: { data?: unknown; message?: string } | null; text: string };
const call = async (who: string | null, method: string, path: string, body?: unknown): Promise<Res> => {
  const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/dpms${path}`, {
    method, headers: { "Content-Type": "application/json", ...(who ? { Authorization: `Bearer ${users[who].token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* CSV */ }
  return { status: res.status, body: parsed, text };
};
const names = async (who: string, query = "") => {
  const r = await call(who, "GET", `/employees?limit=200${query.includes("status=") ? "" : "&status=all"}${query}`);
  return r.status === 200 ? ((r.body?.data as { items: { name: string }[] }).items.map((e) => e.name).sort()) : r.status;
};
const total = async (who: string, query = "") => {
  const r = await call(who, "GET", `/employees?status=all${query}`);
  return r.status === 200 ? (r.body?.data as { total: number }).total : r.status;
};

step("1. Identity: who the user is comes from the Root session and a verified link, never the request");
type MeP = { principal: { employee: { hrmsId: string } | null; suggested: { hrmsId: string } | null; identityNote: string }; mode: string };
const me = async (who: string) => (await call(who, "GET", "/me")).body?.data as MeP;
const meAli = await me("ali");
eq("Ali's Root account is Ali in HRMS, by a verified link", [meAli.principal.employee?.hrmsId, /Verified/.test(meAli.principal.identityNote)], ["ali", true]);
eq("in grants mode", meAli.mode, "grants");
eq("somebody with no matching employee is linked to nobody", (await me("hod")).principal.employee, null);
const camUser = await rootUser("cam");
const meCam = await me("cam");
eq("a matching work email alone only suggests a link: no employee until verified", [meCam.principal.employee, meCam.principal.suggested?.hrmsId], [null, "cam"]);
check("…so a self-scoped role can't be given on an email match", await (async () => { try { await grant(sec, camUser, "employee", "SELF", null); return false; } catch (e) { return (e as { statusCode?: number }).statusCode === 422; } })());
eq("nobody verifies their own identity link", (await call("sec", "POST", "/security/identity-links", { principal: sec.id, employee: String(cam._id), reason: "It is me, honestly" })).status, 403);
eq("identity links are verified by group-wide security only", (await call("coadmina", "POST", "/security/identity-links", { principal: camUser.id, employee: String(cam._id), reason: "Checked his ID card" })).status, 403);
eq("an employee already linked can't be linked to a second Root account", (await call("sec2", "POST", "/security/identity-links", { principal: camUser.id, employee: String(ali._id), reason: "Trying the wrong one" })).status, 409);
eq("signing in is required", (await call(null, "GET", "/overview")).status, 401);
eq("a Root user with no DPMS grant gets nothing", (await call("nobody", "GET", "/overview")).status, 403);
eq("…on every endpoint, list or detail", [(await call("nobody", "GET", "/employees")).status, (await call("nobody", "GET", `/employees/${ali._id}`)).status, (await call("nobody", "GET", "/settings/versions")).status], [403, 403, 403]);
eq("but may ask who they are", (await call("nobody", "GET", "/me")).status, 200);

step("2. Employee self-access");
eq("an employee sees only their own record", await names("ali"), ["Ali"]);
eq("their own page", (await call("ali", "GET", `/employees/${ali._id}`)).status, 200);
eq("not a colleague's, even with the right id (404, not 403: no confirmation it exists)", (await call("ali", "GET", `/employees/${bea._id}`)).status, 404);
eq("no units of the organization", ((await call("ali", "GET", "/organizations")).body?.data as { items: unknown[] }).items.length, 0);
eq("the overview counts one person", ((await call("ali", "GET", "/overview")).body?.data as { totals: { employees: number } }).totals.employees, 1);
eq("an employee filter naming somebody else's company returns nothing", await total("ali", `&company=${coB._id}`), 0);

step("3. Team isolation");
eq("a team manager sees the team (North: Ali)", await names("mgr"), ["Ali"]);
eq("not the neighbouring team in the same department", (await call("mgr", "GET", `/employees/${bea._id}`)).status, 404);
eq("searching for them finds nothing", await total("mgr", "&q=Bea"), 0);
eq("the team, and nothing above it, in the tree", ((await call("mgr", "GET", "/organizations")).body?.data as { items: { name: string }[] }).items.map((n) => n.name), ["North"]);

step("4. Department isolation");
eq("a Sales HOD sees Sales today: Ali, Bea, Fay (Eve left Sales in June)", await names("hod"), ["Ali", "Bea", "Fay"]);
eq("not IT", (await call("hod", "GET", `/employees/${cam._id}`)).status, 404);
eq("not the other company", (await call("hod", "GET", `/employees/${dan._id}`)).status, 404);
eq("a filter naming IT returns nothing", await total("hod", `&department=${itDept._id}`), 0);
eq("Sales and its teams in the tree, not the company above", ((await call("hod", "GET", "/organizations")).body?.data as { items: { name: string }[] }).items.map((n) => n.name).sort(), ["North", "Sales", "South"]);
const hodFacets = (await call("hod", "GET", "/facets")).body?.data as { companies: unknown[]; departments: { name: string }[] };
eq("the filters offer only Sales", [hodFacets.companies.length, hodFacets.departments.map((d) => d.name)], [0, ["Sales"]]);

step("5. Company isolation");
eq("a company admin sees their company only", await names("coadmina"), ["Ali", "Bea", "Cam", "Fay"]);
eq("asking for the other company's people returns none", await total("coadmina", `&company=${coB._id}`), 0);
eq("the other company's tree is 'not found'", (await call("coadmina", "GET", `/organizations?company=${coB._id}`)).status, 404);
eq("the other company's person is 'not found'", (await call("coadmina", "GET", `/employees/${dan._id}`)).status, 404);
const ovA = (await call("coadmina", "GET", "/overview")).body?.data as { companies: { name: string }[]; scope: string; subjects: object };
eq("the overview lists one company and says it is a partial view", [ovA.companies.map((c) => c.name), ovA.scope], [["Academy"], "PARTIAL"]);
eq("group-wide assessment counts aren't shown to a company admin", Object.keys(ovA.subjects).length, 0);
eq("the other company's policy can't be read", (await call("coadmina", "GET", `/settings/versions?scope_type=COMPANY&scope=${coB._id}`)).status, 403);
eq("or drafted", (await call("coadmina", "POST", "/settings/versions", { scope_type: "COMPANY", scope: String(coB._id) })).status, 403);
eq("but their own company's can", (await call("coadmina", "POST", "/settings/versions", { scope_type: "COMPANY", scope: String(coA._id) })).status, 201);
eq("and the group's policy, which they inherit, can be read", (await call("coadmina", "GET", "/settings/versions?scope_type=GROUP")).status, 200);
eq("not changed", (await call("coadmina", "POST", "/settings/versions", { scope_type: "GROUP" })).status, 403);
eq("resolving a person in the other company is 'not found'", (await call("coadmina", "GET", `/settings/resolve?entity=${dan._id}`)).status, 404);

step("6. Authorized group access");
eq("group management sees everybody", await names("grp"), ["Ali", "Bea", "Cam", "Dan", "Eve", "Fay"]);
eq("and the whole tree", ((await call("grp", "GET", "/organizations")).body?.data as { items: unknown[] }).items.length, 8);
eq("but can't change the group's policy (no policy.manage)", (await call("grp", "POST", "/settings/versions", { scope_type: "GROUP" })).status, 403);

step("7. Several role assignments together");
eq("an IT HOD who also reviews Dan sees IT and Dan, nothing else", await names("multi"), ["Cam", "Dan"]);
eq("Dan's page through the employee-scoped grant", (await call("multi", "GET", `/employees/${dan._id}`)).status, 200);
eq("but not Dan's department", ((await call("multi", "GET", "/organizations")).body?.data as { items: { name: string }[] }).items.map((n) => n.name), ["IT"]);

step("8. Expired, scheduled and revoked grants");
const tmp = await rootUser("tmp");
const yesterday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date(Date.now() - 2 * 86_400_000));
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(now);
const tomorrow = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date(Date.now() + 86_400_000));
await grant(sec, tmp, "group_management", "GROUP", group, { validFrom: "2025-01-01", validTo: yesterday });
eq("an expired grant gives nothing", (await call("tmp", "GET", "/overview")).status, 403);
await grant(sec, tmp, "group_management", "GROUP", group, { validFrom: tomorrow });
eq("nor does one that hasn't started", (await call("tmp", "GET", "/overview")).status, 403);
const tmpGrants = await authz.listGrants({ principal: tmp.id });
eq("and both say so", tmpGrants.map((g) => g.status).sort(), ["expired", "scheduled"]);
const hodGrant = (await authz.listGrants({ principal: hod.id }))[0];
const hod2 = await rootUser("hod2");
const hod2Grant = await grant(sec, hod2, "department_hod", "DEPARTMENT", sales);
eq("before revocation the second HOD sees Sales today (Ali, Bea, Fay)", await total("hod2"), 3);
eq("revoking needs a reason", (await call("sec", "POST", `/security/grants/${hod2Grant._id}/revoke`, { reason: "" })).status, 422);
eq("revoked", (await call("sec", "POST", `/security/grants/${hod2Grant._id}/revoke`, { reason: "Left the department" })).status, 200);
eq("after revocation, nothing, at once", (await call("hod2", "GET", "/employees")).status, 403);
eq("revoked twice is refused", (await call("sec", "POST", `/security/grants/${hod2Grant._id}/revoke`, { reason: "Again please" })).status, 409);
check("a revoked grant can't be revived by editing it", await (async () => {
  const g = await M.DpmsGrant.findById(hod2Grant._id);
  g!.revokedAt = null; g!.revokeReason = "";
  try { await g!.save(); return false; } catch (e) { return (e as { statusCode?: number }).statusCode === 409; }
})());

step("9. Direct API calls and manipulated ids");
eq("an HOD can't trigger the HRMS sync", (await call("hod", "POST", "/sync-runs", { mode: "full" })).status, 403);
eq("or read its status", (await call("hod", "GET", "/sync-status")).status, 403);
eq("or the audit trail", (await call("hod", "GET", "/audit-events")).status, 403);
eq("or the security screens", [(await call("hod", "GET", "/security/roles")).status, (await call("hod", "GET", "/security/grants")).status], [403, 403]);
eq("a made-up employee id is 'not found'", (await call("coadmina", "GET", `/employees/${new mongoose.Types.ObjectId()}`)).status, 404);
eq("a malformed id is a 400, not a crash", (await call("coadmina", "GET", "/employees/not-an-id")).status, 400);
eq("a team filter from the other company returns nothing", await total("coadminb", `&team=${north._id}`), 0);

step("10. Lists, search, counts and exports");
eq("a search for somebody outside scope finds nothing", await total("hod", "&q=Dan"), 0);
eq("counts match what is visible (HOD: 3 today)", await total("hod"), 3);
eq("the HOD has no export permission", (await call("hod", "GET", "/employees/export")).status, 403);
const csvA = await call("coadmina", "GET", "/employees/export?status=all");
check("a company admin's export holds their company only", csvA.status === 200 && ["Ali", "Bea", "Cam", "Fay"].every((n) => csvA.text.includes(`"${n}"`)) && !csvA.text.includes('"Dan"') && !csvA.text.includes('"Eve"'), csvA.text.slice(0, 200));
check("the export is audited", !!(await M.DpmsAudit.exists({ action: "report.exported", actorLabel: coAdminA.email })));

step("11. Transfers and resignations over time");
eq("in May 2026 the Sales HOD sees Eve, then in Sales", await total("hod", "&as_of=2026-05-01&q=Eve"), 1);
eq("today they don't: she moved to Bangalore", await total("hod", "&q=Eve"), 0);
const eveForHod = (await call("hod", "GET", `/employees/${eve._id}`)).body?.data as { assignments: { company: string }[]; hiddenPeriods: number; employee: { company: string | null } };
eq("her page shows the HOD only her Sales period", [eveForHod.assignments.map((a) => a.company), eveForHod.hiddenPeriods], [["Academy"], 1]);
eq("and not where she works now", eveForHod.employee.company, null);
const eveForB = (await call("coadminb", "GET", `/employees/${eve._id}`)).body?.data as { assignments: { company: string }[]; employee: { company: string | null } };
eq("her new company's admin sees her Bangalore period only, not her Academy past", [eveForB.assignments.map((a) => a.company), eveForB.employee.company], [["Bangalore"], "Bangalore"]);
const fullB = await rootUser("fullb");
check("full-history access must say why it is needed", (await (async () => { try { await grant(sec, fullB, "company_admin", "COMPANY", coB, { historyAccess: "FULL_HISTORY" }); return false; } catch (e) { return (e as { statusCode?: number }).statusCode === 422; } })()));
const fullGrant = await grant(sec, fullB, "company_admin", "COMPANY", coB, { historyAccess: "FULL_HISTORY", historyApprovalRef: "Audit of past Bangalore transfers" });
const eveCompaniesFor = async (who: string) => ((await call(who, "GET", `/employees/${eve._id}`)).body?.data as { assignments: { company: string }[] }).assignments.map((a) => a.company);
eq("until a second administrator approves it, the grant shows in-scope periods only", await eveCompaniesFor("fullb"), ["Bangalore"]);
const approveVia = (who: string) => call(who, "POST", `/security/grants/${fullGrant._id}/approve-history`, { note: "Approved by the HR director today" });
eq("whoever made the grant can't approve its history", (await approveVia("sec")).status, 403);
eq("a security admin of another company can't either", (await approveVia("coadmina")).status, 403);
eq("an independent group security admin can", (await approveVia("sec2")).status, 200);
eq("then the admin sees her whole history", await eveCompaniesFor("fullb"), ["Academy", "Bangalore"]);
eq("approving twice is refused", (await approveVia("sec2")).status, 409);
check("the approval is recorded with who approved it", !!(await M.DpmsAudit.exists({ action: "grant.history_approved", actorLabel: sec2.email })));
eq("a resigned employee stays visible to the scope she was in", (await call("hod", "GET", `/employees/${fay._id}`)).status, 200);
eq("listed under people who left", await names("hod", "&status=left"), ["Fay"]);
const fayFor = async (who: string) => ((await call(who, "GET", `/employees/${fay._id}`)).body?.data as { assignments: { manager: string | null }[] }).assignments[0].manager;
eq("her manager, in the other company, isn't named to the Sales HOD", await fayFor("hod"), null);
eq("but is to group management", await fayFor("grp"), "Dan");

step("12. Privilege escalation and unauthorized role assignment");
const grantVia = (who: string, body: Record<string, unknown>) => call(who, "POST", "/security/grants", { reason: "Trying a grant", ...body });
const hodRole = String((await role("department_hod"))._id);
eq("an HOD can't grant anything", (await grantVia("hod", { principal: users.nobody.id, role: hodRole, scope_type: "DEPARTMENT", scope: String(sales._id) })).status, 403);
eq("nobody can grant themselves", (await grantVia("sec", { principal: users.sec.id, role: hodRole, scope_type: "DEPARTMENT", scope: String(sales._id) })).status, 403);
const hrRole = String((await role("hr_admin"))._id);
eq("a company admin can grant, inside their company, a role within their own permissions (HR admin over IT)", (await grantVia("coadmina", { principal: users.nobody.id, role: hrRole, scope_type: "DEPARTMENT", scope: String(itDept._id) })).status, 201);
const hodEsc = await grantVia("coadmina", { principal: users.nobody.id, role: hodRole, scope_type: "DEPARTMENT", scope: String(itDept._id) });
check("but not the HOD role, which carries assessment.review they don't hold", hodEsc.status === 403 && /assessment.review/.test(hodEsc.body?.message ?? ""), JSON.stringify(hodEsc.body));
eq("not in the other company", (await grantVia("coadmina", { principal: users.nobody.id, role: hrRole, scope_type: "DEPARTMENT", scope: String(ops._id) })).status, 403);
eq("not over the whole group", (await grantVia("coadmina", { principal: users.nobody.id, role: String((await role("group_management"))._id), scope_type: "GROUP" })).status, 403);
const esc = await grantVia("coadmina", { principal: users.nobody.id, role: String((await role("kpi_admin"))._id), scope_type: "COMPANY", scope: String(coA._id) });
check("not a role with permissions they don't hold themselves (KPI admin: kpi.manage)", esc.status === 403 && /kpi.manage/.test(esc.body?.message ?? ""), JSON.stringify(esc.body));
eq("a role at a scope it isn't made for is refused", (await grantVia("sec", { principal: users.nobody.id, role: String((await role("employee"))._id), scope_type: "COMPANY", scope: String(coA._id) })).status, 422);
eq("a company admin can't revoke a grant in the other company", (await call("coadmina", "POST", `/security/grants/${(await authz.listGrants({ principal: coAdminB.id }))[0]._id}/revoke`, { reason: "Not mine to revoke" })).status, 403);
eq("a company admin can't create or edit roles (roles are group-wide)", (await call("coadmina", "POST", "/security/roles", { name: "Shadow admin", permissions: ["security.manage"], scopes: ["GROUP"] })).status, 403);
const superRole = await role("dpms_super_admin");
const widen = await call("sec", "PUT", `/security/roles/${superRole._id}`, { name: superRole.name, description: superRole.description, permissions: superRole.permissions, scopes: ["GROUP", "COMPANY"], expected_revision: superRole.revision });
eq("nobody widens a role they hold", widen.status, 403);
eq("a company admin sees only their company's grants", ((await call("coadmina", "GET", "/security/grants")).body?.data as { principalEmail: string }[]).every((g) => g.principalEmail !== coAdminB.email), true);
const effA = (await call("coadmina", "GET", `/security/effective?principal=${users.multi.id}`)).body?.data as { grants: { scopeType: string }[] };
eq("a company admin's access preview of somebody shows only grants in their company (IT HOD, not the Bangalore review)", effA.grants.map((g) => g.scopeType), ["DEPARTMENT"]);
eq("a group-wide grant isn't theirs to see", ((await call("coadmina", "GET", `/security/effective?principal=${users.grp.id}`)).body?.data as { grants: unknown[] }).grants.length, 0);
eq("previewing a target in the other company is 'not found'", (await call("coadmina", "GET", `/security/effective?principal=${users.multi.id}&permission=org.view&employee=${dan._id}`)).status, 404);
eq("group security sees all of it", ((await call("sec", "GET", `/security/effective?principal=${users.multi.id}`)).body?.data as { grants: unknown[] }).grants.length, 2);
// A5: a role is shared, so adding to it hands the addition to every holder.
const secOnly = await call("sec", "POST", "/security/roles", { name: "Security only", description: "Manages access, nothing else", permissions: ["security.manage", "org.view"], scopes: ["GROUP"] });
eq("a security-only role can be created by somebody holding both its permissions", secOnly.status, 201);
const narrow = await rootUser("narrowsec");
const narrowGrant = await authz.createGrant(await accOf(sec), { principal: narrow.id, role: String((secOnly.body?.data as { _id: string })._id), scopeType: "GROUP", scope: String(group._id), reason: "Security desk" });
const hrNow = await role("hr_admin");
const indirect = await call("narrowsec", "PUT", `/security/roles/${hrNow._id}`, { name: hrNow.name, description: hrNow.description, permissions: [...hrNow.permissions, "kpi.manage"], scopes: hrNow.scopes, expected_revision: hrNow.revision });
check("a security admin can't add to a shared role a permission they don't hold themselves (kpi.manage to HR Admin)", indirect.status === 403 && /kpi.manage/.test(indirect.body?.message ?? ""), JSON.stringify(indirect.body));
eq("nor create a role carrying one", (await call("narrowsec", "POST", "/security/roles", { name: "Backdoor", permissions: ["kpi.manage"], scopes: ["COMPANY"] })).status, 403);
eq("and the role is unchanged", (await role("hr_admin")).permissions.includes("kpi.manage"), false);
await authz.revokeGrant(await accOf(sec), String(narrowGrant._id), "End of the security-desk test");
check("granting DPMS access changes nothing in Root or the connected systems", (await AdminUser.findById(users.nobody.id).lean())?.role === "member" && (await RootAccess.countDocuments({})) === 0);

step("13. Separation of duties: approvals");
const approver = await accOf(approverBea);
const base = { submittedBy: users.hod.id, adjustedBy: [], approvedBy: [], approvalsRequired: 1, at: now };
eq("an approver can approve somebody else's assessment in scope", (await E.approvalDecision(approver, { ...base, employeeId: String(ali._id) })).allowed, true);
eq("not their own", (await E.approvalDecision(approver, { ...base, employeeId: String(bea._id) })).reason, "Nobody approves their own assessment");
eq("not one they submitted", (await E.approvalDecision(approver, { ...base, employeeId: String(ali._id), submittedBy: approverBea.id })).allowed, false);
eq("not one they adjusted", (await E.approvalDecision(approver, { ...base, employeeId: String(ali._id), adjustedBy: [approverBea.id] })).allowed, false);
eq("not twice", (await E.approvalDecision(approver, { ...base, employeeId: String(ali._id), approvedBy: [approverBea.id] })).allowed, false);
eq("not outside their scope", (await E.approvalDecision(approver, { ...base, employeeId: String(dan._id) })).allowed, false);
eq("a root admin doesn't approve by default", (await E.approvalDecision(new E.Access({ adminId: users.rootadmin.id, email: "r", rootRole: "root_admin", employee: null, linkId: null, suggested: null, identityNote: "" }, [], true, "root_only"), { ...base, employeeId: String(ali._id) })).allowed, false);
await grant(sec, camUser, "approver", "DEPARTMENT", itDept);
const camAcc = await accOf(camUser);
eq("an approver whose identity isn't verified can't approve their own record by being unlinked", (await E.approvalDecision(camAcc, { ...base, employeeId: String(cam._id) })).reason, "Nobody approves their own assessment");
eq("…and approves nothing until their link is verified", (await E.approvalDecision(camAcc, { ...base, employeeId: String(ali._id) })).reason, "Approvers need a verified link to their HRMS employee record");

step("14. The last security administrator");
const lastSec = (await authz.listGrants({ principal: sec.id }))[0];
// Security admins who don't count as lasting: one whose grant ends, one whose grant hasn't started, one whose Root account is off.
const in30 = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date(Date.now() + 30 * 86_400_000));
const tempSec = await rootUser("tempsec");
const tempGrant = await grant(sec, tempSec, "dpms_super_admin", "GROUP", group, { validTo: in30 });
const futureSec = await rootUser("futuresec");
await grant(sec, futureSec, "dpms_super_admin", "GROUP", group, { validFrom: tomorrow });
const offSec = await rootUser("offsec");
await grant(sec, offSec, "dpms_super_admin", "GROUP", group);
await AdminUser.updateOne({ _id: offSec.id }, { $set: { status: "inactive" } });
eq("with two lasting security admins, one may revoke the other", (await call("sec2", "POST", `/security/grants/${lastSec._id}/revoke`, { reason: "Handing over" })).status, 200);
eq("but the last lasting one can't be removed, though one that expires, one not yet started and a deactivated one remain", (await call("sec2", "POST", `/security/grants/${sec2Grant._id}/revoke`, { reason: "Leaving myself" })).status, 409);
eq("a temporary admin may be removed while a lasting one remains", (await call("sec2", "POST", `/security/grants/${tempGrant._id}/revoke`, { reason: "Temporary cover ended" })).status, 200);
const superNow = await role("dpms_super_admin");
eq("nor emptied out by taking security.manage from the role", (await call("sec2", "PUT", `/security/roles/${superNow._id}`, { name: superNow.name, description: "", permissions: superNow.permissions.filter((p) => p !== "security.manage"), scopes: superNow.scopes, expected_revision: superNow.revision })).status, 409);
eq("nor by archiving the role", (await call("sec2", "POST", `/security/roles/${superNow._id}/archive`, { reason: "Tidying up" })).status, 409);
const sec3 = await rootUser("sec3");
const sec3Grant = await grant(sec2, sec3, "dpms_super_admin", "GROUP", group);
const race = await Promise.all([
  call("sec2", "POST", `/security/grants/${sec3Grant._id}/revoke`, { reason: "Race one" }),
  call("sec3", "POST", `/security/grants/${sec2Grant._id}/revoke`, { reason: "Race two" }),
]);
check("two admins revoking each other at once never leave nobody", race.filter((r) => r.status === 200).length <= 1 && (await authz.listGrants()).some((g) => g.status === "active" && g.roleKey === "dpms_super_admin"), race.map((r) => r.status).join(","));

step("15. Concurrent changes");
const hr = await role("hr_admin");
const sameTime = await Promise.all([1, 2].map((i) => call("sec2", "PUT", `/security/roles/${hr._id}`, { name: hr.name, description: `Edit ${i}`, permissions: hr.permissions, scopes: hr.scopes, expected_revision: hr.revision }).catch(() => ({ status: 0 }))));
const liveSec = (await authz.listGrants()).find((g) => g.status === "active" && g.roleKey === "dpms_super_admin")!.principalEmail.replace("@e2e-test.com", "");
// Whoever is still a security admin after the race in step 14 makes the edits; sec2's pair counts if sec2 still could.
const sec2Could = sameTime.some((r) => r.status !== 403);
const sameTime2 = sec2Could ? sameTime : await Promise.all([1, 2].map((i) => call(liveSec, "PUT", `/security/roles/${hr._id}`, { name: hr.name, description: `Edit ${i}`, permissions: hr.permissions, scopes: hr.scopes, expected_revision: hr.revision })));
check("two edits of one role at once: one wins, one is told to reload", JSON.stringify(sameTime2.map((r) => r.status).sort()) === "[200,409]", JSON.stringify(sameTime2.map((r) => [r.status, (r as Res).body?.message])));
const twin = await rootUser("twin");
const twins = await Promise.all([1, 2].map(() => call(liveSec, "POST", "/security/grants", { principal: twin.id, role: hodRole, scope_type: "DEPARTMENT", scope: String(sales._id), valid_from: today, reason: "Double click" })));
eq("the same grant twice at once: one is made", twins.map((r) => r.status).sort(), [201, 409]);

step("16. Derived teams stay off");
eq("a team id derived from a name can't be granted", (await call(liveSec, "POST", "/security/grants", { principal: users.nobody.id, role: String((await role("team_manager"))._id), scope_type: "TEAM", scope: String(south._id), reason: "Team access" })).status, 422);
const mgr2 = await rootUser("mgr2");
await M.DpmsGrant.create({ tenant: T, principal: mgr2.id, principalEmail: mgr2.email, role: (await role("team_manager"))._id, roleKey: "team_manager", scopeType: "TEAM", scope: south._id, validFrom: longAgo, reason: "Written straight to the database", grantedByEmail: "test" });
eq("a derived-team grant that reached the database anyway grants nothing", (await call("mgr2", "GET", "/employees")).status, 403);
eq("there is no switch to allow them", [E.derivedTeamsAllowed(), (process.env.DPMS_ALLOW_DERIVED_TEAM_SCOPES = "true", E.derivedTeamsAllowed())], [false, false]);
delete process.env.DPMS_ALLOW_DERIVED_TEAM_SCOPES;

step("17. Audit history of access");
const trail = await M.DpmsAudit.find({ entityType: { $in: ["grant", "role", "security"] } }).lean();
const acts = new Set(trail.map((a) => a.action));
for (const a of ["grant.created", "grant.revoked", "grant.history_approved", "role.created", "role.updated", "security.denied", "identity.verified", "security.mode_changed"]) check(`"${a}" is recorded`, acts.has(a));
check("a refused self-grant is recorded with who tried", trail.some((a) => a.action === "security.denied" && (a.after as { attempted?: string })?.attempted === "grant.self" && a.actorLabel === sec.email));
check("an escalation attempt is recorded with what was missing", trail.some((a) => (a.after as { attempted?: string; missing?: string })?.attempted === "grant.escalation" && /kpi.manage/.test((a.after as { missing?: string }).missing ?? "")));
check("every grant records who granted it and why", (await M.DpmsGrant.find({}).lean()).every((g) => !!g.grantedByEmail && g.reason.length >= 5));
check("audit entries can't be edited", await (async () => { try { await M.DpmsAudit.updateOne({ _id: trail[0]._id }, { $set: { action: "x" } }); return false; } catch { return true; } })());
check("or deleted", await (async () => { try { await M.DpmsAudit.deleteMany({ entityType: "grant" }); return false; } catch { return true; } })());
check("and grants can't be deleted", await (async () => { try { await M.DpmsGrant.deleteMany({}); return false; } catch { return true; } })());
const secAudit = await call(liveSec, "GET", "/audit-events?entity_type=grant");
check("group security admins read the access history", secAudit.status === 200 && ((secAudit.body?.data as { items: unknown[] }).items.length > 5));
eq("a company auditor doesn't see grant history (group-wide)", ((await call("auditora", "GET", "/audit-events?entity_type=grant")).body?.data as { items: unknown[] }).items.length, 0);

step("18. Viewing as somebody else (A2)");
users.imp = { id: coAdminA.id, email: coAdminA.email, token: signAccessToken({ adminId: coAdminA.id, email: coAdminA.email, role: "member", impersonatedBy: { id: users.rootadmin.id, email: users.rootadmin.email } } as never) };
eq("reading works with the viewed person's access", (await call("imp", "GET", "/overview")).status, 200);
check("…and is recorded with both names", !!(await M.DpmsAudit.exists({ action: "security.impersonated_access", actorLabel: `${users.rootadmin.email} (viewing as ${coAdminA.email})` })));
eq("nothing can be changed (a settings draft)", (await call("imp", "POST", "/settings/versions", { scope_type: "COMPANY", scope: String(coA._id) })).status, 403);
eq("nor access granted", (await call("imp", "POST", "/security/grants", { principal: users.nobody.id, role: hrRole, scope_type: "DEPARTMENT", scope: String(itDept._id), reason: "As somebody else" })).status, 403);
eq("nor anything exported", (await call("imp", "GET", "/employees/export")).status, 403);
check("each refusal is recorded too", (await M.DpmsAudit.countDocuments({ action: "security.impersonation_refused" })) === 3);

step("19. No accidental change of mode (A6)");
process.env.DPMS_AUTHZ_MODE = "grant";
eq("a misspelt mode refuses every request rather than guess", [(await call("coadmina", "GET", "/overview")).status, (await call("rootadmin", "GET", "/overview")).status], [503, 503]);
process.env.DPMS_AUTHZ_MODE = "root_only";
eq("a server set to root_only while DPMS was switched to grants refuses everything, root admins included", [(await call("coadmina", "GET", "/overview")).status, (await call("rootadmin", "GET", "/overview")).status], [503, 503]);
delete process.env.DPMS_AUTHZ_MODE;
eq("with the setting removed, the recorded mode (grants) still applies: no fallback to root_only", [(await call("coadmina", "GET", "/overview")).status, (await call("rootadmin", "GET", "/overview")).status], [200, 403]);
process.env.DPMS_AUTHZ_MODE = "grants";
eq("the mode can't be recorded without a reason", await authz.setAuthzMode("root_only", "the check", "short").then(() => "set", (e) => (e as { statusCode?: number }).statusCode), 422);

step("20. Scoped audit records (A7)");
const auditorB = await rootUser("auditorb");
await authz.createGrant(await accOf(users[liveSec]), { principal: auditorB.id, role: String((await role("auditor"))._id), scopeType: "COMPANY", scope: String(coB._id), reason: "Bangalore auditor" });
const entry = (at: string, before: Record<string, unknown>, after: Record<string, unknown>) => M.DpmsAudit.create({
  tenant: T, actor: null, actorLabel: "system", action: "employee.updated", entityType: "employee", entityId: String(eve._id), before, after, reason: "", correlationId: "", at: new Date(at),
});
await entry("2026-05-01T08:00:00Z", { managerSourceId: null }, { managerSourceId: "dan" });          // in Academy, managed from Bangalore
await entry("2026-06-15T08:00:00Z", { company: String(coA._id) }, { company: String(coB._id) });  // after her move
type AuditItems = { items: { at: string; changes: { field: string; before: unknown; after: unknown }[] }[] };
const eveAudit = async (who: string) => ((await call(who, "GET", "/audit-events?entity_type=employee")).body?.data as AuditItems).items;
const forA = await eveAudit("auditora");
eq("Academy's auditor sees the entry from when she was in Academy, not the one after she left", forA.map((a) => a.at.slice(0, 10)), ["2026-05-01"]);
eq("…and her Bangalore manager's name is withheld", forA[0]?.changes.find((c) => c.field === "managerSourceId")?.after, "(outside your access)");
const forB = await eveAudit("auditorb");
eq("Bangalore's auditor sees only the entry from after she arrived", forB.map((a) => a.at.slice(0, 10)), ["2026-06-15"]);
eq("…with her former company withheld and the new one named", [forB[0]?.changes[0]?.before, forB[0]?.changes[0]?.after], ["(outside your access)", "Bangalore"]);
const forGroup = await eveAudit("grp");
eq("a group-wide auditor sees both, unredacted", [forGroup.length, forGroup.find((a) => a.at.startsWith("2026-06"))?.changes[0]?.before], [2, "Academy"]);
const pageAudit = ((await call("auditora", "GET", `/employees/${eve._id}`)).body?.data as { audit: { at: string }[] }).audit;
eq("her page applies the same rule for Academy's auditor", pageAudit.map((a) => a.at.slice(0, 10)), ["2026-05-01"]);

step("21. Email changes and reuse can't carry an identity (A1)");
await AdminUser.updateOne({ _id: empAli.id }, { $set: { email: "ali.renamed@e2e-test.com" } });
const meRenamed = await me("ali");
eq("after Ali's Root email changes, the link stops counting until verified again", [meRenamed.principal.employee, /changed after/.test(meRenamed.principal.identityNote)], [null, true]);
eq("…so the self grant reaches nobody", await names("ali"), []);
await rootUser("ali2", "member", "ali@e2e-test.com");
const meReuse = await me("ali2");
eq("a new Root account given Ali's old email isn't Ali, and isn't even offered as Ali", [meReuse.principal.employee, meReuse.principal.suggested], [null, null]);
await AdminUser.updateOne({ _id: users.ali2.id }, { $set: { email: "ali2@e2e-test.com" } });
await AdminUser.updateOne({ _id: empAli.id }, { $set: { email: "ali@e2e-test.com" } });
eq("with the verified email back, the link holds again", (await me("ali")).principal.employee?.hrmsId, "ali");
const aliLink = (await authz.listIdentityLinks()).find((l) => l.hrmsId === "ali")!;
check("a link can't be edited to point elsewhere", await (async () => { try { await M.DpmsIdentityLink.updateOne({ _id: aliLink._id }, { $set: { employee: bea._id } }); return false; } catch { return true; } })());
eq("removing a link needs a reason", (await call(liveSec, "POST", `/security/identity-links/${aliLink._id}/remove`, { reason: "" })).status, 422);
eq("removed", (await call(liveSec, "POST", `/security/identity-links/${aliLink._id}/remove`, { reason: "Left the company" })).status, 200);
eq("after removal Ali is nobody in HRMS terms", [(await me("ali")).principal.employee, await names("ali")], [null, []]);

step("22. Root-only mode is unchanged");
await authz.setAuthzMode("root_only", "the check", "Back to root-only for the check");
process.env.DPMS_AUTHZ_MODE = "root_only";
eq("in root_only mode a member with grants is refused, as before Task 03", (await call("coadmina", "GET", "/overview")).status, 403);
eq("and a root admin passes every check", [(await call("rootadmin", "GET", "/overview")).status, (await call("rootadmin", "GET", `/employees/${dan._id}`)).status], [200, 200]);
await authz.setAuthzMode("grants", "the check", "Grants again for the check");
process.env.DPMS_AUTHZ_MODE = "grants";
eq("in grants mode a root admin with no grant has nothing", (await call("rootadmin", "GET", "/overview")).status, 403);

server.close();
void DEFAULT_POLICY;
await mongoose.disconnect();
console.log(`\n${failures ? `\x1b[31m${failures} of ${checks} checks failed\x1b[0m` : `\x1b[32mAll ${checks} checks passed\x1b[0m`}`);
process.exit(failures ? 1 : 0);
