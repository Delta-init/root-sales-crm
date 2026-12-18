# DPMS Task 06: Scorecard Templates and KPI Assignment Engine (implementation documentation)

Task 06 lets management build scorecard templates from published KPIs, assign them to people and organizational units with explicit rules, and change targets or weights through approved, expiring overrides. For any person and period, DPMS can say exactly which KPI plan applies, from which records, and whether that plan is usable.

A template is **data**, a versioned definition. One generic engine resolves it. No department's template is written in application logic.

It **does not**:
- score, rank or grade anyone, or produce a scorecard or report card (Task 07);
- touch incentives or payroll;
- assign real employees, or publish any real department's template;
- connect to production, change another portal, or deploy anything.

Related documents:
- [SCORECARD-PRECEDENCE.md](SCORECARD-PRECEDENCE.md): how a plan is resolved.
- [SCORECARD-TEMPLATE-GUIDE.md](SCORECARD-TEMPLATE-GUIDE.md): how to create, review, publish and assign a template.
- [TASK-006-COMPLETION-REPORT.md](TASK-006-COMPLETION-REPORT.md): what was delivered and what is verified.

---

## 1. Where the code is

| Part | Files |
|---|---|
| Models (4 collections, immutability guards, indexes) | `backend/src/models/dpms/scorecardModels.ts` |
| Template registry, validation, workflow, versions, comparison | `backend/src/services/dpms/scorecard/templates.ts` |
| Plan resolution (precedence, conflicts, lifecycle, overrides, reproducibility) | `backend/src/services/dpms/scorecard/resolve.ts` |
| Assignment engine (manual, rule-based, bulk preview and commit, approval, ending) | `backend/src/services/dpms/scorecard/assignments.ts` |
| Overrides (request, approve, revoke, layering, validation) | `backend/src/services/dpms/scorecard/overrides.ts` |
| Plans, coverage, frozen plans, reproduction, history | `backend/src/services/dpms/scorecard/plans.ts` |
| Scope helpers (organization at a date, database scope filters, exact weights) | `backend/src/services/dpms/scorecard/common.ts` |
| Demonstration templates (data, never publishable) | `backend/src/services/dpms/scorecard/demonstrations.ts` |
| HTTP endpoints | `backend/src/controllers/dpmsScorecardController.ts`, `backend/src/routes/dpmsRoutes.ts` |
| Permissions and role grants | `backend/src/services/dpms/authz/permissions.ts` |
| Suite | `backend/scripts/dpms-scorecard-check.sh`, `backend/src/scripts/dpms-scorecard-check.ts` (`bun run check:dpms-scorecard`) |
| Screens | `web/app/dpms/scorecards/` (overview with tabs, `new`, `templates/[id]`, `plans/[id]`); `web/components/dpms/scorecardApi.ts`, `scorecardBuilder.tsx` |

---

## 2. Template registry

A template version holds the following:

| Group | Fields |
|---|---|
| Identity | permanent `code` (A–Z, 0–9, `_`; never reused, never changed), `name`, `description`, `version`, `versionId` (`CODE-V<n>`) |
| Owner and scope | `ownerScopeType` (GROUP, COMPANY, DEPARTMENT) and `ownerScope` (the HRMS unit) |
| Level | `level`: EMPLOYEE, TEAM, DEPARTMENT, COMPANY or GROUP |
| Who it is for | `departments` (HRMS unit IDs, optional), `designations` (designation master codes, optional), `cadres` (always refused until a cadre master exists, DEP-04) |
| Frequency and dates | `frequency` (MONTHLY, QUARTERLY, HALF_YEARLY, ANNUAL), `effectiveFrom`, `effectiveTo` (set at publication and retirement) |
| Policy | `policyKey` and `policyCitation`, pinned at publication: the Task 02 policy versions the weights were checked against (`DEFAULTS` when none is published) |
| Composition | `categories` (`key`, `name`, `order`, `weight`) and `items` (`kpi`, `category`, `order`, `weight`, `maxPoints`, `mandatory`, `target`, `note`), plus `totalPoints` |
| Target overrides | `items[].target`: the template's own target for that KPI, or null to keep the KPI's published target |
| Scoring references | `kpiPins`: the exact KPI version of every item, pinned at publication; the KPI's scoring method stays the KPI's own |
| Data and eligibility | `requirements`: `minWeightWithDataPercent`, `mandatoryNeedData`, `allowProvisionalHistory`; `readiness` (pinned at publication) and `readinessAck` |
| Period rules | `periodRules`: `minDaysInPeriod`, `prorate` (NONE, BY_DAYS), `midPeriodChange` (SPLIT, BLOCK) |
| Review and approval | `review`: `approvalsRequired` (1 or 2), `assignmentApproval` (every assignment needs a second person) |
| Workflow | `status` (draft, in_review, approved, published, retired), `reviews`, `submittedByEmail`, `publishedByEmail`, `approvalRef`, `changeReason`, `historicalApprovalId`, `retiredByEmail`, `retireReason`, `revision` |
| Lineage | `clonedFrom` (`code`, `versionId`), `createdByEmail`, `editors` |
| Demonstration | `demonstration` (`is`, `department`, `note`, `dependencies`) |

### Validation

Every save, and every keystroke in the builder (`POST /scorecards/templates/validate`), returns two lists:
- **Problems** block submission and publication.
- **Warnings** are shown but don't block.

A draft always saves, with its problems shown.

The checks:
- **Exact weights.** Weights are decimal strings with up to 4 places, never floats.
  - Category weights add up to the policy's total, within its tolerance.
  - Each category's KPI weights add up to the category's weight.
  - Every KPI is in a category that exists.
  - No category is empty.
  - Maximum points are above 0.
- **KPIs.**
  - Each KPI is published and in force on the template's first day.
  - Each is assessed at the template's level.
  - None is a demonstration KPI.
  - None appears twice.
- **Targets.** A template target is checked with the Task 05 target validator. The message names the KPI.
- **Designations** come from the HRMS designation master. **Cadres** are refused (DEP-04).
- **Departments** must be HRMS units. Templates are never built in per department.
- **Missing data never redistributes weight.** A KPI without data keeps its weight in the plan, and Task 07 decides what that means. The checks warn when a KPI's metric has no complete collection from an active source.

Publication re-runs every check strictly, on the template's own first day.

### Workflow and immutability

- **draft → in_review → approved → published → retired.**
- **Reviews.** Approval needs 1 or 2 reviewers (`review.approvalsRequired`). None may be the author or anyone who edited the template.
- **Publication** needs someone who is neither the author nor an editor, plus a management approval reference.
  - A start date in the past needs a verified historical-change approval (Task 05, `DpmsChangeApproval`).
  - If some KPI's data isn't ready, the publisher must acknowledge it in writing.
- **A published version never changes**, through the API or the database. Model hooks refuse every update except the closing fields (retirement and the end date).
- **A change is a new version** (clone without a code) or a new template (clone with a new code). Versions of one template never overlap: publishing V2 from a day ends V1 the day before. Only one open draft per template and one live version per template are allowed, both enforced by unique partial indexes.
- **Retiring** a version ends it from a day. Older plans keep citing it.
- **Comparison** (`GET /scorecards/templates/compare?a=&b=`) lists every changed definition field, each KPI item's changes, and the pinned KPI versions.

---

## 3. Assignment engine

An assignment rule is: *this published template applies to this target from this day, until this day (optional)*.

| Target | What `target` is |
|---|---|
| EMPLOYEE | the HRMS employee |
| TEAM | a permanent HRMS team ID only. Derived teams are refused (DEP-02), so today every team target is refused. |
| DESIGNATION | a designation master record, optionally limited to one company |
| DEPARTMENT | an HRMS department (it reaches its sub-departments unless a deeper rule wins) |
| COMPANY | an HRMS company |
| GROUP | everyone |
| CADRE | always refused (DEP-04) |

How rules work:
- **Manual, rule-based and bulk** are one engine. A manual assignment is one target. A rule-based assignment targets a unit or designation. A bulk assignment is many targets of one type at once.
- **Bulk is previewed first.** The preview resolves every affected person's plan before and after the change (up to 10,000 targets; the first 1,000 people listed, with the rest counted). It shows:
  - who is affected;
  - the resulting state and templates;
  - refused targets, conflicts and exclusions;
  - who stays unassigned.

  It returns a token. The commit re-runs the preview and is refused (409) if anything changed since. It is all-or-nothing: any refused target or clash refuses the whole batch. If another person assigns one of the same targets at the same moment, the batch is rolled back.
- **Clashes are refused at write time.** A second open rule with overlapping dates is refused, so it never becomes active, when it has the same:
  - target type and target (and the same company, for a designation);
  - role;
  - template level;
  - template, for an additional responsibility.

  A PRIMARY and an ADDITIONAL rule don't clash, and neither do an employee-level and a department-level plan.
- **Additional responsibilities** are ADDITIONAL rules with an `allocationPercent`; the primary plan keeps the rest.
  - They are a person's own plan: assigned to an employee, from an employee-level template.
  - They always need a second person's approval.
  - A KPI that appears in two of one person's plans is double counting, and the plan is BLOCKED.
- **Approval.** A rule needs a second person's approval when the template says so (`review.assignmentApproval`) or when it is an additional responsibility. The approver can't be the person who requested it, and must hold `assignment.approve` over its scope.
- **Records are never edited or deleted.**
  - Ending a rule writes revision R2 and closes R1, recording when it stopped applying.
  - Rejecting or cancelling closes the record.
  - Backdating needs a verified historical-change approval.

---

## 4. Overrides

An override changes, for a while, either one KPI's **target** in a template or the template's **whole set of weights** (every category and KPI weight). It applies at one layer:

| Layer | Target |
|---|---|
| COMPANY | an HRMS company |
| DEPARTMENT | an HRMS department (the deepest one wins) |
| TEAM | a permanent team ID (refused while teams are derived, DEP-02) |
| EMPLOYEE | one person |

The rules:
- **Authorization.** A request needs `override.manage`, and approval needs `override.approve`, both over the target's scope.
  - The approver is never the requester.
  - Nobody requests or approves an override that touches their own plan: an employee override for themselves, or a unit override over a unit they belong to.
- **Dates.** An override always expires (`validTo` is required). A past start needs a verified historical-change approval.
- **Reason** of 10 or more characters, an approval note, and full history: requested, approved, rejected, revoked and superseded, each audited.
- **No overlap.** Two overrides of the same kind, for the same template, target and layer, with overlapping dates, are refused when requested and when approved. Any ambiguity still left (for example, two departments of equal depth) makes the plan BLOCKED, never a guess.
- **Weights are re-validated** against the policy on request, on approval, and every time a plan resolves. An invalid result BLOCKS the plan.
- **The published KPI and template never change.** The plan shows the KPI's own target, the template value, the inherited value (company or department override), the individual override, and the final value.

---

## 5. Lifecycle (HRMS history)

Plans follow the Task 01 HRMS organization history and never guess.
- **A joiner** starts on the joining day. Days before that are NOT_IN_PERIOD.
- **A change inside a period** splits it into segments, each with its own plan and day count. If the template says `midPeriodChange: BLOCK`, the period is BLOCKED for review instead.
- **Below the minimum days** (`periodRules.minDaysInPeriod`), a segment is flagged.
- **A leaver** is BLOCKED. HRMS gives no leaving date (DEP-05), so the days they worked can't be told apart.
- **A gap** in the organization record is BLOCKED (DEP-22).
- **History before DPMS's first record**, or a change dated by the sync day (DEP-01), is PROVISIONAL.
  - Provisional periods are never shown as RESOLVED. The reason says whether the template allows provisional history (`requirements.allowProvisionalHistory`) or the history must be confirmed before the period is official. Task 07 decides whether a provisional period counts officially.
- **Derived teams** are never used for eligibility or targeting (DEP-02).

Plan states, worst first: BLOCKED, CONFLICT, UNASSIGNED, EXCLUDED, PROVISIONAL, RESOLVED, NOT_IN_PERIOD. A plan takes the state of its worst segment. Every state other than RESOLVED states its reason.

---

## 6. Versioning and reproducibility

- **A resolved plan cites exact versions:**
  - the template version;
  - each KPI version (the template's pins);
  - the assignment rule versions;
  - the override versions;
  - the HRMS organization assignment records;
  - the policy key.

  It carries a SHA-256 hash of all of these.
- **Freezing a plan** (`POST /scorecards/snapshots`) stores it with `knownAt`, the instant it was resolved.
  - A frozen plan is never deleted or rewritten; model hooks refuse it.
  - Re-freezing the same person and period must be explicit (`supersede: true`). Both records stay: the old one is marked superseded, the new one current. A unique partial index allows only one current plan per person and period.
  - Superseding a period that has already ended needs a verified historical-change approval.
- **Reproduction** (`POST /scorecards/snapshots/:id/reproduce`) re-resolves the plan as DPMS knew it at `knownAt`. Records are bitemporal: `activeFrom` and `inactiveFrom` say when DPMS treated a record as applying, and organization records carry a superseded time. The check confirms the hash matches, then lists what would differ if the plan were resolved today. The frozen plan stands.
- **Old assignments are kept.** Ending, superseding or rejecting closes a record; nothing is removed.

---

## 7. Permissions

Task 06 reuses the Task 03 engine. The two Task 03 placeholders (`template.manage`, `assignment.manage`) are replaced by twelve separate permissions:

| Permission | Lets a person | Scopes |
|---|---|---|
| `template.view` | see templates and the options list | department, company, group |
| `template.create` | create drafts and clones; add demonstrations | department, company, group |
| `template.edit` | edit, submit and discard drafts | department, company, group |
| `template.review` | approve or return templates (never their own) | department, company, group |
| `template.publish` | publish and retire | company, group |
| `template.history` | read versions, comparisons and the audit | department, company, group |
| `assignment.view` | read assignments, coverage and conflicts | department, company, group |
| `assignment.assign` | assign (manual, rule-based, bulk), end assignments, freeze plans | department, company, group |
| `assignment.approve` | approve or reject assignments (never their own) | department, company, group |
| `override.manage` | request and revoke overrides | department, company, group |
| `override.approve` | approve or reject overrides (never their own, never over themselves) | department, company, group |
| `plan.view` | read resolved plans and frozen plans | self, employee, department, company, group |

Role grants (unedited starting roles receive these through the existing role upgrade):

| Role | Task 06 permissions |
|---|---|
| Group Management | view, review, publish, history; assignment view and approve; override approve; plan view |
| Company Administrator | view, history; assignment view, assign and approve; override manage and approve; plan view |
| KPI Administrator | view, create, edit, history |
| HR Administrator | view; assignment view and assign; override manage; plan view |
| Department HOD | view; assignment view; plan view |
| Employee | plan view (own plan only, SELF) |
| Auditor | view, history; assignment view; plan view |

How scope is enforced:
- **Scope is enforced in the database query.** Assignments, overrides and frozen plans store their `company` and `department`. Their list, coverage and history queries are filtered by the reader's scope before they run, so out-of-scope records are never loaded.
- **Single records** are checked against the record's own scope.
- **Templates** are checked one by one against their owner scope. There are few of them, so this is done in code rather than in the query.
- **Cross-company assignment is refused.** A rule's target must lie inside the template owner's scope, and inside the actor's scope.
- **Nobody changes their own targets or weights.** Assignments and overrides that touch the actor's own plan are refused, through identity links (Task 03).
- **Everything is audited:** creation, edits, submission, reviews, publication, retirement, assignments (bulk ones as one event carrying a `bulkId`, which every record also stores), approvals, ends, overrides, freezes and supersessions, plus every refusal of a permission.

---

## 8. Database schemas and indexes

All collections carry `tenant` (DPMS_TENANT), and every query filters on it.

### `dpms_template_versions`

The fields are as in §2.
- Immutable once published: hooks on `updateOne`, `updateMany`, `findOneAndUpdate`, `replaceOne`, deletes and `save` allow only the workflow and closing fields, and only while the status allows them.

| Index | Purpose |
|---|---|
| `{tenant, code, version}` unique | one record per version |
| `{tenant, code}` unique, partial `open: true` (`one_open_version_per_template`) | one draft or in-review version per template |
| `{tenant, code}` unique, partial `live: true` (`one_live_version_per_template`) | one live published version per template |
| `{tenant, status, level}` | library filters |
| `{tenant, ownerScope}` | scope filter |
| `{tenant, "items.kpi"}` | which templates use a KPI |

### `dpms_plan_assignments`

Fields:
- `ruleId`, `revision`, `versionId` (`AR-…-R<n>`)
- `targetType`, `target`, `targetLabel`, `company`, `department`
- `templateCode`, `templateLevel`, `role` (PRIMARY, ADDITIONAL), `allocationPercent`
- `validFrom`, `validTo` (exclusive)
- `mode` (MANUAL, BULK), `bulkId`
- `status` (PENDING_APPROVAL, ACTIVE, REJECTED, SUPERSEDED, CANCELLED)
- `reason`, `historicalApprovalId`
- `createdByEmail`, `recordedAt`, `approvedByEmail`, `approvedAt`, `approvalNote`
- `activeFrom`, `inactiveFrom` (bitemporal)
- `closedByEmail`, `closeReason`, `supersededBy`

The record is never rewritten: only the status and closing fields may change, and upserts are refused.

| Index | Purpose |
|---|---|
| `{tenant, versionId}` unique | one record per revision |
| `{tenant, ruleId, revision}` unique | revisions of a rule |
| `{tenant, targetType, target, status, validFrom}` | resolution and clash checks |
| `{tenant, company, department, status}` | database-level scope filters |
| `{tenant, templateCode, status}` | who uses a template |
| `{tenant, bulkId}` partial | a bulk batch |

### `dpms_plan_overrides`

Fields:
- `overrideId`, `revision`, `versionId` (`OV-…-R<n>`)
- `layer`, `target`, `targetLabel`, `company`, `department`
- `templateCode`, `kind` (TARGET, WEIGHT)
- `kpi`, `targetConfig`, `categoryWeights`, `itemWeights`
- `validFrom`, `validTo`
- `status` (PENDING, APPROVED, REJECTED, REVOKED, SUPERSEDED, CANCELLED)
- `reason`, `historicalApprovalId`
- `requestedByEmail`, `recordedAt`, `approvedByEmail`, `approvedAt`, `approvalNote`
- `activeFrom`, `inactiveFrom`
- `closedByEmail`, `closeReason`, `supersededBy`

The same never-rewritten guard applies.

| Index | Purpose |
|---|---|
| `{tenant, versionId}` unique | one record per revision |
| `{tenant, overrideId, revision}` unique | revisions |
| `{tenant, layer, target, templateCode, kind, status}` | resolution and overlap checks |
| `{tenant, company, department, status}` | database-level scope filters |

### `dpms_plan_snapshots`

Fields:
- `snapshotId` (`PS-…`)
- `subjectType`, `subject`, `subjectLabel`, `company`, `department`
- `periodFrom`, `periodTo`
- `plan` (the full resolved plan with references), `hash`, `state`, `knownAt`
- `current`, `supersedes`, `supersededBy`
- `reason`, `historicalApprovalId`, `createdByEmail`

Never deleted or rewritten. The only change allowed is the supersession pair (`current`, `supersededBy`).

| Index | Purpose |
|---|---|
| `{tenant, snapshotId}` unique | lookup |
| `{tenant, subject, periodFrom, periodTo}` unique, partial `current: true` (`one_current_plan_per_subject_period`) | at most one current frozen plan per person and period |
| `{tenant, company, department, periodFrom}` | database-level scope filters |

Audit events go to the existing `dpms_audit` collection, with entity types `template`, `plan_assignment`, `plan_override` and `plan_snapshot`.

---

## 9. API

Base `/api/v1/dpms`. Every route is behind the DPMS middleware, names a permission (listed below), and is checked again by the service against the record's scope. Errors return `problems`, `refused`, `conflicts` or `reasons` where relevant.

Status codes:

| Code | Meaning |
|---|---|
| 422 | invalid input |
| 403 | refused by permission or separation of duties |
| 409 | conflict: stale revision, stale preview, clash or race |

Dates are Dubai days (`YYYY-MM-DD`). `validTo` and `to` are the last day that applies, inclusive.

| Method and path | Permission | Body or query | Returns |
|---|---|---|---|
| `GET /scorecards/options` | template.view | – | levels, frequencies, target types, override layers, precedence, override order, plan states, published KPIs, demonstration KPIs, designations |
| `GET /scorecards/templates` | template.view | `level` | the latest version per template, filtered by owner scope |
| `POST /scorecards/templates` | template.create | a template definition | the draft, with `problems` and `warnings` (201) |
| `POST /scorecards/templates/validate` | template.view | a template definition | `problems`, `warnings`, `readiness`, policy weightage |
| `POST /scorecards/templates/demonstrations` | template.create | – | the 8 demonstration drafts (idempotent) |
| `GET /scorecards/templates/compare` | template.history | `a`, `b` (version ids) | `from`, `to`, `changes[]` |
| `GET /scorecards/templates/:id` | template.view | – | the version, every version of the template, problems, warnings, readiness |
| `PUT /scorecards/templates/:id` | template.edit | definition plus `expectedRevision` | the saved draft (409 if the revision is stale) |
| `DELETE /scorecards/templates/:id` | template.edit | – | discards a never-published draft |
| `POST /scorecards/templates/:id/clone` | template.create | `code` (optional: none means a new version), `name` | the new draft (201) |
| `POST /scorecards/templates/:id/submit` | template.edit | `note` | in_review (refused while problems remain) |
| `POST /scorecards/templates/:id/review` | template.review | `decision` (approve, reject), `note` | approved once enough reviews are in, or back to draft |
| `POST /scorecards/templates/:id/publish` | template.publish | `effectiveFrom`, `reason`, `approvalRef`, `historicalApprovalId` (past start), `readinessAck` (data not ready) | published, with KPI and policy pins |
| `POST /scorecards/templates/:id/retire` | template.publish | `effectiveTo`, `reason` | retired from that day |
| `GET /scorecards/templates/:id/audit` | template.history | – | the audit of every version of the template |
| `GET /scorecards/assignments` | assignment.view | `status` (open ones by default; `all=1` for every status), `templateCode`, `targetType`, `ruleId`, `bulkId`, `target`, `limit` | assignment records in the reader's scope (database-filtered) |
| `POST /scorecards/assignments` | assignment.assign | `templateCode`, `targetType`, `target`, `company`, `role`, `allocationPercent`, `validFrom`, `validTo`, `reason`, `historicalApprovalId` | the record, ACTIVE or PENDING_APPROVAL (201) |
| `POST /scorecards/assignments/bulk/preview` | assignment.assign | as above with `targets[]` and `previewPeriod` | `token`, `willCreate`, `refused`, `conflicts`, `affected`, `summary`, `changes[]` (before and after per person) |
| `POST /scorecards/assignments/bulk` | assignment.assign | the preview's input plus `token` | `bulkId`, `created`, `status`, `affected` (201); 409 if anything changed since the preview |
| `POST /scorecards/assignments/:id/decide` | assignment.approve | `decision` (approve, reject), `note` | the decided record |
| `POST /scorecards/assignments/:id/end` | assignment.assign | `validTo`, `reason`, `historicalApprovalId` | the new revision; the old one is closed |
| `GET /scorecards/overrides` | plan.view | `status`, `templateCode`, `target` | overrides in the reader's scope |
| `POST /scorecards/overrides` | override.manage | `layer`, `target`, `templateCode`, `kind`, `kpi` and `targetConfig` (TARGET), or `categoryWeights` and `itemWeights` (WEIGHT), `validFrom`, `validTo`, `reason` | PENDING (201) |
| `POST /scorecards/overrides/:id/decide` | override.approve | `decision`, `note`, `historicalApprovalId` | APPROVED or REJECTED |
| `POST /scorecards/overrides/:id/revoke` | override.manage | `reason` | REVOKED (approved) or CANCELLED (pending) |
| `GET /scorecards/coverage` | assignment.view | `from`, `to`, `company`, `department`, `limit` | counts per state and per template, plus lists of conflicts, blocked, unassigned, excluded and provisional people |
| `GET /scorecards/plans/employees/:id` | plan.view | `from`, `to`, `knownAt` | the resolved plan, its segments, candidate and shadowed rules, layered targets and weights, related rules, overrides and frozen plans |
| `GET /scorecards/plans/units/:id` | plan.view | `from`, `to` | a team, department or company plan |
| `GET /scorecards/snapshots` | plan.view | `employee` | frozen plans in scope |
| `POST /scorecards/snapshots` | assignment.assign | `employee`, `from`, `to`, `reason`, `supersede`, `historicalApprovalId` | the frozen plan (201) |
| `GET /scorecards/snapshots/:id` | plan.view | – | one frozen plan |
| `POST /scorecards/snapshots/:id/reproduce` | plan.view | – | `reproduces` (true or false), `hash`, and `differsToday` with the differences |
| `GET /scorecards/audit` | template.history | `entityType`, `correlation`, `limit` | scorecard audit events in scope |

---

## 10. Screens

The screens use the DPMS design system (the shared shell, cards, badges, notices, form cards and audit list). Each screen and its screenshot are listed in the completion report.

| Screen | Where |
|---|---|
| Overview and coverage dashboard | `/dpms/scorecards`, Overview tab |
| Template library | Template library tab |
| Create and edit wizard, with KPI selector, category and weight editor, target configuration, rules and checks | `/dpms/scorecards/new`; the editor on `templates/[id]` for drafts |
| Assignment rules, assign form, bulk preview and commit, approvals | Assignment rules tab |
| Conflicts and unassigned | Conflicts and unassigned tab |
| Overrides | Overrides tab |
| Review and publication | Review and publication tab; publish panel on `templates/[id]` |
| Version comparison and history | `templates/[id]` |
| Employee assignment view | `/dpms/scorecards/plans/[employee]` |
| Audit | History tab; audit panel on `templates/[id]` |

---

## 11. Demonstration templates

There are eight templates: Sales executive, Marketing (company), Media editor, IT engineer, HR (department), Finance (company), Mentor, and Customer service agent.
- **Synthetic and labelled.** Each is marked `demonstration.is` and labelled "DEMONSTRATION ONLY".
- **Built only from the Task 05 demonstration KPIs.** Those KPIs are never published, so every one of these templates shows its dependency as a problem. Where a department has no KPI at all, the template names the metric it would need. Nothing is invented.
- **Blocked from use.** Publication and assignment refuse them.
- **Illustrative weights.** They are not proposed policy.

---

## 12. What Task 07 picks up

These fields are prepared and stored, and nothing reads them yet:
- `requirements` (data share, mandatory data)
- `periodRules.prorate`
- segment day counts
- `maxPoints`

Task 07 reads a resolved plan (or a frozen one) and scores it.
