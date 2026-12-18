# DPMS Task 03: Permissions and Access Control (implementation documentation)

Task 03 gives DPMS one central authorization engine. Every DPMS API asks it, every time, whether this person may do this to this record on this day. It decides from **roles** (named sets of permissions), **grants** (a role given to one person over one part of the organization, between two dates) and the **organization history** DPMS already holds from HRMS.

It covers:

- Root identities mapped to HRMS employees;
- 11 configurable starting roles and 22 permissions;
- six scope types;
- dated, revocable grants;
- deny by default;
- rules for transferred and resigned employees;
- separation of duties;
- a security audit;
- the Permissions screens.

It does **not** include department KPIs, the Data Source Manager, the score calculation engine or assessments. Their permissions are registered now and grant nothing until those modules exist. **Employee-facing access is not switched on:** DPMS still runs in `root_only` mode, exactly as before Task 03, until management approves grants mode (§9).

---

## 1. Principles

- **Deny by default.** No grant means no access, including for Root root admins once grants mode is on.
- **The server decides.** The screens hide what a person can't use as a courtesy. Every endpoint checks again, and the checks also filter queries, counts, filters, search, exports and audit records.
- **One identity: the Root session.** DPMS has no passwords. Who you are comes from your Root sign-in. An employee ID in a request is only ever the *target* of a check, never proof of who is asking.
- **A reporting line is not access.** Being someone's manager in HRMS gives nothing. Access comes only from a grant.
- **History is scoped too.** A scope shows a person's periods inside that scope, not their whole career. Seeing more needs a separately approved full-history grant.
- **Nothing is deleted.** Grants are revoked, roles are archived, and both are audited. The database refuses deletes.

## 2. Identity (`services/dpms/authz/engine.ts`, `resolveIdentity`)

- The signed-in Root user (`AdminUser`, from the existing JWT) is the **principal**.
- **The principal is linked to an HRMS employee only by a verified identity link** (`dpms_identity_links`, Task 03 review A1). The link joins the Root user's record ID and the employee's DPMS record (with its HRMS ID).
  - **Who verifies it:** a security administrator over the whole group, with a reason, never for themselves.
  - **One live link** per Root user and per employee.
  - **Never edited;** removed with a reason.
- **The Root email at verification is stored.** If the Root account's email changes, the link is *suspended* until verified again. An email given to a new account carries nothing, because the link belongs to the old account's ID.
- **A matching work email is only a suggestion** for administrators ("Not verified. Suggested by work email: HRMS employee …"). It grants nothing.
- **Self-access (scope SELF) and approvals use only a verified link.** A request can't say "I am employee X".
- **A person viewing the portal *as somebody else*** (Root's impersonation) can only read, with the viewed person's access (A2):
  - every DPMS request is audited with both names;
  - every write and every export is refused and audited.

## 3. Permissions and roles (`services/dpms/authz/permissions.ts`)

**Permissions.** There are 22 permissions:

- the 19 the brief lists;
- `sync.view` and `sync.run`, for the existing HRMS sync screen;
- `policy.view`, so reading performance policies is separate from managing them.

Each permission states the scopes it makes sense at; a grant applies only the permissions valid at its scope. **Enforced now:** `org.view`, `sync.view`, `sync.run`, `policy.view`, `policy.manage`, `report.export`, `audit.view`, `security.manage`. The others are registered for later modules and grant nothing yet.

**Roles.** The 11 starting roles are seeded by `dpms:migrate`. Their names, descriptions, permissions and allowed scopes are editable, and new roles can be created. The migration never overwrites a role somebody has edited. No user or company is hardcoded. The full matrix is in the completion report §2.

## 4. Scopes and grants

| Scope | Covers | Typical role |
|---|---|---|
| Self | The principal's own HRMS record | Employee |
| Assigned employee | One named employee | Reviewer, Approver |
| Assigned team | A team and its people | Team Manager |
| Assigned department | A department, its sub-departments and teams, and their people | Department HOD |
| Assigned company | A company and everything under it | Company Administrator |
| Authorized group | The whole group | Group Management, DPMS Super Admin |

A **grant** records:

- principal, role, scope, valid from and valid until (Dubai calendar days);
- history access: *in-scope periods* or *full history* (which needs an approval reference);
- reason, and who granted it;
- if revoked: when, by whom and why.

Further rules:

- A person may hold several grants, and their permissions add up.
- Grants that haven't started, have ended, have been revoked, or whose role is archived give nothing.
- The same role over the same scope can't be granted twice with overlapping dates.

**Derived teams.** HRMS has no team master, so DPMS identifies a team by its department plus its name (DEP-02). Such teams are **never** used for access:
- granting one is refused;
- a grant over one that reached the database anyway gives nothing;
- there is no switch: allowing them is a code change, made only after DEP-02 (A8).

Grant at department scope until then.

## 5. Deciding access (`class Access`)

- **Membership is dated.** Somebody is in a unit on a day if their assignment for that day says so. Units are matched with the parent chain as it was on that day, not as it is now.
- **List and count endpoints** filter to people and units visible on the as-of date. The overview says "partial view" and leaves group-wide figures out. A filter naming a company or unit outside the user's scope returns nothing. Asking for that company's tree by ID returns "not found".
- **Detail endpoints** return "not found", not "forbidden", for anybody the user never reaches, so an ID can't be probed.
- **Exports** need `report.export` as well as `org.view`, contain only visible rows, neutralise spreadsheet formulas, and are audited (`report.exported`).
- **Audit records:**
  - a group-wide auditor sees everything;
  - a company auditor sees events about their companies' employees, units, assignments and settings;
  - access-control events (roles, grants, refusals) are visible only to group-wide access.
- **Security screens:** a company's security admin sees, and previews, only grants over their own companies. Group-wide and other companies' grants are left out, and another company's target is "not found".
- **Policy endpoints:** company-scoped holders may read the group policy they inherit, and manage only their own company's override.

## 6. Transfers and resignations

- **Default (in-scope periods).** A person who moved is visible to a scope only for the periods they were inside it. Their other periods are hidden, with a count ("1 other period is outside your access"). Their current company is named only if the viewer can see them today. Their manager is named only if the viewer can see that manager too.
- **Full history.** A grant with full-history access shows the whole career of people who are in scope *today*. It states why it is needed when made, and then gives **only in-scope periods until a second security administrator approves it** (A4). That administrator isn't the granter or the grantee, and manages security over the scope. So a current manager never gets someone's previous company records automatically.
- **Resigned employees** stay visible to the scopes that covered them, and are listed under "people who left".

## 7. Separation of duties

- **Nobody grants themselves anything.** The attempt is refused (403) and recorded as `security.denied`.
- **No escalation.** A grant may cover only the granter's own scope, and only permissions the granter holds over that scope. For example, a company admin can't hand out `kpi.manage`. The missing permissions are named in the refusal and in the audit.
- **Roles are group-wide,** so only group-wide security admins can create, edit or archive them.
  - Nobody can widen a role they hold.
  - A role is shared, so nobody may add to a role, or create one with, a permission they don't hold over the whole group (A5).
- **The last security administrator is protected (A3).** Only a *lasting* administrator counts: a grant in force now, with no end date, over the group, of an active role with `security.manage`, held by an active Root account. Expiring grants, future-dated grants and deactivated accounts don't count. These actions are refused (409) if no lasting administrator would remain:
  - revoking a security-admin grant;
  - removing `security.manage` from such a role;
  - archiving such a role.

  Two simultaneous revocations are checked again after both land, and the second is rolled back. Grants mode can't be switched on without a lasting administrator.
- **Approvals.** `approvalDecision` is ready for the assessment module:
  - nobody approves their own assessment;
  - the submitter or an adjuster is never the approver, so never the sole approver;
  - nobody approves twice;
  - the approver needs `assessment.approve` over that employee on that day;
  - a Root root admin doesn't approve by default;
  - the approver needs a verified identity link, and an email match to the assessed employee also counts as "their own".
- **Every grant, revocation and role change is audited** with actor, reason, before and after. So is every refused privileged attempt. Audit entries and grants can't be edited or deleted.

## 8. Modes and switching on

**The two modes:**
- `root_only`: as before Task 03. Only Root root admins get in, and they pass every check.
- `grants`: the engine decides for everyone, root admins included.

**The mode in force is the one recorded** in `dpms_system_state` by `bun run dpms:set-authz-mode <root_only|grants> "<who approved>"`. That command is audited, and refuses `grants` until a lasting security administrator exists. With nothing recorded, the mode is `root_only`.

**The server's `DPMS_AUTHZ_MODE` must be unset or equal to the recorded mode (A6).** DPMS refuses every request (503) and says why if:
- the variable is misspelt;
- it disagrees with the recorded mode;
- it is `grants` while nothing is recorded.

Removing the variable keeps the recorded mode, so there is no silent fallback either way.

To switch on, after approval:

1. Run `dpms:migrate`, which creates the collections and seeds the roles.
2. Run `bun run dpms:bootstrap-admin <email> "<who approved, when>"` once. It grants the first DPMS Super Admin, is audited, and refuses to run if a security admin already exists.
3. A second security administrator is granted in **Permissions**. Each person's identity link is verified in **Permissions → Identity links**, and access is granted.
4. Run `bun run dpms:set-authz-mode grants "<who approved>"`, then set `DPMS_AUTHZ_MODE=grants` (or leave it unset) and restart.

## 9. Root's automatic top-role provisioning (reviewed)

- **What Root does.** When a Root **root admin** opens a connected system where they have no account, Root creates one with that system's top role (`ssoService.launch`, commit `5360008`). It never raises an existing account.
- **DPMS cannot trigger it.** DPMS grants live only in `dpms_grants`. They never change a Root role (`AdminUser.role`) or Root's per-system access rows. Two checks prove this:
  - access check §12 shows a granted user is still a `member` with no new Access rows;
  - §18 shows grants mode doesn't make a member a root admin.

  So DPMS access never results in administrator privileges in another system.
- **Recommendation, not yet changed.** The provisioning itself is a privileged side effect of a single click. It is SEC-10 in the private remediation register, with the recommendation to make it opt-in per system (off by default). Root's existing administrator behaviour is left unchanged until management decides, as the brief instructs.

## 10. Database

| Collection | Holds | Indexes |
|---|---|---|
| `dpms_roles` | Roles: key, name, description, permissions, allowed scopes, starting-role flag, status (active or archived), revision, created and updated by | unique `{tenant, key}`; unique active name (`one_active_name`, partial on status active) |
| `dpms_grants` | Grants (§4), with the full-history approval: `historyApprovedAt`, `historyApprovedBy`, `historyApprovedByEmail`, `historyApprovalNote` | `{tenant, principal, revokedAt}`; `{tenant, role, revokedAt}`; `{tenant, scopeType, scope}`; unique `one_grant_per_start` `{tenant, principal, role, scopeType, scope, validFrom}`, partial on not revoked |
| `dpms_identity_links` | Verified links: adminUser, employee, hrmsId, rootEmailAtVerification, hrmsEmailAtVerification, verifiedBy, verifiedByEmail, reason, removedAt, removedBy, removedByEmail, removeReason | unique `one_link_per_user` `{tenant, adminUser}` and `one_link_per_employee` `{tenant, employee}`, both partial on not removed |
| `dpms_system_state` | The recorded authorization mode: authzMode, changedAt, changedByEmail, reason | unique `{tenant}` |

**Guards in the models:**

- Roles and grants refuse deletes, `updateMany` and `replaceOne`.
- A saved grant may change only its revocation and history-approval fields, so a revoked grant can't be revived.
- Identity links refuse every update, replace and delete; they are removed by a conditional update in the service.
- The recorded mode can't be deleted.
- Role edits carry the revision they started from. A concurrent edit gets 409 ("reload").

All security events go to the existing `dpms_audit` collection (entity types `role`, `grant`, `security`).

## 11. API (all under `/api/v1/dpms`, behind Root `authenticate` and `dpmsAccess`)

| Method and path | Needs | Purpose |
|---|---|---|
| `GET /me` | signed in | Mode, principal and HRMS link, active grants, permissions |
| `GET /sync-status`, `/sync-runs`, `/sync-runs/:id`, `/sync-items` | `sync.view` | Sync status and history |
| `POST /sync-runs` | `sync.run` | Start a sync |
| `GET /overview`, `/organizations`, `/facets`, `/employees`, `/employees/:id` | `org.view` | Scoped reads (§5) |
| `GET /employees/export` | `report.export` + `org.view` | Scoped CSV export |
| `GET /audit-events` | `audit.view` | Scoped audit |
| `GET /settings/*`, `POST /settings/preview` | `policy.view` | Policies the user may read |
| `POST/PUT/DELETE /settings/versions…`, `…/publish`, `…/retire` | `policy.manage` | Only within the user's scope |
| `GET /security/permissions` | `security.manage` | Permission registry and starting roles |
| `GET /security/roles`; `POST /security/roles`; `PUT /security/roles/:id`; `POST /security/roles/:id/archive` | `security.manage` (changes: group-wide, not while impersonating) | Roles |
| `GET /security/grants`; `POST /security/grants`; `POST /security/grants/:id/revoke` | `security.manage` (scoped; changes not while impersonating) | Grants |
| `POST /security/grants/:id/approve-history` | `security.manage` (not the granter or grantee; not while impersonating) | Approve full-history access `{ note }` |
| `GET /security/identity-links`; `POST /security/identity-links`; `POST /security/identity-links/:id/remove` | `security.manage` over the group (changes not while impersonating) | Identity links: list, verify `{ principal, employee, reason }`, remove `{ reason }` |
| `GET /security/principals?q=` | `security.manage` | Root users with their verified link or suggestion |
| `GET /security/effective?principal=&permission=&employee=&date=` | `security.manage` | Effective-access preview with a decision and its reason |

**Errors:**

- 401: not signed in.
- 403: no permission, or a refused privileged attempt.
- 404: outside scope, or not found.
- 409: conflict, last admin, or overlap.
- 422: invalid.

## 12. Screens

- **Permissions** (new in the DPMS menu, for `security.manage`) has these tabs:
  - **Roles:** directory and role editor, with permissions grouped by module, later-module permissions marked, allowed scopes, and archive with a reason.
  - **Permission matrix.**
  - **User access:** grant form with person picker, role, scope selector, effective dates, history access and reason; a list of active and upcoming grants, or all of them including expired and revoked; revoke with a reason.
  - **Identity links:** verify (with the email suggestion pre-filled, never trusted), list (verified, suspended, removed) and remove with a reason.
  - **Effective access:** pick a person, a permission, an employee and a day, and get allowed or denied, why, and through which grant.
  - **Access history:** grants, revocations, role changes and refused attempts.
- **Every DPMS screen:**
  - the menu shows only what the person's permissions allow;
  - a partial view says so;
  - a person page notes hidden periods;
  - refusals read "Your DPMS access doesn't cover this";
  - a misconfigured mode shows "DPMS is unavailable" with the reason, instead of redirecting.
- **User access** marks a full-history grant "waiting for approval". It offers Approve only to an administrator who may approve it.

## 13. Tests

- **`check:dpms-access`:** 169 checks through the real routes in grants mode. They cover every item in the brief's §12 and the review items A1–A8; see the completion report §6 and [TASK-003-REVIEW-RESPONSE.md](TASK-003-REVIEW-RESPONSE.md).
- **`check:dpms-settings`** (206) and **`check:dpms`** (207): Task 02 and Task 01, unchanged behaviour in root_only mode.
- **All Root regression suites** and both type-checks: see the completion report §7.

## 14. Limitations

- **Grants mode isn't verified on production data** (DEP-14). DPMS stays root-only until then.
- **Identity links are verified by hand,** one person at a time (DEP-15). Until a link is verified, a person can be granted any scope except Self, and can't approve.
- **Impersonation logging is per request.** It can be voluminous if somebody browses DPMS at length while viewing as another person.
- **Team scopes wait for permanent team IDs** (DEP-02).
- **Assessment permissions are defined but unused** until assessments exist. `approvalDecision` is tested in isolation.
