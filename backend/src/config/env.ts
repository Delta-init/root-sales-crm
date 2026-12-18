import { z } from "zod";
import dotenv from "dotenv";

dotenv.config();

const envSchema = z.object({
  PORT: z.string().default("5100"),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),

  // Portal's own database — admins, org registry and the audit log, and the
  // lead-traffic log: each lead from the Meta sheet (name, number, email) and
  // which CRM it was sent to, kept so a lead a CRM could not take waits here.
  // Nothing else of the CRMs' data; their databases stay where they are.
  MONGODB_URI: z.string().min(1, "MONGODB_URI is required"),

  JWT_SECRET: z.string().min(1, "JWT_SECRET is required"),
  JWT_REFRESH_SECRET: z.string().min(1, "JWT_REFRESH_SECRET is required"),
  // Deliberately shorter than the CRMs' 7d: this token unlocks all three
  // production systems, so a stolen one should expire the same working day.
  JWT_EXPIRES_IN: z.string().default("8h"),
  JWT_REFRESH_EXPIRES_IN: z.string().default("7d"),

  CLIENT_URL: z.string().default("http://localhost:3100"),

  /*
   * Sending mail, for the sign-in codes.
   *
   * All defaulted to empty rather than required, on purpose: an unconfigured
   * mailer must be a feature that politely does not work, never a portal that
   * refuses to boot. Password sign-in carries on regardless, and the code
   * endpoint says it is unavailable rather than pretending to send.
   */
  SMTP_HOST: z.string().default(""),
  SMTP_PORT: z.string().default("587"),
  SMTP_USER: z.string().default(""),
  SMTP_PASS: z.string().default(""),
  /** Full From header, e.g. `ERP - DELTA <support@example.com>`. */
  SMTP_EMAIL_FROM: z.string().default(""),

  ROOT_ADMIN_NAME: z.string().default("Root Admin"),
  ROOT_ADMIN_EMAIL: z.email().default("root@deltainstitutions.com"),
  ROOT_ADMIN_PASSWORD: z.string().min(8).default("ChangeMe@12345"),

  // ── Org registry (read by seeds/bootstrap.ts) ──────────────────────────
  DELTA_APP_URL: z.string().default(""),
  DELTA_API_URL: z.string().default(""),
  DELTA_MONGODB_URI: z.string().default(""),
  DELTA_SSO_SECRET: z.string().default(""),

  BANGLORE_APP_URL: z.string().default(""),
  BANGLORE_API_URL: z.string().default(""),
  BANGLORE_MONGODB_URI: z.string().default(""),
  BANGLORE_SSO_SECRET: z.string().default(""),

  DRAW_APP_URL: z.string().default(""),
  DRAW_API_URL: z.string().default(""),
  DRAW_MONGODB_URI: z.string().default(""),
  DRAW_SSO_SECRET: z.string().default(""),

  // Group-report base currency. Delta and Draw are already AED, so only
  // Banglore is converted.
  BASE_CURRENCY: z.string().default("AED"),
  INR_TO_AED: z.string().default("0.0435"),
  /**
   * HRMS, which is where a person first exists.
   *
   * HR creates the employee there and the portal reads them from it, rather
   * than being a second place the same staff are typed in. Unset, the import
   * is simply unavailable and people can still be added another way.
   *
   * HRMS_ORG_ID is the organization inside HRMS whose staff this portal serves.
   */
  HRMS_API_URL:             z.string().default(""),
  HRMS_CLIENT_ID:           z.string().default(""),
  HRMS_INTEGRATION_SECRET:  z.string().default(""),
  HRMS_ORG_ID:              z.string().default(""),

  /**
   * DPMS, the performance system (Task 001, 2026-12-17). Its organization is
   * read from HRMS: every HRMS organization, or only DPMS_HRMS_ORG_IDS (comma
   * separated) when set. The Group has no HRMS record, so it is named here.
   * The sync runs daily at DPMS_SYNC_TIME, Dubai time; DPMS_WORKER=false keeps
   * a second process from running it too.
   */
  DPMS_TENANT:              z.string().default("delta"),
  DPMS_GROUP_NAME:          z.string().default("Delta Group"),
  DPMS_HRMS_ORG_IDS:        z.string().default(""),
  DPMS_SYNC_TIME:           z.string().default("02:00"),
  DPMS_WORKER:              z.string().default("true"),
  /*
   * DPMS Task 04A, the data source engine. Collection on schedule stays off until it is approved
   * (DPMS_DATA_WORKER=true turns it on). Sources may only call origins listed in DPMS_SOURCE_HOST_ALLOWLIST
   * (comma-separated, e.g. https://api.example.com); empty means none. Credentials live in DPMS_CRED_* variables,
   * named by a source, never stored in DPMS.
   */
  DPMS_DATA_WORKER:         z.string().default("false"),
  DPMS_SOURCE_HOST_ALLOWLIST: z.string().default(""),
  DPMS_BASE_CURRENCY:       z.string().default("AED"),

  /**
   * Lead traffic: the Meta lead sheet posts here, and the portal splits its
   * leads between the Delta and Draw CRMs.
   *
   * LEAD_TRAFFIC_SHEET_KEY is what the sheet's script presents. Unset, the
   * intake refuses everything with a 503 that names it — an empty key must
   * never be one an empty header matches. Posting on into each CRM uses that
   * CRM's own sheet key, read as {CODE}_SHEETS_API_KEY (DELTA_SHEETS_API_KEY,
   * DRAW_SHEETS_API_KEY) in the same way as the rest of a system's settings.
   *
   * The worker retries leads a CRM could not take. "false" stops it, for a
   * second process sharing the same database.
   */
  LEAD_TRAFFIC_SHEET_KEY: z.string().default(""),
  TRAFFIC_WORKER: z.string().default("true"),
  TRAFFIC_WORKER_INTERVAL_MS: z.string().default("30000"),

  /**
   * Backups (the user, 2026-10-16): every portal's whole database, into R2,
   * twice a day — the lunch break and the night, Dubai time.
   *
   * Read from each portal's {CODE}_MONGODB_URI, the same variables the reports
   * use; CS Portal's is COMMISSION_MONGODB_URI. A bucket of its own
   * (delta-backups), with a key that can write to nothing else, so one
   * portal's leaked key can never reach the copies of every other.
   *
   * Unset keys leave the job off and say so on the Backups page — never a
   * portal that refuses to boot. BACKUP_WORKER=false keeps a second process
   * sharing the database from running its own (a claim on each run stops a
   * double anyway).
   */
  BACKUP_R2_ACCOUNT_ID: z.string().default(""),
  BACKUP_R2_ACCESS_KEY_ID: z.string().default(""),
  BACKUP_R2_SECRET_ACCESS_KEY: z.string().default(""),
  BACKUP_R2_BUCKET: z.string().default("delta-backups"),
  /** Set only to point somewhere other than R2 (the check's stand-in). */
  BACKUP_R2_ENDPOINT: z.string().default(""),
  /** Dubai wall-clock times, HH:MM, comma separated. */
  BACKUP_TIMES: z.string().default("02:30,13:30"),
  BACKUP_KEEP_DAYS: z.string().default("30"),
  BACKUP_WORKER: z.string().default("true"),
  /** A running backup with no "still alive" mark for this long lost its process (the API restarted). */
  BACKUP_DEAD_AFTER_SECONDS: z.string().default("120"),
  /** Who is emailed when a portal's backup fails or cannot run. Comma separated; empty sends nothing. */
  BACKUP_ALERT_EMAIL: z.string().default(""),
  /*
   * The office TVs' photos and videos (2026-11-02): in the backups' R2 bucket under tv/ (the user, 2026-11-02: "use
   * backup r2 for the photos and tv also") — each of these falls back to its BACKUP_R2_ twin when empty, so nothing
   * needs setting; set them only to keep the files somewhere else. The bucket needs a CORS rule letting Root's web PUT
   * and GET (the TV media page uploads straight into it). The backups' clean-up only deletes archives it recorded.
   */
  TV_MEDIA_R2_ACCOUNT_ID: z.string().default(""),
  TV_MEDIA_R2_ACCESS_KEY_ID: z.string().default(""),
  TV_MEDIA_R2_SECRET_ACCESS_KEY: z.string().default(""),
  TV_MEDIA_R2_BUCKET: z.string().default(""),
  /** Set only to point somewhere other than R2 (the check's stand-in). */
  TV_MEDIA_R2_ENDPOINT: z.string().default(""),

  /*
   * Pocket (the user, 2026-12-07: "only in root"): the Pocket recorder's meetings and calls — transcript, summary,
   * action items — kept and shown in Root alone (Sales → Pocket recordings); no other portal is changed.
   *
   * POCKET_API_KEY is Pocket's organization key (named "abshar-api" in Pocket), sent as a Bearer token. A key reads
   * the recordings its creator can read — everybody's only when an Enterprise superadmin made it.
   * POCKET_WEBHOOK_SECRET is the signing secret Pocket shows once, when the webhook is made in its app; deliveries
   * without a good signature are refused. Pocket never sends a failed delivery again, so Root also asks Pocket every
   * POCKET_POLL_MINUTES. POCKET_SYNC_FROM (YYYY-MM-DD, Dubai): nothing recorded before that day is taken; unset, the
   * moment Pocket was first switched on here. POCKET_API_URL only for the check's stand-in.
   *
   * Unset keys leave Pocket off and the page says so — never a portal that refuses to boot. POCKET_WORKER=false keeps
   * a second process sharing the database from asking Pocket as well.
   */
  POCKET_API_KEY: z.string().default(""),
  POCKET_WEBHOOK_SECRET: z.string().default(""),
  POCKET_API_URL: z.string().default("https://public.heypocketai.com/api/v1"),
  POCKET_SYNC_FROM: z.string().default(""),
  POCKET_POLL_MINUTES: z.string().default("10"),
  POCKET_WORKER: z.string().default("true"),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment variables:");
  console.error(z.treeifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;
