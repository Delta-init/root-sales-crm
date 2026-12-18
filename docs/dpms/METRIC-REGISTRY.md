# DPMS metric registry

A metric says what one kind of collected figure means. It is not a KPI and carries no target or score.

## 1. Definition fields

| Field | Meaning |
|---|---|
| `code`, `version`, `versionId` | e.g. `LEADS_QUALIFIED`, version 1, `LEADS_QUALIFIED-V1` |
| `status` | draft → published (immutable) → retired. One draft and one live version per code. |
| `effectiveFrom` / `effectiveTo` | The days a version is in force. A value takes the version in force on its day. |
| `sourceSystem`, `sourceField` | Which system's records it comes from (sources must share this) and the field it reads |
| `dataType` | INTEGER, DECIMAL, MONEY, PERCENT, DURATION or RATIO |
| `unit` | e.g. count, days, minutes; `money` for MONEY (the currency is on each value) |
| `aggregation` | SUM, AVERAGE, MIN, MAX, LATEST or RATIO_OF_SUMS. A ratio is only ever the ratio of summed parts. Percentages and ratios are never summed. Money is summed in minor units of the reporting currency. |
| `attribution` | EMPLOYEE (identity mapping), CAMPAIGN (campaign ownership) or ORG_UNIT (organisation mapping) |
| `levels` | Where it may be read: employee, team, department, company, group |
| `dateBasis`, `periodGranularity` | An event on a day, or a value for a month |
| `freshnessHours` | Older than this when collected → STALE |
| `validation` | min, max, maximum decimals, negatives allowed |
| `sourcePrecedence` (04B) | Source codes, most trusted first. One copy of each business event counts, from the most trusted source (A9). |

## 2. How metrics are used

- **Changing a definition** means a new version that starts later. Values keep the version they were collected under, and lineage shows it.
- **Official reads apply the metric's aggregation** and its precedence (see [DPMS-DATA-API-AND-SCHEMA.md](DPMS-DATA-API-AND-SCHEMA.md)).
- **Coverage is tracked per metric per batch.** One metric's gap doesn't block another's values.

## 3. Metrics defined for the Task 04B demonstrations

These are on local or test data only; nothing is published in production.

| Code | Source system | Type and rule | Attribution | From |
|---|---|---|---|---|
| `AD_LEADS_RECEIVED` | MARKETING | integer, SUM | campaign | Root lead traffic: every lead routed to Delta, Draw or Remote |
| `AD_LEADS_UNIQUE` | MARKETING | integer, SUM; one per business key (salted phone) | campaign | Root lead traffic |
| `AD_LEADS_INVALID` / `AD_LEADS_DUPLICATE` | MARKETING | integer, SUM | campaign | Root lead traffic status |
| `LEADS_QUALIFIED` / `LEADS_PENDING` / `LEADS_UNQUALIFIED` / `LEADS_DUPLICATE` | MARKETING | integer, SUM; qualified keyed by salted phone across CRMs | campaign | CRM leads, by approved rules; original acquisition day |
| `AD_SPEND_DELIVERED` | MARKETING | money, SUM | campaign | Platform delivery spend (Media ERP) |
| `AD_SPEND_MANUAL` | MARKETING | money, SUM | campaign | Verified manual entry (fallback) |
| `FINANCE_AD_PAYMENTS` | MARKETING | money, SUM | campaign or company | Finance expense lines (reconciliation only) |
| `ATTENDANCE_DAYS` | HRMS | decimal (0, 0.5, 1), SUM | employee | HRMS attendance-day |
| `WORKED_MINUTES` | HRMS | integer minutes, SUM | employee | HRMS attendance-day |
| `CALLS_LOGGED` | FILES | integer, SUM | employee | Excel or CSV call logs (demo) |
| `SALES_COUNT`, `PAYMENTS`, `UNITS` | test only | integer, SUM | employee | Check suites |

**Qualification rules.** The rules in the demo are a draft (`MKT-QUAL-DRAFT-1`):
- qualified: `initialLeadResponse = very_interested`, or status `closed`;
- unqualified: `lost`, `wrong_number`, `language_barrier`;
- duplicate: `repeated`;
- everything else pending.

They need Marketing's sign-off (DEP-28) before any official use. Follow Up, MIA, callback, not connected, new and assigned can't be configured to qualify.

## 4. Not defined (and why)

- **CPL and CPQL:** KPIs, Task 05. Only the readiness of their inputs is shown.
- **IT metrics:** bugs, incidents, uptime and deployments aren't recorded anywhere in the estate (IT discovery report).
- **Revenue metrics from Finance:** blocked by the FX direction defect and the missing event-level endpoint.
