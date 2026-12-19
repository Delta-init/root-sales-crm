# DPMS technical dependency register

**Status at Task 08B delivery (19 Dec 2026).** Two items are resolved with verification evidence: **DEP-23 (Excel import)**, see the Task 04B notes, and **DEP-33 (assignments, overrides and weights)**, closed at the Task 07 review with the evidence supplied. Every other item is **open**. Task 08A adds DEP-39 and DEP-40; Task 08B adds DEP-41. Task 05 added DEP-32 to DEP-35; Task 06 added DEP-36; Task 07 adds DEP-37 and DEP-38. Progress is recorded in the progress notes below. The register stays with the DPMS documentation and is updated as each item is resolved. An item is closed only with evidence.

**Severity:**
- **Blocker:** must be resolved before official KPI calculations or production use.
- **High:** affects correctness of historical or scoped results.
- **Medium:** affects completeness or convenience.

| ID | Dependency | Current state | Effect on DPMS | Owner | Severity | Needed before |
|---|---|---|---|---|---|---|
| DEP-01 | **HRMS effective-dated employment history** | HRMS has history rows only from the one-off GreytHR import. Changes made in HRMS since then (department, designation, manager, company) write no history. DPMS records each change from the day its sync sees it. | A change between two nightly syncs is dated to the sync day, not the real day. A change made and reverted between syncs is not seen. History before the import is missing. | HRMS team | High | Official KPI calculations |
| DEP-02 | **Permanent team master IDs** | HRMS has no team records, only team names in imported history. DPMS derives a team's identity from its department's HRMS ID plus the normalised name. | Renaming a team in HRMS makes a new DPMS team. Two spellings of one team become two teams. Team-level scorecards rest on derived identity. | HRMS team | High | Team-level scorecards |
| DEP-03 | **Designation master IDs** | Designation is free text in HRMS. DPMS normalises the text into a reference. | Two spellings of one title are two designations. Designation-based rules (Task 02 and later) can't rely on a stable key. | HRMS team | Medium | Designation-based policies |
| DEP-04 | **Cadre master integration** | No cadre field or master exists in HRMS. DPMS has the model, but it is empty. | There is no cadre filter, no cadre-based policies, and no cadre on assignments. | HR (decide the source) then the HRMS team | Medium | Cadre-based policies |
| DEP-05 | **Effective-dated employment status and termination dates** | HRMS gives today's status only, with no leaving date in the directory feed. DPMS shows today's status on every date, and a leaver's last assignment stays open-ended. | Headcounts and eligibility for past periods can't exclude someone who left part-way through. Mid-period leavers can't be pro-rated. | HRMS team | **Blocker** | Official period scorecards |
| DEP-06 | **Synchronization atomicity and validated snapshots** | Per-company checkpoint plus idempotent re-run, with no database transaction. A failed company's checkpoint doesn't move, and the next run converges. There is no frozen, validated organization snapshot per assessment period. | An official calculation could read the organization in the middle of a sync, or after a partial failure. Conditionally accepted for development only. | DPMS (Root) | **Blocker** | Official KPI calculations |
| DEP-07 | **Entity-scoped permissions** | DPMS is root-admin only. Grants (company admin, HOD, team manager, employee self-view) are modelled but not enforced. | Nobody except root admins can use DPMS. Cross-company denial is untested beyond "everyone but root is refused". | DPMS (Root), Task 03 | **Blocker** | Opening DPMS to anyone but root admins |
| DEP-08 | **Production HRMS integration verification** | Verified only against a stand-in HRMS and invented data. The first full read of real HRMS data has not happened. The HRMS endpoint (`0313245`) is committed but not deployed. | Real data volume, run time and data-quality warnings (for example DEPARTMENT_UNRESOLVED from imported history) are unknown. | DPMS (Root) and operations | **Blocker** | Production deployment |
| DEP-09 | **Existing unrelated regression failures** | Root suites failing on code from before DPMS (commit `5360008`): crm-commission (1 of 42, "Banglore can't be read…") and commission-engine (2 of 167, "Banglore has no plan → 404"). All concern the Bangalore CRM's commission plan, and both suites fail identically with and without DPMS. | They hide any new failure in those areas, and should be fixed by the owners of those modules. | Owners of the commission modules | Medium | Root release hygiene |

### Added with Task 02 (Performance Settings and Grading Engine)

| ID | Dependency | Current state | Effect on DPMS | Owner | Severity | Needed before |
|---|---|---|---|---|---|---|
| DEP-10 | **Approval of the performance policy** | The proposed defaults (100 points, A+ 95 … F 0, monthly, 2 decimals, pending on missing data) exist only as draft `GROUP-V1`. Nothing is published. | Without a published group version, the resolver answers with built-in defaults marked `unconfigured`, for preview only. | Management / HR | **Blocker** | Any official scorecard |
| DEP-11 | **Scorecards cite the exact policy version** | The resolver returns the group and company version IDs in force for an entity on a day. Scorecards don't exist yet, so nothing stores a citation. | The rule "historical scorecards reference the exact version" can only be enforced once scorecards are built. | DPMS (later task) | High | Official scorecards |
| DEP-12 | **Department and scorecard-template policy scopes** | Reserved in the model and API (refused with 422). | Only group defaults and company overrides can be configured. | DPMS (later task) | Medium | Department- or template-level rules |
| DEP-13 | **Company time zone and currency in HRMS** | DPMS reads each company's time zone and currency from its HRMS record unless a policy sets them. The HRMS values are not validated as IANA or ISO codes at source. | A wrong value in HRMS would give wrong period boundaries for that company until corrected in HRMS or set in a policy. | HRMS team | Medium | Official periods |

### Added with Task 03 (Permissions and Access Control)

| ID | Dependency | Current state | Effect on DPMS | Owner | Severity | Needed before |
|---|---|---|---|---|---|---|
| DEP-14 | **Approval and verification of grants mode** | The engine, roles, grants and screens are built and tested on isolated data (169 checks). DPMS still runs in `root_only` mode. The first security admin has not been bootstrapped anywhere but a local test database. | Nobody but Root root admins can use DPMS. Switching on needs: management approval of the role matrix; a bootstrap admin; grants for real people; and a check against real HRMS data that each person sees what they should. | Management, then DPMS (Root) | **Blocker** | Opening DPMS to anyone but root admins |
| DEP-15 | **Verified identity links between Root and HRMS** | Since the Task 03 review, a Root user is an HRMS employee only by a link a security administrator verifies (IDs, not email). Email matching only suggests. No production links exist yet. | Until each person's link is verified, they can't have self-access or approve anything. A Root email change suspends a link until re-verified. Verifying every employee is manual work. | HR and DPMS security administrators | High | Employee self-access and approvals |
| DEP-16 | **Assessment workflow uses the separation-of-duties check** | `approvalDecision` (no self-approval, submitter or adjuster not the approver, approver in scope) is built and tested, but no assessments exist yet. | The rules hold only once the assessment module calls it for every approval. | DPMS (later task) | High | Assessment approvals |
| DEP-17 | **Root's automatic top-role provisioning** | Opening a connected system as a Root root admin creates a top-role account there if none exists (commit `5360008`). DPMS grants never trigger it. Tracked in the private security workstream, with the recommendation to make it opt-in per system. | None on DPMS directly. It is a Root-wide privilege side effect that management should decide on. | Management, then Root | High | Production use of Root by more root admins |

### Added with Task 04A (Centralized Data Source Engine, foundation)

| ID | Dependency | Current state | Effect on DPMS | Owner | Severity | Needed before |
|---|---|---|---|---|---|---|
| DEP-18 | **Production adapters and read-only access to each system** | The engine, its guards and a demonstration adapter exist. There are no production adapters. The discovery found: CRM data is read directly from their databases; HRMS and LMS have service routes; Media ERP and the CS Portal have no metric service routes; HRMS tasks have no service endpoint. Whether the CRM database users are really read-only is unknown. | No real data can be collected. Each system needs an agreed read-only endpoint or read-only database user, a credential reference and an allowlist entry. | Each system's owner, then DPMS (Task 04B) | **Blocker** | Any official KPI |
| DEP-19 | **Verifying identity mappings for every system** | Other systems identify people by their own user ids. Only Finance stores an HRMS id (for payroll), and HRMS emails aren't unique. The engine proposes mappings from matching emails; a person must verify each. | Until verified, a person's figures are set aside, never guessed. Verifying every CRM, LMS and Finance user is manual work. | HR and each system's administrators | High | Employee-level KPIs |
| DEP-20 | **An approved exchange-rate policy** | Rates are entered by a person, with their source and day, in one direction. The estate uses different INR→AED rates (Root and the CRMs differ). Finance's revenue analysis converts in the wrong direction; a separate fix is proposed. | Until rates are agreed, money in a second currency can't be compared fairly, and figures from Finance's analysis may be wrong. | Finance | High | Money-based KPIs |
| DEP-21 | **Secrets and network configuration** | Credentials are server variables `DPMS_CRED_*`, referenced by name. Callable origins are `DPMS_SOURCE_HOST_ALLOWLIST`, empty by default. | Operations must provision each read-only credential and allowlist entry; a secrets manager would be better than server variables. | Operations | High | Task 04B in production |
| DEP-22 | **Assignment history before DPMS's first record** | A figure is attributed by the person's HRMS assignment on its day. Before DPMS's first assignment for a person (DEP-01), there is none. | Older figures are set aside as "no assignment" instead of guessed. Backfills are limited by how far HRMS history goes back. | HRMS team | High | Historical backfills |
| DEP-23 | **Excel import** | CSV import exists. Excel needs a spreadsheet library, which isn't installed; adding one needs approval. | Uploads must be CSV until then. | DPMS (Root) | Medium | Excel uploads |
| DEP-24 | **Scheduled collection, alerts and scale** | Scheduling is built but off (`DPMS_DATA_WORKER`). There are no freshness or exception alerts. Reads filter in memory (up to 2,000 rows), and a full collection doesn't flag records that disappeared at the source. | Collection must be started by a person. Staleness is visible only on screen. Volumes at production scale are unverified. | DPMS (Task 04B) | Medium | Daily operation |

### Added with Task 04B (adapters, corrections, readiness)

| ID | Dependency | Current state | Effect on DPMS | Owner | Severity | Needed before |
|---|---|---|---|---|---|---|
| DEP-25 | **Media ERP spend endpoint and Google currency** | Media ERP fetches Meta and Google daily campaign spend into `marketing_data`, but has no service read endpoint. Its Google fetcher labels all spend USD whatever the account currency. Whether its connectors run in production is unverified. | The `media-erp-marketing` adapter is fixture-tested only. Google spend is quarantined (`currencyUnverified`). | Media ERP owner | **Blocker** | Spend-based Marketing KPIs |
| DEP-26 | **Finance event-level feed and FX direction defect** | Finance exposes aggregates only. Its revenue analysis multiplies by foreign-per-AED rates where it should divide (defect report and reproduction tests in the review package). | `finance-expenses` is blocked. No revenue metric can be defined. Reconciliation of spend waits. | Finance | **Blocker** | Revenue KPIs; spend reconciliation |
| DEP-27 | **HRMS holidays and a DPMS-specific integration client** | No integration route exposes holidays. One HMAC client is shared by every integration. | Absence is never derived; HRMS "absent" is INCOMPLETE. DPMS can't be given its own revocable HRMS credential. | HRMS team | High | Attendance-based KPIs |
| DEP-28 | **Marketing qualification rules and CRM precedence** | Draft rules (`MKT-QUAL-DRAFT-1`) are used in the demo. Draw and Bangalore compute no qualification today. No source of truth is agreed when one phone is in several CRMs. Campaigns are joined by name only. | Qualified-lead figures are demonstration only. CPQL readiness stays provisional or unready. | Marketing | **Blocker** | Qualified-lead and CPQL KPIs |
| DEP-29 | **IT department data** | Bugs, incidents, uptime and deployments are recorded nowhere in the estate. The helpdesk ("it" category) and security audits have user-session routes only. Root backups are the one ready source. | No IT metric beyond backups can be collected. | IT, HRMS team | High | IT KPIs |
| DEP-30 | **Notification transport for alerts** | Alert rules, evaluation and the transport interface are built and tested with a fixture transport. The default keeps alerts in DPMS (outbox); no mail is sent. | People see alerts only on the Alerts screen. | Management (approve), then operations | Medium | Unattended daily operation |
| DEP-31 | **Read-only database users for the CRMs** | Root's CRM connection strings exist; whether their users are read-only is not verified. Some are subject to pending credential rotation in the private security workstream. | `crm-leads` is fixture-tested only; it must get dedicated read-only users, bound per source. | CRM owners, operations | **Blocker** | Any CRM data in DPMS |

### Added with Task 05 (KPI Definition and Formula Engine)

| ID | Dependency | Current state | Effect on DPMS | Owner | Severity | Needed before |
|---|---|---|---|---|---|---|
| DEP-32 | **Management approval of department KPI policies** | The engine, workflow and 16 demonstration drafts exist. No real department KPI is published. Demonstrations can't be published. Publication needs a management approval reference. | Nothing can be assessed officially until each department's KPIs are defined, reviewed and approved. | Management, each department head | **Blocker** | Any official assessment |
| DEP-33 | **KPI assignments, target overrides and scorecard weights** — **Closed** at the Task 07 review (evidence: `check:dpms-calc` sections 1–3) | The target resolver asks an override provider in a fixed order (employee → team → department → company → template); the provider is empty. | Only default targets exist; nobody has KPIs assigned. | DPMS (Task 06) | High | Scorecards |
| DEP-34 | **Scheduled calculation engine** | `evaluateAtLevel` and bulk `readInputs` exist and are tested; nothing runs on a schedule. | KPI results are only produced on demand (simulator). | DPMS (Task 07) | High | Periodic results |
| DEP-35 | **Verified metrics for blocked demonstration KPIs** | 11 of 16 demonstrations are blocked: sales conversion, revenue, follow-ups, media tasks, collections, mentor punctuality and attendance, CS first response, IT incidents and milestones. | Those departments' KPIs can't be calculated, even provisionally. Each needs a verified source (see DEP-18, DEP-25, DEP-26, DEP-29, DEP-31). | Each system's owner | High | Those departments' KPIs |

### Added with Task 06 (Scorecard Templates and KPI Assignment Engine)

| ID | Dependency | Current state | Effect on DPMS | Owner | Severity | Needed before |
|---|---|---|---|---|---|---|
| DEP-36 | **Management approval of scorecard templates and plan assignments** | The registry, workflow, assignment engine and 8 demonstration templates exist. No real template is published and nobody real is assigned. Demonstrations can't be published or assigned. Publication needs a management approval reference; assignments and overrides need a second person. | Nobody has an official KPI plan until each department's templates are approved, published and assigned. | Management, each department head, HR | **Blocker** | Any official scorecard |

### Added with Task 07 (Automated KPI Calculation Engine)

| ID | Dependency | Current state | Effect on DPMS | Owner | Severity | Needed before |
|---|---|---|---|---|---|---|
| DEP-37 | **Approval to run the calculation worker and schedules** | The worker, the scheduler and schedules are built and tested on isolated data. Both switches (`DPMS_CALC_WORKER`, `DPMS_CALC_SCHEDULER`) are off unless set; no environment sets them. Every schedule is saved disabled. | Runs can be queued, but no environment processes them. No result is produced outside the isolated checks. | Management (approve), then operations | **Blocker** | Periodic results in any environment |
| DEP-38 | **Per-company period days** | A run cuts its period in the group policy's time zone and pins it; every day-based decision of the run uses that zone. A company whose policy sets another zone (DEP-13) is calculated on the group's days. Task 06's plan resolver still decides "today" and "has the period ended" (freezing) by Dubai's day (`scorecard/common.ts`, `scorecard/plans.ts`). | For a company outside the group's time zone, a period's first and last days can differ by a few hours from its local days. | DPMS (Root) | Medium | Official results for a company in another time zone |
| DEP-39 | **Grading a period that spans several policy versions** | A period whose days fall under more than one policy version is graded by the policy in force on the period's last day (`POLICY_AT_PERIOD_END`), recorded on the result (`grading`) with every version involved. Such a result carries a limitation and an official blocker until management approves the rule. | Results in a period where a policy changed can't be eligible for official review. | Management (policy owner) | Medium | Official results across a policy change |
| DEP-40 | **Employee photos** | The scorecard has a place for an authorized photo; HRMS doesn't share photos with DPMS, so initials are shown. | Scorecards show initials, not photos. | HRMS owner, then DPMS | Low | Scorecard header |
| DEP-41 | **When two periods count as comparable** | History, trends, insights and comparisons treat two results as comparable only with the same kind of period, template versions, policy and score range (and, in history, adjacent periods). Any template revision, even a small target change, makes periods non-comparable, so no change is shown across it. | Fewer trends across template revisions. Management may prefer a looser rule (for example, same template code, with a warning). | Management (policy owner) | Low | Trends across template revisions |

### Progress notes (items still open)

- **Task 08B (Performance History, Management Views and Advanced Features).** No dependency closes. DEP-41 is added.
  - **DEP-06, DEP-36, DEP-37:** unchanged. History, the directory and comparisons show synthetic results only; no real person has a published plan or result, and no worker runs.
  - **DEP-38:** unchanged (implementation done; production verification open). The directory and history use each result's stored time zone and organization.
  - **DEP-39:** unchanged. A result spanning policy versions isn't comparable with its neighbours (different policies), and the reason says so.
  - **DEP-40:** unchanged (initials, not photos, in the directory and scorecards).
- **Task 08A (Employee Scorecard and Self-Service), with the Task 07 corrections.** DEP-33 closes. DEP-39 and DEP-40 are added.
  - **DEP-33:** **closed** at the Task 07 review, with the evidence supplied there (`check:dpms-calc` sections 1–3).
  - **DEP-38, per-company period days:** resolved at implementation level. Each employee's period is cut in their company's own time zone (from the snapshot), used for plan resolution, freezing and the period-end decision; a group-level result counts its period as ended only once it has ended in every company's zone. Checked in `check:dpms-calc` section A1. **Kept open** for production verification: no real company in another zone has been calculated.
  - **DEP-06, organization snapshot verification:** the environment switch `DPMS_DEP06_VERIFIED` no longer counts. A snapshot supports official results only with a persisted evidence record (`dpms_org_snapshot_evidence`) of a successful HRMS sync, recorded by one person with `orgsnapshot.verify` and approved by another, and only for a run pinned to that snapshot. Open: no production snapshot has evidence.
  - **DEP-37:** unchanged. No worker or schedule is enabled anywhere.
  - **DEP-36:** unchanged. The scorecards shown in Task 08A are synthetic; no real person has a published result.
- **Task 07 (Automated KPI Calculation Engine).** No dependency closes. DEP-37 and DEP-38 are added.
  - **DEP-33, assignments, overrides and weights:** the condition for closing is now met. The engine scores each KPI against the resolved plan's final target: template, then company, department and employee overrides, with additive targets prorated by segment. This is checked in `check:dpms-calc` sections 1–3. **Proposed for closure at the Task 07 review**; left open here, as the brief asks.
  - **DEP-34, scheduled calculation engine:** built. It has a queue and worker, lease, heartbeat and recovery, retry and cancel, atomic visibility, failure isolation and schedules, with 92 checks at 5,000 employees and 100,000 observations. It stays open until the worker is switched on in an environment (DEP-37).
  - **DEP-11, scorecards cite versions:** every calculation result now stores, with a hash:
    - the frozen plan hash and the official plan snapshot (when one matches);
    - the organization snapshot, the data commit sequence (`dataSeq`) and "known at";
    - the KPI, template, policy, assignment-rule and override versions;
    - the prorating basis and the time zone.
    A stored result reproduces exactly after source corrections, HRMS changes and new KPI versions. It stays open until scorecards (a later task) cite results.
  - **DEP-06, validated snapshots:** each run validates and pins a frozen organization snapshot (Task 06 A1). A rejected snapshot blocks every result of the run. **Every result is monitoring-only while DEP-06 is open**, and a missing HRMS sync record adds a blocker too. The official path is exercised only in isolated checks (`DPMS_DEP06_VERIFIED=yes`, which no deployment sets).
  - **DEP-27, holidays:** prorating by working days counts weekends only, and makes the result PROVISIONAL, so it can't be official. Calendar days are the default.
  - **DEP-10, policy approval:** with no group policy published, results use the built-in defaults and are not officially eligible.
  - **DEP-02, team IDs:** no team-level result can exist while teams are derived.
  - **DEP-05, leaving dates:** a leaver's plan is BLOCKED, and so is their result.


- **Task 06 (Scorecard Templates and KPI Assignment Engine).** No dependency closes.
  - **DEP-33, assignments, overrides and weights:** built. Templates set categories, weights and template targets; assignment rules decide who gets which template; approved, expiring overrides layer targets and weights (company, department, team, employee). Plans show every layer. It stays open until Task 07's scoring reads the resolved plan's final targets: the Task 05 evaluator's own override provider is still empty.
  - **DEP-11, scorecards cite versions:** a resolved plan cites the template version, each pinned KPI version, the assignment rule and override versions, the HRMS organization records and the policy key, with a hash. Frozen plans store it and reproduce it "as known" at their instant (checked after templates, KPIs, overrides, assignments and HRMS change). It stays open until Task 07's scorecards also store the data commit sequence (`asOfSeq`) they read at.
  - **DEP-02, team IDs:** team assignment rules and team overrides are refused while teams are derived; their people fall to the next level. Team-level plans wait for permanent team IDs.
  - **DEP-04, cadres:** cadre rules and template cadre filters are refused.
  - **DEP-05, status and leaving dates:** a resigned or terminated person's plan is BLOCKED, because the days they worked can't be told apart. Effective-dated status in HRMS would let their worked days resolve.
  - **DEP-01 and DEP-22, history:** organization history before DPMS's first record, or dated by the sync day, makes a plan PROVISIONAL; a gap makes it BLOCKED. Nothing is guessed.
  - **DEP-10, policy approval:** template weights are checked against the published Task 02 policy, or the built-in defaults while none is published ("DEFAULTS", shown on every plan).
  - **DEP-12, template-level policy scope:** still reserved. Templates pin the group or company policy they were checked against; they don't carry their own policy.

- **Task 06 review corrections (A1–A7).** No dependency closes.
  - **DEP-06:** frozen, validated, hashed organization snapshots per period now exist. A snapshot taken during or after a failed or partial sync is rejected, and a tampered or interrupted one is never read. Tested on isolated data only, so this stays a blocker until verified against production HRMS syncs.
  - **DEP-36:** unchanged. Shared attribution of one metric between two responsibilities now also needs an approval on the additional assignment.

- **Task 05 review corrections (A1–A6).** No dependency closes.
  - **DEP-11:** pinned dependency versions are now stored on every published KPI and cited in every evaluation contract. Still open until scorecards store them.
  - **DEP-10 and DEP-32:** backdated KPI publications need a verified historical-change approval record. This records management decisions, but doesn't replace them.
  - **DEP-18, DEP-31 and DEP-35:** a genuine zero count needs a source declared able to prove absence, with complete, reconciled coverage. No production source is connected, so no real KPI can show a zero yet.

- **DEP-11, scorecards cite versions (Task 05).** Every KPI evaluation returns a contract: KPI version, formula hash, data snapshot sequence, policy key, period, level and entity. Reproducibility at a snapshot is checked. Stays open until scorecards store it (Task 06/07).
- **DEP-03 and DEP-04, designations and cadres (Task 05).** KPI designations are checked against the HRMS designation master as it is (normalised text). Cadres are refused until a cadre master exists. Both stay open.
- **DEP-27, holidays (Task 05).** Working-day-adjusted targets are computed from weekends and marked PROVISIONAL, so they can never be official without a holiday calendar.
- **DEP-10, policy approval (Task 05).** KPI scoring takes precision and rounding from the published Task 02 policy. With none published (the case today), it uses the policy defaults and says so ("DEFAULTS"). Stays open.

- **DEP-23, Excel import: RESOLVED (Task 04B, 18 Dec 2026).**
  - A dependency-free .xlsx reader (zip and XML with the runtime's zlib; limited to 5 MB, 50 MB unpacked and 5,000 rows) was built without adding a library.
  - Formulas are refused, never evaluated. Serial dates are converted. Column mapping is supported.
  - Evidence: `TASK-004B-TEST-EVIDENCE.txt`, section "Files": preview with mapping and dates; nothing stored; formula set aside; second-person verification.
- **DEP-24, scheduled collection, alerts and scale (Task 04B).** It stays open, for two reasons: the worker is still off pending approval, and mail delivery is DEP-30. What changed:
  - In-memory reads are gone (A1).
  - Freshness and exception alerts exist.
  - 100,000 observations were verified (`TASK-004B-SCALE-EVIDENCE.txt`).
- **DEP-06, validated snapshots (Task 04B).** Collected data now has an exact snapshot contract: commit sequences, where reading at a sequence is repeatable (A6). The HRMS organization sync still has no frozen snapshot per period, so this stays open.
- **DEP-11, scorecards cite versions (Task 04B).** Scorecards must also record the data commit sequence they read at. The mechanism exists (`asOfSeq`). It stays open until scorecards exist.
- **DEP-18, production adapters (Task 04B).** Five adapters are built and fixture-tested (HRMS attendance, Root lead traffic, Sales CRM leads, Media ERP spend, Finance expense lines), plus CSV, Excel and manual entry. None is connected to production. Stays open; see `PRODUCTION-INTEGRATION-READINESS.md`.
- **DEP-20, exchange-rate policy (Task 04B).** Currencies now need a second person's verification. Unverified currency labels are quarantined. The Finance defect is DEP-26. Stays open.
- **DEP-21, secrets and network configuration (Task 04B).** Credentials are now bound to source, destination and adapter contract (A8). A database allowlist (`DPMS_SOURCE_DB_ALLOWLIST`) was added. Operations provisioning is still needed. Stays open.

- **DEP-02, team master IDs (Task 04A).** Data attribution follows the same rule as access: a derived team is never recorded on a figure, and can't be mapped. The department carries it.
- **DEP-06, sync atomicity and validated snapshots (Task 04A).** Collected *data* now comes in validated batches with an explicit readiness state; only READY batches count. The HRMS *organization* sync still has no frozen, validated snapshot per assessment period, so this stays open.

- **DEP-07, entity-scoped permissions (Task 03, 17 Dec 2026).** Built: the central engine, 11 roles, scoped and dated grants, scoped reads, exports and audit, separation of duties, and the Permissions screens. Evidence: `TASK-003-TEST-EVIDENCE.txt` (169 checks). It **stays open** until grants mode is approved and verified on real data (DEP-14).
- **DEP-02, team master IDs (Task 03, review A8).** Derived team IDs are never used for access; the switch that could allow them was removed. Team-level access waits for permanent team IDs, and then a code change.

## Conditions attached to the Task 01 approval

1. **No official calculation on an unvalidated snapshot (DEP-06).** Official KPI calculations must not use an organization snapshot that is incomplete or inconsistent. Until DEP-06 is resolved, every DPMS calculation is for monitoring only.
2. **No production deployment.** Production deployment is not approved. DEP-08 must be closed first.

## How an item is closed

An item closes only when its fix is in place and verified (a test, or a documented check against real data). Record the date, the evidence and the commit here. Items are never deleted from the register.
