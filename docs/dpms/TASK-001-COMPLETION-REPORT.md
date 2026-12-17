# DPMS Task 01: completion report

**Scope:** the corrections and backend verification asked for in "DPMS — Task 01 Final Review & Corrections".
**Status:** corrections done and verified on isolated test data. **Awaiting approval.** Task 02 has not been started.

Every result below comes from an automated check run against a throwaway database and a stand-in HRMS, or from the screens run locally on invented sample data. No production HRMS data was read or changed. Items that are not implemented or not verified are marked as such and not counted as passed.

---

## 1. Updated UI screenshots

All screenshots are from a local copy on sample data (two invented companies, 14 invented people). Files are in the [screenshots folder](screenshots/). Full-size copies are in the appendix at the end of the PDF version.

| # | Screen | What it shows |
|---|---|---|
| 1 | ![](screenshots/01-root-organisations-card.jpg) | **Rename:** the card on Root's Organisations page reads "DPMS — Delta Performance Management System", next to the Report Org's card. |
| 2 | ![](screenshots/02-overview-today.jpg) | **Overview, today.** Every count is labelled "today". "Assessment eligibility" is marked **Today** and kept separate from the counts. Sync shows **Successful with warnings**. |
| 3 | ![](screenshots/03-overview-historical.jpg) | **Overview, 1 Mar 2025.** A historical-view banner, counts labelled "on 1 Mar 2025", and a note that structure before DPMS's first record is assumed. Eligibility still says **Today**. |
| 4 | ![](screenshots/04-organization-historical.jpg) | **Organization on the same day.** The date carried over from Overview. Each unit shows its **HRMS ID**. |
| 5 | ![](screenshots/05-employees.jpg) | **Employees.** The status filter reads "Employed today" (on past days it defaults to "Everyone with a role that day"). People with no team show "—". |
| 6 | ![](screenshots/06-employee-company-transfer.jpg) | **Company transfer kept as history:** Tara was in Sales at Delta Bangalore, then Sales at Delta Academy. Her HRMS ID is shown. |
| 7 | ![](screenshots/07-sync-successful-with-warnings.jpg) | **Sync, Successful with warnings.** The warnings are in words: 2 rows set aside, and one company's count differs from HRMS. |
| 8 | ![](screenshots/08-audit-designation-manager-change.jpg) | **Readable audit:** Designation BDE → Senior BDE; Reports to Kiran Sample → Rahul Sample. Names, not IDs; no JSON. |
| 9 | ![](screenshots/09-audit-company-transfer.jpg) | **Readable audit of a transfer:** company, status, and department with its company ("Sales (Delta Bangalore)" → "Sales (Delta Academy)"). |
| 10 | ![](screenshots/10-sync-failed-and-run-outcomes.jpg) | **Failed** (HRMS made unreachable on purpose), and the recent-runs list showing the outcomes side by side. |

"In progress" appears while a run is going. Local runs finish in under a second, so it wasn't captured on screen. It is covered by an automated check.

## 2. Files modified

### Root portal (`root-sales-crm`): changes in this correction round (not yet committed)

| File | Change |
|---|---|
| `backend/src/models/dpms/syncModels.ts` | Run `outcome`, `warnings` and `counts.review`; `outcomeOf()` and `warningsOf()` |
| `backend/src/services/dpms/syncService.ts` | Company dated per period; departments matched by HRMS ID only; outcome and warnings stored; neighbouring identical periods joined; audit values stored as plain text; **the nightly worker stays off in test servers** (fixes the class-tv regression) |
| `backend/src/services/dpms/timeline.ts` | Company is one of the dated kinds |
| `backend/src/services/dpms/readService.ts` | `hrmsId` on units and people; repeated names labelled with their company and department in the filters; `historical` flag; audit `changes` with IDs replaced by names |
| `backend/src/controllers/dpmsController.ts` | Outcome and warnings on every run returned; "last successful" counts successful runs only |
| `backend/src/scripts/dpms-check.ts` | Section 14: the Task 01 review checks |
| `web/components/dpms/DpmsShell.tsx`, `DpmsCard.tsx`, `app/dpms/layout.tsx`, `app/(dashboard)/dashboard/page.tsx` | Rename; the chosen date kept for the browser tab; page title |
| `web/components/dpms/api.ts` | The four outcomes; field labels and value formatting for the audit; new fields |
| `web/components/dpms/parts.tsx` | Historical-view banner |
| `web/components/dpms/AuditList.tsx` | Readable before/after table |
| `web/app/dpms/page.tsx` | Counts for the chosen day kept apart from current eligibility |
| `web/app/dpms/organization/page.tsx` | HRMS ID column; banner; "Still employed" column |
| `web/app/dpms/employees/page.tsx` | Banner; status options and default by date; disambiguated filter labels |
| `web/app/dpms/employees/[id]/page.tsx` | HRMS ID; company and "no team" on every period |
| `web/app/dpms/sync/page.tsx` | Outcomes, warnings, labels |
| `docs/dpms/*` | This report, the implementation documentation, test evidence, screenshots |

### Earlier Task 01 commits (already on `main`)

- `root-sales-crm` **fde4b7c**: data model, migration, HRMS sync and sync API.
- `root-sales-crm` **466d5f7**: the screens and read APIs.
- `hrms` **0313245**: the read-only employment-history endpoint, and `reportingToId` on employees.

## 3. Database schema and migration changes

**Changes in this round:**

| Collection | Change | Migration needed? |
|---|---|---|
| `dpms_sync_runs` | Added `outcome` (in_progress, successful, successful_with_warnings, failed), `warnings` (text list) and `counts.review` | No. Older runs have their outcome worked out when read. |
| `dpms_history_raw` | Company rows written by DPMS carry the HRMS organization ID; `companySourceId` became optional | No |
| `dpms_assignments` | `company` is now the company **for that period**, not always the current one | No. The next sync rebuilds assignments. |

The full model is in [TASK-001.md §3](TASK-001.md#3-data-model). DPMS has never run in production, so the first production sync starts from a clean state.

## 4. API changes

Additive only; nothing was removed or renamed.

- **Runs** (`/sync-status`, `/sync-runs`, `/sync-runs/:id`) now include `outcome` and `warnings`. `lastSuccessAt` counts only successful runs, with or without warnings.
- **Organizations** (`/organizations`) nodes add `hrmsId` and `hrmsIdKind` (`hrms`, `derived` for teams, or `dpms` for the Group).
- **Employees** (`/employees`, `/employees/:id`) rows add `hrmsId`.
- **Facets** (`/facets`) entries add `hrmsId`, `companyName` and `departmentName`.
- **Overview** (`/overview`) adds `historical`.
- **Audit** (`/audit-events`, and the person page's entries) adds `changes: [{ field, before, after }]`, with IDs replaced by names. Departments are named with their company.

## 5. Backend test results

**Suite:** `bun run check:dpms`. It uses a throwaway MongoDB and a stand-in HRMS that answers only GET requests and refuses anything else. The full output is in [TASK-001-TEST-EVIDENCE.txt](TASK-001-TEST-EVIDENCE.txt).

**Result: all 218 checks passed** (53 of them added for this review), exit code 0.

| Required verification | Result | Evidence (check names in the output) |
|---|---|---|
| New employee synchronization | **Pass** | §4 "A new department and a new employee"; §14 the employee read before a failure arrives once |
| Department transfer | **Pass** | §5 "the old one is closed when the move was seen", "before the move she was in IT", "now she is in Sales" |
| Company transfer | **Pass** | §14 "before the transfer the record says the old company", "after it, the new company", "a person who moved company isn't flagged missing", "the audit names both companies of the transfer" |
| Designation change | **Pass** | §5 promotion through HRMS history; §14 "now Head of Sales" (a change HRMS wrote no history for) |
| Reporting manager change | **Pass** | §14 "reporting to Ravi" → "reporting to Asha"; "the audit shows the manager change by name, not id" |
| Historical assignment preservation | **Pass** | §1 Asha's three dated periods; §5 "her earlier period was kept, not replaced"; §14 "the earlier period is kept, not replaced" |
| Resigned employee history retention | **Pass** | §14 "a resignation keeps every period", "and replaces none", "and still there on a day before she left", "the resignation is in the audit" |
| Historical date-based organization queries | **Pass** | §13 "as of 1 December 2024, Asha is in Sales"; §14 "asked about the day before, Beta still counts her", "and today Alpha does" |
| Duplicate prevention on repeated sync | **Pass** | §2 "nothing new anywhere", "nothing created"; §9 unique-index checks; §14 "DPMS holds exactly HRMS's people, none twice" |
| Quarantined record recovery after correction in HRMS | **Pass** | §3 "the employee and the department are taken", "rows HRMS withdrew stop waiting to be retried" |
| Failed synchronization | **Pass** | §7 one company failing → Failed, the other company carries on, checkpoints; §14 failure part-way through a company and recovery on the next run |
| Transaction rollback | **Not implemented** | DPMS uses no database transactions. A failed company's checkpoint doesn't move and the next run converges, which the checks prove (no loss, no duplicates), but saved rows are not rolled back. See §6. |
| Concurrent synchronization protection | **Pass** | §8 lock and stale-run recovery; §14 "of two runs started together, one runs", "the other is refused as already running" |
| Audit log immutability | **Pass** | §11 "an entry can't be edited", "or deleted", "the trail is intact" |
| Read-only HRMS integration | **Pass** | §14 "DPMS only ever read from HRMS (GET), across every run in this check"; "its HRMS client has no way to write" |
| Scheduled sync at 02:00 Asia/Dubai | **Pass (schedule calculation)** | §12 and §14 "every next run falls on 02:00 Asia/Dubai, checked with the time-zone database". The live timer firing at 02:00 was not observed; that needs a server left running overnight. |
| Organization and employee count reconciliation | **Pass** | §1, §3, §4, §14 "both companies still reconcile", "after everything, both companies' departments and people reconcile with HRMS" |
| Sync outcomes (A.2) | **Pass** | §14 Failed ×2, In progress, Successful with warnings (and its reason), Successful |
| HRMS IDs, not names (A.5) | **Pass, with a stated exception for teams** | §14 "it is reported for review", "the period it covers has no department, not a guessed one", "every unit from HRMS is keyed by its HRMS id", "every person is keyed by their HRMS id" |
| Employees without a team (C) | **Pass** | §14 "people without a team are listed, with their department" |

**Other Root suites, for regressions.** All 33 Root check suites were run.

| Result | Suites |
|---|---|
| Pass | 31 suites, 2,032 checks: access (115), backups (106), bangalore-revenue, booked-meetings, **calls (27)**, **class-tv (53)**, commission-plan, crm-lead-moves, crm-leads, cs-mentors-tv, cs-tv-amounts, cses, dgo-achievers, dgo-kpi-facts, dpms (218), enrolment-flow, meetings-report, mentor-kpi, mentors-tv, move-close-to-draw, office-lock (138), old-books, pending, pocket, sales-pending, sales-report, sales-tv (124), salespeople, traffic (305), traffic-lead-detail, tv-media |
| **Regression found and fixed** | **class-tv** failed 2 of 53. Cause: DPMS's nightly-sync worker also started inside the test servers that other suites use, and its start-up sync made an extra call to their stand-in HRMS. The worker now stays off when the server runs in test mode. class-tv now passes 53/53, the same as on the code from before DPMS. Production behaviour is unchanged. |
| Not caused by DPMS | **crm-commission** fails 1 of 42 ("Banglore can't be read…"). It fails the same way on the code from before DPMS (commit `5360008`), so it was already broken. |
| Environment, not code | **calls** first failed only because its test database port was in use by the local DPMS demo. On a free port it passes 27/27. |
| Not caused by DPMS | **commission-engine** went over the 10-minute limit in the full run. Re-run with a 30-minute limit, it passes 165 of 167. The 2 failures are about the Bangalore CRM's plan not being in Root ("Banglore has no plan → 404"). **On the code from before DPMS (commit `5360008`) it fails the same 2 of 167**, so the failure was already there. |

**Type-checks:** backend and web, both clean.

## 6. Outstanding issues and limitations

1. **No transaction rollback.** Covered above. Adding it means running MongoDB as a replica set in production and passing a session through every write of a company's sync. **Recommendation:** accept the current "checkpoint plus idempotent re-run" design for Task 01, or schedule the change before go-live if atomicity is required.
2. **HRMS history exists only from the one-off GreytHR import.** HRMS doesn't write history for changes made in HRMS itself. DPMS fills the gap by recording each change the day the sync sees it. A change made and undone between two nightly syncs is not seen. A history row written in HRMS itself would close this gap.
3. **Teams have no HRMS ID.** HRMS has no team records, only names in the imported history. A team is identified by its department's HRMS ID and the team name, labelled "derived" on screen.
4. **Designations have no HRMS ID** (free text in HRMS). **Cadre has no source** and is left empty.
5. **Employment status isn't dated in HRMS.** It is shown as today's status on every date, and the screens say so. A leaver's last assignment has no end date, because HRMS doesn't provide one through this feed.
6. **History rows without a department ID** (from the GreytHR import, where the name didn't match) are now reported for review instead of matched by name. Expect some DEPARTMENT_UNRESOLVED items after the first production sync. They are fixed in HRMS by setting the department on those history rows.
7. **Scoped access is not enforced yet.** DPMS is root-admin only. Company, HOD, team and self-view roles are modelled for the Permissions phase.
8. **Failures in two other Root suites were already there before DPMS:** crm-commission (1 of 42) and commission-engine (2 of 167), all about the Bangalore CRM's commission plan. Both fail identically on the code from before DPMS. See §5 and DEP-09 in the dependency register.

## 7. Production HRMS integration readiness

| Item | State |
|---|---|
| HRMS endpoint for employment history | **Ready.** Committed (hrms `0313245`); must be **deployed before** Root. |
| Authentication to HRMS | Uses Root's existing signed client (`HRMS_API_URL`, `HRMS_CLIENT_ID`, `HRMS_INTEGRATION_SECRET`). No new secrets. |
| Writes to HRMS | **None.** Read-only, checked by test. |
| Data DPMS keeps | Names, codes, work emails, statuses and structure. No pay, bank or ID documents. |
| First-run safety | The migration has a dry run and a rollback (dpms_* only). The first sync is a full read. |
| Monitoring | The sync screen shows the outcome, warnings, last successful sync, a stale banner after 26 hours, and rows needing attention. |
| Before switching on | 1. Deploy HRMS. 2. Deploy the Root backend, then run `bun run dpms:migrate -- --dry-run` and `bun run dpms:migrate`. 3. Deploy the Root web app. 4. Review the first sync's warnings, especially DEPARTMENT_UNRESOLVED from the imported history. |
| Not yet verified against production | The first full read of real HRMS data (size, run time, real-data warnings). This should be the first step after deployment, watched on the sync screen. |
| Decisions still open (from the plan) | Group name; whether branch means location; the source for cadre; which team names are real; initial DPMS roles; approval of the default grades. |

## 8. Documentation

[TASK-001.md](TASK-001.md) has been updated: principles, sync steps, outcomes, data model with this round's changes, API, screens and limitations.

## 9. Completion

| Area | State |
|---|---|
| A.1 Rename | Done |
| A.2 Sync statuses | Done (Failed covers runs where any company failed) |
| A.3 Readable audit | Done |
| A.4 Consistent historical date, and eligibility kept separate | Done |
| A.5 Stable HRMS IDs | Done for companies, departments and employees; teams are derived (no HRMS ID exists) |
| B Backend verification | All items pass except **transaction rollback (not implemented)**. The **02:00 schedule** is verified by calculation, not by a live run. |
| C Architecture | Met: HRMS stays the source of truth; nothing hardcoded; dated assignments; employees without a team supported; history kept; no KPI logic; existing modules checked (§5) |
| D Deliverables | This report, the screenshots, TASK-001.md and the test evidence |

Waiting for approval before Task 02.
