import type { Request, Response, NextFunction } from "express";
import { crmColumns, leadDetail } from "../services/trafficLeadDetailService.js";
import { z } from "zod";
import * as traffic from "../services/trafficService.js";
import { record } from "../services/auditService.js";
import { sendSuccess, sendError } from "../utils/response.js";
import type { AuthenticatedRequest, TrafficOrg, TrafficSheet } from "../types/index.js";

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD");
const ORG = z.enum(["delta", "draw", "remote"]);
const OBJECT_ID = /^[a-f\d]{24}$/i;

/**
 * Which sheet a request is about. Abhin's when none is named: its script was
 * posting here before there was a second sheet, and does not say. Written any
 * case, with spaces or hyphens: "TRADING-LEADS NITRO" is trading-leads-nitro.
 */
const sheetOf = (value: unknown): TrafficSheet | null => {
  const v = value === undefined || value === "" ? "abhin" : String(value).trim().toLowerCase().replace(/\s+/g, "-");
  return traffic.isSheet(v) ? v : null;
};
/**
 * A sheet, or "all" — every sheet together, for the page's All tab. Only for
 * looking (the summary and the leads): nothing posts to, or splits, all of them.
 */
const sheetOrAll = (value: unknown): TrafficSheet | "all" | null =>
  String(value ?? "").trim().toLowerCase() === "all" ? "all" : sheetOf(value);
const unknownSheet = (value: unknown) =>
  `Unknown sheet "${String(value)}" — it is one of: ${traffic.SHEETS.join(", ")}`;

// ── The sheets ───────────────────────────────────────────────────────────────

/** A sheet's "Test connection": the key works, which sheet it is, and whether its routing is on. */
export const ping = async (req: Request, res: Response, next: NextFunction) => {
  const sheet = sheetOf(req.query.sheet);
  if (!sheet) {
    sendError(res, unknownSheet(req.query.sheet), 400);
    return;
  }
  try {
    const view = await traffic.rulesView();
    const mine = view.sheets.find((s) => s.key === sheet)!;
    sendSuccess(res, "Lead traffic is reachable", {
      sheet,
      name: mine.name,
      paused: mine.paused,
      // Only the CRMs this sheet's split sends to: another sheet's CRM not
      // being set up yet is nothing this sheet needs to hear about.
      crms: view.crms
        .filter((c) => (mine.uses as string[]).includes(c.code))
        .map((c) => ({ code: c.code, name: c.name, ready: c.active && c.missing.length === 0 })),
    });
  } catch (error) {
    next(error);
  }
};

const intakeSchema = z.object({
  sheet: z.unknown().optional(),
  rows: z.array(z.unknown()).min(1, "rows is empty").max(200, "At most 200 rows per request"),
});

export const intake = async (req: Request, res: Response, next: NextFunction) => {
  const parsed = intakeSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, parsed.error.issues[0]?.message ?? "Invalid body", 400);
    return;
  }
  const sheet = sheetOf(parsed.data.sheet);
  if (!sheet) {
    sendError(res, unknownSheet(parsed.data.sheet), 400);
    return;
  }
  try {
    const result = await traffic.intake(sheet, parsed.data.rows);
    sendSuccess(res, `${parsed.data.rows.length} lead(s) taken`, result);
  } catch (error) {
    next(error);
  }
};

/**
 * POST /traffic/statuses { sheet, rows } — each row's status in its CRM, for the sheet's "CRM Status" column
 * (2026-11-16, services/leadStatusService.ts). Read-only. Up to 200 rows, answered in their order.
 */
const statusesSchema = z.object({
  sheet: z.unknown().optional(),
  rows: z.array(z.record(z.string(), z.unknown())).min(1, "rows is empty").max(200, "At most 200 rows per request"),
});
export const statuses = async (req: Request, res: Response, next: NextFunction) => {
  const parsed = statusesSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, parsed.error.issues[0]?.message ?? "Invalid body", 400);
    return;
  }
  if (!sheetOf(parsed.data.sheet)) {
    sendError(res, unknownSheet(parsed.data.sheet), 400);
    return;
  }
  try {
    const { leadStatuses } = await import("../services/leadStatusService.js");
    sendSuccess(res, "Lead statuses", { results: await leadStatuses(parsed.data.rows) });
  } catch (error) {
    next(error);
  }
};

// ── Root admins ──────────────────────────────────────────────────────────────

export const getRules = async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, "Lead traffic settings", await traffic.rulesView());
  } catch (error) {
    next(error);
  }
};

const shareSchema = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "Not a team key").optional(),
  name: z.string().trim().min(1, "Every team needs a name").max(60, "A team name is at most 60 characters"),
  org: ORG,
  percent: z.number().min(0).max(100),
  assignToId: z.string().regex(OBJECT_ID, "Not a user id").nullable(),
});
const rulesSchema = z.object({
  paused: z.boolean(),
  segments: z.record(z.string(), z.array(shareSchema).max(10, "At most 10 teams in a segment")),
});

export const putRules = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const sheet = sheetOf(req.params.sheet);
  if (!sheet) {
    sendError(res, unknownSheet(req.params.sheet), 404);
    return;
  }
  const parsed = rulesSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, parsed.error.issues[0]?.message ?? "Invalid settings", 400);
    return;
  }
  try {
    const { changed } = await traffic.saveRule(sheet, parsed.data, { adminId: req.admin!.adminId, email: req.admin!.email });
    await record(req, "traffic_rules_changed", {
      adminId: req.admin!.adminId,
      adminEmail: req.admin!.email,
      detail: changed,
    });
    sendSuccess(res, "Lead traffic settings saved", await traffic.rulesView());
  } catch (error) {
    next(error);
  }
};

export const summary = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const sheet = sheetOrAll(req.query.sheet);
  if (!sheet) {
    sendError(res, unknownSheet(req.query.sheet), 400);
    return;
  }
  const today = traffic.gulfToday();
  const from = req.query.from ? String(req.query.from) : today;
  const to = req.query.to ? String(req.query.to) : today;
  if (!DATE.safeParse(from).success || !DATE.safeParse(to).success) {
    sendError(res, "from and to must be YYYY-MM-DD", 400);
    return;
  }
  if (from > to) {
    sendError(res, "'from' is after 'to'", 400);
    return;
  }
  const hours = hoursOf(req.query.fromTime, req.query.toTime);
  if (hours === false) {
    sendError(res, "fromTime and toTime are HH:MM, and come together", 400);
    return;
  }
  // One CRM, and of it one split team (the user, 2026-12-14).
  const scope = scopeOf(req.query.org, req.query.team);
  if (!scope) {
    sendError(res, "org is delta, draw or remote, and team (a split team's key) comes with an org", 400);
    return;
  }
  try {
    sendSuccess(res, "Lead traffic", sheet === "all" ? await traffic.summaryAll(from, to, hours, scope) : await traffic.summary(sheet, from, to, hours, scope));
  } catch (error) {
    next(error);
  }
};

/** HH:MM, 00:00–23:59. */
const TIME = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "a time is HH:MM");
/** The hours asked for (the user, 2026-10-13): both, or neither; false when they are not times, or only one came. */
function hoursOf(fromTime: unknown, toTime: unknown): traffic.Hours | false {
  if ((fromTime === undefined || fromTime === "") && (toTime === undefined || toTime === "")) return null;
  const f = TIME.safeParse(fromTime), t = TIME.safeParse(toTime);
  return f.success && t.success ? { from: f.data, to: t.data } : false;
}

/** One or more split teams' keys, comma-separated (at most 30). */
const TEAM_LIST = /^[a-z0-9-]{1,40}(,[a-z0-9-]{1,40}){0,29}$/;
const teamsIn = (t: string) => [...new Set(t.split(","))];

/** The page's CRM and team filter; null when it does not make sense. */
function scopeOf(org: unknown, team: unknown): traffic.Scope | null {
  const o = org === undefined || org === "" || org === "all" ? undefined : ORG.safeParse(org);
  const t = team === undefined || team === "" ? undefined : String(team);
  if (o && !o.success) return null;
  if (t !== undefined && (!o || !TEAM_LIST.test(t))) return null;
  return { ...(o ? { org: o.data } : {}), ...(t ? { team: teamsIn(t) } : {}) };
}

const leadsQuery = z.object({
  sheet: z.string().default("abhin"),
  filter: z.enum(["all", "waiting", "failed", "sent", "duplicate", "invalid"]).default("all"),
  org: z.enum(["all", "delta", "draw", "remote"]).default("all"),
  // Split teams of that CRM (their keys, comma-separated), "none" for its duplicates; only with a CRM.
  team: z.string().regex(TEAM_LIST, "team is split teams' keys, comma-separated").optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  // The days the page is looking at, as the summary takes them (Gulf time); without them, every lead.
  from: DATE.optional(),
  to: DATE.optional(),
  // The same hours of each of those days (Gulf time), both or neither.
  fromTime: TIME.optional(),
  toTime: TIME.optional(),
  // The table's own filters (2026-12-14). Lists: statuses and sheets comma-separated; CRM statuses and names "|"-separated.
  q: z.string().max(100).optional(),
  filters: z.string().regex(/^(all|waiting|failed|sent|duplicate|invalid)(,(all|waiting|failed|sent|duplicate|invalid))*$/, "filters are status tabs, comma-separated").optional(),
  sheets: z.string().max(400).optional(),
  crmStatus: z.string().max(600).optional(),
  assigned: z.string().max(2000).optional(),
  calls: z.enum(["none", "some"]).optional(),
  note: z.enum(["yes", "no"]).optional(),
});

const listOf = (v: string | undefined, sep: string) => (v ? [...new Set(v.split(sep).map((x) => x.trim()).filter(Boolean))].slice(0, 50) : undefined);

/** The lead-list query, checked; an error message when it does not make sense. */
function leadsArgs(req: AuthenticatedRequest): Parameters<typeof traffic.listLeads>[0] | string {
  const parsed = leadsQuery.safeParse(req.query);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? "Invalid query";
  const d = parsed.data;
  if (Boolean(d.fromTime) !== Boolean(d.toTime)) return "fromTime and toTime are HH:MM, and come together";
  if (d.from && d.to && d.from > d.to) return "'from' is after 'to'";
  const sheet = sheetOrAll(d.sheet);
  if (!sheet) return unknownSheet(d.sheet);
  if (d.team && d.org === "all") return "team comes with an org";
  const sheets = listOf(d.sheets, ",");
  if (sheets?.some((x) => !traffic.isSheet(x))) return "sheets are lead sheets' keys, comma-separated";
  return {
    ...d,
    sheet,
    team: d.team ? teamsIn(d.team) : undefined,
    filters: listOf(d.filters, ",") as traffic.LeadFilter[] | undefined,
    sheets: sheets as TrafficSheet[] | undefined,
    crmStatus: listOf(d.crmStatus, "|"),
    assigned: listOf(d.assigned, "|"),
  };
}

/** What the table's CRM filters can be set to on these dates: CRM statuses and people, with counts. */
export const leadsOptions = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const args = leadsArgs(req);
  if (typeof args === "string") {
    sendError(res, args, 400);
    return;
  }
  try {
    sendSuccess(res, "Filter options", await traffic.leadFilterOptions(args));
  } catch (error) {
    next(error);
  }
};

export const leads = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const args = leadsArgs(req);
  if (typeof args === "string") {
    sendError(res, args, 400);
    return;
  }
  try {
    sendSuccess(res, "Leads", await traffic.listLeads(args));
  } catch (error) {
    next(error);
  }
};

const crmIds = z.object({ ids: z.string().max(3000) });

/** The Leads table's CRM columns for the rows on screen: ?ids=a,b,c (up to 100). */
export const leadsCrm = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const parsed = crmIds.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "ids is a comma-separated list of lead ids", 400);
    return;
  }
  const ids = [...new Set(parsed.data.ids.split(",").map((s) => s.trim()).filter(Boolean))].slice(0, 100);
  try {
    sendSuccess(res, "CRM details", await crmColumns(ids));
  } catch (error) {
    next(error);
  }
};

/** One lead's WhatsApp chat, calls, activity and notes in its CRM. */
export const leadCrmDetail = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, "Lead in its CRM", await leadDetail(req.params.id));
  } catch (error) {
    next(error);
  }
};

export const retry = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const doc = await traffic.retryLead(req.params.id);
    await record(req, "traffic_lead_retried", {
      adminId: req.admin!.adminId,
      adminEmail: req.admin!.email,
      org: doc.destination,
      detail: `${doc.name} → ${doc.destination}: ${doc.status}`,
    });
    sendSuccess(res, doc.status === "sent" ? "Sent" : `Tried — ${traffic.sheetLabel(doc)}`, {
      id: String(doc._id),
      status: doc.status,
      label: traffic.sheetLabel(doc),
      lastError: doc.lastError,
    });
  } catch (error) {
    next(error);
  }
};

export const crmUsers = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const code = ORG.safeParse(req.params.code);
  if (!code.success) {
    sendError(res, "Unknown CRM", 404);
    return;
  }
  try {
    sendSuccess(res, "People", await traffic.listCrmUsers(code.data as TrafficOrg));
  } catch (error) {
    next(error);
  }
};
