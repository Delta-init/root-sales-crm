# DPMS Task 08B — Performance History, Management Views and Advanced Features

The brief arrived on 19 Dec 2026, after Task 08A was conditionally approved (implementation commit `2063466`). This file restates the scope that was built. What was delivered is in [TASK-008B-COMPLETION-REPORT.md](TASK-008B-COMPLETION-REPORT.md), and the whole of Task 08 is consolidated in [TASK-008.md](TASK-008.md).

## A. Task 08A review clarifications

1. Confirm that the sanitized explanations let employees understand their scores without exposing restricted source data.
2. Verify how employees find and open newer calculation revisions, while scorecards they have already opened stay unchanged.
3. Extend the partial-period protections to every Task 08B feature: directories, filters, summaries, trends, comparisons and revision history.

Dependencies that are still unresolved stay open.

## B. Implementation

1. **Performance history.** Covers daily, weekly, monthly, quarterly, half-yearly, annual, year-to-date and custom periods, wherever results exist. Shows:
   - historical scores and grades;
   - performance in the previous period;
   - improvement or decline;
   - score trends and KPI trends;
   - target against actual;
   - changes in targets, weights and KPI definitions.

   Comparable and non-comparable periods are kept apart. A missing result is never counted as zero, and no improvement percentage is shown across non-comparable periods without an explicit warning.
2. **Multiple responsibilities.** One section per responsibility, showing its name, allocation, KPIs, score and contribution. Everything comes from the exact stored results and the allocation rules.
3. **Employee lifecycle.** Handles joiners, mid-period transfers, designation changes, target changes, template changes, multiple responsibilities, and resignation or termination where HRMS history exists. Each scorecard shows its period segments, the targets that applied and how they were prorated. The organization and plan references are the original ones, never the employee's current department.
4. **Manager and HR views.** A directory of employee performance, limited to the reader's scope, with search, pagination and filters (company, department, designation, period, grade, status, coverage). Only the employees and historical segments that Task 03 allows are visible. Comparison is allowed only where results are comparable. There are no rankings or leaderboards.
5. **Performance insights.** Deterministic, evidence-based indicators: KPIs met or below target, improving, declining, missing or stale data, and incomplete assessments. They contain no invented feedback and draw no inferences about attitude, effort or conduct. They are kept separate from future manager comments and official reviews.
6. **Performance.** Uses stored results, indexed queries, and server-side pagination and filtering. Nothing loads every result into the browser. Tested at 5,000 synthetic employees, with retrieval times reported.

## C. Common requirements

- **Screens:** directory, history and trends, responsibility breakdown, period segments, comparison and calculation revision history. They are integrated with the 08A scorecard, keep exact result IDs and revisions, and work on desktop and mobile in plain language.
- **Permissions:** Task 03 permissions and verified identity links, with self, manager, HR, history and comparison access kept separate and scope enforced in the database. A manager who can see only one segment never sees the full-period score, grade or unauthorized contributions, in any summary, chart or comparison.
- **Demonstrations:** all eight departments (Sales, Marketing, Media, IT, HR, Finance, Mentors, Customer Service), with high-performing, low-performing, improving, incomplete, provisional and blocked examples. Also an employee with several responsibilities, a mid-period transfer, self access and manager-scoped access. No real data.
- **Testing:** all earlier suites, plus new tests for history and comparisons, multiple responsibilities, transfers, manager access, pagination, isolation and mobile layout. Nothing unauthorized, incomplete or provisional is presented as official, and Task 08A keeps working.

## Out of scope

The following are not part of this task:

- Task 09.
- Department or company dashboards.
- Printable report cards, official approval, incentives and payroll.
- Publishing real results.
- Production workers or schedules.
- Production connections, changes to other portals, and deployment.
