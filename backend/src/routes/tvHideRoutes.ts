import { Router, type Response, type NextFunction } from "express";
import { authenticate, requireRole } from "../middleware/auth.js";
import { salesTv } from "../services/salesTvService.js";
import { cleanItems, hiddenList, isTvHideScreen, setHidden } from "../services/tvHideService.js";
import { record } from "../services/auditService.js";
import { sendError, sendSuccess } from "../utils/response.js";
import type { AuthenticatedRequest } from "../types/index.js";

/*
 * Hide people on the Sales TV / Manager TV (the user, 2026-12-09). Root admins only, like the TVs' pages.
 *   GET /tv-hide/:screen  who is hidden, and everybody the screen could show (each CRM's table, nobody hidden)
 *   PUT /tv-hide/:screen  { people: [{ crm, id, name }] } — the whole list; the ones left out are shown again
 */
const router = Router();
router.use(authenticate, requireRole("root_admin"));

router.get("/:screen", async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const screen = req.params.screen;
    if (!isTvHideScreen(screen)) { sendError(res, "No such TV", 404); return; }
    const [hidden, tv] = await Promise.all([hiddenList(screen), salesTv({ withBosses: screen === "manager-tv" })]);
    const crms = tv.crms.map((c) => ({
      code: c.code, name: c.name, status: c.status, error: c.error,
      people: [...c.people, ...(c.hiddenPeople ?? [])].map((p) => ({ id: p.id, name: p.name, team: p.team })),
    }));
    sendSuccess(res, "TV hide list", { screen, hidden, crms });
  } catch (error) {
    next(error);
  }
});

router.put("/:screen", async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const screen = req.params.screen;
    if (!isTvHideScreen(screen)) { sendError(res, "No such TV", 404); return; }
    const items = cleanItems((req.body ?? {}).people);
    if (!items) { sendError(res, "Send the people to hide as a list", 400); return; }
    const changed = await setHidden(screen, items, req.admin!.email);
    if (changed.added.length || changed.shown.length) {
      await record(req, "tv_hide_changed", {
        adminId: req.admin!.adminId,
        adminEmail: req.admin!.email,
        org: null,
        detail: `${screen}: hidden ${changed.added.join(", ") || "nobody"}; shown again ${changed.shown.join(", ") || "nobody"}`.slice(0, 1000),
      });
    }
    sendSuccess(res, "Saved", { screen, hidden: await hiddenList(screen), ...changed });
  } catch (error) {
    next(error);
  }
});

export default router;
