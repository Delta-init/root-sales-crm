# DPMS Task 05: performance results

**Setup:**
- `check:dpms-kpi`, section 16, on a scratch MongoDB 8 (standalone) on an Apple-silicon laptop;
- a stand-in source on 127.0.0.1;
- 203 synthetic employees in 2 companies;
- 20,000 synthetic observations (spend and leads, keyed leads), collected through the real Task 04 engine;
- one run, 18 Dec 2026. The timings are indicative.

| Operation | Volume | Time | Checked |
|---|---|---|---|
| Collect and commit the observations (Task 04 engine) | 20,000 | 4.7 s | READY |
| One KPI at group level (CPL, recompute: spend and leads read with Task 04's official rules and precedence, then formula, target, score and eligibility) | over every row | 0.28 s | A value is produced; well under the 2 s check |
| Every employee's CPL in bulk (one database read per metric, grouped by employee, then 203 formula evaluations) | 203 people | 0.28 s | Every person evaluated |

**Context from the Task 04B scale suite**, rerun in this regression:
- official aggregation over 100,000 rows takes about 2.3 s;
- all 100,000 official rows can be read in about 3.5 s.

KPI inputs are filtered by metric, period and level in the database (indexes `visible_by_metric_day`, `visible_by_company`, `by_department`), so a KPI reads only its own metrics and period, not the whole store.

## Limits and what to watch

1. **Bulk evaluation** is one aggregation per metric for all entities, plus an in-memory formula evaluation per entity (microseconds each). Thousands of employees are expected to take a few seconds; not measured beyond 203.
2. **Precedence over large metric volumes** is the main cost (Task 04B: about 2.3 s per 100,000 rows of one metric). The scheduled engine (Task 07) should evaluate per period, and may keep snapshot totals per commit sequence.
3. **Deeply nested formulas** are bounded: at most 200 nodes and 5,000 evaluation steps, so no definition can make an evaluation run away.
4. **KPI references** are bounded to depth 5. Each reference is evaluated in the same pass.
