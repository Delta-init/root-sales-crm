# DPMS Task 07: completion report — Automated KPI Calculation Engine

**Status:** built and verified on isolated test data. **Submitted for review; Task 08 has not been started.**

- **Nothing official.** No result is official: every result is monitoring-only while DEP-06 is open, and no real policy, template or assignment is approved.
- **Not built (out of scope):** no scorecard, report card, approval workflow, incentive or payroll change. Nothing consumes the results.
- **Nothing running.** The worker and the scheduler are off unless switched on, and no environment switches them on. Every schedule is saved disabled.
- **Nothing connected or changed.** No production system was connected, and no other portal was modified.
- **Not deployed.** DPMS is not deployed.
- **Dependencies.** No dependency closes. DEP-37 and DEP-38 are added. DEP-33's closing condition is now met, and it is proposed for closure at this review. Progress on DEP-34, DEP-11, DEP-06, DEP-27, DEP-10, DEP-02 and DEP-05 is recorded in the register.

**Commits on `main`:**
- `167ee42`: the Task 06 review corrections (A1–A7), in their own commit, pushed first. See [TASK-006-REVIEW-RESPONSE.md](TASK-006-REVIEW-RESPONSE.md).
- Task 07 is the commit that contains this report (see §8).

**Documentation:**
- [TASK-007.md](TASK-007.md): implementation, architecture, schemas and indexes, API.
- [CALCULATION-METHODOLOGY.md](CALCULATION-METHODOLOGY.md): weighting, prorating and eligibility.

---

## 1. Summary

| Part of the brief | Result |
|---|---|
| Task 06 corrections | A1–A7 done, in commit `167ee42`, before any Task 07 work. Scorecard suite 206/206. |
| 1. Centralized engine | One engine, no department formula. Every number comes from the published KPI version, the resolved plan, the policy version and the data snapshot (TASK-007 §2). |
| 2. Periods | Daily, weekly, monthly, quarterly, half-yearly, annual, YTD and custom, cut in the policy's time zone, which each run pins. Effective-dated plans, KPI versions and policies apply per segment. Live monitoring is separate from period-end calculation and never official. |
| 3. Pipeline | Per entity: freeze the plan → org snapshot → data snapshot → KPI and policy versions → inputs → formulas → targets → data quality → points → weights and allocations → total and grade → explanation and lineage. |
| 4. Levels | Employee, department, company and group. Units are scored on their own plans and data, never as an average of their employees. Team results wait for permanent team IDs (DEP-02). |
| 5. Weighted scoring | Points ÷ the KPI's maximum, then × weight, once. Allocations between responsibilities; segments by days; the policy's range, caps, precision, rounding and grades; stretch clamped or refused as the policy says. Missing data is never zero, and weight is redistributed only under an approved policy (CALCULATION-METHODOLOGY §1). |
| 6. Prorating | Joiners, transfers, multiple responsibilities and mid-period changes become segments. Only additive targets are prorated, never ratios. Calendar days by default; working days are provisional (DEP-27). |
| 7. Result states | Pending, Calculating, Calculated, Provisional, Incomplete, Blocked, Failed and Superseded. Official eligibility is a separate decision with its reasons (CALCULATION-METHODOLOGY §3). |
| 8. Aggregation | Ratio of sums (Marketing's CPL is 4,500 ÷ 17, not an average of CPLs). Company and group events are counted once (34 and 52 deals). Double attribution between responsibilities is blocked. |
| 9. Runs | Manual, bulk, scheduled, historical and affected-only. Queue and worker; idempotency keys; one active run per scope; claim, lease, heartbeat and recovery; retry and cancel; atomic visibility; failure isolation. **The worker and schedules are off by default.** |
| 10. Reproducibility | Every result stores its references (frozen plan, organization snapshot, data sequence, known-at, KPI, template, policy, rule and override versions, prorating, time zone) and a hash. A stored result reproduces exactly after later changes. Results are immutable: recalculation makes new revisions and supersedes, never overwrites. |
| 11. Permissions | Seven permissions: view, run, cancel, recalculate, schedule, history and audit. Scope is enforced in the database, historically: a transferred person's result shows each side only its own days and references. Nobody calculates their own result. Everything is audited. |
| 12. UI | A Calculations section: overview, new run with readiness, queue, results explorer, missing and blocked, compare runs, schedules, audit, run detail, and result detail with the full explanation, reproduce and history (§2). |
| 13. Demonstrations | Synthetic fixtures in 8 departments (plus Legal, unassigned): calculated, provisional, incomplete and blocked results, a transfer, a joiner, multiple responsibilities, a genuine zero, approved redistribution (TASK-007 §13). |
| 14. Tests | New `check:dpms-calc`: 92 of 92 at 5,000 employees and 100,000 observations. All 41 Root suites: 37 pass (§3). Both type-checks are clean. |

## 2. Screenshots

These were taken from a local copy:
- backend and web on localhost;
- a scratch MongoDB seeded by the check suite with 300 synthetic people and 6,000 observations;
- every external setting blank.

All but the last were taken signed in as the local DPMS Super Admin; the last was taken as Sales's head. The files are in `screenshots/task-07/`.

The run in shots 5 to 7 was queued from the UI. A worker was then driven against the sandbox and "crashed" after two chunks. A second worker took the run over once its lease expired.

| Screen | File |
|---|---|
| Overview: queue, switches, blockers, latest runs | `01-overview.jpg` |
| Results explorer (current results, November 2026) | `02-results-explorer.jpg` |
| Missing and blocked, with reasons | `03-missing-and-blocked.jpg` |
| New run with the readiness check | `04-new-run-readiness.jpg` |
| Queue | `05-queue.jpg` |
| A run whose worker died, still calculating | `06-run-calculating-after-crash.jpg` |
| The same run, recovered and completed | `07-run-completed-after-recovery.jpg` |
| A transferred person's result, explained and reproduced | `08-result-explained-and-reproduced.jpg` |
| Result references and recalculation history | `09-result-references-and-history.jpg` |
| Compare runs | `10-compare-runs.jpg` |
| Schedules (saved disabled) | `11-schedules.jpg` |
| Calculation audit | `12-audit.jpg` |
| Sales's head sees only the Sales days of a transferred person | `13-head-of-sales-sees-own-segment-only.jpg` |

**Defects the screenshots found, all fixed and re-checked:**
1. **Division noise in stored values.** The engine stored values such as 82.00000000000000001 and contributions of 40.00000000000000002. Intermediate values are now held to 10 places (half-even), and a check guards it.
2. **Label clutter.** Prorated targets read "prorated from 0.500000" and coverage "100.0000%". They now read "× 0.5 of the period" and "100%".
3. **References leaked across scope.** For a transferred person, the other department's references (templates, KPI versions, frozen plan hash) were still shown to a reader who sees only one side. They are now cut to the visible days, and a check guards it.

Shots 1–13 were all retaken after these fixes.

**Found while documenting, also fixed:**
4. **Day decisions pinned to Dubai.** Three run decisions used Dubai's day whatever the policy's time zone: policy lookup, "has the period ended", and "is the recalculation historical". Each run now pins its period's time zone and uses it, and checks cover Kolkata and both New York daylight-saving days.
5. **Unvalidated schedule time zone.** A schedule's time zone wasn't validated, so a bad one would have made the scheduler throw. It is now refused.

## 3. Test results

**`check:dpms-calc` (new):** 92 of 92. It runs on a scratch mongod with `bun --no-env-file`, in grants mode, with the worker and scheduler off; the checks drive the worker directly. Evidence: [TASK-007-TEST-EVIDENCE.txt](TASK-007-TEST-EVIDENCE.txt). Its 12 sections:
1. Weighted scoring: normalize, weigh once, allocate.
2. Missing data, genuine zeros, mandatory KPIs, approved redistribution.
3. Segments, prorating (calendar and working days) and transfers.
4. Above employees: units' own KPIs, ratio of sums, each event once.
5. Rounding, caps, stretch, grades, intermediate precision and time zones.
6. Calculation success versus official eligibility (DEP-06, live, the official path on isolated data).
7. Runs: idempotency, the active-run lock, cancellation.
8. Crash recovery, atomic visibility under concurrent readers, failure isolation, retry.
9. Reproducibility after data, HRMS and KPI changes; affected entities; recalculation as new revisions; immutability.
10. Permissions, historical scope, redaction, self-exclusion, routes over HTTP, schedules off and idempotent, audit.
11. Demonstration fixtures by department.
12. Performance at 5,000 employees and 100,000 observations.

**Every Root suite:** 41 suites, 37 pass. 3,453 checks run, 3,447 passed, 3,067 in the passing suites. The failures:
- **commission-engine** (165/167) and **crm-commission** (41/42) fail as before, on code from before DPMS (DEP-09).
- **class-tv** fails 1 of 53: "an LMS from before it said where…". It is not related to this work:
  - it fails identically on the Task 06 commit `6192269`;
  - it touches no DPMS code;
  - it passed at 21:06 on 18 Dec and has failed in every run since 23:05 that evening, so it depends on the time.

  It is listed as a follow-up for its owners.
- **sales-tv** fails 2 of 124 (two cache checks, "asked for each earlier month once"). It fails identically on `167ee42`, which has no Task 07 code, and touches no DPMS code. Its cache-timing checks also vary with machine load (117/124 in one re-run under load). It is listed as a follow-up.

Every earlier DPMS suite passes with its earlier count (§3 of [TASK-007-REGRESSION-SUMMARY.txt](TASK-007-REGRESSION-SUMMARY.txt)).

**Type-checks:** backend `bunx tsc --noEmit -p .` and web `npx tsc --noEmit -p .` are both clean.

### What is verified

- **Behaviour:** every behaviour in §1 that a check names, on isolated data. This goes through the services, and through the HTTP routes with signed tokens (section 10).
- **Exact values:** the worked examples in CALCULATION-METHODOLOGY (88, 74, 86, 100, 4.4 …).
- **The worker under failure:** crash, takeover, resumption without duplicates, cancellation while running, a failing entity, and a run failing as a whole.
- **Atomic visibility:** concurrent readers polling while a run completes never saw a mix of runs.
- **Reproducibility:** a stored result reproduces exactly after a source correction, an HRMS change and a new KPI version.
- **Screens:** every screen in §2, by hand, on the local copy, including a worker crash and recovery driven from the UI.
- **Scale:** 5,000 employees and 100,000 observations in one run (§4).

### What is not verified

- **Real data.** Nothing ran against real HRMS data, real people or real sources: there is no production connection (DEP-08, DEP-18).
- **Real policy.** No real policy, KPI, template or assignment is approved (DEP-10, DEP-32, DEP-36).
- **The official path in practice.** It is proven only on isolated data with DEP-06 declared verified. Production never declares it.
- **A worker in any environment.** It is off everywhere (DEP-37). Two processes racing for one run are covered by the atomic claim and lease, but were exercised only within one process.
- **Team level.** No team result exists (DEP-02).
- **Grants mode in production.** DPMS still runs `root_only` in production (DEP-14).

## 4. Performance

See [TASK-007-PERFORMANCE-RESULTS.md](TASK-007-PERFORMANCE-RESULTS.md). One run calculated 5,000 synthetic employees from 100,000 observations, the 1 in 50 mid-month joiners prorated, in 15.8 s (3.17 ms per employee) with a peak RSS of 779 MB. A page of current results takes 87 ms, and reproducing one result 4,717 ms.

## 5. Design decisions worth reviewing

1. **Points are normalized by the KPI's own maximum**, not by the template's item points. The KPI's scoring decides what "full marks" is; the template's points are its display scale. Weight then applies once.
2. **Missing optional data makes the result INCOMPLETE by default.** It is redistributed only when the policy says so, is approved, and cites the approval. The other reading of "never silently redistribute" — scoring on the remaining weight with a warning — was rejected as still silent to anyone who reads only the score.
3. **A ratio's target is never prorated.** Whether a KPI is additive is derived from its formula (sums, counts and their additions and subtractions), not configured per KPI, so it can't drift from the formula.
4. **A period spanning two policies uses the end policy's range, rounding and grades**, and the result says so. Each segment still uses its own policy for missing-data rules.
5. **The current result is chosen when read**, not stored. It is the latest completed run per entity, period, level and mode. Results are never updated, so nothing can be half-superseded.
6. **Completed results are visible only through COMPLETED runs.** A crashed or cancelled run's partial results exist in the collection but are never read. They are kept, like everything else.
7. **The worker is in-process**, started from `index.ts` only when switched on. It is not a separate service: claiming by an atomic update and a lease makes several processes safe, and needs no new infrastructure.
8. **A run without a scope is "everything I may calculate"**, resolved in the database at creation and stored. Changes to grants after queuing don't widen a queued run.
9. **Monitoring-only is the default answer.** Official eligibility lists every reason that holds a result back. DEP-06 is one of them until it is verified in production, so no result can be official by accident.
10. **Units' own KPIs only.** A department's result is its own plan on its own data, never an average of its employees' scores, even where that would be easy.

## 6. Follow-ups (not done here)

1. **The sales-tv check fails 2 cache checks** on the Task 06 corrections commit too, and its timing checks are load-sensitive. This is outside DPMS; it belongs to that module's owners.
2. **The class-tv check depends on the time** (1 of 53 fails in every run since 23:05 on 18 Dec, also on the Task 06 commit). This is outside DPMS; it belongs to that module's owners.
3. **The Task 06 plan resolver still uses Dubai's day** for "today" and "has the period ended" (`scorecard/common.ts`, `scorecard/plans.ts`). Recorded as DEP-38, with the per-company period-day question.
4. **DEP-33 can be closed at this review** (its condition is met; see the register).

## 7. Restrictions observed

- Task 08 was not started.
- No scorecard, report card, approval workflow, incentive or payroll change was built.
- No production connection was used. Every check ran on a scratch mongod with `bun --no-env-file`.
- No other portal was changed, and the work stayed in `root-sales-crm`.
- No production schedule exists, and the worker and scheduler are off.
- Nothing was deployed, and no real policy was created.
- No dependency was closed.

## 8. Deliverables

| Deliverable | Where |
|---|---|
| TASK-007.md | [TASK-007.md](TASK-007.md) |
| Task 06 correction report | [TASK-006-REVIEW-RESPONSE.md](TASK-006-REVIEW-RESPONSE.md) (commit `167ee42`) |
| Completion report | this file |
| UI screenshots | `screenshots/task-07/` (13) |
| Architecture | [TASK-007.md §2](TASK-007.md) |
| Schemas and indexes | [TASK-007.md §10](TASK-007.md) |
| API documentation | [TASK-007.md §11](TASK-007.md) |
| Weighting, prorating and eligibility | [CALCULATION-METHODOLOGY.md](CALCULATION-METHODOLOGY.md) |
| Test evidence | [TASK-007-TEST-EVIDENCE.txt](TASK-007-TEST-EVIDENCE.txt) |
| Regression results | [TASK-007-REGRESSION-SUMMARY.txt](TASK-007-REGRESSION-SUMMARY.txt) |
| Performance results | [TASK-007-PERFORMANCE-RESULTS.md](TASK-007-PERFORMANCE-RESULTS.md) |
| Updated dependency register | [DEPENDENCY-REGISTER.md](DEPENDENCY-REGISTER.md) (DEP-37, DEP-38 and Task 07 progress notes) |
| Commit details | `167ee42` (Task 06 corrections); Task 07 in the commit containing this report, on `main` |
