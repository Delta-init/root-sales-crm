# DPMS Task 04: Centralized Data Source Engine (consolidated)

Task 04 gives DPMS one controlled way to receive data from every other system. Later tasks (KPIs, scorecards) read only from here, never from the source systems directly.

| Part | What it delivered | Status |
|---|---|---|
| **04A: foundation** | Source registry, adapter framework and guards, identity, organisation and campaign mappings, metric registry, currency and rates, standard observations with lineage and revisions, collection batches with readiness, exceptions, CSV upload and hand entry, the Data Sources screens | Committed `d38a1fa` (17 Dec 2026). Reviewed; corrections A1–A11 requested. |
| **04B: corrections, adapters and readiness** | The 04A corrections, five fixture-tested adapters plus Excel, the Marketing data demo, alerts, coverage, lineage, explorer, imports and readiness screens, the 100,000-observation scale test | Built and verified on fixtures. Waiting for approval. |

## The rules that hold after Task 04

1. **No production system is connected.** Every adapter is tested against fixtures that mimic its contract. Switching a system on is a separate, approved step ([PRODUCTION-INTEGRATION-READINESS.md](PRODUCTION-INTEGRATION-READINESS.md)).
2. **Nothing counts until it is READY:** complete, reconciled, every exception decided, and verified by a second person for uploads and hand entry.
3. **Commits are atomic.** A batch becomes visible all at once under a commit sequence. Readers never see half a batch.
4. **Results are repeatable.** Reading at a commit sequence always returns the same rows. A scorecard will record the sequence it read at.
5. **Gaps are never filled silently.**
   - Missing stays missing.
   - A metric with excluded records isn't official until an approver accepts the gap.
   - Absences aren't derived without holidays.
   - Unverified currencies are quarantined.
6. **Nothing is lost or duplicated.**
   - The cursor moves only when a batch counts.
   - Deletions arrive as tombstones or through complete, reconciled snapshots.
   - The same business event counts once, from the most trusted source.
7. **Nothing is truncated.** Scope is a database filter; totals are computed in the database; official rows have no limit.
8. **Credentials stay bound.** A credential is bound to one source, its destinations and its adapter contract.
9. **Everything is traceable.** Each value shows where it came from, which mapping and assignment placed it, the rate that converted it, and its batch, commit and revisions. Every action is audited.

## Documents

| | |
|---|---|
| Implementation | [TASK-004A.md](TASK-004A.md), [TASK-004B.md](TASK-004B.md) |
| Reports | [TASK-004A-COMPLETION-REPORT.md](TASK-004A-COMPLETION-REPORT.md), [TASK-004A-CORRECTION-REPORT.md](TASK-004A-CORRECTION-REPORT.md), [TASK-004B-COMPLETION-REPORT.md](TASK-004B-COMPLETION-REPORT.md) |
| Reference | [DPMS-DATA-API-AND-SCHEMA.md](DPMS-DATA-API-AND-SCHEMA.md), [ADAPTER-DEVELOPMENT-GUIDE.md](ADAPTER-DEVELOPMENT-GUIDE.md), [METRIC-REGISTRY.md](METRIC-REGISTRY.md) |
| Results | [MARKETING-DEMO-RESULTS.md](MARKETING-DEMO-RESULTS.md), [TASK-004B-PERFORMANCE-RESULTS.md](TASK-004B-PERFORMANCE-RESULTS.md), [DATA-TIME-AND-PRECISION-REVIEW.md](DATA-TIME-AND-PRECISION-REVIEW.md) |
| Evidence | `TASK-004A-TEST-EVIDENCE.txt`, `TASK-004B-TEST-EVIDENCE.txt`, `TASK-004B-SCALE-EVIDENCE.txt`, `TASK-004B-REGRESSION-SUMMARY.txt` |
| Open items | [DEPENDENCY-REGISTER.md](DEPENDENCY-REGISTER.md) (DEP-18 to DEP-31 for Task 04) |

## What Task 05 can rely on (and what it can't yet)

**Can rely on:**
- `officialObservations()` and `aggregate()` with `asOfSeq`;
- metric versions;
- coverage and eligibility per metric.

**Can't rely on yet:**
- any real source data (every system needs DEP-18 or DEP-31 first);
- approved qualification rules (DEP-28);
- Finance revenue (DEP-26);
- attendance-based absence (DEP-27).
