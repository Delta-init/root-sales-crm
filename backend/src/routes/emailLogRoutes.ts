import { Router } from "express";
import { listEmailLogs } from "../controllers/emailLogController.js";
import { authenticate, requireRole } from "../middleware/auth.js";

const router = Router();

/* Email logs (2026-12-18): the Root portal's own sent mail. Root admins only, guarded here as well as hidden in the menu. */
router.use(authenticate, requireRole("root_admin"));
router.get("/", listEmailLogs);

export default router;
