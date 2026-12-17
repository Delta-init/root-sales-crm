# DPMS technical dependency register

**Status at Task 01 conditional approval (17 Dec 2026).** Every item below is **open**: none is resolved by Task 01 or Task 02. The register stays with the DPMS documentation and is updated as each item is resolved. An item is closed only with evidence.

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

## Conditions attached to the Task 01 approval

1. **No official calculation on an unvalidated snapshot (DEP-06).** Official KPI calculations must not use an organization snapshot that is incomplete or inconsistent. Until DEP-06 is resolved, every DPMS calculation is for monitoring only.
2. **No production deployment.** Production deployment is not approved. DEP-08 must be closed first.

## How an item is closed

An item closes only when its fix is in place and verified (a test, or a documented check against real data). Record the date, the evidence and the commit here. Items are never deleted from the register.
