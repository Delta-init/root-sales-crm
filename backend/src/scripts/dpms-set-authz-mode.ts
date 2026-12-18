/**
 * Records which authorization mode DPMS must run in (Task 03 review, A6).
 *
 *   cd backend && bun src/scripts/dpms-set-authz-mode.ts grants "Approved by management on …"
 *   cd backend && bun src/scripts/dpms-set-authz-mode.ts root_only "Rolled back because …"
 *
 * The server's DPMS_AUTHZ_MODE must then be the same, or unset. If it disagrees or is misspelt, DPMS refuses every
 * request (503) instead of running in a mode nobody chose. Switching to grants needs a lasting security
 * administrator first (dpms:bootstrap-admin). Each change is audited.
 */
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { setAuthzMode } from "../services/dpms/authz/admin.js";

const [mode, ...reasonParts] = process.argv.slice(2);
const reason = reasonParts.join(" ").trim();
if ((mode !== "root_only" && mode !== "grants") || reason.length < 10) {
  console.error('Usage: bun src/scripts/dpms-set-authz-mode.ts <root_only|grants> "<who approved this, and when>"');
  process.exit(1);
}
await mongoose.connect(env.MONGODB_URI);
try {
  const r = await setAuthzMode(mode, `dpms:set-authz-mode (${process.env.USER ?? "server"})`, reason);
  console.log(`DPMS authorization mode: ${r.before} → ${r.mode}. Recorded in the DPMS audit trail.`);
  console.log(`Set DPMS_AUTHZ_MODE=${r.mode} on the server (or leave it unset). Any other value makes DPMS refuse every request.`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
}
await mongoose.disconnect();
