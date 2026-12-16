import type { PendingTab, ReportTab, TrafficAccess } from "../types/index.js";

/*
 * The office lock (the user, 2026-12-16: an admin "for the banglore only … so he can see all reports of the banglore
 * and hrms and sales crm finance"). Somebody who is not a root admin can be kept to one office: every page they were
 * given then answers for that office alone, and a page that cannot be cut to it stays closed — never open in full.
 *
 * What an office is, in each portal's own words — one row here, read by every gate:
 *   salesCodes   the sales CRMs that are the office's own (the Banglore CRM)
 *   reports      the Reports tabs that can be cut to it;  pending  the Pending tabs that can
 *   csLocation   CS Portal's team location;               academy  the LMS's academy
 *   reportOrg    whether finance's deep reports (the Report Org) can be given, for the office's organization alone
 * Finance's and the HRMS's organization are kept on the person (picked on Users → their page): an id and not a name,
 * so renaming an organization there opens nothing here.
 *
 * Since step 3 (2026-12-16) also: Pending's HRMS (the HRMS answers for one organization when asked), Pending's
 * enrolments (the office's own sales CRM), and the Mentors report (CS Portal answers for one location's mentors).
 *
 * Not in an office's lists, so closed to somebody kept to it: the other sales CRMs, Pending's Media ERP (no office
 * in it), Lead traffic.
 */
export const OFFICES = ["all", "bangalore"] as const;
export type Office = (typeof OFFICES)[number];

export interface OfficeRule {
  label: string;
  salesCodes: readonly string[];
  reports: readonly ReportTab[];
  pending: readonly PendingTab[];
  csLocation: "dubai" | "bangalore" | "";
  academy: "dubai" | "bangalore" | "";
  /** Finance's deep reports — the Report Org — may be given to somebody kept to this office (2026-12-16). */
  reportOrg: boolean;
}

const RULES: Record<string, OfficeRule> = {
  bangalore: {
    label: "Bangalore",
    salesCodes: ["banglore"],
    reports: ["sales:banglore", "finance", "hrms", "cs", "students", "mentors"],
    pending: ["sales:banglore", "finance", "cs", "hrms", "enrolments"],
    csLocation: "bangalore",
    academy: "bangalore",
    reportOrg: true,
  },
};
/* An office nobody wrote a rule for opens nothing, rather than everything. */
const NOTHING: OfficeRule = { label: "", salesCodes: [], reports: [], pending: [], csLocation: "", academy: "", reportOrg: false };

/** The rule of an office — none for "all" (or nothing set), and the rule that opens nothing for one not known here. */
export const officeRule = (office: string | null | undefined): OfficeRule | null =>
  !office || office === "all" ? null : RULES[office] ?? NOTHING;

/** The rule somebody is kept to. A root admin is kept to none: they see every office, whatever their record says. */
export const lockOf = (who: { role?: string; office?: string | null } | null | undefined): OfficeRule | null =>
  who?.role === "root_admin" ? null : officeRule(who?.office);

export interface Grants { trafficAccess: TrafficAccess; pendingAccess: PendingTab[]; reportAccess: ReportTab[]; salespeopleAccess: boolean; reportOrgAccess: boolean }

/**
 * What somebody's ticks come to under a rule: only what the office has, and no Lead traffic.
 *
 * The Report Org is the other way about: it is a root admin's, and otherwise only somebody's who is kept to an
 * office that has it and was given it — there it answers for the office's organization alone. Kept to no office it
 * is nobody's, whatever their record reads: a tick left behind must never open every organization's books.
 */
export const capGrants = (rule: OfficeRule | null, g: Grants): Grants =>
  !rule ? { ...g, reportOrgAccess: false } : {
    trafficAccess: "none",
    pendingAccess: g.pendingAccess.filter((t) => rule.pending.includes(t)),
    reportAccess: g.reportAccess.filter((t) => rule.reports.includes(t)),
    salespeopleAccess: g.salespeopleAccess && rule.salesCodes.length > 0,
    reportOrgAccess: g.reportOrgAccess && rule.reportOrg,
  };

/** The office somebody signed in is kept to, with their own finance and HRMS organizations — none when not kept. */
export interface OfficeLock { office: string; rule: OfficeRule; financeOrg: string; hrmsOrg: string }
export const lockFor = (admin: { role?: string; office?: string; officeFinanceOrg?: string; officeHrmsOrg?: string } | null | undefined): OfficeLock | null => {
  const rule = lockOf(admin);
  return rule ? { office: String(admin?.office), rule, financeOrg: admin?.officeFinanceOrg ?? "", hrmsOrg: admin?.officeHrmsOrg ?? "" } : null;
};

export const ORG_ID = /^[0-9a-f]{24}$/i;
export const refused = (message: string, statusCode = 403) => Object.assign(new Error(message), { statusCode });
