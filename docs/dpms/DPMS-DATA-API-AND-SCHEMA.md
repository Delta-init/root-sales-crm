# DPMS data source engine: database and API reference (Tasks 04A and 04B)

Every route is under `/api/v1/dpms` and needs a Root session and the DPMS permission shown.

- **Scope.** Authorization is checked against the source's scope (company or group) and, for values, against the reader's grants, as a database filter.
- **Errors** are `{ success: false, message, problems? }`. Common status codes:
  - 403 permission;
  - 404 not found or outside scope;
  - 409 conflict or state;
  - 422 invalid.
- **Audit.** Every change is audited, with a reason where marked "reason".

## Collections

| Collection | Holds | Key indexes and rules |
|---|---|---|
| `dpms_data_sources` | Source registry: adapter, settings (no secrets), scope, sync settings, cursor, credential reference and binding | unique `{tenant, code}`; unique `one_source_per_credential` |
| `dpms_data_source_versions` | Every saved state of a source, with who and why | unique `{tenant, source, version}` |
| `dpms_metric_versions` | Metric definitions, versioned and effective-dated, with `sourcePrecedence` | `one_draft_per_metric`; `one_live_per_metric`; published versions immutable |
| `dpms_source_identities` | External id → HRMS employee, effective-dated, PROPOSED or VERIFIED | `one_live_identity_per_start`; changes under a mapping lock |
| `dpms_source_org_maps` | External branch, brand, team… → DPMS unit or company | `one_live_org_map_per_start` |
| `dpms_campaign_owners` | Ad account or campaign → owning employee, department or company | `one_live_owner_per_start` |
| `dpms_currencies` | Currencies and their minor units; `verified` by a second person | unique `{tenant, code}` |
| `dpms_exchange_rates` | Reporting-currency units per unit, effective-dated | `one_rate_per_day` (ACTIVE) |
| `dpms_data_settings` | Reporting currency, weekends per company | unique `{tenant}` |
| `dpms_collection_batches` | Each collection, upload or entry. Holds: status, readiness and reasons, counts (including withdrawn), reconciliation, `metricCoverage[]`, `lockToken`, `heartbeatAt`, `cursorCandidate`, `commitSeq`, `committedAt`, `promotedAt` | `one_running_batch_per_source`; `one_batch_per_commit` |
| `dpms_observations` | Standardised values with lineage. Holds: quality, `state` (STAGED, COMMITTED, DISCARDED), `revision`, `commitSeq`, `supersededAtSeq`, `businessKey`, `subject` (the reduced source record, without email or label), `dimensions` (branch, brand, business unit, ad account, campaign, platform, sales owner) | `visible_by_metric_day`, `visible_by_company`, `by_department`, `record_history`, `business_event`. Values are immutable; only the sequence fields are set, once. No deletes. |
| `dpms_data_exceptions` | Records set aside: kind, message, normalised record (never the raw payload), status and resolution | `{tenant, status, kind, createdAt}`; `{tenant, batch, status}` |
| `dpms_commit_state` | `lastSeq`, `visibleSeq`, and `claims[]` (each sequence number and its batch, until visible) | unique `{tenant}`; never deleted |
| `dpms_mapping_locks` | Short locks around a mapping key and the commit materialiser | expires after 60 s |
| `dpms_alert_rules` | Kind, source (or every source), threshold, recipients, cool-down, active, revision | `{tenant, active}` |
| `dpms_alerts` | Alerts raised: message, recipients, transport, delivered, delivery error | `{tenant, rule, source, raisedAt}` |

**Visibility rule.** A row is visible at sequence S when all of these hold:
- `state = COMMITTED`;
- `commitSeq ≤ S`;
- `supersededAtSeq` is empty or `> S`.

**Official rule.** A row is official when all of these hold:
- it is visible;
- its quality is VALID or ZERO;
- its batch's coverage of the metric isn't INCOMPLETE;
- no copy of the same business event outranks it. The ranking is metric precedence, then the latest commit, then the earliest row.

## Routes

### Sources and collection

| Method and path | Permission | What it does |
|---|---|---|
| `GET /data/overview` | datasource.view | Counts, quality, coverage gaps, adapters (with contract versions) |
| `GET /data/sources` · `GET /data/sources/:id` | datasource.view | Sources (with credential binding status) and version history |
| `POST /data/sources` · `PUT /data/sources/:id` | datasource.manage | Register, or save a new version. Reason required; `expectedRevision` on edit. Moving a destination sets the binding to `REBIND_REQUIRED`. |
| `POST /data/sources/:id/status` | datasource.manage | draft → active, paused or retired (reason) |
| `PUT /data/sources/:id/credential` | datasource.credentials | Bind a `DPMS_CRED_*` reference to this source, adapter contract and destinations (reason). Values are refused. |
| `POST /data/sources/:id/test` | datasource.manage | Connection test |
| `POST /data/sources/:id/collect` | datasource.sync | `{mode: INCREMENTAL, FULL, BACKFILL (from, to) or REPLAY (from)}`. Answers 202 with the batch. |
| `POST /data/sources/:id/preview` | datasource.sync | `{csv}` or `{xlsxBase64}`, or nothing for a pull source's first page. Up to 50 records, normalised, **nothing stored**. |
| `POST /data/sources/:id/import` | datasource.sync | `{fileName, csv}`: CSV in the template or the source's column mapping (body up to 8 MB on this route) |
| `POST /data/sources/:id/import-excel` | datasource.sync | `{fileName, xlsxBase64}` |
| `POST /data/sources/:id/manual` | datasource.sync | `{records: [...]}`, 1 to 500 |
| `POST /data/sources/:id/reattribute` | data.approve (and datasource.sync on the source) | `{from, to, reason}`: re-place committed values with the mappings in force now |

### Batches, coverage and exceptions

| Method and path | Permission | What it does |
|---|---|---|
| `GET /data/batches` | datasource.view | `?source=&readiness=&mode=IMPORT,MANUAL&limit=` |
| `GET /data/batches/:id` | datasource.view | The batch, its exceptions, and its values (scoped; with a count of those outside the reader's access) |
| `POST /data/batches/:id/verify` · `/reject` | data.approve | Reason required. Not by the uploader, nor someone whose own figures are in it. Rejecting closes the batch's open exceptions. |
| `POST /data/batches/:id/reprocess` | datasource.sync | Place set-aside records again with the current mappings |
| `POST /data/batches/:id/coverage/:metric/accept` | data.approve | Accept an INCOMPLETE metric's gap (reason of 10+ characters; not the starter) |
| `GET /data/exceptions` · `POST /data/exceptions/:id/ignore` | datasource.view · data.approve | List and decide |
| `GET /data/coverage` | datasource.view | Per source and metric: received, placed, excluded (reasons), waiting, eligibility |

### Values

| Method and path | Permission | What it does |
|---|---|---|
| `GET /data/observations` | data.view | Filters: `metric, source, company, batch, quality, campaign, from, to`; `view=visible\|staged\|all`; `official=true`; `asOfSeq`. Paging: `limit` (≤ 500), `cursor` → `{items, total, nextCursor, asOfSeq, shadowedOnPage}`. Each item says `visible, coverage, shadowedBy, official, whyNotOfficial`. |
| `GET /data/observations/:id/history` | data.view | Every revision of the record |
| `GET /data/observations/:id/lineage` | data.view | Source and its version, metric version, identity mapping, assignment, exchange rate, batch and commit, revisions, the same event elsewhere |
| `GET /data/aggregate` | data.view | `?metric=&groupBy=none\|day\|month\|company\|department\|entity\|campaign\|account\|platform\|platformCampaign\|source\|quality&official=&from=&to=&company=&source=&asOfSeq=` → each group's value with `rows`, `missing` and `copiesRemoved`, plus `rowsRead` and `asOfSeq` |
| `GET /data/snapshot` | data.view | `visibleSeq`, `lastSeq`, pending commits, and the snapshot contract |

### Readiness and alerts

| Method and path | Permission | What it does |
|---|---|---|
| `GET /data/readiness` | datasource.view | Integration readiness matrix (16 systems; the reader's sources only) |
| `GET /data/marketing-readiness?from=&to=` | data.view | CPL and CPQL input readiness per platform and campaign (no values computed) |
| `GET /data/alert-rules` · `POST /data/alert-rules` · `PUT /data/alert-rules/:id` | datasource.view · datasource.manage | Rules (reason required on save). A group-wide rule needs group permission. |
| `GET /data/alerts` | datasource.view | Alerts raised, with delivery outcome |

### Registries (unchanged from 04A unless noted)

- **Metrics:** `GET/POST /data/metrics`, `PUT /data/metrics/:id`, `POST /data/metrics/:id/publish|retire`, `DELETE /data/metrics/:id` (a draft). `sourcePrecedence` was added.
- **Mappings:** `GET /data/mappings/:kind`, `POST /data/mappings/identity|org|campaign`, `POST /data/mappings/:kind/:id/verify|close`. Mapping changes now take a lock.
- **Currency:** `GET /data/currency`, `POST /data/currency/currencies`, `POST /data/currency/currencies/:code/verify` (new; by someone other than the person who added it), `POST /data/currency/rates`, `POST /data/currency/rates/:id/withdraw`, `PUT /data/currency/weekend`.

## For later tasks (server-side)

- `officialObservations({metric, from, to, company?, asOfSeq?})`: every official row, no limit, one per business event.
- `aggregate(null, {...})`: totals with the same rules and filters.

A scorecard must record the `asOfSeq` it read at (DEP-11).
