/**
 * Task 04B scale test: 100,000+ synthetic observations through the real engine, on a scratch database, against a
 * stand-in source on 127.0.0.1. Checks pagination, aggregation accuracy, isolation, concurrent sync, interrupted
 * promotion, deleted records, cursor recovery, cross-source duplicates and historical revisions, and reports how
 * long each took. Run by dpms-data-scale-check.sh. Nothing here reaches a real system.
 */
import { createServer } from "node:http";
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(e2e|scratch)/.test(uri)) { console.error("Refusing to run: scratch database only."); process.exit(1); }
const STANDIN_PORT = Number(process.env.DPMSDATA_STANDIN_PORT);
const N = Number(process.env.DPMS_SCALE_N) || 100_000;

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const eq = (label: string, got: unknown, want: unknown) => check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
const timings: [string, number, string][] = [];
async function timed<X>(label: string, fn: () => Promise<X>, note = ""): Promise<X> {
  const t = performance.now();
  const r = await fn();
  const ms = Math.round(performance.now() - t);
  timings.push([label, ms, note]);
  console.log(`  ⏱  ${label}: ${ms} ms${note ? ` (${note})` : ""}`);
  return r;
}

await mongoose.connect(uri);
await mongoose.connection.dropDatabase();
const M = await import("../models/dpms/index.js");
const { AdminUser } = await import("../models/AdminUser.js");
const authz = await import("../services/dpms/authz/admin.js");
const E = await import("../services/dpms/authz/engine.js");
const A = await import("../services/dpms/data/adapters.js");
const R = await import("../services/dpms/data/registry.js");
const S = await import("../services/dpms/data/sync.js");
const Q = await import("../services/dpms/data/query.js");
const C = await import("../services/dpms/data/commit.js");
const MP = await import("../services/dpms/data/mappings.js");
for (const m of M.DPMS_MODELS) await (m as unknown as mongoose.Model<unknown>).syncIndexes();
await authz.seedRoleTemplates();
await R.ensureDataDefaults();
const T = process.env.DPMS_TENANT ?? "e2e";
const longAgo = new Date("2024-01-01T00:00:00Z"), now = new Date();

const unit = (type: string, name: string, sourceId: string) => M.DpmsOrgUnit.create({ tenant: T, sourceSystem: type === "GROUP" ? "dpms" : "hrms", sourceId, type, name, code: name.slice(0, 3).toUpperCase(), status: "active", firstSeenAt: longAgo, lastSeenAt: now, timeZone: "Asia/Dubai" });
const group = await unit("GROUP", "Group", "g");
const cos = [await unit("COMPANY", "Co A", "a"), await unit("COMPANY", "Co B", "b")];
const depts = [await unit("DEPARTMENT", "Dept A", "da"), await unit("DEPARTMENT", "Dept B", "db")];
for (const [c, p] of [[cos[0], group], [cos[1], group], [depts[0], cos[0]], [depts[1], cos[1]]] as const) await M.DpmsOrgLink.create({ tenant: T, parent: p._id, child: c._id, validFrom: longAgo, validTo: null, isOpen: true, primary: true, recordedAt: now });
const PEOPLE = 200;
const emps = [];
for (let i = 0; i < PEOPLE; i++) {
  const co = i % 2;
  const e = await M.DpmsEmployee.create({ tenant: T, sourceSystem: "hrms", sourceId: `p${i}`, company: cos[co]._id, employeeCode: `P${i}`, name: `Person ${i}`, email: `p${i}@e2e-test.com`, employmentStatus: "active", firstSeenAt: longAgo, lastSeenAt: now });
  await M.DpmsAssignment.create({ tenant: T, employee: e._id, company: cos[co]._id, department: depts[co]._id, team: null, validFrom: longAgo, validTo: null, recordedAt: now });
  emps.push(e);
}
const mkUser = async (key: string) => { const u = await AdminUser.create({ name: key, email: `${key}@root-test.com`, password: "e2e-only-not-a-password-1", role: "member", status: "active" }); return { id: String(u._id), email: u.email }; };
const role = async (key: string) => (await M.DpmsRole.findOne({ tenant: T, key }).lean())!;
const sec = await mkUser("sec");
await M.DpmsGrant.create({ tenant: T, principal: sec.id, principalEmail: sec.email, role: (await role("dpms_super_admin"))._id, roleKey: "dpms_super_admin", scopeType: "GROUP", scope: group._id, validFrom: longAgo, reason: "Bootstrap", grantedByEmail: "bootstrap" });
await authz.setAuthzMode("grants", "the scale check", "Scale test");
const accOf = async (u: { id: string; email: string }) => E.accessFor({ adminId: u.id, email: u.email, role: "member" }, "grants");
const grant = async (to: { id: string }, roleKey: string, scopeType: string, scope: { _id: unknown }) => authz.createGrant(await accOf(sec), { principal: to.id, role: String((await role(roleKey))._id), scopeType, scope: String(scope._id), reason: "Granted for the scale check" });
const ds = await mkUser("dsadmin"); await grant(ds, "kpi_admin", "GROUP", group);
const mapper = await mkUser("mapper"); await grant(mapper, "hr_admin", "GROUP", group);
const readerRole = (await authz.createRole(await accOf(sec), { name: "Reader", permissions: ["data.view"], scopes: ["COMPANY"] })) as { key: string };
const bReader = await mkUser("breader"); await grant(bReader, readerRole.key, "COMPANY", cos[1]);
const accDs = await accOf(ds), accMap = await accOf(mapper), accB = await accOf(bReader);
for (let i = 0; i < PEOPLE; i++) await MP.createIdentity(accMap, { sourceSystem: "SCALE", externalId: `u${i}`, employee: String(emps[i]._id), reason: "Synthetic mapping" }, { verify: true });
const m = await R.createMetricDraft(accDs, { code: "UNITS", name: "Units", sourceSystem: "SCALE", sourceField: "units", dataType: "INTEGER", unit: "count", aggregation: "SUM", attribution: "EMPLOYEE", levels: ["EMPLOYEE", "COMPANY", "GROUP"], validation: { maxDecimals: 0 }, sourcePrecedence: ["SRC-SCALE-B", "SRC-SCALE-A"] }) as unknown as { _id: string };
await R.publishMetric(accDs, String(m._id), { effectiveFrom: "2026-01-01", reason: "Scale test" });

type Raw = import("../services/dpms/data/adapters.js").RawRecord;
const sets: Record<string, Raw[]> = {};
const day = (i: number) => `2026-${String(1 + (i % 9)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}T10:00:00+04:00`;
const mk = (i: number, value: number, upd = "2026-10-01T00:00:00Z"): Raw => ({ sourceRecordId: `R${i}`, metric: "UNITS", eventAt: day(i), subject: { kind: "USER", externalId: `u${i % PEOPLE}` }, value, sourceUpdatedAt: upd, businessKey: A.businessKey("unit-event", String(i)) });
const server = createServer((rq, rs) => {
  const u = new URL(rq.url ?? "/", `http://127.0.0.1:${STANDIN_PORT}`);
  const [, set, what] = u.pathname.split("/");
  const since = u.searchParams.get("since");
  const all = since ? (sets[set] ?? []).filter((r) => Date.parse(r.sourceUpdatedAt ?? "0") > Date.parse(since)) : (sets[set] ?? []);
  rs.writeHead(200, { "Content-Type": "application/json" });
  if (what === "count") return rs.end(JSON.stringify({ count: all.length }));
  const c = Number(u.searchParams.get("cursor") ?? 0), size = Number(u.searchParams.get("pageSize") ?? 1000);
  rs.end(JSON.stringify({ records: all.slice(c, c + size), nextCursor: c + size < all.length ? String(c + size) : null }));
});
await new Promise<void>((r) => server.listen(STANDIN_PORT, "127.0.0.1", r));
const ST = `http://127.0.0.1:${STANDIN_PORT}`;
const source = async (code: string, set: string) => {
  const s = await R.createSource(accDs, { name: `Scale ${code}`, code, adapterKey: "demo-sales-crm", connectionType: "INTERNAL_API", sourceSystem: "SCALE", authorizedScopeType: "GROUP", config: { dataset: "http", baseUrl: `${ST}/${set}` }, sync: { pageSize: 1000, rateLimitPerMinute: 6000, maxRetries: 0, retryBaseMs: 1, lookbackMinutes: 0 }, reason: "Scale test" }) as unknown as { _id: string };
  await R.setSourceStatus(accDs, String(s._id), "active", "Scale test");
  return String(s._id);
};
const official = async (more: Record<string, unknown> = {}) => (await Q.aggregate(null, { metric: "UNITS", official: true, ...more })).groups[0];

console.log(`\n\x1b[1mScale test: ${N.toLocaleString("en")} observations, ${PEOPLE} people, 2 companies\x1b[0m`);
sets.a = Array.from({ length: N }, (_, i) => mk(i, 1 + (i % 7)));
const expected = sets.a.reduce((s, r) => s + Number(r.value), 0);
const srcA = await source("SCALE-A", "a");
const rss0 = process.memoryUsage().rss;
const b1 = await timed(`collect and commit ${N.toLocaleString("en")} observations`, () => S.collect(accDs, srcA, { mode: "FULL" }), "1,000 a page");
eq("collected, reconciled, READY, committed", [b1.counts.fetched, b1.reconciliation.matched, b1.readiness, !!b1.commitSeq], [N, true, "READY", true]);
const g = await timed("official total (aggregation in the database)", () => official());
eq("aggregation is exact over every row", [g.rows, g.value], [N, String(expected)]);
const byCo = await timed("official totals by company", () => Q.aggregate(null, { metric: "UNITS", official: true, groupBy: "company" }));
eq("company totals add up to the whole", byCo.groups.reduce((s, x) => s + Number(x.value), 0), expected);
const byMonth = await timed("official totals by month", () => Q.aggregate(null, { metric: "UNITS", official: true, groupBy: "month" }));
eq("…and so do the months", byMonth.groups.reduce((s, x) => s + Number(x.value), 0), expected);
const off = await timed("official rows for later tasks (no limit)", () => Q.officialObservations({ metric: "UNITS", from: "2026-01-01", to: "2026-12-31" }));
eq("every official row is returned, none truncated", off.length, N);
let seen = 0, pages = 0, cursor: string | null = null;
await timed("walk every row with cursor pagination (500 a page)", async () => {
  do {
    const p = await Q.listObservations(accDs, { metric: "UNITS", limit: 500, ...(cursor ? { cursor } : {}) }) as { items: unknown[]; nextCursor: string | null };
    seen += p.items.length; pages++; cursor = p.nextCursor;
  } while (cursor);
});
eq("pagination reaches every row exactly once", [seen, pages], [N, Math.ceil(N / 500)]);
const coB = sets.a.filter((_, i) => (i % PEOPLE) % 2 === 1);
const bt = await timed("a company reader's total (scope as a database filter)", () => Q.aggregate(accB, { metric: "UNITS", official: true }));
eq("isolation: a Co B reader's total covers Co B rows only", [bt.groups[0].rows, bt.groups[0].value], [coB.length, String(coB.reduce((s, r) => s + Number(r.value), 0))]);

console.log("\n\x1b[1mConcurrent sync\x1b[0m");
sets.b = Array.from({ length: N / 2 }, (_, i) => mk(i * 2, 100, "2026-10-01T00:00:00Z")).map((r) => ({ ...r, sourceRecordId: `B${r.sourceRecordId}` }));
const srcB = await source("SCALE-B", "b");
const reads: string[] = [];
let busy = true;
const reader = (async () => { while (busy) reads.push(String((await official())?.value)); })();
const [rb, dup] = await timed("a second source (50,000, overlapping events) while official reads run", () => Promise.allSettled([S.collect(accDs, srcB, { mode: "FULL" }), new Promise((r) => setTimeout(r, 300)).then(() => S.collect(accDs, srcB, { mode: "FULL" }))]));
busy = false; await reader;
eq("a second collection of the same source at the same time is refused", [rb.status, dup.status, (dup as PromiseRejectedResult).reason?.statusCode], ["fulfilled", "rejected", 409]);
const afterB = await official();
// Precedence: B is the source of truth; every even event now comes from B (value 100) instead of A.
const expectedB = sets.a.reduce((s, r, i) => s + (i % 2 === 0 ? 100 : Number(r.value)), 0);
eq("cross-source duplicates: each business event counted once, from the source of truth", [afterB.rows, afterB.value, afterB.copiesRemoved], [N, String(expectedB), N / 2]);
check(`concurrent official reads saw only whole states (${reads.length} reads, ${new Set(reads).size} distinct)`, reads.every((x) => x === String(expected) || x === String(expectedB)), JSON.stringify([...new Set(reads)]));

console.log("\n\x1b[1mHistorical revisions, interrupted promotion, recovery\x1b[0m");
const seq0 = await C.visibleSeq();
const total0 = (await official())!.value;
sets.a = sets.a.map((r, i) => (i % 5 === 1 ? { ...r, value: Number(r.value) + 1, sourceUpdatedAt: "2026-10-02T00:00:00Z" } : r));
const corrected = sets.a.filter((_, i) => i % 5 === 1).length;
C.simulateCrashAfterRows(5000);
await timed(`a ${corrected.toLocaleString("en")}-correction batch that crashes during promotion`, () => S.collect(accDs, srcA, { mode: "INCREMENTAL" }).catch(() => null));
eq("after the crash, readers still see the previous state exactly", [await C.visibleSeq(), (await official())!.value], [seq0, total0]);
await timed("recovery", () => C.recoverCommits());
const expectedC = expectedB + sets.a.filter((_, i) => i % 5 === 1 && i % 2 === 1).length;
eq("after recovery, every correction is visible at once", (await official())!.value, String(expectedC));
eq("the earlier snapshot reads the same total as before", (await official({ asOfSeq: seq0 }))!.value, total0);
eq("revisions are kept: corrected records have two rows", await M.DpmsObservation.countDocuments({ source: srcA, revision: 2 }), corrected);

console.log("\n\x1b[1mDeleted records and cursor recovery\x1b[0m");
sets.a = sets.a.filter((_, i) => i % 100 !== 3);
const gone = N / 100;
const full = await timed("an authoritative full snapshot with 1% of records deleted at the source", () => S.collect(accDs, srcA, { mode: "FULL" }));
eq("exactly the deleted records are withdrawn", [full.readiness, full.counts.withdrawn], ["READY", gone]);
const cur0 = (await M.DpmsDataSource.findById(srcA).lean())!.cursor.since?.toISOString();
sets.a.push(mk(N + 1, 5, "2026-11-01T00:00:00Z"), { ...mk(N + 2, 5, "2026-11-01T00:00:00Z"), subject: { kind: "USER", externalId: "u-unknown" } });
const stuck = await S.collect(accDs, srcA, { mode: "INCREMENTAL" });
eq("a batch that can't be ready leaves the cursor where it was", [stuck.readiness, (await M.DpmsDataSource.findById(srcA).lean())!.cursor.since?.toISOString()], ["NOT_READY", cur0]);
await S.rejectBatch(await accOf(sec), String(stuck._id), "Unknown user; collect again after mapping");
await MP.createIdentity(accMap, { sourceSystem: "SCALE", externalId: "u-unknown", employee: String(emps[0]._id), reason: "Synthetic mapping" }, { verify: true });
const again = await timed("the next incremental collection re-reads what didn't count", () => S.collect(accDs, srcA, { mode: "INCREMENTAL" }));
eq("…and nothing is lost", [again.readiness, again.counts.fetched], ["READY", 2]);

console.log("\n\x1b[1mIntegrity\x1b[0m");
const vis = C.visibleAt(await C.visibleSeq());
eq("one visible row per record", (await M.DpmsObservation.aggregate([{ $match: { ...vis, source: new mongoose.Types.ObjectId(srcA) } }, { $group: { _id: "$sourceRecordId", n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]).allowDiskUse(true)).length, 0);
eq("nothing staged, unauthorised or incomplete is visible", await M.DpmsObservation.countDocuments({ ...vis, state: { $ne: "COMMITTED" } }), 0);
const finalTotal = await official();
const recount = await M.DpmsObservation.aggregate([{ $match: { ...vis, metric: "UNITS", quality: { $in: ["VALID", "ZERO"] } } }, { $group: { _id: "$businessKey", v: { $first: "$value" }, n: { $sum: 1 } } }, { $count: "events" }]).allowDiskUse(true);
eq("the official row count equals the distinct business events visible", finalTotal!.rows, recount[0]?.events);
const obsCount = await M.DpmsObservation.estimatedDocumentCount();
const stats = await mongoose.connection.db!.command({ collStats: "dpms_observations" });

console.log("\n\x1b[1mResults\x1b[0m");
console.log(`  stored rows (all revisions, both sources): ${obsCount.toLocaleString("en")}; collection ${Math.round(stats.size / 1048576)} MB data, ${Math.round(stats.totalIndexSize / 1048576)} MB indexes`);
console.log(`  process memory grew by ${Math.round((process.memoryUsage().rss - rss0) / 1048576)} MB during the run`);
console.log("  TIMINGS_JSON " + JSON.stringify({ n: N, rows: obsCount, dataMB: Math.round(stats.size / 1048576), indexMB: Math.round(stats.totalIndexSize / 1048576), timings }));
console.log(failures ? `\n\x1b[31m${failures} of ${checks} checks failed\x1b[0m` : `\n\x1b[32mAll ${checks} checks passed\x1b[0m`);
await mongoose.disconnect();
server.close();
process.exit(failures ? 1 : 0);
