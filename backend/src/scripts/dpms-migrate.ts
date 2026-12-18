/**
 * DPMS migration (Task 001, phase 2, 2026-12-17).
 *
 *   cd backend
 *   bun src/scripts/dpms-migrate.ts --dry-run     # says what it would do, changes nothing
 *   bun src/scripts/dpms-migrate.ts               # creates the collections, indexes, Group and a draft of the default settings
 *   bun src/scripts/dpms-migrate.ts --rollback --yes   # drops the dpms_* collections, and nothing else
 *
 * Safe to run again: indexes are synced, the Group is upserted, and the draft
 * settings are made only when the Group has no settings version yet. Rolling
 * back touches only collections named dpms_*; every other collection in the
 * portal's database is left alone. Take a backup first on production.
 */
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { DPMS_MODELS, DpmsSettingsVersion, DpmsSubject } from "../models/dpms/index.js";
import { ensureGroup } from "../services/dpms/syncService.js";
import { DEFAULT_POLICY } from "../services/dpms/policy/defaults.js";

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const rollback = args.has("--rollback");

// Before connecting: otherwise each model starts building its indexes in the background, which would create the
// collections during a dry run and re-create one a rollback had just dropped.
mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);
await mongoose.connect(env.MONGODB_URI);
const db = mongoose.connection.db!;
const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
const names = DPMS_MODELS.map((m) => m.collection.collectionName);
if (names.some((n) => !n.startsWith("dpms_"))) throw new Error("A DPMS model has a collection outside dpms_*; refusing.");

if (rollback) {
  const present = names.filter((n) => existing.has(n));
  console.log(`Rollback would drop ${present.length} collection(s): ${present.join(", ") || "none"}`);
  if (dryRun || !args.has("--yes")) {
    console.log(dryRun ? "Dry run: nothing dropped." : "Add --yes to drop them.");
  } else {
    for (const n of present) await db.dropCollection(n);
    console.log("Dropped. No other collection was touched.");
  }
  await mongoose.disconnect();
  process.exit(0);
}

for (const m of DPMS_MODELS) {
  const n = m.collection.collectionName;
  const indexes = Object.keys(m.schema.indexes()).length;
  console.log(`${existing.has(n) ? "exists " : "create "} ${n} (${indexes} index definition${indexes === 1 ? "" : "s"} besides _id)`);
}
if (dryRun) {
  console.log("Would create the starting DPMS roles that don't exist yet (granting nobody anything), and add the Task 04A data-source permissions to unedited starting roles.");
  console.log("Would set the reporting currency (DPMS_BASE_CURRENCY, default AED) and add AED, INR and USD, with no exchange rates.");
  console.log(`Would upsert the Group "${env.DPMS_GROUP_NAME}" and, if it has none, a draft of the default policy (100 points, grades A+ 95 … F 0).`);
  const legacy = await db.collection("dpms_settings_versions").countDocuments({ config: { $exists: false } }).catch(() => 0);
  if (legacy) console.log(`Would move ${legacy} settings version(s) from Task 01's shape to Task 02's policy shape.`);
  console.log("Dry run: nothing changed.");
  await mongoose.disconnect();
  process.exit(0);
}

for (const m of DPMS_MODELS) {
  await (m as unknown as mongoose.Model<unknown>).createCollection().catch(() => undefined);
  await (m as unknown as mongoose.Model<unknown>).syncIndexes();
}
const group = await ensureGroup();
await DpmsSubject.updateOne(
  { tenant: env.DPMS_TENANT, level: "GROUP", ref: group._id },
  { $setOnInsert: { tenant: env.DPMS_TENANT, level: "GROUP", refModel: "DpmsOrgUnit", ref: group._id, status: "active" } },
  { upsert: true },
);
/*
 * Task 01 stored settings flat (maxScore, gradeBands …). Task 02 keeps them as one policy (config). Only drafts
 * existed under Task 01 — nothing was ever published — so each is moved into the new shape as a draft. Written
 * through the driver, since the model now refuses the old shape.
 */
const versions = db.collection("dpms_settings_versions");
for (const old of await versions.find({ config: { $exists: false } }).toArray()) {
  if (old.status !== "draft") {
    console.log(`Left alone: ${old._id} is ${old.status}, not a draft. Look at it before Task 02 is used.`);
    continue;
  }
  const config = JSON.parse(JSON.stringify(DEFAULT_POLICY));
  if (typeof old.maxScore === "number") config.scoring.maxScore = old.maxScore;
  if (typeof old.precision === "number") { config.scoring.precision = old.precision; config.general.displayPrecision = old.precision; }
  if (typeof old.fiscalYearStart === "string") config.general.financialYearStart = old.fiscalYearStart;
  if (typeof old.approvalRequired === "boolean") config.general.approvalRequired = old.approvalRequired;
  if (typeof old.lockingEnabled === "boolean") config.general.lockingEnabled = old.lockingEnabled;
  await versions.updateOne(
    { _id: old._id },
    {
      $set: { config, scopeType: "GROUP", versionId: `GROUP-V${old.version ?? 1}`, revision: 1, live: false, basedOn: null, effectiveFrom: null, effectiveTo: null, changeReason: "" },
      $unset: { maxScore: "", precision: "", period: "", calculationFrequency: "", fiscalYearStart: "", timeZone: "", currency: "", missingDataPolicy: "", approvalRequired: "", lockingEnabled: "", gradeBands: "", publishReason: "" },
    },
  );
  console.log(`Moved draft ${old._id} into the policy shape as GROUP-V${old.version ?? 1}.`);
}
if (!(await DpmsSettingsVersion.exists({ tenant: env.DPMS_TENANT, scope: group._id }))) {
  // A draft, not published: the defaults are proposed, and publishing them is management's call.
  await DpmsSettingsVersion.create({
    tenant: env.DPMS_TENANT, scopeType: "GROUP", scope: group._id, version: 1, versionId: "GROUP-V1",
    status: "draft", revision: 1, config: DEFAULT_POLICY, live: false, basedOn: null, createdByEmail: "migration",
  });
  console.log("Made a draft of the default policy for the Group (GROUP-V1, not published).");
}
// The starting roles (Task 03). Roles somebody has since edited are left as they are.
const { seedRoleTemplates } = await import("../services/dpms/authz/admin.js");
const roles = await seedRoleTemplates();
if (roles) console.log(`Created ${roles} starting DPMS role(s). Nobody holds them until access is granted.`);
// Task 04A: new data-source permissions for starting roles nobody has edited; edited roles are reported, not changed.
const { upgradeRoleTemplates } = await import("../services/dpms/authz/admin.js");
const up = await upgradeRoleTemplates();
if (up.upgraded.length) console.log(`Added new permissions (Task 04A data sources, Task 05 KPIs) to unedited starting roles: ${up.upgraded.join("; ")}`);
if (up.edited.length) console.log(`Left as their editors made them (add by hand if wanted): ${up.edited.join("; ")}`);
// Task 04A: the reporting currency (DPMS_BASE_CURRENCY, AED by default) and AED, INR and USD. No exchange rate is
// invented: rates are entered by a person, with their source.
const { ensureDataDefaults } = await import("../services/dpms/data/registry.js");
await ensureDataDefaults();
// Task 04B: Task 04A's row states become commit sequences (atomic visibility); idempotent.
const { migrateLegacyObservations, recoverCommits } = await import("../services/dpms/data/commit.js");
const moved = await migrateLegacyObservations();
if (moved.batches || moved.rows) console.log(`Moved ${moved.rows} collected value(s) in ${moved.batches} batch(es) to commit sequences.`);
await recoverCommits();
console.log(`Done. Group "${group.name}" is ready; the first sync fills in the companies, departments and people.`);
await mongoose.disconnect();
