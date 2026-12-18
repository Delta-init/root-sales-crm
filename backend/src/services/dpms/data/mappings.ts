/**
 * DPMS Task 04A: mappings from other systems' ids to DPMS.
 *
 *  - Identity: a system's user id → an HRMS employee (by their DPMS record and HRMS id), for a span of time. Never
 *    by name. An email match only proposes; a person with mapping.manage over the employee's company verifies.
 *    Nobody maps or verifies themselves.
 *  - Organization: a system's company / branch / department / team / brand / business-unit value → a DPMS unit (or,
 *    for branch, brand and business unit, a company plus a label). Derived teams are refused (DEP-02).
 *  - Campaigns: an advertising account, or one campaign in it, → the employee or unit that owns its results.
 *
 * All are effective-dated, verified, audited, and removed rather than deleted. Overlapping live mappings for one
 * external id are refused, so an id never points at two people on the same day.
 */
import mongoose from "mongoose";
import { DpmsEmployee } from "../../../models/dpms/peopleModels.js";
import { DpmsOrgUnit } from "../../../models/dpms/orgModels.js";
import { DpmsMappingLock, DpmsSourceIdentity, DpmsSourceOrgMap, DpmsCampaignOwner, ORG_MAP_KINDS, type IDpmsSourceIdentity, type IDpmsSourceOrgMap, type IDpmsCampaignOwner } from "../../../models/dpms/dataModels.js";
import type { Access } from "../authz/engine.js";
import { denied } from "../authz/admin.js";
import { DAY, dataAudit, httpError, isId, oid, reasonOf, requireCompany, startOfDubaiDay, tenant } from "./common.js";

export type MappingKind = "identity" | "org" | "campaign";
const SYSTEM = /^[A-Z][A-Z0-9_]{1,40}$/;

function dates(input: { validFrom?: unknown; validTo?: unknown }) {
  const vf = String(input.validFrom ?? "").trim();
  const vt = String(input.validTo ?? "").trim();
  if (vf && !DAY.test(vf)) throw httpError("validFrom is YYYY-MM-DD");
  if (vt && !DAY.test(vt)) throw httpError("validTo is YYYY-MM-DD");
  const validFrom = vf ? startOfDubaiDay(vf) : new Date("2000-01-01T00:00:00+04:00");
  const validTo = vt ? startOfDubaiDay(vt) : null;
  if (validTo && validTo <= validFrom) throw httpError("The end date must be after the start");
  return { validFrom, validTo };
}
const overlapFilter = (validFrom: Date, validTo: Date | null) => ({
  $and: [{ $or: [{ validTo: null }, { validTo: { $gt: validFrom } }] }, ...(validTo ? [{ validFrom: { $lt: validTo } }] : [])],
});
const inForce = (at: Date) => ({ validFrom: { $lte: at }, $or: [{ validTo: null }, { validTo: { $gt: at } }] });

/**
 * One change at a time per mapping key (A10): the overlap check and the write happen under a short lock, so two
 * people mapping the same id for overlapping dates at the same moment can't both succeed. The lock expires by
 * itself (60 s) if a server dies holding it.
 */
export async function withMappingLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const id = `mapping:${tenant()}:${key}`;
  try { await DpmsMappingLock.create({ _id: id, createdAt: new Date() }); }
  catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("Somebody is changing this mapping at the same moment. Try again.", 409);
    throw e;
  }
  try { return await fn(); } finally { await DpmsMappingLock.collection.deleteOne({ _id: id } as never); }
}

/** The company a unit belongs to (itself, for a company), by its parent chain today. */
export async function companyOfUnit(acc: Access, unitId: string): Promise<string | null> {
  return acc.companyOf(unitId, new Date());
}

/* ── Identity ─────────────────────────────────────────────────────────────── */

export async function createIdentity(acc: Access, input: Record<string, unknown>, opts: { verify: boolean }) {
  const sourceSystem = String(input.sourceSystem ?? "").trim().toUpperCase();
  const externalId = String(input.externalId ?? "").trim();
  if (!SYSTEM.test(sourceSystem)) throw httpError("Pick the source system (e.g. SALES_CRM_DUBAI)");
  if (!externalId) throw httpError("The id in that system is required");
  if (!isId(input.employee)) throw httpError("Pick the HRMS employee");
  const emp = await DpmsEmployee.findOne({ _id: input.employee, tenant: tenant() }).select("sourceId name missingSince").lean();
  if (!emp) throw httpError("That employee isn't in DPMS");
  if (acc.principal.employee?.id === String(emp._id)) {
    await denied(acc, "mapping.self", { sourceSystem, externalId });
    throw httpError("Nobody maps an id to themselves. Another person with mapping rights must.", 403);
  }
  await requireCompany(acc, "mapping.manage", await acc.employeeCompanyNow(String(emp._id)), "identity mapping");
  const reason = reasonOf(input.reason);
  const { validFrom, validTo } = dates(input);
  return withMappingLock(`identity:${sourceSystem}:${externalId}`, async () => {
  const clash = await DpmsSourceIdentity.findOne({ tenant: tenant(), sourceSystem, externalId, live: true, ...overlapFilter(validFrom, validTo) }).lean();
  if (clash) throw httpError(`${sourceSystem} ${externalId} is already mapped for some of those dates. End or remove that mapping first.`, 409);
  try {
    const m = await DpmsSourceIdentity.create({
      tenant: tenant(), sourceSystem, externalId, externalLabel: String(input.externalLabel ?? "").slice(0, 160), externalEmail: String(input.externalEmail ?? "").slice(0, 160),
      employee: emp._id, hrmsId: emp.sourceId, validFrom, validTo, method: "MANUAL", reason, proposedByEmail: acc.principal.email,
      status: opts.verify ? "VERIFIED" : "PROPOSED", live: true,
      ...(opts.verify ? { verifiedBy: oid(acc.principal.adminId), verifiedByEmail: acc.principal.email, verifiedAt: new Date() } : {}),
    });
    await dataAudit(acc, opts.verify ? "mapping.verified" : "mapping.proposed", "mapping", String(m._id), null, { kind: "identity", sourceSystem, externalId, employee: `${emp.name} (HRMS ${emp.sourceId})` }, reason);
    return m.toObject();
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("That mapping was just made by somebody else", 409);
    throw e;
  }
  });
}

/** What an id means on a day: a verified employee, a proposal waiting for a person, or nothing. */
export async function resolveIdentity(sourceSystem: string, externalId: string, at: Date): Promise<{ status: "VERIFIED"; employee: string; hrmsId: string } | { status: "PROPOSED" | "NONE" }> {
  const rows = await DpmsSourceIdentity.find({ tenant: tenant(), sourceSystem, externalId, live: true, ...inForce(at) }).lean();
  const v = rows.find((r) => r.status === "VERIFIED");
  if (v) return { status: "VERIFIED", employee: String(v.employee), hrmsId: v.hrmsId };
  return { status: rows.length ? "PROPOSED" : "NONE" };
}

/**
 * The engine's suggestion for an unknown id: the one DPMS employee with exactly that email, proposed (never
 * verified) from the start of time, for a person to check. Two employees with one email propose nobody.
 */
export async function suggestIdentity(sourceSystem: string, subject: { externalId: string; email?: string; label?: string }): Promise<"PROPOSED" | "AMBIGUOUS" | "NONE"> {
  const email = (subject.email ?? "").trim().toLowerCase();
  if (!email) return "NONE";
  const matches = await DpmsEmployee.find({ tenant: tenant(), email, missingSince: null }).select("sourceId").lean();
  if (matches.length > 1) return "AMBIGUOUS";
  if (!matches.length) return "NONE";
  if (await DpmsSourceIdentity.exists({ tenant: tenant(), sourceSystem, externalId: subject.externalId, live: true })) return "PROPOSED";
  try {
    const m = await DpmsSourceIdentity.create({
      tenant: tenant(), sourceSystem, externalId: subject.externalId, externalLabel: subject.label ?? "", externalEmail: email,
      employee: matches[0]._id, hrmsId: matches[0].sourceId, validFrom: new Date("2000-01-01T00:00:00+04:00"), validTo: null,
      status: "PROPOSED", live: true, method: "EMAIL_SUGGESTED", reason: "Same email in both systems: proposed for a person to verify", proposedByEmail: "data engine",
    });
    await dataAudit(null, "mapping.proposed", "mapping", String(m._id), null, { kind: "identity", sourceSystem, externalId: subject.externalId, method: "EMAIL_SUGGESTED" });
  } catch (e) {
    if ((e as { code?: number }).code !== 11000) throw e;
  }
  return "PROPOSED";
}

/* ── Organization ─────────────────────────────────────────────────────────── */

export async function createOrgMap(acc: Access, input: Record<string, unknown>) {
  const sourceSystem = String(input.sourceSystem ?? "").trim().toUpperCase();
  const kind = String(input.kind ?? "").toUpperCase() as IDpmsSourceOrgMap["kind"];
  const externalValue = String(input.externalValue ?? "").trim().toLowerCase();
  if (!SYSTEM.test(sourceSystem)) throw httpError("Pick the source system");
  if (!(ORG_MAP_KINDS as readonly string[]).includes(kind)) throw httpError(`The kind is one of ${ORG_MAP_KINDS.join(", ")}`);
  if (!externalValue) throw httpError("The value as the source writes it is required");
  let unit: mongoose.Types.ObjectId | null = null;
  let company: string | null = null;
  let dimensionValue = "";
  if (kind === "COMPANY" || kind === "DEPARTMENT" || kind === "TEAM") {
    if (!isId(input.unit)) throw httpError("Pick the DPMS unit");
    const u = await DpmsOrgUnit.findOne({ _id: input.unit, tenant: tenant() }).lean();
    const want = { COMPANY: ["COMPANY"], DEPARTMENT: ["DEPARTMENT", "SUBDEPARTMENT"], TEAM: ["TEAM"] }[kind];
    if (!u || !want.includes(u.type)) throw httpError(`That isn't a ${kind.toLowerCase()}`);
    if (u.type === "TEAM" && u.sourceSystem === "hrms-team") {
      throw httpError("This team's id is derived from its HRMS name and not yet verified as stable (DEP-02), so it can't be used to attribute data. Map to the department instead.");
    }
    unit = u._id;
    company = await acc.companyOf(String(u._id), new Date());
    if (!company) throw httpError("That unit isn't under a company");
  } else {
    if (!isId(input.company)) throw httpError("Pick the company the value belongs to");
    const c = await DpmsOrgUnit.findOne({ _id: input.company, tenant: tenant(), type: "COMPANY" }).lean();
    if (!c) throw httpError("That isn't a company");
    company = String(c._id);
    dimensionValue = String(input.dimensionValue ?? input.externalLabel ?? "").trim();
    if (!dimensionValue) throw httpError("Name the branch, brand or business unit");
  }
  await requireCompany(acc, "mapping.manage", company, "organization mapping");
  const reason = reasonOf(input.reason);
  const { validFrom, validTo } = dates(input);
  return withMappingLock(`org:${sourceSystem}:${kind}:${externalValue}`, async () => {
  if (await DpmsSourceOrgMap.exists({ tenant: tenant(), sourceSystem, kind, externalValue, live: true, ...overlapFilter(validFrom, validTo) })) {
    throw httpError(`${sourceSystem} ${kind.toLowerCase()} "${externalValue}" is already mapped for some of those dates`, 409);
  }
  try {
    const m = await DpmsSourceOrgMap.create({
      tenant: tenant(), sourceSystem, kind, externalValue, externalLabel: String(input.externalLabel ?? input.externalValue ?? "").slice(0, 160),
      unit, company: oid(company), dimensionValue, validFrom, validTo, status: "VERIFIED", live: true, method: "MANUAL", reason,
      proposedByEmail: acc.principal.email, verifiedBy: oid(acc.principal.adminId), verifiedByEmail: acc.principal.email, verifiedAt: new Date(),
    });
    await dataAudit(acc, "mapping.verified", "mapping", String(m._id), null, { kind: `org ${kind}`, sourceSystem, externalValue }, reason);
    return m.toObject();
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("That mapping was just made by somebody else", 409);
    throw e;
  }
  });
}

export async function resolveOrg(sourceSystem: string, kind: string, value: string, at: Date): Promise<IDpmsSourceOrgMap | null> {
  return DpmsSourceOrgMap.findOne({ tenant: tenant(), sourceSystem, kind, externalValue: value.trim().toLowerCase(), status: "VERIFIED", live: true, ...inForce(at) }).lean();
}

/* ── Campaign ownership ───────────────────────────────────────────────────── */

export async function createCampaignOwner(acc: Access, input: Record<string, unknown>) {
  const sourceSystem = String(input.sourceSystem ?? "").trim().toUpperCase();
  const adAccountId = String(input.adAccountId ?? "").trim();
  const campaignId = String(input.campaignId ?? "").trim();
  const ownerType = String(input.ownerType ?? "").toUpperCase() as IDpmsCampaignOwner["ownerType"];
  if (!SYSTEM.test(sourceSystem)) throw httpError("Pick the source system");
  if (!adAccountId) throw httpError("The advertising account id is required");
  if (!["EMPLOYEE", "DEPARTMENT", "COMPANY"].includes(ownerType)) throw httpError("The owner is an employee, a department or a company");
  if (!isId(input.owner)) throw httpError("Pick the owner");
  let company: string | null;
  if (ownerType === "EMPLOYEE") {
    const e = await DpmsEmployee.findOne({ _id: input.owner, tenant: tenant() }).select("_id").lean();
    if (!e) throw httpError("That employee isn't in DPMS");
    if (acc.principal.employee?.id === String(e._id)) {
      await denied(acc, "mapping.self", { adAccountId, campaignId });
      throw httpError("Nobody assigns a campaign's results to themselves. Another person with mapping rights must.", 403);
    }
    company = await acc.employeeCompanyNow(String(e._id));
  } else {
    const u = await DpmsOrgUnit.findOne({ _id: input.owner, tenant: tenant() }).lean();
    const want = ownerType === "COMPANY" ? ["COMPANY"] : ["DEPARTMENT", "SUBDEPARTMENT"];
    if (!u || !want.includes(u.type)) throw httpError(`That isn't a ${ownerType.toLowerCase()}`);
    company = await acc.companyOf(String(u._id), new Date());
  }
  if (!company) throw httpError("The owner isn't under a company");
  await requireCompany(acc, "mapping.manage", company, "campaign ownership");
  const reason = reasonOf(input.reason);
  const { validFrom, validTo } = dates(input);
  return withMappingLock(`campaign:${sourceSystem}:${adAccountId}:${campaignId}`, async () => {
  if (await DpmsCampaignOwner.exists({ tenant: tenant(), sourceSystem, adAccountId, campaignId, live: true, ...overlapFilter(validFrom, validTo) })) {
    throw httpError(`That ${campaignId ? "campaign" : "account"} already has an owner for some of those dates`, 409);
  }
  try {
    const m = await DpmsCampaignOwner.create({
      tenant: tenant(), sourceSystem, adAccountId, campaignId, campaignName: String(input.campaignName ?? "").slice(0, 200), ownerType,
      owner: oid(String(input.owner)), company: oid(company), validFrom, validTo, status: "VERIFIED", live: true, method: "MANUAL", reason,
      proposedByEmail: acc.principal.email, verifiedBy: oid(acc.principal.adminId), verifiedByEmail: acc.principal.email, verifiedAt: new Date(),
    });
    await dataAudit(acc, "mapping.verified", "mapping", String(m._id), null, { kind: "campaign", sourceSystem, adAccountId, campaignId: campaignId || "(whole account)", ownerType }, reason);
    return m.toObject();
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw httpError("That ownership was just recorded by somebody else", 409);
    throw e;
  }
  });
}

/** Who owns a campaign's results on a day: the campaign's own mapping, else the whole account's. */
export async function resolveCampaign(sourceSystem: string, adAccountId: string, campaignId: string, at: Date): Promise<IDpmsCampaignOwner | null> {
  const rows = await DpmsCampaignOwner.find({ tenant: tenant(), sourceSystem, adAccountId, campaignId: { $in: [campaignId, ""] }, status: "VERIFIED", live: true, ...inForce(at) }).lean();
  return rows.find((r) => r.campaignId === campaignId && campaignId) ?? rows.find((r) => r.campaignId === "") ?? null;
}

/* ── Verify, reject, end, remove (all three kinds) ────────────────────────── */

const MODEL = { identity: DpmsSourceIdentity, org: DpmsSourceOrgMap, campaign: DpmsCampaignOwner } as unknown as Record<MappingKind, mongoose.Model<IDpmsSourceIdentity & IDpmsSourceOrgMap & IDpmsCampaignOwner>>;

async function companyOfMapping(acc: Access, kind: MappingKind, m: { employee?: unknown; company?: unknown }) {
  return kind === "identity" ? acc.employeeCompanyNow(String(m.employee)) : String(m.company);
}

/** PROPOSED → VERIFIED (identity proposals: by a person other than the employee concerned). */
export async function verifyMapping(acc: Access, kind: MappingKind, id: string, reason: unknown) {
  if (!isId(id)) throw httpError("Mapping not found", 404);
  const m = await MODEL[kind].findOne({ _id: id, tenant: tenant() }).lean();
  if (!m) throw httpError("Mapping not found", 404);
  if (m.status !== "PROPOSED") throw httpError("Only a proposed mapping can be verified", 409);
  if (kind === "identity" && acc.principal.employee?.id === String(m.employee)) {
    await denied(acc, "mapping.self_verify", { mapping: id });
    throw httpError("Nobody verifies a mapping to themselves", 403);
  }
  await requireCompany(acc, "mapping.manage", await companyOfMapping(acc, kind, m), "mapping");
  const why = reasonOf(reason);
  const lockKey = kind === "identity" ? `identity:${m.sourceSystem}:${m.externalId}` : kind === "org" ? `org:${m.sourceSystem}:${m.kind}:${m.externalValue}` : `campaign:${m.sourceSystem}:${m.adAccountId}:${m.campaignId}`;
  await withMappingLock(lockKey, async () => {
    if (kind === "identity") {
      const clash = await DpmsSourceIdentity.findOne({ tenant: tenant(), _id: { $ne: m._id }, sourceSystem: m.sourceSystem, externalId: m.externalId, status: "VERIFIED", live: true, ...overlapFilter(m.validFrom, m.validTo) }).lean();
      if (clash) throw httpError("Another verified mapping covers those dates", 409);
    }
    const res = await MODEL[kind].updateOne({ _id: m._id, status: "PROPOSED" }, { $set: { status: "VERIFIED", verifiedBy: oid(acc.principal.adminId), verifiedByEmail: acc.principal.email, verifiedAt: new Date(), reason: why } });
    if (!res.modifiedCount) throw httpError("Somebody changed this mapping at the same moment", 409);
  });
  await dataAudit(acc, "mapping.verified", "mapping", id, { status: "PROPOSED" }, { status: "VERIFIED", kind }, why);
  return { verified: id };
}

/** PROPOSED → REJECTED, or VERIFIED → REMOVED: it stops matching anything, and stays in the history. */
export async function closeMapping(acc: Access, kind: MappingKind, id: string, input: { reason?: unknown; endDate?: unknown }) {
  if (!isId(id)) throw httpError("Mapping not found", 404);
  const m = await MODEL[kind].findOne({ _id: id, tenant: tenant() }).lean();
  if (!m) throw httpError("Mapping not found", 404);
  if (!m.live) throw httpError("This mapping is already closed", 409);
  await requireCompany(acc, "mapping.manage", await companyOfMapping(acc, kind, m), "mapping");
  const why = reasonOf(input.reason);
  // An end date keeps the mapping for the past and stops it from that day; without one it is withdrawn entirely.
  if (input.endDate) {
    const end = String(input.endDate);
    if (!DAY.test(end)) throw httpError("The end date is YYYY-MM-DD");
    const at = startOfDubaiDay(end);
    if (m.status !== "VERIFIED") throw httpError("Only a verified mapping can be ended on a date", 409);
    if (at <= m.validFrom || (m.validTo && at >= m.validTo)) throw httpError("The end date must fall inside the mapping's dates", 422);
    const res = await MODEL[kind].updateOne({ _id: m._id, live: true, validTo: m.validTo }, { $set: { validTo: at, closedByEmail: acc.principal.email, closedAt: new Date(), closeReason: why } });
    if (!res.modifiedCount) throw httpError("Somebody changed this mapping at the same moment", 409);
    await dataAudit(acc, "mapping.ended", "mapping", id, { validTo: m.validTo?.toISOString() ?? null }, { validTo: at.toISOString(), kind }, why);
    return { ended: id };
  }
  const to = m.status === "PROPOSED" ? "REJECTED" : "REMOVED";
  const res = await MODEL[kind].updateOne({ _id: m._id, live: true }, { $set: { status: to, live: false, closedByEmail: acc.principal.email, closedAt: new Date(), closeReason: why } });
  if (!res.modifiedCount) throw httpError("Somebody changed this mapping at the same moment", 409);
  await dataAudit(acc, to === "REJECTED" ? "mapping.rejected" : "mapping.removed", "mapping", id, { status: m.status }, { status: to, kind }, why);
  return { closed: id, status: to };
}

/** The mappings of one kind the user may see: everything over the group; a company's otherwise. */
export async function listMappings(acc: Access, kind: MappingKind, q: Record<string, unknown>) {
  const filter: Record<string, unknown> = { tenant: tenant() };
  if (q.status) filter.status = String(q.status).toUpperCase();
  if (q.sourceSystem) filter.sourceSystem = String(q.sourceSystem).toUpperCase();
  const rows = await MODEL[kind].find(filter).sort({ createdAt: -1 }).limit(1000).lean();
  const out = [];
  const group = acc.bypass || acc.hasGroup("mapping.manage") || acc.hasGroup("datasource.view");
  const employees = new Map<string, { name: string; sourceId: string }>();
  if (kind === "identity") {
    for (const e of await DpmsEmployee.find({ _id: { $in: rows.map((r) => r.employee) } }).select("name sourceId").lean()) employees.set(String(e._id), e);
  }
  const unitIds = rows.flatMap((r) => [r.unit, r.company, kind === "campaign" ? r.owner : null]).filter(Boolean);
  const units = new Map((await DpmsOrgUnit.find({ _id: { $in: unitIds } }).select("name").lean()).map((u) => [String(u._id), u.name]));
  if (kind === "campaign") for (const e of await DpmsEmployee.find({ _id: { $in: rows.filter((r) => r.ownerType === "EMPLOYEE").map((r) => r.owner) } }).select("name sourceId").lean()) employees.set(String(e._id), e);
  for (const r of rows) {
    if (!group) {
      const c = await companyOfMapping(acc, kind, r);
      if (!c || !((await acc.coversCompany("mapping.manage", c)) || (await acc.coversCompany("datasource.view", c)))) continue;
    }
    out.push({
      ...r,
      employeeName: kind === "identity" ? employees.get(String(r.employee))?.name ?? null : undefined,
      unitName: r.unit ? units.get(String(r.unit)) ?? null : undefined,
      companyName: r.company ? units.get(String(r.company)) ?? null : undefined,
      ownerName: kind === "campaign" ? (r.ownerType === "EMPLOYEE" ? employees.get(String(r.owner))?.name : units.get(String(r.owner))) ?? null : undefined,
    });
  }
  return out;
}
