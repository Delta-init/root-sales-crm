import type { Request, Response, NextFunction } from "express";
import {
  getPocketRecording, handleWebhook, listPocketPeople, listPocketRecordings, mapPocketPerson, personPocketRecordings, pocketAudioLink,
  pocketStatus, pollOnce, refetchPocketRecording, removePocketRecording, setPocketClient, testPocketConnection, unmapPocketPerson,
  verifyPocketSignature,
} from "../services/pocketService.js";
import { record } from "../services/auditService.js";
import { sendError, sendSuccess } from "../utils/response.js";
import type { AuthenticatedRequest } from "../types/index.js";

/* Pocket recordings (2026-12-07) — Root's own copy of each, root admins only (routes/pocketRoutes.ts). */

type Handler = (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>;
const handle = (label: string, run: (req: AuthenticatedRequest) => Promise<unknown>): Handler => async (req, res, next) => {
  try {
    sendSuccess(res, label, await run(req));
  } catch (error) {
    next(error);
  }
};
const query = (req: AuthenticatedRequest) => req.query as Record<string, unknown>;
const body = (req: AuthenticatedRequest) => (req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {});
const who = (req: AuthenticatedRequest) => ({ adminId: req.admin?.adminId ?? null, adminEmail: req.admin?.email ?? "" });

export const status = handle("Pocket", () => pocketStatus());
export const test = handle("Pocket connection", () => testPocketConnection());
export const syncNow = handle("Asked Pocket", () => pollOnce());
export const list = handle("Pocket recordings", (req) => listPocketRecordings(query(req)));
export const detail = handle("Pocket recording", (req) => getPocketRecording(String(req.params.id)));
export const audio = handle("Audio link", (req) => pocketAudioLink(String(req.params.id)));
export const refetch = handle("Asked Pocket again", (req) => refetchPocketRecording(String(req.params.id)));
export const person = handle("Pocket recordings", (req) => personPocketRecordings(query(req)));
export const people = handle("Pocket people", () => listPocketPeople());

export const setClient = handle("Client saved", async (req) => {
  const out = await setPocketClient(String(req.params.id), body(req), req.admin?.email ?? "");
  // The client's name stays out of the log: which recording, and that it was named or cleared, is enough.
  await record(req, "pocket_client_set", { ...who(req), detail: `${out.recording.pocketId}: ${out.cleared ? "cleared" : "named by hand"}` });
  return out.recording;
});

export const remove = handle("Recording taken out", async (req) => {
  const out = await removePocketRecording(String(req.params.id), req.admin?.email ?? "");
  await record(req, "pocket_recording_removed", { ...who(req), detail: `${out.pocketId}: not work` });
  return out;
});

export const mapPerson = handle("Person mapped", async (req) => {
  const out = await mapPocketPerson(body(req), req.admin?.email ?? "");
  await record(req, "pocket_person_mapped", { ...who(req), detail: `${out.email} → ${out.portal}` });
  return out;
});

export const unmapPerson = handle("Mapping removed", async (req) => {
  const out = await unmapPocketPerson(typeof req.query.email === "string" ? req.query.email : "");
  await record(req, "pocket_person_mapped", { ...who(req), detail: `${out.email}: cleared` });
  return out;
});

/**
 * POST /api/v1/public/pocket/webhook — Pocket's delivery. The signature is checked on the raw bytes; Pocket gets its
 * answer at once (it waits 30 seconds at most and never sends again), and the work happens after.
 */
export const receiveWebhook = (req: Request, res: Response): void => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const verdict = verifyPocketSignature(
    raw,
    String(req.headers["x-heypocket-timestamp"] ?? ""),
    String(req.headers["x-heypocket-signature"] ?? ""),
  );
  if (verdict === "no_secret") return sendError(res, "Pocket's webhook is not set up on this server — set POCKET_WEBHOOK_SECRET", 503);
  if (verdict === "bad") return sendError(res, "Bad signature", 401);
  if (verdict === "stale") return sendError(res, "Delivery too old", 401);
  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    return sendError(res, "Not JSON", 400);
  }
  sendSuccess(res, "Received");
  setImmediate(() => {
    handleWebhook(payload).catch((e) => console.error("🎙️ Pocket: a webhook delivery failed —", e instanceof Error ? e.message : e));
  });
};
