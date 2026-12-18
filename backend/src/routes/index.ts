import { Router } from "express";
import authRoutes from "./authRoutes.js";
import orgRoutes from "./orgRoutes.js";
import accessRoutes from "./accessRoutes.js";
import ssoRoutes from "./ssoRoutes.js";
import reportRoutes from "./reportRoutes.js";
import trackerRoutes from "./trackerRoutes.js";
import repRoutes from "./repRoutes.js";
import serviceRoutes from "./serviceRoutes.js";
import mentorRoutes from "./mentorRoutes.js";
import taskRoutes from "./taskRoutes.js";
import trafficRoutes from "./trafficRoutes.js";
import portalReportRoutes from "./portalReportRoutes.js";
import pendingRoutes from "./pendingRoutes.js";
import salespersonRoutes from "./salespersonRoutes.js";
import callRoutes from "./callRoutes.js";
import cseRoutes from "./cseRoutes.js";
import commissionPlanRoutes from "./commissionPlanRoutes.js";
import backupRoutes from "./backupRoutes.js";
import emailLogRoutes from "./emailLogRoutes.js";
import salesTvRoutes from "./salesTvRoutes.js";
import managerTvRoutes from "./managerTvRoutes.js";
import tvHideRoutes from "./tvHideRoutes.js";
import publicRoutes from "./publicRoutes.js";
import tvMediaRoutes from "./tvMediaRoutes.js";
import csTvAmountsRoutes from "./csTvAmountsRoutes.js";
import classTvRoutes from "./classTvRoutes.js";
import mentorsTvRoutes from "./mentorsTvRoutes.js";
import bookedMeetingsRoutes from "./bookedMeetingsRoutes.js";
import csMentorsTvRoutes from "./csMentorsTvRoutes.js";
import walletRoutes from "./walletRoutes.js";
import rewardRoutes from "./rewardRoutes.js";
import mentorKpiRoutes from "./mentorKpiRoutes.js";
import reportOrgRoutes from "./reportOrgRoutes.js";
import pocketRoutes from "./pocketRoutes.js";
import dpmsRoutes from "./dpmsRoutes.js";

const router = Router();

router.use("/auth", authRoutes);
router.use("/orgs", orgRoutes);
router.use("/sso", ssoRoutes);
router.use("/access", accessRoutes);
router.use("/reports", reportRoutes);
router.use("/tracker", trackerRoutes);
router.use("/rep", repRoutes);
router.use("/service", serviceRoutes);
router.use("/mentors", mentorRoutes);
router.use("/tasks", taskRoutes);
router.use("/traffic", trafficRoutes);
router.use("/pending", pendingRoutes);
// Reports, a tab per portal — what got done in a period (2026-10-17).
router.use("/portal-reports", portalReportRoutes);
// The Report Org, the org inside Root: its Finance and revenue reports, read from finance (2026-11-26). Root admins.
router.use("/report-org", reportOrgRoutes);
router.use("/salespeople", salespersonRoutes);
// Every portal's 3CX calls and recordings (2026-10-14).
router.use("/calls", callRoutes);
router.use("/cses", cseRoutes);
// The meetings a salesperson or CS booked with the mentors (2026-11-18) — their pages' Meetings card.
router.use("/meetings-booked", bookedMeetingsRoutes);
router.use("/commission-plans", commissionPlanRoutes);
// Every portal's database, into R2 twice a day (2026-10-16).
router.use("/backups", backupRoutes);
router.use("/email-logs", emailLogRoutes);
// Sales TV: Dubai Sales, Draw and Remote on one screen (2026-10-20) — root admins here,
// and the open copy for the office TVs under /public (no sign-in, no emails).
router.use("/sales-tv", salesTvRoutes);
router.use("/manager-tv", managerTvRoutes);
router.use("/tv-hide", tvHideRoutes);
router.use("/public", publicRoutes);
// The office TVs' photos and videos (2026-11-02) — root admins; the TVs read theirs from /public/tv (index.ts).
router.use("/tv-media", tvMediaRoutes);
// Amounts typed for a Bangalore CS that CS Portal's CS TV shows like payments (2026-11-14) — root admins; kept in CS Portal.
router.use("/cs-tv-amounts", csTvAmountsRoutes);
// The Class TV's recorded lines (2026-11-14) — root admins; the TVs read the board and the recordings from /public.
router.use("/class-tv", classTvRoutes);
// The Mentors TV (2026-11-17): mentors' revenue — course payments after their meetings.
router.use("/mentors-tv", mentorsTvRoutes);
router.use("/cs-mentors-tv", csMentorsTvRoutes);
// My Wallet, from the HRMS (2026-11-04) — everyone signed in, their own only.
router.use("/wallet", walletRoutes);
// The sales CRMs' gift rewards: targets, gifts and the gifts chosen (2026-11-04) — root admins.
router.use("/rewards", rewardRoutes);
// Mentor KPIs: the plan (weights, targets) kept and approved here, and every mentor's points worked out here (2026-11-09).
router.use("/mentor-kpis", mentorKpiRoutes);
// Pocket recordings (2026-12-07): Root's own copy of each, with who made it and who it was with — root admins.
// Pocket's webhook is mounted in index.ts, ahead of the JSON body reader.
router.use("/pocket", pocketRoutes);

router.get("/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// DPMS, the performance system (Task 001, 2026-12-17): its HRMS sync. Root admins until DPMS grants exist.
router.use("/dpms", dpmsRoutes);

export default router;
