import { Router } from "express";
import {
  audio, detail, list, mapPerson, people, person, refetch, remove, setClient, status, syncNow, test, unmapPerson,
} from "../controllers/pocketController.js";
import { authenticate, requireRole } from "../middleware/auth.js";

/*
 * Pocket recordings (the user, 2026-12-07: "only in root") — root admins only, like the 3CX calls page: they are
 * everybody's conversations with clients. Guarded here as well as hidden in the menu.
 */
const router = Router();
router.use(authenticate, requireRole("root_admin"));

// The Connection tab: how Pocket is doing, one read of it, and asking it now rather than at the next poll.
router.get("/status", status);
router.post("/status/test", test);
router.post("/sync", syncNow);

// The recordings: a period's list, one in full, its audio, the client by hand, not work, asked of Pocket again.
router.get("/recordings", list);
router.get("/recordings/:id", detail);
router.get("/recordings/:id/audio-link", audio);
router.patch("/recordings/:id/client", setClient);
router.post("/recordings/:id/refetch", refetch);
router.delete("/recordings/:id", remove);

// One person's, for the card on their Salesperson or CSE page.
router.get("/person", person);

// Who the recordings came from, and the Pocket users said by hand to be somebody.
router.get("/people", people);
router.put("/people", mapPerson);
router.delete("/people", unmapPerson);

export default router;
