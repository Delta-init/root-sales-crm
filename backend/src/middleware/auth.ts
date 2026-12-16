import type { Response, NextFunction } from "express";
import type { AuthenticatedRequest, AdminRole } from "../types/index.js";
import { verifyAccessToken } from "../utils/jwt.js";
import { sendError } from "../utils/response.js";
import { AdminUser } from "../models/AdminUser.js";
import { capGrants, lockOf } from "../lib/office.js";

export const authenticate = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
      sendError(res, "Access token is required", 401);
      return;
    }

    const decoded = verifyAccessToken(authHeader.split(" ")[1]);

    // Reject rep tokens explicitly. Admin and rep sessions are signed with the
    // same secret, so without this a rep token fell through to the AdminUser
    // lookup and was refused only because its adminId happened to be
    // undefined — the right outcome for the wrong reason, and one that a
    // future payload change could quietly undo.
    if ((decoded as unknown as { kind?: string }).kind === "rep") {
      sendError(res, "This endpoint is for portal admins", 403);
      return;
    }

    // Hit the DB on every request rather than trusting the token alone. This
    // endpoint set can open three production CRMs, so revoking an admin has to
    // take effect immediately, not whenever their token happens to expire.
    const admin = await AdminUser.findById(decoded.adminId).select("status role email trafficAccess pendingAccess reportAccess salespeopleAccess office officeFinanceOrg officeHrmsOrg reportOrgAccess");
    if (!admin) {
      sendError(res, "Admin no longer exists", 401);
      return;
    }
    if (admin.status === "inactive") {
      sendError(res, "Your account has been deactivated", 403);
      return;
    }

    /*
     * Identity, standing and role all come from the record rather than the
     * token, which is what makes an impersonation token safe to hand out at
     * all: it can say who to be, and it cannot say what they may do. A root
     * admin looking at the portal as a member has exactly a member's reach,
     * because that is what the member's own row says.
     *
     * The one claim carried through untouched is who is really holding it.
     * Rebuilding this object from the database would otherwise drop it, and
     * every impersonated action would be recorded as the impersonated person
     * doing it themselves — which is the one thing this must never do.
     */
    /*
     * Kept to an office (2026-12-16), what they were given is cut to it here, once, so every gate below reads access
     * that is already the office's: a tab the office does not have is not theirs however their record reads, and
     * Lead traffic is nobody's who is kept to one. What each page then shows is cut where it is asked (lib/office.ts).
     */
    const lock = lockOf(admin);
    const grants = capGrants(lock, {
      trafficAccess: admin.trafficAccess ?? "none",
      pendingAccess: [...(admin.pendingAccess ?? [])],
      reportAccess: [...(admin.reportAccess ?? [])],
      salespeopleAccess: admin.salespeopleAccess === true,
      reportOrgAccess: admin.reportOrgAccess === true,
    });
    req.admin = {
      adminId: admin._id.toString(),
      email: admin.email,
      role: admin.role,
      ...grants,
      office: lock ? String(admin.office) : "all",
      officeFinanceOrg: lock ? admin.officeFinanceOrg ?? "" : "",
      officeHrmsOrg: lock ? admin.officeHrmsOrg ?? "" : "",
      ...(decoded.impersonatedBy ? { impersonatedBy: decoded.impersonatedBy } : {}),
    };

    next();
  } catch (error: unknown) {
    if (error instanceof Error) {
      if (error.name === "TokenExpiredError") {
        sendError(res, "Access token expired", 401);
        return;
      }
      if (error.name === "JsonWebTokenError") {
        sendError(res, "Invalid access token", 401);
        return;
      }
    }
    sendError(res, "Authentication failed", 401);
  }
};

/** Gate for actions a viewer must not perform — SSO launches, above all. */
export const requireRole =
  (...roles: AdminRole[]) =>
  (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.admin || !roles.includes(req.admin.role)) {
      sendError(res, "You do not have permission to perform this action", 403);
      return;
    }
    next();
  };

/**
 * Gate for the Lead traffic page: root admins, and whoever was given access.
 *
 * `view` lets somebody look; `manage` also lets them change the split and send
 * a lead by hand. Read from the record on every request, so taking it away
 * takes effect at once.
 */
export const requireTrafficAccess =
  (level: "view" | "manage") =>
  (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const a = req.admin;
    const allowed =
      !!a &&
      (a.role === "root_admin" ||
        a.trafficAccess === "manage" ||
        (level === "view" && a.trafficAccess === "view"));
    if (!allowed) {
      sendError(res, level === "manage" ? "You cannot change lead traffic" : "You do not have access to lead traffic", 403);
      return;
    }
    next();
  };

/**
 * Gate for one Pending tab: root admins, and whoever was given that tab (2026-10-24). The tab can depend on the
 * request — a sales CRM's is `sales:<code>`. Read from the record on every request, so taking it away takes effect at
 * once.
 */
export const requirePendingTab =
  (tab: string | ((req: AuthenticatedRequest) => string)) =>
  (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const a = req.admin;
    const want = typeof tab === "string" ? tab : tab(req);
    if (!a || (a.role !== "root_admin" && !(a.pendingAccess ?? []).includes(want as never))) {
      sendError(res, "You do not have access to this Pending tab", 403);
      return;
    }
    next();
  };

/** A Reports tab, for a root admin or somebody given it (Users → their page → Reports access, 2026-10-27). */
export const requireReportTab =
  (tab: string | ((req: AuthenticatedRequest) => string)) =>
  (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const a = req.admin;
    const want = typeof tab === "string" ? tab : tab(req);
    if (!a || (a.role !== "root_admin" && !(a.reportAccess ?? []).includes(want as never))) {
      sendError(res, "You do not have access to this report", 403);
      return;
    }
    next();
  };

/** The Salespeople page: root admins, and whoever was given it (Users → their page, 2026-12-04). */
export const requireSalespeopleAccess = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
  const a = req.admin;
  if (!a || (a.role !== "root_admin" && a.salespeopleAccess !== true)) {
    sendError(res, "You do not have access to Salespeople", 403);
    return;
  }
  next();
};

/**
 * The Report Org — finance's deep reports: root admins, and somebody kept to an office who was given it (Users →
 * their page, 2026-12-16). Kept to no office it is nobody else's: the cut in `authenticate` reads the tick as off.
 * What they then see is their office's organization alone (services/officeScope.ts).
 */
export const requireReportOrg = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
  const a = req.admin;
  if (!a || (a.role !== "root_admin" && a.reportOrgAccess !== true)) {
    sendError(res, "You do not have access to the Report Org", 403);
    return;
  }
  next();
};

/** Somebody who may open any sales CRM's Pending tab — the list of them is then cut to theirs. */
export const requireAnySalesPending = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
  const a = req.admin;
  if (!a || (a.role !== "root_admin" && !(a.pendingAccess ?? []).some((t) => t.startsWith("sales:")))) {
    sendError(res, "You do not have access to this Pending tab", 403);
    return;
  }
  next();
};
