# DPMS Task 02: Performance Settings and Grading Engine (implementation documentation)

Task 02 builds DPMS's central performance configuration: the rules every future employee, team, department, company and group scorecard will read, instead of keeping its own.

It covers:

- general settings and assessment periods;
- the grading engine;
- scoring, weightage and missing-data policies;
- group defaults with company overrides;
- versioned, effective-dated publication;
- a resolver that says which policy applies to whom on which day;
- the Settings and Grades screens.

It does **not** include KPI formulas, the Data Source Manager, KPI assignments, official scorecards, incentives, payroll or promotion automation. There is no department-specific logic anywhere.

## 1. Principles

- **The backend decides.** Every rule (validation, rounding, grading, weightage, missing data, period boundaries, resolution) lives in one backend module, `services/dpms/policy/`. The screens show what the API returns. The grading preview and the period boundaries are calculated by the server, and the web app has no scoring logic.
- **Nothing is hardcoded.** Grade names, thresholds, colours, descriptions, score range, rounding, weightage total, missing-data handling, frequencies and the financial year are all configuration.
- **Missing data is never zero.** A KPI with no data makes the result *incomplete* (no score, no grade). Its weight is redistributed only under a policy that records who approved redistribution. A genuine 0 is scored as 0.
- **History doesn't move.** Published versions can't be edited or deleted. A change is a new version. Once a scope has a version, a new one can't start in the past or be inserted before a later one.
- **Master data is not duplicated.** A company's time zone and currency come from its HRMS record (`dpms_org_units`, synced in Task 01) unless a version deliberately sets them.

## 2. Configuration model

A **policy** has six parts:

| Part | Settings (defaults) |
|---|---|
| General | Financial year start `01-01`. Time zone and currency `null` (each company's own, from HRMS). Display precision 2. Approval required **yes**. Period locking **yes**. |
| Assessment periods | Assessment frequency **Monthly**. Calculation frequency **Daily**. Weeks start Monday. |
| Scoring | Minimum 0, maximum **100**, precision 2. Rounding **half up**. Out-of-range scores **clamped** (or **rejected**). Grade on the **unrounded** score. |
| Weightage | Weights must total **100**, tolerance 0.01 (so 33.33 + 33.33 + 33.34 passes). |
| Missing data | Missing: **pending** (incomplete, no score), or redistribute (only with a recorded approval). Not applicable: excluded and the rest rescaled, or excluded without rescaling. |
| Grading | A+ from 95 (Outstanding), A from 90 (Excellent), B+ from 80 (Very Good), B from 70 (Good), C from 60 (Needs Improvement), D from 50 (Poor), F from 0 (Unsatisfactory). Each has a name, description and colour. |

A grade runs from its starting score up to, but not including, the next grade's start; the top grade includes the maximum. The bands must cover the whole range with no gaps or overlaps, codes must be unique, colours must be `#RRGGBB`, and the lowest grade must start at the minimum.

### Scopes and inheritance

| Scope | State |
|---|---|
| `GROUP` | Live. A complete policy. |
| `COMPANY` | Live. An **override**: each setting is either set or `null` (inherit from the group). Grade bands are overridden as a whole set or not at all. |
| `DEPARTMENT`, `TEMPLATE` | **Reserved.** In the model and the resolver's design, but creating them is refused (422) until a later task. |

### Resolution

`resolve(entity, date)` accepts a company, department, team, person or assessment subject.

1. Find the entity's company on that date. A department or team goes up the dated structure. A person uses their assignment on that day.
2. Take the group version in force that day.
3. Apply the company's override in force that day.
4. Time zone and currency: a version's own value, else the company's HRMS record, else Asia/Dubai and AED.

Every resolved setting reports its source (`COMPANY`, `GROUP`, `HRMS_COMPANY` or `SYSTEM_DEFAULT`) and the version ID. These are the versions a future scorecard will cite. If nothing is published yet, the answer says `unconfigured: true` and uses the built-in defaults, for preview only.

## 3. Versions

| State | Meaning |
|---|---|
| **draft** | Editable. Applies to nothing. One per scope at a time. It can be saved while invalid, and the problems are listed. It can be discarded. |
| **published** | Applies from `effectiveFrom` to `effectiveTo` (open while null). Publishing the next version closes it on the day the next one starts; it stays published, on record. |
| **retired** | Withdrawn by somebody, with a reason. It still answers for the days it was in force. A version retired before it started never applied, and the one before it runs on again. |

Every version carries:

- a unique **version ID** (`GROUP-V3`, `BLR-V2`), never reused, not even a discarded draft's;
- its scope, effective start and end, and status;
- **created by and when**, **published by and when**, and the **change reason**;
- **retired by and when**, and the retire reason.

### Rules (enforced by the service, and by the database where noted)

- Publishing requires a reason (at least 5 characters), a valid policy, and the revision the editor saw (optimistic concurrency: 409 if someone saved in between).
- A version **can't start on or before** an existing live version of its scope (409, naming the version in the way).
- Once a scope has a version, a new one **can't start before today**: past days keep the policy they were assessed under.
- The group's version can't have an end date; a later version replaces it.
- **The group's version in force can't be retired**, since nothing would apply.
- **Database guards:**
  - At most one live version per scope may start on the same day (unique index `one_start_per_scope`, so races fail too).
  - Saving a published version is refused unless the change only closes it off.
  - Query-level updates and deletes on versions are refused.
- A company override is validated together with the group policy it sits on (an override minimum of 100 under a group maximum of 100 is refused).

## 4. Engines (`backend/src/services/dpms/policy/`)

| Module | Provides |
|---|---|
| `types.ts`, `defaults.ts` | The policy shape, enums, proposed defaults, an empty override |
| `validation.ts` | `policyProblems`, `overrideProblems`, `bandProblems`, `applyOverride`. Every rule, with a field path and a message. |
| `scoring.ts` | `roundScore` (half up, half even, floor, ceil, with floating-point noise removed), `capScore`, `bandFor`, `grade`, `classify` (value, missing, not applicable, invalid), `weightageProblems`, `composite` (the weighted score of a KPI set under the missing-data rules), `normalize` |
| `periods.ts` | `periodAt` (daily, weekly, monthly, quarterly, half-yearly, annual, custom, year-to-date) and `livePeriod`. Uses the company's time zone, with DST handled, and its financial year. Periods are half-open `[start, end)`. |
| `service.ts` | Version management (create, edit, discard, publish, retire, list, get), `resolve`, `preview`, `periods`, and DPMS audit entries for every change |

**Official and live periods.** An *official* period is the whole period a scorecard is assessed on. A *live* period is the same period measured up to now, for monitoring while it runs. No closing or locking workflow is built yet.

## 5. Database

**Collection `dpms_settings_versions`** (Task 01's flat settings shape is replaced).

Fields:
- Identity and scope: `tenant`, `scopeType`, `scope`, `versionId`, `version`, `basedOn`.
- State: `status`, `revision`, `config` (Mixed: the policy, or an override), `effectiveFrom`, `effectiveTo`, `live`.
- People and times: `createdBy`, `createdByEmail`, `createdAt`, `updatedAt`, `publishedBy`, `publishedByEmail`, `publishedAt`, `changeReason`, `retiredBy`, `retiredByEmail`, `retiredAt`, `retireReason`.

| Index | Purpose |
|---|---|
| `{tenant, versionId}` unique | Version IDs are unique |
| `{tenant, scope, version}` unique | Numbering per scope |
| `{tenant, scope, status, effectiveFrom}` | Lookups by state and date |
| `{tenant, scope, effectiveFrom}` unique, partial `{live: true}` | No two live versions of a scope start on the same day |

**Migration** (`bun run dpms:migrate`) does the following:
- Syncs the indexes.
- Moves any Task 01 draft into the policy shape, keeping its values. Task 01 only ever had drafts.
- If the group has no version yet, creates a draft `GROUP-V1` from the proposed defaults.

It **publishes nothing**: publishing the first policy is management's decision. Rollback (`--rollback --yes`) still drops only `dpms_*` collections.

## 6. API (all under `/api/v1/dpms`, root admins only until Task 03)

| Method and path | Purpose |
|---|---|
| GET `/settings/options` | Choices per setting, and the proposed defaults |
| GET `/settings/versions?scope_type=GROUP\|COMPANY&scope=` | A scope's versions, newest first. Each has `inForce`, local dates in the scope's time zone, and a draft's `problems`. |
| POST `/settings/versions` `{scope_type, scope?, from?}` | New draft, from the latest published version (or `from`), else the defaults or an empty override. 201. 409 if a draft exists. |
| GET `/settings/versions/:id` | One version, with its audit history |
| PUT `/settings/versions/:id` `{config, expected_revision}` | Save a draft. Returns its problems. 409 on a stale revision; 422 on an unknown setting. |
| DELETE `/settings/versions/:id` | Discard a draft (refused for anything else) |
| POST `/settings/versions/:id/publish` `{effective_from, effective_to?, reason, expected_revision}` | Publish. 422 with `errors.problems` if invalid; 409 with `errors.conflict` if the dates clash. |
| POST `/settings/versions/:id/retire` `{reason}` | Retire |
| GET `/settings/resolve?entity=&date=` | The policy in force for an entity on a day, with sources and version IDs |
| POST `/settings/preview` `{version, scores[], items[]}` | Grade scores and a KPI set with a version, drafts included. `"NA"` marks not applicable. |
| GET `/settings/periods?entity=&date=&type=&from=&to=` | Period boundaries, plus the official and live assessment periods |

Every write goes to the DPMS audit trail with the actor (the real person, even while impersonating), before and after values, and the reason. The actions are:
- `settings.draft_created`, `draft_updated`, `draft_discarded`;
- `settings.published`, `version_closed`, `version_reopened`, `retired`.

## 7. Screens

- **Settings and grades** (now active in the DPMS menu).
  - Scope tabs: Group defaults, then each company.
  - **In force today:** every setting with a badge for where it comes from (overridden here, from the group, from the HRMS company record, or built-in default), the grade bands as a scaled bar and a table, and **version history**.
  - **Period boundaries:** any type of period on any day, worked out by the server.
- **Version page.**
  - Every section of the policy.
  - **Inherit** switches on a company draft, with the inherited value shown.
  - A grade-band editor: code, name, starting score, colour and description, with reordering.
  - The server's problems shown next to their fields.
  - Save, Undo, **Publish** (effective date, optional end for a company, reason), Discard. On published versions: **Retire** and **New draft from this version**.
  - The **grading preview** simulator, and the version's audit history.
- **Audit history:** a "Settings versions" filter, and settings fields and values in words.
- **Design:** DPMS's existing frame and colours, in dark and light mode, down to phone width.

## 8. Tests

`bun run check:dpms-settings` (`backend/scripts/dpms-settings-check.sh`) runs against a throwaway MongoDB, and runs the real Express routes and auth middleware on a local port. The full output is in `TASK-002-TEST-EVIDENCE.txt`.

It covers:
- every grade boundary;
- invalid, overlapping and incomplete bands;
- out-of-range scores;
- rounding and precision;
- missing data versus genuine zero;
- weightage;
- group defaults and company overrides;
- effective-dated resolution;
- version history and conflicts;
- calendar, financial-year, leap-year and time-zone boundaries, including a DST day;
- retiring;
- the API's access rules;
- the audit trail.

Task 01's suite (`check:dpms`) still runs, with its settings section moved onto the new model.

## 9. Limitations and dependencies

See `DEPENDENCY-REGISTER.md`. Specific to Task 02:

- **No policy is published.** The defaults are a proposal. Management must approve and publish `GROUP-V1` before any official use. This is a decision, not code.
- **Scorecards don't exist yet.** The rule that a historical scorecard must cite the exact version it used is supported by the resolver (it returns version IDs) but can only be enforced when scorecards are built.
- **Department and scorecard-template scopes are reserved**, not usable.
- **Who may edit settings:** root admins only, until the scoped permissions of Task 03.
