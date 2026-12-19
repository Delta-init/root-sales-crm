# DPMS Task 07: performance results

**Setup:**
- `check:dpms-calc`, section 12, on a scratch MongoDB 8 (standalone) on an Apple-silicon laptop;
- 5,000 synthetic employees in 10 synthetic departments of one synthetic company, all on one template (TPL_SALES: deals and calls), plus the suite's named people;
- every 50th person joined mid-month (the 16th), so 100 people are prorated in the same run;
- 100,000 synthetic observations, spread over November 2026;
- one run, during the full regression, 19 Dec 2026, with the worker processing the run in chunks of 500;
- timings are indicative.

| Operation | Volume | Time | Checked |
|---|---|---|---|
| Seed people, organization records and identity mappings | 5,000 | 0.89 s | – |
| Collect and commit observations (Task 04 pipeline) | 100,000 rows | 38.8 s | batch READY, no reasons |
| Queue the run (scope resolved in the database, pins taken) | 5,000 entities | 0.04 s | – |
| **Calculate the run** (organization snapshot, plans, bulk inputs, scoring, results written per chunk, completion) | **5,000 employees** | **15.8 s (3.17 ms per employee)** | all 5,000 done; the 100 joiners prorated |
| A page of current results (latest completed run per entity, exact total, state counts) | 50 of 5,000 | 0.09 s | exact total 5,000 |
| Reproduce one stored result (in memory, from its pins) | 1 | 4.7 s | same hash |
| Read a run's results | 5,000 | 6 ms | 5,000 index keys for 5,000 documents |

**Memory:** peak RSS 779 MB, peak heap 191 MB, sampled every 100 ms during the run.

**Storage:**

| Collection | Documents | Size | Average | Indexes |
|---|---|---|---|---|
| `dpms_calc_results` | 5,058 | 22.2 MB | 4.6 KB | 7 (0.2 MB) |
| `dpms_calc_plans` | 5,030 | 16.7 MB | 3.5 KB | 3 (0.2 MB) |
| `dpms_observations` | 100,124 | 113.8 MB | 1.2 KB | 11 (9 MB) |

## How it scales

- **Inputs are read in bulk.** There is one aggregation per KPI version and window, grouped by employee, at the run's data sequence, shared by every entity of the run. An employee with no rows for a reference is read alone; that read can prove a genuine zero.
- **Plans are resolved per chunk.** One plan context per chunk of employees: their organization records, rules, templates, KPI versions and overrides, loaded once.
- **Results are written per chunk** and read by index. The current result per entity is a grouped read over completed runs' results.
- **Shared lookups are cached for the run:** KPI versions, templates, working days and additivity.

## Limits and what to watch

1. **Reproducing one result reads the whole period's inputs.** It reuses the run's bulk read, so the 4.7 s here is the aggregation over 100,000 rows, not the one person. It is acceptable for an audit action taken by hand. A per-entity read would make it constant-time if it ever needs to be faster.
2. **A result document is about 4.6 KB**: the full explanation, with every KPI's inputs and steps. A year of monthly runs for 5,000 people is about 280 MB of results, before recalculations, which add revisions and never replace them. Archiving superseded revisions is a decision for a later task, not taken here.
3. **The calculation is single-process.** One worker calculates one run. Several workers can share the queue safely (atomic claim and lease), but one run isn't split across workers.
4. **Collection dominates.** Committing 100,000 rows takes about 39 s (Task 04), more than twice the calculation.
5. **Not measured beyond 5,000 employees.** The real estate is smaller today.
