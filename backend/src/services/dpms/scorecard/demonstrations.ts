/**
 * DPMS Task 06: demonstration scorecard templates. DATA for the generic engine, not application logic and not
 * approved department policies: each is flagged as a demonstration, which the engine refuses to publish or assign.
 *
 * Every demonstration uses the Task 05 demonstration KPIs (never published), so each one shows its dependency as a
 * problem ("demonstration KPI, never published") rather than inventing a value. Where a department has no KPI at
 * all yet, the template names what it would need. Weights are illustrative only.
 */
import type { Access } from "../authz/engine.js";
import { DpmsTemplateVersion } from "../../../models/dpms/scorecardModels.js";
import { tenant } from "../data/common.js";
import { createTemplate } from "./templates.js";

const item = (kpi: string, category: string, weight: string, mandatory = true) => ({ kpi, category, weight, maxPoints: weight, mandatory, target: null, note: "" });
const demo = (department: string, note: string, dependencies: string[]) => ({ is: true, department, note: `DEMONSTRATION ONLY: synthetic illustration, not an approved policy. ${note}`, dependencies });
const base = { ownerScopeType: "GROUP", ownerScope: null, departments: [], designations: [], cadres: [], frequency: "MONTHLY", review: { approvalsRequired: 1, assignmentApproval: false } };

export const DEMO_TEMPLATES = [
  {
    ...base, code: "DEMO_TPL_SALES_EXEC", name: "Sales executive (employee)", level: "EMPLOYEE",
    description: "An employee-level sales plan: conversion, revenue achievement and follow-up discipline.",
    categories: [{ key: "RESULTS", name: "Results", weight: "70" }, { key: "DISCIPLINE", name: "Discipline", weight: "30" }],
    items: [item("DEMO_SALES_REVENUE_ACH", "RESULTS", "40"), item("DEMO_SALES_CONVERSION", "RESULTS", "30"), item("DEMO_SALES_FOLLOWUP", "DISCIPLINE", "30", false)],
    demonstration: demo("Sales", "Uses the Task 05 sales demonstration KPIs (fixture-only metrics).", ["DEMO_SALES_REVENUE_ACH", "DEMO_SALES_CONVERSION", "DEMO_SALES_FOLLOWUP: needs a verified CRM follow-up metric"]),
  },
  {
    ...base, code: "DEMO_TPL_MARKETING_CO", name: "Marketing (company)", level: "COMPANY",
    description: "A company-level marketing plan: lead cost and lead quality.",
    categories: [{ key: "EFFICIENCY", name: "Efficiency", weight: "60" }, { key: "QUALITY", name: "Quality", weight: "40" }],
    items: [item("DEMO_MKT_CPL", "EFFICIENCY", "35"), item("DEMO_MKT_CPQL", "EFFICIENCY", "25"), item("DEMO_MKT_QUALIFIED_PCT", "QUALITY", "40")],
    demonstration: demo("Marketing", "Company CPL is combined spend ÷ combined leads, never an average.", ["DEMO_MKT_CPL", "DEMO_MKT_CPQL", "DEMO_MKT_QUALIFIED_PCT", "Google spend quarantined (DEP-25)"]),
  },
  {
    ...base, code: "DEMO_TPL_MEDIA_EDITOR", name: "Media editor (employee)", level: "EMPLOYEE",
    description: "An employee-level media plan: delivering tasks, on time.",
    categories: [{ key: "DELIVERY", name: "Delivery", weight: "100" }],
    items: [item("DEMO_MEDIA_TASK_COMPLETION", "DELIVERY", "50"), item("DEMO_MEDIA_ON_TIME", "DELIVERY", "50")],
    demonstration: demo("Media", "Task metrics are fixture-only.", ["DEMO_MEDIA_TASK_COMPLETION", "DEMO_MEDIA_ON_TIME"]),
  },
  {
    ...base, code: "DEMO_TPL_IT_ENGINEER", name: "IT engineer (employee)", level: "EMPLOYEE",
    description: "An employee-level IT plan: incidents within SLA and project milestones.",
    categories: [{ key: "SERVICE", name: "Service", weight: "60" }, { key: "PROJECTS", name: "Projects", weight: "40" }],
    items: [item("DEMO_IT_INCIDENT_SLA", "SERVICE", "60"), item("DEMO_IT_MILESTONES", "PROJECTS", "40")],
    demonstration: demo("IT", "No verified IT source exists: both KPIs are blocked demonstrations.", ["DEMO_IT_INCIDENT_SLA: needs a verified ticketing source", "DEMO_IT_MILESTONES: needs a verified project source"]),
  },
  {
    ...base, code: "DEMO_TPL_HR_DEPT", name: "HR (department)", level: "DEPARTMENT",
    description: "A department-level HR plan: attendance and punctuality across the department.",
    categories: [{ key: "ATTENDANCE", name: "Attendance", weight: "100" }],
    items: [item("DEMO_HR_ATTENDANCE_PCT", "ATTENDANCE", "60"), item("DEMO_HR_LATE_MINUTES", "ATTENDANCE", "40")],
    demonstration: demo("HR", "Attendance metrics are fixture-only.", ["DEMO_HR_ATTENDANCE_PCT", "DEMO_HR_LATE_MINUTES"]),
  },
  {
    ...base, code: "DEMO_TPL_FINANCE_CO", name: "Finance (company)", level: "COMPANY",
    description: "A company-level finance plan: collections against target.",
    categories: [{ key: "COLLECTIONS", name: "Collections", weight: "100" }],
    items: [item("DEMO_FIN_COLLECTION_ACH", "COLLECTIONS", "100")],
    demonstration: demo("Finance", "Collections are fixture-only; other finance KPIs don't exist yet.", ["DEMO_FIN_COLLECTION_ACH", "Further finance KPIs: none defined yet"]),
  },
  {
    ...base, code: "DEMO_TPL_MENTOR", name: "Mentor (employee)", level: "EMPLOYEE",
    description: "An employee-level mentor plan: class punctuality and student attendance.",
    categories: [{ key: "CLASSES", name: "Classes", weight: "100" }],
    items: [item("DEMO_MENTOR_PUNCTUALITY", "CLASSES", "50"), item("DEMO_MENTOR_STUDENT_ATTENDANCE", "CLASSES", "50")],
    demonstration: demo("Mentors", "Class metrics are fixture-only.", ["DEMO_MENTOR_PUNCTUALITY", "DEMO_MENTOR_STUDENT_ATTENDANCE"]),
  },
  {
    ...base, code: "DEMO_TPL_CS_AGENT", name: "Customer service agent (employee)", level: "EMPLOYEE",
    description: "An employee-level customer service plan: first response time.",
    categories: [{ key: "RESPONSIVENESS", name: "Responsiveness", weight: "100" }],
    items: [item("DEMO_CS_FIRST_RESPONSE", "RESPONSIVENESS", "100")],
    demonstration: demo("Customer Service", "No verified ticket source exists: the KPI is a blocked demonstration.", ["DEMO_CS_FIRST_RESPONSE: needs a verified help-desk source"]),
  },
];

/** Loads the demonstration templates as drafts, once. Each stays invalid, showing what it depends on. */
export async function seedTemplateDemonstrations(acc: Access) {
  const created: string[] = [];
  for (const d of DEMO_TEMPLATES) {
    if (await DpmsTemplateVersion.exists({ tenant: tenant(), code: d.code })) continue;
    await createTemplate(acc, d as unknown as Record<string, unknown>);
    created.push(d.code);
  }
  return { created, total: DEMO_TEMPLATES.length };
}
