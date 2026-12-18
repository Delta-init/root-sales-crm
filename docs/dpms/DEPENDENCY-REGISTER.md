# DPMS technical dependency register

**Status at Task 04A delivery (17 Dec 2026).** Every item below is **open**: none is resolved by Task 01, 02, 03 or 04A. Progress on DEP-02, DEP-06 and DEP-07 is recorded in the progress notes below. The register stays with the DPMS documentation and is updated as each item is resolved. An item is closed only with evidence.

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

### Progress notes (items still open)

- **DEP-02, team master IDs (Task 04A).** Data attribution follows the same rule as access: a derived team is never recorded on a figure, and can't be mapped. The department carries it.
- **DEP-06, sync atomicity and validated snapshots (Task 04A).** Collected *data* now comes in validated batches with an explicit readiness state; only READY batches count. The HRMS *organization* sync still has no frozen, validated snapshot per assessment period, so this stays open.

- **DEP-07, entity-scoped permissions (Task 03, 17 Dec 2026).** Built: the central engine, 11 roles, scoped and dated grants, scoped reads, exports and audit, separation of duties, and the Permissions screens. Evidence: `TASK-003-TEST-EVIDENCE.txt` (169 checks). It **stays open** until grants mode is approved and verified on real data (DEP-14).
- **DEP-02, team master IDs (Task 03, review A8).** Derived team IDs are never used for access; the switch that could allow them was removed. Team-level access waits for permanent team IDs, and then a code change.

## Conditions attached to the Task 01 approval

1. **No official calculation on an unvalidated snapshot (DEP-06).** Official KPI calculations must not use an organization snapshot that is incomplete or inconsistent. Until DEP-06 is resolved, every DPMS calculation is for monitoring only.
2. **No production deployment.** Production deployment is not approved. DEP-08 must be closed first.

## How an item is closed

An item closes only when its fix is in place and verified (a test, or a documented check against real data). Record the date, the evidence and the commit here. Items are never deleted from the register.
