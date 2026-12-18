/**
 * DPMS Task 04B: readiness views. The integration readiness matrix (which systems have a working, fixture-tested
 * adapter; which only a contract; what blocks each) and the Marketing CPL/CPQL data readiness. Neither scores
 * anything: CPL and CPQL are not computed, only whether their inputs are complete, official and reconciled.
 */
import type { Access } from "../authz/engine.js";
import { DpmsCollectionBatch, DpmsDataSource } from "../../../models/dpms/dataModels.js";
import { adapterFor } from "./adapters.js";
import "./adapters04b.js";
import { coversSource, DAY, httpError, tenant } from "./common.js";
import { aggregate } from "./query.js";

type Stage = "WORKING_FIXTURE_TESTED" | "CONTRACT_ONLY" | "BLOCKED";
/** From the Task 04B discovery (ADAPTER-CONTRACTS-AND-READINESS.md). Nothing here is connected to production. */
export const INTEGRATIONS: { system: string; adapter: string | null; crm?: string; stage: Stage; reads: string; blockers: string[] }[] = [
  { system: "HRMS attendance", adapter: "hrms-attendance", stage: "WORKING_FIXTURE_TESTED", reads: "attendance-day per employee and day; worked minutes", blockers: ["HRMS exposes no holidays: absences are never derived", "Production HMAC client for DPMS not issued", "attendance-day returns no employee id (matched by email)"] },
  { system: "Root lead traffic", adapter: "root-lead-traffic", stage: "WORKING_FIXTURE_TESTED", reads: "trafficleads (read-only): received, unique, invalid, duplicate ad leads", blockers: ["Campaign ownership mappings must be entered and verified"] },
  { system: "Delta Sales CRM", adapter: "crm-leads", crm: "delta", stage: "WORKING_FIXTURE_TESTED", reads: "leads (read-only): qualification state, original acquisition cohort", blockers: ["Read-only database user not created", "Qualification rules need Marketing sign-off"] },
  { system: "Draw CRM", adapter: "crm-leads", crm: "draw", stage: "WORKING_FIXTURE_TESTED", reads: "leads (read-only)", blockers: ["Read-only database user not created", "Draw computes no qualification today: rules must be agreed"] },
  { system: "Remote CRM", adapter: "crm-leads", crm: "remote", stage: "WORKING_FIXTURE_TESTED", reads: "leads (read-only)", blockers: ["Read-only database user not created"] },
  { system: "Bangalore CRM", adapter: "crm-leads", crm: "bangalore", stage: "CONTRACT_ONLY", reads: "leads (read-only); out of Marketing scope", blockers: ["Excluded from Marketing by scope rule", "Not needed before a Bangalore KPI exists"] },
  { system: "Finance ERP", adapter: "finance-expenses", stage: "BLOCKED", reads: "advertising expense lines, for reconciliation", blockers: ["Finance exposes aggregates only: an event-level expense endpoint is needed", "Finance FX direction defect (FINANCE-FX-DEFECT-REPORT.md) must be fixed before revenue is read"] },
  { system: "Media ERP (Meta, Google spend)", adapter: "media-erp-marketing", stage: "BLOCKED", reads: "marketing_data: native delivery spend per campaign and day", blockers: ["Media ERP has no read endpoint over marketing_data", "Google rows are labelled USD whatever the account currency: quarantined", "Whether the Meta/Google connectors run in production is not verified"] },
  { system: "Meta Ads (direct)", adapter: null, stage: "CONTRACT_ONLY", reads: "Insights API spend by campaign and day", blockers: ["Prefer Media ERP's existing integration; direct only if it proves unreliable", "App review and system-user token needed"] },
  { system: "Google Ads (direct)", adapter: null, stage: "CONTRACT_ONLY", reads: "GAQL campaign metrics.cost_micros by day, account currency", blockers: ["Developer token and OAuth client needed", "Prefer Media ERP after its currency defect is fixed"] },
  { system: "LMS", adapter: null, stage: "CONTRACT_ONLY", reads: "enrolments, completions, attendance of training", blockers: ["No service endpoint for metrics; its existing service routes use a named secret header and have no updatedSince filter"] },
  { system: "CS Portal", adapter: null, stage: "CONTRACT_ONLY", reads: "tickets, response and resolution times", blockers: ["No service endpoint"] },
  { system: "IT systems", adapter: null, stage: "BLOCKED", reads: "HRMS helpdesk (category it), machine security audits, Root backup runs", blockers: ["Bugs, incidents, uptime and deployments are not recorded anywhere (IT-DISCOVERY-REPORT.md)"] },
  { system: "CSV import", adapter: "csv-file", stage: "WORKING_FIXTURE_TESTED", reads: "the DPMS template, with column mapping", blockers: [] },
  { system: "Excel import", adapter: "excel-file", stage: "WORKING_FIXTURE_TESTED", reads: "first sheet of .xlsx, formulas refused", blockers: [] },
  { system: "Manual observations", adapter: "manual-entry", stage: "WORKING_FIXTURE_TESTED", reads: "entered figures, verified by a second person", blockers: [] },
];

export async function integrationReadiness(acc: Access) {
  const sources = await DpmsDataSource.find({ tenant: tenant() }).lean();
  const out = [];
  for (const i of INTEGRATIONS) {
    const adapter = i.adapter ? adapterFor(i.adapter) : null;
    const mine = [];
    for (const s of sources.filter((x) => i.adapter && x.adapterKey === i.adapter && (!i.crm || (x.config as Record<string, unknown>)?.crm === i.crm))) {
      if (!(await coversSource(acc, "datasource.view", s))) continue;
      const last = await DpmsCollectionBatch.findOne({ source: s._id, readiness: "READY" }).sort({ finishedAt: -1 }).select("finishedAt").lean();
      mine.push({ code: s.code, name: s.name, status: s.status, credential: s.credentialBinding?.status ?? "NONE", lastReadyAt: last?.finishedAt ?? null });
    }
    const { crm: _crm, ...row } = i;
    void _crm;
    out.push({ ...row, contractVersion: adapter?.contractVersion ?? null, productionConnected: false, sources: mine });
  }
  return { productionConnected: false, note: "No system is connected to production. Working adapters are tested against isolated fixtures only.", systems: out };
}

/* ── Marketing CPL / CPQL data readiness (no KPI) ─────────────────────────── */

const MARKETING_METRICS = ["AD_SPEND_DELIVERED", "AD_SPEND_MANUAL", "FINANCE_AD_PAYMENTS", "AD_LEADS_RECEIVED", "AD_LEADS_UNIQUE", "AD_LEADS_INVALID", "AD_LEADS_DUPLICATE", "LEADS_QUALIFIED", "LEADS_PENDING", "LEADS_UNQUALIFIED", "LEADS_DUPLICATE"] as const;

async function byCampaign(acc: Access, metric: string, official: boolean, from: string, to: string) {
  try {
    const r = await aggregate(acc, { metric, groupBy: "platformCampaign", official, from, to });
    return new Map(r.groups.map((g) => [g.key ?? "", g]));
  } catch (e) {
    if ((e as { statusCode?: number }).statusCode === 404) return null;
    throw e;
  }
}

/**
 * Per platform and campaign: the inputs CPL (spend ÷ unique leads) and CPQL (spend ÷ qualified leads) would need,
 * official and excluded, and whether each is ready. Spend is the platform's delivered spend, else verified manual
 * spend; Finance payments only reconcile it. Nothing is divided here.
 */
export async function marketingReadiness(acc: Access, q: { from?: unknown; to?: unknown }) {
  const from = String(q.from ?? ""), to = String(q.to ?? "");
  if (!DAY.test(from) || !DAY.test(to) || from > to) throw httpError("Give from and to days (YYYY-MM-DD)", 400);
  const official: Record<string, Map<string, Awaited<ReturnType<typeof aggregate>>["groups"][number]> | null> = {};
  const all: typeof official = {};
  for (const m of MARKETING_METRICS) {
    official[m] = await byCampaign(acc, m, true, from, to);
    all[m] = await byCampaign(acc, m, false, from, to);
  }
  const keys = new Set<string>();
  for (const m of MARKETING_METRICS) for (const k of all[m]?.keys() ?? []) keys.add(k);
  const num = (m: string, k: string) => (official[m]?.get(k)?.value ?? null);
  const rows = (m: string, k: string, o = true) => ((o ? official : all)[m]?.get(k)?.rows ?? 0);
  const campaigns = [...keys].sort().map((k) => {
    const [account, campaign] = k.split("|");
    const platform = account;
    const delivered = num("AD_SPEND_DELIVERED", k);
    const manual = num("AD_SPEND_MANUAL", k);
    const spendSource = delivered != null && rows("AD_SPEND_DELIVERED", k) ? "PLATFORM_DELIVERED" : manual != null && rows("AD_SPEND_MANUAL", k) ? "MANUAL_VERIFIED" : null;
    const excluded: Record<string, number> = {};
    const duplicatesRemoved: Record<string, number> = {};
    for (const m of MARKETING_METRICS) {
      // Copies of one business event kept once on purpose (A9) aren't missing data: reported apart.
      const copies = official[m]?.get(k)?.copiesRemoved ?? 0;
      if (copies) duplicatesRemoved[m] = copies;
      const d = rows(m, k, false) - rows(m, k) - copies;
      if (d > 0) excluded[m] = d;
    }
    const unique = Number(num("AD_LEADS_UNIQUE", k) ?? 0);
    const qualified = Number(num("LEADS_QUALIFIED", k) ?? 0);
    const pending = Number(num("LEADS_PENDING", k) ?? 0);
    const missingInputs: string[] = [];
    if (!spendSource) missingInputs.push("No official spend (platform delivered or verified manual)");
    if (!rows("AD_LEADS_UNIQUE", k)) missingInputs.push("No official unique ad leads");
    if (excluded.AD_SPEND_DELIVERED || excluded.AD_SPEND_MANUAL) missingInputs.push("Some spend rows are excluded (unverified currency, incomplete coverage or exceptions)");
    if (excluded.AD_LEADS_UNIQUE || excluded.AD_LEADS_RECEIVED) missingInputs.push("Some lead rows are excluded");
    const cpl = missingInputs.length ? "NOT_READY" : unique > 0 ? "READY" : "NOT_READY";
    const cpqlReasons = [...missingInputs];
    if (!rows("LEADS_QUALIFIED", k)) cpqlReasons.push("No official qualification data from the CRMs");
    const cpql = cpqlReasons.length ? "NOT_READY" : pending > 0 ? "PROVISIONAL" : qualified > 0 ? "READY" : "NOT_READY";
    if (cpql === "PROVISIONAL") cpqlReasons.push(`${pending} lead(s) still pending qualification`);
    return {
      key: k, platform, account, campaign,
      spend: { delivered, manualVerified: manual, used: spendSource, financePayments: num("FINANCE_AD_PAYMENTS", k) },
      leads: { received: num("AD_LEADS_RECEIVED", k), unique: num("AD_LEADS_UNIQUE", k), invalid: num("AD_LEADS_INVALID", k), duplicate: num("AD_LEADS_DUPLICATE", k), qualified: num("LEADS_QUALIFIED", k), pending: num("LEADS_PENDING", k), unqualified: num("LEADS_UNQUALIFIED", k), duplicateInCrm: num("LEADS_DUPLICATE", k) },
      excluded, duplicatesRemoved, cpl: { readiness: cpl, reasons: missingInputs }, cpql: { readiness: cpql, reasons: cpqlReasons },
    };
  });
  return {
    from, to, metricsDefined: Object.fromEntries(MARKETING_METRICS.map((m) => [m, official[m] !== null])),
    note: "Readiness of the inputs only. CPL and CPQL are not computed or scored in Task 04.", campaigns,
  };
}
