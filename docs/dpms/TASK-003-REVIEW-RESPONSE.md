# DPMS Task 03: response to the conditional approval (items A1–A10)

This answers "Task 03 Conditional Approval, section A". Every item was changed in code and tested by `check:dpms-access`, through the real routes, on a throwaway database. The output is in `TASK-003-TEST-EVIDENCE.txt`; the section numbers below (§) refer to it. Nothing was deployed. DPMS still runs in `root_only` mode in production. Derived-team authorization stays disabled.

## A1. Verified, persistent identity mapping

**Before:** a Root user was "their" HRMS employee whenever exactly one employee had the same work email. That was looked up afresh on every request, so an email change or reuse could move an employee's access to another account.

**Now:**
- A new `dpms_identity_links` record joins a Root user and an HRMS employee **by their record ids**.
- A security administrator over the whole group creates it, with a reason. Nobody verifies their own link.
- One live link per Root user and one per employee, enforced by unique indexes. A link can't be edited, only removed with a reason. Every change is audited.
- **Email changes:** the Root email at verification is stored. If the Root account's email later changes, the link stops counting ("suspended") until it is verified again.
- **Email reuse:** a new Root account that receives an old email gets nothing. The link belongs to the old account's id, and the employee isn't even suggested, because they are linked elsewhere.
- **A matching email is only a suggestion**, shown to administrators. It grants nothing.
- **Self-scoped roles** can be granted only to a verified link, and approvals need one (A1 and §13).
- **Screens:** a new **Identity links** tab (screenshots 19, 20). The person picker shows "verified" or "not verified".

Tests: §1 (verified link; suggestion only; no self-verification; group-only; no double link) and §21 (email change suspends; reused email gets nothing; restoring the email restores the link; a link can't be edited; removal with a reason).

## A2. Impersonation

While somebody views the portal as another person (Root's "view as"):
- every DPMS request is audited (`security.impersonated_access`), with the real person as the actor and whose access was used;
- **every write and every export is refused** (403), and each refusal is audited (`security.impersonation_refused`);
- reads work with the viewed person's own access, never more. Root already builds the identity from the viewed person's record.

Tests: §18 (read allowed and recorded with both names; settings draft, grant and export refused; three refusals recorded).

## A3. Last security administrator: expiry, future-dated grants and concurrency

Only a **lasting** security administrator now counts towards the protection. That means a grant:
- in force now, with **no end date**;
- over the group, of an active role with `security.manage`;
- held by a Root account that is still **active**.

So a grant that will expire, a grant that hasn't started, and a deactivated account are not a safeguard. Revoking, editing or archiving is refused if no lasting administrator would remain. Switching on grants mode is refused until a lasting administrator exists.

Concurrency: two simultaneous revocations are re-checked after both land, and the losing one is rolled back.

Tests: §14 (revoking the last lasting admin is refused while an expiring, a future-dated and a deactivated admin exist; the temporary admin can be removed while a lasting one remains; role edit and archive refused; simultaneous mutual revocation never leaves zero) and §0 (mode switch refused without one).

## A4. Independently authorized full-history access

A full-history grant now needs a stated reason when it is made. **It then gives only in-scope periods until a second security administrator approves it.** The approver:
- isn't whoever made the grant;
- isn't the person it is for;
- manages security over the grant's scope.

The approval is recorded on the grant (who, when, on what basis) and audited (`grant.history_approved`). The screen shows "Full history: waiting for approval", and an Approve action to eligible administrators only (screenshot 21).

Tests: §11 (pending shows in-scope only; granter refused; another company's admin refused; independent group admin approves; full history then visible; second approval refused; recorded).

## A5. Shared-role modifications can't escalate indirectly

A role is shared: what it gains, every holder gains. So nobody may add to a role, or create a role with, a permission they don't hold over the whole group themselves. The refusal names the permissions and is audited (`role.indirect_escalation`). The earlier rules remain:
- nobody widens a role they hold;
- only group-wide security administrators change roles;
- grants are checked permission by permission against the granter's own reach.

Tests: §12 (a security-only administrator can't add `kpi.manage` to HR Admin, nor create a role with it; the role is unchanged).

## A6. No accidental authorization-mode fallback

**Before:** any value of `DPMS_AUTHZ_MODE` other than `grants`, or a missing value, silently meant `root_only`.

**Now:**
- **The mode is recorded in the database** by a deliberate, audited command: `bun run dpms:set-authz-mode <root_only|grants> "<who approved>"`.
- **The server setting must agree with it, or be unset.** A misspelling (`grant`), a disagreement (server `root_only` while DPMS was switched to grants), or `grants` that was never recorded all make **DPMS refuse every request (503)**, root admins included. The screen says why (screenshot 18).
- **With the setting removed, the recorded mode still applies.** Removing the variable can't drop DPMS back to root-only.

Tests: §19 (misspelt → 503; disagreement → 503; unset → recorded grants still enforced; the mode can't be set without a reason), §22 (deliberate switch back to root-only and forward again), §0.

## A7. Scoped audit records

**Before:** a company auditor got every entry about anyone *currently* in their company, including entries from that person's time elsewhere. Entries could also name another company's units and people.

**Now:**
- Each entry is judged **as of when it was recorded**:
  - a person by where they were that day;
  - a unit by where it sat;
  - a period or settings version by its own company.
- Inside a visible entry, any unit or person the auditor couldn't see that day is shown as "(outside your access)".
- The same rule applies to the audit section of a person's page.
- Access-control entries stay group-wide only.

Tests: §20 (Academy's auditor sees only the entry from the transferred employee's Academy time, with her Bangalore manager withheld; Bangalore's auditor sees only the later entry, with her former company withheld; a group auditor sees both in full; the person page follows the same rule) and §17.

## A8. Derived team authorization stays disabled

The `DPMS_ALLOW_DERIVED_TEAM_SCOPES` switch is **removed**. Teams DPMS derives from HRMS team names can't be granted. A grant over one that reached the database anyway grants nothing. Allowing them would now take a code change, made only once HRMS has permanent team IDs (DEP-02). The tests use a stand-in team with a permanent ID for team isolation.

Tests: §3 (team isolation on a permanent-ID team) and §16 (refused; ignored if present; no switch).

## A9. Completion report, screenshots and evidence

- [TASK-003-COMPLETION-REPORT.md](TASK-003-COMPLETION-REPORT.md): updated for A1–A8, with 22 screenshots.
- `TASK-003-TEST-EVIDENCE.txt`: the full access suite and the Task 01 and Task 02 reruns.
- The Root regression summary.

## A10. Why the automated check counts changed

| Suite | Count | When | Why |
|---|---|---|---|
| `check:dpms` (Task 01) | **218** | Task 01 delivery | Its §10 had 19 checks on Task 01's simple settings model. |
| | **207** | Task 02 onwards | Task 02 replaced that model. §10 now has 8 checks of Task 01 behaviour through the new model; the detailed settings checks moved to the Task 02 suite. 218 − 11 = 207. Mapped check by check in [TASK-002-REVIEW-RESPONSE.md](TASK-002-REVIEW-RESPONSE.md). No coverage was removed. |
| `check:dpms-settings` (Task 02) | **192** | Task 02 delivery | |
| | **206** | Task 02 review | +14 in §12b for the review items: rounded-display note, retired versions resolving, citations and policy key, financial-year and date validation, and the database refusing an invalid published version. |
| `check:dpms-access` (Task 03) | **115 → 117 → 121** | during Task 03, before delivery | +2 for managers outside scope not named on a person's page; +4 for the access preview being scoped for company administrators. |
| | **169** | Task 03 review | +48 for A1–A8: identity links (§1, §21), impersonation (§18), last admin with expiring, future and deactivated grants (§14), independent full-history approval (§11), shared-role escalation (§12), mode fallback (§19, §22), scoped audit (§20), derived teams (§16), approvals needing a verified identity (§13). |

**Note:** Root's own `check:access` suite (Root portal access, not DPMS) also has **115** checks. The two numbers are unrelated.

**No check has been deleted or weakened to make a suite pass.** Where behaviour was changed deliberately, the old check was rewritten to test the new rule. For example, "full history needs a recorded approval" became "a second administrator must approve".

## Unresolved items preserved

- Every dependency in [DEPENDENCY-REGISTER.md](DEPENDENCY-REGISTER.md) is still open; nothing was closed or removed. DEP-15 changed: identity now rests on verified links, not email matching.
- The private security remediation register is unchanged apart from its progress log. Its findings remain open and need your authorization to act on.
