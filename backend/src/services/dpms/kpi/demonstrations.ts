/**
 * DPMS Task 05: demonstration KPI drafts. These are DATA given to the generic engine, not application logic, and
 * not approved department policies: each is flagged as a demonstration, which the engine refuses to publish.
 *
 * support:
 *  - FIXTURE_ONLY: its metrics exist in the registry and have fixture-tested adapters (Task 04B); still not real data.
 *  - BLOCKED: no verified metric exists yet; the draft names the metric it would need, and stays invalid until a
 *    verified source exists. No data is invented for it.
 */
const req = (o: Record<string, unknown> = {}) => ({ minSample: 0, sampleMetric: null, minCompletenessPercent: 100, maxAgeHours: null, allowAcceptedGaps: false, missingBehaviour: "PENDING", evidence: { required: false, description: "" }, ...o });
const m = (metric: string, agg = "SUM") => ({ type: "metric", metric, agg });
const pct = (a: object, b: object) => ({ type: "percent", numerator: a, denominator: b });
const ach = (a: object) => ({ type: "achievement", actual: a });
const slabs = (rows: [string | null, string | null, string][]) => rows.map(([from, to, points], i) => ({ from, to, fromInclusive: true, toInclusive: false, points, label: `Slab ${i + 1}` }));
const demo = (department: string, support: "FIXTURE_ONLY" | "BLOCKED", note: string) => ({ is: true, department, support, note });
const base = { ownerScopeType: "GROUP", ownerScope: null, designations: [], cadres: [], measurementFrequency: "MONTHLY", assessmentFrequency: "MONTHLY", aggregation: { method: "RECOMPUTE", weightMetric: null } };
const ACH_SLABS = slabs([[null, "50", "0"], ["50", "75", "8"], ["75", "90", "14"], ["90", "100", "18"], ["100", null, "20"]]);

export const DEMO_KPIS = [
  // Marketing (fixture-tested metrics from Task 04B).
  {
    ...base, code: "DEMO_MKT_CPL", name: "Cost per lead (CPL)", category: "Marketing", owner: "Head of Marketing", levels: ["COMPANY", "GROUP"],
    description: "Delivered ad spend divided by unique ad leads for the period.", objective: "Buy leads efficiently.",
    unit: "money/count", formula: { type: "ratio", numerator: m("AD_SPEND_DELIVERED"), denominator: m("AD_LEADS_UNIQUE") },
    direction: "LOWER", target: { type: "FIXED", value: "250" },
    scoring: { method: "SLABS", maxPoints: "20", minPoints: "0", basis: "ACHIEVEMENT", overachievement: "CAP", slabs: ACH_SLABS },
    requirements: req({ minSample: 30, sampleMetric: "AD_LEADS_UNIQUE" }),
    demonstration: demo("Marketing", "FIXTURE_ONLY", "Spend from the Media ERP fixture; Google spend quarantined (DEP-25). Company CPL is combined spend ÷ combined leads, never an average of CPLs."),
  },
  {
    ...base, code: "DEMO_MKT_CPQL", name: "Cost per qualified lead (CPQL)", category: "Marketing", owner: "Head of Marketing", levels: ["COMPANY", "GROUP"],
    description: "Delivered ad spend divided by qualified leads.", objective: "Buy leads that qualify.",
    unit: "money/count", formula: { type: "ratio", numerator: m("AD_SPEND_DELIVERED"), denominator: m("LEADS_QUALIFIED") },
    direction: "LOWER", target: { type: "FIXED", value: "1200" },
    scoring: { method: "PROPORTIONAL", maxPoints: "20", minPoints: "0", overachievement: "CAP" },
    requirements: req({ minSample: 10, sampleMetric: "LEADS_QUALIFIED" }),
    demonstration: demo("Marketing", "FIXTURE_ONLY", "Qualification rules are a draft (DEP-28): CPQL can't be official."),
  },
  {
    ...base, code: "DEMO_MKT_QUALIFIED_PCT", name: "Qualified lead percentage", category: "Marketing", owner: "Head of Marketing", levels: ["COMPANY", "GROUP"],
    description: "Qualified leads as a share of unique ad leads.", objective: "Attract the right audience.",
    unit: "percent", formula: pct(m("LEADS_QUALIFIED"), m("AD_LEADS_UNIQUE")),
    direction: "HIGHER", target: { type: "PERCENTAGE", value: "25" },
    scoring: { method: "THRESHOLD", maxPoints: "10", minPoints: "0", basis: "ACHIEVEMENT", threshold: "50" },
    requirements: req({ minSample: 30, sampleMetric: "AD_LEADS_UNIQUE" }),
    demonstration: demo("Marketing", "FIXTURE_ONLY", "Leads still pending qualification make it provisional."),
  },
  // Sales (blocked: no verified sales metrics yet).
  {
    ...base, code: "DEMO_SALES_CONVERSION", name: "Sales conversion percentage", category: "Sales", owner: "Head of Sales", levels: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY"],
    description: "Closed sales as a share of leads assigned.", objective: "Turn assigned leads into sales.",
    unit: "percent", formula: pct(m("SALES_CLOSED"), m("LEADS_ASSIGNED")),
    direction: "HIGHER", target: { type: "PERCENTAGE", value: "8" },
    scoring: { method: "PROPORTIONAL", maxPoints: "25", minPoints: "0", overachievement: "CAP" },
    requirements: req({ minSample: 20, sampleMetric: "LEADS_ASSIGNED" }),
    demonstration: demo("Sales", "BLOCKED", "Needs SALES_CLOSED and LEADS_ASSIGNED from the CRMs: not built or verified (DEP-18, DEP-31)."),
  },
  {
    ...base, code: "DEMO_SALES_REVENUE_ACH", name: "Revenue achievement", category: "Sales", owner: "Head of Sales", levels: ["EMPLOYEE", "TEAM", "DEPARTMENT", "COMPANY"],
    description: "Revenue collected against the period's revenue target.", objective: "Meet revenue targets.",
    unit: "percent", formula: ach(m("REVENUE_COLLECTED")),
    direction: "HIGHER", target: { type: "PERIOD_BASED", value: "100000", periods: [{ period: "2026-09", value: "120000" }, { period: "2026-Q4", value: "110000" }] },
    scoring: { method: "SLABS", maxPoints: "20", minPoints: "0", basis: "ACHIEVEMENT", overachievement: "CAP", slabs: ACH_SLABS },
    requirements: req(),
    demonstration: demo("Sales", "BLOCKED", "Needs REVENUE_COLLECTED from Finance: endpoint missing and FX defect open (DEP-26)."),
  },
  {
    ...base, code: "DEMO_SALES_FOLLOWUP", name: "Follow-up completion", category: "Sales", owner: "Head of Sales", levels: ["EMPLOYEE", "TEAM", "DEPARTMENT"],
    description: "Follow-ups done on time as a share of follow-ups due.", objective: "Never let a lead go cold.",
    unit: "percent", formula: pct(m("FOLLOWUPS_DONE"), m("FOLLOWUPS_DUE")),
    direction: "HIGHER", target: { type: "MIN_THRESHOLD", value: "90" },
    scoring: { method: "PASS_FAIL", maxPoints: "10", minPoints: "0" },
    requirements: req({ minSample: 10, sampleMetric: "FOLLOWUPS_DUE" }),
    demonstration: demo("Sales", "BLOCKED", "Draw and Bangalore CRMs have no follow-up fields; no verified metric exists."),
  },
  // Media.
  {
    ...base, code: "DEMO_MEDIA_TASK_COMPLETION", name: "Task completion", category: "Media", owner: "Head of Media", levels: ["EMPLOYEE", "TEAM", "DEPARTMENT"],
    description: "Tasks completed as a share of tasks assigned.", objective: "Deliver the agreed work.",
    unit: "percent", formula: pct(m("MEDIA_TASKS_DONE"), m("MEDIA_TASKS_ASSIGNED")),
    direction: "HIGHER", target: { type: "PERCENTAGE", value: "95" },
    scoring: { method: "PROPORTIONAL", maxPoints: "15", minPoints: "0", overachievement: "CAP" },
    requirements: req(),
    demonstration: demo("Media", "BLOCKED", "Media ERP project tasks have no service endpoint (DEP-25)."),
  },
  {
    ...base, code: "DEMO_MEDIA_ON_TIME", name: "On-time delivery", category: "Media", owner: "Head of Media", levels: ["EMPLOYEE", "TEAM", "DEPARTMENT"],
    description: "Tasks delivered by their due date as a share of tasks delivered.", objective: "Deliver on time.",
    unit: "percent", formula: pct(m("MEDIA_TASKS_ON_TIME"), m("MEDIA_TASKS_DONE")),
    direction: "HIGHER", target: { type: "PERCENTAGE", value: "90" },
    scoring: { method: "SLABS", maxPoints: "15", minPoints: "0", basis: "ACHIEVEMENT", overachievement: "CAP", slabs: slabs([[null, "80", "0"], ["80", "100", "10"], ["100", null, "15"]]) },
    requirements: req(),
    demonstration: demo("Media", "BLOCKED", "No verified delivery data (DEP-25)."),
  },
  // HR (fixture-tested HRMS attendance; holidays unavailable).
  {
    ...base, code: "DEMO_HR_ATTENDANCE_PCT", name: "Attendance percentage", category: "HR", owner: "HR Manager", levels: ["EMPLOYEE", "DEPARTMENT", "COMPANY"],
    description: "Days attended against working days in the period.", objective: "Reliable attendance.",
    unit: "percent", formula: ach(m("ATTENDANCE_DAYS")),
    direction: "HIGHER", target: { type: "WORKING_DAY_ADJUSTED", perWorkingDay: "1" },
    scoring: { method: "SLABS", maxPoints: "10", minPoints: "0", basis: "ACHIEVEMENT", overachievement: "CAP", slabs: slabs([[null, "85", "0"], ["85", "95", "6"], ["95", null, "10"]]) },
    requirements: req({ missingBehaviour: "PENDING" }),
    demonstration: demo("HR", "FIXTURE_ONLY", "Working days count weekends only: no holiday calendar (DEP-27), so the target is provisional and never official."),
  },
  {
    ...base, code: "DEMO_HR_LATE_MINUTES", name: "Late minutes", category: "HR", owner: "HR Manager", levels: ["EMPLOYEE", "DEPARTMENT", "COMPANY"],
    description: "Total minutes late in the period.", objective: "Start on time.",
    unit: "minutes", formula: m("LATE_MINUTES"),
    direction: "LOWER", target: { type: "MAX_THRESHOLD", value: "60" },
    scoring: { method: "THRESHOLD", maxPoints: "5", minPoints: "0", basis: "VALUE", threshold: "240" },
    requirements: req(),
    demonstration: demo("HR", "FIXTURE_ONLY", "LATE_MINUTES from the HRMS attendance fixture."),
  },
  // Finance.
  {
    ...base, code: "DEMO_FIN_COLLECTION_ACH", name: "Collection achievement", category: "Finance", owner: "Finance Manager", levels: ["EMPLOYEE", "DEPARTMENT", "COMPANY"],
    description: "Amounts collected against the collection target.", objective: "Collect what is due.",
    unit: "percent", formula: ach(m("COLLECTIONS")),
    direction: "HIGHER", target: { type: "FIXED", value: "500000" },
    scoring: { method: "PROPORTIONAL", maxPoints: "20", minPoints: "0", overachievement: "CAP" },
    requirements: req(),
    demonstration: demo("Finance", "BLOCKED", "Finance has no event-level feed; FX direction defect open (DEP-26)."),
  },
  // Mentors.
  {
    ...base, code: "DEMO_MENTOR_PUNCTUALITY", name: "Class punctuality", category: "Mentors", owner: "Head of Mentors", levels: ["EMPLOYEE", "DEPARTMENT"],
    description: "Classes started on time as a share of classes held.", objective: "Start every class on time.",
    unit: "percent", formula: pct(m("CLASSES_ON_TIME"), m("CLASSES_HELD")),
    direction: "HIGHER", target: { type: "MIN_THRESHOLD", value: "95" },
    scoring: { method: "PASS_FAIL", maxPoints: "10", minPoints: "0" },
    requirements: req({ minSample: 8, sampleMetric: "CLASSES_HELD" }),
    demonstration: demo("Mentors", "BLOCKED", "LMS has no service endpoint for class timings."),
  },
  {
    ...base, code: "DEMO_MENTOR_STUDENT_ATTENDANCE", name: "Student attendance", category: "Mentors", owner: "Head of Mentors", levels: ["EMPLOYEE", "DEPARTMENT"],
    description: "Students present as a share of students expected.", objective: "Keep students engaged.",
    unit: "percent", formula: pct(m("STUDENTS_PRESENT"), m("STUDENTS_EXPECTED")),
    direction: "HIGHER", target: { type: "PERCENTAGE", value: "85" },
    scoring: { method: "SLABS", maxPoints: "10", minPoints: "0", basis: "ACHIEVEMENT", overachievement: "CAP", slabs: slabs([[null, "70", "0"], ["70", "90", "5"], ["90", null, "10"]]) },
    requirements: req(),
    demonstration: demo("Mentors", "BLOCKED", "LMS attendance has no service endpoint."),
  },
  // Customer Service.
  {
    ...base, code: "DEMO_CS_FIRST_RESPONSE", name: "Ticket first-response time", category: "Customer Service", owner: "Head of Customer Success", levels: ["EMPLOYEE", "DEPARTMENT"],
    description: "Average minutes to first response.", objective: "Answer customers quickly.",
    unit: "minutes", formula: m("TICKET_FIRST_RESPONSE_MINUTES", "AVG"),
    direction: "LOWER", target: { type: "MAX_THRESHOLD", value: "30" },
    scoring: { method: "THRESHOLD", maxPoints: "10", minPoints: "0", basis: "VALUE", threshold: "120" },
    requirements: req({ minSample: 20 }),
    demonstration: demo("Customer Service", "BLOCKED", "The CS Portal has no endpoint, and the helpdesk records no first-response time."),
  },
  // IT.
  {
    ...base, code: "DEMO_IT_INCIDENT_SLA", name: "Incident resolution within SLA", category: "IT", owner: "IT Manager", levels: ["EMPLOYEE", "DEPARTMENT"],
    description: "Incidents resolved within their SLA as a share of incidents resolved.", objective: "Restore service within the SLA.",
    unit: "percent", formula: pct(m("INCIDENTS_IN_SLA"), m("INCIDENTS_RESOLVED")),
    direction: "HIGHER", target: { type: "PERCENTAGE", value: "95" },
    scoring: {
      method: "CONDITIONAL", maxPoints: "15", minPoints: "0",
      rules: [{ when: [{ variable: "ACHIEVEMENT", op: "gte", than: "100" }], scoring: { method: "PASS_FAIL", maxPoints: "15" } }],
      default: { method: "PROPORTIONAL", maxPoints: "15", overachievement: "CAP" },
    },
    requirements: req({ minSample: 5, sampleMetric: "INCIDENTS_RESOLVED" }),
    demonstration: demo("IT", "BLOCKED", "Incidents are recorded nowhere in the estate (DEP-29)."),
  },
  {
    ...base, code: "DEMO_IT_MILESTONES", name: "Project milestone completion", category: "IT", owner: "IT Manager", levels: ["EMPLOYEE", "DEPARTMENT"],
    description: "Milestones completed as a share of milestones due.", objective: "Deliver projects as planned.",
    unit: "percent", formula: pct(m("MILESTONES_DONE"), m("MILESTONES_DUE")),
    direction: "HIGHER", target: { type: "PERCENTAGE", value: "90" },
    scoring: { method: "PROPORTIONAL", maxPoints: "15", minPoints: "0", overachievement: "CAP" },
    requirements: req(),
    demonstration: demo("IT", "BLOCKED", "No project or milestone records exist in the estate (DEP-29)."),
  },
];
