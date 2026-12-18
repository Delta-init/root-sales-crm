# DPMS scorecard plan precedence

How DPMS decides which KPI plan applies to a person for a period (Task 06). It is implemented in `backend/src/services/dpms/scorecard/resolve.ts` and returned by `GET /api/v1/dpms/scorecards/options` (`precedence`, `overrideOrder`, `states`).

The rules are deterministic:
- The same records always give the same plan, with the same hash.
- Nothing is combined, averaged or picked at random.
- When the records don't settle the question, the plan says so (CONFLICT or BLOCKED) and names the records involved.

---

## 1. The period is split by HRMS history first

For each person, DPMS reads their HRMS organization records (company, department, designation, team) across the period.

| Situation | Result |
|---|---|
| Joined during the period | The days before joining are NOT_IN_PERIOD; the plan starts on the joining day. |
| Department, designation or company changed during the period | The period is split into **segments**, one per organization record. Each segment resolves on its own. If the segment's template says `midPeriodChange: BLOCK`, the period is BLOCKED for review instead. |
| Fewer days in a segment than the template's `minDaysInPeriod` | The segment is flagged (`belowMinimumDays`). |
| Left (status resigned or terminated) | BLOCKED: HRMS gives no leaving date, so the days worked can't be told apart (DEP-05). |
| Days with no organization record | BLOCKED (DEP-22). |
| History before DPMS's first record, or a change dated by the sync day | PROVISIONAL (DEP-01). |
| Team taken from a derived team ID | Never used (DEP-02). |

## 2. Primary plan: the most specific rule wins

Within a segment, DPMS collects every ACTIVE assignment rule whose dates overlap it and whose target matches the person's organization in that segment. It then takes the **most specific level that has a rule**:

1. **EMPLOYEE**: a rule for this person.
2. **TEAM**: a permanent HRMS team ID only. Today there are none (DEP-02).
3. **DESIGNATION**: the person's designation, in the rule's company if it names one.
4. **DEPARTMENT**: the person's department or any department above it. **The deepest department wins.**
5. **COMPANY**: the person's company.
6. **GROUP**: everyone.

Rules for templates at other assessment levels are left out. A department-level template assigned to a department is the department's own plan, not its people's.

| Outcome at the winning level | Result |
|---|---|
| One rule | That template version (the one in force on the segment's first day) is the plan. Rules at lower levels are listed as **shadowed**, so a reader can see what was overridden. |
| Two or more rules (two templates, or two departments at the same depth) | **CONFLICT.** Never combined, never one picked. Both rules are named. Someone must end one. |
| The winning template excludes the person (its `departments` or `designations` don't include them) | **EXCLUDED**, with the reason. It never falls through to a lower rule: that would apply a plan nobody chose for this person. |
| No rule at any level | **UNASSIGNED.** |
| The template has no published version in force on the segment's first day | BLOCKED, naming the template and the day. |

## 3. Additional responsibilities

An ADDITIONAL rule adds a second, explicitly approved plan for one person:
- **Allocation.** It carries an allocation (for example 30%), and the primary plan keeps the rest (70%).
- **Approval.** It always needs a second person's approval before it is ACTIVE.
- **Total allocation.** If the additional plans' allocations add up to 100% or more, the person is BLOCKED.
- **Double counting.** If the same KPI appears in the primary plan and an additional plan (or in two additional plans), the person is **BLOCKED**. A KPI counted twice is never accepted.

## 4. Targets and weights: overrides from the widest to the narrowest

For each KPI in the plan, the target is built up in layers:

1. **KPI's own published target** (the pinned KPI version).
2. **Template target**, if the template sets one for that KPI.
3. **COMPANY override.**
4. **DEPARTMENT override.** The deepest department wins.
5. **TEAM override** (permanent team IDs only).
6. **EMPLOYEE override.**

Each layer replaces the one above it, and the most specific wins. Weights work the same way, but a weight override always replaces the **whole set** of category and KPI weights, never one weight. Only APPROVED overrides whose dates cover the segment count.

How layers are shown and checked:
- **The plan shows every layer.** For each KPI: the KPI's target, the template value, the inherited value (company or department), the individual value, and the **final** value, with the override that set it.
- **Ambiguous overrides block the plan.** Two approved overrides of the same kind at the same layer (for example, two departments of equal depth) make the plan **BLOCKED**, never a guess. Overlaps are refused when requested and when approved, so this only happens if the organization moves under them.
- **Invalid weights block the plan.** The final weights are validated against the policy every time a plan resolves. An invalid result is **BLOCKED**.
- **Nothing upstream changes.** The published KPI and template never change.

## 5. Missing data never moves weight

A plan always carries the template's (or the override's) weights. If a KPI has no data, its weight is **not** handed to the other KPIs. Task 07 decides what the missing weight means under the template's `requirements` (`minWeightWithDataPercent`, `mandatoryNeedData`).

## 6. The plan's state

Each segment gets a state, and the plan takes its **worst** segment's state:

**BLOCKED** > **CONFLICT** > **UNASSIGNED** > **EXCLUDED** > **PROVISIONAL** > **RESOLVED** > **NOT_IN_PERIOD**

Every state other than RESOLVED comes with its reasons.

## 7. Reproducing a plan later

Assignments and overrides are bitemporal:
- `validFrom` and `validTo` say which days a record covers.
- `activeFrom` and `inactiveFrom` say when DPMS treated it as applying.

Records are never edited; a change is a new revision. Templates and KPIs are pinned by version, and organization records keep a superseded time.

So a plan resolved "as known at" an instant (`knownAt`) gives the same plan and the same hash later, even after templates, KPIs, overrides, assignments or the organization change. A frozen plan is checked this way by `POST /scorecards/snapshots/:id/reproduce`.

## 8. Worked examples (each is a check in `dpms-scorecard-check.ts`)

| Situation | Result |
|---|---|
| Company rule TPL_CO_A only | Everyone in that company gets TPL_CO_A. A person in another company stays UNASSIGNED. |
| Plus department rule TPL_DEPT on Sales, and TPL_INSIDE on its sub-department Inside Sales | e1 (Sales) gets TPL_DEPT. e2 (Inside Sales) gets TPL_INSIDE (the deepest department wins), with TPL_DEPT and TPL_CO_A shadowed. Marketing keeps TPL_CO_A. |
| Plus designation rule TPL_DESIG for EXECUTIVE in that company | e1 and e2 get TPL_DESIG (a designation outranks departments). |
| Plus an employee rule TPL_EMP for e1 | e1 gets TPL_EMP. |
| A second designation rule, group-wide TPL_GROUP for EXECUTIVE | e2 is CONFLICT, citing TPL_DESIG and TPL_GROUP, with no plan. e1 (own rule) is unaffected. Cancelling the clashing rule resolves it. |
| A derived team as a rule target | Refused (409, DEP-02); its people fall to the next level. |
| e3 with an approved additional responsibility TPL_EXTRA at 30% | Two plans: PRIMARY 70% and ADDITIONAL 30%. |
| A second additional plan (TPL_DOUBLE) containing K_CALLS, already in e3's primary plan | BLOCKED ("K_CALLS is in two of this person's plans"). Ending it resolves the plan. |
| Joiner on 15 January | The plan runs from 15 January (17 days). |
| Department transfer on 20 January | Two segments: 1–19 January TPL_DEPT, 20–31 January TPL_CO_A. |
| Company transfer on 10 January | Two segments; the second company has no rule yet, so the plan is UNASSIGNED. |
| Resigned or terminated | BLOCKED (DEP-05). |
