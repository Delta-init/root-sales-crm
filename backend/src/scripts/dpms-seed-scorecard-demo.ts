/**
 * DPMS Task 08A: seeds the local demonstration of employee scorecards (synthetic only) into an EMPTY local scratch
 * database: the role templates, the synthetic fixture (dpms-scorecard-fixture.ts), a local root admin and a DPMS
 * security administrator, and grants mode. Refuses anything but a scratch database on 127.0.0.1, and a database that
 * already holds DPMS data. The demo users' password comes from DPMS_DEMO_PASSWORD and is never printed.
 *
 *   MONGODB_URI=mongodb://127.0.0.1:27095/root-local-scratch DPMS_DEMO_PASSWORD=… bun --no-env-file src/scripts/dpms-seed-scorecard-demo.ts
 */
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
const password = process.env.DPMS_DEMO_PASSWORD ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/[^/?]*(scratch|e2e)/.test(uri)) { console.error("Refusing: a local scratch database only (127.0.0.1, name containing scratch)."); process.exit(1); }
if (password.length < 8) { console.error("Set DPMS_DEMO_PASSWORD (8+ characters) for the demo users."); process.exit(1); }
await mongoose.connect(uri);
const M = await import("../models/dpms/index.js");
if (await M.DpmsOrgUnit.estimatedDocumentCount()) { console.error("Refusing: this database already holds DPMS data. Use an empty scratch database."); process.exit(1); }
const { AdminUser } = await import("../models/AdminUser.js");
const authz = await import("../services/dpms/authz/admin.js");
const { buildScorecardFixture } = await import("./dpms-scorecard-fixture.js");
for (const m of M.DPMS_MODELS) await (m as unknown as mongoose.Model<unknown>).syncIndexes();
await authz.seedRoleTemplates();
const TN = process.env.DPMS_TENANT ?? "delta";
const F = await buildScorecardFixture({ tenant: TN, emailDomain: "local.test", password });
await AdminUser.create({ name: "Root Admin", email: "root@local.test", password, role: "root_admin", status: "active" });
const sec = await AdminUser.create({ name: "DPMS Security Sample", email: "security@local.test", password, role: "member", status: "active" });
await M.DpmsGrant.create({ tenant: TN, principal: String(sec._id), principalEmail: sec.email, role: (await M.DpmsRole.findOne({ tenant: TN, key: "dpms_super_admin" }).lean())!._id, roleKey: "dpms_super_admin", scopeType: "GROUP", scope: F.group._id, validFrom: new Date("2024-01-01"), reason: "Local demonstration", grantedByEmail: "demo seed" });
await authz.setAuthzMode("grants", "demo seed", "Local Task 08A demonstration");
console.log("Seeded the synthetic Task 08A demonstration. Sign in with any of:");
for (const [k, u] of Object.entries(F.users)) console.log(`  ${u.email.padEnd(26)} ${k}`);
console.log("  security@local.test        DPMS super admin (group)");
await mongoose.disconnect();
