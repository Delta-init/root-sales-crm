# DPMS Task 04B: Marketing data demo results

**Everything here is fixture data on a local copy.**
- The CRMs are fixture databases on the local scratch MongoDB.
- Lead traffic is in the local Root database.
- The HRMS and Media ERP are stand-in servers on 127.0.0.1 that check auth the way the real systems do.

No production system was read. **No KPI is calculated**: CPL and CPQL are not divided or scored; only the readiness of their inputs is shown.

## 1. What was set up

| Piece | Setup |
|---|---|
| Scope | Leads routed to the **Delta, Draw and Remote** CRMs. Bangalore is excluded by configuration: the lead-traffic adapter refuses it as a destination, and the Bangalore CRM source runs with `marketingScope: exclude`. The manually uploaded **cold-database sheet** (`cold-db-upload`) and the `COLD DB` lead source are excluded. Organic leads are out. |
| Ownership | Campaign ownership mappings (Marketing): facebook / summer sale → the Marketing department; instagram / reels → Asha (Marketing); google / search brand → the Marketing department. The Sales assignee in the CRM (`assignedTo`) is kept as a separate dimension and never used for Marketing attribution. |
| Qualification | Draft rules `MKT-QUAL-DRAFT-1`, recorded on every value as evidence. Qualified: `initialLeadResponse = very_interested`, or status `closed`. Unqualified: `lost`, `wrong_number`, `language_barrier`. Duplicate: `repeated`. Everything else (Follow Up, MIA, callback, not connected, new, meeting scheduled) is **PENDING**. The configuration refuses Follow Up, MIA and similar as qualifying statuses. |
| Cohorts | Leads are dated by their original acquisition day (`originalCreatedAt`), not the CRM's rewritten `createdAt`. A lead that qualifies later gets a new revision on its original day. |
| Spend | Facebook: native delivery spend through the Media ERP stand-in (AED). Google: labelled USD by Media ERP's fetcher whatever the account currency, so **quarantined**. A steward set the 10 Google rows aside with a reason and accepted the AD_SPEND_DELIVERED coverage gap. Instagram: no platform rows, so **verified manual spend** (entered by one person, verified by another against the Ads Manager invoice). Finance payments are a reconciliation metric only (that adapter is blocked: no endpoint). |

## 2. Collections

| Source | Batches | Result |
|---|---|---|
| SRC-MKT-TRAFFIC (Root lead traffic) | FULL | READY. 59 in-scope leads; 4 records each = 236. The Bangalore, cold-database and organic leads were never read. |
| SRC-MKT-CRM-DELTA / DRAW / REMOTE | FULL each | READY (92 / 36 / 28 records). The `COLD DB` lead was excluded. |
| SRC-MKT-CRM-BANGALORE | FULL | READY with 0 records: excluded by scope |
| SRC-MKT-SPEND (Media ERP delivery spend) | FULL | READY after a decision: 30 Facebook rows counted, 10 Google rows quarantined, coverage gap ACCEPTED with a reason |
| SRC-MKT-MANUAL-SPEND | MANUAL | READY after second-person verification |

## 3. CPL / CPQL input readiness, September 2026 (from the Marketing readiness screen)

| Platform · campaign | Spend (AED) | Leads | Qualification | Counted once | CPL inputs | CPQL inputs |
|---|---|---|---|---|---|---|
| facebook · summer sale | 9,772.50, platform delivered | 41 received · 40 unique · 4 invalid · 3 duplicate | 4 qualified · 20 pending · 0 unqualified | 1 unique lead (same phone in two sheets); 12 qualification rows (same phone in two CRMs) | **READY** | **PROVISIONAL**: 20 leads still pending qualification |
| google · search brand | none official | 6 received · 6 unique | none | — | **NOT READY**: no official spend | **NOT READY**: no official spend; no CRM qualification data |
| instagram · reels | 2,400.00, manual, verified | 12 received · 12 unique | 1 qualified · 0 pending · 4 unqualified · 5 CRM duplicates | 4 qualification rows | **READY** | **READY** |

Screenshot: `screenshots/task-04b/06-marketing-readiness.png`.

## 4. What the demo proves (also in `check:dpms-data04b`)

- Bangalore and cold databases never enter Marketing figures.
- Marketing ownership comes from campaigns; the Sales owner is carried separately.
- Follow Up and MIA are never qualified, and can't be configured to be.
- A lead that qualifies later keeps its original cohort, as a new revision.
- Platform delivered spend comes first; verified manual spend is the fallback; an untrusted currency is quarantined, and a person must decide.
- Duplicates across sheets and CRMs count once, and are reported as such, not as missing.
- Nothing is divided, scored or ranked.

## 5. Decisions needed before real use (DEP-28)

1. **Approve the qualification rules** per CRM. Draw and Bangalore compute no qualification today.
2. **Source of truth between CRMs** when the same phone exists in more than one: a `sourcePrecedence` on the lead metrics. Without one, the latest commit wins, which is consistent but not a business rule.
3. **Join key.** Campaign names are the only key shared by the lead sheets, the CRMs and the spend data. The ad platforms' campaign ids aren't in the lead data. Renamed campaigns need mapping.
4. **Spend source.** Media ERP's endpoint, its Google currency fix, and confirmation that its Meta and Google connectors run in production. Each ad account's time zone must be confirmed too, because platform days follow the account's zone.
5. **Finance reconciliation.** An event-level expense feed, with funding requests and top-ups labelled.
