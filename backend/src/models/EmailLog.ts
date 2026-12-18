import mongoose, { Schema, type Types } from "mongoose";

/**
 * Every email the Root portal sends (2026-12-18): sign-in codes and backup alerts, whether it went out or failed.
 * Only Root's own mail is here; other portals keep their own. A sign-in code is a secret, so it is never stored:
 * its subject is kept with the code masked and its body is not kept at all. Entries expire after 180 days.
 */
export const EMAIL_KINDS = ["LOGIN_CODE", "BACKUP_ALERT"] as const;
export interface IEmailLog {
  _id: Types.ObjectId;
  kind: (typeof EMAIL_KINDS)[number];
  to: string[];
  from: string;
  subject: string;
  /** Plain-text body when it isn't secret (backup alerts); empty for sign-in codes. */
  body: string;
  status: "SENT" | "FAILED" | "NOT_CONFIGURED";
  error: string;
  messageId: string;
  durationMs: number;
  at: Date;
}
const emailLogSchema = new Schema<IEmailLog>(
  {
    kind: { type: String, enum: EMAIL_KINDS, required: true },
    to: { type: [String], default: [] },
    from: { type: String, default: "" },
    subject: { type: String, default: "", maxlength: 300 },
    body: { type: String, default: "", maxlength: 20000 },
    status: { type: String, enum: ["SENT", "FAILED", "NOT_CONFIGURED"], required: true },
    error: { type: String, default: "", maxlength: 500 },
    messageId: { type: String, default: "" },
    durationMs: { type: Number, default: 0 },
    at: { type: Date, default: () => new Date() },
  },
  { versionKey: false, collection: "email_logs" }
);
emailLogSchema.index({ at: -1 });
emailLogSchema.index({ kind: 1, status: 1, at: -1 });
emailLogSchema.index({ to: 1, at: -1 });
emailLogSchema.index({ at: 1 }, { expireAfterSeconds: 180 * 24 * 3600, name: "expire_after_180_days" });
export const EmailLog = mongoose.model<IEmailLog>("EmailLog", emailLogSchema);
