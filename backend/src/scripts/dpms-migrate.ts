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
import { DEFAULT_GRADE_BANDS, DEFAULT_SETTINGS } from "../services/dpms/settingsRules.js";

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
  console.log(`Would upsert the Group "${env.DPMS_GROUP_NAME}" and, if it has none, a draft of the default settings (100 points, grades A+ 95 … F 0).`);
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
if (!(await DpmsSettingsVersion.exists({ tenant: env.DPMS_TENANT, scope: group._id }))) {
  // A draft, not published: the defaults are proposed, and publishing them is management's call.
  await DpmsSettingsVersion.create({
    tenant: env.DPMS_TENANT, scope: group._id, version: 1, status: "draft",
    effectiveFrom: new Date(Date.UTC(new Date().getUTCFullYear() + 1, 0, 1)),
    ...DEFAULT_SETTINGS, gradeBands: DEFAULT_GRADE_BANDS,
  });
  console.log("Made a draft of the default settings for the Group (not published).");
}
console.log(`Done. Group "${group.name}" is ready; the first sync fills in the companies, departments and people.`);
await mongoose.disconnect();
