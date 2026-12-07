import { callTarget, httpError, resolveTarget, type ResolvedTarget } from "../lib/targetClient.js";
import { targetConfig } from "../config/targets.js";

/*
 * CS Portal's commission plans, as they pay (the user, 2026-12-07: "we need to show as plan in commission portal and
 * root as well … we can see this plan"): every plan with who gets each position — the CS who raised it, the team's CS
 * Manager and Chief, the mentor who held the meeting instead of the Junior and Senior levels, the pool — the staff on
 * it, and the courses' loyalty rows. Shown read only on Commission plans → CS Portal; the plans are changed in CS
 * Portal (its Commission Plans page).
 *
 * Nothing is kept here: CS Portal works it out (its functions/commissionPlanSummary.ts, the way its commission is
 * credited) and answers through /api/v1/service/commission-plans. Names and roles, no emails.
 */

const CODE = "commission";

export interface CsPlanRow { level: number | null; position: string; pct: number; who: string; kind: "raiser" | "role" | "uphead" | "pool" | "meeting"; note?: string }
export interface CsPlanMethod { keys: string[]; label: string; rows: CsPlanRow[]; total: number; nothing: string[] }
export interface CsPlan {
  id: string; name: string; active: boolean; by_role: boolean; meeting_mentor_pct: number | null; methods: CsPlanMethod[];
  people: Array<{ id: string; name: string; role: string; role_label: string; team: string }>; inactive_people: number; updated_date: string | null;
}
export interface CsLoyaltyRow { id: string; course: string; name: string; role_label: string; pct: number; active: boolean }
interface PortalAnswer { plans?: CsPlan[]; loyalty?: CsLoyaltyRow[]; rules?: string[] }

/** CS Portal asked; a server from before the route says so plainly. */
export async function csPortalPlans(): Promise<{ portal: string; editUrl: string; plans: CsPlan[]; loyalty: CsLoyaltyRow[]; rules: string[] }> {
  let target: ResolvedTarget;
  try {
    target = await resolveTarget(CODE);
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 404) throw httpError("CS Portal is not set up in Root", 409);
    throw error;
  }
  let d: PortalAnswer;
  try {
    d = await callTarget<PortalAnswer>(target, "/commission-plans", { method: "GET", verb: "show its commission plans" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/No such service route/i.test(message)) throw httpError("CS Portal's server needs updating — it can't show its commission plans yet", 409);
    throw error;
  }
  const app = targetConfig(CODE).appUrl.replace(/\/+$/, "");
  return {
    portal: target.name,
    // CS Portal's own page, where the plans are changed (its pages are lower-case paths).
    editUrl: app ? `${app}/commissionplans` : "",
    plans: Array.isArray(d.plans) ? d.plans : [],
    loyalty: Array.isArray(d.loyalty) ? d.loyalty : [],
    rules: Array.isArray(d.rules) ? d.rules : [],
  };
}
