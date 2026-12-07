import express, { Router } from "express";
import rateLimit from "express-rate-limit";
import { receiveWebhook } from "../controllers/pocketController.js";

/*
 * Pocket's webhook (2026-12-07): POST /api/v1/public/pocket/webhook — the address pasted into the Pocket app.
 *
 * Mounted in index.ts ahead of the JSON body reader, because Pocket's signature is over the exact bytes it sent and
 * those are gone once something has parsed them. No sign-in: the signature (POCKET_WEBHOOK_SECRET) is what lets a
 * delivery in. Large enough for a long meeting's transcript.
 */
const router = Router();

const limiter = rateLimit({
  windowMs: 60_000,
  limit: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many deliveries" },
});

router.post("/webhook", limiter, express.raw({ type: () => true, limit: "20mb" }), receiveWebhook);

export default router;
