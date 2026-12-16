import mongoose, { Schema } from "mongoose";
import type { IAuditLog } from "../types/index.js";

// Every portal login and every SSO launch lands here. This app is a single key
// to three production systems, so "who opened what, when" has to be answerable.
const auditLogSchema = new Schema<IAuditLog>(
  {
    admin: { type: Schema.Types.ObjectId, ref: "AdminUser", default: null },
    adminEmail: { type: String, default: "", trim: true, lowercase: true },
    action: {
      type: String,
      enum: [
        "login",
        "login_failed",
        "logout",
        "sso_launch",
        "sso_launch_failed",
        "report_view",
        "access_granted",
        "access_revoked",
        "portal_role_changed",
        "target_registered",
        "target_updated",
        "account_provisioned",
        "people_imported",
        "person_created",
        "role_map_changed",
        "account_deactivated",
        "account_deleted",
        /*
         * Looking at the portal as somebody else, and going through a door
         * while doing it.
         *
         * Both are recorded against whoever is really holding the session,
         * never the account being worn — which is the entire reason these
         * exist. This list and the AuditAction type have to agree: writes
         * here are swallowed on purpose so auditing can never break the
         * request it is recording, so an action missing from this enum is
         * silently not recorded at all.
         */
        "impersonation_started",
        "impersonation_launch", "password_changed",
        // An hour taken in somebody else's week, arranged from here.
        "mentor_meeting_booked",
        "mentor_meeting_changed",
        "mentor_meeting_cancelled",
        "task_created",
        "task_approved",
        "task_returned",
        "task_verified",
        "task_rejected",
        // Lead traffic: the split between the CRMs, and a stuck lead sent by hand.
        // A sales CRM's commission plan changed in Root (2026-11-01).
        "commission_plan_changed",
        // The mentor KPI plan: a draft changed, a version approved (2026-11-09).
        "mentor_kpi_plan_changed",
        "mentor_kpi_plan_approved",
        "mentor_kpi_frozen",
        "mentor_kpi_correction_raised",
        "mentor_kpi_correction_decided",
        "mentor_kpi_portal_changed",
        "traffic_rules_changed",
        // Leads moved between the sales CRMs from Root's Lead moves page, and one undone (2026-11-19).
        "crm_leads_moved",
        "crm_lead_move_undone",
        "traffic_lead_retried",
        "traffic_access_changed",
        "pending_access_changed",
        "report_access_changed",
        "salespeople_access_changed",
        // Somebody kept to one office, or let out of it (2026-12-16).
        "office_changed",
        // The Report Org given to, or taken from, somebody kept to an office (2026-12-16).
        "report_org_access_changed",
        "tv_hide_changed",
        // A backup started by hand, and an archive taken home — each is a whole portal's data.
        "backup_run",
        "backup_downloaded",
        // Stop, Finish and Restart on a running backup.
        "backup_stopped",
        "backup_finish_requested",
        "backup_restarted",
        // Pocket recordings (2026-12-07): a client named by hand, a recording taken out as not work, a Pocket user mapped.
        "pocket_client_set",
        "pocket_recording_removed",
        "pocket_person_mapped",
      ],
      required: true,
    },
    // Every target, since a launch into finance or HRMS is logged like any
    // other. Null for entries that are not about one place — a grant names the
    // target in its detail instead.
    org: {
      type: String,
      enum: ["delta", "banglore", "draw", "remote", "finance-hq", "finance-banglore", "hrms", "lms", "media-erp", "commission", null],
      default: null,
    },
    ip: { type: String, default: "" },
    userAgent: { type: String, default: "" },
    detail: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false }
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ admin: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });

export const AuditLog = mongoose.model<IAuditLog>("AuditLog", auditLogSchema);
