# DPMS Task 04A: correction report (review items A1–A11)

**Status:** every correction is built and verified on isolated test data, as part of Task 04B. Nothing was connected to a production system, and DPMS is not deployed.

Each item below gives the problem the review found, what changed, and the checks that verify it. Check names are the labels printed by the suites:
- `check:dpms-data` (Task 04A suite, updated for the new semantics);
- `check:dpms-data04b` (new, Task 04B);
- `check:dpms-data-scale` (new, 100,000 observations).

The evidence files are `TASK-004B-TEST-EVIDENCE.txt` and `TASK-004B-SCALE-EVIDENCE.txt`.

---

## A1. The 2,000-row in-memory limit is gone

**Problem.**
- Reads loaded up to 2,000 rows and filtered access in memory, so a larger result was silently cut.
- `officialObservations()` returned at most that many rows.

**Fix.**
- **Scope is a database filter.** `scopeFilter(acc, permission)` turns a person's grants (and the units under them, with full history) into one MongoDB filter. Rows outside it never leave the database.
- **Lists are paginated by cursor.** `listObservations` takes `limit` (at most 500) and `cursor`, and returns `nextCursor` and the total on the first page.
- **Totals are computed in the database.** `aggregate()` applies each metric's own rule (sum, average, minimum, maximum, latest, ratio of sums) in a MongoDB aggregation.
  - Money is summed in integer minor units of the reporting currency.
  - A ratio is computed exactly from the summed numerator and denominator.
  - The answer states `rowsRead` and the commit sequence it read at.
- **Official rows have no limit.** `officialObservations()` returns every official row.
- **Indexes.** New indexes support these reads: `visible_by_metric_day`, `visible_by_company`, `by_department`, `record_history` and `business_event`. The 04A unique index `one_current_per_record` was dropped; visibility is now by commit sequence (A3).

**Evidence.**
- 04B suite, A1:
  - a 2,600-row official total is exact;
  - `officialObservations` returns all 2,600;
  - pagination visits every row once (6 pages of 500);
  - a Bangalore reader's total covers Bangalore rows only;
  - grouped totals add up to the whole.
- Scale suite: 100,000 observations.
  - Totals by company and by month are exact.
  - 100,000 official rows are returned.
  - Pagination walks 200 pages of 500.
  - A company reader's total is isolated to that company.
- 04A suite: "a Sales reader sees Sales figures only (no Bangalore), filtered in the database".

**Can an official calculation silently truncate?** No:
- nothing in the official path has a row limit;
- every total reports how many rows it read;
- the scale suite checks that the official row count equals the number of distinct business events visible.

## A2. Deletions and withdrawals at the source

**Problem.** A record deleted at the source stayed current in DPMS forever.

**Fix.** There are two ways a record is withdrawn. In both, the withdrawal is a new revision with quality `WITHDRAWN`, so it never counts; the old revision is kept, superseded.
- **Tombstones.** An adapter can send a record with `status: "deleted"`.
- **Authoritative full snapshots.** An adapter that declares `authoritativeSnapshot` (demo, Root lead traffic, CRM leads) withdraws what a FULL collection no longer contains. This happens only when the collection is COMPLETE and reconciled with the source's count.
  - An incomplete, failed or unreconciled collection is never read as deletion.
  - Incremental collections never withdraw by absence.

**Evidence.** 04B suite, A2:
- a tombstone withdraws as a new revision, and the old revision is kept;
- a FULL collection that failed withdraws nothing;
- a complete FULL snapshot withdraws exactly the missing record;
- an incremental collection never withdraws.

Scale suite: a full snapshot with 1% deleted (1,000 records) withdraws exactly those 1,000.

## A3. Atomic visibility of promoted batches

**Problem.** Promotion updated rows one by one. A crash or a concurrent reader could see half a batch.

**Fix.** Rows are now made visible by commit sequence (`commit.ts`). A READY batch is committed in three steps:
1. **Number.** It takes the next commit sequence N.
   - The number and its claim (number plus batch) are written in one atomic update.
   - So the watermark can never pass a number whose batch hasn't been stamped yet. This race was found while writing the tests and closed.
2. **Materialise.** Each staged row gets `commitSeq = N`, and the row it replaces gets `supersededAtSeq = N`. Rows are never deleted.
3. **Watermark.** The watermark `visibleSeq` moves to N in one atomic update, once every commit up to N is materialised.

**What readers see.** A reader at S sees `commitSeq ≤ S` and (`supersededAtSeq` empty or `> S`).
- Before step 3, nothing of the batch is visible and everything it replaces still is.
- After step 3, all of it is.

**Recovery.** `recoverCommits()` is idempotent and runs on every server start (worker or not) and on each worker tick. It finishes interrupted commits in sequence order. Materialisation holds a short lock, so two processes never materialise at once.

**Migration.** `dpms:migrate` moves Task 04A's CURRENT and SUPERSEDED rows onto commit sequences, in promotion order. It ran on the local copy: 16 values in 1 batch.

**Evidence.** 04B suite, A3:
- a simulated crash after 150 row writes leaves the batch committed but not materialised;
- official readers still see exactly the previous state, and the half-written rows are invisible;
- recovery makes everything visible at once, and is idempotent;
- 35 concurrent official reads during a 2,000-row commit each saw the old or the new total, never a mix.

Scale suite:
- a 20,000-correction batch crashed mid-promotion, and readers saw the previous state exactly;
- after recovery, every correction was visible at once;
- 5 concurrent reads during a 50,000-row collection saw only whole states.

## A4. Cursor advancement and recovery

**Problem.** The incremental cursor moved at the end of any complete collection, even one that never became ready. Its records were then skipped for good.

**Fix.**
- **The cursor follows the commit.** A batch records `cursorCandidate`; the source's cursor moves to it only when the watermark passes the batch's commit. Unresolved, rejected, failed or interrupted batches never move it, so the next collection reads their records again.
- **Look-back.** Incremental reads start `lookbackMinutes` (default 60) before the cursor, so records sharing a timestamp, or from clocks that disagree, aren't missed. Repeats are recognised as unchanged.
- **Replay.** `REPLAY` mode re-reads everything changed since a given day, whatever the cursor. It is safe to repeat.
- **Recovery.** A collection whose worker stopped heart-beating is closed and fenced (A7). Its staged rows are discarded and its exceptions closed.
- **Rejection closes exceptions.** Rejecting a batch now also closes its open exceptions with the reason. This was found during the local demo: open exceptions of rejected batches kept counting in the overview and in alerts.

**Evidence.**
- 04B suite, A4:
  - a READY batch moves the cursor; an unresolved one doesn't; nor does a rejected one;
  - rejecting closes the batch's exceptions;
  - the next collection reads the record again, and it counts;
  - an interrupted collection is closed by recovery and the cursor stays;
  - `REPLAY` brings in a late record and recognises the rest as unchanged.
- 04A suite (updated):
  - "A4: a batch that never became ready doesn't move the cursor";
  - "A4: …and b4's records weren't lost".
  - In 04A this exact case (a batch that failed reconciliation) skipped its records.
- Scale suite: a batch that can't be ready leaves the cursor; nothing is lost.

## A5. Collection readiness, metric coverage and eligibility are separate

**Problem.** Ignoring an exception made the batch READY, and every value in it then counted as complete.

**Fix.**
- **Coverage per metric.** Each batch records, for each metric, what was received, placed and excluded, and why (`metricCoverage`).
- **Gaps hold values back.** A metric with excluded records is `INCOMPLETE`. Its values don't count officially, even in a READY batch, until a person with `data.approve` accepts the gap with a reason of at least 10 characters. That person can't be whoever started the batch. The batch's readiness reasons say so.
- **The coverage screen.** It shows, per source and metric, what was received, placed and excluded (with reasons), what is waiting, and whether the metric is eligible for official use.
- **The data explorer and lineage.** They say for each value whether it counts, and why not: not committed, replaced, its quality, a coverage gap not accepted, or a more trusted copy of the same event.

**Evidence.**
- 04B suite, A5:
  - ignoring makes the batch READY, but coverage stays INCOMPLETE (2 received, 1 placed, 1 excluded) and nothing is official;
  - the starter can't accept; an approver can, and the value then counts.
- 04A suite: excluded counts and reasons are recorded, and only the accepted metric's coverage changes.
  - This check found a real bug: the positional update accepted the wrong metric.
- The marketing demo accepts Google's quarantined spend gap explicitly.

## A6. Immutable revisions and the data snapshot contract

**Fix.**
- **The contract.** A published result (a future scorecard) records the commit sequence S it read at. Reading at S again (`asOfSeq`) returns exactly the same rows, whatever is corrected, withdrawn or re-attributed later, because corrections commit at higher sequences.
- **Rows don't change.** Observation values are immutable (writes are refused); only the sequence fields are set, once.
- **Where it is exposed.** `GET /data/snapshot` gives the current `visibleSeq`, `lastSeq` and pending commits. `asOfSeq` is accepted by the explorer, the totals and `officialObservations`.

**Evidence.**
- 04B suite, A6: a correction changes the current total, while reading at the earlier sequence gives the earlier total exactly.
- 04B suite, A10: after re-attribution, the earlier snapshot still credits the original person.
- Scale suite: the earlier snapshot reads the same total after 20,000 corrections.

## A7. Leases, heartbeat and fencing

**Problem.** A collection running longer than 15 minutes was treated as abandoned, so a second worker could start alongside it.

**Fix.**
- **Heartbeat.** A running collection renews its heartbeat every `DPMS_HEARTBEAT_MS` (30 s) on a timer, whatever it is doing.
- **Stale means no heartbeat.** It is stale only when the heartbeat stops for `DPMS_LOCK_STALE_MS` (5 minutes), however long it has run.
- **Fencing.** A takeover gives the batch a new lock token. Every write by a collection is conditional on its token, so a fenced-off worker's writes change nothing, and it stops (`FencedError`).

**Evidence.** 04B suite, A7, with the timings scaled down (heartbeat 100 ms, stale 700 ms):
- a collection running about 3 times longer than the stale limit keeps its lock;
- a concurrent start is refused (409), and the long one completes READY;
- a batch with a stopped heartbeat is taken over, and the old worker's token no longer matches.

The behaviour depends only on the ratio of heartbeat to stale limit, not on absolute time.

## A8. Credentials bound to source, destination and adapter contract

**Problem.** Changing a source's settings could redirect its credential to another server.

**Fix.**
- **Binding.** Saving a credential reference binds it to the source, the adapter, the adapter's contract version, and the exact destinations its settings point at.
- **Rebinding.** A settings change that moves a destination marks the binding `REBIND_REQUIRED`. Nothing is sent until the credentials holder (`datasource.credentials`) binds it again.
- **One credential, one source.** This is enforced by a unique index.
- **Credential schemes.** The network helper gained the estate's real schemes:
  - a named secret header, for example `x-portal-secret`;
  - Delta HMAC signing (`X-Delta-*`), the same canonical form as Root's HRMS client.
- **Database adapters.** The credential is a connection string. It is used only if its host is the one the source names and is on `DPMS_SOURCE_DB_ALLOWLIST`.

**Evidence.** 04B suite, A8:
- binding records the contract and destination;
- moving the destination requires rebinding, and until then 0 requests are sent;
- one credential, one source;
- rebinding restores collection;
- a source manager can't bind.

The HRMS fixture also refuses a wrong secret.

## A9. Cross-source business events and source-of-truth precedence

**Fix.**
- **Business keys.** A record can carry a business key: a tenant-salted SHA-256 of the event's identity. `businessKey()` and `phoneKey()` build it, so no phone number is stored in clear.
- **Precedence.** A metric can name `sourcePrecedence`, the most trusted source first.
- **Official reads.** They keep one row per business event: the most trusted source, then the latest commit, then the earliest row. The row-level "counts?" uses the same rule, made consistent during this work.
- **Reporting.** Duplicates removed are reported (`copiesRemoved`), not hidden.

**Evidence.**
- 04B suite, A9:
  - the same payment in CRM and Finance counts once, from Finance;
  - 2 payments, not 3, with the duplicate removed reported;
  - lineage says why the CRM copy doesn't count.
- Marketing demo: the same phone through two lead sheets counts once as a unique lead, and the same qualified phone in Delta and Draw counts once.
- Scale suite: 50,000 overlapping events from a second source; each event counted once, from the source of truth.

## A10. Concurrent mappings, overlapping dates, historical corrections

**Fix.**
- **Mapping lock.** Creating or verifying a mapping takes a short lock on its key (`dpms_mapping_locks`, expiring after 60 s). The overlap check and the write can't interleave.
- **Historical corrections.** `reattribute(source, from, to, reason)` re-places a source's committed values for a range of days with the mappings in force now.
  - Values whose person, unit or company changes become new revisions in one batch.
  - That batch is judged and committed like any other.
  - Earlier snapshots keep the old attribution (A6).

**Evidence.** 04B suite, A10:
- six people mapping the same id at once: exactly one wins;
- overlapping dates are refused, adjoining dates are accepted;
- after correcting a wrong identity mapping, re-attribution moves March's values from Ali to Bea as 2 new revisions;
- the earlier snapshot still says Ali.

## A11. Task 04A report corrections

The Task 04A completion report said the changes were "not committed yet", and summarised regressions as "Pass" while listing two failing suites. Both are corrected in `TASK-004A-COMPLETION-REPORT.md` and `TASK-004A.md`:

- **Final verified 04A commit:** `d38a1fa` on root-sales-crm `main`. It holds the Task 02 review, Task 03 and Task 04A together (92 files), and was pushed on 17 Dec 2026. `MOBILE_PLAN.md` was deliberately left out (not DPMS work).
- **Regression summary at `d38a1fa`:**
  - 34 of 36 suites pass (2,599 checks).
  - commission-engine (165/167) and crm-commission (41/42) fail. These are the same Bangalore commission-plan checks that fail on code from before any DPMS work (`5360008`; DEP-09).
  - So the correct summary is "no new regressions", not "all pass".
