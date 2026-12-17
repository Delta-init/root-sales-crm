import crypto from "node:crypto";
import { env } from "../config/env.js";

/**
 * Signed client for the HRMS directory.
 *
 * HRMS is where a person first exists: HR creates the employee, and everything
 * else follows from that. So the portal reads its people from there rather
 * than being a second place the same staff are typed in — two lists of one
 * workforce drift, and the one that drifts is the one nobody is looking at.
 * Email is what every handoff matches on, which makes a second spelling of an
 * address not a cosmetic problem but a person who cannot sign in.
 *
 * The canonical string must stay byte-identical to `buildCanonical` in the
 * HRMS repo. A mismatch surfaces as a blanket 401 with nothing to say which
 * field disagreed, because that server deliberately will not say.
 *
 *   METHOD \n PATH_WITH_QUERY \n TIMESTAMP \n NONCE \n sha256(body)
 */

const TIMEOUT_MS = 20_000;

export interface DirectoryEmployee {
  id: string;
  employeeCode: string;
  name: string;
  email: string;
  designation: string;
  employmentType: string;
  status: string;
  joiningDate: string | null;
  /** HRMS returns the id; the name is looked up separately. */
  departmentId: string | null;
}

export interface DirectoryDepartment {
  id: string;
  name: string;
  code: string;
  status: string;
}

const httpError = (message: string, statusCode: number) =>
  Object.assign(new Error(message), { statusCode });

export function hrmsConfigured(): boolean {
  return Boolean(
    env.HRMS_API_URL && env.HRMS_CLIENT_ID && env.HRMS_INTEGRATION_SECRET && env.HRMS_ORG_ID,
  );
}

/**
 * One signed GET.
 *
 * The signature covers the path *with* its query string, so it is built from
 * exactly the string that is then fetched — assembling the two separately is
 * how these drift, and the far end answers a blanket 401 that says nothing
 * about which field disagreed.
 */
async function signedGet<T>(
  signedPath: string,
): Promise<{ data?: T; pagination?: { total: number } }> {
  return signedCall<T>("GET", signedPath);
}

/**
 * One signed call. A POST signs the exact JSON string it then sends — the
 * hash has to be of those bytes, not of a second serialisation of the object.
 */
async function signedCall<T>(
  method: "GET" | "POST",
  signedPath: string,
  body?: unknown,
): Promise<{ data?: T; pagination?: { total: number } }> {
  const baseUrl = env.HRMS_API_URL.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const raw = body === undefined ? "" : JSON.stringify(body);
  const bodyHash = crypto.createHash("sha256").update(raw).digest("hex");
  const canonical = [method, signedPath, timestamp, nonce, bodyHash].join("\n");
  const signature = crypto
    .createHmac("sha256", env.HRMS_INTEGRATION_SECRET)
    .update(canonical)
    .digest("hex");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl}${signedPath}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Delta-Client": env.HRMS_CLIENT_ID,
        "X-Delta-Timestamp": timestamp,
        "X-Delta-Nonce": nonce,
        "X-Delta-Signature": signature,
      },
      body: body === undefined ? undefined : raw,
      signal: controller.signal,
    });

    if (res.status === 401) throw httpError("HRMS refused the portal's credentials", 502);
    if (!res.ok) throw httpError(`HRMS answered ${res.status}`, 502);

    return (await res.json()) as { data?: T; pagination?: { total: number } };
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode) throw err;
    throw httpError("HRMS could not be reached", 502);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Everybody HRMS knows about, in the organization this portal serves.
 *
 * Leavers are included and flagged rather than hidden: somebody who has left
 * still needs their access taken away, and dropping them from the feed would
 * strand an account nobody can see in order to close it.
 */
export async function listEmployees(): Promise<DirectoryEmployee[]> {
  if (!hrmsConfigured()) {
    throw httpError(
      "HRMS is not configured. Set HRMS_API_URL, HRMS_CLIENT_ID, HRMS_INTEGRATION_SECRET and HRMS_ORG_ID.",
      503,
    );
  }

  const all: DirectoryEmployee[] = [];
  let page = 1;

  /*
   * Paged, because the directory caps a call at 500 and an organization can be
   * larger than one page. Stopping at the first would quietly leave people out
   * of the list somebody is choosing from, which looks like they are not
   * employed here.
   */
  for (;;) {
    const qs = new URLSearchParams({
      organizationId: env.HRMS_ORG_ID,
      includeInactive: "true",
      page: String(page),
      limit: "200",
    }).toString();

    const body = await signedGet<DirectoryEmployee[]>(
      `/api/v1/integrations/directory/employees?${qs}`,
    );
    const rows = body.data ?? [];
    all.push(...rows);

    const total = body.pagination?.total ?? all.length;
    if (all.length >= total || rows.length === 0) break;
    page += 1;
  }

  return all;
}

/**
 * The departments of that same organization.
 *
 * Separate call because HRMS puts only the id on an employee. Without the
 * names, filtering a list of two hundred people by department would mean
 * choosing between object ids, which is no filter at all.
 *
 * Failure is the caller's to soften: a directory that loads without department
 * names is still worth showing, and is better than an error page because one
 * of two calls did not answer.
 */
export async function listDepartments(): Promise<DirectoryDepartment[]> {
  if (!hrmsConfigured()) {
    throw httpError("HRMS is not configured.", 503);
  }
  const qs = new URLSearchParams({ organizationId: env.HRMS_ORG_ID }).toString();
  const body = await signedGet<DirectoryDepartment[]>(
    `/api/v1/integrations/directory/departments?${qs}`,
  );
  return body.data ?? [];
}

/** One person as HRMS's work-modes answer has them — photoUrl is a signed link, good for a few hours. */
export interface WorkModeRow {
  email: string;
  matchedBy: string | null;
  hrmsEmail: string | null;
  hrmsName: string | null;
  workMode: string | null;
  location: string | null;
  status: string | null;
  designation: string | null;
  photoUrl: string | null;
}

/** Whether the signed client can call at all — work-modes needs no organization. */
export function hrmsSigningConfigured(): boolean {
  return Boolean(env.HRMS_API_URL && env.HRMS_CLIENT_ID && env.HRMS_INTEGRATION_SECRET);
}

/**
 * Where these people work and their photo (the Sales TV's on-break panel,
 * 2026-10-20). Matched by email, then name; answered in the order asked.
 */
export async function workModes(people: { email: string; name?: string }[]): Promise<WorkModeRow[]> {
  if (!hrmsSigningConfigured()) throw httpError("HRMS is not configured.", 503);
  if (!people.length) return [];
  const body = await signedCall<WorkModeRow[]>("POST", "/api/v1/integrations/directory/work-modes", { people: people.slice(0, 300) });
  return body.data ?? [];
}

/** The HRMS may ask finance, and finance the CRMs, before it answers a wallet. */
const WALLET_TIMEOUT_MS = 30_000;

/**
 * Somebody's wallet, by the email they sign in with (My Wallet, 2026-11-04): salary a day at a time, what came off
 * and why, commission, what finance paid. Unlike the directory reads above, the HRMS's own refusal is passed on as it
 * is — "No HRMS employee has this email." is the thing to show — with its status; only a 5xx or no answer is a 502.
 */
export async function walletByEmail(email: string, month?: string): Promise<unknown> {
  if (!hrmsSigningConfigured()) throw httpError("Root isn't linked to the HRMS yet, so there is no wallet to show.", 503);
  const qs = new URLSearchParams({ email, ...(month ? { month } : {}) }).toString();
  const signedPath = `/api/v1/integrations/wallet?${qs}`;
  const baseUrl = env.HRMS_API_URL.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const canonical = ["GET", signedPath, timestamp, nonce, crypto.createHash("sha256").update("").digest("hex")].join("\n");
  const signature = crypto.createHmac("sha256", env.HRMS_INTEGRATION_SECRET).update(canonical).digest("hex");
  let res: Response;
  try {
    res = await fetch(`${baseUrl}${signedPath}`, {
      headers: { "X-Delta-Client": env.HRMS_CLIENT_ID, "X-Delta-Timestamp": timestamp, "X-Delta-Nonce": nonce, "X-Delta-Signature": signature },
      signal: AbortSignal.timeout(WALLET_TIMEOUT_MS),
    });
  } catch {
    throw httpError("HRMS could not be reached — try again in a moment", 502);
  }
  const body = (await res.json().catch(() => null)) as { data?: unknown; message?: unknown } | null;
  if (res.status === 401) throw httpError("HRMS refused the portal's credentials", 502);
  if (res.status >= 500 || !body) throw httpError(`HRMS isn't answering right now (${res.status})`, 502);
  if (!res.ok) throw httpError(typeof body.message === "string" && body.message ? body.message : `HRMS refused this (${res.status})`, res.status);
  return body.data;
}

/* ── DPMS (2026-12-17): the whole HRMS organization structure, across organizations ── */

export interface HrmsOrganization {
  id: string;
  name: string;
  code: string;
  currency: string;
  timeZone: string;
  status: string;
}

export interface HrmsDepartment {
  id: string;
  organizationId: string | null;
  name: string;
  code: string;
  status: string;
}

export interface HrmsEmployee {
  id: string;
  organizationId: string | null;
  employeeCode: string;
  name: string;
  email: string;
  departmentId: string | null;
  designation: string;
  status: string;
  joiningDate: string | null;
  /** Added to the HRMS feed with DPMS; an older HRMS leaves it out. */
  reportingToId?: string | null;
  updatedAt: string;
}

export interface HrmsHistoryRow {
  id: string;
  employeeId: string;
  kind: "company" | "department" | "designation" | "team" | "manager";
  value: string;
  departmentId: string | null;
  managerId: string | null;
  from: string;
  to: string | null;
  updatedAt: string;
}

function requireHrms(): void {
  if (!hrmsSigningConfigured()) {
    throw httpError("HRMS is not configured. Set HRMS_API_URL, HRMS_CLIENT_ID and HRMS_INTEGRATION_SECRET.", 503);
  }
}

/** Every page of a paged directory call. Stops on an empty page as well as the total, so a moving total can't loop it. */
async function allPages<T>(path: string, params: Record<string, string>): Promise<{ rows: T[]; total: number }> {
  const rows: T[] = [];
  let total = 0;
  for (let page = 1; page <= 10_000; page++) {
    const qs = new URLSearchParams({ ...params, page: String(page), limit: "500" }).toString();
    const body = await signedGet<T[]>(`${path}?${qs}`);
    const batch = body.data ?? [];
    rows.push(...batch);
    total = body.pagination?.total ?? rows.length;
    if (!batch.length || rows.length >= total) break;
  }
  return { rows, total };
}

export const dpmsHrms = {
  async organizations(): Promise<HrmsOrganization[]> {
    requireHrms();
    return (await signedGet<HrmsOrganization[]>("/api/v1/integrations/directory/organizations")).data ?? [];
  },
  async departments(organizationId: string): Promise<HrmsDepartment[]> {
    requireHrms();
    const qs = new URLSearchParams({ organizationId }).toString();
    return (await signedGet<HrmsDepartment[]>(`/api/v1/integrations/directory/departments?${qs}`)).data ?? [];
  },
  /** Leavers included. `updatedSince` reads only what changed since then. */
  async employees(organizationId: string, updatedSince?: Date): Promise<{ rows: HrmsEmployee[]; total: number }> {
    requireHrms();
    return allPages<HrmsEmployee>("/api/v1/integrations/directory/employees", {
      organizationId,
      includeInactive: "true",
      ...(updatedSince ? { updatedSince: updatedSince.toISOString() } : {}),
    });
  },
  /** The size of an organization's roster, leavers included, without reading it. */
  async employeeTotal(organizationId: string): Promise<number> {
    requireHrms();
    const qs = new URLSearchParams({ organizationId, includeInactive: "true", page: "1", limit: "1" }).toString();
    const body = await signedGet<HrmsEmployee[]>(`/api/v1/integrations/directory/employees?${qs}`);
    return body.pagination?.total ?? (body.data ?? []).length;
  },
  async employmentHistory(organizationId: string, updatedSince?: Date): Promise<{ rows: HrmsHistoryRow[]; total: number }> {
    requireHrms();
    return allPages<HrmsHistoryRow>("/api/v1/integrations/directory/employment-history", {
      organizationId,
      ...(updatedSince ? { updatedSince: updatedSince.toISOString() } : {}),
    });
  },
};
