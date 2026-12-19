# DPMS Task 08 (08A + 08B) — Consolidated Completion Report

**Date:** 19 Dec 2026.

**Built on:**
- Task 08A: `2063466` (with `c5bed3e`).
- Task 07: `b81d0b8`.

**Status:** Task 08B is complete, and Task 08 is submitted for review. Task 09 has not been started.

For Task 08A see [TASK-008A-COMPLETION-REPORT.md](TASK-008A-COMPLETION-REPORT.md). This report covers Task 08B and consolidates Task 08 as a whole. The scope of both parts is in [TASK-008.md](TASK-008.md).

## Summary

- **History and trends** (employee and manager):
  - Every period with a stored result, with each kind of period (daily … annual, YTD, custom) kept separate.
  - Scores, grades (eligible-for-review results only), the change from the previous period, a score trend, KPI target-against-actual trends, and what changed in templates, policies, KPI versions, weights and targets.
  - A change is shown only between **adjacent, comparable** periods. Otherwise the reason is shown and no number is given.
  - Missing periods are marked and break the chart lines; they are never zero.
- **Multiple responsibilities.** One section per plan (name, main or additional, allocation, KPIs, score, contribution). The contributions add up to the stored score; the tests check this.
- **Lifecycle.** Each segment explains joining, leaving (with the HRMS status), department, company or team transfers, designation changes, template changes, target changes, and prorated targets. Everything uses the organization stored with the result, never today's.
- **Manager and HR directory.**
  - Search, server-side pagination, and filters by period, company, department, designation, status, grade and coverage.
  - Sorted by name; no rankings.
  - Scope is enforced **in the database**, down to each stored segment.
- **Comparison.** Two to six results side by side, only if they share the period, template versions, policy and score range, all have a score, and every one is wholly within the reader's scope. No ranks.
- **Calculation revision history.** Every completed revision and failed attempt, each with its own stored result id. Opening a revision shows exactly that revision.
- **Automated indicators.** KPIs met, KPIs below target, improving / declining / steady (only against a comparable previous period), missing data, stale data and incomplete assessments, each with its evidence. Labelled as automated; never feedback.
- **Performance at 5,000 synthetic employees:**
  - a directory page in **26–51 ms**, with a median under 50 ms on every query;
  - a scorecard in **about 21 ms**;
  - a history in **about 19 ms**;
  - **about 20 KB** per directory page.
- **Tests.**
  - New `check:dpms-performance`: **70/70**, including the scale run.
  - `check:dpms-employee-scorecard` (08A): **55/55** on the extended fixture.
  - `check:dpms-calc`: 122/122.
  - Full regression: 41 of 43 suites pass (3,605 of 3,608 checks). The two failures are the known DEP-09 commission suites.

Nothing was deployed and nothing connects to production. No real result was published, and no worker or schedule was enabled. All demonstration data is synthetic.

## A. Task 08A review clarifications

### A1. Are sanitized explanations sufficient, and safe?

**What an employee gets, per KPI:**
- the KPI's description;
- how it is measured: direction, frequency, aggregation, and the formula in words (`formulaText`);
- the stored target, any prorated target with its reason, and the actual value;
- achievement %, points out of the maximum, weight, and the weighted contribution;
- data quality, and the reasons for any missing data;
- the engine's step-by-step explanation lines: the recorded value, the target (and prorating), the achievement and capping, and the weighting.

**What they get across the scorecard:**
- responsibilities with allocations;
- how the period splits into segments, and why;
- the calculation's own reasons and limitations;
- why it isn't eligible for review.

**Enough to understand the score.** The weighted contributions shown add up to the stored score; this is checked in both suites, including against the engine's own output (`check:dpms-calc` section 08A).

**Never sent:**
- raw `inputs` and structured calculation `steps`, which can reference source metrics and records;
- source records;
- email addresses and customer data.

`check:dpms-employee-scorecard` section 6 asserts that a full scorecard response contains no `inputs`, `steps` or email address.

**Limitation.** The explanation text comes from the engine. For real KPIs (none are published yet, DEP-36) its wording should be reviewed with each department when its KPIs are approved.

### A2. Finding newer revisions without changing opened scorecards

- **Pointing to a newer revision:** an opened scorecard shows "A newer calculation exists" with a link to it, and a **Calculation history** panel lists every revision (current, superseded, failed attempts) with *Open* links.
- **Never switching:** each scorecard's URL is its stored result id. Stored results are immutable, and nothing redirects or switches.
- **Failed recalculations:** these appear as "Failed attempt" with no figures and can't be opened.
- **Employees don't see staff reasons:** an employee sees the kind and date of each recalculation, but not the free-text reason staff entered. A manager with history access sees the reason.
- Tested in `check:dpms-performance` section 6 and `check:dpms-employee-scorecard` section 4.

### A3. Partial-period protection, extended to everything in 08B

| Feature | How a partial reader is protected | Tested in `check:dpms-performance` |
|---|---|---|
| Directory rows | A row is "whole" only if every stored segment is in the reader's scope. This is computed in the database and confirmed per row with `Access.employeeAt`. Partial rows show **"Partly in your scope"**: no score, grade, coverage or status. | §8 |
| Directory filters | Company, department and designation filters match **only segments the reader may see**. Status, grade and coverage filters match **only whole rows**, so filtering can't reveal a hidden result. | §8 (Sales filter finds nobody; MONITORING finds nobody) |
| Directory summaries | Status counts report partial rows as PARTIAL. Grade counts include only whole, eligible-for-review rows. | §7, §8 |
| History and trends | Partial periods have no score, change or trend point. KPI trends use only visible segments, and only KPIs measured in a single segment. | §8 |
| Insights | For a partial reader, only KPI-level indicators: no trend, status or comparison. | §5 |
| Lifecycle | Hidden segments show only their dates. A change across a hidden segment isn't described, because that would reveal it. | §4 |
| Comparison | Every result must be wholly in scope under `perf.compare`; otherwise 404. | §9 |
| Revision history | Partial revisions show "Partly in your scope" with no figures. | §6 |
| Responsibilities | Contributions are shown only to whole readers. | §3 (whole); 08A §7 (partial) |

## B. What was built

### Backend

| Piece | File |
|---|---|
| History, revisions, directory, options, comparison, responsibilities, lifecycle, insights | `backend/src/services/dpms/scorecard/performance.ts` (new) |
| Scorecard service: helpers shared and parameterized by permission; adds the 08B sections | `backend/src/services/dpms/scorecard/employeeScorecard.ts` |
| Controller and routes | `backend/src/controllers/dpmsScorecardViewController.ts`, `backend/src/routes/dpmsRoutes.ts` |
| Permissions | `perf.history.view`, `perf.compare` (new, live); role templates updated (see the matrix) |
| Synthetic fixture: eight departments, history, responsibilities, lifecycle, managers | `backend/src/scripts/dpms-scorecard-fixture.ts` |
| Tests | `backend/src/scripts/dpms-performance-check.ts`, `backend/scripts/dpms-performance-check.sh`, npm `check:dpms-performance` |

**Comparability rule** (`notComparable`). Two results are compared only if all of these hold:
- same kind of period;
- neither is live;
- both have a score (calculated or provisional);
- same template versions;
- same policies;
- same score range.

History also requires the two periods to be adjacent and both wholly visible. Provisional or split (prorated) results are compared with a **warning**.

**Thresholds:**
- A change under 0.5 points is "steady".
- Data is "stale" if a period-end result's data was captured before the period ended, or a live result's data is more than 3 days old.
- "Close to target" means 80–99%.

### Web

| Screen | Route |
|---|---|
| People performance: the directory (table on desktop, cards on phones; filters kept in the address; pick 2–6 to compare) | `/dpms/performance` |
| A manager's view of one scorecard: the 08A scorecard with 08B sections and revisions | `/dpms/performance/results/:resultId` |
| An employee's history and trends, for managers and HR | `/dpms/performance/employees/:employeeId` |
| Comparison | `/dpms/performance/compare?ids=…` |
| My history and trends | `/dpms/my-performance/history` |
| Scorecard sections added: automated indicators, responsibilities, how the period is split, calculation history, link to history | `components/dpms/scorecardBody.tsx` (shared by employee and manager routes) |
| Charts (recharts) | `components/dpms/historyView.tsx` |
| Sidebar | "People performance" (needs `perf.history.view`) |

**Charts:**
- **Score trend:** one series, violet, with a tooltip.
- **KPI trends:** target as a dashed grey line, actual in violet, with a legend, so colour is never the only cue.
- Every chart has a table with the same values.
- A missing period breaks the lines.

## C. API (all GET, under `/api/v1/dpms`)

| Route | Needs | Returns |
|---|---|---|
| `/me/history?periodType&mode&from&to` | `perf.employee.view` (SELF, via the identity link) | `{ employee, series[{ periodType, mode, points[], kpiTrends[] }], rules }`. Each point has the 08A summary fields plus `previous`, `gapBefore`, `comparable`, `notComparableBecause[]`, `change {points, percent, direction, warnings}` and `changes[]`. |
| `/performance/employees/:id/history` | `perf.history.view` in scope (or the caller's own) | Same shape. 403 without the permission; 404 if the employee was never in scope or doesn't exist. |
| `/me/scorecards/:id/revisions` | the caller's own result | `{ period, items[{ resultId\|null, runId, runSeq, kind, reason (null for self), causes, revision, current, superseded, failed, status, score, grade, calculatedAt, opened }], note }` |
| `/performance/results/:id/revisions` | `perf.history.view` in scope (or own) | Same shape. |
| `/performance/directory?periodType&periodFrom&periodTo&mode&search&company&department&designation&status&grade&coverageMin&coverageMax&page&pageSize` | `perf.employee.view` at a scope other than SELF (403 otherwise) | Paged `{ items[], total, page, pages, period, byStatus, byGrade, note }`. Each row has the 08A summary fields plus `employee`, `org` (names), and status `PARTIAL` for partial rows. |
| `/performance/options` | as for the directory | Companies and departments in scope, designations, calculated periods, grades, statuses, `canCompare`, `canSeeHistory`. |
| `/performance/compare?ids=a,b,…` | `perf.compare`; every result wholly in scope | `{ period, employees[], kpis[{ values[] }], warnings, note }`. **422** with `errors.reasons[]` when the results aren't comparable; 404 if any is out of scope. |
| `/me/scorecards/:id`, `/scorecards/results/:id` (08A) | as in 08A | Now also `responsibilities[]`, `lifecycle[]` and `insights {items[], note}`. |

## D. Database

There are no new collections, and the result fields are unchanged. 08B reads:
- stored results (`dpms_calc_results`): `segments[].org.{company, department, team, designation}`, `references.templateVersions` and `references.policies`;
- runs (`dpms_calc_runs`): completed runs only;
- `dpms_employees`, `dpms_designations`, `dpms_org_units`, `dpms_template_versions` and `dpms_kpi_versions`.

The only writes are access-denied audit entries.

**Indexes used:**
- The directory's period query uses `{tenant, entityType, periodFrom, periodTo, mode, entity, runSeq}`. At scale it examined 5,015 keys for 5,015 results.
- Per-person history uses `{tenant, entity, runSeq}`.

**Directory pipeline:**
1. Match by period, completed runs and scope.
2. Project small fields.
3. Take the latest valid result per person.
4. Work out whole visibility as `$expr` over the stored segments.
5. Filter.
6. `$facet` for the page, total and counts.

## E. Permission matrix

| Who (role, scope) | My Performance and own history | Directory | Others' scorecards | Others' history and revisions | Compare | Partial periods |
|---|---|---|---|---|---|---|
| Employee (SELF, with a verified link) | ✓ own only | ✗ 403 | ✗ 404 | ✗ 403 / 404 | ✗ 403 | — |
| Team manager (TEAM) | ✓ own, if linked | ✓ team | ✓ team, by each segment's days | ✓ (`perf.history.view`) | ✗ (no `perf.compare`) | partial rows, no totals |
| Department head (DEPARTMENT) | ✓ own, if linked | ✓ department | ✓ | ✓ | ✓ whole results only | partial rows, no totals |
| HR administrator (DEPARTMENT / COMPANY / GROUP) | ✓ own, if linked | ✓ scope | ✓ | ✓ | ✓ | as above |
| Company administrator (COMPANY) | ✓ own, if linked | ✓ company; other companies never | ✓ | ✓ | ✓ | as above |
| Group management (GROUP) | ✓ own, if linked | ✓ all | ✓ | ✓ | ✓ | — |
| Auditor (COMPANY / GROUP) | — | ✗ (no `perf.employee.view`) | ✗ | ✓ history and revisions | ✗ | as above |
| Root admin in root_only mode | own only if linked | ✓ all (bypass) | ✓ | ✓ | ✓ | — |

**Notes on access:**
- **Grants:** a grant's `historyAccess: FULL_HISTORY` (Task 03) extends the exact per-result check to a person's whole history. Directory summaries use the stricter database rule.
- **No changes anywhere:** nobody can change, approve or recalculate anything from these screens. Recalculation stays in Task 07 Calculations under its own permissions.
- **No approval:** nobody approves performance in Task 08; official approval is a later task.

## F. Demonstrations (synthetic: [screenshots/task08b/](screenshots/task08b/), [screenshots/task08a/](screenshots/task08a/))

| Department | Sample person | Shows |
|---|---|---|
| Sales | Alex | High performing; eligible for review (grade A, not approved); revisions; failed attempt |
| Sales | Jamie | New joiner (10 Nov); prorated targets |
| Customer Service | Jordan | Low performing |
| Marketing | Riley | Incomplete (missing data) |
| Marketing ← Sales | Taylor | Mid-period transfer; the Marketing head sees only the Marketing half |
| Media | Morgan | Provisional |
| IT | Casey | Blocked (no plan) |
| IT | Ivan | Designation change mid-month; high |
| HR | Omar | Declining, with a missing month (gap) |
| Finance | Nadia | Improving over four months; a quarterly result |
| Finance | Robin | Resigned 20 Nov |
| Mentors | Lena | Multiple responsibilities (70% + 30%); template and target change → not comparable |
| Operations (second company, Asia/Kolkata) | Quinn | Company isolation |

**Managers:** a Marketing head, a Finance head, a company HR administrator, a team manager, group management, and the second company's administrator.

**Screenshots (14 views, desktop 1440 × 900 and phone 390 × 844):**
- the directory, as group management and as the Marketing head;
- a comparison, and a refused comparison;
- improving history;
- history with a gap and a decline;
- multiple responsibilities;
- a non-comparable history;
- a joiner, and a designation change;
- the partial manager view;
- revisions and insights;
- another employee's history opened by URL.

`layout-overflow.json` confirms that no screen scrolls sideways at 390 px.

## G. Tests

**`check:dpms-performance` (70 checks):**
- history and trends, including the quarterly series and KPI trends;
- missing periods and non-comparable periods;
- multiple responsibilities (contributions add up);
- lifecycle (joiner, leaver, designation, transfer, and partial redaction);
- insights (evidence, no judgement words);
- revisions;
- the directory: pagination, search and every filter;
- managers' scopes and partial rows in the database;
- cross-company history;
- direct URLs and unknown ids;
- comparisons (comparable only, refusals, scope);
- nothing shown as official or approved;
- **5,000 synthetic employees:** totals, pages, filters, a department head's view, index use, response size and timings.

**Also run:**
- `check:dpms-employee-scorecard`: 55/55, so Task 08A still works on the extended fixture.
- `check:dpms-calc`: 122/122, including the engine-to-scorecard checks.

**Mobile layout:** the screenshot run measures page width against the viewport on every screen at 390 px. There is no overflow.

Evidence: [TASK-008B-TEST-EVIDENCE.txt](TASK-008B-TEST-EVIDENCE.txt).

## H. Performance (5,000 synthetic employees + 13 samples)

See [TASK-008B-PERFORMANCE-RESULTS.md](TASK-008B-PERFORMANCE-RESULTS.md).

## Regression

All 43 isolated suites were run: **41 pass, 3,605 of 3,608 checks**. Every DPMS suite passes, including 08A and 08B.

The only failures are the two known pre-DPMS commission suites (DEP-09), unchanged since Task 05:
- `commission-engine` 165/167
- `crm-commission` 41/42

In the full run, `dpms-performance` failed one check because it compared the *order* of keys in a count object, which MongoDB doesn't guarantee. That was a test flaw; the counts were right. The check now compares the counts regardless of order, and the suite was rerun: 70/70.

Details: [TASK-008B-REGRESSION-SUMMARY.txt](TASK-008B-REGRESSION-SUMMARY.txt).

## Limitations and open items

- **No real data.** Nothing real exists to show yet: no published templates or assignments (DEP-36), no worker running (DEP-37), and no snapshot evidence (DEP-06).
- **Comparability rule needs approval.** "Same template versions" is strict: any template revision makes periods non-comparable. Management may want a looser rule, such as same template code with a warning. Recorded as **DEP-41**.
- **Database rule versus per-result check.** The directory's in-database rule judges segments by the organization stored with the result. The exact per-result check uses HRMS assignments and FULL_HISTORY grants. Where they differ, the row is shown partial; that is conservative, and summaries follow the database rule.
- **YTD and custom periods** appear wherever runs exist for them. The engine supports them, but the fixture demonstrates monthly and quarterly only.
- **Photos** are still unavailable (DEP-40).
- **Not built:** department and company dashboards, report cards, approval, incentives and payroll, as the brief requires.

## Commit

`b3db5c8` on `main` (pushed): "DPMS Task 08B: performance history, management views and insights", 56 files. A follow-up commit adds the regression results and the order-independent count check.
