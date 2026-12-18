# DPMS Task 06: review corrections (A1 to A7)

Task 06 was conditionally approved for continued development, with seven corrections to make before Task 07. They are committed and pushed on their own, ahead of Task 07. This document says what each correction changed and where it is tested.

- **Task 06 commit reviewed:** `6192269e8d7435ddfed4c0002b3c9c8307690632` ("DPMS Task 06: scorecard templates and KPI assignment engine"), on `main` after `3bb8e63` (Task 05 review corrections).
- **Evidence:** `check:dpms-scorecard`, new section 13 ("Task 06 corrections (A1–A6)"), 38 new checks, plus updated checks in sections 3, 4, 6 and 9 for the paged list shapes. The suite passes 206 of 206 at its default of 5,000 synthetic employees (168 before).
- **Scope:** Root only (`root-sales-crm`): `backend/src` and `web/`. No other portal, no production system, nothing deployed. Every check runs on a throwaway local MongoDB.

## A1. Bulk assignments become visible all at once

**Before:** a bulk assignment wrote its rows one by one. A reader in the middle saw some of the batch. A crash left part of it live.

**Now:** a bulk assignment is a **batch** (`DpmsAssignmentBatch`: STAGED → COMMITTED, or ROLLED_BACK).
- Its rows are written while the batch is STAGED and carry `batched: true`. Every reader of assignment rules (`knownRules` in `scorecard/visibility.ts`) only sees a batched row once its batch is COMMITTED.
- The commit is **one document update**: the batch's status flips to COMMITTED with one `committedAt`. A single document write is atomic in MongoDB, so the change needs no multi-document transaction. The scratch databases are standalone and have none.
- After the flip, the rows are stamped with the same commit instant. A crash between the flip and the stamping does no harm, because readers go by the batch, not the stamp.
- **Recovery** (`recoverBulkBatches`): a STAGED batch older than its lease is rolled back, and its rows are cancelled. A COMMITTED batch with unstamped rows is finished.
- An action on a row whose batch isn't committed is refused (409). Plans resolved "as known at" an instant before the commit ignore the batch.

**Checks:**
- A crash after the rows are written: the batch stays staged and nobody sees any of its rows. Recovery rolls it back, and the targets are free again.
- A crash after the commit: every row is visible. As known before the commit, none applies. Recovery stamps every row with the commit instant.
- **Concurrent readers.** Readers polled a 30-person batch while it was committed. Each read saw 0 or 30 people, never part of the batch (observed: 0, 30).

## A2. Plans split at every effective-date boundary

**Before:** plan segments split on HRMS organization changes, assignment rules and template versions. A new KPI version, policy version or override inside the period didn't split the plan.

**Now:** within each HRMS slice, a segment boundary falls on any of these days:
- HRMS records start or end;
- assignment rules start or end, as known at the plan's instant;
- template versions take effect;
- KPI versions take effect (`kpiBounds`), for the KPIs of the templates that apply;
- policy versions take effect (`policyBounds`), for the company's chain: group, then company;
- target and weight overrides start or end.

Each part cites the policy key and the KPI versions in force in it.

A template is approved against particular KPI versions (`pinnedVersionId`). If a part of the period runs under a newer KPI version, that part is PROVISIONAL and the reason names both versions. The template has to be reviewed against the new KPI before the part can count.

**Checks:**
- A plan splits on the day the group policy changes version, and each part cites the policy in force.
- A plan splits on the day a KPI changes version. Each part uses the version in force. The part under a version the template wasn't approved against is PROVISIONAL.

## A3. Frozen, validated organization snapshots (DEP-06)

**Before:** plans were resolved against the live organization collections. An HRMS sync running meanwhile, or one that had failed half-way, could change what a calculation saw.

**Now:** `takeOrgSnapshot` (`scorecard/orgSnapshot.ts`) copies the organization for a period, as known at one instant: units, hierarchy links, people, designations and organization records. It writes them as parts (`DpmsOrgSnapshotPart`) under one header (`DpmsOrgSnapshot`). Then it validates and hashes them.

A snapshot is **REJECTED**, and kept with its problems for audit, when any of these holds:
- an HRMS sync is running;
- the latest sync failed or finished partially (the companies are named);
- an organization record names a unit, person or designation DPMS doesn't have;
- one person has overlapping primary records;
- the hierarchy has a cycle.

Warnings are recorded but don't reject the snapshot:
- no sync recorded;
- units HRMS no longer lists;
- joiners without a record yet.

Reading a snapshot (`loadOrgSnapshot`) checks:
- the header exists and is VALIDATED;
- every part is present;
- the hash matches.

An interrupted snapshot (parts without a header) or a tampered one is refused. Snapshots never change.

Plans resolved from a snapshot (`OrgAt.fromData`) match the live organization it copied. A later HRMS change doesn't reach them.

**Isolated evidence only.** These checks run on synthetic data. DEP-06 **stays open** until a snapshot is taken and validated against a real HRMS sync in production. Task 07 treats DEP-06 as a blocker on official eligibility.

## A4. One business result is never attributed twice

**Before:** two responsibilities of one person could each score the same events under different KPI codes. For example, `K_DEALS` and `K_DEALS_ALT` both read DEALS.

**Now:** when plans for one person overlap, the resolver compares the **metrics** their KPIs read, not the KPI codes. When two plans measure the same metric:
- the segment is **BLOCKED** ("both measure DEALS");
- the only exception is a sharing approved on the additional assignment: `sharedMetrics` lists the metrics, and the assignment needs a second person's approval like any other;
- sharing can be recorded only on an ADDITIONAL assignment (422 otherwise);
- an unapproved sharing doesn't apply;
- an approved one resolves, and the plan says what is shared and by whose approval.

**Checks:** blocked without approval; refused on a primary; pending sharing doesn't apply; approved sharing resolves.

## A5. Scoped pagination with exact totals

**Before:** lists were cut at a fixed limit, and scope was filtered after reading. A company reader could get short pages and a wrong total.

**Now:** every list is filtered by scope in the database query, then paged, with an exact total (`pageOf` / `paged` in `scorecard/common.ts`; at most 200 a page). This covers:
- assignments;
- overrides;
- coverage (each state);
- plan history and snapshots;
- the bulk preview's changes;
- template and scorecard audit.

The web pages show the totals and page through (`web/components/dpms/Pager.tsx`).

**Checks:**
- Exact totals on assignment and coverage lists, and no page larger than 200.
- A company reader's plan history is filtered before paging, so it has an exact total and full pages.

## A6. Historical permissions for transferred people and frozen plans

**Before:** access to a plan was decided by the person's organization today. After a transfer, the old department lost sight of the period it was responsible for, and the new department saw days that weren't its own.

**Now:** each frozen plan stores the companies and departments it covered (`scopeCompanies`, `scopeDepartments`). Access is decided by the organization **on each segment's days**. A reader sees the segments their scope covered at the time. The others are redacted, and counted in `redactedSegments`.

**Checks:**
- After a department transfer, Sales's head sees the mover's days in Sales only. Marketing's head sees the days in Marketing only. Bangalore's administrator sees nothing.
- After a company transfer, the new company sees only the days after it.
- After a later transfer, both earlier departments still list the frozen plan, and each reads only their own days. The new company can't open it.

## A7. Regression totals and the exact Task 06 commit

**Finding:** the Task 06 documents said "40 suites; 38 pass (4,735 checks)". That total was wrong. The per-suite lines in `TASK-006-REGRESSION-SUMMARY.txt` add up to:

| | Count |
|---|---|
| Suites | 40 |
| Passing | 38 |
| Checks run | 3,323 |
| Checks passed | 3,320 |
| Checks in passing suites | 3,114 |

The 3 failed checks are the known pre-DPMS ones: commission-engine 2 and crm-commission 1 (DEP-09).

**Correction:**
- The figure in `TASK-006-REGRESSION-SUMMARY.txt` and `TASK-006-COMPLETION-REPORT.md` is corrected, with a note.
- From Task 07 on, the totals line is **computed** by the regression script from the per-suite lines: `TOTAL suites= passing= checks_run= checks_passed= checks_in_passing_suites=`. It is never typed by hand.
- Task 06 is commit `6192269e8d7435ddfed4c0002b3c9c8307690632`.

## Regression on these corrections

- DPMS suites on this tree: dpms 207, dpms-access 169, dpms-settings 206, dpms-data 212, dpms-data04b 114, dpms-data-scale 20, dpms-kpi 204, dpms-scorecard 206. **All 8 pass, 1,338 checks.**
- Type-checks: backend and web clean.
- The full Root run is reported with Task 07 (`TASK-007-REGRESSION-SUMMARY.txt`).

## Dependencies

No dependency closes.
- **DEP-06** makes progress: frozen, validated, hashed snapshots exist and are tested in isolation. It stays open until verified against production HRMS syncs.
- **DEP-36** is unchanged: no real template or assignment.
