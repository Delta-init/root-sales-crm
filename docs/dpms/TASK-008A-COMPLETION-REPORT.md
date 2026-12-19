# DPMS Task 08A — Completion Report: Employee Scorecard and Self-Service

**Date:** 19 Dec 2026. **Built on:** `b81d0b8` (Task 07). **Status:** complete, submitted for review. Task 08B and Task 09 have not been started.

## Summary

- **Task 07 corrections A1–A8: done.** See [TASK-007-CORRECTION-REPORT.md](TASK-007-CORRECTION-REPORT.md). Two more access issues found while building 08A were fixed and tested:
  - a reader who could see only part of a period was still given the full-period score;
  - segment visibility was decided by where the person is now.
- **My Performance is live in the DPMS sidebar.**
  - An employee with a verified Root-to-HRMS identity link and the Employee role (`perf.employee.view` at SELF) sees only their own scorecards: the overview, each scorecard, the KPI breakdown with an expandable explanation, and a missing-data/blocked view.
  - It works on desktop and phone, and is read-only.
- **Read from stored results only.**
  - Every scorecard cites its stored result id, run and revision.
  - Nothing recalculates on open, and nothing switches to a newer KPI version or calculation; a newer calculation is announced, not shown.
- **Never an official grade.**
  - A grade appears only for a result *eligible for review*, marked "not yet approved".
  - Monitoring and provisional results show a score without a grade.
  - Incomplete and blocked results show neither.
- **Tests.**
  - New suite `check:dpms-employee-scorecard`: **55/55**.
  - `check:dpms-calc`: **122/122**, including the corrections and an engine-to-scorecard accuracy section.
  - Full regression: 40 of 42 suites pass (3,535 of 3,538 checks). The two failures are the known DEP-09 commission suites.
- **Dependencies.** DEP-33 is closed. DEP-38 is resolved at implementation level and stays open for production verification. DEP-39 and DEP-40 are added.

Nothing was deployed. Production was never connected, no real result was published, and no worker or schedule was enabled. All demonstration data is synthetic.

## What an employee sees

| Screen | Content |
|---|---|
| **My Performance** (`/dpms/my-performance`) | One card per assessment period, newest first, including the current month's live progress. Each card shows the status, the score where one may be shown, the grade only when eligible for review, weight with data and the calculation date. Empty states cover no identity link, no permission and no scorecards yet. |
| **Scorecard** (`/dpms/my-performance/:resultId`) | **Header:** name, initials (no photo, DEP-40), code, designation, company, department, team, reporting manager, period and status. **Summary:** score / maximum, grade and description, KPIs assigned and with data, weight with data, days scored, calculation date and "data as of". |
| **KPI breakdown** | Each KPI shows its name, category, version, description and measurement method, then its target (and prorated target), actual, achievement %, points of maximum, weight and weighted contribution. It also shows target status (met / close / below), data quality, and missing-data and eligibility reasons. |
| **Calculation explanation** | Expands under each KPI: how it's measured, then the calculation step by step. |
| **Missing / blocked view** | KPIs without data and why, days not scored and why, the calculation's own reasons, and why the result isn't eligible for official review. |
| **About this scorecard** | Stored result id, run, revision *n of m*, engine version, KPI and template versions, limitations, and a read-only notice. |

The full guide is [EMPLOYEE-SCORECARD-USER-GUIDE.md](EMPLOYEE-SCORECARD-USER-GUIDE.md).

### Status rules (server-side, `employeeScorecard.ts`)

| Stored state | Official eligible | Scorecard status | Score | Grade |
|---|---|---|---|---|
| CALCULATED | yes | Eligible for review | shown | shown, "not yet approved" |
| CALCULATED | no | Monitoring only | shown | — |
| PROVISIONAL | — | Provisional | shown | — |
| INCOMPLETE | — | Incomplete | — | — |
| BLOCKED | — | Can't be calculated | — | — |
| FAILED, or a run not COMPLETED | — | never shown (404) | — | — |

A reader who may see only part of the period never sees the score, grade, coverage, official eligibility, segment scores or other segments' KPIs, versions or templates.

## Backend summary

| Piece | File |
|---|---|
| Scorecard service (read-only) | `backend/src/services/dpms/scorecard/employeeScorecard.ts` |
| Controller | `backend/src/controllers/dpmsScorecardViewController.ts` |
| Routes | `backend/src/routes/dpmsRoutes.ts` |
| Permission | `perf.employee.view` (Task 03) is now **live**: SELF for employees through the identity link, and EMPLOYEE / TEAM / DEPARTMENT / COMPANY / GROUP for scoped readers. |
| Task 07 changes | `calc/engine.ts`, `calc/runs.ts`, `calc/worker.ts`, `scorecard/resolve.ts`, `scorecard/plans.ts`, `scorecard/common.ts`, `scorecard/orgSnapshot.ts`, `models/dpms/calcModels.ts`, `models/dpms/orgSnapshotModels.ts`, `authz/permissions.ts` (adds `orgsnapshot.verify`) |
| Synthetic fixture and demo seed | `backend/src/scripts/dpms-scorecard-fixture.ts`, `dpms-seed-scorecard-demo.ts` (refuses non-scratch databases and any database that already holds DPMS data) |
| Separate-process worker for tests | `backend/src/scripts/dpms-calc-worker-proc.ts` (scratch databases only) |
| Web | `web/app/dpms/my-performance/page.tsx`, `web/app/dpms/my-performance/[id]/page.tsx`, `web/components/dpms/performanceApi.ts`, `web/components/dpms/scorecardView.tsx`, sidebar entry in `DpmsShell.tsx` |

## API

All routes are under `/api/v1/dpms`, behind `authenticate` and `dpmsAccess`. All are GET; there are no write routes.

| Route | Needs | Returns |
|---|---|---|
| `GET /me/performance` | sign-in only (explains rather than refuses) | `{ identity, state: OK \| NO_LINK \| NO_PERMISSION \| NO_RESULTS, message, items[] }`. Each item has `resultId, runId, runSeq, mode, period, status, statusLabel, statusMeaning, score\|null, grade\|null, coverage, partial, calculatedAt`. |
| `GET /me/scorecards/:resultId` | `perf.employee.view`; the result must be the caller's own (linked employee) | The scorecard (below). Anyone else's result, an unknown id or a malformed id gives **404**. |
| `GET /scorecards/results/:resultId` | `perf.employee.view` in scope | The same scorecard for a scoped reader, with segment-level redaction; out of scope gives **404**. |

**Scorecard fields:**
- `reference` {resultId, runId, runSeq, revision, revisions, engineVersion, hash, kpiVersions, templateVersions, orgSnapshotId, timeZone, newerCalculation, readOnly}
- `employee`
- `period`
- `status`, `score`, `grade`, `gradeDescription`
- `counts`, `coverage {weightWithData, days}`
- `calculation` {state, status, calculatedAt, dataAsOf, dataSeq, officialEligible, officialReasons, reasons, limitations, grading}
- `partial`
- `segments[]` → `plans[]` → `kpis[]`
- `missing[]`
- `permissions` {canEdit: false, canApprove: false}

Raw inputs, calculation steps, source records and email addresses are never sent; the check asserts this.

**Task 07 API additions:**
- `POST /calculations/runs` accepts `orgSnapshotId` to pin a validated snapshot of the same period.
- `GET /calculations/results/:id` adds `versions` {latestAttempt, latestCompleted, latestEligible, revisions} and redacts full-period figures for partial readers.

## Database

| Collection | Change |
|---|---|
| `dpms_calc_results` | New optional fields `dayCoverage` {periodDays, assessableDays, scoredDays, excluded[]} and `grading` {rule, policies, approved}. Results stay immutable. |
| `dpms_org_snapshot_evidence` | **New.** One per snapshot, with fields `status` RECORDED / APPROVED / REJECTED, syncRunId, syncStatus, checks, recordedBy, approvedBy, approvalRef, decisionNote and revision. Delete, replace and updateMany are refused. |
| everything else | No change. Task 08A reads `dpms_calc_results`, `dpms_calc_runs`, `dpms_employees`, `dpms_assignments`, `dpms_org_units`, `dpms_designations`, `dpms_kpi_versions`, `dpms_settings_versions` and `dpms_identity_links`, and writes only access-denied audit entries. |

**Scope in the database.** The scorecard query itself is limited to the reader's scope before any document is read:
- their own `entity` (SELF);
- granted employees;
- `scopeCompanies` (COMPANY);
- `scopeDepartments` (DEPARTMENT, and a TEAM's parent departments).

Then each segment is checked by its own days with `Access.employeeAt`.

## Permission matrix (Task 08A)

| Who | My Performance | Own scorecard | Another employee's scorecard | Partial-period reader | Change, approve, recalculate |
|---|---|---|---|---|---|
| Employee role (SELF) with a verified identity link | ✓ own | ✓ | 404 | — | ✗ (no route; calc routes 403) |
| Employee role, no or removed identity link | "not linked" message | 404 | 404 | — | ✗ |
| Linked person whose roles lack `perf.employee.view` | "not available" message | 403 | 403 | — | ✗ |
| Department head (DEPARTMENT) | ✓ own, if linked | ✓ | only people in their department on those days | sees only their department's segments, no totals | ✗ |
| Company administrator (COMPANY) | ✓ own, if linked | ✓ | that company only; other companies 404 | segments in their company only | recalculation per Task 07, never their own |
| Group roles (GROUP) | ✓ own, if linked | ✓ | all | — | per Task 07 |
| Root admin in root_only mode | no own record unless linked | — | all (bypass) | — | per Task 07 |

Nobody approves performance in Task 08A: official approval is a later task.

## Demonstration (synthetic)

All demonstration data comes from `dpms-scorecard-fixture.ts`. Every name ends in "Sample" and every unit says "(synthetic)".

- **Alex Sample, high performing.** November is *eligible for review*, 92.5 / 100, grade A *Excellent*, not approved. October is monitoring. December is live. Alex also has an older November revision and a failed recalculation that never shows.
- **Jordan Sample, low performing.** Monitoring, 57.05, no grade.
- **Riley Sample, incomplete.** Leads data is missing.
- **Morgan Sample, provisional.** The target is unconfirmed.
- **Casey Sample, blocked.** No plan applies.
- **Taylor Sample, transfer.** Sales and then Marketing in November.
- **Quinn Sample, second company.** Asia/Kolkata.

Each person has their own `@local.test` Root user. The demo also has a user with no identity link, a linked user without the role, a Marketing head and a company administrator for the second company.

The fixture writes these as stored results shaped like the engine's output; the arithmetic follows the engine's method. Accuracy against the **engine's own** output is checked separately in `check:dpms-calc` section 08A, using s2's two plans at 80% / 20% for a score of 74, and the engine's own transfer case.

**Screenshots** are in [screenshots/task08a/](screenshots/task08a/), taken against the local demo with headless Chrome:

- desktop 1440 × 900 and phone 390 × 844;
- the overview, all five scorecard kinds and the transfer;
- the KPI explanation expanded;
- the "not linked" empty state;
- another employee's scorecard opened by URL ("not found").

Mobile layout check (`mobile-layout.json`): no screen scrolls sideways at 390 px (page width = viewport width on every screen).

## Tests

**`check:dpms-employee-scorecard` (new, 55 checks, 9 sections):**
- own scorecards through the identity link, and empty states;
- what each status may show;
- accuracy against the stored result: KPI figures, achievement, contributions adding up to the score, counts, freshness, lower-is-better KPIs;
- stored references and revisions;
- no switching to a newer KPI version, and no new results, runs or plans after opening;
- missing, provisional and blocked views;
- self-only access: other ids 404, refusals audited, no write routes, no calculation access, no inputs, steps or emails in responses;
- historical transfer seen from one side, including the Task 07 endpoint;
- company isolation and time zone;
- results of unfinished runs, and a removed identity link.

**`check:dpms-calc` (122 checks):**
- the Task 07 checks;
- A1–A7;
- section 08A, the engine's results through the scorecard.

Evidence is in [TASK-008A-TEST-EVIDENCE.txt](TASK-008A-TEST-EVIDENCE.txt).

## Regression

All 42 isolated suites (`backend/scripts/*-check.sh`) were run: **40 pass, 3,535 of 3,538 checks**. Every DPMS suite passes.

The only failures are the two known pre-DPMS commission suites (DEP-09), unchanged since Task 05:
- `commission-engine` 165/167
- `crm-commission` 41/42

Two notes on the run:
- `calls-check` couldn't start the first time because the local demo held its port; it was rerun on free ports and passed 27/27.
- `mentor-kpi-check` showed 90/94 once. It passed 94/94 on two reruns of this tree and 94/94 on the untouched `b81d0b8`. No mentor code changed.

Details: [TASK-008A-REGRESSION-SUMMARY.txt](TASK-008A-REGRESSION-SUMMARY.txt).

## Limitations and open items

- **No real scorecards.** Nobody real has a published plan or result (DEP-36), no worker runs (DEP-37), and no snapshot has evidence (DEP-06). In any real environment today, My Performance would show "No scorecards yet".
- **Photos.** Not available (DEP-40); initials are shown.
- **Multi-policy periods.** Graded by the policy at period end, pending management approval (DEP-39).
- **Some views are not built.** Following the brief, there are no management, team, department or company views, no comparisons, no history or segment interface, and no report cards, approval, incentives or payroll. Scoped readers can open a single scorecard by URL through the API; the only screen is My Performance.

## Commit

`2063466` on `main` (pushed to `Delta-init/root-sales-crm`): "DPMS Task 08A: employee scorecard and My Performance, with Task 07 corrections". It has 52 files, with the code, tests, documents and screenshots. Task 07 corrections are in the same commit, on top of `b81d0b8`. This line was added in a follow-up docs commit.
