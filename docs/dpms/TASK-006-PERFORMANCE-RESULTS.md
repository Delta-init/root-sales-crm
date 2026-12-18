# DPMS Task 06: performance results

**Setup:**
- `check:dpms-scorecard`, section 12, on a scratch MongoDB 8 (standalone) on an Apple-silicon laptop;
- 5,000 synthetic employees in 10 synthetic departments across 2 companies, plus the suite's 21 named people;
- every 97th person resigned (BLOCKED) and every 53rd a mid-month joiner;
- one run during the full regression, 18 Dec 2026. The timings are indicative.

| Operation | Volume | Time | Checked |
|---|---|---|---|
| Seed people and their HRMS organization records | 5,000 | 0.67 s | – |
| Bulk preview, rule-based (10 departments): every person's plan resolved before and after | 5,000 people | 0.73 s | all 5,000 reached; 10 rules to create |
| Bulk preview, individual | 2,000 employees | 0.78 s | – |
| Bulk commit, individual (re-runs the preview, compares the token, writes 2,000 records, activates them, one audit event) | 2,000 records | 1.57 s | all 2,000 created |
| Bulk commit, rule-based (fresh preview, then the commit's own re-preview and write) | 10 rules, 5,000 people resolved twice | 6.86 s | – |
| Coverage of everyone in one call (every plan resolved for January 2027) | 5,021 people | 1.71 s | states add up to the people counted |
| One person's plan (with related rules, overrides and frozen plans) | 1 | 0.04 s | RESOLVED |

The suite fails if a preview or the coverage takes over 60 s, or one plan takes over 2 s.

## How it scales

- **Resolution is batched.** `resolveMany` loads, for all the people at once: their HRMS organization records, the rules that can reach them, the templates, the pinned KPI versions and the overrides. It then resolves each person in memory. Lookups use the indexes in TASK-006.md §8.
- **A bulk preview** lists at most 1,000 people (the rest are counted) and accepts at most 10,000 targets.
- **Lists** are capped: assignments at 2,000, coverage lists at 2,000 per state, and the audit at 1,000.

## Limits and what to watch

1. **Rule-based commits resolve everyone twice.** A commit over a large unit re-resolves every reached person twice: before and after, inside its own re-preview. At 5,000 people that is about 3.5 s per pass. Larger units grow linearly.
2. **Coverage resolves every plan on each call.** It is fine at 5,000. Task 07 may keep frozen plans per period instead of resolving live.
3. **The bulk commit writes records one at a time** (each through the clash guard): about 0.8 s for 2,000 here, after the commit's own re-preview.
4. **Not measured beyond 5,000 people.** The real estate is smaller today.
