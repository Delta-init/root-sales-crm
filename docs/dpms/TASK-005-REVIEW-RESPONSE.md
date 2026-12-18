# DPMS Task 05: review corrections (A1 to A6)

Task 05 was conditionally approved for continued development, with six corrections to complete, verify, commit and push on their own before Task 06. This document says what each correction changed and where it is tested.

- **Evidence:** `check:dpms-kpi`, section 17 ("Task 05 review corrections"), plus the updated checks in sections 8 and 10. See [TASK-005-TEST-EVIDENCE.txt](TASK-005-TEST-EVIDENCE.txt).
- **Scope of the change:** Root only (`root-sales-crm`): `backend/src` and `web/`. No other portal, no production system, nothing deployed.

## A1. Genuine zero-event counts, never inferred from missing data

**Before:** a metric with no official rows in a period was always MISSING, even when the source had been read completely and had nothing to report.

**Now:** a period without records is ZERO only when authoritative source coverage confirms it. A metric version can declare `zeroCoverageSources`: the sources whose complete collection proves an absence. The declaration is part of the published metric definition, so it is reviewed and versioned like the rest. Without the evidence below, the result stays MISSING, and the reason says which condition failed.

All of these must hold (`services/dpms/kpi/zero.ts`):
1. **Declared source.** The metric names the source among `zeroCoverageSources`. Only summed event metrics may declare one. Averages, ratios, latest values and period values can never be zero this way.
2. **Trusted collection.** A batch from that source is COMPLETE and READY, committed at or before the snapshot being read, with a reconciled count (`matched`).
3. **Whole period covered.** The batch covers the whole period: either a FULL collection from an adapter that promises complete snapshots, or a window spanning it. It also started after the period ended.
4. **No gap for the metric.** Its coverage for the metric is COMPLETE. An INCOMPLETE or merely ACCEPTED gap is no proof of absence.
5. **Source authorized for the entity.** A company-scoped source proves nothing outside its company, and the entity must have been in that company the whole period.
6. **Person known to the source.** For a person, a verified identity mapping in the source's system covers the whole period, and their HRMS history covers it without gaps.
7. **Reader's scope covers the entity.** A zero is never the product of rows the reader can't see.

**Evidence:** the batch that proved the zero is returned with the input (`zeroEvidence`) and shown in the simulator.

**Checks:**
- e2's zero is confirmed by the batch.
- These all stay MISSING:
  - a person without an identity mapping;
  - a snapshot taken before the batch committed;
  - a period not yet fully read;
  - another company's person, for a company source;
  - an unreconciled batch;
  - a batch with a coverage gap;
  - a metric without declared sources.
- An average can't declare zero sources.
- A reader without scope gets no zero.
- A company-level zero is given when a group source covers it.

## A2. Backdating needs an independently verified approval record

**Before:** a backdated publication needed group publication rights and a typed "historical approval reference".

**Now:** a typed reference is refused. A new collection, `dpms_change_approvals`, holds approval records (`services/dpms/approvals.ts`):

**Recording and verification:**
- Somebody with `approval.record` records the management decision: its reference, a description, the subject (a KPI code and optionally its exact version) and the earliest day it may take effect.
- A different person with `approval.verify` over the subject's company (or the group) verifies or rejects it. Self-verification is refused and audited.

**Using it to backdate a publication** requires:
- group-wide `kpi.publish`;
- a **VERIFIED** record naming the same KPI (and version, if it names one) that allows the start day;
- a verifier who is neither the publisher nor any of the version's authors.

**Single use:**
- The record is consumed (USED) atomically. If the publication then fails, it is released.
- A used, rejected or revoked record can't authorize anything.
- Records are never edited or deleted (enforced in the model).

**Screen:** "Change approvals" (`/dpms/approvals`) lists, records, verifies and rejects. The publish form now asks for the approval id (CA-…).

**Checks:**
- A typed reference is refused.
- An unverified record is refused.
- The recorder can't verify.
- A record verified by the publisher isn't independent.
- A record for a later day, or for another KPI, is refused.
- A correct record works and is then USED.
- A revoked record can't be verified.
- Records can't be rewritten or deleted.
- Recording needs its permission.

## A3. Exact published dependency versions are pinned

**Before:** publication recorded the latest version of each formula metric (`metricRefs`). Composite components and formula targets weren't pinned, and evaluation read the latest metric version.

**Now:** publication pins `dependencies` to the version **in force on the KPI's first day**:
- every metric in the formula (`via: formula`);
- every metric in a FORMULA target (`via: target`);
- every KPI the formula refers to (`via: formula`);
- every COMPOSITE component (`via: composite`).

A dependency without a published version in force that day refuses the publication, with the reason. Evaluation of a published version reads exactly its pinned metric versions. The evaluation contract lists the dependencies and the metric versions actually read (`metricVersionsRead`).

**Checks:**
- CPL-V1 pins SPEND-V1 and LEADS-V1.
- A composite pins LEADS_N-V1 and SALES_N-V1.
- A formula target pins SALES-V1.
- A composite whose components start later is refused.
- After SPEND-V2 is published, CPL-V1 still reads SPEND-V1, while an unpublished draft reads SPEND-V2.

## A4. Accepted collection gaps are separate from official eligibility

**Before:** if a KPI set `allowAcceptedGaps` with a reason, data from batches whose coverage gaps were accepted for collection counted officially.

**Now:** accepting a gap only lets the data be collected. Official eligibility needs both of these:
1. **Policy authorization:** the KPI definition (the published KPI policy) authorizes accepted gaps, with a reason. Without it the result is PROVISIONAL.
2. **Independent approval:** each such batch and metric has a verified GAP_ELIGIBILITY approval record. Without one the result is AWAITING_VERIFICATION.
   - The person who accepted the gap can neither record nor verify it.
   - A batch whose metric has no accepted gap can't get one.

Inputs now list the accepted-gap batches and which of them are approved, instead of a count mislabelled as "records".

**Checks:**
- With authorization but no approval: not official.
- The acceptor is refused as recorder and as verifier.
- A recorded but unverified approval: not official.
- With both: official.
- An approval without the KPI's authorization: still not official.
- A batch without an accepted gap is refused.
- The unit-level checks in section 8 were updated to match.

## A5. Deterministic target override precedence

**Before:** the resolver took the first override from the most specific layer.

**Now:**
- The order is fixed and documented: employee, then team, then department, then company, then template, then the KPI's default.
- A provider may return several candidates per layer:
  - **two or more** at one layer, even with equal values, are ambiguous. The target is BLOCKED with both ids, and nothing is applied.
  - **one that isn't a valid target** for the KPI's direction is INVALID. It never falls through to a less specific layer.
- Every resolution names the override record(s) it used or that blocked it (`overrideIds`).

**Checks:**
- The employee layer wins over every other.
- Two overrides at one layer are BLOCKED (also with equal values).
- An invalid override is INVALID, not skipped.
- The order candidates arrive in doesn't change the result.

## A6. Zeros, boundaries, rounding, caps and stretch across scoring methods

The new test matrix found two gaps, both now fixed:
1. **Zero actual, lower-is-better target.**
   - Before: only proportional scoring gave full points. Slabs and threshold on achievement gave "not applicable".
   - Now: a zero actual against a positive lower-is-better target is the best possible result, so full points (never a stretch) for proportional, achievement slabs and threshold.
   - A conditional rule that reads the achievement can't be decided in that case. It is NOT_APPLICABLE, where it used to fall silently to the default rule.
2. **Zero targets and zero tolerance.** Validation now refuses scoring that reads the achievement (proportional, achievement-basis slabs or threshold, conditions on achievement) for:
   - a zero target (fixed, percentage, threshold, any zero period, zero per working day);
   - a zero-tolerance target.
   
   Such KPIs must score on the value, or pass/fail.

**Checks (section 17, A6):**
- **Validation:** of zero targets and zero tolerance, per method.
- **Zero tolerance:** pass/fail 0 → pass and 1 → fail; value slabs at 0, 1, 2.999 and 3.
- **Zero actuals:**
  - lower-is-better across five methods;
  - higher-is-better (state ZERO, minimum points applied).
- **Boundaries:**
  - slab at 89.999999;
  - threshold exactly at the threshold and at the target;
  - range ends inclusive;
  - linear tolerance edge.
- **Rounding:**
  - a 12.345 tie in all four modes, with the unrounded value kept exactly;
  - policy precision when the KPI sets none.
- **Caps and stretch:**
  - exactly 120% stretch;
  - 119.999%;
  - 150% held at the cap;
  - no authorization means the maximum holds;
  - stretch slab points validated and capped.
- **No negative or above-maximum points:** checked for range, manual and composite.

## Files

| Area | Files |
|---|---|
| New | `models/dpms/approvalModels.ts`, `services/dpms/approvals.ts`, `services/dpms/kpi/zero.ts`, `web/app/dpms/approvals/page.tsx`, this document |
| Changed (backend) | `models/dpms/{index,kpiModels,dataModels}.ts`, `services/dpms/kpi/{service,inputs,eligibility,targets,scoring}.ts`, `services/dpms/data/{registry,common}.ts`, `services/dpms/authz/permissions.ts`, `controllers/dpmsKpiController.ts`, `routes/dpmsRoutes.ts`, `scripts/dpms-kpi-check.ts` |
| Changed (web) | `app/dpms/kpis/[id]/page.tsx`, `components/dpms/{kpiApi,kpiBuilder,DpmsShell}.tsx` |

## Migration

- **New fields:**
  - `zeroCoverageSources` on metric versions, and `dependencies` and `historicalApprovalId` on KPI versions;
  - all default to empty, so existing records behave as before: no zero without declared sources, and no pinned dependencies on versions published before this change.
- **Versions published before this change:**
  - their `metricRefs` still name the versions they were published against;
  - they keep reading the latest metric version until republished, and their contract shows `dependencies: []`.
- **New collection and permissions:**
  - `dpms_change_approvals` gets its indexes from `dpms:migrate` (`syncIndexes`);
  - the new permissions `approval.view`, `approval.record` and `approval.verify` go to unedited starting roles through the existing role upgrade: Group Management all three, Company Administrator view and record, Auditor view.
