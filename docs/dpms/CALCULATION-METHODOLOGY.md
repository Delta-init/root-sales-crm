# DPMS calculation methodology: weighting, prorating and eligibility

How the Task 07 engine turns KPI results into a score, how it treats part-periods, and how it decides whether a result may count officially. Every rule here is implemented in `backend/src/services/dpms/calc/engine.ts` and checked by `check:dpms-calc` (the check names are quoted). The figures in the examples are the suite's synthetic fixtures.

Nothing here is department-specific. Each step takes its numbers from one source:

| Step | Source |
|---|---|
| Formula, target, scoring, maximum points, aggregation | The published KPI version (Task 05) |
| Weights, allocations, template targets and requirements | The resolved plan (Task 06) |
| Score range, precision, rounding, grade bands, missing-data rules | The policy version (Task 02) |

## 1. Weighting

### 1.1 One KPI

1. **Points.** The KPI's own scoring method gives points out of the KPI's maximum (`scoring.maxPoints`), with its own caps and stretch. Example: calls 80 against a target of 100 gives 8 of 10 points.
2. **Normalize by the maximum, before any weight.** normalized = points ÷ maxPoints. Example: 8 ÷ 10 = 0.8. The maximum is the KPI's own, not the template's item points (those are a display scale).
3. **Apply the weight once.** contribution = normalized × weight. Example: 0.8 × 60 = 48.

> "s1: calls 80/100 → 8 of 10 points (0.8 × 60) and deals 10/10 → 10 of 10 (1.0 × 40): 88"
> "…each KPI normalized by its own maximum (10), not the template's item points (60, 40)"

### 1.2 One plan

plan score = Σ contributions × 100 ÷ (the weight that counts)

The weight that counts is the weights of the scored KPIs, plus any weight the policy keeps unscored (§1.4). For s1 the result is (40 + 48) × 100 ÷ 100 = **88**.

**A weight is applied once.** Template weights are the final weights (categories already add up within them). Applying a category weight on top would double-count:

> "…weights applied once: had the category weight been applied again, s1 would score 0.8×60×0.6 + 1×40×0.4 = 44.8, not 88"

### 1.3 Multiple responsibilities

A person with an approved additional responsibility has one plan per responsibility, each with its allocation (Task 06). The allocations add up to 100. The segment score is the sum of each plan's score × its allocation ÷ 100.

> "multiple responsibilities: s2's Sales plan 80 (80% allocation) and Mentoring plan 50 (20%): 0.8 × 80 + 0.2 × 50 = 74"

**One business result never counts twice.** Two plans measuring the same metric block the result, unless the sharing is approved on the additional assignment (Task 06 A4).

> "one business result never counts twice: dup's second plan measures DEALS again without an approved sharing: BLOCKED"

### 1.4 Missing data is never zero, and weight is never silently redistributed

Each KPI is classed by what its data allows:

| Class | When | Effect on the plan |
|---|---|---|
| **SCORED** | Usable data, or a genuine zero | Contributes; its weight counts |
| **MISSING** | No usable data (missing, stale beyond its limit, unverified, quarantined…) | See below |
| **NOT_APPLICABLE** | The KPI doesn't apply in this period or at this level | The policy decides: keep its weight unscored (`EXCLUDE_NO_RESCALE`), or leave it out and rescale the rest |
| **BLOCKED** | The KPI can't be evaluated (invalid configuration, KPI version not found, blocked data) | The plan is BLOCKED |

**A genuine zero is scored.** A zero counts only when the source proves absence: it covers the whole period, reconciled (Task 05 A1).

> "cs1: no cases, and the cases system covers the whole month: a genuine zero, scored 0 (not missing)"

**Missing data:**
- **A mandatory KPI** with no usable data makes the plan **INCOMPLETE**, with no score. This holds whatever the policy says.
  > "cs2: the cases system doesn't know cs2: missing, never zero; the KPI is mandatory: INCOMPLETE, no score"
- **An optional KPI** under a policy that waits (the default) also makes the plan **INCOMPLETE**, and its weight is **not** redistributed.
  > "cs4: an optional KPI (calls) missing under a policy that waits: INCOMPLETE, the weight not redistributed"
- **Redistribution happens only under an approved policy.** The policy must say `REDISTRIBUTE`, be marked approved, and carry an approval reference. The missing weight then leaves the denominator, so the scored KPIs carry the plan. The result says so and cites the approval.
  > "Bangalore's approved policy redistributes b1's missing optional calls over deals: 100, citing the approval"

The result shows **weight with data** for each plan (for example "100 of 100") and the overall **coverage** (the share of weight that had usable data).

### 1.5 Segments, then the period

The period score is the segments' scores weighted by their eligible days (§2.3).

### 1.6 Score range, caps, precision, rounding and grades

The policy in force at the end of the period decides the last steps:

1. **Map** the 0–100 total onto the policy's score range: min + (max − min) × total ÷ 100. Example: on a range of 0–5, 88 maps to 4.4.
2. **Cap.** A total above the maximum is possible when a KPI allows stretch.
   - Under `CLAMP` it is capped at the maximum, and the result says so.
   - Under `REJECT` the result is BLOCKED.
   - Example: 112 becomes 100 under CLAMP, and is refused under REJECT.
3. **Round** to the policy's precision, by its rounding mode. The **unrounded** score is kept exactly. Example: a tie at 74.125 gives 74.13 under HALF_UP, 74.12 under HALF_EVEN and FLOOR, and 74.13 under CEIL.
4. **Grade** on the unrounded or the rounded score, as the policy says. Example: 89.995 grades B on the unrounded score, but A on the rounded 90.00.

**Intermediate precision.** Normalized values, contributions, and plan, segment and period scores are held to 10 decimal places, half-even. This is far finer than any policy's precision, and it removes the last-digit noise of division. Without it, 40 would be stored as 40.00000000000000002.

> "intermediate values are kept to 10 places, free of division noise (no 40.00000000000000002)"

## 2. Prorating

### 2.1 Segments

Task 06 splits a period into **segments** wherever the person's plan changes: a joiner's first day, a transfer, a responsibility starting or ending, or a template version change. Each segment is calculated on its own: its own plan, policy, data window and targets.

### 2.2 Which targets are prorated

Only **additive** KPIs have their targets prorated. A KPI is additive when its formula is built only from:
- sums, counts and distinct counts;
- metrics declared additive with SUM aggregation;
- additions and subtractions of such terms.

**Ratios, averages, percentages and latest values are never prorated.** Their targets mean the same over ten days as over thirty.

Additional conditions:
- Only FIXED and threshold targets are prorated. Other target types say why they aren't.
- The template must allow it (`periodRules.prorate = BY_DAYS`).
- The prorated target is target × share. For example, 100 calls × 0.5 = 50.

**Examples from the suite:**

> "Sales half: counted targets prorated to half (calls 40/50 → 8 × 6 = 48; deals 3/5 → 6 × 4 = 24): 72"
> "Marketing half: ratio targets never prorated (CPL 250 vs 250, CPQL 500 vs 500): 100"

The result page shows a prorated target as "prorated: × 0.5 of the period". The KPI's explanation gives the original target.

### 2.3 Combining segments

period score = Σ (segment score × eligible days) ÷ Σ eligible days of the scored segments

> "…combined by calendar days (72 × 15 + 100 × 15) ÷ 30 = 86, and the person is in both departments' scope"

| Case | Prorating |
|---|---|
| Joiners | A one-segment period from the joining day; additive targets scale with it. Example: "the joiner from the 16th: one 15-day segment, targets halved (calls 40/50, deals 5/5): 88". |
| Transfers | One segment per side, each with its own plan, combined by days. Each department sees only its own days (TASK-007 §9). |
| Multiple responsibilities | Allocation within a segment (§1.3); the days are not split. |
| Mid-period plan changes | New segment. |
| Too short | A segment below the template's minimum days is not scored, and its days don't count. |

### 2.4 Calendar days or working days

The basis is chosen per run, defaulting to **calendar days**.

**Working days** count weekdays from the configured weekend. No holiday calendar exists (DEP-27), so a run prorated by working days is **PROVISIONAL** and says why. It can't be official until a holiday calendar exists.

> "prorating by working days without a holiday calendar: PROVISIONAL, saying why (DEP-27)"

## 3. Official eligibility

**Calculation success and official eligibility are separate decisions.** A result can be CALCULATED and still monitoring-only. Each result stores `official.eligible` and every reason that holds it back. The UI lists those reasons under "Not officially eligible".

A result is **officially eligible** only if **all** of the following hold:

| # | Condition | What fails it today |
|---|---|---|
| 1 | The calculation is CALCULATED (not provisional, incomplete, blocked or failed) | Provisional plans, doubtful data, working-day prorating, missing data |
| 2 | It is a period-end calculation | Live monitoring is never official |
| 3 | The period has ended, in the period's time zone, at the run's "known at" | Running a period still in progress |
| 4 | A group policy is published | No policy is published (DEP-10): the built-in defaults are preview-only |
| 5 | No global blocker | **DEP-06**: frozen organization snapshots are verified on isolated data only. Also when no HRMS sync is recorded, or the snapshot carries warnings. |
| 6 | Every scored KPI is officially eligible itself (Task 05: verified sources, complete coverage, verified currency…) | Any KPI on data that can't be official |
| 7 | The template's requirements hold: enough of the weight has usable data (`minWeightWithDataPercent`, 100% by default), and every mandatory KPI has data (`mandatoryNeedData`, true by default) | Missing data, even when redistributed |

**Today condition 5 alone keeps every result monitoring-only**, whatever its data:

> "every result stays monitoring-only while DEP-06 isn't verified in production"
> "…and while no HRMS sync is recorded, the organization snapshot's warning is a blocker too"

The suite proves the official path on isolated data only. It records an HRMS sync and declares `DPMS_DEP06_VERIFIED=yes`, which no deployment sets:

> "with the blockers resolved (isolated test only), a calculated result in an ended period is officially eligible"
> "an incomplete one still isn't (the template needs every mandatory KPI and all the weight)"
> "live monitoring of December reads up to today and is never official"

**What eligibility does not do.** Eligibility is a flag and its reasons. Nothing in Task 07 consumes it: there is no scorecard, report card, approval, incentive or payroll. Later tasks decide what an eligible result feeds.
