# DPMS Task 07 — Correction Report (delivered with Task 08A)

**Task 07 commit reviewed:** `b81d0b8` (on `main`, preceded by `3bb8e63`, `6192269` and `167ee42`). The corrections below were made on top of it and ship in the Task 08A commit.

**Evidence:**
- `check:dpms-calc`: **122 of 122 checks pass**. These are the 92 Task 07 checks, plus sections A1–A7 and an engine-to-scorecard section; one section 6 check was rewritten for A5.
- The full log is in [TASK-008A-TEST-EVIDENCE.txt](TASK-008A-TEST-EVIDENCE.txt).

All of this was run on isolated scratch databases. No production system was touched, and no worker or schedule was enabled.

| # | Correction | What changed | Tested by |
|---|---|---|---|
| A1 | **DEP-38: each company's time zone** | `PlanContext` takes a zone. A run calculates each employee in their company's zone: the period's first and last instants, plan resolution, freezing (`freezePlan`) and the period-end decision. The zone comes from the company's policy, falling back to its HRMS zone. Unit-level results use their company's zone. **Group rule:** a group result uses the group policy's zone for its days, and counts its period as ended only once it has ended in *every* company's zone. Results cite the zone used (`references.timeZone`). | `check:dpms-calc` A1: Kolkata versus Dubai cuts, the plan resolver's boundaries, and one instant that is past the period end in Kolkata but not yet in Dubai. |
| A2 | **No silent inflation from unscored segments** | Every result stores `dayCoverage` (period days, assessable, scored, and excluded days with reasons). If any assessable day isn't scored (for example, a segment below the template's minimum days), the result is **provisional**, states the reason and carries an official blocker. The score still covers only the scored days, and says so. The scorecard shows the excluded days. | `check:dpms-calc` A2. |
| A3 | **A failure never replaces a valid result** | "Current" now means the latest valid result from a completed run. A failed recalculation shows only as the *latest attempt*. A newer valid result is the only thing that supersedes. `resultVersions()` returns the latest attempt (any run state), the latest completed result and the latest eligible result. `getResult` includes these. | `check:dpms-calc` A3, and again after A5. |
| A4 | **Queued runs are authorized again** | `revalidateRun()` runs in the worker just before calculation. The requester must still be an active Root user holding `calc.run` (or `calc.recalculate`) over each entity, under the current authorization mode. Entities they no longer cover are dropped, with a reason. If none remain, the run is cancelled. A scheduled run needs its schedule still enabled. A misconfigured mode fails closed. Each reduction is audited. | `check:dpms-calc` A4: a grant revoked after queuing, a grant that expired after queuing, and their audit entries. |
| A5 | **Official needs persisted evidence** | New `dpms_org_snapshot_evidence` records, which are never deleted or replaced. One person holding `orgsnapshot.verify` records evidence for a validated snapshot whose last HRMS sync succeeded with no failed companies; a *different* person approves it. Official eligibility needs the run's snapshot to have approved evidence. A run uses such a snapshot only when it is **pinned explicitly** (`orgSnapshotId` on the run request, same period, validated). `DPMS_DEP06_VERIFIED` no longer counts. | `check:dpms-calc` sections 6 and A5: the environment variable alone, recording without the permission, self-approval, pending versus approved evidence, and a snapshot from another period. |
| A6 | **Separate-process concurrency and crash recovery** | `src/scripts/dpms-calc-worker-proc.ts` is a worker in its own OS process (scratch databases only). | `check:dpms-calc` A6: three processes drain three runs (each completes once, no entity is written twice); a process killed with SIGKILL mid-run is resumed by another process after the lease expires; every entity is written exactly once and the run is on its second attempt. |
| A7 | **Several policy versions in one period** | Graded by the policy in force on the **period's last day**. The result records `grading {rule: POLICY_AT_PERIOD_END, policies, approved: false}`, a limitation and an official blocker naming **DEP-39** (management approval of the rule). Documented in the register. | `check:dpms-calc` A7. |
| A8 | **Commit and evidence** | The Task 07 commit is `b81d0b8`. Updated evidence: this report, [TASK-008A-TEST-EVIDENCE.txt](TASK-008A-TEST-EVIDENCE.txt) and [TASK-008A-REGRESSION-SUMMARY.txt](TASK-008A-REGRESSION-SUMMARY.txt). | — |

## Two further issues found while building Task 08A

1. **Partial readers saw the whole period's score.** `GET /calculations/results/:id` hid other segments' plans, but still returned the full-period score, grade and coverage to a reader who could see only one segment. It now redacts them.
2. **Segments were visible because of where the person is now.** A department head could see the days before someone joined their department. Segment visibility for employees is now decided by each segment's own days (`Access.employeeAt`).

Both are tested in `check:dpms-employee-scorecard` section 7 and `check:dpms-calc` section 08A.

## Still open (production verification)

- **DEP-06:** no production snapshot has evidence.
- **DEP-37:** the worker and schedules are not approved.
- **DEP-38:** no real company in another time zone has been calculated.
- **DEP-39:** the multi-policy rule awaits management approval.

The rest of the register is unchanged.
