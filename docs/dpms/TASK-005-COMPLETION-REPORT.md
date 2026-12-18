# DPMS Task 05: completion report — KPI Definition and Formula Engine

**Status:** built and verified on isolated test data. **Submitted for review; Task 06 has not been started.**

- **Nothing published as policy.** No real department KPI policy was published.
- **Not built (out of scope):** no KPI assignment, scorecard, official assessment, incentive, payroll change or calculation schedule exists.
- **Nothing connected or changed.** No production system was connected and no other portal was modified.
- **Not deployed.** DPMS is not deployed.
- **Dependencies.** All dependencies stay open except DEP-23 (resolved in Task 04B, with evidence).

**Commit:** `a633f56` ("dpms task 005 completed"), on `main`.

**Review corrections (A1–A6):** completed after the conditional approval, in their own commit. See [TASK-005-REVIEW-RESPONSE.md](TASK-005-REVIEW-RESPONSE.md). Where this report and the corrections differ, the corrections win:
- §5.2 (zero counts) is replaced by A1.
- §5.4 (backdating) is replaced by A2.
- The "accepted gaps" rows (§1 item 7, §3) are replaced by A4.

---

## 1. Summary

| Part of the brief | Result |
|---|---|
| 2. KPI registry | Every listed field, versioned, with draft → in review → approved → published → retired. The code is permanent. Scope is group, company or department. Designations are checked against the HRMS master; cadres are refused (no master, DEP-04). Assignments and weights are left for Task 06. |
| 3. Visual formula builder | A structured expression tree (never code) with every listed operation: metric, + − × ÷, percentage, ratio, sum, average, weighted average, minimum, maximum, count, distinct count (business-keyed metrics only), conditionals with and/or/not, target achievement %, constants, nesting, other KPIs. Validated for references, structure, units and currency, aggregation compatibility, missing operands, division by zero, invalid operations, cycles, and size and step limits. Inputs come only from the Task 04 engine. |
| 4. Targets | Fixed, percentage, minimum and maximum thresholds, range, zero tolerance, period-based, formula, working-day-adjusted (provisional without a holiday calendar). Higher, lower and range directions. The resolver is ready for employee, team, department, company and template overrides (Task 06). |
| 5. Scoring | All nine methods (A–I); maximum, minimum, caps, authorized stretch, precision, inclusive and exclusive boundaries, rounding, explicit overachievement. Defaults follow the published Task 02 policy. No negative points, and no points above the maximum without an authorized stretch. Slabs are validated for gaps, overlaps, boundaries and impossible points. |
| 6. Simulator | Simulated values, or collected data at a snapshot (read-only). Shows the result, achievement, points, slab, policy, steps, and calculation and official eligibility. Boundary, missing, zero-denominator, stale, incomplete and small-sample cases. Clearly labelled; never saves anything. |
| 7. Data quality and eligibility | Collection readiness and coverage (Task 04) are kept apart from calculation eligibility and official eligibility. All 11 result states. Missing is never zero; a zero denominator is never zero. Accepted coverage gaps don't make a KPI official unless its definition allows it with a reason. Every block states its reason. |
| 8. Aggregation | Recompute from combined inputs (ratio of sums, the default), sum of results (sums and counts only), weighted average, latest, not aggregatable. Company CPL is combined spend ÷ combined leads (checked: 250, not the 200 average). Duplicate events are counted once. Reusable bulk input service. |
| 9. Versioning | Published versions are immutable (enforced in the model too). Changes are new versions. Each version stores its formula version, metric versions, policy, scoring, target, dates, creator, editors, reviewer, publisher, reason, approval reference and publication date. No overlapping versions; backdating needs a separate approval. Retired versions answer for their own dates. The evaluation contract cites the Task 04 snapshot. |
| 10. Permissions and audit | Nine Task 03 permissions (view, create, edit, test, review, publish, retire, history, audit), scoped by group, company or department. Nobody reviews or publishes what they wrote or edited. Root-only mode is unchanged. Every change, refusal, publication and retirement is audited. |
| 11. Screens | All 13 (§2) |
| 12. Demonstrations | 16 drafts as data: 5 fixture-only and 11 blocked with named missing metrics. They can never be published. |
| 13. Backend | Reusable services: registry, formula, decimal, units, targets, scoring, slabs, aggregation and inputs, eligibility, simulation, versioning, workflow, audit. No scheduled engine (Task 07). |
| 14. Testing | New `check:dpms-kpi`: 152 of 152. All 39 Root suites: 37 pass (2,894 checks); the 2 known pre-DPMS failures are unchanged (DEP-09). Both type-checks clean. |

## 2. Screenshots

These were taken from the local copy in grants mode, signed in as the local DPMS Super Admin. The data is local fixtures. The files are in `screenshots/task-05/`.

| # | Screen | What it shows |
|---|---|---|
| 1 | ![](screenshots/task-05/01-kpi-overview.jpg) | **KPI overview:** KPIs by status and category; the 16 demonstrations (11 blocked); the KPIs menu item active |
| 2 | ![](screenshots/task-05/02-kpi-library.jpg) | **KPI library:** each KPI's formula as text, scoring, levels and status (in force, draft, problems, demonstration) |
| 3 | ![](screenshots/task-05/03-create-wizard-basics.jpg) | **Create KPI wizard**, step 1: the 8 steps, with the live count of things to fix |
| 4 | ![](screenshots/task-05/04-metric-selector.jpg) | **Metric selector:** the registry with type, unit, combination rule, levels and source; metrics in the formula marked |
| 5 | ![](screenshots/task-05/05-formula-builder.jpg) | **Visual formula builder:** CPQL as nested blocks (ratio of two metric totals), quick starts, text preview, aggregation rule |
| 6 | ![](screenshots/task-05/06-target-configuration.jpg) | **Target configuration:** direction and target type |
| 7 | ![](screenshots/task-05/07-scoring-and-slabs.jpg) | **Scoring rules and slab editor:** graduated slabs with inclusive and exclusive boundaries, policy precision and rounding, cap |
| 8 | ![](screenshots/task-05/08-data-quality.jpg) | **Data quality requirements:** sample, completeness, age, missing behaviour, accepted gaps, evidence |
| 9 | ![](screenshots/task-05/09-kpi-simulator.jpg) | **KPI simulator:** CPL from simulated values = 244.3125, achievement 102.33% (lower is better), slab 5, 20 points; step by step; calculable but not official (simulated); evaluation contract |
| 10 | ![](screenshots/task-05/10-review-and-publication.jpg) | **Review and publication:** the CPL demonstration reviewed independently; "a demonstration is never published" |
| 11 | ![](screenshots/task-05/11-version-comparison.jpg) | **Version history and comparison:** V1 published (local test only, approval LOCAL-TEST-ONLY), V2 draft; only the target changed |
| 12 | ![](screenshots/task-05/12-kpi-audit-history.jpg) | **KPI audit history:** drafted, submitted, approved, published, new version |
| 13 | ![](screenshots/task-05/13-blocked-demonstration.jpg) | A **blocked demonstration** naming the metrics it lacks |
| 14 | ![](screenshots/task-05/14-sidebar-and-definition.jpg) | A published definition: what it measures, how it is calculated, and the metric versions and policy it was published against |

## 3. Test results

| Suite | Result |
|---|---|
| `check:dpms-kpi` (new) | **152 / 152** at `a633f56`; **204 / 204** after the review corrections (section 17 added, sections 8 and 10 updated) |
| Task 01 `check:dpms` · Task 02 `check:dpms-settings` · Task 03 `check:dpms-access` | 207 · 206 · 169, all pass |
| Task 04 `check:dpms-data` · `check:dpms-data04b` · `check:dpms-data-scale` | 212 · 114 · 20, all pass |
| **All Root suites** | 39 suites: **37 pass, 2,894 checks**. commission-engine 165/167 and crm-commission 41/42 fail exactly as on code from before DPMS (`5360008`; DEP-09). **No new regressions.** |
| Type-checks | backend and web: clean |

**What `check:dpms-kpi` covers**, by section of the brief:

| Area | Checks |
|---|---|
| Exact arithmetic | 0.1 + 0.2; exact × and −; 18-place division; HALF_UP, HALF_EVEN, FLOOR and CEIL, negatives included; division by zero refused |
| Every formula operator | metric, constant, + − × ÷, percent, ratio, sum, avg, min, max, weighted average, if with and/or/not, target, achievement (higher and lower), nesting, KPI reference; step explanations; text rendering |
| Missing versus zero | Missing inputs are MISSING; genuine zero is ZERO; zero denominators, 0 ÷ 0 and a zero target give NOT_APPLICABLE, never 0; a condition on missing data isn't decided as false; stale carries through |
| Validation and security | Unknown metric, operation or part; missing operand; money + count; money × money; currency mismatch; summed percentages; unlike percentages; ratio averaging; non-additive sums; distinct count without a business key; constant division by zero; circular and self references; depth and size limits; text, query operators and prototype objects are never formulas; step limit |
| Targets | All nine types; period precedence; provisional working days; formula target; override order (ready for Task 06); direction and range validation |
| Scoring | All nine methods; slab boundaries at exactly 50 and 90; pass/fail for higher, lower and zero tolerance; linear range; lower-is-better thresholds; conditional rules; manual verification and self-verification; checklist with mandatory items; composite; missing scores nothing; stretch cap with authorization; precision and rounding; minimum points |
| Slab validation | Gaps, overlaps, a boundary in two slabs or none, reversed slabs, uncovered values, impossible and negative points; stretch authorization; checklist totals; composite weights over published KPIs; range direction |
| Eligibility | Accepted gaps not official unless allowed with a reason; insufficient sample; incomplete; stale; awaiting verification; missing behaviour; reasons; simulated never official |
| Registry, permissions, concurrency | Drafts saved with problems; level readability; cadres refused; ratio SUM_OF_RESULTS refused; permanent codes; concurrent creation (one wins); concurrent edits (one wins); no-grant and wrong-scope creation refused; cross-company isolation both ways |
| Separation of duties | Invalid drafts can't be submitted; editors can't review; no review without the permission; changes requested; no publication before approval; authors can't publish; no publication without the permission; approval reference required; backdating needs a historical approval; self-review and self-publish refused even with every right |
| Versions | Published versions immutable through the service and the model; no deletes; new versions copy the last; no overlap; old versions close and answer for their own dates; comparison shows exactly the changed fields; retired versions stay for history |
| Over collected data | Employee CPLs 100 and 300; company CPL 250 = ratio of sums (not the 200 average); a duplicate lead from two sources counted once; group CPL 1,200; averages over rows; ratio metrics as summed parts; genuine zero versus missing; SUM_OF_RESULTS within a company |
| Snapshots | A simulation at a snapshot reproduces exactly after new data arrives; the latest differs; the contract names version, formula hash, sequence and policy; collected data needs data.view |
| Simulator | Results, achievement and capped points; labelled simulated and never official; missing, zero-denominator, stale and small-sample cases; explanation and policy; **nothing saved** (no KPI, assessment or audit entry) |
| Demonstrations | 16 created from data; blocked ones name the missing metric; a demonstration can never be published |
| Audit and API | Every step audited; refusals audited (self-review, self-publish, backdating); audit records can't be deleted; endpoint permissions |
| Performance | 20,000 observations and 203 employees (§4) |

## 4. Performance

With 20,000 synthetic observations and 203 employees:
- a group-level KPI (with Task 04's official rules and precedence) took **0.28 s**;
- every employee's KPI in bulk took **0.28 s**;
- collection took 4.7 s.

The Task 04B scale suite (100,000 observations) was rerun and passes. The main limit at larger volumes is Task 04's precedence aggregation, about 2.3 s per 100,000 rows of one metric.

Details: [TASK-005-PERFORMANCE-RESULTS.md](TASK-005-PERFORMANCE-RESULTS.md).

## 5. Design decisions worth reviewing

1. **Achievement formulas.** If a formula's root is ACHIEVEMENT(…), its result *is* the achievement for scoring. It is never measured against the target again.
2. **Count of zero events.** *Superseded by A1:* a period without records is ZERO only when authoritative, complete, reconciled source coverage of the whole period confirms it (the metric declares which sources can prove it). Otherwise it stays MISSING. A source that reports explicit zeros still gives genuine ZERO.
3. **Publication separation.** The reviewer may also be the publisher, but no author (creator, editor or submitter) may do either.
4. **Backdating.** *Superseded by A2:* a past start date needs group-wide publication rights and a verified historical-change approval record. One person records it and another, independent person verifies it. It is used once. A typed reference is refused.
5. **Demonstrations are hard-blocked from publication** by a flag on the version, not by convention.
6. **The local test KPI** ("Qualified lead % (local test only)") was published on the local scratch database only, to show versions and comparison. Its approval reference is LOCAL-TEST-ONLY. It is not a policy.

## 6. Deliverables

| Deliverable | File |
|---|---|
| TASK-005.md (backend summary, database schemas and indexes, API) | `docs/dpms/TASK-005.md` |
| Completion report | this file |
| Screenshots | `docs/dpms/screenshots/task-05/` |
| Formula engine documentation | `docs/dpms/KPI-FORMULA-ENGINE.md` |
| Scoring methods documentation | `docs/dpms/KPI-SCORING-METHODS.md` |
| KPI creation user guide | `docs/dpms/KPI-CREATION-USER-GUIDE.md` |
| Demonstration KPI definitions | `docs/dpms/KPI-DEMONSTRATIONS.md` |
| Test evidence | `docs/dpms/TASK-005-TEST-EVIDENCE.txt` |
| Regression results | `docs/dpms/TASK-005-REGRESSION-SUMMARY.txt` |
| Performance results | `docs/dpms/TASK-005-PERFORMANCE-RESULTS.md` |
| Dependency register | `docs/dpms/DEPENDENCY-REGISTER.md` (DEP-32 to DEP-35 added; notes on DEP-03, 04, 10, 11, 27) |
| Final commit details | the status block at the top (filled in when committed) |
