  # DPMS Task 04B: completion report
  
  **Status:** built and verified on isolated test data and fixtures. **Waiting for approval; Task 05 has not been started.**
  
  - **Nothing connected or changed.** No production system was connected, read or changed, and no other portal was modified.
  - **Not deployed.** DPMS is not deployed.
  - **Scheduled collection is off.**
  - **Not built** (out of scope): no KPI formula, CPL or CPQL value, scorecard, incentive or payroll adjustment exists.
  - **Dependencies.** One dependency (DEP-23, Excel) is resolved, with evidence. Every other dependency stays open.
  
  Everything below comes from one of three places:
  - an automated check against a throwaway database and stand-in sources on 127.0.0.1;
  - the local demonstration on the local scratch database;
  - read-only discovery.
  
  Anything not built or not verified is marked so.
  
  **Commit:** root-sales-crm `ddeb8fb` on `main`, pushed 18 Dec 2026 (54 files). `MOBILE_PLAN.md` was left out (not DPMS work).
  
  ---
  
  ## 1. Summary
  
  | Part of the brief | Result | Where |
  |---|---|---|
  | A. Task 04A corrections A1–A11 | Done. Each is verified by checks; ten defects were found and fixed while testing (see §5). | [TASK-004A-CORRECTION-REPORT.md](TASK-004A-CORRECTION-REPORT.md) |
  | B. Working adapters with isolated fixtures | Built and fixture-tested: HRMS attendance (Delta HMAC), Root lead traffic, Sales CRM leads (Delta, Draw, Remote), Media ERP delivery spend, Finance expense lines (reconciliation), CSV, Excel, manual entry. Contracts and readiness documented for the other systems. **None connected to production.** | [TASK-004B.md](TASK-004B.md) §3; [PRODUCTION-INTEGRATION-READINESS.md](PRODUCTION-INTEGRATION-READINESS.md) |
  | C. Marketing demo | Done on fixtures: scope rules, ownership apart from Sales, qualification states with evidence, revisions and original cohorts, spend precedence and quarantine, CPL/CPQL input readiness with no scoring | [MARKETING-DEMO-RESULTS.md](MARKETING-DEMO-RESULTS.md) |
  | D. IT discovery; Finance FX defect; time and precision review; alerts | IT discovery and the FX defect report (7 reproduction tests) are in the review package. The time and precision review is done (one display bug found and fixed). Alerts are built with configurable recipients and thresholds and tested with a fixture transport. | Review package; [DATA-TIME-AND-PRECISION-REVIEW.md](DATA-TIME-AND-PRECISION-REVIEW.md) |
  | E. Screens | All 12 asked for (§2) | Screenshots below |
  | F. Testing | All 38 Root suites run. 36 pass (2,742 checks), including the new 04B suite (114/114) and the scale suite (20/20). The 2 failures are the known pre-DPMS ones (DEP-09). Both type-checks are clean. | §3 |
  | G. Deliverables | All listed in §6 | — |
  
  ## 2. Screenshots
  
  These were taken from the local copy, in grants mode, signed in as the local DPMS Super Admin. The data is fixtures and invented samples. The files are in `screenshots/task-04b/`.
  
  | # | Screen | What it shows |
  |---|---|---|
  | 1 | ![](screenshots/task-04b/01-overview.jpg) | **Overview:** visible values at the current commit, staged values and coverage gaps, values by quality, adapters with contract versions |
  | 2 | ![](screenshots/task-04b/02-sources-registry.jpg) | **Source registry:** the 04B sources (HRMS attendance, lead traffic, four CRM sources, spend, manual spend, call-log workbook), status, freshness and credential state |
  | 3 | ![](screenshots/task-04b/03-explorer.jpg) | **Data explorer:** reading at commit 9 (snapshot contract), totals of AD_SPEND_DELIVERED computed in the database (9,772.50 AED, 30 rows), "counts officially" per row, and one row's **lineage** (source version, metric version, batch, commit, evidence) |
  | 4 | ![](screenshots/task-04b/04-coverage.jpg) | **Source coverage:** received, placed and excluded per metric over counted batches; waiting and rejected batches apart. HRMS attendance is **not eligible** (nothing has counted yet); the call log is eligible. |
  | 5 | ![](screenshots/task-04b/05-imports-verification.jpg) | **Imports & verification:** CSV/Excel import with preview, the verification queue (whoever uploaded can't verify), and import history with a verified workbook, one waiting and one rejected with its reason |
  | 6 | ![](screenshots/task-04b/06-marketing-readiness.jpg) | **Marketing readiness:** Facebook CPL inputs READY and CPQL PROVISIONAL (20 pending); Instagram READY on verified manual spend; Google NOT READY (spend quarantined). Nothing computed. |
  | 7 | ![](screenshots/task-04b/07-integration-readiness.jpg) | **Integration readiness:** 0 production connections; 8 working fixture-tested, 5 contract only, 3 blocked; blockers per system |
  | 8 | ![](screenshots/task-04b/08-alerts.jpg) | **Alerts:** rules (freshness, exceptions, batches waiting) with recipients, thresholds and cool-downs; alerts raised, kept in DPMS (outbox). The "304 open data exceptions" alert was raised before rejecting a batch began closing its exceptions (fixed, §5); it is kept as raised. |
  | 9 | ![](screenshots/task-04b/09-sync-history.jpg) | **Synchronization history:** commit numbers, coverage gaps, a batch's coverage by metric with "Accept the gap" |
  | 10 | ![](screenshots/task-04b/10-exceptions.jpg) | **Data quality exceptions:** what is set aside and why |
  | 11 | ![](screenshots/task-04b/11-campaign-ownership.jpg) | **Campaign ownership:** Marketing's campaigns mapped to the Marketing department and a Marketing employee |
  | 12 | ![](screenshots/task-04b/12-currency.jpg) | **Currency:** currencies with verification, rates in one direction |
  
  The connection-and-field-mapping editor and the manual-entry form are in a source's detail (Source registry → open a source). The audit history is the existing Audit history page; every 04B action writes to it.
  
  ## 3. Test results
  
  | Suite | Result |
  |---|---|
  | `check:dpms-data04b` (new): A1–A10, adapters, HRMS HMAC, Excel, preview, manual entry, Marketing, alerts, readiness, API | **114 / 114** |
  | `check:dpms-data` (Task 04A, updated to the commit-sequence semantics; new A4 and A5 checks) | **212 / 212** |
  | `check:dpms-data-scale` (100,000 observations) | **20 / 20** |
  | Task 01 `check:dpms` / Task 02 `check:dpms-settings` / Task 03 `check:dpms-access` | 207 / 206 / 169, all pass |
  | **All Root suites** | 38 suites: **36 pass, 2,742 checks**. commission-engine 165/167 and crm-commission 41/42 fail exactly as on code from before DPMS (`5360008`; DEP-09). **No new regressions.** |
  | Type-checks | backend and web: clean |
  
  This run found one more defect: closing a rejected batch's exceptions was refused by the model's guard against bulk rewrites. It was fixed with a narrow OPEN → RESOLVED update, and the three data suites were rerun on the fixed code (the counts above).
  
  **Verified that nothing incomplete, unauthorised, duplicated or truncated reaches official calculations:**
  - staged, discarded or uncommitted rows are never visible;
  - non-official qualities are excluded;
  - unaccepted coverage gaps are excluded;
  - scope is applied in the database;
  - one row per business event;
  - no row limit;
  - the official row count equals the distinct business events (scale suite, "Integrity").
  
  Evidence: `TASK-004B-TEST-EVIDENCE.txt`, `TASK-004B-SCALE-EVIDENCE.txt`, `TASK-004B-REGRESSION-SUMMARY.txt`.
  
  ## 4. Performance and scalability
  
  100,000 observations:
  - collected and committed in 20.6 s;
  - official total in 2.3 s;
  - all official rows in 3.5 s;
  - 200 pages walked in 31.5 s;
  - crash recovery of 20,000 corrections in 1.8 s.
  
  Storage was 171,003 rows in 211 MB plus 27 MB of indexes. The main limit is official aggregation, which grows linearly with rows (about 2.3 s per 100,000); Task 05 should read per period or keep snapshot totals.
  
  Details: [TASK-004B-PERFORMANCE-RESULTS.md](TASK-004B-PERFORMANCE-RESULTS.md).
  
  ## 5. Defects found and fixed during Task 04B
  
  | Defect | How it was found | Fix |
  |---|---|---|
  | Accepting one metric's coverage gap could accept another metric's (a positional update over two array conditions) | 04A suite, new A5 check | `$elemMatch`; a check that only the named metric changes |
  | The commit watermark could pass a sequence number whose batch hadn't been stamped yet, if two commits raced | Design review while writing the A3 tests | The number and its claim are taken in one atomic update; recovery stamps or passes over claims |
  | Service-side totals ignored the source and company filters | 04B suite, A2 | One filter builder for every caller |
  | Row-level "counts?" and the totals could disagree on which copy of a business event counts when copies rank equally | Building the explorer | One tie-break: precedence, latest commit, earliest row |
  | Coverage said "eligible: gaps accepted" for metrics that had never counted, and mixed rejected batches into totals | Screenshot review | Eligibility from counted batches only; waiting and rejected reported apart; 2 new checks |
  | Rejecting a batch left its exceptions open; they kept counting in the overview and alerts | Local demo | Rejection (and failure or takeover) closes them with the reason; new check |
  | CSV uploads over 1 MB were refused by the global body limit, although 04A promised 2 MB | Code review for Excel | 8 MB on the three upload routes only |
  | Lineage showed a metric effective "2025-12-31" for 1 Jan (UTC slicing) | Screenshot review | Dates formatted in Dubai time |
  | The integration readiness screen listed every CRM source under each CRM | Screenshot review | Sources matched by their configured CRM |
  | Closing a rejected batch's exceptions was refused by the model's guard against bulk rewrites | Full regression run | A narrow OPEN → RESOLVED update; the data suites were rerun |
  
  ## 6. Deliverables
  
  | Deliverable | File |
  |---|---|
  | Task 04A correction report | `docs/dpms/TASK-004A-CORRECTION-REPORT.md` |
  | Task 04B completion report | this file |
  | Consolidated Task 04 | `docs/dpms/TASK-004.md` |
  | TASK-004A.md (status corrected) and TASK-004B.md | `docs/dpms/` |
  | Screenshots | `docs/dpms/screenshots/task-04b/` |
  | Database and API documentation | `docs/dpms/DPMS-DATA-API-AND-SCHEMA.md` |
  | Adapter development guide | `docs/dpms/ADAPTER-DEVELOPMENT-GUIDE.md` |
  | Metric registry documentation | `docs/dpms/METRIC-REGISTRY.md` |
  | Marketing demo results | `docs/dpms/MARKETING-DEMO-RESULTS.md` |
  | IT discovery report | Review package (outside the repository: it names systems' auth and gaps) |
  | Finance FX defect report and reproduction tests | Review package (outside the repository: it concerns Finance's code; no Finance change was made) |
  | Adapter contracts | Review package (outside the repository: auth details) |
  | Test evidence | `docs/dpms/TASK-004B-TEST-EVIDENCE.txt`, `docs/dpms/TASK-004B-SCALE-EVIDENCE.txt`, `docs/dpms/TASK-004B-REGRESSION-SUMMARY.txt` |
  | Performance results | `docs/dpms/TASK-004B-PERFORMANCE-RESULTS.md` |
  | Dependency register | `docs/dpms/DEPENDENCY-REGISTER.md` (DEP-23 resolved with evidence; DEP-25 to DEP-31 added) |
  | Security register | Updated privately (outside the repository) |
  | Production integration readiness matrix | `docs/dpms/PRODUCTION-INTEGRATION-READINESS.md` |
  | Time and precision review | `docs/dpms/DATA-TIME-AND-PRECISION-REVIEW.md` |
  | Final commit details | The status block at the top (filled in when committed) |
  
  ## 7. Not done, by instruction or by dependency
  
  - **Not done by instruction:** Task 05, KPI formulas, CPL or CPQL values, scorecards, incentives, payroll; production connections; deployment.
  - **Needs an owner's work first:** read-only access to each system (DEP-18, DEP-31); endpoints for Media ERP, Finance and HRMS holidays (DEP-25, DEP-26, DEP-27); Marketing's qualification rules (DEP-28); IT data (DEP-29); a mail transport for alerts (DEP-30).
  - **Not done in Finance:** the Finance FX defect was not fixed in Finance's repository. Changing another portal needs separate approval. A fix is proposed in the defect report.
