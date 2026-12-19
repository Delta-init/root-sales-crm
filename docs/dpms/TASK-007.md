# DPMS Task 07: Automated KPI Calculation Engine (implementation documentation)

The engine calculates KPI results for a period. It is centralized: it contains **no department formula**. Every number comes from four sources:

- a published KPI version (Task 05): its formula, target, scoring and aggregation;
- a resolved plan (Task 06): template, weights, targets, allocations and segments;
- a policy version (Task 02): score range, precision, rounding, grades and missing-data rules;
- the Task 04 data snapshot, read at a pinned commit sequence.

It is built and verified on isolated test data only. The worker and the scheduler are **off** in every environment unless switched on (§5). Nothing is deployed. Every result is **monitoring-only** while DEP-06 is open (§7).

Related documents:
- [CALCULATION-METHODOLOGY.md](CALCULATION-METHODOLOGY.md): weighting, prorating and eligibility, with worked examples.
- [TASK-007-COMPLETION-REPORT.md](TASK-007-COMPLETION-REPORT.md): what was delivered and verified.

## 1. Where the code is

| Part | File |
|---|---|
| Models: runs, results, frozen plans, schedules | `backend/src/models/dpms/calcModels.ts` |
| Engine: one entity's calculation, normalization, weighting, prorating, grading, hash | `backend/src/services/dpms/calc/engine.ts` |
| Runs and results for the API: create, cancel, retry, list, read, history, compare, readiness, affected entities, recalculate, schedules, audit, reproduce | `backend/src/services/dpms/calc/runs.ts` |
| Worker and scheduler: claim, lease, heartbeat, chunks, recovery, completion | `backend/src/services/dpms/calc/worker.ts` |
| HTTP handlers | `backend/src/controllers/dpmsCalcController.ts` |
| Routes | `backend/src/routes/dpmsRoutes.ts` (`/calculations/*`) |
| Permissions and starting roles | `backend/src/services/dpms/authz/permissions.ts`, `authz/admin.ts` |
| Start-up switch (off by default) | `backend/src/index.ts` |
| KPI evaluation hooks used by the engine (`preread`, `policy`, `scoreValue`) | `backend/src/services/dpms/kpi/service.ts` |
| Check suite | `backend/scripts/dpms-calc-check.sh`, `backend/src/scripts/dpms-calc-check.ts` |
| Screens | `web/app/dpms/calculations/page.tsx`, `calculations/runs/[id]/page.tsx`, `calculations/results/[id]/page.tsx`, `web/components/dpms/calcApi.ts`, sidebar entry in `web/components/dpms/DpmsShell.tsx` |

**Reused from Task 06:** `scorecard/orgSnapshot.ts`. It provides the frozen organization snapshot and the read-only `checkOrganization`, which the readiness check calls. It was committed with the Task 06 corrections (A1–A7).

## 2. Architecture

```
 New run (UI or API) ──► createRun ──► dpms_calc_runs (QUEUED)
   │  checks calc.run / calc.recalculate over every entity, in the database
   │  pins: data sequence, "known at", engine version, prorating, time zone
   │  idempotency key; one active run per level + period + mode + scope
   ▼
 Worker (DPMS_CALC_WORKER=on, off by default)
   claim: QUEUED, or RUNNING with an expired lease ── one atomic findOneAndUpdate
   first claim: freeze and validate the organization snapshot (Task 06 A1)
   for each chunk of entities (DPMS_CALC_CHUNK, default 250):
     stop if cancelled or the lease was taken over
     calculate the chunk ──► insert results (unique per run + entity)
     heartbeat: progress, lease extended (DPMS_CALC_LEASE_MS, default 5 min)
   finish: one update to COMPLETED ──► the results become visible together
 Scheduler (DPMS_CALC_SCHEDULER=on, off by default)
   enabled schedules due now ──► createRun with key schedule|period|day
```

### The pipeline for one entity (`calculatePlan`)

1. **Plan.** Resolve the entity's plan (Task 06 `resolveEmployee` / `resolveUnit`) against the run's **organization snapshot** and **"known at"** instant. Freeze it once per plan hash in `dpms_calc_plans`. Where an official Task 06 frozen plan with the same hash exists, cite it.
2. **Segments.** The plan's segments come from organization history: joiners, transfers, multiple responsibilities. A segment that is excluded or outside the period is not assessed. A blocked or conflicting segment blocks the result. A segment below the template's minimum days is not scored.
3. **Policy.** For each segment, the policy version in force on its first day, in the period's time zone.
4. **Inputs.** Each KPI's inputs are read in bulk: one aggregation per window and KPI version, grouped by employee, at the run's **data sequence**, and shared by every entity of the run. An employee with no rows for a reference is read alone. That separate read is what can prove a genuine zero (Task 05 A1).
5. **Formula and target.** The KPI version's formula is evaluated (Task 05 `evaluateDefinition`). The target is the plan's final target. Additive KPIs are prorated by the segment's share; ratios never are.
6. **Data quality.** The KPI's own calculation eligibility decides what happens to it: scored, scored with doubt (provisional, stale, awaiting verification, insufficient sample), missing, not applicable, or blocked.
7. **Points.** Points come from the KPI's own scoring method, capped and with stretch as the KPI allows.
8. **Weights and allocations.** Points are normalized by the KPI's maximum, then weighted once. Missing weight is handled by the policy. Plans are combined by their allocation, and segments by their share of the days.
9. **Total and grade.** The 0–100 total is mapped onto the policy's score range, then capped, rounded and graded.
10. **States.** The result's state (§4) and, separately, its official eligibility (§7).
11. **Explanation and lineage.** Each KPI's inputs, steps and explanation; the reasons and limitations; the references (§8); and a SHA-256 hash of everything that decides the result.

### Levels

| Level | What is calculated |
|---|---|
| Employee | The employee's plan, on their own data. |
| Team | Units are resolved by Task 06. Derived teams can't be planned (DEP-02), so no team result exists today. |
| Department, company, group | **The unit's own plan and KPIs, on the unit's own data.** They are never an average of employee scores. Each KPI follows its own aggregation method (below). |

**Aggregation methods for unit KPIs:**
- **RECOMPUTE** (the default): the formula is evaluated over the unit's events. This gives a ratio of sums. Marketing's CPL is total spend ÷ total leads (4,500 ÷ 17), not the average of people's CPLs.
- **Explicit methods** (sum, average and so on): applied to the members' KPI values, and the result says so.
- **NOT_AGGREGATABLE and LATEST:** reported as not applicable above employee level, with a limitation recorded.

**No duplicate attribution:**
- Company and group KPIs read the events once at that level, so each deal counts once: 34 for the company, 52 for the group.
- Within one person, Task 06 blocks two responsibilities that measure the same metric unless the sharing is approved (A4).

### Periods and time zones

Period types are daily, weekly, monthly, quarterly, half-yearly, annual, YTD and custom (Task 02 `periodAt`). Days are cut in the **policy's time zone**, using its financial-year start and week start.

**Each run pins its time zone** (`options.timeZone`), and its results cite it. Four decisions are made in that zone:
- which policy applies on a day;
- whether a period has ended;
- whether a recalculation is historical;
- which organization records fall in the period.

The Task 06 resolver still uses Dubai's day in two places. This is noted as a follow-up in the completion report.

### Live and period-end

| Mode | Behaviour |
|---|---|
| **LIVE** | Monitors a period in progress. It reads up to today, and is never official. |
| **PERIOD_END** | Calculates a period. Its results can become officially eligible only once the period has ended (§7). |

The two modes are kept apart: the current result per entity is chosen per mode, so a live run never supersedes a period-end result.

## 3. Weighted scoring

This section is in [CALCULATION-METHODOLOGY.md §1](CALCULATION-METHODOLOGY.md#1-weighting). In short:

- points ÷ the KPI's maximum gives the normalized value;
- normalized × weight gives the contribution;
- the plan score is Σ contributions × 100 ÷ the weight that counts;
- plans are combined by allocation, and segments by days;
- the policy maps, caps, rounds and grades the result;
- intermediate values are kept to 10 decimal places;
- **a weight is never applied twice**, and **missing weight is never silently redistributed**.

## 4. Result states

| State | Meaning |
|---|---|
| **Pending** | The entity's run is queued. This is a run state, shown per entity in the queue. |
| **Calculating** | The entity's run is running. |
| **Calculated** | Every scorable segment and plan was scored on valid data (or on genuine zeros). |
| **Provisional** | Scored, but on something not yet final, for example a provisional plan (Task 06), or scored with doubt. |
| **Incomplete** | Not scored: mandatory data is missing, or optional data is missing under a policy that waits for it. |
| **Blocked** | Not scored: the plan is blocked, unassigned or in conflict; the organization snapshot was rejected; or nothing was assessable. |
| **Failed** | The entity's calculation threw an error. It is recorded, and the rest of the run is unaffected. |
| **Superseded** | A later completed run calculated the same entity, period, level and mode. Computed when read; the result is kept. |

Provisional covers several cases:
- a provisional plan (Task 06);
- KPIs scored on provisional, stale, unverified or small-sample data;
- working-day prorating without a holiday calendar (DEP-27).

**Precedence:** Blocked, then Incomplete, then Provisional, then Calculated. Official eligibility is decided separately (§7).

## 5. Runs and the worker

| Feature | How |
|---|---|
| Kinds | Manual (one or more entities), bulk (a company or department, or everything one may calculate), scheduled, historical (a period that has ended), affected-only (§8). |
| Idempotency | Optional `idempotencyKey`, unique per tenant. The same key with the same request returns the same run; with a different request it is refused (409). |
| Concurrency | `activeLock`, a hash of level, mode, period and scope. It is unique while the run is QUEUED or RUNNING, and cleared when the run finishes. A second identical run is refused (409) and names the active one. |
| Claiming | One atomic `findOneAndUpdate` takes a QUEUED run that isn't being cancelled, or a RUNNING run whose lease has expired. Two workers never hold one run. |
| Heartbeat | After every chunk: progress counts, `heartbeatAt`, and the lease extended. A worker that loses its lease stops. |
| Recovery | A dead worker leaves its lease to expire. The next claim resumes the run: entities that already have a result are skipped (unique run + entity), and `attempts` goes up. |
| Retry | A run that fails as a whole is re-queued until `maxAttempts` (3), then marked FAILED with its error. `POST …/retry` re-queues it by hand. |
| Cancel | A queued run is cancelled at once. A running one stops at its next chunk. A cancelled run's results never show. |
| Atomic visibility | Results are read only from COMPLETED runs. A run becomes COMPLETED in one update by the worker that holds the lease. Concurrent readers see the previous run or the new one, never a mix (checked). |
| Failure isolation | An entity that throws becomes a FAILED result. The run carries on and completes. |
| Switches | `DPMS_CALC_WORKER=on` and `DPMS_CALC_SCHEDULER=on`. **Both are off unless set, and no environment sets them.** `DPMS_CALC_CHUNK` and `DPMS_CALC_LEASE_MS` fall back to their defaults when blank or invalid. |
| Schedules | Daily, weekly or monthly at a local hour in a time zone, for a period type, mode, level and scope. **A schedule is saved disabled**, whatever was asked. Enabling one needs `calc.schedule` across the group, and is audited (`calc_schedule.enabled`). Its time zone must be a real IANA zone. Even when enabled, nothing runs while the scheduler is off. Each scheduled run's idempotency key is schedule, period and day, so a repeated tick never queues twice. |

## 6. Prorating

See [CALCULATION-METHODOLOGY.md §2](CALCULATION-METHODOLOGY.md#2-prorating). Only additive KPIs (counts and sums) have their targets prorated; ratios, averages, percentages and latest values never do. Segments combine by calendar days by default. Working days are optional, and **provisional** while DEP-27 is open.

## 7. Official eligibility

See [CALCULATION-METHODOLOGY.md §3](CALCULATION-METHODOLOGY.md#3-official-eligibility). A result is officially eligible only if **every** condition holds. Today DEP-06 alone keeps every result monitoring-only; the suite proves the official path on isolated data by declaring `DPMS_DEP06_VERIFIED=yes`, which no deployment sets.

## 8. Reproducibility and recalculation

**Pinned on the run when it is created:** the data sequence (`dataSeq`), "known at", the engine version, the prorating basis and the time zone. **Pinned on its first claim:** a frozen, validated organization snapshot (`orgSnapshotId`). A run queued now and processed later calculates what was asked for at queuing time.

**Stored with each result (`references`):**
- frozen plan hash;
- official plan snapshot (if one matches);
- organization snapshot, data sequence and "known at";
- KPI versions, template versions, policies, assignment rules and overrides;
- prorating basis and time zone.

The result's `hash` covers everything that decides it, except the run's own id and sequence and the duration. Equal inputs give equal hashes.

**Reproduce** (`POST /results/:id/reproduce`) recalculates one result in memory, from exactly what it pinned, and compares hashes. **Nothing is written.** The suite shows a result still reproduces after a source correction, an HRMS change and a new KPI version.

**Recalculation never overwrites.** Results are immutable at the database level: update and delete hooks refuse with 409, and runs are never deleted. A recalculation is a new run, and its results are new revisions. The current result is the latest completed run's; older ones are kept and shown as superseded.

**Affected entities** (`GET /runs/:id/affected`) lists what changed since a completed run, per entity:
- **PLAN:** the plan resolved now has a different hash from the frozen one (organization, template, assignment, override, KPI or policy version);
- **DATA:** rows were committed or corrected after the run's data sequence.

`POST /runs/:id/recalculate` recalculates only those entities, or all of them (`all: true`). A recalculation of an ended period is HISTORICAL. **Compare runs** shows two completed runs side by side per entity: same, changed, or only in one.

## 9. Permissions

Seven new permissions (Task 03 engine, scoped grants):

| Permission | Scopes | Grants |
|---|---|---|
| `calc.view` | self, employee, department, company, group | Runs, results, schedules and overview in scope. |
| `calc.run` | department, company, group | Start runs, never for one's own result. |
| `calc.cancel` | department, company, group | Cancel runs. |
| `calc.recalculate` | department, company, group | Historical and affected-entity recalculation. |
| `calc.schedule` | group | Configure schedules. |
| `calc.history` | department, company, group | Recalculation history and run comparison. |
| `calc.audit` | company, group | The calculation audit. |

**Starting roles (updated only where unedited):**

| Role | Calculation permissions |
|---|---|
| Group Management | view, history, audit |
| Company Administrator | view, run, cancel, recalculate, history, audit |
| KPI Administrator | view, run, history |
| HR Administrator | view |
| Department HOD | view, history |
| Auditor | view, history, audit |

The DPMS Super Admin holds every permission, so all seven; it is the only starting role with `calc.schedule`.

**Rules enforced:**
- **Entity checks in the database.** Creating a run checks the permission over every entity it would calculate, in the database. A run without a scope reaches only what the requester may calculate.
- **Nobody calculates their own result.** A run started by someone leaves their own result out (`excludedSelf`), and a run for only one's own result is refused (403).
- **Historical scope.** Runs and results carry the companies and departments their entities belonged to in the period (`scopeCompanies`, `scopeDepartments`). Reads filter on these in the database. A transferred person's result is visible to both sides, and **each side sees only its own days**: the other segments are replaced by "Outside your scope", and so are their references (templates, KPI versions, rules, policies). The frozen plan hash and overrides are withheld.
- **Acting on a run.** Cancel, retry and recalculate are open to whoever started the run (while they still hold the permission) or to someone covering everything the run covers. Anyone else gets 404.
- **Audit.** Every step is audited: queued, started, completed, cancel requested, cancelled, resumed, requeued, failed, retried, reproduced, schedule created and enabled, and organization snapshot validated. So are refusals.

## 10. Database schemas and indexes

### `dpms_calc_runs`

| Fields | Purpose |
|---|---|
| `tenant`, `runId` (CR-000123-ABCD), `runSeq` | Identity and creation order; `runSeq` decides which result is current. |
| `kind`, `mode`, `level`, `periodType`, `periodFrom`, `periodTo`, `periodKey` | What is calculated. |
| `scope {company, department, entities}`, `entities`, `excludedSelf` | What was asked, what it resolved to, and the requester left out. |
| `scopeCompanies`, `scopeDepartments` | Who may see the run (historical). |
| `options {prorateBasis, timeZone}` | Pinned options. |
| `status`, `activeLock`, `idempotencyKey`, `requestHash` | Lifecycle, concurrency and idempotency. |
| `dataSeq`, `knownAt`, `orgSnapshotId`, `engineVersion` | Reproducibility pins. |
| `progress {total, done, skipped, failed, byState, skippedByReason}` | Progress. |
| `lease {owner, until}`, `heartbeatAt`, `attempts`, `maxAttempts` | Worker coordination. |
| `cancelRequested`, `cancelledByEmail`, `cancelReason`, `error` | Cancellation and failure. |
| `recalcOf`, `causes[]`, `scheduleId` | Recalculation and scheduling lineage. |
| `requestedByEmail`, `requestedById`, `reason`, `queuedAt`, `startedAt`, `finishedAt`, `completedAt`, `durationMs` | Who, why and when. |

**Indexes:**

| Index | Why |
|---|---|
| `{tenant, runId}` unique | Identity. |
| `{tenant, runSeq}` unique | Creation order. |
| `{tenant, activeLock}` unique, partial (string) | One active run per level, mode, period and scope. |
| `{tenant, idempotencyKey}` unique, partial (string) | Idempotency. |
| `{tenant, status, queuedAt}` | Claiming. |
| `{tenant, periodFrom, periodTo, level, mode, status, runSeq:-1}` | Completed runs of a period. |
| `{tenant, scopeCompanies, createdAt:-1}`, `{tenant, scopeDepartments, createdAt:-1}` | Scoped lists. Two indexes, because MongoDB can't index two arrays in one. |

**Hooks:** deletes and replaces are refused.

### `dpms_calc_results`

Fields: `runId`, `runSeq`, `mode`, `entityType`, `entity`, `entityLabel`, `employeeCode`, `company`, `department`, `scopeCompanies`, `scopeDepartments`, the period fields, `state`, `official {eligible, reasons}`, `score`, `segments[]`, `reasons[]`, `limitations[]`, `references`, `engineVersion`, `hash`, `durationMs`, `createdAt`.
- **`score`:** `unrounded`, `rounded`, `grade`, `gradeLabel`, `minScore`, `maxScore`, `precision`, `rounding`, `gradeOn`, `clamped`, `coverage`.
- **Each segment:** dates, days, eligible days, share, plan state, organization, policy key, and its plans.
- **Each plan:** template, rule, role, allocation, items, score, weight with data, weight total, whether it was redistributed, state, and reasons.
- **Each item:**
  - identity: KPI and its version;
  - plan settings: weight, maximum points, target (value, state, source, proration factor, reasons);
  - evaluation: inputs, result, points, unrounded points, achievement, capped;
  - scoring: normalized, contribution, state, included (SCORED, MISSING, NOT_APPLICABLE or BLOCKED);
  - outcome: official eligibility, explanation and steps.

**Indexes:**

| Index | Why |
|---|---|
| `{tenant, runId, entity}` unique | One result per run and entity: a resumed run never writes twice. |
| `{tenant, runId, state, entityLabel}` | A run's results, by state. |
| `{tenant, entityType, periodFrom, periodTo, mode, entity, runSeq:-1}` | The current result per entity. |
| `{tenant, entity, runSeq:-1}` | An entity's history. |
| `{tenant, scopeCompanies, runSeq:-1}`, `{tenant, scopeDepartments, runSeq:-1}` | Scoped reads. |

**Hooks:** every update, delete and replace is refused, and a save is allowed only for a new document.

### `dpms_calc_plans`

`hash`, `subject`, `periodFrom`, `periodTo`, `plan` (the resolved plan as calculated) and `createdAt`. Written once per hash with `$setOnInsert`. Indexes: `{tenant, hash}` unique and `{tenant, subject, periodFrom}`. Immutable.

### `dpms_calc_schedules`

`scheduleId`, `name`, `enabled` (false when created), `frequency` (DAILY, WEEKLY or MONTHLY), `atHour`, `timeZone`, `periodType`, `mode`, `level`, `scope`, `lastRunAt`, `lastRunId`, `lastPeriodKey`, `createdByEmail`, `updatedByEmail` and `revision`. Indexes: `{tenant, scheduleId}` unique and `{tenant, enabled}`.

## 11. API

All routes are under `/api/v1/dpms`. Each needs DPMS access plus the permission shown; every service checks it again against the run's or result's own scope. Responses use the standard `{ success, message, data }` envelope.

| Method and path | Permission | What it does |
|---|---|---|
| `GET /calculations/options` | calc.view | Levels, modes, kinds, period types, prorating bases and frequencies, plus the companies and departments the reader covers. |
| `GET /calculations/overview` | calc.view | Queue counts, recent runs, whether the worker and scheduler are on, the engine version, and global blockers. |
| `POST /calculations/readiness` | calc.run | What a run would meet before it is queued (organization, policy, staged assignments, data rows, plans, blockers). **Nothing is written.** |
| `GET /calculations/runs` | calc.view | Runs in scope; `status`, `kind` and paging. |
| `POST /calculations/runs` | calc.view, then calc.run or calc.recalculate inside | Queue a run. Body fields are below. Returns 201 `{ run, replayed }`. |
| `GET /calculations/runs/:id` | calc.view | One run, with its pins and progress. |
| `POST /calculations/runs/:id/cancel` | calc.cancel | `{ reason }`. |
| `POST /calculations/runs/:id/retry` | calc.run | `{ reason }`. A failed run goes back to the queue and resumes. |
| `GET /calculations/runs/:id/affected` | calc.recalculate | Entities whose plan or data changed since the run, with causes. |
| `POST /calculations/runs/:id/recalculate` | calc.recalculate | `{ all?, reason, idempotencyKey? }`. A new run: AFFECTED, or HISTORICAL for `all` on an ended period. |
| `GET /calculations/results` | calc.view | A completed run's results (`runId`), or the current results for a period (`periodFrom`, `periodTo`, `level`, `mode`). Filters: `company`, `department`, `state`, `official` (1/0), `search`, paging. Returns state counts and the officially eligible count. |
| `GET /calculations/results/:id` | calc.view | One result with its explanation, scope-redacted, plus `superseded` and the run. |
| `POST /calculations/results/:id/reproduce` | calc.view | Recalculate in memory and compare hashes. Nothing is written; the call is audited. |
| `GET /calculations/entities/:id/history` | calc.history | Every revision for a period, newest first: current or superseded, with the run's reason. |
| `GET /calculations/compare?a=&b=` | calc.history | Two completed runs per entity: SAME, CHANGED, ONLY_A or ONLY_B. |
| `GET /calculations/schedules` | calc.view | Schedules. |
| `POST /calculations/schedules` | calc.schedule (group) | Create; always saved disabled. |
| `PUT /calculations/schedules/:id` | calc.schedule (group) | Update, enable or disable; `revision` guards against a stale edit (409). |
| `GET /calculations/audit` | calc.audit | The calculation audit; `runId` filter. |

**Body of `POST /calculations/runs`:**

| Field | Values |
|---|---|
| `level` | EMPLOYEE, TEAM, DEPARTMENT, COMPANY or GROUP |
| `mode` | LIVE or PERIOD_END |
| `kind` | MANUAL, BULK or HISTORICAL |
| `periodType`, `date` | The period of that type containing the day |
| `from`, `to` | For a custom period |
| `company`, `department`, `entities[]` | The scope |
| `prorateBasis` | CALENDAR_DAYS or WORKING_DAYS |
| `reason` | Required |
| `idempotencyKey` | Optional |

**Status codes:**

| Code | Meaning |
|---|---|
| 422 | Invalid input, or nothing to calculate |
| 403 | Missing permission, or an entity out of scope |
| 404 | Not found, or out of scope |
| 409 | Active-run lock, idempotency mismatch, or an immutable record |

## 12. Screens

A **Calculations** entry in the DPMS sidebar (needs `calc.view`) opens three screens.

**The main page has eight tabs:**

| Tab | What it shows |
|---|---|
| Overview | Queue counts, the worker and scheduler switches, global blockers, latest runs. |
| New run | Configuration, plus a live readiness check. |
| Queue | Refreshes every 3 s; cancel and retry. |
| Results | The results explorer: filters and a state bar. |
| Missing and blocked | The incomplete and blocked results, with the reason for each. |
| Compare runs | Two completed runs side by side, per entity. |
| Schedules | Schedules, saved disabled. |
| Audit | The calculation audit. |

**The run page** shows:
- progress, attempts and data sequence;
- what the run pinned;
- **Changed since this run**, with *Recalculate affected* and *Recalculate all*;
- the run's results and its audit trail.

**The result page** shows:
- score, grade, range, weight with data and official status;
- why the result is not officially eligible;
- the reasons;
- each segment with each plan's KPI table: value, target and proration, achievement, points, ÷ max, × weight, = contribution and included. Click a row for its explanation;
- reproducibility references and a **Reproduce** button;
- recalculation history.

## 13. Demonstration fixtures

The check suite seeds synthetic, labelled data: emails `@e2e-test.com`, and names like "Person s1". Only the suite uses them, and nothing is seeded outside a scratch database.

**Organization:**
- two companies (Academy and Bangalore Operations);
- departments Sales, Marketing, Media, IT, HR, Finance, Mentors, CS and Legal;
- synthetic templates and KPIs for each department, each published with a "CHECK-…" approval reference.

**The cases they cover:**

| Case | Example |
|---|---|
| Plain calculation | s1 = 88 |
| Multiple responsibilities | s2 = 74 |
| Double counting blocked | dup |
| No plan | u1, in Legal |
| Genuine zero | cs1 |
| Missing mandatory KPI | cs2 |
| Missing optional KPI under a waiting policy | cs4 |
| Approved redistribution | b1 = 100 |
| Mid-month transfer | mover = 86 |
| Mid-month joiner | j1 = 88 |
| Unit KPIs | ratio of sums for Marketing; company 34 and group 52 deals |

At 200 people, the current November results by department are:

| Department | Results |
|---|---|
| Sales | 3 provisional, 1 blocked |
| CS | 2 calculated, 2 incomplete |
| Marketing | 2 calculated, 1 provisional |
| Media | 1 calculated, 1 incomplete |
| IT, HR, Finance, Mentors | 1 calculated each |
| Bangalore Operations | 2 calculated |
| Legal | 1 blocked |

Sales is provisional because K_CALLS V2 is in force while TPL_SALES V1 was approved against V1: its plan stays provisional until the template is published again.

## 14. What this task does not do

- **Not official.** No result is official: DEP-06 keeps every result monitoring-only. Real policies, templates and assignments aren't approved (DEP-10, DEP-32, DEP-36).
- **Out of scope.** No scorecard, report card, approval workflow, incentive or payroll change. Results are not handed to any of these.
- **Off and isolated.** The worker and scheduler run nowhere. There is no production connection, and no other portal was changed.
- **Team level.** Team results wait for permanent team IDs (DEP-02).
- **Working days.** Working-day prorating counts weekends only, so it is provisional (DEP-27).
