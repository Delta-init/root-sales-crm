# DPMS Task 04A: Centralized Data Source Engine, foundation (implementation documentation)

> **Status (updated in Task 04B, review item A11).**
> - Task 04A was committed and pushed as root-sales-crm commit **`d38a1fa`** (17 Dec 2026), together with the Task 02 review and Task 03.
> - Regressions at that commit: 34 of 36 suites pass; 2 suites fail identically on code from before DPMS (DEP-09). No new regressions.
> - Task 04B corrected parts of this design:
>   - promotion to CURRENT is replaced by commit sequences (A3);
>   - the 2,000-row in-memory reads are replaced by database filtering, pagination and aggregation (A1);
>   - the cursor moves only on commit (A4);
>   - coverage is separate from readiness (A5).
> - See [TASK-004A-CORRECTION-REPORT.md](TASK-004A-CORRECTION-REPORT.md) and [TASK-004B.md](TASK-004B.md). Statements below that these replace are kept as the 04A record.

Task 04A builds the engine through which every future KPI will get its data. It covers:

- one registry of sources;
- one adapter framework;
- one set of verified mappings from other systems' ids to HRMS employees and DPMS units;
- one metric registry;
- one standard shape for collected values, with lineage and revisions;
- one collection pipeline with explicit readiness.

Later tasks read only from here, never from Sales CRM, HRMS, Finance, Media ERP, LMS or the CS Portal directly.

It does **not** include production adapters, KPI formulas, scorecards or any connection to a production system. Those belong to Task 04B and later (§13). The only adapter that collects by itself is a demonstration one, and it is refused on production servers. The source-system discovery report (approved) is kept with the review package, outside the repository, because it describes every system's authentication.

---

## 1. Principles

- **One way in.** Every source, whatever its kind, goes through the same normalization, quality rules and readiness. An adapter only turns its source's records into a standard record.
- **Nothing guessed.**
  - People are matched by verified ids, never by name. An email match only proposes.
  - A record that can't be placed is set aside as an exception, with its reason.
  - A missing value stays missing; it is never zero.
- **Nothing counts until it is trusted.** Values are *staged* in their batch. They become *current* only when the batch is READY: complete, reconciled, every exception settled, and, for uploads and hand entry, verified by a second person.
- **Nothing is lost.**
  - A correction is a new revision; the old one is kept, superseded.
  - Batches, exceptions, mappings, rates and source versions are never deleted.
  - Every change is audited.
- **Least privilege.** Seeing sources, managing them, managing credentials, collecting, reading the data, approving uploads and verifying mappings are separate permissions. Each is scoped to a company or the group.

## 2. Sources and adapters (`services/dpms/data/registry.ts`, `adapters.ts`)

**Source fields:**

- a stable code `SRC-…`, never reused;
- name, description and owner;
- connection type: internal API, external API, read-only database, file import, manual entry, or webhook (registered for later and refused in 04A);
- adapter;
- the **id namespace** of its system (e.g. `SALES_CRM_DUBAI`; mappings are per namespace);
- its **authorized scope**: one company or the group;
- status (draft → active ⇄ paused → retired);
- adapter settings, credential reference, collection settings, connection status, and the incremental cursor.

**Version history.** Every change is a new version, kept in `dpms_data_source_versions` with who and why. Edits carry the revision they started from, so a concurrent edit is refused.

**Credentials** are stored outside DPMS records:

- a source names a server variable `DPMS_CRED_…`;
- the value is read from the server's environment only when a request is made, and sent only in that request;
- DPMS never accepts, stores, logs or returns the value;
- settings that look like secrets are refused;
- error messages are cleaned of query strings, bearer tokens and the credential itself;
- changing the reference needs the separate `datasource.credentials` permission.

**The adapter framework** enforces the security rules, not each adapter:

- **Network:** `safeFetch` only.
  - Only an origin listed in `DPMS_SOURCE_HOST_ALLOWLIST` is called; it is empty by default, so nothing can be called.
  - GET only. Redirects are refused, since one could leave the allowlist.
  - No credentials in URLs; 15-second and 5 MB limits; JSON only.
  - A source's settings are checked against the allowlist when saved, and again on every request.
- **Databases:** `readOnlyFind` only.
  - The adapter declares its collections and fields.
  - Filters are built by the adapter; no query text comes from configuration.
  - Operators that write, run code or reach other collections (`$where`, `$function`, `$out`, `$merge`, `$lookup`, …) are refused.

**Adapters in 04A:**

| Adapter | Kind | Notes |
|---|---|---|
| `demo-sales-crm` | Internal API (demonstration) | Invented data shaped like a sales CRM: users with ids and emails, leads per day, advertising spend in INR and AED, a qualified-lead ratio. `sample` serves a fixed set in memory; `http` pages through a stand-in server on the allowlist, which the checks use. **Refused on production servers.** |
| `csv-file` | File import | A CSV in the DPMS template (2 MB, 5,000 rows); RFC 4180 quoting. Values are never evaluated (`=1+1` is an invalid value). A second person verifies the batch. |
| `manual-entry` | Manual | Figures typed in; a second person approves them. |

**Connection test.** It calls the adapter's health check with the credential, and records the status and a cleaned detail.

## 3. Identity and organization mapping (`services/dpms/data/mappings.ts`)

All three kinds of mapping:

- are effective-dated `[validFrom, validTo)`;
- are verified, with who and why;
- are never edited: they are ended on a date, or removed or rejected;
- refuse overlapping live mappings for the same external key (a unique index, plus an overlap check).

**Identity: a system's user id → HRMS employee** (`dpms_source_identities`):

- Keyed by the employee's DPMS record and HRMS id; the system's label and email are only shown.
- **Never by name.**
- When the engine meets an unknown id whose email matches exactly one employee, it creates a **PROPOSED** mapping and sets the record aside until a person verifies it. Two employees with one email propose nobody; that is set aside as *ambiguous*.
- A mapping is made or verified by someone with `mapping.manage` over the employee's company. **Nobody maps or verifies themselves.**
- This is separate from Task 03's identity links (Root user → employee), which control access. These control attribution of data.

**Organization: a system's value → DPMS** (`dpms_source_org_maps`):

- Company, department and team map to DPMS units.
- Branch, brand and business unit map to a company plus a label: DPMS has no such units; HRMS doesn't hold them.
- **Teams with derived ids are refused**, consistent with Task 03 A8 and DEP-02.

**Campaign ownership: an advertising account, or one campaign in it → owner** (`dpms_campaign_owners`):

- The owner is an employee, a department or a company.
- A campaign's own mapping wins over its account's.

**Attribution on the event day:**

- An employee's figure takes the HRMS assignment in force on the event day: its company, department and team (a team only with a permanent id). So a transferred person's past figures stay with their past company.
- A unit's figure takes the unit's company on that day.
- A company source may only feed its own company. A figure for another company is set aside as *out of scope* and never stored against that company.

## 4. Metric registry (`registry.ts`, `dpms_metric_versions`)

**Fields of a metric:**

- code; name and description;
- source system and source field;
- data type (integer, decimal, money, percent, duration, ratio) and unit;
- aggregation (sum, average, min, max, latest, ratio of sums) and whether it is additive;
- numerator and denominator labels;
- attribution (person, campaign owner, unit) and supported levels;
- date basis (event, or a month's value) and freshness;
- validation (min, max, negatives, decimal places).

**Versioning** works like policies:

- drafts change; a published version never does;
- publishing closes the version before it on the same day;
- each record is read under the version in force on its own date, and retired versions still answer for their dates.

**Definitions that would mislead are refused:**

- adding ratios or percentages;
- a ratio without its numerator and denominator, or aggregated other than as a ratio of sums;
- money in a fixed currency instead of "money";
- a whole-number metric with decimals.

**Non-additive metrics** keep their parts: a ratio's numerator and denominator are stored, and 0 ÷ 0 is *not applicable*, not zero. No KPI formula exists in 04A.

## 5. Normalization (`services/dpms/data/normalize.ts`)

- **Exact values.** Decimals are canonical strings; money is integer minor units, computed with BigInt. Nothing passes through a float.
- **Precision.** More decimal places than a currency has is *invalid*, never rounded silently.
- **Currency:**
  - Each amount keeps its **native currency and amount**.
  - Beside it is the reporting-currency (AED) amount, recording the rate, its id, its day and its **direction**.
  - A rate means "1 unit = x AED", and converting always multiplies by it.
  - A rate given the other way is turned round once, exactly (10 places).
  - Rounding is half away from zero, with each currency's minor-unit exponent (AED 2, JPY 0, KWD 3).
  - An unknown currency, or no rate in force on the day, sets the record aside. It is never converted at another day's rate, and currencies are never mixed.
- **Units.** A figure in a different unit from its metric is set aside: units are never combined silently.
- **Time zones and business days.**
  - The day is the event's day in its company's time zone, from the HRMS company record or the Task 02 policy.
  - Date-only events keep their date.
  - Monthly metrics carry the month's first and last day.
  - Each value is marked as a working day or not, by the company's weekend (default Saturday–Sunday, configurable per company).

## 6. Data quality

Each value has one status:

| Status | Meaning | Counts officially? |
|---|---|---|
| VALID | A usable value | Yes |
| ZERO | The source says zero | Yes, as zero |
| MISSING | No value | **No**, never turned into zero |
| INVALID | Not a usable value (words, too precise, outside the rules); also set aside for a person | No |
| DUPLICATE | Seen twice in one batch (counted, not stored twice) | No |
| STALE | The source computed it longer ago than the metric's freshness | No |
| INCOMPLETE | The source says it isn't final | No |
| NOT_APPLICABLE | The source says it doesn't apply, or a ratio has a zero denominator | No |
| AWAITING_VERIFICATION | Uploaded or typed in, waiting for a second person | No |

**Freshness:**

- per source: *fresh*, *stale* or *never*, from its last READY batch and its freshness setting;
- per value: STALE, as above.

## 7. Collection (`services/dpms/data/sync.ts`)

1. **One collection at a time per source.** A unique index allows one RUNNING batch per source, so a second is refused. A lock abandoned for 15 minutes is closed as failed.
2. **Modes:**
   - *Incremental*: since the last complete batch's newest source update.
   - *Full.*
   - *Backfill*: a date window, within the source's limit; it doesn't move the incremental cursor.
   - *Import*, and *manual*.
3. **Paging.** Pages follow the adapter's cursor. They are rate-limited to the source's requests per minute, and each page is retried with exponential backoff up to the source's retry limit.
4. **Normalization:**
   - metric version on the event day;
   - mapping (verified only);
   - organization on the day;
   - time zone and working day;
   - exact value, money and quality.

   What can't be placed is set aside, with the reduced record kept for reprocessing. The reasons are:
   - unmatched, ambiguous or unverified person;
   - no assignment;
   - unmapped unit or campaign;
   - out of scope;
   - unknown metric, or no version that day;
   - no date;
   - invalid value or different unit;
   - unknown currency or no rate;
   - conflicting duplicate.
5. **Duplicates.** A repeated record (same id, same content) changes nothing. Changed content is a new revision, a *correction*. Two versions in one batch are set aside. A unique index allows one current revision per record, so a repeat can never count twice.
6. **Readiness:**
   - REJECTED if the collection failed.
   - NOT_READY with its reasons if:
     - pages are missing (PARTIAL);
     - the source's count doesn't match what was collected;
     - any record is set aside.
   - AWAITING_VERIFICATION for uploads, hand entry and sources that can't be counted.
   - Otherwise READY, and its staged rows are **promoted** to current. A row collected before the current one is never allowed to overwrite newer data.
7. **People's decisions:**
   - set an exception aside for good (`data.approve`, with a reason);
   - reprocess a batch after fixing a cause (a mapping verified, a rate added). A record that fails again for a new reason gets a new exception saying so.
   - verify an upload or hand entry (`data.approve`). Never by whoever brought it in, nor by someone whose own figures are in it.
   - reject a batch that hasn't counted; its staged rows are discarded and kept.
   - A READY batch can't be rejected: corrections come as new batches.
8. **Incremental cursor.** It moves only after a complete batch. A failed or partial one is fetched again next time, and duplicates are recognized.
9. **Schedule.** A source can collect daily at a Dubai time. The scheduler is **off** unless `DPMS_DATA_WORKER=true`.
10. **For later tasks.** `officialObservations` is the only read for official KPIs: current revisions of READY batches, VALID or ZERO.

## 8. Security (integrated with Task 03)

| Permission | Allows | Scopes |
|---|---|---|
| `datasource.view` | See sources, batches, exceptions, metrics, mappings, currency | Company, group |
| `datasource.manage` | Register and change sources; metrics and currency (group-wide only) | Company, group |
| `datasource.credentials` | Name or clear a source's credential reference | Company, group |
| `datasource.sync` | Collect, upload, enter figures, reprocess | Company, group |
| `data.view` | Read collected values, each checked against the reader's scope on the value's own day | Department, company, group |
| `data.approve` | Verify uploads and hand entry; set exceptions aside; reject batches | Company, group |
| `mapping.manage` | Make, verify and close identity, organization and campaign mappings | Company, group |

**Least privilege in the starting roles.** The migration adds these to starting roles nobody has edited, and only reports edited ones:

- **KPI Administrator:** view, manage, collect, read.
- **HR Administrator:** view, mappings.
- **Company Administrator:** view, read, approve.
- **Auditor:** view, read.
- **DPMS Super Admin:** everything.

No role gets `datasource.credentials` except the Super Admin.

**Cross-company isolation:**

- A company holder sees only sources fed into their company. Others are "not found".
- They see only values attributed to their company or unit on the value's day.
- Exceptions about other companies show without their record.
- A company source can't store figures for another company.

**Other rules:**

- **Impersonation (Task 03 A2):** while viewing as somebody else, nothing can be collected, changed, imported or approved, and every request is audited.
- **Audit.** Every change is recorded in `dpms_audit` under the entity types `data_source`, `metric`, `mapping`, `currency`, `batch` and `data_exception`. A credential's value never appears there.
- **No production connection:** the demonstration adapter is refused in production, the allowlist is empty by default, and the scheduler is off.

## 9. Database (all `dpms_*`; created by `dpms:migrate`)

| Collection | Holds | Indexes and guards |
|---|---|---|
| `dpms_data_sources` | The registry | unique `{tenant, code}`; `{tenant, status}`. No deletes. |
| `dpms_data_source_versions` | Every saved state of a source | unique `{tenant, source, version}`. Never changed or deleted. |
| `dpms_metric_versions` | Metric versions | unique `{tenant, code, version}`; one draft per metric (partial); one live per metric (partial). Published versions immutable; no deletes except discarding a draft. |
| `dpms_source_identities` | User id → employee | unique `one_live_identity_per_start` `{tenant, sourceSystem, externalId, validFrom}` (partial: live); `{tenant, employee}`; `{tenant, status}`. No rewrite or delete. |
| `dpms_source_org_maps` | Value → unit or company | unique `one_live_org_map_per_start` `{tenant, sourceSystem, kind, externalValue, validFrom}` (partial: live); `{tenant, company}`. No rewrite or delete. |
| `dpms_campaign_owners` | Account or campaign → owner | unique `one_live_owner_per_start` `{tenant, sourceSystem, adAccountId, campaignId, validFrom}` (partial: live); `{tenant, company}`. No rewrite or delete. |
| `dpms_currencies` | Currency and minor-unit exponent | unique `{tenant, code}`. No deletes. |
| `dpms_exchange_rates` | Dated rates, one direction | unique `one_rate_per_day` `{tenant, currency, baseCurrency, effectiveFrom}` (partial: ACTIVE). Withdrawn, never rewritten or deleted. |
| `dpms_data_settings` | Reporting currency; weekends | unique `{tenant}`. No deletes. |
| `dpms_collection_batches` | Collection batches, readiness, counts, reconciliation | unique `{tenant, batchId}`; unique `one_running_batch_per_source` `{tenant, source}` (partial: RUNNING); `{tenant, source, startedAt}`; `{tenant, readiness}`. Never deleted. |
| `dpms_observations` | Standardized values with lineage and revisions | unique `one_current_per_record` `{tenant, source, metric, sourceRecordId}` (partial: CURRENT); `{tenant, batch, state}`; `{tenant, metric, day, state}`; `{tenant, company, metric, day}`; `{tenant, entity, metric, day}`; `{tenant, source, metric, sourceRecordId, revision}`. Facts immutable; only state moves. No rewrite or delete. |
| `dpms_data_exceptions` | Records set aside, with the reduced record | `{tenant, status, kind, createdAt}`; `{tenant, batch, status}`. Resolved or ignored, never deleted. |

**Lineage of an observation:**

- source (id, code, version);
- metric (code, version);
- source record id, and the evidence text;
- source timestamp and collection time;
- batch;
- revision, and what it supersedes or is superseded by;
- the assignment that attributed it;
- for money, the rate's id, value, day and direction.

## 10. API (all under `/api/v1/dpms/data`, behind Root sign-in and `dpmsAccess`)

| Method and path | Needs | Purpose |
|---|---|---|
| `GET /overview` | `datasource.view` | Counts, freshness, readiness, exceptions, quality, adapters |
| `GET /sources`; `GET /sources/:id` | `datasource.view` | Registry; one source with its versions |
| `POST /sources`; `PUT /sources/:id` | `datasource.manage` | Register; change, with `expectedRevision` and `reason` |
| `POST /sources/:id/status` | `datasource.manage` | `{ status, reason }` |
| `PUT /sources/:id/credential` | `datasource.credentials` | `{ credentialRef \| null, reason }`; a value is refused |
| `POST /sources/:id/test` | `datasource.manage` | Connection test |
| `POST /sources/:id/collect` | `datasource.sync` | `{ mode: INCREMENTAL \| FULL \| BACKFILL, from?, to? }`; returns 202 and the batch |
| `POST /sources/:id/import` | `datasource.sync` | `{ fileName, csv }` |
| `POST /sources/:id/manual` | `datasource.sync` | `{ records: [...] }` (1–500) |
| `GET /batches`; `GET /batches/:id` | `datasource.view` (values also need `data.view`) | History; one batch with exceptions and values |
| `POST /batches/:id/verify` | `data.approve` | `{ reason }` |
| `POST /batches/:id/reject` | `data.approve` | `{ reason }` |
| `POST /batches/:id/reprocess` | `datasource.sync` | Re-place set-aside records |
| `GET /exceptions?status=&kind=&batch=` | `datasource.view` | Exceptions |
| `POST /exceptions/:id/ignore` | `data.approve` | `{ reason }` |
| `GET /observations?metric=&source=&company=&from=&to=&quality=&state=&official=` | `data.view` | Values in scope |
| `GET /observations/:id/history` | `data.view` | All revisions of a record |
| `GET /metrics`; `POST /metrics`; `PUT /metrics/:id`; `POST /metrics/:id/publish`; `POST /metrics/:id/retire`; `DELETE /metrics/:id` | view; manage (group) | Metric registry |
| `GET /mappings/:kind` | `datasource.view` | `identity`, `org` or `campaign` |
| `POST /mappings/identity`, `/org`, `/campaign` | `mapping.manage` | Create (identity with `verify: true` creates it verified) |
| `POST /mappings/:kind/:id/verify`; `POST /mappings/:kind/:id/close` | `mapping.manage` | Verify a proposal; close (`{ reason, endDate? }`) |
| `GET /currency`; `POST /currency/currencies`; `POST /currency/rates`; `POST /currency/rates/:id/withdraw`; `PUT /currency/weekend` | view; manage (group) | Currency and calendar |

**Errors:**

- 401: not signed in.
- 403: no permission, out of scope, while impersonating, or separation of duties.
- 404: not found, or not yours to see.
- 409: conflicts, locks, state.
- 422: invalid; `problems` lists why.

## 11. Screens

**Data sources** is activated in the DPMS menu for `datasource.view`, with nine tabs:

- **Overview:** sources, freshness, values that count, waiting values, exceptions, quality, adapters.
- **Source registry:** register; activate or pause; test; collect (incremental or full); details with settings, cursor, credential reference, upload, hand entry and version history.
- **Metric registry:** define, publish from a date, retire, discard drafts; versions and their dates.
- **Identity mapping**, **Organization mapping** and **Campaign ownership:** make, verify, reject and remove.
- **Currency:** rates in force both ways, currencies, add or withdraw rates, working week.
- **Synchronization history:** batches with counts, reconciliation, readiness and reasons. In each: verify, reject or reprocess; exceptions; values with lineage, money and its rate, quality, state and revision.
- **Data quality exceptions:** filter by status and kind; set aside for good.

Actions appear only to holders of their permission; the server decides regardless.

## 12. Tests

- **`check:dpms-data`:** 203 checks through the real routes in grants mode, against a stand-in source and a second "outside" server, which must never be contacted. See the completion report §6.
- **`check:dpms-access`** (169), **`check:dpms-settings`** (206) and **`check:dpms`** (207) still pass, along with every Root suite. See the completion report §7.

## 13. Not in 04A (for Task 04B or later)

- **Production adapters** for Sales CRMs, HRMS, Finance, Media ERP, LMS and the CS Portal, and the read-only credentials and allowlist entries they need.
- **Webhooks:** receiving pushed data.
- **Excel import:** no spreadsheet library is installed. CSV only.
- **Deletion detection.** A full collection doesn't yet flag records that disappeared from the source.
- **Alerts:** freshness and exception alerts to people.
- **Operations:**
  - turning the schedule on;
  - a secrets manager in place of server variables;
  - observation volume beyond the demonstration (reads filter in memory, up to 2,000 rows).
