import type { Response, NextFunction } from "express";
import { sendError } from "../utils/response.js";
import type { AuthenticatedRequest } from "../types/index.js";
import { accessFor, resolveMode, type Access } from "../services/dpms/authz/engine.js";
import { denied, impersonatedAccess } from "../services/dpms/authz/admin.js";

/**
 * DPMS authorization middleware (Task 03, 2026-12-17). Runs after Root's `authenticate`.
 *
 * root_only mode (default): only Root root admins reach DPMS, and they pass every check, as before Task 03.
 * grants mode: everybody signed in to Root is checked against their DPMS grants. Nobody without a grant gets in;
 * what each endpoint returns is then cut to the user's scopes by the resource-level checks.
 *
 * The user is always the signed-in Root account. Nothing in the request can change who they are.
 *
 * Task 03 review:
 *  - A6: the mode is the recorded one (resolveMode). If the server's setting disagrees or is misspelt, every DPMS
 *    request is refused with 503: DPMS never falls back to another mode by accident.
 *  - A2: while somebody views the portal as another person, every DPMS request is audited with both names, and
 *    nothing may be changed or exported: reads only.
 */

export type DpmsRequest = AuthenticatedRequest & { dpms?: Access };

export const dpmsAccess = async (req: DpmsRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!req.admin) return sendError(res, "Sign in first", 401);
    const state = await resolveMode();
    if (!state.mode) {
      console.error(`[dpms] refusing every request: ${state.problem}`);
      return sendError(res, "DPMS is unavailable: its access-control mode is misconfigured. An administrator must correct it.", 503);
    }
    if (state.mode === "root_only" && req.admin.role !== "root_admin") {
      return sendError(res, "You do not have permission to perform this action", 403);
    }
    const acc = await accessFor({ adminId: req.admin.adminId, email: req.admin.email, role: req.admin.role }, state.mode);
    req.dpms = acc;
    const by = req.admin.impersonatedBy;
    if (by) {
      const path = req.originalUrl.split("?")[0];
      const sensitive = req.method !== "GET" || /\/employees\/export\/?$/.test(path);
      await impersonatedAccess(acc, by, { method: req.method, path, refused: sensitive });
      if (sensitive) return sendError(res, "Nothing can be changed or exported while viewing as somebody else", 403);
    }
    next();
  } catch (error) {
    next(error);
  }
};

/** The user holds this permission at some scope; the handler still checks the resource. */
export const requirePermission = (permission: string) => async (req: DpmsRequest, res: Response, next: NextFunction): Promise<void> => {
  const acc = req.dpms;
  if (!acc) return sendError(res, "Sign in first", 401);
  if (!acc.has(permission)) {
    if (permission === "security.manage" || permission === "policy.manage" || permission === "sync.run") {
      await denied(acc, `permission.${permission}`, { path: req.originalUrl.split("?")[0], method: req.method }).catch(() => undefined);
    }
    return sendError(res, "You do not have permission to perform this action", 403);
  }
  next();
};

/** Changes to access can't be made while looking at the portal as somebody else. */
export const notImpersonating = (req: DpmsRequest, res: Response, next: NextFunction): void => {
  if (req.admin?.impersonatedBy) return sendError(res, "Access can't be changed while viewing as somebody else", 403);
  next();
};
