# DPMS Task 03: completion report — Permissions and Access Control

**Status:** built and verified on isolated test data. **Awaiting management approval.** Task 04 has not been started. DPMS is not deployed to production and still runs in `root_only` mode, so no employee-facing access is switched on. The Task 03 changes are not committed yet.

Every result here comes from an automated check against a throwaway database, or from the screens running locally on invented sample data with invented local test users. No production system was read or changed. Anything not built or not verified is marked as such.

Task 02 close-out items are answered in [TASK-002-REVIEW-RESPONSE.md](TASK-002-REVIEW-RESPONSE.md). **The Task 03 conditional-approval items A1–A10 are answered in [TASK-003-REVIEW-RESPONSE.md](TASK-003-REVIEW-RESPONSE.md),** and this report includes them. The security remediation register is kept privately, outside every repository, as instructed.

---

## 1. Updated UI screenshots

From a local copy on sample data. Screenshots 1–7 are in `root_only` mode as the local root admin. Screenshots 8–10 are in grants mode as the same admin, after the bootstrap script made them the first DPMS Super Admin. Screenshots 11–17 are signed in as local test users who hold only their grants. They were taken before the review changes, when Asha's self-access came from her matching email. Since A1 it needs a verified link, which screenshot 20 shows being made, so the result is the same. Screenshots 18–22 show the review changes. Files are in the [Task 03 screenshots folder](screenshots/task-03/).

| # | Screen | What it shows |
|---|---|---|
| 1 | ![](screenshots/task-03/01-roles-directory.jpg) | **Permissions → Roles.** The menu item is active. The 11 starting roles, each with what it can be granted at, its permission count and its active grants. The notice says DPMS is still in root-admin mode and nothing here gives access before grants mode. |
| 2 | ![](screenshots/task-03/02-role-editor.jpg) | **Role editor (Department HOD).** Name, description, allowed scopes, and permissions grouped by module. Permissions for later modules are marked. |
| 3 | ![](screenshots/task-03/03-permission-matrix.jpg) | **Permission matrix:** every permission against every active role. |
| 4 | ![](screenshots/task-03/04-user-access.jpg) | **User access:** who holds which role over what, from when, granted by whom and why. |
| 5 | ![](screenshots/task-03/05-grant-access-form.jpg) | **Grant access:** person (shown with their HRMS ID), role, scope type, scope selector (Sales), effective dates, history access and reason. It states that you can't grant yourself, outside your scope, or beyond your own permissions. |
| 6 | ![](screenshots/task-03/06-effective-access-denied.jpg) | **Effective access, denied.** The Sales HOD over an employee in another company: "Outside every scope the user holds on that day". Their permissions are listed by scope and role. |
| 7 | ![](screenshots/task-03/07-effective-access-allowed.jpg) | **Effective access, allowed.** The same person approving a Sales colleague: "In scope on that day — through Approver (department)". |
| 8 | ![](screenshots/task-03/08-last-security-admin-protected.jpg) | **Grants mode.** Revoking the only security administrator's grant is refused: "This would leave nobody able to manage DPMS security over the group". |
| 9 | ![](screenshots/task-03/09-revoked-grant-history.jpg) | **A revoked grant** stays listed with who revoked it, when and why. The first grant is shown as made by the bootstrap script. |
| 10 | ![](screenshots/task-03/10-security-audit-refusal.jpg) | **Access history and security audit.** Grants, a revocation, and two refused privileged attempts (a self-grant, and removing the last security administrator) in words. |
| 11 | ![](screenshots/task-03/11-hod-overview-partial.jpg) | **Signed in as the Sales HOD.** The menu shows only Overview, Organization and Employees. The overview says it is a partial view and counts only Sales. No sync or group-wide counts. |
| 12 | ![](screenshots/task-03/12-hod-employees-scoped.jpg) | **The HOD's Employees list:** only people in Sales today, including a resigned one. Nobody from other departments or the other company. |
| 13 | ![](screenshots/task-03/13-hod-organization-scoped.jpg) | **The HOD's Organization tree** starts at Sales. The group and company above it are not shown. |
| 14 | ![](screenshots/task-03/14-hod-transfer-period-hidden.jpg) | **A transferred employee seen by the HOD:** only her Sales period. "1 other period is outside your access and not shown". Her manager from the other company isn't named. |
| 15 | ![](screenshots/task-03/15-hod-other-company-not-found.jpg) | **The other company's employee, opened by direct URL:** "Employee not found". Nothing confirms that the person exists. |
| 16 | ![](screenshots/task-03/16-hod-permissions-refused.jpg) | **The Permissions page by direct URL** without `security.manage`: "Your DPMS access doesn't cover this". |
| 17 | ![](screenshots/task-03/17-employee-sees-only-self.jpg) | **Signed in as an employee (Self):** one person, herself. Her manager isn't named because he is outside her access. |
| 18 | ![](screenshots/task-03/18-mode-mismatch-refused.jpg) | **A6, no silent fallback.** The server is set to grants mode, but grants mode was never recorded with `dpms:set-authz-mode`. DPMS refuses everyone, root admin included, and says why, instead of quietly running root-only. |
| 19 | ![](screenshots/task-03/19-identity-verify-suggested.jpg) | **A1, verifying an identity.** The person picker shows Rahul as "HRMS e-001? (not verified)": the email match is only a suggestion. The administrator records how the identity was checked. |
| 20 | ![](screenshots/task-03/20-identity-links-verified.jpg) | **A1, identity links:** two verified links, each with who verified it, when and how. Links can be removed with a reason, never edited. |
| 21 | ![](screenshots/task-03/21-full-history-waiting-approval.jpg) | **A4, full history waiting for approval.** Until a second administrator approves it, the grant shows in-scope periods only. The administrator who granted it is offered no Approve action. |
| 22 | ![](screenshots/task-03/22-security-audit-identity-and-mode.jpg) | **Security audit:** identity links verified, the mode change recorded with its script, and the refused attempts by the Sales HOD to open Permissions. |

## 2. Role and permission matrix

**22 permissions:** the brief's 19, plus `sync.view` and `sync.run` for the existing sync screen, plus `policy.view`, which separates reading policies from managing them. *Enforced now* means an endpoint checks it today. The others are registered for later modules and grant nothing yet.

| Brief item | Permission | Module | Enforced now | Grantable at |
|---|---|---|---|---|
| Viewing organization records | `org.view` | Organization | Yes | Self, Employee, Team, Department, Company, Group |
| — (existing sync screen) | `sync.view`, `sync.run` | Sync | Yes | Group |
| Viewing employee performance | `perf.employee.view` | Performance | Later task | Self, Employee, Team, Department, Company, Group |
| Viewing team performance | `perf.team.view` | Performance | Later task | Team, Department, Company, Group |
| Viewing department performance | `perf.department.view` | Performance | Later task | Department, Company, Group |
| Viewing company performance | `perf.company.view` | Performance | Later task | Company, Group |
| Viewing group performance | `perf.group.view` | Performance | Later task | Group |
| Managing KPI definitions | `kpi.manage` | KPIs | Later task | Department, Company, Group |
| Managing data sources | `datasource.manage` | KPIs | Later task | Company, Group |
| Managing scorecard templates | `template.manage` | KPIs | Later task | Department, Company, Group |
| Managing assignments and targets | `assignment.manage` | KPIs | Later task | Team, Department, Company, Group |
| Managing grading and performance policies | `policy.view`, `policy.manage` | Policy | Yes | Company, Group |
| Submitting manual assessments | `assessment.submit` | Assessments | Later task | Employee, Team, Department, Company, Group |
| Reviewing assessments | `assessment.review` | Assessments | Later task | Employee, Team, Department, Company, Group |
| Approving assessments | `assessment.approve` | Assessments | Later task | Employee, Team, Department, Company, Group |
| Publishing report cards | `reportcard.publish` | Reports | Later task | Department, Company, Group |
| Closing and reopening periods | `period.manage` | Assessments | Later task | Company, Group |
| Exporting reports | `report.export` | Reports | Yes | Self, Employee, Team, Department, Company, Group |
| Viewing audit records | `audit.view` | Security | Yes | Company, Group |
| Managing roles and permissions | `security.manage` | Security | Yes | Company, Group |

**Starting roles** (all editable; none names a user or company):

| Permission | Super Admin | Group Mgmt | Company Admin | KPI Admin | HR Admin | Dept HOD | Team Mgr | Employee | Reviewer | Approver | Auditor |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `org.view` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `sync.view` | ✓ | ✓ |  |  |  |  |  |  |  |  | ✓ |
| `sync.run` | ✓ |  |  |  |  |  |  |  |  |  |  |
| `perf.employee.view` | ✓ | ✓ | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| `perf.team.view` | ✓ | ✓ | ✓ |  |  | ✓ | ✓ |  |  |  |  |
| `perf.department.view` | ✓ | ✓ | ✓ |  |  | ✓ |  |  |  |  |  |
| `perf.company.view` | ✓ | ✓ | ✓ |  |  |  |  |  |  |  |  |
| `perf.group.view` | ✓ | ✓ |  |  |  |  |  |  |  |  |  |
| `kpi.manage` | ✓ |  |  | ✓ |  |  |  |  |  |  |  |
| `datasource.manage` | ✓ |  |  | ✓ |  |  |  |  |  |  |  |
| `template.manage` | ✓ |  |  | ✓ |  |  |  |  |  |  |  |
| `assignment.manage` | ✓ |  | ✓ |  | ✓ |  |  |  |  |  |  |
| `policy.view` | ✓ | ✓ | ✓ | ✓ |  |  |  |  |  |  | ✓ |
| `policy.manage` | ✓ |  | ✓ |  |  |  |  |  |  |  |  |
| `assessment.submit` | ✓ |  |  |  |  |  | ✓ |  |  |  |  |
| `assessment.review` | ✓ |  |  |  |  | ✓ |  |  | ✓ |  |  |
| `assessment.approve` | ✓ |  |  |  |  |  |  |  |  | ✓ |  |
| `reportcard.publish` | ✓ |  |  |  |  |  |  |  |  |  |  |
| `period.manage` | ✓ |  |  |  |  |  |  |  |  |  |  |
| `report.export` | ✓ | ✓ | ✓ |  | ✓ |  |  |  |  |  |  |
| `audit.view` | ✓ | ✓ | ✓ |  |  |  |  |  |  |  | ✓ |
| `security.manage` | ✓ |  | ✓ |  |  |  |  |  |  |  |  |
| **Granted at** | Group | Group | Company | Dept, Company, Group | Dept, Company, Group | Department | Team | Self | Emp, Team, Dept, Company | Emp, Team, Dept, Company | Company, Group |

**Decisions for management** (they are in the starting roles, and can be changed in the role editor):

- Company Administrators hold `security.manage` and `policy.manage` for their own company.
- Only the Super Admin runs the HRMS sync.
- Approval is a separate role from review.

## 3. Backend implementation summary

- **One engine** in `backend/src/services/dpms/authz/`:
  - `permissions.ts`: the registry and starting roles;
  - `engine.ts`: identity, grants, dated scope decisions, history and the approval check;
  - `admin.ts`: roles, grants, revocation, effective-access preview and the security audit.
- **One middleware** (`middleware/dpmsAuth.ts`):
  - `dpmsAccess` builds the user's access once per request;
  - `requirePermission` guards every route;
  - `notImpersonating` blocks access changes while viewing as somebody else.
- **Every route** in `dpmsRoutes.ts` is guarded. Every reader in `readService.ts` filters its query, counts, facets, search, export and audit by the user's access.
- **Review additions:**
  - verified identity links (`verifyIdentityLink`, `removeIdentityLink`; `resolveIdentity` reads links only);
  - the recorded mode (`resolveMode`, `setAuthzMode`; fail closed with 503);
  - impersonation read-only and audited (`impersonatedAccess` in the middleware);
  - lasting-admin counting;
  - independent full-history approval (`approveHistory`);
  - no indirect role escalation;
  - audit entries judged as of when recorded, and redacted (`auditEntryVisible`, `seerFor` in `readService.ts`).
- **Root is not touched** outside DPMS. Root roles, Root access rows and provisioning are unchanged.

Details and rules are in [TASK-003.md](TASK-003.md):

- §2 identity;
- §4 scopes;
- §5 decisions;
- §6 history;
- §7 separation of duties;
- §8 switching on;
- §9 Root provisioning review.

## 4. Database schema and indexes

| Collection | Fields | Indexes and guards |
|---|---|---|
| `dpms_roles` (new) | tenant, key, name, description, permissions[], scopes[], template, status (active or archived), revision, createdByEmail, updatedByEmail, timestamps | **Indexes:** unique `{tenant, key}`; unique `one_active_name` `{tenant, name}` (partial: active). **Guards:** deletes, `updateMany` and `replaceOne` refused; edits need the current revision. |
| `dpms_grants` (new; replaces the unused Task 01 placeholder model of the same name) | tenant, principal (`AdminUser`), principalEmail, role, roleKey, scopeType, scope, validFrom, validTo, historyAccess, historyApprovalRef, historyApprovedAt, historyApprovedBy, historyApprovedByEmail, historyApprovalNote, reason, grantedBy, grantedByEmail, revokedAt, revokedBy, revokedByEmail, revokeReason, timestamps | **Indexes:** `{tenant, principal, revokedAt}`, `{tenant, role, revokedAt}`, `{tenant, scopeType, scope}`; unique `one_grant_per_start` `{tenant, principal, role, scopeType, scope, validFrom}` (partial: not revoked). **Guards:** a saved grant may change only its revocation fields; deletes, `updateMany` and `replaceOne` refused. |
| `dpms_identity_links` (new, review A1) | tenant, adminUser, employee, hrmsId, rootEmailAtVerification, hrmsEmailAtVerification, verifiedBy, verifiedByEmail, reason, removedAt, removedBy, removedByEmail, removeReason, createdAt | **Indexes:** unique `one_link_per_user` `{tenant, adminUser}` and `one_link_per_employee` `{tenant, employee}` (partial: not removed). **Guards:** no update, replace or delete; removal only through the service. |
| `dpms_system_state` (new, review A6) | tenant, authzMode, changedAt, changedByEmail, reason | **Indexes:** unique `{tenant}`. **Guards:** can't be deleted; set only by `dpms:set-authz-mode`. |
| `dpms_audit` (existing) | New entity types `role`, `grant`, `security`; actions `role.created`, `role.updated`, `role.archived`, `grant.created`, `grant.revoked`, `security.denied`, `report.exported` | Unchanged: entries can't be edited or deleted. |

`dpms:migrate` creates the two collections and their indexes and seeds the 11 roles. It is idempotent and never overwrites an edited role. Its dry run lists what it would do.

## 5. API documentation

All routes are under `/api/v1/dpms`, behind Root's `authenticate` and DPMS's `dpmsAccess`. The table of routes and the permission each needs is in [TASK-003.md §11](TASK-003.md). **Request bodies for the new endpoints:**

- `POST /security/roles`: `{ name, description?, permissions[], scopes[] }` → 201, the role.
- `PUT /security/roles/:id`: `{ name, description, permissions[], scopes[], expected_revision }`. Returns 200, or 409 if somebody else changed the role.
- `POST /security/roles/:id/archive`: `{ reason }`.
- `POST /security/grants`: `{ principal, role, scope_type, scope?, valid_from? (YYYY-MM-DD), valid_to?, history_access?, history_approval_ref?, reason }`. Returns 201, or one of:
  - 403: self-grant, outside your scope, or escalation (the refusal names the missing permissions);
  - 409: overlap;
  - 422: invalid, or a derived team.
- `POST /security/grants/:id/revoke`: `{ reason }`. Returns 200; 409 if already revoked or the last security admin.
- `POST /security/grants/:id/approve-history`: `{ note }`. Returns 200, or one of:
  - 403: the granter, the grantee, or outside your scope;
  - 409: already approved, revoked, or not a full-history grant.
- `POST /security/identity-links`: `{ principal, employee, reason }`. Returns 201, or one of:
  - 403: yourself, or without group-wide security;
  - 409: either side already linked;
  - 422: invalid.
- `POST /security/identity-links/:id/remove`: `{ reason }`.
- `GET /security/effective?principal=&permission=&employee=|unit=&date=`: returns `{ person, identity, mode, note, grants[], permissions{perm: [{scopeType, scope, role}]}, decision{allowed, via, reason} }`.
- `GET /me`: returns `{ mode, rootAdminBypass, principal{adminId, email, rootRole, employee, identityNote}, grants[], permissions[] }`.

**Errors:** 401 not signed in; 403 no permission or a refused attempt; 404 outside scope or not found; 409 conflict; 422 invalid.

## 6. Authorization test evidence

`bun run check:dpms-access` runs the real routes and middleware in grants mode, on a throwaway database. **Result: all 169 checks passed.** The full output is in [TASK-003-TEST-EVIDENCE.txt](TASK-003-TEST-EVIDENCE.txt).

The fixture:

- a group with two companies;
- Sales (with two derived teams) and IT in one company, Operations in the other;
- six employees, including one transferred across companies on 1 June 2026 and one resigned;
- 18 Root users with different grants.

| Brief §12 item | Result | Where in the evidence |
|---|---|---|
| Employee self-access | **Pass** | §2: only their own record, page and count; a colleague's page is 404 |
| Unauthorized employee access | **Pass** | §1: no sign-in 401; a Root user with no grant gets 403 on every endpoint; §2–§5 |
| Team isolation | **Pass** | §3: the team manager sees their team, not the sister team; search finds nothing |
| Department isolation | **Pass** | §4: the HOD sees Sales today; not IT, not the other company; filters for other units are empty; the tree and filters are limited |
| Company isolation | **Pass** | §5: lists, trees, pages, overview, policies and resolve are limited to their company; group policy is readable but not changeable |
| Authorized group access | **Pass** | §6: group management sees everyone and the whole tree, but can't change the group policy |
| Multiple role assignments | **Pass** | §7: an IT HOD who also reviews one employee in the other company sees exactly the union |
| Expired permission grants | **Pass** | §8: expired and not-yet-started grants give nothing, and are labelled so |
| Revoked permissions | **Pass** | §8: access stops at once; a reason is required; revoking twice is refused; a revoked grant can't be revived |
| Direct API access without UI permissions | **Pass** | §9: sync, audit and security endpoints refused for an HOD |
| Manipulated employee and company IDs | **Pass** | §5, §9: other-company IDs are 404 or empty; a made-up ID is 404; a malformed ID is 400 |
| Unauthorized list, search, count and export results | **Pass** | §10: search and counts are scoped; export is refused without `report.export`; a company admin's export holds only their company, and is audited |
| Historical employee transfers | **Pass** | §11: visible before the move and not after; only in-scope periods; no current company; the new company doesn't see her past; full history only with an approval reference |
| Resigned employees | **Pass** | §11: still visible to their scope; listed under "left"; a manager outside scope isn't named |
| Privilege escalation | **Pass** | §12: no grant without `security.manage`; no self-grant; no grant outside scope or above one's own permissions; no role widening by a holder; company admins can't edit roles |
| Self-approval prevention | **Pass** | §13: nobody approves their own assessment; nor one they submitted or adjusted; nor twice; nor outside scope; root admins don't approve |
| Unauthorized role assignment | **Pass** | §12: a role at a scope it isn't made for (422); revoking in another company (403); company admins see only their company's grants, and their access preview shows only grants in their company (another company's target is 404) |
| Audit history integrity | **Pass** | §17: every action and refusal recorded with actor and detail; entries and grants can't be edited or deleted; company auditors don't see access history |
| Concurrent permission changes | **Pass** | §14–§15: simultaneous mutual revocations never leave zero security admins; two edits of one role give one save and one 409; a double-submitted grant makes one |
| Derived team IDs | **Pass** | §16: refused for new grants and ignored in existing ones when the flag is off |
| DPMS access never grants Root or connected-system privileges | **Pass** | §12, §22: Root role and Access rows unchanged; `root_only` mode unchanged |
| **Review A1:** verified identity; email change or reuse carries nothing | **Pass** | §1, §21 |
| **Review A2:** impersonation is read-only and audited | **Pass** | §18 |
| **Review A3:** last admin with expiring, future-dated and deactivated grants, and concurrency | **Pass** | §0, §14 |
| **Review A4:** full history needs an independent approval | **Pass** | §11 |
| **Review A5:** shared-role edits can't escalate | **Pass** | §12 |
| **Review A6:** no accidental mode fallback | **Pass** | §19, §22 |
| **Review A7:** scoped audit records, judged as of when recorded and redacted | **Pass** | §20 |
| **Review A8:** derived teams stay disabled | **Pass** | §3, §16 |
| Task 01 and Task 02 regressions | **Pass** | §7 below |

## 7. Regression test results

All 35 Root check suites were run on the final Task 03 code, including the review changes. The three DPMS suites are among them. Each suite used its own throwaway database.

| Result | Suites |
|---|---|
| **Pass: 33 suites, 2,396 checks** | access (115), backups (106), bangalore-revenue (15), booked-meetings (15), calls (27), class-tv (53), commission-plan (57), crm-lead-moves (50), crm-leads (27), cs-mentors-tv (21), cs-tv-amounts (56), cses (56), dgo-achievers (41), dgo-kpi-facts (37), **dpms-access (169)**, **dpms (207)**, **dpms-settings (206)**, enrolment-flow (7), meetings-report (34), mentor-kpi (94), mentors-tv (19), move-close-to-draw (28), office-lock (138), old-books (16), pending (31), pocket (86), sales-pending (111), sales-report (29), sales-tv (124), salespeople (39), traffic (305), traffic-lead-detail (47), tv-media (30) |
| **Fail, already there before DPMS** | commission-engine **165 of 167** and crm-commission **41 of 42**: the same Bangalore commission-plan checks that fail on the code from before any DPMS work (commit `5360008`). Unchanged by Task 03. DEP-09. |
| New regressions | **None** |

**Type-checks:** backend and web, both clean.

**Task 01 and Task 02:**
- `check:dpms` 207/207 and `check:dpms-settings` 206/206, in `root_only` mode with no recorded mode. That is production's situation today.
- The count history is explained in [TASK-003-REVIEW-RESPONSE.md](TASK-003-REVIEW-RESPONSE.md), item A10.

## 8. Modified files

**Backend, new:**

- `src/services/dpms/authz/permissions.ts`, `engine.ts`, `admin.ts`
- `src/middleware/dpmsAuth.ts`
- `src/models/dpms/accessModels.ts`
- `src/scripts/dpms-access-check.ts`, `scripts/dpms-access-check.sh`
- `src/scripts/dpms-grant-bootstrap.ts`
- `src/scripts/dpms-set-authz-mode.ts` (review A6)

**Backend, changed:**

- `src/routes/dpmsRoutes.ts`: guards on every route.
- `src/controllers/dpmsController.ts`: access passed to every reader; settings guards; export; security handlers.
- `src/services/dpms/readService.ts`: scoped reads, counts, facets, export and audit; hidden periods; managers out of scope.
- `src/models/dpms/configModels.ts` and `index.ts`: the old grant placeholder removed; the Task 02 validity hook.
- `src/scripts/dpms-migrate.ts`: role seeding.
- `package.json`: `check:dpms-access`, `dpms:bootstrap-admin`, `check:dpms-settings`.
- **Task 02 review:** `src/services/dpms/policy/scoring.ts` (display note), `service.ts` (citation, policy key), `src/scripts/dpms-settings-check.ts` (§12b).

**Web, new:**

- `app/dpms/permissions/page.tsx`
- `components/dpms/permissionsApi.ts`

**Web, changed:**

- `app/dpms/layout.tsx`: entry by DPMS access via `/me`.
- `components/dpms/DpmsShell.tsx`: Permissions active; menu by permission.
- `components/dpms/api.ts`: labels, the `Me` type, refusal wording.
- `components/dpms/parts.tsx`: sync status only with `sync.view`; refusal text.
- `components/dpms/AuditList.tsx`
- `app/dpms/page.tsx`: partial view.
- `app/dpms/organization/page.tsx`: tree from the top visible unit.
- `app/dpms/employees/page.tsx`
- `app/dpms/employees/[id]/page.tsx`: hidden periods; audit only with access.
- **Task 02 review:** `app/dpms/settings/page.tsx`, `components/dpms/settingsApi.ts`, `components/dpms/settingsParts.tsx`.

**Docs:**

- `docs/dpms/TASK-003.md`, `TASK-003-COMPLETION-REPORT.md`, `TASK-003-TEST-EVIDENCE.txt`, `TASK-003-REVIEW-RESPONSE.md`
- `TASK-002-REVIEW-RESPONSE.md`
- `DEPENDENCY-REGISTER.md`: added to, nothing removed
- `screenshots/task-03/`

## 9. Outstanding issues and technical dependencies

All are in [DEPENDENCY-REGISTER.md](DEPENDENCY-REGISTER.md). None is marked resolved.

**New with Task 03:**

- **DEP-14 (blocker):** grants mode needs management approval of the role matrix, a bootstrap admin, and verification against real HRMS data.
- **DEP-15:** identity links must be verified one by one before self-access and approvals.
- **DEP-16:** the assessment module must call the separation-of-duties check.
- **DEP-17:** Root's automatic top-role provisioning awaits a decision.

**Progress on open items:**

- **DEP-07** (entity-scoped permissions) is built and tested, and stays open until DEP-14.
- **DEP-02:** derived teams are gated off by default.

**Still open:** DEP-01 to DEP-06, DEP-08 to DEP-13.

**Limitations of this delivery:**

- **Not switched on.** DPMS stays in `root_only` mode, so in production only root admins can use it, exactly as before. Grants made now take effect only when the mode is changed.
- **Local demo only.** The screenshots' test users, grants and bootstrap exist only in the local throwaway database.
- **Group-wide role management.** Only a group-wide security admin can change roles. A company admin grants the existing roles within their company and their own permissions.

## 10. Completion

| Brief item | State |
|---|---|
| 1. Task 02 close-out | Done: [TASK-002-REVIEW-RESPONSE.md](TASK-002-REVIEW-RESPONSE.md). GROUP-V1 remains a draft. |
| 2. Security remediation register | Done, privately, outside every repository. Nothing executed in production. |
| 4. Authentication | Done: Root sign-in only; HRMS identity by verified ID link (review A1); impersonation read-only and audited (A2) |
| 5. Roles | Done: 11 configurable starting roles; custom roles; nothing hardcoded |
| 6. Permission actions | Done: all 19, plus 3 more; later modules registered |
| 7. Entity-scoped authorization | Done: six scopes, multiple grants, effective dates, deny by default, no cross-company leakage, derived teams gated |
| 8. Historical access | Done: in-scope periods by default; full history needs an approval |
| 9. Separation of duties | Done: no self-approval, no sole approver, no self-grant or escalation, last admin protected, all audited |
| 10. UI | Done: roles directory, role editor, matrix, user access, scope selector, effective dates, effective-access preview, access history, security audit |
| 11. Backend architecture | Done: central middleware plus resource-level checks on queries, counts, filters, details, search, exports and audit. Root provisioning reviewed (TASK-003 §9). |
| 12. Automated tests | Done: 169 authorization checks, Task 01 and Task 02 suites, all Root suites, both type-checks |
| 13. Scope restrictions | Respected: no KPIs, data sources or score engine; employee access not switched on; not deployed; Root administrator behaviour unchanged |

Waiting for management approval before Task 04.
