import mongoose, { Schema, type Types } from "mongoose";

/*
 * One Pocket recording (the user, 2026-12-07: "only in root"): a meeting or call recorded on a Pocket device or the
 * Pocket desktop app, with what Pocket made of it — summary, action items, transcript — who recorded it in our portals,
 * and the client it was with. Root's own copy, shown on Root's pages only; no other portal holds one. The audio stays
 * in Pocket and plays through a link Pocket signs (services/pocketService.ts).
 *
 * `pocketId` is Pocket's own id, so a recording that arrives by webhook and again by the poll is one row.
 *
 * `state`:
 *   - stored        what Pocket has, as of `fetchedAt`;
 *   - fetch_failed  Pocket named it but could not be asked for it yet — `needsFetch` has the poll try again;
 *   - ignored       taken out as not work by a root admin: everything about it wiped, the row kept so the poll never
 *                   brings it back.
 *
 * `recorder` is who made it, found by the address Pocket gives (a sales CRM user, a CS Portal account, a Root admin)
 * or as mapped by hand (PocketPerson). `client` is who it was with: the lead on that person's call at the same time,
 * the students of the LMS meeting then, or a name typed by a root admin (`by: "hand"`, never replaced by a match).
 * `candidates` holds the ones that fitted when more than one did.
 */

export type PocketState = "stored" | "fetch_failed" | "ignored";
export type PocketClientKind = "lead" | "student" | "meeting" | "manual";
export type PocketClientBy = "3cx" | "lms_meeting" | "hand";

export interface IPocketSegment { start: number; end: number; speaker: string; name: string; text: string }
export interface IPocketActionItem { id: string; title: string; dueDate: string; status: string; done: boolean }
export interface IPocketRecorder {
  email: string;
  pocketUserId: string;
  pocketName: string;
  portal: string;
  portalName: string;
  userId: string;
  name: string;
  role: string;
  /** How they were found: by the address, a hand mapping, or not at all. */
  how: "email" | "map" | "";
}
export interface IPocketClient {
  kind: PocketClientKind;
  portal: string;
  portalName: string;
  /** The lead's id in its CRM, the LMS meeting's id; empty where the portal gives a name only. */
  id: string;
  name: string;
  by: PocketClientBy;
  /** What it was matched on, for the page: "3CX call 14:02", the meeting's title… */
  detail: string;
  setBy: string;
  at: Date | null;
}

export interface IPocketRecording {
  _id: Types.ObjectId;
  pocketId: string;
  state: PocketState;
  needsFetch: boolean;
  attempts: number;
  lastError: string;
  via: "webhook" | "poll" | "hand";
  lastEvent: string;
  lastEventAt: Date | null;

  title: string;
  recordingAt: Date | null;
  durationSec: number;
  language: string;
  pocketState: string;
  tags: string[];
  summary: { title: string; markdown: string; bullets: string[] };
  actionItems: IPocketActionItem[];
  transcript: IPocketSegment[];
  speakers: { label: string; name: string }[];
  pocketCreatedAt: Date | null;
  pocketUpdatedAt: Date | null;
  fetchedAt: Date | null;

  recorder: IPocketRecorder;
  client: IPocketClient | null;
  candidates: { kind: PocketClientKind; portal: string; id: string; name: string; detail: string }[];
  matchTries: number;
  matchError: string;
  matchedAt: Date | null;

  removedBy: string;
  removedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const recorderSchema = new Schema<IPocketRecorder>(
  {
    email: { type: String, default: "", lowercase: true, trim: true },
    pocketUserId: { type: String, default: "" },
    pocketName: { type: String, default: "" },
    portal: { type: String, default: "" },
    portalName: { type: String, default: "" },
    userId: { type: String, default: "" },
    name: { type: String, default: "" },
    role: { type: String, default: "" },
    how: { type: String, enum: ["email", "map", ""], default: "" },
  },
  { _id: false },
);

const clientSchema = new Schema<IPocketClient>(
  {
    kind: { type: String, enum: ["lead", "student", "meeting", "manual"], required: true },
    portal: { type: String, default: "" },
    portalName: { type: String, default: "" },
    id: { type: String, default: "" },
    name: { type: String, default: "" },
    by: { type: String, enum: ["3cx", "lms_meeting", "hand"], required: true },
    detail: { type: String, default: "" },
    setBy: { type: String, default: "" },
    at: { type: Date, default: null },
  },
  { _id: false },
);

const pocketRecordingSchema = new Schema<IPocketRecording>(
  {
    pocketId: { type: String, required: true, unique: true, trim: true },
    state: { type: String, enum: ["stored", "fetch_failed", "ignored"], default: "stored" },
    needsFetch: { type: Boolean, default: false },
    attempts: { type: Number, default: 0 },
    lastError: { type: String, default: "" },
    via: { type: String, enum: ["webhook", "poll", "hand"], default: "poll" },
    lastEvent: { type: String, default: "" },
    lastEventAt: { type: Date, default: null },

    title: { type: String, default: "" },
    recordingAt: { type: Date, default: null },
    durationSec: { type: Number, default: 0 },
    language: { type: String, default: "" },
    pocketState: { type: String, default: "" },
    tags: { type: [String], default: [] },
    summary: {
      title: { type: String, default: "" },
      markdown: { type: String, default: "" },
      bullets: { type: [String], default: [] },
    },
    actionItems: {
      type: [new Schema<IPocketActionItem>(
        { id: String, title: String, dueDate: String, status: String, done: Boolean },
        { _id: false },
      )],
      default: [],
    },
    transcript: {
      type: [new Schema<IPocketSegment>(
        { start: Number, end: Number, speaker: String, name: String, text: String },
        { _id: false },
      )],
      default: [],
    },
    speakers: { type: [new Schema({ label: String, name: String }, { _id: false })], default: [] },
    pocketCreatedAt: { type: Date, default: null },
    pocketUpdatedAt: { type: Date, default: null },
    fetchedAt: { type: Date, default: null },

    recorder: { type: recorderSchema, default: () => ({}) },
    client: { type: clientSchema, default: null },
    candidates: {
      type: [new Schema({ kind: String, portal: String, id: String, name: String, detail: String }, { _id: false })],
      default: [],
    },
    matchTries: { type: Number, default: 0 },
    matchError: { type: String, default: "" },
    matchedAt: { type: Date, default: null },

    removedBy: { type: String, default: "" },
    removedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

pocketRecordingSchema.index({ recordingAt: -1 });
pocketRecordingSchema.index({ state: 1, recordingAt: -1 });
pocketRecordingSchema.index({ "recorder.email": 1, recordingAt: -1 });
pocketRecordingSchema.index({ "recorder.portal": 1, "recorder.userId": 1, recordingAt: -1 });
pocketRecordingSchema.index({ needsFetch: 1, updatedAt: 1 });

export const PocketRecording = mongoose.model<IPocketRecording>("PocketRecording", pocketRecordingSchema);

/*
 * How the link with Pocket is doing — the Connection tab's "last recording in" and "last run", kept in the database so
 * they survive a restart and read the same from any process. One document, `_id: "pocket"`.
 *
 * `syncFrom` is fixed the first time Pocket is switched on here when POCKET_SYNC_FROM is not set, so a restart never
 * widens what is taken.
 */
export interface IPocketSyncState {
  _id: string;
  syncFrom: Date | null;
  lastPollAt: Date | null;
  lastPollOk: boolean;
  lastPollError: string;
  lastPollSeen: number;
  lastPollFetched: number;
  lastWebhookAt: Date | null;
  lastWebhookEvent: string;
  lastTestAt: Date | null;
  lastTestOk: boolean;
  lastTestMessage: string;
}

const pocketSyncStateSchema = new Schema<IPocketSyncState>(
  {
    _id: { type: String, required: true },
    syncFrom: { type: Date, default: null },
    lastPollAt: { type: Date, default: null },
    lastPollOk: { type: Boolean, default: false },
    lastPollError: { type: String, default: "" },
    lastPollSeen: { type: Number, default: 0 },
    lastPollFetched: { type: Number, default: 0 },
    lastWebhookAt: { type: Date, default: null },
    lastWebhookEvent: { type: String, default: "" },
    lastTestAt: { type: Date, default: null },
    lastTestOk: { type: Boolean, default: false },
    lastTestMessage: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false },
);

export const PocketSyncState = mongoose.model<IPocketSyncState>("PocketSyncState", pocketSyncStateSchema);
