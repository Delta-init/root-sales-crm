# DPMS Task 08 — Employee Scorecards, History and Management Views (consolidated)

Task 08 was delivered in two parts:

| Part | Brief | Completion report | Commit |
|---|---|---|---|
| **08A**: employee scorecard and self-service, with the Task 07 corrections | [TASK-008A.md](TASK-008A.md) | [TASK-008A-COMPLETION-REPORT.md](TASK-008A-COMPLETION-REPORT.md), [TASK-007-CORRECTION-REPORT.md](TASK-007-CORRECTION-REPORT.md) | `2063466`, `c5bed3e` |
| **08B**: history, responsibilities, lifecycle, manager and HR views, comparison, insights | [TASK-008B.md](TASK-008B.md) | [TASK-008B-COMPLETION-REPORT.md](TASK-008B-COMPLETION-REPORT.md) (consolidated report for Task 08) | `b3db5c8` (+ follow-up docs commit) |

## What Task 08 delivers, end to end

1. **One scorecard, two audiences.** An employee's scorecard and a manager's view of it are the same screen and read the same stored result; the server decides what each reader sees. The scorecard has:
   - a header (person, organization, period, status);
   - score and grade, with the grade shown only when eligible for review and marked not approved;
   - counts, coverage and freshness;
   - a KPI breakdown with an expandable explanation;
   - missing-data and blocked reasons;
   - responsibilities;
   - how the period is split (segments, lifecycle events, prorating);
   - automated indicators;
   - calculation history;
   - the exact stored result, run, revision and versions.
2. **My Performance.** The employee's own scorecards and their history and trends, through a verified Root-to-HRMS identity link. Read-only.
3. **People performance.** For managers and HR: a directory with search, filters and pagination, scoped in the database. Each person opens to their scorecard, history and revisions, and comparable results can be compared side by side. There are no rankings.
4. **Never official.** Nothing in Task 08 is an approved assessment:
   - **Grades:** shown only for results eligible for review, marked "not yet approved".
   - **Scores:** monitoring and provisional results show a score with no grade; incomplete and blocked results show no score.
   - **Partial readers:** see no full-period figures anywhere.
5. **Never recalculated on open.** Every screen reads stored Task 07 results. Newer revisions are announced, never switched to.

## Documents

| Document | |
|---|---|
| User guide (employees and managers) | [EMPLOYEE-SCORECARD-USER-GUIDE.md](EMPLOYEE-SCORECARD-USER-GUIDE.md) |
| Backend summary, API, database, permission matrix | [TASK-008A-COMPLETION-REPORT.md](TASK-008A-COMPLETION-REPORT.md) (08A), [TASK-008B-COMPLETION-REPORT.md](TASK-008B-COMPLETION-REPORT.md) (08B) |
| Test evidence | [TASK-008A-TEST-EVIDENCE.txt](TASK-008A-TEST-EVIDENCE.txt), [TASK-008B-TEST-EVIDENCE.txt](TASK-008B-TEST-EVIDENCE.txt) |
| Regression | [TASK-008A-REGRESSION-SUMMARY.txt](TASK-008A-REGRESSION-SUMMARY.txt), [TASK-008B-REGRESSION-SUMMARY.txt](TASK-008B-REGRESSION-SUMMARY.txt) |
| Performance | [TASK-008B-PERFORMANCE-RESULTS.md](TASK-008B-PERFORMANCE-RESULTS.md) |
| Screenshots | [screenshots/task08a/](screenshots/task08a/), [screenshots/task08b/](screenshots/task08b/) |
| Dependencies | [DEPENDENCY-REGISTER.md](DEPENDENCY-REGISTER.md) (DEP-33 closed; DEP-39, DEP-40, DEP-41 added) |

## Not in Task 08

The following are left out by the brief:

- Department and company scorecard dashboards.
- Printable progress report cards, official assessment approval, incentives and payroll.
- Real employee results.
- Production workers and schedules.
- Production connections, changes to other portals, and deployment.
- Task 09.
