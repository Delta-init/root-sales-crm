# DPMS Task 02: completion report — Performance Settings and Grading Engine

**Status:** built and verified on isolated test data. **Awaiting management approval.** Task 03 has not been started. DPMS is not deployed to production. The Task 02 changes are not committed yet.

Every result here comes from an automated check against a throwaway database, or from the screens running locally on invented sample data. No production system was read or changed. Anything not built or not verified is marked as such.

---

## 1. Updated UI screenshots

From a local copy on sample data. Files are in the [Task 02 screenshots folder](screenshots/task-02/); the PDF version has full-size copies at the end.

| # | Screen | What it shows |
|---|---|---|
| 1 | ![](screenshots/task-02/01-settings-group-in-force.jpg) | **Settings and grades, Group defaults.** The menu item is active. Every setting in force has its source badge (from the group `GROUP-V1`; time zone and currency are a built-in default, because the group doesn't set them). Version history, and the period boundaries from the server. |
| 2 | ![](screenshots/task-02/02-settings-company-inherited-and-versions.jpg) | **A company (Bangalore).** Its financial year is "Overridden here · BLR-V1". Time zone and currency are "From the HRMS company record". Everything else is "From the group · GROUP-V1". Its history shows a draft, a version starting tomorrow, and the one in force today. |
| 3 | ![](screenshots/task-02/03-company-sources-and-period-boundaries.jpg) | **Inherited and overridden scoring settings, and period boundaries in the company's time zone and year.** The same day is Q3 FY2026-27 for Bangalore (year from April, Asia/Kolkata). Official and live assessment periods are shown separately. |
| 4 | ![](screenshots/task-02/04-draft-validation-problems.jpg) | **A draft with problems.** The server lists them: two grades start at the same score (overlap), and scores 0 to 10 have no grade (a gap). Publish is disabled until they're fixed. |
| 5 | ![](screenshots/task-02/05-grade-bands-gap-shown.jpg) | **The band editor.** The scaled bar shows the uncovered 0–10 range hatched as "none". Each grade has its code, name, starting score, colour and description. |
| 6 | ![](screenshots/task-02/06-company-draft-inherit-controls.jpg) | **A company draft.** Each setting has an **Inherit** switch and shows the group's value; time zone and currency say "the company's own, from its HRMS record". |
| 7 | ![](screenshots/task-02/07-publish-with-date-and-reason.jpg) | **Publishing** needs an effective date and a reason, and states the rules: from the start of that day in the scope's time zone, and never in the past or before a later version. |
| 8 | ![](screenshots/task-02/08-published-version-record.jpg) | **A published version's record:** version ID, created, published by and when, and the change reason. It is read-only, with "New draft from this version" and "Retire…". |
| 9 | ![](screenshots/task-02/09-grading-preview-simulator.jpg) | **Grading preview, calculated by the server.** 94.996 shows as 95.00 but is graded **A** (on the unrounded score). 104 is capped at 100. A KPI set with a blank value is "Incomplete, no score — waiting for data", not zero. |
| 10 | ![](screenshots/task-02/10-audit-settings-publish.jpg) | **Audit history filtered to settings.** A publish shows its reason, the changed fields in words (Assessment frequency: Not set (inherited) → Quarterly), the version it replaces, and the effective date in the company's time zone. |
| 11 | ![](screenshots/task-02/11-mobile-layout.jpg) | **Phone width (375 px):** the DPMS menu becomes a row, and the cards stack. |
| 12 | ![](screenshots/task-02/12-light-mode.jpg) | **Light mode,** the same screen as #5. |

## 2. Backend implementation summary

- **One policy module** in `backend/src/services/dpms/policy/` holds every rule and calculation: validation, rounding, capping, grading, missing-data classification, weightage validation, composite scoring, normalisation, period boundaries, resolution and version management.
- **The screens hold no business logic.** They render the API's answers, and the preview and period tools call the server.
- **Policies are versioned per scope.** The group has a complete policy; a company has an override where any setting may be left to inherit.
- **The resolver** returns, for any company, department, team, person or assessment subject on any day, the merged policy plus the source and version of every setting.
- **Missing data is never zero.** A KPI set with missing data is *incomplete*. Redistribution is possible only under a policy recording its approval. A genuine 0 is scored, and not-applicable KPIs are handled by explicit policy.
- **Grading uses the unrounded score by default,** and rounding is reported separately.
- **Periods** cover daily, weekly, monthly, quarterly, half-yearly, annual, custom and year-to-date. They are calculated in the company's IANA time zone, with daylight saving handled, and its financial year. Official and live views are distinct.
- **Version rules:** draft, published and retired states; unique version IDs that are never reused; immutable published versions; no overlaps; no back-dating once a scope has a version; optimistic concurrency on drafts.
- **Audit:** every draft, edit, discard, publish, close, reopen and retire is written to the existing DPMS audit trail. That trail is insert-only.
- **Access:** root admins only, through the existing DPMS router guard. No new unrestricted endpoint.

## 3. Database schema and indexes

**`dpms_settings_versions`** is redefined. Its fields are listed in [TASK-002.md §5](TASK-002.md#5-database).

| Index | Purpose |
|---|---|
| `{tenant, versionId}` unique | Version IDs are unique |
| `{tenant, scope, version}` unique | Numbering per scope |
| `{tenant, scope, status, effectiveFrom}` | Lookups |
| `{tenant, scope, effectiveFrom}` unique, partial on `live: true` | No two live versions of one scope start the same day, even in a race |

**Model guards** refuse:
- changes to a published version other than closing it off;
- un-retiring a version;
- query-level updates and deletes.

**Migration** (`bun run dpms:migrate`) syncs the indexes and moves Task 01's draft into the policy shape (tested on the local copy: "Moved draft … into the policy shape as GROUP-V1"). If the group has no version, it creates draft `GROUP-V1` from the defaults. **It publishes nothing.** Rollback still drops only `dpms_*` collections.

## 4. API documentation

There are 11 new endpoints under `/api/v1/dpms/settings/*`: options, versions (list, create, get, save, discard), publish, retire, resolve, preview and periods. The request and response formats and error codes are in [TASK-002.md §6](TASK-002.md#6-api-all-under-apiv1dpms-root-admins-only-until-task-03).

**Errors:**
- **422** with `errors.problems` (field and message) when a policy or a publish is invalid;
- **409** with `errors.conflict` (the version in the way) or `errors.currentRevision` (a stale edit);
- **401 / 403** for anyone who isn't a signed-in root admin.

**Existing API change:** `/audit-events` can be filtered to `settings_version` and `settings` actions, and names each entry by its version ID.

## 5. Modified files

**Backend:**
- **New:** `services/dpms/policy/{types,defaults,validation,scoring,periods,service}.ts`, `scripts/dpms-settings-check.ts`, `scripts/dpms-settings-check.sh`.
- **Changed:** `models/dpms/configModels.ts` (the versioned policy model), `controllers/dpmsController.ts`, `routes/dpmsRoutes.ts`, `scripts/dpms-migrate.ts`, `scripts/dpms-check.ts` (Task 01's settings section moved onto the new model), `services/dpms/readService.ts` (audit names for versions), `package.json` (`check:dpms-settings`).
- **Removed:** `services/dpms/settingsRules.ts`, replaced by the policy module.

**Web:**
- **New:** `app/dpms/settings/page.tsx`, `app/dpms/settings/[id]/page.tsx`, `components/dpms/settingsApi.ts`, `components/dpms/settingsParts.tsx`.
- **Changed:** `components/dpms/DpmsShell.tsx` (the menu item is active), `components/dpms/api.ts` (audit labels and value words), `components/dpms/AuditList.tsx`, `app/dpms/audit/page.tsx` (settings filters).

**Docs:** `TASK-002.md`, this report, `TASK-002-TEST-EVIDENCE.txt`, `screenshots/task-02/`, and `DEPENDENCY-REGISTER.md` (DEP-10 to DEP-13 added).

## 6. Automated test evidence

**Suite:** `bun run check:dpms-settings`. **Result: all 192 checks passed** (exit 0). The full output is in [TASK-002-TEST-EVIDENCE.txt](TASK-002-TEST-EVIDENCE.txt).

| Required test | Result | Evidence (section of the output) |
|---|---|---|
| Every grading boundary | **Pass** | §1: 15 boundary scores from 0 to 100, including 94.999999 → A and 49.99 → F. Unrounded versus rounded grading (94.996). Band ranges. |
| Invalid and overlapping grade bands | **Pass** | §2: overlap, wrong order, duplicate code, bad colour, missing name, start at or above the maximum, below the minimum |
| Missing grade ranges | **Pass** | §2: "a gap at the bottom … is refused"; no bands at all is refused |
| Scores outside permitted limits | **Pass** | §3: clamp above and below; reject above and below; NaN refused, never zero; a 0–10 scale |
| Decimal precision and rounding | **Pass** | §4: half up (1.005 → 1.01, 2.675 → 2.68), half even (0.125 → 0.12), floor, ceil, 0 to 4 places, 0.1 + 0.2; precision 5 refused |
| Missing data versus genuine zero | **Pass** | §5: 0 is a value and scored; null, undefined or blank is missing → incomplete; unapproved redistribution refused; approved redistribution works and is cited; not-applicable rescale and no-rescale; all not-applicable |
| Invalid weightage totals | **Pass** | §6: 99 and 101 refused; 33.33 × 3 within tolerance; 99.98 refused; zero or negative weight; duplicates; an invalid set can't be scored |
| Group defaults and company overrides | **Pass** | §8: HRMS time zone and currency; override fields versus inherited; bands override; another company untouched; department, person and subject resolve through their company |
| Effective-dated configuration resolution | **Pass** | §9: today resolves to V1, and from V2's start to V2; March 2026 to V1; before the first version, nothing (defaults) |
| Historical version preservation | **Pass** | §9 and §10: V1 keeps its settings exactly; config and start can't be changed; not discardable; a past day still resolves to a retired company override |
| Conflicting configuration versions | **Pass** | §9 and §13: a start in the past refused; same day or before an existing version refused (409 naming it); same-day race blocked by the unique index; a second draft refused; stale revision refused; HTTP 409 |
| Calendar and financial-year boundaries | **Pass** | §7: months; quarters, halves and years from an April financial year; year-to-date; weeks starting Monday or Sunday; ISO week 53; custom periods |
| Leap years | **Pass** | §7: Feb 2028 has 29 days; 29 Feb 2028 as a day; a March year ends on 29 Feb; 31 Jan + 1 month → 29 Feb; a year can't start on 29 Feb |
| Time-zone boundaries | **Pass** | §7: Dubai month starts at 20:00 UTC; 21:30 UTC on 31 Mar is April in Dubai; Kolkata at 18:30 UTC; London summer time; a 23-hour DST day |
| Unauthorized access | **Pass** | §13 (real HTTP routes): no token 401; member and viewer 403; an inactive root admin refused; member create, publish and preview 403; root admin 200; reserved department scope 422 |
| Audit history | **Pass** | §12: all 7 settings actions recorded; a publish has its reason, dates, before/after and actor; edits record changed fields; the audit can't be changed |
| Existing Task 01 regression tests | **Pass** | `check:dpms`: **207 checks passed**. Its settings section now tests the new model (fewer checks than Task 01's 218, because the detailed settings checks moved to the new suite). |

**Type-checks:** backend and web, both clean.

## 7. Regression test results

All 34 Root check suites were run on the Task 02 code, both DPMS suites included.

| Result | Suites |
|---|---|
| **Pass: 32 suites, 2,213 checks** | access (115), backups (106), bangalore-revenue (15), booked-meetings (15), calls (27), class-tv (53), commission-plan (57), crm-lead-moves (50), crm-leads (27), cs-mentors-tv (21), cs-tv-amounts (56), cses (56), dgo-achievers (41), dgo-kpi-facts (37), **dpms (207)**, **dpms-settings (192)**, enrolment-flow (7), meetings-report (34), mentor-kpi (94), mentors-tv (19), move-close-to-draw (28), office-lock (138), old-books (16), pending (31), pocket (86), sales-pending (111), sales-report (29), sales-tv (124), salespeople (39), traffic (305), traffic-lead-detail (47), tv-media (30) |
| **Fail, already there before DPMS** | commission-engine **165 of 167** and crm-commission **41 of 42**: the same Bangalore commission-plan checks that fail on the code from before any DPMS work (commit `5360008`). Unchanged by Task 02. DEP-09. |
| New regressions | **None** |

## 8. Outstanding issues and technical dependencies

All items are in [DEPENDENCY-REGISTER.md](DEPENDENCY-REGISTER.md). None are marked resolved.

- **New with Task 02:**
  - **DEP-10:** no policy is published yet; management must approve the defaults.
  - **DEP-11:** scorecards can't cite policy versions until scorecards exist.
  - **DEP-12:** department and template scopes are reserved.
  - **DEP-13:** company time zone and currency come from HRMS unvalidated.
- **Still open from Task 01:**
  - **DEP-01:** HRMS employment history.
  - **DEP-02, DEP-03, DEP-04:** team, designation and cadre masters.
  - **DEP-05:** dated employment status (blocker).
  - **DEP-06:** sync atomicity and validated snapshots (blocker).
  - **DEP-07:** entity-scoped permissions (blocker, Task 03).
  - **DEP-08:** production HRMS verification (blocker).
  - **DEP-09:** unrelated failures in the commission suites.

Specific limitations of this delivery:

- **Unsaved edits aren't checked.** The editor validates when a draft is saved, not on every keystroke. Saving is cheap and each save is audited, but there is no unsaved "check" call.
- **One draft per scope.** Two people can't prepare competing drafts of one scope at the same time; this is by design.
- **"In progress" period state is computed, not stored.** No period is ever closed or locked, because the closing workflow is out of scope.

## 9. Completion

| Brief item | State |
|---|---|
| 1. UI, all eight sections | Done: general settings, assessment periods, grading policy, scoring, weightage, missing data, version history, audit integration. Dark mode, light mode and phone width checked. |
| 2. General settings | Done. Time zone and currency come from the HRMS company record unless set. |
| 3. Assessment periods | Done: all types plus custom and year-to-date. Company time zone and financial year. Official versus live. No closing workflow (as instructed). |
| 4. Central grading engine | Done: configurable names, thresholds, descriptions, colours and effective dates; gap and overlap validation; preview simulator |
| 5. Configuration scope | Done: group plus company overrides. Department and template scopes are reserved in the architecture. Resolver with sources. |
| 6. Scoring policies | Done: max, min, precision, rounding, capping, weightage total, missing and not-applicable handling, unrounded grading |
| 7. Version control | Done: every field listed. Immutability, no conflicts, no overwrite. Scorecard citation depends on DEP-11. |
| 8. Backend architecture | Done: reusable services, collection, indexes, validation, API and migration; nothing duplicated on the frontend |
| 9. Security and audit | Done: root admins only, every change audited, no unrestricted endpoint |
| 10. Automated tests | Done: 192 Task 02 checks, 207 Task 01 checks, and the regression suites (§7) |
| 11. Scope restrictions | Respected: no department KPI formulas, data sources, assignments, scorecards, incentives, payroll or promotion; HRMS untouched; not deployed |

Waiting for management approval before Task 03.
