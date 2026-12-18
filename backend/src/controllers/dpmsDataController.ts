/**
 * DPMS Task 04A: the data source engine's API. Every route sits behind Root's sign-in, DPMS's dpmsAccess (which
 * also makes impersonated sessions read-only) and the permission its route names; each service checks the source's
 * or company's scope again, and the readers cut their answers to the user's access.
 */
import type { Response, NextFunction } from "express";
import { sendError, sendSuccess } from "../utils/response.js";
import type { AuthenticatedRequest } from "../types/index.js";
import type { DpmsRequest } from "../middleware/dpmsAuth.js";
import type { Access } from "../services/dpms/authz/engine.js";
import * as reg from "../services/dpms/data/registry.js";
import * as maps from "../services/dpms/data/mappings.js";
import * as sync from "../services/dpms/data/sync.js";
import * as q from "../services/dpms/data/query.js";
import * as alerts from "../services/dpms/data/alerts.js";
import * as ready from "../services/dpms/data/readiness.js";

const accOf = (req: AuthenticatedRequest): Access => (req as DpmsRequest).dpms!;
const body = (req: AuthenticatedRequest) => (req.body ?? {}) as Record<string, unknown>;
const handle = (message: string, fn: (req: AuthenticatedRequest) => Promise<unknown>, status = 200) =>
  async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      sendSuccess(res, message, await fn(req), status);
    } catch (error) {
      const e = error as { statusCode?: number; problems?: unknown; message: string };
      if (e.statusCode && e.problems) return sendError(res, e.message, e.statusCode, { problems: e.problems });
      next(error);
    }
  };
const kindOf = (req: AuthenticatedRequest): maps.MappingKind => {
  const k = String(req.params.kind);
  if (k !== "identity" && k !== "org" && k !== "campaign") throw Object.assign(new Error("Unknown mapping kind"), { statusCode: 404 });
  return k;
};

export const dataOverview = handle("Data sources overview", (req) => q.overview(accOf(req)));

export const listSourcesH = handle("Data sources", (req) => reg.listSources(accOf(req)));
export const createSourceH = handle("Data source registered", (req) => reg.createSource(accOf(req), body(req)), 201);
export const getSourceH = handle("Data source", (req) => reg.getSource(accOf(req), req.params.id));
export const updateSourceH = handle("Data source saved", (req) => reg.updateSource(accOf(req), req.params.id, body(req)));
export const sourceStatusH = handle("Status changed", (req) => reg.setSourceStatus(accOf(req), req.params.id, String(body(req).status ?? ""), body(req).reason));
export const credentialH = handle("Credential reference saved", (req) => reg.setCredentialRef(accOf(req), req.params.id, body(req)));
export const testConnectionH = handle("Connection tested", (req) => reg.testConnection(accOf(req), req.params.id));
export const collectH = handle("Collection started", (req) => sync.startCollection(accOf(req), req.params.id, {
  mode: body(req).mode as "INCREMENTAL" | "FULL" | "BACKFILL" | "REPLAY" | undefined, from: body(req).from as string | undefined, to: body(req).to as string | undefined, trigger: "MANUAL",
}), 202);
export const importH = handle("File imported", (req) => sync.importCsv(accOf(req), req.params.id, body(req)), 201);
export const manualH = handle("Figures entered", (req) => sync.enterManual(accOf(req), req.params.id, body(req)), 201);

export const listBatchesH = handle("Collection batches", (req) => q.listBatches(accOf(req), req.query as Record<string, unknown>));
export const getBatchH = handle("Collection batch", (req) => q.getBatch(accOf(req), req.params.id));
export const verifyBatchH = handle("Batch verified", (req) => sync.verifyBatch(accOf(req), req.params.id, body(req).reason));
export const rejectBatchH = handle("Batch rejected", (req) => sync.rejectBatch(accOf(req), req.params.id, body(req).reason));
export const reprocessBatchH = handle("Batch reprocessed", (req) => sync.reprocessBatch(accOf(req), req.params.id));

export const listExceptionsH = handle("Data quality exceptions", (req) => q.listExceptions(accOf(req), req.query as Record<string, unknown>));
export const ignoreExceptionH = handle("Exception set aside", (req) => sync.ignoreException(accOf(req), req.params.id, body(req).reason));

export const listObservationsH = handle("Collected data", (req) => q.listObservations(accOf(req), req.query as Record<string, unknown>));
export const observationHistoryH = handle("Correction history", (req) => q.observationHistory(accOf(req), req.params.id));

export const listMetricsH = handle("Metrics", () => reg.listMetrics());
export const createMetricH = handle("Metric draft saved", (req) => reg.createMetricDraft(accOf(req), body(req)), 201);
export const updateMetricH = handle("Metric draft saved", (req) => reg.updateMetricDraft(accOf(req), req.params.id, body(req)));
export const publishMetricH = handle("Metric published", (req) => reg.publishMetric(accOf(req), req.params.id, body(req)));
export const retireMetricH = handle("Metric retired", (req) => reg.retireMetric(accOf(req), req.params.id, body(req).reason));
export const discardMetricH = handle("Metric draft discarded", (req) => reg.discardMetricDraft(accOf(req), req.params.id));

export const listMappingsH = handle("Mappings", (req) => maps.listMappings(accOf(req), kindOf(req), req.query as Record<string, unknown>));
export const createIdentityH = handle("Identity mapping saved", (req) => maps.createIdentity(accOf(req), body(req), { verify: body(req).verify === true }), 201);
export const createOrgMapH = handle("Organization mapping saved", (req) => maps.createOrgMap(accOf(req), body(req)), 201);
export const createCampaignH = handle("Campaign ownership saved", (req) => maps.createCampaignOwner(accOf(req), body(req)), 201);
export const verifyMappingH = handle("Mapping verified", (req) => maps.verifyMapping(accOf(req), kindOf(req), req.params.id, body(req).reason));
export const closeMappingH = handle("Mapping closed", (req) => maps.closeMapping(accOf(req), kindOf(req), req.params.id, body(req)));

export const currencyH = handle("Currency configuration", () => reg.currencyView());
export const addCurrencyH = handle("Currency added", (req) => reg.addCurrency(accOf(req), body(req)), 201);
export const addRateH = handle("Exchange rate added", (req) => reg.addRate(accOf(req), body(req)), 201);
export const withdrawRateH = handle("Exchange rate withdrawn", (req) => reg.withdrawRate(accOf(req), req.params.id, body(req).reason));
export const weekendH = handle("Working week saved", (req) => reg.setWeekend(accOf(req), body(req)));

/* ── Task 04B ─────────────────────────────────────────────────────────────── */

export const verifyCurrencyH = handle("Currency verified", (req) => reg.verifyCurrency(accOf(req), req.params.code, body(req).reason));
export const excelH = handle("Workbook imported", (req) => sync.importExcel(accOf(req), req.params.id, body(req)), 201);
export const previewH = handle("Preview (nothing stored)", (req) => sync.previewSource(accOf(req), req.params.id, body(req)));
export const reattributeH = handle("Re-attribution started", (req) => sync.reattribute(accOf(req), req.params.id, body(req)), 201);
export const acceptCoverageH = handle("Coverage accepted", (req) => sync.acceptCoverage(accOf(req), req.params.id, req.params.metric, body(req).reason));
export const lineageH = handle("Data lineage", (req) => q.lineage(accOf(req), req.params.id));
export const aggregateH = handle("Totals", (req) => {
  const x = req.query as Record<string, string>;
  return q.aggregate(accOf(req), { metric: String(x.metric ?? ""), groupBy: x.groupBy, official: x.official === "true", from: x.from, to: x.to, company: x.company, source: x.source, asOfSeq: x.asOfSeq ? Number(x.asOfSeq) : undefined });
});
export const coverageH = handle("Source coverage", (req) => q.coverage(accOf(req)));
export const snapshotH = handle("Data snapshot", () => q.snapshot());
export const readinessH = handle("Integration readiness", (req) => ready.integrationReadiness(accOf(req)));
export const marketingReadinessH = handle("Marketing data readiness", (req) => ready.marketingReadiness(accOf(req), req.query as Record<string, unknown>));
export const listAlertRulesH = handle("Alert rules", (req) => alerts.listAlertRules(accOf(req)));
export const createAlertRuleH = handle("Alert rule saved", (req) => alerts.saveAlertRule(accOf(req), null, body(req)), 201);
export const updateAlertRuleH = handle("Alert rule saved", (req) => alerts.saveAlertRule(accOf(req), req.params.id, body(req)));
export const listAlertsH = handle("Alerts", (req) => alerts.listAlerts(accOf(req), req.query as Record<string, unknown>));
