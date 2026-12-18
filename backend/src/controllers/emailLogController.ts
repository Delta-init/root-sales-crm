import type { Response, NextFunction } from "express";
import { EmailLog, EMAIL_KINDS } from "../models/EmailLog.js";
import { sendSuccess } from "../utils/response.js";
import type { AuthenticatedRequest } from "../types/index.js";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** GET /email-logs — the Root portal's own sent mail, newest first, with filters and counts. Root admins only. */
export const listEmailLogs = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const q = req.query as Record<string, string | undefined>;
    const filter: Record<string, unknown> = {};
    if (q.kind && (EMAIL_KINDS as readonly string[]).includes(q.kind)) filter.kind = q.kind;
    if (q.status && ["SENT", "FAILED", "NOT_CONFIGURED"].includes(q.status)) filter.status = q.status;
    if (q.q?.trim()) {
      const re = new RegExp(escape(q.q.trim().slice(0, 100)), "i");
      filter.$or = [{ to: re }, { subject: re }];
    }
    const at: Record<string, Date> = {};
    if (q.from && /^\d{4}-\d{2}-\d{2}$/.test(q.from)) at.$gte = new Date(`${q.from}T00:00:00+04:00`);
    if (q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.to)) at.$lt = new Date(new Date(`${q.to}T00:00:00+04:00`).getTime() + 86_400_000);
    if (Object.keys(at).length) filter.at = at;
    const limit = Math.min(200, Math.max(1, Number(q.limit) || 50));
    const page = Math.max(1, Number(q.page) || 1);
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [items, total, last30] = await Promise.all([
      EmailLog.find(filter).sort({ at: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      EmailLog.countDocuments(filter),
      EmailLog.aggregate<{ _id: { kind: string; status: string }; n: number }>([{ $match: { at: { $gte: since } } }, { $group: { _id: { kind: "$kind", status: "$status" }, n: { $sum: 1 } } }]),
    ]);
    sendSuccess(res, "Email logs", { items, total, page, limit, last30: last30.map((r) => ({ kind: r._id.kind, status: r._id.status, n: r.n })) });
  } catch (error) {
    next(error);
  }
};
