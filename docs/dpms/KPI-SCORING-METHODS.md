# DPMS KPI targets and scoring methods

## 1. Targets

A KPI version carries its **default** target. Overrides for an employee, team, department, company or template will come from assignments (Task 06). The resolver already asks for them in that order, and says where its target came from (`DEFAULT` or `OVERRIDE_<layer>`).

| Type | Fields | Direction | Notes |
|---|---|---|---|
| FIXED | value | any | |
| PERCENTAGE | value (%) | any | Above 1000% is refused as a likely mistake |
| MIN_THRESHOLD | value | higher | |
| MAX_THRESHOLD | value | lower | |
| RANGE | min < max | within range | Measured against the range |
| ZERO_TOLERANCE | — | lower | The target is zero: any occurrence misses it |
| PERIOD_BASED | periods[] (YYYY, YYYY-MM, YYYY-Qn, YYYY-Hn), default | any | The most specific period wins: month, then quarter, then half, then year, then the default |
| FORMULA | formula | any | Built like a KPI formula; can't refer to the target |
| WORKING_DAY_ADJUSTED | perWorkingDay | any | perWorkingDay × working days. **PROVISIONAL**: working days count weekends only until an authoritative holiday calendar exists (DEP-27). |

Targets can't be negative. A direction that contradicts the type is refused.

## 2. Scoring methods

Every method gives points between the KPI's `minPoints` (≥ 0) and `maxPoints`.

| Method | How it scores |
|---|---|
| A. PROPORTIONAL | maxPoints × achievement % ÷ 100. A zero actual against a lower-is-better target gets full points. |
| B. SLABS | The slab containing the basis value (achievement % by default, or the KPI's value) gives its points |
| C. PASS_FAIL | Target met: maxPoints; otherwise minPoints. Higher: ≥ target. Lower: ≤ target. Range: inside. Zero tolerance: ≤ 0. |
| D. RANGE | Inside the range: maxPoints. Outside: minPoints (ZERO), or falling linearly to zero over `tolerance` (LINEAR) |
| E. THRESHOLD | Beyond the threshold: minPoints; at the target: maxPoints; proportional between. Works for lower-is-better values too (e.g. late minutes). |
| F. CONDITIONAL | Rules (`value` or `achievement` compared with a number, all conditions true) choose a sub-scoring; otherwise the default. Nesting is limited to 2 levels. |
| G. MANUAL | An assessor's points (0 to max) count only once a **different** person verifies them. Until then: AWAITING_VERIFICATION. Self-verification is INVALID. |
| H. CHECKLIST | The points of the items done (they must add up to the maximum). A missing mandatory item gives minPoints (configurable). |
| I. COMPOSITE | Σ weight% × (component points ÷ component max) × maxPoints, over **published** KPIs whose weights add to 100%. A component without a score leaves the composite without one. |

**If a formula's root is an achievement**, its result *is* the achievement used for scoring. It is never measured against the target a second time.

## 3. Common rules

- **Maximum and minimum:** the maximum is above zero; the minimum is at least zero and below the maximum. Points are never negative.
- **Overachievement:**
  - `CAP` (default): never above the maximum.
  - `STRETCH`: up to `stretchCapPercent` of the maximum (above 100%, at most 150%). It is allowed only with an `aboveMaxAuthorization` reference to the policy decision that allows it. Without one it is refused when building.
- **Precision and rounding:**
  - default to the published Task 02 policy (`scoring.precision`, `scoring.rounding`), or the policy defaults before a policy is published (2 places, HALF_UP);
  - a KPI may set its own: 0–6 places, HALF_UP, HALF_EVEN, FLOOR or CEIL;
  - unrounded points are kept alongside rounded ones.
- **Missing results** score nothing: no points, never zero points, with their state.
- **Explanation:** every score lists its steps (achievement, slab, caps, rounding and the policy cited).

## 4. Slab validation

Every possible value must fall in exactly one slab. When building, these are refused:
- a gap between two slabs;
- an overlap;
- a boundary in two slabs (both inclusive) or in none (both exclusive);
- a slab that starts after it ends;
- a single-value slab not inclusive at both ends;
- no slab from the lowest value (values below the first slab, or zero excluded);
- an upper limit on the last slab (values above it have no slab);
- points above the possible maximum (including the stretch cap), negative points, or points below the minimum.

The checks cover each case, and boundaries are tested exactly: 49.99 → slab 1, 50 → slab 2 (inclusive), 89.99 → slab 2, 90 → slab 3.
