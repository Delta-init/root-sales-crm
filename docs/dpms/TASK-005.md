# DPMS Task 05: KPI Definition and Formula Engine (implementation documentation)

Task 05 gives management one place to create, configure, test, version and publish KPI definitions for any department, present or future, without code and without changing any department portal. A KPI is **data** (a versioned definition) evaluated by one generic engine. No department's KPI is written in application logic.

It **does not**:
- assign KPIs to people or distribute scorecard weights (Task 06);
- create scorecards or official assessments;
- touch incentives or payroll;
- schedule production calculations (Task 07);
- publish any real department KPI policy;
- connect to production systems or modify other portals.

Related documents:
- [TASK-005-COMPLETION-REPORT.md](TASK-005-COMPLETION-REPORT.md)
- [KPI-FORMULA-ENGINE.md](KPI-FORMULA-ENGINE.md)
- [KPI-SCORING-METHODS.md](KPI-SCORING-METHODS.md)
- [KPI-CREATION-USER-GUIDE.md](KPI-CREATION-USER-GUIDE.md)
- [KPI-DEMONSTRATIONS.md](KPI-DEMONSTRATIONS.md)
- [TASK-005-PERFORMANCE-RESULTS.md](TASK-005-PERFORMANCE-RESULTS.md)
- [DEPENDENCY-REGISTER.md](DEPENDENCY-REGISTER.md)
- [TASK-005-REVIEW-RESPONSE.md](TASK-005-REVIEW-RESPONSE.md): the review corrections A1–A6

## 1. Backend (`services/dpms/kpi/`)

| File | Responsibility |
|---|---|
| `decimal.ts` | Exact decimal arithmetic. BigInt coefficient and scale; exact `+ − ×`; division to 18 places rounded once; HALF_UP, HALF_EVEN, FLOOR and CEIL rounding. Decimals in and out are the canonical strings of Task 04. |
| `formula.ts` | The expression model (a JSON tree); validation (structure, metrics, units and currency, aggregation compatibility, constant division by zero, cycles, limits); safe evaluation with a step-by-step explanation; result states; achievement percentage |
| `targets.ts` | Nine target types; validation; the resolver, with an override provider (Task 06) and a fixed order (employee → team → department → company → template → default). Several overrides at one layer are BLOCKED; an invalid one is INVALID (A5). |
| `scoring.ts` | Nine scoring methods; slab validation (gaps, overlaps, boundaries, impossible points); caps, minimums, stretch with authorization; precision and rounding defaulting to the published Task 02 policy |
| `eligibility.ts` | Calculation eligibility versus official assessment eligibility, with requirements and reasons. Accepted gaps need the KPI's authorization **and** a verified eligibility approval per batch (A4). |
| `zero.ts` | A1: when a period without records is a genuine ZERO (authoritative, complete, reconciled coverage of the whole period), else MISSING |
| `inputs.ts` | Metric inputs from the Task 04 data engine only. One database aggregation per metric per level and period at a snapshot sequence, applying Task 04's official rules (visible, official quality, coverage not incomplete, one row per business event). It also reports what was excluded, staged or accepted-with-gaps. Results can be grouped by entity (bulk). |
| `service.ts` | Registry, definition validation, drafts and versions, review and publication with separation of duties, comparison, audit, simulation (simulated values or snapshot), evaluation at a level by aggregation rule, and demonstration seeding |
| `demonstrations.ts` | The 16 demonstration definitions, as data |

The routes are in `controllers/dpmsKpiController.ts`, mounted at `/api/v1/dpms/kpis`. The model is `models/dpms/kpiModels.ts`.

## 2. Database

### `dpms_kpi_versions`
One document per version.

**Identity and status:**
- `code` (permanent), `version`, `versionId` (`CODE-Vn`);
- `status`: draft, in_review, approved, published or retired;
- `open` (draft, in review or approved), `live`;
- `effectiveFrom` / `effectiveTo`.

**Definition** (frozen on publication):
- name, description, objective, category, owner;
- `ownerScopeType` and `ownerScope` (group, company or department);
- `responsibleUnits`, `levels`, `designations`, `cadres`;
- `unit`, `measurementFrequency`, `assessmentFrequency`;
- `formula` (the expression tree), `formulaText`, `direction`, `target`, `scoring`;
- `aggregation {method, weightMetric}`, `requirements`;
- `demonstration {is, department, support, note}`.

**Recorded on publication:**
- `metricRefs[] {metric, agg, metricVersionId}`;
- `dependencies[] {kind METRIC|KPI, code, versionId, via formula|target|composite}`: every dependency pinned to the version in force on `effectiveFrom` (A3);
- `historicalApprovalId`: the verified approval a backdated publication used (A2);
- `formulaVersion` (SHA-256 of the formula);
- `policyVersionId` (the Task 02 policy key in force on `effectiveFrom`).

**Workflow:**
- `createdByEmail`, `editors[]`;
- `submittedByEmail` / `At`;
- `reviewedByEmail` / `At` / `reviewNote`;
- `publishedByEmail` / `At`, `changeReason`, `approvalRef`;
- `retiredByEmail` / `At` / `retireReason`;
- `revision` (optimistic concurrency);
- `problems[]` (the last validation).

**Indexes:**
- unique `{tenant, code, version}`;
- `one_open_version_per_kpi`: unique `{tenant, code}` where open;
- `one_live_version_per_kpi`: unique `{tenant, code}` where live;
- `{tenant, status, category}`;
- `{tenant, ownerScope}`.

**Immutability:**
- Delete, replace, `updateMany` and `findOneAndUpdate` are refused by the model.
- `updateOne` that touches a definition field is refused unless its own filter limits it to open versions.
- `save` refuses definition changes on a closed version.
- Only a never-published open version can be discarded, through the service.

### `dpms_change_approvals` (review A2, A4)
One document per approval record.

**Fields:**
- `approvalId` (CA-…);
- `kind`: HISTORICAL_CHANGE or GAP_ELIGIBILITY;
- `subjectType` (kpi, template, plan_assignment, plan_override, batch_metric), `subjectCode`, `subjectVersionId`;
- `batch` and `metric`, for gap eligibility;
- `earliestDay`, `decisionRef`, `description`, `company`;
- `status`: RECORDED, VERIFIED, REJECTED, USED or REVOKED;
- who recorded, verified, used or revoked it, and when.

**Indexes:**
- unique `{tenant, approvalId}`;
- `{tenant, kind, subjectType, subjectCode, status}`;
- `{tenant, kind, batch, metric, status}`.

**Immutability:** deletes, replacements and bulk updates are refused. Only the status and its closing fields can change.

### Other changes
- **`dpms_metric_versions`:** gains `zeroCoverageSources` (A1), the sources whose complete coverage can prove a zero. It also gains `businessKeyed`. The metric contract says its records carry a business key, so distinct events can be counted.
- **Permissions** (Task 03 catalogue), all live: `kpi.view`, `kpi.create`, `kpi.edit`, `kpi.test`, `kpi.review`, `kpi.publish`, `kpi.retire`, `kpi.history`, `kpi.audit`.
- **Starting roles**, granted to unedited roles by `dpms:migrate`:

  | Role | KPI permissions added |
  |---|---|
  | Group Management | view, test, review, publish, retire, history, audit |
  | KPI Administrator | view, create, edit, test, history |
  | Department HOD | view, test, history |
  | Auditor | view, history, audit |
  | DPMS Super Admin | all |
- **Audit:** every action is written to `dpms_audit` with `entityType: "kpi"`. Refusals are written as `security.denied` with `kpi.self_review`, `kpi.self_publish`, `kpi.backdate` or the missing permission.
- **HRMS attendance adapter:** now also emits `LATE_MINUTES` where HRMS states it, for the HR demonstration. It is never derived.

## 3. API

Every route needs the permission shown. The service checks it again against the KPI's own scope: a group KPI needs a group grant, a company KPI a grant over that company, and a department KPI a grant over that department or above it.

| Method and path | Permission | What it does |
|---|---|---|
| `GET /kpis/options` | kpi.view | Levels, frequencies, operators, target types, directions, scoring methods, states, and the published metric registry (read-only) |
| `GET /kpis` | kpi.view | Library: one entry per code with its live and open versions, cut to the reader's scope |
| `POST /kpis` | kpi.create | Create a draft (version 1). The code is permanent and unique. The draft is saved with its problems. |
| `POST /kpis/validate` | kpi.view | Check a definition without saving it |
| `POST /kpis/simulate` | kpi.test | `{kpiId}` or `{definition}`, with `sim: {mode: SIMULATED, values, target?, manual?, checked?, components?}` or `{mode: SNAPSHOT, level, entityId, period, asOfSeq}`. SNAPSHOT also needs data.view. Nothing is saved. |
| `POST /kpis/demonstrations` | kpi.create | Create the missing demonstration drafts |
| `GET /kpis/compare?a=&b=` | kpi.history | Field-by-field differences between two versions of a KPI |
| `POST /kpis/code/:code/versions` | kpi.create | Start a new version from the latest (refused while one is open) |
| `GET /kpis/:id` | kpi.view | A version, its history (with kpi.history) and its current problems |
| `PUT /kpis/:id` | kpi.edit | Edit a draft, with `expectedRevision` |
| `DELETE /kpis/:id` | kpi.edit | Discard a never-published open version |
| `POST /kpis/:id/submit` | kpi.edit | Draft → in review (only with no problems) |
| `POST /kpis/:id/review` | kpi.review | `{decision: approve or changes, note ≥ 10 characters}`. Not by anyone who drafted, edited or submitted it. |
| `POST /kpis/:id/publish` | kpi.publish | `{effectiveFrom, reason, approvalRef, historicalApprovalId?}`. Approved versions only; not by an author; never a demonstration; no overlap; every dependency must have a version in force that day (pinned). A past start needs group rights and a verified, unused historical-change approval for this version, verified by somebody other than the publisher and the authors. |
| `POST /kpis/:id/retire` | kpi.retire | Retire the version in force (reason). It stays for its own dates. |
| `GET /kpis/:id/audit` | kpi.audit | The audit trail of every version of the KPI |
| `GET /approvals` | approval.view | Change approvals, filtered in the database by the companies the reader covers |
| `POST /approvals` | approval.record | Record a HISTORICAL_CHANGE `{subjectType, subjectCode, subjectVersionId?, earliestDay, decisionRef, description}` or a GAP_ELIGIBILITY `{batch, metric, decisionRef, description}` approval |
| `POST /approvals/:id/verify` | approval.verify | `{decision: verify or reject, note}`. Never by the recorder (nor, for a gap, the person who accepted it). |
| `POST /approvals/:id/revoke` | approval.verify | Revoke a recorded or verified approval (reason) |

**For later tasks (server-side):**
- `kpiAt(code, at)`: the version in force at an instant; retired versions still answer for their own dates.
- `evaluateAtLevel(acc, version, {level, entityId, from, to, asOfSeq})`: the KPI over collected data by its aggregation rule.
- `readInputs(...)`: bulk inputs per entity.

## 4. Evaluation contract (for reproducible results)

Every evaluation returns a `contract`:
- the KPI version id;
- the formula version hash;
- the Task 04 snapshot sequence (`asOfSeq`);
- the policy key;
- the period, level and entity;
- since the review: the pinned `dependencies` and the metric versions actually read (`metricVersionsRead`).

Re-evaluating the same KPI version at the same `asOfSeq` returns the same result, whatever data arrives later. This is checked by the suite.

Task 06 and Task 07 must store this contract with every official result (DEP-11).

## 5. Screens (web, `/dpms/kpis`)

The **KPIs** sidebar item is active. The screens cover every item the brief listed:

| Asked for | Where |
|---|---|
| 1. KPI overview | KPIs → KPI overview |
| 2. KPI library | KPIs → KPI library |
| 3. Create KPI wizard | Create a KPI (8 steps; also used to edit drafts) |
| 4. Metric selector | Wizard step 2 (the registry, with types, units, combination rules, levels, sources) and the picker in the formula blocks |
| 5. Visual formula builder | Wizard step 3: blocks, quick starts, live text preview |
| 6. Target configuration | Wizard step 4 |
| 7. Scoring rule configuration | Wizard step 5 |
| 8. Scoring slab editor | Wizard step 5 (slab method) |
| 9. Data quality requirements | Wizard step 6 |
| 10. KPI simulator | Wizard step 7, and a KPI's Simulator tab |
| 11. Review and publication | A KPI's "Review and publication" tab |
| 12. Version comparison and history | A KPI's Versions tab |
| 13. KPI audit history | A KPI's "Audit history" tab |

## 6. Checks

`npm run check:dpms-kpi` runs `scripts/dpms-kpi-check.sh`, 204 checks (152 at delivery; section 17 for the review corrections) on a scratch database with a stand-in source. See [TASK-005-COMPLETION-REPORT.md](TASK-005-COMPLETION-REPORT.md) §3.
