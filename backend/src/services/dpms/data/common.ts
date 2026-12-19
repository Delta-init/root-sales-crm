/** DPMS Task 04A: helpers shared by the data source services. */
import mongoose from "mongoose";
import { env } from "../../../config/env.js";
import { DpmsAudit } from "../../../models/dpms/syncModels.js";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";

export const tenant = () => env.DPMS_TENANT;
export const httpError = (message: string, statusCode = 422, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), { statusCode, ...extra });
export const oid = (id: string) => new mongoose.Types.ObjectId(id);
export const isId = (v: unknown): v is string => typeof v === "string" && mongoose.isValidObjectId(v);
export const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A Dubai calendar day's first instant (Asia/Dubai has no daylight saving). */
export const startOfDubaiDay = (day: string) => new Date(`${day}T00:00:00+04:00`);
export const dubaiToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date());

export type DataEntity = "data_source" | "metric" | "mapping" | "currency" | "batch" | "data_exception" | "alert_rule" | "kpi" | "change_approval" | "template" | "plan_assignment" | "plan_override" | "plan_snapshot" | "org_snapshot" | "calc_run" | "calc_result" | "calc_schedule";

/** Every change in the data source engine is audited, like the rest of DPMS. */
export async function dataAudit(acc: Access | null, action: string, entityType: DataEntity, entityId: string, before: Record<string, unknown> | null, after: Record<string, unknown> | null, reason = "", correlationId = "") {
  await DpmsAudit.create({
    tenant: tenant(), actor: acc && mongoose.isValidObjectId(acc.principal.adminId) ? oid(acc.principal.adminId) : null,
    actorLabel: acc?.principal.email ?? "data engine", action, entityType, entityId, before, after, reason, correlationId, at: new Date(),
  });
}

/**
 * Whether the user holds a permission over what a source may feed: a group source needs the permission over the
 * group; a company source, over that company. Root admins in root_only mode pass, as everywhere in DPMS.
 */
export async function coversSource(acc: Access, permission: string, src: { authorizedScopeType: string; authorizedScope: unknown }): Promise<boolean> {
  if (acc.bypass) return true;
  if (src.authorizedScopeType === "GROUP") return acc.hasGroup(permission);
  return acc.coversCompany(permission, String(src.authorizedScope));
}

export async function requireSource(acc: Access, permission: string, src: { code: string; authorizedScopeType: string; authorizedScope: unknown }) {
  if (await coversSource(acc, permission, src)) return;
  await denied(acc, `data.${permission}`, { source: src.code }).catch(() => undefined);
  throw httpError("You do not have permission to do this for this data source", 403);
}

/** Holds the permission over a company (a company or group grant). */
export async function requireCompany(acc: Access, permission: string, company: string | null, what: string) {
  if (acc.bypass) return;
  if (company && (await acc.coversCompany(permission, company))) return;
  if (!company && acc.hasGroup(permission)) return;
  await denied(acc, `data.${permission}`, { what }).catch(() => undefined);
  throw httpError("You do not have permission to do this for that company", 403);
}

export const reasonOf = (r: unknown, min = 5) => {
  const s = String(r ?? "").trim();
  if (s.length < min) throw httpError(`Give a reason (at least ${min} characters)`);
  return s;
};
