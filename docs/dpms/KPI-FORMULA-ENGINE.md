# DPMS KPI formula engine

## 1. A formula is a tree, never code

A formula is stored as a JSON expression tree, built with blocks in the formula builder.
- Nothing is parsed from text.
- No JavaScript, SQL or MongoDB expression is ever built from it.
- A formula can't reach a portal or a database: its only inputs are metrics, read by the engine from the Task 04 data engine.

| Node | Meaning |
|---|---|
| `{type:"metric", metric, agg}` | A metric from the registry. `agg` says how its rows combine for the period: see below. |
| `{type:"const", value, unit?, currency?}` | A number, a count, money in the reporting currency, a percent… |
| `{type:"op", op: add\|sub\|mul\|div, left, right}` | Arithmetic |
| `{type:"percent", numerator, denominator}` | numerator ÷ denominator × 100 |
| `{type:"ratio", numerator, denominator}` | numerator ÷ denominator |
| `{type:"fn", fn: sum\|avg\|min\|max, args[]}` | Over several expressions |
| `{type:"wavg", items:[{value, weight}]}` | Weighted average; negative weights are invalid |
| `{type:"if", cond, then, else}` | Conditional. `cond` is `cmp` (gt, gte, lt, lte, eq, ne), `and`, `or` or `not`. |
| `{type:"target"}` | The KPI's resolved target |
| `{type:"achievement", actual, target?}` | Achievement % by the KPI's direction: higher is actual ÷ target × 100; lower is target ÷ actual × 100 |
| `{type:"kpi", code}` | Another KPI's result (cycles are refused) |

Parentheses and nesting are the tree itself.

### Metric aggregation

| `agg` | Meaning | Allowed when |
|---|---|---|
| `DEFAULT` | The metric's own rule; for a ratio metric, the ratio of summed parts | Always |
| `SUM` | Total | The metric is additive |
| `AVG` | Average of rows | Not for ratio metrics |
| `MIN`, `MAX`, `LATEST` | Smallest, largest, latest | Always |
| `COUNT` | Official records | Always |
| `DISTINCT_COUNT` | Distinct business events | The metric is `businessKeyed` |
| `NUMERATOR`, `DENOMINATOR` | A ratio metric's summed parts | Ratio metrics |

Money is always combined in the reporting currency's minor units (Task 04), so money metrics are compatible with each other.

## 2. Validation (on every save, and live in the wizard)

- **Structure:** every operand present; known node types, operations and comparisons; constants are numbers.
- **References:** each metric exists in the registry, is live, and is readable at every level the KPI is assessed at. Each referenced KPI exists.
- **Units and currency:**
  - Units are dimension products (money¹·count⁻¹ is "money per count").
  - Addition, subtraction, comparison, `if` branches and `fn` arguments must agree.
  - Money × money is refused.
  - A money constant must be in the reporting currency.
  - A percentage compares like with like.
  - Percentages can't be summed.
  - The KPI's declared unit must match the formula's.
- **Aggregation compatibility:** as in the table above. The KPI's own aggregation rule is checked too (§4).
- **Division by zero:** a constant zero divisor is refused when building. At run time a zero denominator has no result (§3).
- **Circular dependencies:** KPI references are followed through other KPIs' formulas; a cycle is refused.
- **Limits:**
  - 200 nodes;
  - nesting depth 20;
  - 50 arguments per function;
  - KPI reference depth 5;
  - 5,000 evaluation steps.

## 3. Evaluation and result states

Evaluation is exact (decimal strings and BigInt; division to 18 places, rounded once) and explains every step.

Each value carries a state:

| State | Value? | Meaning |
|---|---|---|
| VALID | yes | Counts |
| ZERO | yes (0) | A genuine zero from valid data |
| MISSING | no | No data. **Never treated as zero.** |
| INCOMPLETE | yes or no | The data isn't complete |
| STALE | yes | Older than allowed |
| INVALID | no | Unusable data or input |
| NOT_APPLICABLE | no | No result, e.g. a **zero denominator** (never shown as 0) |
| INSUFFICIENT_SAMPLE | yes | Too few records for an official result |
| AWAITING_VERIFICATION | yes or no | Waits for a second person |
| PROVISIONAL | yes | Shown, but can't be official (e.g. a target without a holiday calendar) |
| BLOCKED | no | Can't be calculated (e.g. no target for the period) |

**How states combine:**
- Any operand without a value makes the result valueless, with the most serious state: BLOCKED, then INVALID, then MISSING, then NOT_APPLICABLE.
- Flagged states (awaiting verification, incomplete, stale, insufficient sample, provisional) carry through to the result.
- A condition on a missing value isn't decided as false: the result is missing.

## 4. Aggregation across levels

Per KPI, `aggregation.method`:

| Rule | Behaviour | Allowed for |
|---|---|---|
| `RECOMPUTE` (default) | The formula is evaluated on the level's combined inputs: the company's total spend ÷ the company's total leads | Everything |
| `SUM_OF_RESULTS` | People's results are added | Formulas that are sums and counts only (no division, percentage, average or achievement) |
| `WEIGHTED_AVERAGE` | People's results weighted by an additive metric | Any; the weight metric must be additive |
| `LATEST` / `NOT_AGGREGATABLE` | Not aggregated above employees | Any |

So company CPL or CPQL is never an average of employees' CPLs, and percentages are never summed. Grades are never averaged; that belongs to scorecards (Task 06) under the Task 02 policy.

Duplicate business events are removed before any sum: Task 04's precedence keeps one row per event.

## 5. Inputs from the data engine

`inputs.ts` reads each metric with one database aggregation per level and period, at a snapshot sequence:
- **official rows:** visible at the sequence, official quality, the batch's coverage of the metric not incomplete, one per business event;
- **excluded rows:** by quality;
- **staged rows:** awaiting readiness or verification;
- **batch coverage:** received and placed records, and accepted gaps;
- **freshness:** the last collection time.

With no official rows, an input is MISSING, or INVALID, INCOMPLETE or STALE if only such rows exist, or AWAITING_VERIFICATION if rows wait. It is never zero.

The read is scoped in the database to the user's grants, and can be grouped by entity (one query per metric for every person).
