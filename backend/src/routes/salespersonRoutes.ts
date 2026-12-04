import { Router } from "express";
import { list, detail, leads, breakdown } from "../controllers/salespersonController.js";
import { authenticate, requireSalespeopleAccess } from "../middleware/auth.js";

// Everybody's sales figures across the CRMs: root admins, and whoever was given Salespeople access (2026-12-04).
const router = Router();
router.use(authenticate, requireSalespeopleAccess);

router.get("/", list);
router.get("/:code/:userId", detail);
router.get("/:code/:userId/leads", leads);
// What a stat card is made of (2026-10-14).
router.get("/:code/:userId/breakdown/:kind", breakdown);

export default router;
