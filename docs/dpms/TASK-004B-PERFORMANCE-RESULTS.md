# DPMS Task 04B: performance and scalability results

**Setup:**
- `check:dpms-data-scale` against a scratch MongoDB 8 (standalone) on an Apple-silicon laptop;
- a stand-in source on 127.0.0.1;
- 200 synthetic people in 2 companies.

The timings come from one run (18 Dec 2026) and include the stand-in's HTTP time. They are indicative, not a production benchmark. Raw output: `TASK-004B-SCALE-EVIDENCE.txt`.

## Results

| Operation | Volume | Time | Checked |
|---|---|---|---|
| Collect, normalise, stage and commit | 100,000 observations, 1,000 a page | 20.6 s (~4,800 records/s) | Reconciled, READY, committed |
| Official total (database aggregation with precedence) | 100,000 rows | 2.3 s | Exact |
| Official totals by company / by month | 100,000 rows | 2.3 s / 2.2 s | Groups add up to the whole |
| All official rows for later tasks (no limit) | 100,000 rows | 3.5 s | Every row returned |
| Walk every row with cursor pagination | 200 pages of 500 | 31.5 s (~157 ms a page) | Every row exactly once |
| A company reader's total (scope as a database filter) | ~50,000 of 100,000 | 0.85 s | Isolated to that company |
| A second source, overlapping events, with official reads running | 50,000 | 11.2 s | Each event counted once from the source of truth; concurrent reads saw whole states only; a duplicate start was refused (409) |
| Corrections batch that crashes during promotion | 20,000 corrections | 5.2 s to the crash | Readers saw the previous state exactly |
| Recovery of the interrupted commit | 20,000 rows | 1.8 s | Everything visible at once; the earlier snapshot unchanged |
| Authoritative full snapshot with 1% deleted | 100,000 read, 1,000 withdrawn | 8.8 s | Exactly the 1,000 withdrawn |
| Incremental collection after a rejected batch | 2 records | 0.05 s | Nothing lost |

**Storage:**
- 171,003 rows: all revisions, both sources, withdrawals included.
- 211 MB of data and 27 MB of indexes: about 1.2 KB a row, of which the kept source subject (for re-attribution) is a large part.
- Process memory grew by 76 MB over the run; collection streams in pages and nothing loads a whole result set.

## Limits and what to watch

1. **Official aggregation is about 2.3 s per 100,000 rows.** It grows roughly linearly, because the precedence step sorts and groups every visible row of the metric. At a few million rows per metric a query would take tens of seconds.
   - Task 05 should read per period and company, which is already indexed.
   - Or store per-period snapshot totals keyed by commit sequence, for scorecards.
   - Metrics without `businessKey` rows could skip the precedence stage. This optimisation is not done.
2. **Collection throughput is about 4,800 records a second** on one process, with each page's lookups cached.
   - A full re-read of a large CRM (hundreds of thousands of leads with four metrics each) takes minutes.
   - Incremental collection with look-back is the normal path.
3. **Deep pagination** costs about 157 ms a page, because each page explains why its rows do or don't count. The explorer is for people, not for exporting; bulk export should use the server-side `officialObservations`.
4. **Storage** is about 1.2 KB a row. A year of daily attendance for 500 people (2 metrics) is about 365,000 rows, roughly 450 MB with revisions. That calls for a retention decision on `subject` and on DISCARDED rows before production.
5. **MongoDB was standalone**, with no replica set or transactions. Atomic visibility doesn't depend on transactions: it relies on single-document atomic updates of the commit state and on conditional writes.
