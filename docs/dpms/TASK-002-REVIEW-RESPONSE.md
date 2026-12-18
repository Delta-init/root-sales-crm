# DPMS Task 02: response to the conditional-approval review

This answers the items in "Task 02 Conditional Approval § 1". Each statement is backed by a check in `dpms-check` or `dpms-settings-check`. The output is in `TASK-002-TEST-EVIDENCE.txt` and `TASK-003-TEST-EVIDENCE.txt`.

## 1. Why the Task 01 suite went from 218 to 207 checks

Section 10 of the Task 01 suite tested the **Task 01 settings model**, which Task 02 replaced. Its 19 checks were rewritten as 8 checks on the new model. The detailed settings coverage moved to the dedicated Task 02 suite (`dpms-settings-check`). That is 19 − 8 = **11 fewer**, which explains the whole difference: 218 − 11 = 207. No other Task 01 section changed.

Every one of the 19 old checks has a current equivalent. Three had no exact one-for-one equivalent after Task 02, so they were **added in this review** (marked *new*).

| # | Task 01 check (old model) | Covered now by |
|---|---|---|
| 1 | the proposed defaults are valid | dpms §10 "the proposed default policy is valid"; settings §2 "the default bands are valid" |
| 2 | grades that don't reach 0 are refused | dpms §10; settings §2 "a gap at the bottom … is refused" |
| 3 | grades that overlap are refused | settings §2 "two grades starting at the same score overlap" |
| 4 | a grade used twice is refused | settings §2 "a grade code used twice is refused" |
| 5 | a grade above the maximum is refused | settings §2 "a grade starting at or above the maximum is refused" |
| 6 | no grades at all is refused | settings §2 "no bands at all is refused" |
| 7 | an unknown time zone is refused | settings §2 "and an unknown time zone, currency, frequency or year start" |
| 8 | an unknown currency is refused | settings §2 (same check) |
| 9 | five decimal places is refused | settings §4 "precision 5 is refused" |
| 10 | a financial year starting on 13-01 is refused | settings §12b "a financial year starting on 13-01 is refused" *(new)* |
| 11 | an end date before the start is refused | settings §9 (group end date refused); §12b "a company version ending before it starts is refused", "and one ending the day it starts" *(new)* |
| 12 | 94.99 is an A, 95 an A+, 0 an F | dpms §10; settings §1 (15 boundary scores) |
| 13 | the database refuses what the rules refuse | settings §12b "the database itself refuses a published version that breaks the rules" *(new: a model-level rule added in this review)* |
| 14 | a draft can be edited | settings §8 (drafts saved, revised and validated) |
| 15 | a published version can't be edited | dpms §10; settings §9 |
| 16 | not through an update either | dpms §10; settings §9 |
| 17 | it still reads as published | dpms §10 |
| 18 | it can be closed off by a later version | settings §9 "publishing GROUP-V2 closes GROUP-V1 on the day V2 starts" |
| 19 | two versions can't share a number | dpms §10; settings §9 |

**No required coverage was removed.** Settings coverage went from 19 checks in Task 01 to 8 in the Task 01 suite plus 206 in the Task 02 suite.

## 2. Rounded scores can't mislead about the grade

- **Grading** uses the unrounded score by default, as before.
- **New:** every graded result carries a `displayNote` whenever the rounded figure shown falls in a different grade's range. For example, 94.996 gives "Shown as 95.00, which is in A+'s range, but graded A on the unrounded 94.996".
- **The screens show that note** beside the score. The grading preview shows it in amber under the rounded figure.
- **Full calculation precision is always available** as `unrounded` in every result. The preview shows it in its own "Unrounded" column. Future scorecards must store `unrounded` as the value of record and `rounded` for display.
- **Checks:** settings §12b, four checks covering the note, the unrounded value, no note within one grade, and the reverse note when grading on the rounded score.

## 3. Retired policies stay resolvable for historical assessments

A version retired after it took effect keeps its effective range up to the moment it was retired. The resolver finds it for any date inside that range.

| Check | Where |
|---|---|
| A March 2026 date resolves to `BLR-V2` after `BLR-V2` was retired, and cites it with status `retired` | settings §10 and §12b |
| Only a version retired **before it ever started** stops resolving, because it never applied to any day | settings §10 |

## 4. Scorecards can cite every applicable version

The resolver now returns a **`citation`**: every version the answer was built from, base first. Each entry gives its role (`BASE` or `OVERRIDE`), scope, version ID, status and effective dates. It also returns a **`policyKey`** such as `GROUP-V1+BLR-V2`, or `DEFAULTS` before anything is published.

- Per-field `sources` still say which version supplied each individual setting.
- A future scorecard stores `policyKey` and `citation` with its result.
- The Settings and grades screen shows the key a scorecard assessed today would cite.
- **Checks:** settings §12b, four checks covering the citation order, the retired override, the group-only key and the defaults key.

## 5. Evidence and the dependency register are preserved

- `TASK-001-TEST-EVIDENCE.txt`, `TASK-002-TEST-EVIDENCE.txt` and `DEPENDENCY-REGISTER.md` are kept unchanged in `docs/dpms/`. The register is only ever added to.
- This review's results are in `TASK-003-TEST-EVIDENCE.txt`, which also contains the rerun of the Task 02 suite.

## 6. GROUP-V1 stays a draft

- Nothing in the code, migration or tests publishes a policy in any real environment.
- In the **local demo copy only** (a throwaway database), GROUP-V1 and BLR-V1/V2 were published to take the Task 02 screenshots. That database has no connection to any server.
- Production publication waits for management's explicit approval (DEP-10).
