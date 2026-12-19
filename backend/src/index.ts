import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { env } from "./config/env.js";
import { connectDB } from "./config/db.js";
import { corsOptions, allowedOrigins } from "./config/cors.js";
import routes from "./routes/index.js";
import tvPublicRoutes from "./routes/tvPublicRoutes.js";
import { verify as verifySsoToken } from "./controllers/ssoController.js";
import { errorHandler, notFound } from "./middleware/errorHandler.js";
import { startTrafficWorker } from "./services/trafficService.js";
import { startBackupWorker } from "./services/backupService.js";
import { startMentorKpiWorker } from "./services/mentorKpiService.js";
import pocketWebhookRoutes from "./routes/pocketWebhookRoutes.js";
import { startPocketWorker } from "./services/pocketService.js";
import { startDpmsWorker } from "./services/dpms/syncService.js";

const app = express();

app.set("trust proxy", 1); // behind nginx — needed for real client IPs in the audit log

// The office TVs' photos and videos (2026-11-02): open to the other portals' TV pages, so ahead of helmet's
// same-origin rules and the CORS allow-list (routes/tvPublicRoutes.ts).
app.use("/api/v1/public/tv", tvPublicRoutes);

// Pocket's webhook (2026-12-07): its signature is over the raw bytes, so ahead of the JSON body reader below
// (routes/pocketWebhookRoutes.ts). Only POST /api/v1/public/pocket/webhook stops here; anything else goes on.
app.use("/api/v1/public/pocket", pocketWebhookRoutes);

app.use(helmet());
app.use(cors(corsOptions));
app.options("*", cors(corsOptions)); // answer preflight on every route
// DPMS file uploads (CSV up to 2 MB; .xlsx up to 5 MB, base64): a larger body on those three routes only.
app.use(/^\/api\/v1\/dpms\/data\/sources\/[^/]+\/(import|import-excel|preview)$/, express.json({ limit: "8mb" }));
app.use(express.json({ limit: "1mb" }));
app.use(morgan(env.NODE_ENV === "production" ? "combined" : "dev"));

// Same prefix as the three CRMs, so nginx config and client code stay uniform.
app.use("/api/v1", routes);

// Deliberately outside /api/v1: the CRM backends already call
// `${ROOT_ERP_API_URL}/api/auth/verify-sso-token`, and Delta ships that path in
// production today. Matching it here avoids editing deployed CRM code.
app.get("/api/auth/verify-sso-token", verifySsoToken);

app.use(notFound);
app.use(errorHandler);

const start = async () => {
  await connectDB();
  app.listen(Number(env.PORT), () => {
    console.log(`Root CRM API listening on :${env.PORT} (${env.NODE_ENV})`);
    console.log(`CORS allowed origins: ${allowedOrigins.join(", ")}`);
  });
  // Leads a CRM could not take are tried again from here. One process runs it;
  // TRAFFIC_WORKER=false keeps a second one sharing the database from doubling up.
  if (env.TRAFFIC_WORKER !== "false") {
    startTrafficWorker(Math.max(1000, Number(env.TRAFFIC_WORKER_INTERVAL_MS) || 30_000));
  }
  // Every portal's database into R2, twice a day. BACKUP_WORKER=false for a second process.
  startBackupWorker();
  // Last month's mentor KPIs frozen on the 1st. MENTOR_KPI_WORKER=false for a second process.
  startMentorKpiWorker();
  // Pocket recordings asked of Pocket every few minutes, while a key is set. POCKET_WORKER=false for a second process.
  startPocketWorker();
  // DPMS Task 04A: data collection on schedule, off unless DPMS_DATA_WORKER=true.
  void import("./services/dpms/data/sync.js").then((m) => m.startDataWorker());
  // DPMS Task 07: the calculation worker and scheduler, each off unless DPMS_CALC_WORKER=on / DPMS_CALC_SCHEDULER=on.
  void import("./services/dpms/calc/worker.js").then((m) => m.startCalcWorker());
  // DPMS: the organization read from HRMS once a day. DPMS_WORKER=false for a second process.
  startDpmsWorker();
};

start();

export default app;
