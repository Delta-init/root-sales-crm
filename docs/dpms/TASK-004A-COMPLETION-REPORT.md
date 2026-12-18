# DPMS Task 04A: completion report — Centralized Data Source Engine, foundation

**Status:** built and verified on isolated test data. **Waiting for approval; Task 04B has not been started.**

- No production system was connected, read or changed.
- DPMS is not deployed.
- No production adapter, KPI formula or scorecard exists.
- **Corrected (Task 04B review item A11):** the Task 02 review, Task 03 and Task 04A changes were committed together and pushed as root-sales-crm commit **`d38a1fa`** (17 Dec 2026, 92 files). That is the final verified Task 04A commit. An earlier version of this line said "not committed yet". The corrections made in Task 04B are in [TASK-004A-CORRECTION-REPORT.md](TASK-004A-CORRECTION-REPORT.md).

Every result here comes from an automated check against a throwaway database and a stand-in source on 127.0.0.1, or from the screens running locally on invented sample data. Anything not built or not verified is marked so. The approved source-system discovery report is in the review package, not in the repository, because it describes each system's authentication.

---

## 1. UI screenshots

Taken from a local copy in grants mode, signed in as the local DPMS Super Admin unless stated. The data is invented: the demonstration adapter's sample, and the local sample HRMS. Files are in the [Task 04A screenshots folder](screenshots/task-04a/).

| # | Screen | What it shows |
|---|---|---|
| 1 | ![](screenshots/task-04a/01-overview.jpg) | **Data sources overview.** The menu item is active. It shows the number of sources and how many are fresh, the metrics in force, the 14 values that count, 1 waiting for verification, and open exceptions. Batches are shown by readiness and values by quality. "Missing values stay missing: nothing is turned into zero." The banner says no production system is connected. |
| 2 | ![](screenshots/task-04a/02-source-registry-detail.jpg) | **Source registry, with a source opened.** It shows the source's code, version and id namespace, adapter, scope, status and freshness. The detail shows its settings, collection limits (page size, rate, retries, freshness, backfill), where incremental collection resumes, the credential-reference form ("DPMS never takes, stores or shows the secret") and the version history with reasons. |
| 3 | ![](screenshots/task-04a/03-metric-registry.jpg) | **Metric registry.** Three metrics, each with its definition: type and unit, aggregation, whether additive, numerator and denominator for the ratio, attribution and levels. The version in force and the version history with dates are shown. |
| 4 | ![](screenshots/task-04a/04-identity-mapping.jpg) | **Identity mapping.** Three CRM user ids are verified by a person, each initially proposed by the engine from a matching email. A fourth is still a proposal, with Verify and Reject. Nothing is matched by name. |
| 5 | ![](screenshots/task-04a/05-organization-mapping.jpg) | **Organization mapping.** A Bangalore branch name is mapped to its company. The form warns that teams with derived ids are refused (DEP-02). |
| 6 | ![](screenshots/task-04a/06-campaign-ownership.jpg) | **Campaign ownership.** One campaign is owned by a person; a whole ad account is owned by a department. The campaign's own owner wins over its account's. |
| 7 | ![](screenshots/task-04a/07-currency-configuration.jpg) | **Currency.** The reporting currency is AED. The INR rate in force is shown both ways (1 INR = 0.044 AED; 1 AED = 22.727273 INR). USD has no rate: "amounts are set aside". The form adds a rate stated either way, turned round once, exactly. |
| 8 | ![](screenshots/task-04a/08-synchronization-history.jpg) | **Synchronization history.** A full collection: complete, 4 pages, reconciled, READY. A CSV upload: complete, **awaiting verification** ("A second person must verify this batch"). Counts of fetched, new, corrected, unchanged, duplicates, set aside, missing and invalid are shown. |
| 9 | ![](screenshots/task-04a/09-data-quality-exceptions.jpg) | **Data quality exceptions.** Records set aside with reasons: a different unit ("Units are never combined silently"), no assignment on the event day, and others. Each shows the record and its batch, with "Set aside for good". |
| 10 | ![](screenshots/task-04a/10-batch-not-ready.jpg) | **A batch that isn't ready.** The first collection: complete and reconciled, but 37 records are set aside (identities only proposed), so it is **Not ready** and nothing from it counts. |
| 11 | ![](screenshots/task-04a/11-batch-values-quality.jpg) | **Inside a batch.** Exceptions with their resolutions, then the values: a **Missing** value shown as "—" (not 0), an **Invalid** one ("twelve" isn't a number), valid ones that "count". Each value shows its company time zone and whether it was a working day. |
| 12 | ![](screenshots/task-04a/12-money-and-lineage.jpg) | **Money and lineage.** "125,000.50 INR = 5,500.02 AED at 0.044 (2026-01-01)": native amount, converted amount, rate and its day. The campaign's spend is attributed to its owner (Academy › Sales › campaign). Each value shows its record id, evidence, metric version, revision and state. |
| 13 | ![](screenshots/task-04a/13-company-admin-sees-own-company.jpg) | **Signed in as Bangalore's company administrator.** Only Bangalore's source is visible: the group sources aren't. There is no Register, Activate or Collect action, since this person doesn't hold those permissions. |

## 2. Backend implementation summary

All new code is in `backend/src/services/dpms/data/`:

- **`adapters.ts`:** the adapter contract and the framework's guards:
  - network allowlist, GET only, no redirects, limits;
  - read-only database helper;
  - credential references and error cleaning;
  - the demonstration, CSV and hand-entry adapters.
- **`normalize.ts`:** exact decimals, minor units, one-direction currency conversion, time-zone days, working days, month bounds.
- **`mappings.ts`:** identity, organization and campaign mappings; resolution on a day; engine proposals by email; verify, end, remove; scoped lists.
- **`registry.ts`:** sources with version history, credentials, status and connection test; metric versions; currencies, rates and working weeks.
- **`sync.ts`:** collection (lock, paging, rate limit, retries, normalization, staging, duplicates and corrections, reconciliation, readiness, promotion); uploads and hand entry; verification, rejection, exceptions and reprocessing; the schedule.
- **`query.ts`:** overview, batches, exceptions and values, cut to the reader's access; the correction history; `officialObservations` for later tasks.
- **`common.ts`:** tenancy, audit and scope checks.

Integration with Task 03:

- 7 new permissions;
- unedited starting roles are upgraded by the migration;
- every route goes through `dpmsAccess`, so impersonated sessions are read-only and audited;
- separation of duties covers uploads, hand entry and mappings.

Details: [TASK-004A.md](TASK-004A.md).

## 3. Database schemas and indexes

12 new collections are listed with their fields, indexes and guards in [TASK-004A.md §9](TASK-004A.md). In short:

- unique codes for sources, metric versions, currencies, batches;
- **one running batch per source** (concurrency);
- **one current revision per record** (no double counting);
- **one live mapping per external key and start date**;
- one active rate per currency per day;
- one draft and one live version per metric.

All of them refuse deletes, and most refuse rewrites, so history can't be lost.

## 4. API documentation

There are 37 endpoints under `/api/v1/dpms/data`. Each one's permission and body is in [TASK-004A.md §10](TASK-004A.md).

## 5. Modified files

**Backend, new:**

- `src/models/dpms/dataModels.ts`
- `src/services/dpms/data/` (`adapters.ts`, `common.ts`, `mappings.ts`, `normalize.ts`, `query.ts`, `registry.ts`, `sync.ts`)
- `src/controllers/dpmsDataController.ts`
- `src/scripts/dpms-data-check.ts`, `scripts/dpms-data-check.sh`

**Backend, changed:**

- `src/models/dpms/index.ts`: the data models.
- `src/routes/dpmsRoutes.ts`: `/data/*`.
- `src/services/dpms/authz/permissions.ts`: 7 permissions and role templates.
- `src/services/dpms/authz/admin.ts`: `upgradeRoleTemplates`.
- `src/services/dpms/readService.ts`: the new audit entity types.
- `src/scripts/dpms-migrate.ts`: role upgrade, currency defaults.
- `src/config/env.ts`: `DPMS_DATA_WORKER`, `DPMS_SOURCE_HOST_ALLOWLIST`, `DPMS_BASE_CURRENCY`.
- `src/index.ts`: the scheduler, off by default.
- `package.json`: `check:dpms-data`.

**Web, new:**

- `app/dpms/data-sources/page.tsx`
- `components/dpms/dataApi.ts`

**Web, changed:**

- `components/dpms/DpmsShell.tsx`: Data sources activated.

**Docs:**

- `docs/dpms/TASK-004A.md`, `TASK-004A-COMPLETION-REPORT.md`, `TASK-004A-TEST-EVIDENCE.txt`
- `DEPENDENCY-REGISTER.md`: DEP-18 to DEP-24 and progress notes; nothing removed.
- `screenshots/task-04a/`

## 6. Automated test evidence

`bun run check:dpms-data` runs the real routes and middleware in grants mode on a throwaway database. The demonstration adapter pages through a **stand-in source** on 127.0.0.1, and a second **"outside" server** stands for any host not on the allowlist. **Result: all 203 checks passed.** Full output is in [TASK-004A-TEST-EVIDENCE.txt](TASK-004A-TEST-EVIDENCE.txt).

| Requirement | Result | Evidence (section) |
|---|---|---|
| Exact decimals, minor units, conversion direction (including the 1,200 USD → 4,406.90 AED case), rounding, minor-unit exponents, ratios, time-zone days, working days, month bounds, money display | **Pass** | §1 |
| No unauthorized network requests: only the allowlist; no file: URLs or URL credentials; nothing sent to a refused host; redirects refused and their target never contacted | **Pass** | §2, §11 |
| No arbitrary database queries: write and code operators refused; undeclared collections refused; only declared fields read | **Pass** | §2 |
| Demonstration adapter refused on a production server | **Pass** | §2 |
| Registry: draft source, unique codes, secrets refused in settings, off-allowlist addresses refused, webhook deferred; version history with reasons; stale edits refused; status; scope permissions | **Pass** | §3 |
| Credentials: a value is never accepted; references must be `DPMS_CRED_*`; separate permission; the value never appears in any answer, the audit, the database or an error, but is sent in the request | **Pass** | §4, §11, §17 |
| Metrics: misleading definitions refused (summed ratios or percentages, ratio without parts, money with a fixed currency); additive flag; one draft; group-wide only; published immutable; new versions by date; each date reads its version | **Pass** | §5 |
| Currency: one direction; the inverse turned round exactly; one rate per day; base has no rate; unknown currency refused; rates above zero; group-wide only; the rate in force follows the day; currencies added | **Pass** | §6 |
| Identity, organization and campaign mappings: verified; overlaps refused; effective dates; nobody maps themselves; company-scoped mapping; derived teams refused; branch needs its company; campaign beats account; no rewrite or delete | **Pass** | §7 |
| Collection: all pages; rate-limited; reconciled; each record placed with employee, assignment, company, department, permanent team | **Pass** | §8 |
| Quality: VALID, ZERO, MISSING (never zero), INVALID, NOT_APPLICABLE (including 0 ÷ 0), STALE, INCOMPLETE, unit mismatch, unknown currency, no rate, unknown metric, no version that day, no date, no assignment | **Pass** | §8 |
| Matching: email proposes, never verifies; ambiguous email matches nobody; unknown ids unmatched; nothing by name | **Pass** | §8 |
| Historical attribution: a transferred employee's figures stay with the company of their day; days in each company's time zone | **Pass** | §8 |
| Money: native and AED with rate, day and direction; the rate changes on its day; owners' attribution; precision beyond the currency is invalid | **Pass** | §8 |
| Exceptions and readiness: unresolved records keep a batch from counting; reprocessing after verification; a new reason gets a new exception; ignoring needs approval; READY promotes; official data is only VALID or ZERO | **Pass** | §8, §9 |
| Duplicates and corrections: a repeat counts nothing twice; incremental fetches only changes; a correction is a new revision with history; identical duplicates counted; conflicting duplicates set aside; one current row per record | **Pass** | §10 |
| Failures: retries with backoff; a failing source gives FAILED and REJECTED with a clean error, the cursor not moved; a partial batch isn't ready and its correction doesn't count; rejecting discards (not deletes); a count mismatch isn't ready; a READY batch can't be rejected | **Pass** | §11 |
| Concurrency: two at once gives one refused; an abandoned lock is closed | **Pass** | §12 |
| Backfill: dates required, within the limit, window only, cursor untouched | **Pass** | §13 |
| CSV import: template enforced; formulas not evaluated; waits for verification; the uploader can't verify; nor can someone whose own figures are in it; an independent approver makes it READY | **Pass** | §14 |
| Hand entry: waits for approval; a company source refuses another company's figure; approved | **Pass** | §15 |
| Cross-company isolation and scoped reading: a department reader sees their department (a transferred employee's past, not present); a company admin sees only their company's values and sources; others "not found"; no data.view means nothing | **Pass** | §16 |
| Impersonation read-only; every action audited; observations, batches, exceptions, rates and sources can't be rewritten or deleted | **Pass** | §17 |
| Schedule, freshness, overview; role upgrade only for unedited roles | **Pass** | §18 |
| Task 01, 02 and 03 regressions | **No new regressions** (34 of 36 suites pass; the 2 failing suites fail identically before DPMS, DEP-09) | §7 below |

## 7. Existing DPMS regression results

*(Corrected under A11: the result is "no new regressions", not "all pass".)* All 36 Root check suites were run on the final code, commit `d38a1fa`: the Task 03 and Task 04A changes together, the four DPMS suites included. Each suite used its own throwaway database.

| Result | Suites |
|---|---|
| **Pass: 34 suites, 2,599 checks** | access (115), backups (106), bangalore-revenue (15), booked-meetings (15), calls (27), class-tv (53), commission-plan (57), crm-lead-moves (50), crm-leads (27), cs-mentors-tv (21), cs-tv-amounts (56), cses (56), dgo-achievers (41), dgo-kpi-facts (37), **dpms-access (169)**, **dpms (207)**, **dpms-data (203)**, **dpms-settings (206)**, enrolment-flow (7), meetings-report (34), mentor-kpi (94), mentors-tv (19), move-close-to-draw (28), office-lock (138), old-books (16), pending (31), pocket (86), sales-pending (111), sales-report (29), sales-tv (124), salespeople (39), traffic (305), traffic-lead-detail (47), tv-media (30) |
| **Fail, already there before DPMS** | commission-engine **165 of 167** and crm-commission **41 of 42**: the same Bangalore commission-plan checks that fail on the code from before any DPMS work (commit `5360008`). Unchanged. DEP-09. |
| New regressions | **None** |

**Type-checks:** backend and web, both clean.

**DPMS suites:**
- Task 01 `check:dpms`: 207/207.
- Task 02 `check:dpms-settings`: 206/206.
- Task 03 `check:dpms-access`: 169/169.
- Task 04A `check:dpms-data`: 203/203.

## 8. Outstanding issues and dependencies

All are in [DEPENDENCY-REGISTER.md](DEPENDENCY-REGISTER.md). None is marked resolved.

**New with Task 04A:**

- **DEP-18 (blocker):** production adapters and read-only access to each system.
- **DEP-19:** verifying identity mappings for every system.
- **DEP-20:** an approved exchange-rate policy; Finance's analysis converts in the wrong direction (separate fix proposed).
- **DEP-21:** secrets and allowlist provisioning.
- **DEP-22:** assignment history before DPMS's first record.
- **DEP-23:** Excel import needs a library.
- **DEP-24:** schedule, alerts and scale.

**Progress on open items:**

- **DEP-02:** derived teams are never recorded on figures.
- **DEP-06:** data now comes in validated batches; the organization snapshot is still open.

**Limitations of this delivery:**

- **Demonstration data only.** The demonstration adapter and the local test users exist only in the local throwaway database.
- **Reads filter in memory,** up to 2,000 rows; enough for 04A, to be indexed further for production volumes (DEP-24).
- **Full collections don't detect deletions:** a record that disappears from the source stays current until corrected (DEP-24).

## 9. Completion

| Brief item | State |
|---|---|
| 1. Core engine | Done: registry; adapter framework for APIs, read-only databases, files and manual entry; configuration and versioning; credential references; connection status |
| 2. Identity and organization mapping | Done: identities by HRMS id, verified and effective-dated; company, branch, department, team, brand and business-unit mapping; campaign and ad-account ownership; ambiguous and unmatched records set aside; Task 03 permissions and audit |
| 3. Metric registry and storage | Done: versioned definitions; units and aggregation; standardized values; source references and lineage; revisions and correction history; numerator and denominator; non-additive handling |
| 4. Synchronization and data quality | Done: scheduled (off by default) and manual collection; full and incremental; pagination, retries, concurrency; backfill; duplicates; quarantine and reconciliation; validated batches; missing versus zero; freshness and verification. Failed or incomplete batches never count. |
| 5. Normalization | Done: central conversion; native amounts kept; rate source, direction and day; decimal and minor-unit precision; time zones and working days; historical attribution |
| 6. Security | Done: Task 03 permissions and audit; no unauthorized network requests, arbitrary queries, credential exposure or cross-company leakage; existing restrictions kept |
| 7. UI | Done: Data Sources in the menu; overview, source registry, metric registry, identity, organization and campaign mapping, currency, synchronization history, data-quality exceptions |
| 8. Testing and deliverables | Done: isolated fixtures and one demonstration adapter; this report, screenshots, schema, API, files, evidence, regressions, register, TASK-004A.md |
| Restrictions | Respected: no production adapters, KPI formulas or scorecards; no production connection or change; not deployed |

Stopping here, waiting for approval before Task 04B.
