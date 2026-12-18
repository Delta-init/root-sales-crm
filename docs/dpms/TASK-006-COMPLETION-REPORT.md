# DPMS Task 06: completion report — Scorecard Templates and KPI Assignment Engine

**Status:** built and verified on isolated test data. **Submitted for review; Task 07 has not been started.**

- **Nothing published as policy.** No real department template is published, and no real employee is assigned.
- **Not built (out of scope):** no score, scorecard, report card, incentive or payroll change exists.
- **Nothing connected or changed.** No production system was connected, and no other portal was modified.
- **Not deployed.** DPMS is not deployed.
- **Dependencies.** No dependency closes. DEP-36 is added. Progress on DEP-33, DEP-11, DEP-02, DEP-04, DEP-05, DEP-01, DEP-22, DEP-10 and DEP-12 is recorded in the register.

**Commits on `main`:**
- `3bb8e63`: the Task 05 review corrections, in their own commit, pushed first.
- Task 06 is the commit that contains this report (see §6).

Documentation:
- [TASK-006.md](TASK-006.md): implementation, schemas and indexes, API.
- [SCORECARD-PRECEDENCE.md](SCORECARD-PRECEDENCE.md): how a plan is resolved.
- [SCORECARD-TEMPLATE-GUIDE.md](SCORECARD-TEMPLATE-GUIDE.md): template creation guide.

---

## 1. Summary

| Part of the brief | Result |
|---|---|
| 1. Template registry | Permanent code, name, description, owner and scope (group, company, department), assessment level (employee, team, department, company, group), departments and designations from the HRMS masters, frequency, effective dates, pinned policy, KPI categories and items, exact weights and maximum points, template target overrides, pinned KPI versions as scoring references, mandatory and optional KPIs, data and eligibility requirements, period rules, review requirements. States are draft, in_review, approved, published, retired. Published versions are immutable (model hooks refuse changes). Full version history and cloning. Cadres are refused (no master, DEP-04). No department template is built into the code. |
| 2. Builder | A six-step wizard: basics, KPI selector, categories and weights (weight bar, per-category totals, reorder), targets, rules, checks. It validates on every keystroke against the server. Incomplete drafts save with their problems shown. Invalid templates can't be submitted or published. Missing data never redistributes weight. |
| 3. Assignment engine | Targets: group, company, department, permanent team ID only, designation, and employee; cadre is refused. Manual, rule-based and bulk assignment. Bulk is previewed (affected people before and after, conflicts, exclusions, refusals, the unassigned) and committed all-or-nothing against the same state. Additional responsibilities are explicitly approved, with an allocation; double counting blocks the plan. Precedence is deterministic. Conflicts are never combined or picked: they are refused at write time and shown as CONFLICT if they arise. |
| 4. Overrides | Company, department, team (permanent only) and employee layers. Target or whole-weight-set overrides need permission and a second person's approval. They carry effective dates, always expire, and need a reason. Their history is kept. The plan shows the original, template, inherited, individual and final values. Weights are re-validated on request, approval and resolution. Overlaps are refused, and ambiguity blocks the plan. The published KPI and template never change. |
| 5. Lifecycle | Follows HRMS history: joiners, transfers (split into segments, or blocked by the template), leavers (BLOCKED, DEP-05), gaps (BLOCKED, DEP-22), and provisional history (PROVISIONAL, DEP-01). Derived teams are never eligible (DEP-02). Nothing is guessed. |
| 6. Versioning and reproducibility | Plans cite exact template, KPI, assignment, override, HRMS and policy versions, with a hash. Frozen plans are never replaced: re-freezing supersedes explicitly, and an ended period needs a verified historical-change approval. Reproduction "as known" at the freeze instant gives the same hash after templates, KPIs, overrides, assignments and HRMS change. Old assignments are kept as closed records. |
| 7. Permissions | Task 03 engine with 12 separate permissions and role grants. Company and department scope is enforced in the database query for assignments, overrides, frozen plans and history. No self-approval, no cross-company assignment, and nobody changes their own targets or weights (employee, department or company). Everything is audited, including refusals. |
| 8. Screens | All 15 requested screens (§2). |
| 9. Demonstrations | Eight synthetic, labelled templates (Sales, Marketing, Media, IT, HR, Finance, Mentors, CS). They show missing dependencies instead of invented values, and can never be published or assigned. |
| 10. Backend | Bun, TypeScript and MongoDB. Four new collections with unique and partial indexes. Every query is tenant- and scope-filtered. Weights are exact decimals. |
| 11. Tests | New `check:dpms-scorecard`: 168 of 168, at 5,000 synthetic employees. All 40 Root suites: 38 pass (3,323 checks run, 3,320 passed; corrected in [TASK-006-REVIEW-RESPONSE.md](TASK-006-REVIEW-RESPONSE.md), A7); the 2 known pre-DPMS failures are unchanged (DEP-09). Both type-checks are clean. |

## 2. Screenshots

These were taken from a local copy (backend and web on localhost, a scratch MongoDB seeded by the suite with 300 synthetic people, and every external setting blank), signed in as the local DPMS Super Admin. The files are in `screenshots/task-06/`.

| Screen | File |
|---|---|
| Overview and coverage dashboard (January 2027: 321 people) | `01-overview-coverage.jpg` |
| Template library | `02-template-library.jpg` |
| Create wizard: basics | `03-create-wizard-basics.jpg` |
| KPI selector | `04-kpi-selector.jpg` |
| Category and weight editor (catching a category that doesn't add up) | `05-category-weight-editor.jpg` |
| Target configuration (live validation) | `06-target-configuration.jpg` |
| Checks before saving (problems and warnings) | `07-checks-before-save.jpg` |
| Assignment rules | `08-assignment-rules.jpg` |
| Bulk preview: 108 people reached, 9 plans change, before and after | `09-bulk-preview.jpg` |
| Conflicts and unassigned (the blocked list, with reasons) | `10-conflicts-unassigned-blocked.jpg` |
| Overrides (pending, approved, revoked, expired) | `11-overrides.jpg` |
| Review queue | `12-review-queue.jpg` |
| Review and publication panel | `13-review-and-publication.jpg` |
| Version comparison (V1 and V2) | `14-version-comparison.jpg` |
| Template history and audit | `15-template-audit-history.jpg` |
| Employee assignment view (primary 70% and additional 30%, layered targets) | `16-employee-plan.jpg` |
| Frozen plans: a superseded plan reproduces exactly | `17-frozen-plan-reproduced.jpg` |
| Demonstration template | `18-demonstration-template.jpg` |
| Plan history audit (a bulk assignment's event) | `19-history-audit.jpg` |

Taking the screenshots found four display defects. All are fixed and type-checked:
- The assignment, override and approval forms rendered their fields on top of each other. The shared form card's two-column grid is now overridden by a full-width wrapper inside each of these forms. This also fixes the Task 05 Change approvals form.
- The version comparison printed `[object Object]` for categories.
- The policy pin showed empty brackets.
- The conflicts list printed "TPL_DEPT vs TPL_DEPT" for blocked people who weren't in conflict.

The comparison fix was checked in the browser afterwards. The policy-pin text changed after the servers were stopped: it is type-checked, but wasn't viewed again.

## 3. Test results

**`check:dpms-scorecard`** (new): 168 of 168. It runs on a scratch mongod with `bun --no-env-file`, grants mode, and 5,000 synthetic employees by default. Evidence: [TASK-006-TEST-EVIDENCE.txt](TASK-006-TEST-EVIDENCE.txt). Its 12 sections:
1. Template registry and validation: exact weights, KPIs, levels, targets, cadres, incomplete drafts.
2. Workflow: separation of duties, publication, immutability at the database level, versions, clone, backdating.
3. Assignment engine: precedence, conflicts, exclusions, scope, cross-company refusal, derived teams.
4. Additional responsibilities: approval, allocation, double counting.
5. Overrides: approval, layering, overlap, expiry, weights re-validated, self-protection, ambiguity.
6. Lifecycle from HRMS history: joiners, transfers, leavers, gaps, provisional history, minimum days.
7. Versioning and reproducibility: a frozen plan reproduces after templates, KPIs, overrides, assignments and HRMS change; supersession; historical approval.
8. Permissions and isolation: database-level scope, routes, audit, refusals.
9. Concurrency: simultaneous assignments, overrides and publications; exactly one stands.
10. Bulk assignment at realistic volume.
11. Demonstrations: labelled, never publishable or assignable.
12. Performance.

**Every Root suite:** 40 suites; 38 pass. 3,323 checks run, 3,320 passed, 3,114 in the passing suites (corrected; the earlier "4,735" was wrong, see A7 of [TASK-006-REVIEW-RESPONSE.md](TASK-006-REVIEW-RESPONSE.md)). commission-engine (165/167) and crm-commission (41/42) fail as before, on code from before DPMS (DEP-09). Every earlier DPMS suite passes with its earlier count. See [TASK-006-REGRESSION-SUMMARY.txt](TASK-006-REGRESSION-SUMMARY.txt).

**Type-checks:** backend `bunx tsc --noEmit -p .` and web `npx tsc --noEmit -p .` are both clean.

### What is verified

- Every behaviour in §1 that a check names, on isolated data, through the services and through the HTTP routes (section 8 calls the routes over HTTP with signed tokens).
- Every screen in §2, by hand in the browser, on the local copy.
- Reproducibility of a frozen plan after every kind of later change.
- Bulk preview and commit on 5,000 synthetic employees (§4).

### What is not verified

- **Real data.** Nothing ran against real HRMS data or real people: there is no production connection (DEP-08).
- **Real policy.** No real department template was reviewed, approved or published (DEP-36).
- **Scale beyond 5,000.** The suite measures 5,000 synthetic employees; the real estate is smaller today.
- **Grants mode in production.** DPMS still runs `root_only` in production (DEP-14), so the permission model is verified only on test data.

## 4. Performance

See [TASK-006-PERFORMANCE-RESULTS.md](TASK-006-PERFORMANCE-RESULTS.md). On 5,000 synthetic employees: a rule-based bulk preview of everyone in 0.73 s, a 2,000-person bulk commit in 1.57 s, coverage of 5,021 people in 1.71 s, and one person's plan in 0.04 s.

## 5. Design decisions worth reviewing

1. **A winning rule that excludes the person doesn't fall through.** If the most specific rule's template excludes them by department or designation, they are EXCLUDED, not given a lower rule's template. Falling through would apply a plan nobody chose for them.
2. **Weight overrides replace the whole weight set**, never one weight, so every override reconciles on its own and can be validated.
3. **Clashes are scoped by assessment level.** An employee-level plan and a department-level plan for the same company are for different subjects, so they don't clash.
4. **Bulk audit is one event per batch**, carrying the `bulkId`, which every record also stores, rather than thousands of events. Each record's own later changes (approval, end) are audited individually. The audit screen labels the `bulkId` as a "Sync run reference", the shared audit list's name for a correlation id.
5. **Bulk commit is all-or-nothing by re-preview and compensation, not a database transaction.** The commit re-runs the preview and compares tokens. If another writer took a target at the same moment, the batch's records are cancelled with a reason. The test standalone mongod has no replica set, so transactions weren't used. This matches the Task 01 sync (DEP-06).
6. **Provisional history is shown, never upgraded.** A plan on provisional history is PROVISIONAL even when the template allows it. Task 07 decides whether it counts officially.
7. **Prepared for Task 07, unused now:** `requirements`, `periodRules.prorate`, segment shares and `maxPoints`.
8. **Audit action names** (for example `template.published`) are shown as stored. The shared audit list has no labels for the new actions, and the shared file was left alone.

## 6. Deliverables

| Deliverable | Where |
|---|---|
| TASK-006.md | [TASK-006.md](TASK-006.md) |
| Completion report | this file |
| UI screenshots | `screenshots/task-06/` (19) |
| Schemas and indexes | [TASK-006.md §8](TASK-006.md) |
| API documentation | [TASK-006.md §9](TASK-006.md) |
| Precedence documentation | [SCORECARD-PRECEDENCE.md](SCORECARD-PRECEDENCE.md) |
| Template creation guide | [SCORECARD-TEMPLATE-GUIDE.md](SCORECARD-TEMPLATE-GUIDE.md) |
| Test evidence | [TASK-006-TEST-EVIDENCE.txt](TASK-006-TEST-EVIDENCE.txt) |
| Regression results | [TASK-006-REGRESSION-SUMMARY.txt](TASK-006-REGRESSION-SUMMARY.txt) |
| Performance results | [TASK-006-PERFORMANCE-RESULTS.md](TASK-006-PERFORMANCE-RESULTS.md) |
| Updated dependency register | [DEPENDENCY-REGISTER.md](DEPENDENCY-REGISTER.md) (DEP-36 and Task 06 progress notes) |
| Commit details | `3bb8e63` (Task 05 corrections); Task 06 in the commit containing this report, on `main` |
