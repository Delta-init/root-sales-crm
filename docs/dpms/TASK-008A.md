# DPMS Task 08A — Employee Scorecard and Self-Service

Brief received on 19 Dec 2026. This file restates the brief's scope as built against. The detail of what was delivered is in [TASK-008A-COMPLETION-REPORT.md](TASK-008A-COMPLETION-REPORT.md).

## Part A — Task 07 corrections (Task 07 conditionally approved; DEP-33 approved for closure)

1. DEP-38: each company's own time zone for period boundaries, plan resolution and period-end decisions, with explicit group reporting rules.
2. Unscored eligible segments must not silently inflate the overall result. Show excluded days, coverage and eligibility reasons.
3. A failed recalculation must not replace a previous valid result. Distinguish the latest attempt, the latest completed result and the latest eligible result.
4. Authorize a queued run again before it executes. Test revoked and expired grants.
5. Official eligibility needs persisted, validated organization-snapshot evidence. An environment variable alone doesn't count.
6. Test worker concurrency and crash recovery with separate processes.
7. Document and test grading across several policy versions, subject to management approval.
8. Give the exact Task 07 commit and updated test evidence.

Production verification dependencies stay open.

## Part B — Task 08A

- **Employee scorecard.** Shows identity and organization, the period, score and maximum, grade and description, KPI counts, coverage, calculation status, official eligibility, calculation date and data freshness. A provisional or incomplete score is never shown as an official grade.
- **KPI breakdown.** For each KPI: definition and method; target, actual and achievement; weight and points; contribution, status and quality; an expandable explanation; and missing-data and eligibility reasons. No credentials, restricted customer data or unauthorized source records.
- **Self-service.** "My Performance" is active in the DPMS sidebar. It requires a verified Root-to-HRMS identity link and shows the employee's own scorecards only, read-only, with clear empty states.
- **Result versions.** Every scorecard references an exact stored result id and revision. Monitoring, provisional, incomplete and eligible results are told apart. Nothing switches to a newer version silently, and nothing recalculates on open.
- **Screens.** An overview, the individual scorecard, the KPI breakdown, the calculation explanation and a missing-data/blocked view, on desktop and mobile, in the DPMS design system.
- **Security.** Task 03 permissions and identity links, with scope enforced in the database. A reader authorized for one historical segment sees no full-period figures.
- **Demonstrations.** Synthetic scorecards only: high, low, incomplete, provisional and blocked, plus self-access.
- **Testing.** All earlier DPMS and Root suites, plus new tests.
- **Deliverables.** The listed documents, screenshots and evidence.

## Out of scope

The following are not part of this task:

- Task 08B and Task 09.
- Advanced history, management views, comparisons, multiple-responsibility views and historical-segment interfaces.
- Department and company dashboards.
- Printable report cards, official approval, incentives and payroll.
- Publishing real results.
- Enabling production workers or schedules.
- Connecting production systems, changing other portals, or deploying.
