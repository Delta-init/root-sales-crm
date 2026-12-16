/**
 * Checks who may open what, now that ordinary staff sign in here.
 *
 * The portal was a control tower: a handful of super admins, each able to open
 * everything, and nothing to decide. Once a rep signs in, two things have to be
 * true and neither is obvious from reading the code:
 *
 *   1. A member opens exactly what somebody wrote an access row for. A Banglore
 *      rep turning up in Delta's CRM is the failure this exists to prevent, and
 *      it would not announce itself — they would simply be in there.
 *   2. A member arrives as themselves. Every launch used to carry the org's
 *      shared service account, which is right for an administrator and wrong
 *      for a rep: their records would belong to "Root Admin" and the CRM would
 *      not know who had been in it.
 *
 * Since a member's launch asks the system itself whether they have an account
 * there (83238dc), the systems are a stand-in here, answering /service/user.
 *
 * Run by access-check.sh. Scratch database only, and none of the real settings.
 */
import { createServer } from "node:http";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(e2e|scratch)/.test(uri)) {
  // Not echoed: it may be the real one, password and all.
  console.error("Refusing to run: MONGODB_URI must be a scratch database on 127.0.0.1. Run ./scripts/access-check.sh.");
  process.exit(1);
}
/*
 * backend/.env names the real systems, and run from the repo folder bun loads it
 * by itself. Anything that can reach somewhere is set by the fixtures below, so
 * finding one already set means the real settings are in: refuse, naming only
 * the variables.
 */
const live = Object.entries(process.env)
  .filter(([k, v]) => (v ?? "").trim() !== ""
    && (/_(API_URL|APP_URL|SSO_SECRET|MONGODB_URI|SERVICE_EMAIL)$/.test(k) || /^SMTP_(HOST|USER|PASS)$/.test(k)))
  .map(([k]) => k);
if (live.length) {
  console.error(`Refusing to run: real settings are loaded (${live.join(", ")}). Run ./scripts/access-check.sh, which starts from a folder with no .env.`);
  process.exit(1);
}
const STANDIN_PORT = Number(process.env.E2E_STANDIN_PORT);
if (!STANDIN_PORT) {
  console.error("Refusing to run: E2E_STANDIN_PORT is not set. Run ./scripts/access-check.sh.");
  process.exit(1);
}

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
function step(n: string) { console.log(`\n\x1b[1m${n}\x1b[0m`); }

await mongoose.connect(uri);
await mongoose.connection.dropDatabase();

const { AdminUser } = await import("../models/AdminUser.js");
const { Organization } = await import("../models/Organization.js");
const { Access } = await import("../models/Access.js");
const { accessService } = await import("../services/accessService.js");
const { ssoService } = await import("../services/ssoService.js");
const { SsoToken } = await import("../models/SsoToken.js");

/*
 * The systems, as one stand-in: each answers /service/user?email= with whether
 * that person has an account there, the way the real ones do, and only to its
 * own secret. `accounts` is what each holds; one in `silent` does not answer.
 */
const REP = "rep@e2e-test.com";
const accounts: Record<string, Record<string, string>> = {
  banglore: { [REP]: "active" },
  hrms: { [REP]: "active" },
};
const silent = new Set<string>();
const asked: { code: string; email: string }[] = [];
/* Accounts the portal created through /service/provision-user, as each system would. */
const provisions: { code: string; email: string; name: string; role: string }[] = [];
const standin = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const code = url.pathname.split("/")[1] ?? "";
  const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (String(req.headers["x-portal-secret"] ?? "") !== `secret-for-${code}`) return send(401, { success: false, message: "Bad secret" });
  if (url.pathname === `/${code}/api/v1/service/provision-user` && req.method === "POST") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}") as { email?: string; name?: string; role?: string };
    const email = String(body.email ?? "").toLowerCase();
    provisions.push({ code, email, name: String(body.name ?? ""), role: String(body.role ?? "") });
    if (accounts[code]?.[email]) return send(200, { success: true, data: { created: false, userId: "x", detail: `${email} already here` } });
    (accounts[code] ??= {})[email] = "active";
    return send(200, { success: true, data: { created: true, userId: "new", detail: `Created ${email} as ${body.role}` } });
  }
  if (url.pathname !== `/${code}/api/v1/service/user`) return send(404, { success: false, message: "Route not found" });
  if (silent.has(code)) { req.socket.destroy(); return; }
  const email = (url.searchParams.get("email") ?? "").toLowerCase();
  asked.push({ code, email });
  const status = accounts[code]?.[email];
  send(200, { success: true, data: { exists: Boolean(status), inOrganization: Boolean(status), status: status ?? "", membershipStatus: null } });
});
await new Promise<void>((ok) => standin.listen(STANDIN_PORT, "127.0.0.1", ok));

/** The three CRMs, the two finance organizations and HRMS. */
const targets = [
  { code: "delta", kind: "crm", name: "Delta CRM" },
  { code: "banglore", kind: "crm", name: "Banglore CRM" },
  { code: "draw", kind: "crm", name: "Draw CRM" },
  { code: "finance-hq", kind: "finance", name: "Delta HQ Finance" },
  { code: "finance-banglore", kind: "finance", name: "Banglore Finance" },
  { code: "hrms", kind: "hrms", name: "Delta HRMS" },
] as const;

for (const t of targets) {
  /*
   * How to reach it lives in the environment, so the fixtures set it there.
   * That is the point of the change: there is nowhere else to put it.
   */
  const key = t.code.toUpperCase().replace(/-/g, "_");
  process.env[`${key}_APP_URL`] = `https://${t.code}.example.com`;
  // Asked at launch, so the stand-in: never a real system, never a made-up host somewhere.
  process.env[`${key}_API_URL`] = `http://127.0.0.1:${STANDIN_PORT}/${t.code}/api/v1`;
  process.env[`${key}_SSO_SECRET`] = `secret-for-${t.code}`;
  process.env[`${key}_SERVICE_EMAIL`] = "root@deltainstitutions.com";

  await Organization.create({
    code: t.code, kind: t.kind, name: t.name,
    timezone: "Asia/Dubai", currency: "AED", fxToBase: 1,
    isActive: true,
  });
}

const root = await AdminUser.create({
  name: "Root Admin", email: "root@e2e-test.com", password: "Password123!",
  role: "root_admin", status: "active",
});
const rep = await AdminUser.create({
  name: "Banglore Rep", email: "rep@e2e-test.com", password: "Password123!",
  role: "member", status: "active",
});
const viewer = await AdminUser.create({
  name: "Head Office", email: "viewer@e2e-test.com", password: "Password123!",
  role: "viewer", status: "active",
});

const session = (u: { _id: unknown; email: string; role: string }) =>
  ({ adminId: String(u._id), email: u.email, role: u.role }) as never;

step("Giving a rep exactly what they should have");
{
  await accessService.grant({
    userId: String(rep._id), target: "banglore",
    roleInTarget: "BDE", grantedBy: String(root._id),
  });
  await accessService.grant({
    userId: String(rep._id), target: "hrms",
    roleInTarget: "employee", grantedBy: String(root._id),
  });

  const mine = await accessService.listFor(String(rep._id));
  check("they hold two doors", mine.length === 2, `${mine.length}`);
  check("...their own CRM", mine.some((a) => a.target === "banglore"));
  check("...and HRMS, which everybody gets", mine.some((a) => a.target === "hrms"));

  // Granting the same door twice is the same grant.
  await accessService.grant({
    userId: String(rep._id), target: "banglore",
    roleInTarget: "BDE", grantedBy: String(root._id),
  });
  check("granting twice does not make a second row",
    (await Access.countDocuments({ user: rep._id, target: "banglore" })) === 1);
}

step("Letting them through their own door, and no other");
{
  const ok = await ssoService.launch(session(rep), "banglore", "127.0.0.1");
  check("a rep opens their own CRM", Boolean(ok.url), "no url");
  check("...once the CRM itself says they have an account there",
    asked.some((a) => a.code === "banglore" && a.email === REP), JSON.stringify(asked));

  const minted = await SsoToken.findOne({ org: "banglore" }).sort({ createdAt: -1 });
  // The point of the whole change: they arrive as themselves.
  check("...arriving as themselves, not the service account",
    minted?.subjectEmail === REP, `subject=${minted?.subjectEmail}`);
  check("...under their own name", minted?.subjectName === "Banglore Rep", `name=${minted?.subjectName}`);

  let refused = "";
  try { await ssoService.launch(session(rep), "delta", "127.0.0.1"); }
  catch (e) { refused = (e as Error).message; }
  check("a Banglore rep cannot open Delta's CRM, where they have no account",
    /do not have an account in Delta CRM/i.test(refused), `"${refused}"`);

  let noFinance = "";
  try { await ssoService.launch(session(rep), "finance-hq", "127.0.0.1"); }
  catch (e) { noFinance = (e as Error).message; }
  check("...nor finance", /do not have an account/i.test(noFinance), `"${noFinance}"`);

  const hr = await ssoService.launch(session(rep), "hrms", "127.0.0.1");
  check("...but does reach HRMS", Boolean(hr.url), "no url");
}

step("Root admins go in as themselves, and get an account where they have none");
{
  const before = asked.length;
  const anywhere = await ssoService.launch(session(root), "draw", "127.0.0.1");
  check("a root admin still opens anything, with no rows at all", Boolean(anywhere.url));
  const minted = await SsoToken.findOne({ org: "draw" }).sort({ createdAt: -1 });
  check("...as themselves now, not the shared service account",
    minted?.subjectEmail === root.email, `subject=${minted?.subjectEmail}`);
  check("...under their own name", minted?.subjectName === "Root Admin", `name=${minted?.subjectName}`);
  const firstMade = provisions.filter((p) => p.code === "draw" && p.email === root.email);
  check("having no account in Draw, one was created there first",
    firstMade.length === 1 && firstMade[0].role === "Super Admin", JSON.stringify(firstMade));
  check("...and the launch says so", anywhere.provisioned?.role === "Super Admin", JSON.stringify(anywhere.provisioned));
  check("...after asking Draw whether they had one", asked.slice(before).some((a) => a.code === "draw" && a.email === root.email), JSON.stringify(asked.slice(before)));

  const again = await ssoService.launch(session(root), "draw", "127.0.0.1");
  check("the second time, nothing is created", !again.provisioned
    && provisions.filter((p) => p.code === "draw" && p.email === root.email).length === 1, JSON.stringify(provisions));

  accounts.banglore[root.email] = "active";
  const own = await ssoService.launch(session(root), "banglore", "127.0.0.1");
  check("an account they already have is used as it is, never re-made or raised",
    !own.provisioned && !provisions.some((p) => p.code === "banglore" && p.email === root.email), JSON.stringify(provisions));

  const fin = await ssoService.launch(session(root), "finance-banglore", "127.0.0.1");
  check("in finance they are made its organization admin, the most finance lets a portal give",
    fin.provisioned?.role === "admin", JSON.stringify(fin.provisioned));

  process.env.HRMS_ROOT_ADMIN_ROLE = "HR Director";
  const hr = await ssoService.launch(session(root), "hrms", "127.0.0.1");
  check("{CODE}_ROOT_ADMIN_ROLE chooses the role instead", hr.provisioned?.role === "HR Director", JSON.stringify(hr.provisioned));
  delete process.env.HRMS_ROOT_ADMIN_ROLE;

  accounts.delta = { ...(accounts.delta ?? {}), [root.email]: "inactive" };
  let switchedOff = "";
  try { await ssoService.launch(session(root), "delta", "127.0.0.1"); }
  catch (e) { switchedOff = (e as Error).message; }
  check("an account switched off in that system stays off, even for a root admin",
    /is inactive/i.test(switchedOff) && !provisions.some((p) => p.code === "delta" && p.email === root.email), `"${switchedOff}"`);
  delete accounts.delta[root.email];

  const repBefore = provisions.length;
  let repNoAccount = "";
  try { await ssoService.launch(session(rep), "draw", "127.0.0.1"); }
  catch (e) { repNoAccount = (e as Error).message; }
  check("a member with no account is still refused, and nothing is created for them",
    /do not have an account/i.test(repNoAccount) && provisions.length === repBefore, `"${repNoAccount}"`);

  const viewerBefore = asked.length;
  let viewerRefused = "";
  try { await ssoService.launch(session(viewer), "delta", "127.0.0.1"); }
  catch (e) { viewerRefused = (e as Error).message; }
  check("a viewer opens nothing", /cannot open these systems/i.test(viewerRefused), `"${viewerRefused}"`);
  check("...without Root asking the system anything", asked.length === viewerBefore, JSON.stringify(asked.slice(viewerBefore)));
}

step("Closing a door");
{
  /*
   * Since 83238dc the door is the system's own answer, asked at each launch:
   * somebody with an account in a CRM can sign into it with their own password
   * anyway. Root's access row still decides provisioning and the users screen.
   */
  await accessService.revoke(String(rep._id), "banglore");
  check("revoking takes the access row away",
    (await Access.countDocuments({ user: rep._id, target: "banglore" })) === 0);
  const still = await ssoService.launch(session(rep), "banglore", "127.0.0.1");
  check("...while somebody who still has an account there opens it, as their password would", Boolean(still.url));

  accounts.banglore![REP] = "inactive";
  let switchedOff = "";
  try { await ssoService.launch(session(rep), "banglore", "127.0.0.1"); }
  catch (e) { switchedOff = (e as Error).message; }
  check("an account switched off in the CRM shuts the door on the next click",
    /account in Banglore CRM is inactive/i.test(switchedOff), `"${switchedOff}"`);

  delete accounts.banglore![REP];
  let removed = "";
  try { await ssoService.launch(session(rep), "banglore", "127.0.0.1"); }
  catch (e) { removed = (e as Error).message; }
  check("...and one removed there", /do not have an account in Banglore CRM/i.test(removed), `"${removed}"`);

  accounts.banglore![REP] = "active";
  silent.add("banglore");
  let unanswered = "";
  try { await ssoService.launch(session(rep), "banglore", "127.0.0.1"); }
  catch (e) { unanswered = (e as Error).message; }
  silent.delete("banglore");
  check("a CRM that does not answer: refused, not opened", /could not be reached/i.test(unanswered), `"${unanswered}"`);

  // Deactivating somebody has to lock every door, not only the password one.
  await accessService.grant({
    userId: String(rep._id), target: "banglore",
    roleInTarget: "BDE", grantedBy: String(root._id),
  });
  await AdminUser.updateOne({ _id: rep._id }, { $set: { status: "inactive" } });
  const beforeDeactivated = asked.length;
  let deactivated = "";
  try { await ssoService.launch(session(rep), "banglore", "127.0.0.1"); }
  catch (e) { deactivated = (e as Error).message; }
  check("a deactivated account opens nothing, whatever the CRM says",
    /deactivated/i.test(deactivated) && asked.length === beforeDeactivated, `"${deactivated}"`);
}

step("Granting and revoking, as the screen does it");
{
  const { record } = await import("../services/auditService.js");
  const { AuditLog } = await import("../models/AuditLog.js");

  // The audit entries the controller writes. Checked here because the enums
  // they must satisfy are a runtime check that no typecheck would catch — a
  // missing value fails only when somebody actually grants something.
  const req = {
    admin: { adminId: String(root._id), email: root.email },
    headers: {}, ip: "127.0.0.1", socket: {}, get: () => "",
  } as never;
  await record(req, "access_granted", {
    adminId: String(root._id), adminEmail: root.email, org: null,
    detail: "Granted rep@e2e-test.com access to Banglore CRM as BDE",
  });
  await record(req, "access_revoked", {
    adminId: String(root._id), adminEmail: root.email, org: null,
    detail: "Revoked rep@e2e-test.com's access to banglore",
  });
  await record(req, "portal_role_changed", {
    adminId: String(root._id), adminEmail: root.email, org: null,
    detail: "Set rep@e2e-test.com to member",
  });
  check("a grant is written to the audit log", (await AuditLog.countDocuments({ action: "access_granted" })) === 1);
  check("...a revoke too", (await AuditLog.countDocuments({ action: "access_revoked" })) === 1);
  check("...and a change of portal role", (await AuditLog.countDocuments({ action: "portal_role_changed" })) === 1);

  // A launch into finance has to be loggable, or every launch there throws.
  await record(req, "sso_launch", {
    adminId: String(root._id), adminEmail: root.email, org: "finance-hq",
    detail: "Launched into Delta HQ Finance",
  });
  check("a launch into finance can be logged", (await AuditLog.countDocuments({ org: "finance-hq" })) === 1);
}

step("Keeping the registry's secrets out of the screen");
{
  const { orgService } = await import("../services/orgService.js");

  // The six targets are seeded above, so this exercises registering one from
  // scratch: the codes are a fixed list, and configuring the known systems is
  // what the screen is for rather than inventing new ones.
  await Organization.deleteOne({ code: "finance-hq" });

  /*
   * How a system is reached comes from the environment now, so the test sets
   * it there — which is also the only way to set it.
   */
  process.env.FINANCE_HQ_APP_URL = "https://finance.example.com";
  process.env.FINANCE_HQ_API_URL = "https://api-finance.example.com";
  process.env.FINANCE_HQ_MONGODB_URI = "mongodb://secret:hunter2@db.example.com/finance";
  process.env.FINANCE_HQ_SSO_SECRET = "a-very-secret-value";
  process.env.FINANCE_HQ_SERVICE_EMAIL = "root@deltainstitutions.com";

  const made = await orgService.create({
    code: "finance-hq", kind: "finance", name: "Delta HQ Finance",
    timezone: "Asia/Dubai", currency: "AED", fxToBase: 1,
    // Posted on purpose: a screen must not be able to put these in the
    // database and create a second source of truth.
    mongoUri: "mongodb://posted:should-not-store@example.com/x",
    ssoSecret: "posted-should-not-store",
  });
  check("a target can be registered", made.code === "finance-hq", `got ${made.code}`);
  check("...and is reported as a finance system", made.kind === "finance", `kind=${made.kind}`);

  const stored = await Organization.findOne({ code: "finance-hq" }).lean() as Record<string, unknown>;
  check("a secret posted to the registry is not stored",
    !JSON.stringify(stored).includes("should-not-store"), "it was written to the database");
  check("...and neither is an address",
    stored["apiUrl"] === undefined, `got ${String(stored["apiUrl"])}`);

  // The whole point of the admin serializer.
  const asJson = JSON.stringify(made);
  check("the connection string never reaches the screen", !asJson.includes("hunter2"), "it leaked");
  check("...nor the SSO secret", !asJson.includes("a-very-secret-value"), "it leaked");
  check("...but the screen can tell they are set", made.hasMongoUri && made.hasSsoSecret);
  check("...and the address, which is not a secret, is shown",
    made.apiUrl === "https://api-finance.example.com", `got ${made.apiUrl}`);
  check("...and it names the variables behind it",
    made.envPrefix === "FINANCE_HQ", `got ${made.envPrefix}`);

  const rows = await orgService.listAll();
  check("the registry lists it", rows.some((r) => r.code === "finance-hq"));
  check("...with no secrets in the list either",
    !JSON.stringify(rows).includes("hunter2"), "a secret leaked into the list");

  // Unsetting a variable must show up, rather than the last known value
  // continuing to be reported from somewhere.
  delete process.env.FINANCE_HQ_SSO_SECRET;
  const afterUnset = (await orgService.listAll()).find((r) => r.code === "finance-hq");
  check("removing a variable is noticed at once", afterUnset?.hasSsoSecret === false);
  check("...and the missing one is named",
    afterUnset?.missing.includes("FINANCE_HQ_SSO_SECRET") === true,
    `got ${afterUnset?.missing.join(", ")}`);
  process.env.FINANCE_HQ_SSO_SECRET = "a-very-secret-value";

  const renamed = await orgService.update("finance-hq", { name: "Delta HQ Accounts" });
  check("renaming leaves the configuration alone", renamed.hasMongoUri && renamed.hasSsoSecret);
  check("...and takes the new name", renamed.name === "Delta HQ Accounts", `got ${renamed.name}`);

  let dupe = "";
  try { await orgService.create({ code: "finance-hq", name: "Again" }); }
  catch (e) { dupe = (e as Error).message; }
  check("registering the same code twice is refused", /already registered/i.test(dupe), `"${dupe}"`);

  // The code is what access rows and audit entries point at by string.
  await orgService.update("finance-hq", { code: "something-else" } as never);
  const after = (await orgService.listAll()).find((r) => r.name === "Delta HQ Accounts");
  check("the code cannot be changed out from under the access rows",
    after?.code === "finance-hq", `got ${after?.code}`);

  let unknown = "";
  try { await orgService.update("no-such-target", { name: "x" }); }
  catch (e) { unknown = (e as Error).message; }
  check("editing something unregistered is refused", /unknown target/i.test(unknown), `"${unknown}"`);
}

step("Switching somebody off, and removing them");
{
  const { Access } = await import("../models/Access.js");
  const { AuditLog } = await import("../models/AuditLog.js");

  /* The audit actions are a Mongoose enum, invisible to the compiler — the
     type and the schema are two lists that have to agree, and only one of
     them complains. */
  for (const action of ["account_deactivated", "account_deleted"] as const) {
    let why = "";
    try {
      await AuditLog.create({
        action, adminEmail: "probe@example.com", detail: "probe", org: null,
      });
    } catch (e) { why = (e as Error).message; }
    check(`the audit log accepts ${action}`, why === "", why);
  }
  await AuditLog.deleteMany({ detail: "probe" });

  const victim = await AdminUser.create({
    name: "Leaver", email: "leaver@example.com",
    password: "Password123!", role: "member", status: "active",
  });
  await Access.create({
    user: victim._id, target: "banglore", roleInTarget: "BDE", grantedBy: victim._id,
  });

  /* Deactivating is what closing somebody's access means in practice: SSO
     refuses an inactive account, so every door shuts at once. */
  victim.status = "inactive";
  await victim.save();
  const { ssoService } = await import("../services/ssoService.js");
  let refused = "";
  try {
    await ssoService.launch(
      { adminId: String(victim._id), email: victim.email, role: "member" },
      "banglore", "1.2.3.4",
    );
  } catch (e) { refused = (e as Error).message; }
  check("a deactivated person cannot launch anything", refused !== "", refused || "it was allowed");

  /* Deleting takes the grants with it — a grant naming nobody is a row that
     cannot be read or revoked. */
  await Access.deleteMany({ user: victim._id });
  await AdminUser.deleteOne({ _id: victim._id });
  check("their grants go with them",
    (await Access.countDocuments({ user: victim._id })) === 0);
  check("...and so do they",
    (await AdminUser.findById(victim._id)) === null);
}

step("Doing it to several people at once");
{
  const { setStatusMany, deleteMany } = await import("../controllers/accessController.js");

  /* The controllers want an Express request and response. Only the few
     fields they actually touch are supplied — enough to exercise the
     decisions, which is the part worth testing. */
  /* A member, not a root admin, so the self-guard cannot quietly satisfy the
     last-root-admin check on its behalf. The route requires a root admin;
     these calls go straight to the controller, which is the part under test. */
  const actor = await AdminUser.create({
    name: "Acting Admin", email: "acting@example.com",
    password: "Password123!", role: "member", status: "active",
  });
  const run = async (fn: unknown, body: Record<string, unknown>) => {
    let payload: Record<string, unknown> = {};
    const req = {
      body,
      admin: { adminId: String(actor._id), email: actor.email, role: "root_admin" },
      headers: {}, ip: "1.2.3.4", get: () => undefined,
      // record() reads the client address off the socket.
      socket: { remoteAddress: "1.2.3.4" },
    };
    const res = {
      status: () => res,
      json: (b: Record<string, unknown>) => { payload = b; return res; },
    };
    await (fn as (a: unknown, b: unknown, c: unknown) => Promise<void>)(req, res, (e: unknown) => { throw e; });
    return payload;
  };

  /*
   * The case this exists for: deactivating every root admin in one action.
   *
   * Counting once before the loop would pass — each of them has a colleague
   * at the moment the request arrives — and would end with nobody able to
   * administer access at all.
   */
  const a = await AdminUser.create({
    name: "Root A", email: "root-a@example.com",
    password: "Password123!", role: "root_admin", status: "active",
  });
  const b = await AdminUser.create({
    name: "Root B", email: "root-b@example.com",
    password: "Password123!", role: "root_admin", status: "active",
  });

  /* A and B are now the only root admins. Switching both off in one action
     must leave one standing: the first passes because the second is still
     active, and the second must then be refused — which only happens if the
     count is taken again rather than once before the loop. */
  /* Earlier steps left root admins of their own behind; park them so A and B
     really are the only two and the scenario is the one being described. */
  await AdminUser.updateMany(
    { role: "root_admin", _id: { $nin: [a._id, b._id] } },
    { $set: { status: "inactive" } },
  );

  const beforeCount = await AdminUser.countDocuments({ role: "root_admin", status: "active" });
  check("the two of them are the only root admins", beforeCount === 2, `${beforeCount}`);

  const bulk = await run(setStatusMany, {
    userIds: [String(a._id), String(b._id)], status: "inactive",
  }) as { data?: { done?: string[]; skipped?: { why: string }[] } };

  const stillOn = await AdminUser.countDocuments({ role: "root_admin", status: "active" });
  check("bulk deactivation cannot switch off every root admin", stillOn === 1, `${stillOn} left active`);
  check("...and says which one it would not touch",
    bulk.data?.skipped?.some((x) => /last active root admin/i.test(x.why)) === true,
    JSON.stringify(bulk.data?.skipped));

  await run(setStatusMany, { userIds: [String(actor._id)], status: "inactive" });
  check("...and never the person doing it",
    (await AdminUser.findById(actor._id))?.status === "active");

  /* Ordinary members go through, and their grants with them. */
  const { Access } = await import("../models/Access.js");
  const m1 = await AdminUser.create({ name: "M1", email: "m1@example.com", password: "Password123!", role: "member", status: "active" });
  const m2 = await AdminUser.create({ name: "M2", email: "m2@example.com", password: "Password123!", role: "member", status: "active" });
  await Access.create({ user: m1._id, target: "banglore", roleInTarget: "BDE", grantedBy: actor._id });

  const out = await run(deleteMany, { userIds: [String(m1._id), String(m2._id), String(actor._id)] }) as
    { data?: { done?: string[]; skipped?: { why: string }[]; grantsRemoved?: number } };
  check("bulk delete removes the ones it may", out.data?.done?.length === 2, `removed ${out.data?.done?.length}`);
  check("...takes their grants with them", out.data?.grantsRemoved === 1, `${out.data?.grantsRemoved}`);
  check("...and refuses the person doing it, with a reason",
    out.data?.skipped?.some((x) => /your own/i.test(x.why)) === true);
  check("...leaving nothing behind",
    (await Access.countDocuments({ user: m1._id })) === 0);

  await AdminUser.deleteMany({ email: /@example\.com$/ });
}

step("Knowing about every system it claims to know about");
{
  /*
   * Mongoose enums are strings in a schema, invisible to the compiler. Adding
   * a system means widening five of them — the organization, the access row,
   * the SSO token, and both ends of a role map — and missing one fails only at
   * the moment somebody uses it, with a validation error naming a code that is
   * plainly in the type. So every code is exercised against every enum here.
   */
  const { Access } = await import("../models/Access.js");
  const { SsoToken } = await import("../models/SsoToken.js");
  const { RoleMap } = await import("../models/RoleMap.js");

  const CODES = [
    "delta", "banglore", "draw",
    "finance-hq", "finance-banglore", "hrms", "lms", "media-erp", "commission",
  ] as const;

  const victim = await AdminUser.create({
    name: "Enum Probe", email: "enum-probe@example.com",
    password: "Password123!", role: "member", status: "active",
  });

  for (const code of CODES) {
    let why = "";
    try {
      await Organization.create({
        code, kind: "crm", name: `Probe ${code}`,
        timezone: "Asia/Dubai", currency: "AED", fxToBase: 1, isActive: true,
      });
    } catch (e) { why = (e as Error).message; }
    // Already seeded for the six, which is itself proof the code is accepted.
    check(`${code} is a code the registry accepts`,
      why === "" || /duplicate key|E11000/i.test(why), why);

    let accessWhy = "";
    try {
      await Access.create({
        user: victim._id, target: code, roleInTarget: "probe", grantedBy: victim._id,
      });
    } catch (e) { accessWhy = (e as Error).message; }
    check(`...and an access row can name it`, accessWhy === "", accessWhy);

    let tokenWhy = "";
    try {
      await SsoToken.create({
        token: `probe-${code}`, admin: victim._id, adminEmail: victim.email,
        org: code, subjectEmail: victim.email, subjectName: "Enum Probe",
        expiresAt: new Date(Date.now() + 60_000),
      });
    } catch (e) { tokenWhy = (e as Error).message; }
    check(`...and a launch into it can be recorded`, tokenWhy === "", tokenWhy);
  }

  let mapWhy = "";
  try {
    await RoleMap.create({
      fromTarget: "lms", fromRole: "probe", label: "Probe",
      toTarget: "media-erp", toRole: "probe",
    });
  } catch (e) { mapWhy = (e as Error).message; }
  check("a role map can span the two newest systems", mapWhy === "", mapWhy);

  await Access.deleteMany({ user: victim._id });
  await SsoToken.deleteMany({ admin: victim._id });
  await RoleMap.deleteMany({ fromRole: "probe" });
  await Organization.deleteMany({ name: /^Probe / });
  await AdminUser.deleteOne({ _id: victim._id });
}

step("Letting a role in one system mean a role in another");
{
  const { RoleMap } = await import("../models/RoleMap.js");
  const { accessService } = await import("../services/accessService.js");

  // Registered again: the registry section above deleted and remade it.
  if (!(await Organization.findOne({ code: "finance-hq" }))) {
    await Organization.create({
      code: "finance-hq", kind: "finance", name: "Delta HQ Finance",
      timezone: "Asia/Dubai", currency: "AED", fxToBase: 1,
      isActive: true,
    });
  }

  await RoleMap.create({
    fromTarget: "banglore", fromRole: "bde", label: "BDE",
    toTarget: "finance-hq", toRole: "salesperson",
  });

  const fresh = await AdminUser.create({
    name: "New Joiner", email: "joiner@e2e-test.com", password: "Password123!",
    role: "member", status: "active",
  });

  const implied = await accessService.implied({
    userId: String(fresh._id), target: "banglore", roleInTarget: "BDE",
  });
  check("a BDE is a salesperson in finance", implied.length === 1, `${implied.length} implied`);
  check("...naming the system", implied[0]?.target === "finance-hq", `got ${implied[0]?.target}`);
  check("...and the role that system uses", implied[0]?.roleInTarget === "salesperson", `got ${implied[0]?.roleInTarget}`);

  // Whoever types it is a person, and the CRMs do not agree on capitals.
  const lower = await accessService.implied({
    userId: String(fresh._id), target: "banglore", roleInTarget: "  bde  ",
  });
  check("the match does not care about case or spacing", lower.length === 1, `${lower.length}`);

  const other = await accessService.implied({
    userId: String(fresh._id), target: "banglore", roleInTarget: "Team Leader",
  });
  check("a role with no rule implies nothing", other.length === 0, `${other.length}`);

  const elsewhere = await accessService.implied({
    userId: String(fresh._id), target: "delta", roleInTarget: "BDE",
  });
  check("...nor does the same role in a different CRM", elsewhere.length === 0, `${elsewhere.length}`);

  // Somebody deliberately made this person an accountant. A later grant must
  // not quietly put them back to what the rule says.
  await accessService.grant({
    userId: String(fresh._id), target: "finance-hq",
    roleInTarget: "accountant", grantedBy: String(root._id),
  });
  const afterDecision = await accessService.implied({
    userId: String(fresh._id), target: "banglore", roleInTarget: "BDE",
  });
  check("a decision already made is left alone", afterDecision.length === 0, `${afterDecision.length} would be re-applied`);

  // One answer per question.
  let dupe = "";
  try {
    await RoleMap.create({
      fromTarget: "banglore", fromRole: "bde", toTarget: "finance-hq", toRole: "accountant",
    });
  } catch (e) { dupe = (e as Error).message; }
  check("two answers to one question are refused", dupe.length > 0, "a second rule was accepted");
}

{
  step("Adding somebody by hand (2026-12-16)");
  const { personService } = await import("../services/personService.js");
  const tryCreate = async (input: Record<string, unknown>) => {
    try { return { made: await personService.create(input), error: "", code: 0 }; }
    catch (e) { return { made: null, error: (e as Error).message, code: (e as { statusCode?: number }).statusCode ?? 0 }; }
  };

  const ok = await tryCreate({ name: "  Hand Made  ", email: "  Hand.Made@E2E-test.com ", role: "member" });
  check("a person is added", Boolean(ok.made), ok.error);
  check("...with the email lowercased and trimmed", ok.made?.email === "hand.made@e2e-test.com", `${ok.made?.email}`);
  check("...the name trimmed", ok.made?.name === "Hand Made", `${ok.made?.name}`);
  check("...a long random password handed back", /^Dl-.{12}$/.test(ok.made?.password ?? ""), `${ok.made?.password}`);
  const stored = await AdminUser.findOne({ email: "hand.made@e2e-test.com" }).select("+password");
  check("...stored only as a hash", Boolean(stored?.password) && stored?.password !== ok.made?.password);
  check("...and it signs them in", Boolean(await stored?.comparePassword(ok.made?.password ?? "")));
  check("...as a member, active", stored?.role === "member" && stored?.status === "active", `${stored?.role}/${stored?.status}`);

  const viewerMade = await tryCreate({ name: "Look Only", email: "look@e2e-test.com", role: "viewer", status: "inactive" });
  check("a viewer can be added, switched off", viewerMade.made?.role === "viewer" && viewerMade.made?.status === "inactive", viewerMade.error);

  const again = await tryCreate({ name: "Again", email: "HAND.MADE@e2e-test.com" });
  check("the same email twice is refused", again.code === 409, `${again.code} ${again.error}`);
  const admin = await tryCreate({ name: "Sneaky", email: "sneaky@e2e-test.com", role: "root_admin" });
  check("a root admin cannot be made this way", admin.code === 400 && !(await AdminUser.exists({ email: "sneaky@e2e-test.com" })), admin.error);
  const noName = await tryCreate({ name: "  ", email: "noname@e2e-test.com" });
  check("a blank name is refused", noName.code === 400, noName.error);
  const badEmail = await tryCreate({ name: "Bad", email: "not-an-email" });
  check("a bad email is refused", badEmail.code === 400, badEmail.error);
  const badStatus = await tryCreate({ name: "Bad", email: "bad@e2e-test.com", status: "deleted" });
  check("an unknown status is refused", badStatus.code === 400, badStatus.error);
}

await new Promise<void>((ok) => standin.close(() => ok()));
await mongoose.disconnect();
console.log("");
if (failures) { console.log(`\x1b[31m${failures} of ${checks} checks failed\x1b[0m`); process.exit(1); }
console.log(`\x1b[32mAll ${checks} checks passed\x1b[0m`);
