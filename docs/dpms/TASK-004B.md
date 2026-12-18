# DPMS Task 04B: data source engine corrections, working adapters and readiness (implementation documentation)

Task 04B has three parts:
- It completes the Task 04A review corrections (A1–A11; see [TASK-004A-CORRECTION-REPORT.md](TASK-004A-CORRECTION-REPORT.md)).
- It adds working adapters, demonstrated against isolated fixtures.
- It adds the Marketing data demo, alerts and the screens to operate the engine.

It **does not**:
- compute KPIs, CPL or CPQL;
- build scorecards;
- touch incentives or payroll;
- connect to or change any production system;
- deploy DPMS.

Related documents:
- [TASK-004B-COMPLETION-REPORT.md](TASK-004B-COMPLETION-REPORT.md)
- [TASK-004.md](TASK-004.md) (both parts)
- [DPMS-DATA-API-AND-SCHEMA.md](DPMS-DATA-API-AND-SCHEMA.md)
- [ADAPTER-DEVELOPMENT-GUIDE.md](ADAPTER-DEVELOPMENT-GUIDE.md)
- [METRIC-REGISTRY.md](METRIC-REGISTRY.md)
- [MARKETING-DEMO-RESULTS.md](MARKETING-DEMO-RESULTS.md)
- [TASK-004B-PERFORMANCE-RESULTS.md](TASK-004B-PERFORMANCE-RESULTS.md)
- [PRODUCTION-INTEGRATION-READINESS.md](PRODUCTION-INTEGRATION-READINESS.md)
- [DATA-TIME-AND-PRECISION-REVIEW.md](DATA-TIME-AND-PRECISION-REVIEW.md)
- [DEPENDENCY-REGISTER.md](DEPENDENCY-REGISTER.md)

Three reports stay in the review package, outside the repository, because they describe other systems' authentication, secrets handling or internal defects:
- the adapter contracts;
- the IT discovery;
- the Finance FX defect report.

---

## 1. How a value becomes official (after Task 04B)

1. **Collected.** An adapter turns source records into `RawRecord`s; the engine normalises each into an observation or sets it aside as an exception.
2. **Staged.** Rows wait in a batch with state `STAGED`. Nothing in a batch counts until the batch is READY.
3. **READY**, when every check passes:
   - the collection is COMPLETE;
   - it is reconciled with the source's count, where the source can count;
   - every exception is resolved, or ignored by an approver;
   - for uploads and hand entry, a second person has verified it.
4. **Committed** atomically under a commit sequence (A3). The cursor moves only now (A4).
5. **Official** when every rule holds:
   - visible at the reader's sequence;
   - quality VALID or ZERO;
   - its batch's coverage of the metric is COMPLETE or ACCEPTED (A5);
   - no more trusted source has the same business event (A9).

A value that isn't official says why, in the explorer and in its lineage.

## 2. What was built

### Engine (backend `services/dpms/data/`)

| File | What it does |
|---|---|
| `commit.ts` (new) | Commit sequences, atomic claims, materialisation, the watermark, recovery, legacy migration, and a crash simulation for the checks only |
| `sync.ts` | Batched staging with cached lookups; heartbeat and fencing; withdrawals; metric coverage; cursor candidates; replay; preview; re-attribution; recovery on start; closing exceptions on rejection |
| `query.ts` | Database-scoped filtering; cursor pagination; aggregation by metric rule with precedence; official rows without limit; lineage; coverage; snapshot |
| `registry.ts` | Credential binding and rebinding; currency verification by a second person; source precedence on metrics |
| `mappings.ts` | Mapping locks |
| `adapters.ts` | Auth schemes (bearer, named header, Delta HMAC); tombstones; business keys; Excel reader; column mapping |
| `adapters04b.ts` (new) | HRMS attendance, Root lead traffic, Sales CRM leads, Media ERP delivery spend, Finance expense lines |
| `alerts.ts` (new) | Alert rules, evaluation with cool-down, transport interface |
| `readiness.ts` (new) | Integration readiness matrix; Marketing CPL/CPQL input readiness |

### Screens (web, Data sources page)

New tabs:
- Data explorer (with totals and lineage)
- Source coverage
- Imports & verification (CSV and Excel import with preview, the verification queue, import history)
- Marketing readiness
- Integration readiness
- Alerts

Changes in existing places:
- **Source registry:** a connection and field-mapping editor (settings, column mapping, qualification rules, sync), credential binding status, and replay.
- **Synchronization history:** each batch's commit number and coverage per metric, with accepting a gap.
- **Overview:** visible values at the current commit, and coverage gaps.

The screens cover every item the brief listed:

| Asked for | Where |
|---|---|
| Connection configuration | Source registry → open a source → Connection and field mapping |
| Field mapping | Same editor (column mapping, CRM qualification rules); identity, organisation and campaign mappings in their tabs |
| Data preview | Imports & verification → Preview (nothing stored); `POST /sources/:id/preview` also previews a pull's first page |
| Data explorer | Data explorer |
| Manual observations | Source registry → a manual-entry source → Enter a figure |
| Verification workflow | Imports & verification → Waiting for verification; batch detail; accepting coverage gaps |
| CSV and Excel import | Imports & verification |
| Import history | Imports & verification → Import history |
| Data lineage | Data explorer → Lineage |
| Audit history | Audit history page (every action is audited); linked from lineage |
| Source coverage | Source coverage |
| Integration readiness | Integration readiness |

### Checks

| Script | Checks |
|---|---|
| `scripts/dpms-data-check.sh` (Task 04A, updated for the new semantics) | 212 |
| `scripts/dpms-data04b-check.sh` (new) | A1–A10, adapters, marketing, alerts, API |
| `scripts/dpms-data-scale-check.sh` (new) | 100,000 observations with timings |

## 3. Adapters

### Working adapters (fixture-tested)

None of these is connected to production.

| Adapter | Source | What it collects | Notes |
|---|---|---|---|
| `hrms-attendance` | HRMS `GET /api/v1/integrations/directory/attendance-day` (Delta HMAC) | `ATTENDANCE_DAYS` (1, 0.5, or not applicable), `WORKED_MINUTES` | Absence is never derived. A work day with no record is MISSING. HRMS "absent" is kept but INCOMPLETE, because HRMS exposes no holidays to confirm it. Leave, holiday and weekend are NOT_APPLICABLE. Employees are asked for by email, at most 200 per call, one day per call. |
| `root-lead-traffic` | Root's `trafficleads` collection (read-only, declared fields only) | `AD_LEADS_RECEIVED`, `AD_LEADS_UNIQUE` (business key = salted phone hash), `AD_LEADS_INVALID`, `AD_LEADS_DUPLICATE` | Scope rules choose destination CRMs (Bangalore refused) and exclude sheets (cold databases) and organic leads. Name, phone and email are never read. |
| `crm-leads` | A Sales CRM's `leads` collection, over a credential-bound read-only connection | `LEADS_QUALIFIED`, `LEADS_PENDING`, `LEADS_UNQUALIFIED`, `LEADS_DUPLICATE` | See the rules below. |
| `media-erp-marketing` | Media ERP `marketing_data` through a service endpoint (named-header auth) | `AD_SPEND_DELIVERED` | Native platform delivery spend. Platforms whose currency isn't trusted are quarantined (`currencyUnverified`). Google is quarantined because its fetcher labels all spend USD. The endpoint doesn't exist yet (blocked). |
| `finance-expenses` | Finance expense lines (named-header auth) | `FINANCE_AD_PAYMENTS` | For reconciliation only. Top-ups, funding requests and prepayments are NOT_APPLICABLE. The event-level endpoint doesn't exist yet (blocked). |
| `csv-file` | Upload | the DPMS template | Optional column mapping; second-person verification |
| `excel-file` | Upload (.xlsx) | first sheet in the template | Dependency-free reader; formulas refused, never evaluated; Excel serial dates converted after column mapping; limited to 5 MB, 50 MB unpacked and 5,000 rows |
| `manual-entry` | Typed in | any metric | Second-person verification |

**`crm-leads` rules:**
- Qualification is by approved, versioned rules: `qualifiedResponses`, `qualifiedStatuses`, `unqualifiedStatuses`, `duplicateStatuses`.
- Anything else is PENDING. Follow Up, MIA, callback, not connected, new and assigned can never be configured to qualify.
- The original acquisition cohort is kept: `originalCreatedAt`, because CRMs rewrite `createdAt` on hand-over.
- Marketing ownership comes from campaign mapping. The Sales assignee is kept apart as a dimension.
- Bangalore must be set to `marketingScope: exclude`.
- Cold-database lead sources are excluded.

### Contract-only or blocked

Contract-only: Bangalore CRM, Meta Ads (direct), Google Ads (direct), LMS, CS Portal.
Blocked: Finance ERP, Media ERP, IT systems.

The readiness matrix and its blockers are in [PRODUCTION-INTEGRATION-READINESS.md](PRODUCTION-INTEGRATION-READINESS.md) and on the Integration readiness screen.

## 4. Marketing demo

The results are in [MARKETING-DEMO-RESULTS.md](MARKETING-DEMO-RESULTS.md). In short:
- **Leads:** from the Delta, Draw and Remote CRMs and Root's lead traffic. Bangalore and uploaded cold databases are excluded by configurable scope rules.
- **Spend:**
  - platform delivered spend first;
  - verified manual spend as the fallback;
  - Finance payments only for reconciliation;
  - Google's unverified-currency spend quarantined.
- **Readiness:** CPL and CPQL input readiness is READY, PROVISIONAL (leads still pending qualification) or NOT_READY, with reasons. Nothing is divided or scored.

## 5. Alerts

- **Rules.** Each rule has a kind, a source (or every source), a threshold, recipients and a cool-down. The kinds are:
  - FRESHNESS: hours without ready data;
  - OPEN_EXCEPTIONS: a count;
  - BATCH_NOT_READY: hours;
  - COVERAGE_INCOMPLETE: hours.
- **Evaluation** runs on each worker tick. It raises each breach once per cool-down and hands it to the transport.
- **Transport.**
  - The default transport keeps alerts in DPMS (outbox); no mail is sent.
  - The checks install an isolated fixture transport.
  - A failed delivery is recorded with its error.
  - A mail transport needs approval (DEP-30).

## 6. Configuration

| Variable | Meaning | Default |
|---|---|---|
| `DPMS_SOURCE_HOST_ALLOWLIST` | Origins DPMS may call | empty (nothing) |
| `DPMS_SOURCE_DB_ALLOWLIST` | Database hosts a source may open read-only | empty (nothing) |
| `DPMS_CRED_*` | Credentials, referenced by name and bound to one source | — |
| `DPMS_HEARTBEAT_MS` / `DPMS_LOCK_STALE_MS` | Collection lease timing | 30 s / 5 min |
| `DPMS_DATA_WORKER` | Scheduled collection and alert evaluation | off |

Recovery of interrupted commits and collections runs on every server start, whether the worker is on or off.

## 7. Migration

`npm run dpms:migrate -- --apply` (idempotent):
- creates the new collections;
- drops the obsolete `one_current_per_record` index;
- moves Task 04A's CURRENT and SUPERSEDED rows onto commit sequences;
- marks existing currencies as verified (they were the 04A defaults).

It has been run on local and test databases only.
