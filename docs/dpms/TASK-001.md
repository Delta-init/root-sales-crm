# DPMS Task 001: Foundation (implementation documentation)

DPMS, the Delta Performance Management System, is a module inside the Root portal. It has its own card on the Organisations page and its own frame at `/dpms`, in the same way as the Report Org.

Task 001 builds the foundation: the organization and people read from HRMS, their dated history, the HRMS sync, and the screens to see all of it. It has no KPI formulas, scorecards or report cards. Those come in Task 002 and later.

## 1. Principles

- **HRMS is the source of truth.** DPMS keeps a read-only copy of HRMS's companies, departments and people, and never writes to HRMS. Nobody types organization data into DPMS.
- **Nothing is hardcoded.** Companies, departments, teams and people all come from HRMS, so a new department or company appears after the next sync.
- **Records are matched by HRMS ID, never by name.** Companies use the HRMS organization ID, departments the HRMS department ID, and employees the HRMS employee ID. HRMS has no team records (see §6), so a team is identified by its department's HRMS ID plus the team name.
- **History is kept.** Every assignment has a start date and an end date, as a half-open interval `[from, to)`. Transfers, promotions and resignations add new periods and never overwrite earlier ones. A period that an HRMS correction invalidates is marked as replaced, not deleted.
- **Nothing is invented.** Before HRMS's first record for a person, DPMS shows no assignment. Where HRMS changes someone without writing history, DPMS records the change from the day the sync first sees it.
- **Nothing is deleted silently.** A record that HRMS stops returning is flagged "no longer in HRMS" and listed for review. Its data is kept unchanged.
- **Access is closed by default.** Only root admins can use DPMS until the scoped DPMS roles exist. This is enforced on the server.

## 2. How it fits together

```
HRMS (master)                            Root portal
─────────────                            ────────────────────────────────────────────
/integrations/directory/organizations ─┐
/integrations/directory/departments   ─┤  HRMS sync (02:00 Asia/Dubai daily,
/integrations/directory/employees     ─┼─▶ manual "Sync changes" / "Full sync")
/integrations/directory/employment-   ─┘        │
   history          (signed GETs only)          ▼
                                         dpms_* collections ──▶ /api/v1/dpms ──▶ /dpms screens
```

### Sync, step by step

1. **Lock.** Only one sync can run at a time. This is enforced by a unique index on running runs. A run whose server stopped is closed as failed after 30 minutes.
2. **First pass, company by company.** Save the company, then its departments (always the full list), then its people. People are read in full on the first run, on a full run, or while any row is set aside; otherwise only those changed since the company's checkpoint are read.
3. **Second pass, company by company.** Read employment history. Then, for each changed person:
   - record any change HRMS made without history: company, department, designation and manager, each by HRMS ID;
   - rebuild the person's dated assignments.
4. **Checkpoint.** A company's checkpoint moves only after everything for that company is saved.
5. **Records HRMS no longer returns.** This is decided once every company has been read. A person who moved between companies is not counted as missing.
6. **Reconcile.** Each company's department and employee counts are compared with HRMS.
7. **Assessment subjects.** One is created for every unit and every person (Group, company, department, team and employee levels).
8. **Outcome.** The run is recorded as Successful, Successful with warnings, Failed or In progress, with the warnings in words.

### Run outcomes

| Outcome | When |
|---|---|
| In progress | The run hasn't finished. |
| Successful | Finished, with no rows set aside, nothing to review, and every count matching HRMS. |
| Successful with warnings | Finished, with rows set aside, rows to review, or counts that don't match. |
| Failed | HRMS couldn't be read, or any company didn't finish. The other companies are still updated, but the run isn't called a success, so a gap is never hidden. |

### Rows set aside and rows to review

| Code | Kind | Meaning |
|---|---|---|
| INVALID_ROW | Set aside | No ID or no name, or the row belongs to another organization |
| INVALID_DATES | Set aside | History row ends on or before it starts |
| EMPLOYEE_NOT_FOUND | Set aside | History for an employee DPMS doesn't hold |
| INVALID_PARENT, CYCLE | Set aside | Structure that isn't allowed |
| NOT_SEEN_IN_SOURCE | Review | No longer returned by HRMS; kept as it was |
| OVERLAPPING_HISTORY | Review | Two HRMS rows of one kind overlap; the later one is used |
| DEPARTMENT_UNRESOLVED | Review | History names a department without its HRMS ID, or with an unknown ID |
| MANAGER_NOT_FOUND | Review | The manager's HRMS ID isn't a known employee |

A row that is set aside is retried on every run, and cleared once HRMS fixes it or stops sending it.

## 3. Data model

There are 14 MongoDB collections in the Root portal's database, all prefixed `dpms_`, so a rollback can never touch anything else.

| Collection | Holds | Key constraints |
|---|---|---|
| `dpms_org_units` | Group, companies, departments and teams | Unique (tenant, source system, type, source ID) |
| `dpms_org_links` | Dated parent → child links | At most one open primary parent per unit; type rules; no cycles |
| `dpms_employees` | Reference to each HRMS employee: code, name, work email, status, current values. No pay, bank or ID data. | Unique (tenant, source system, HRMS employee ID) |
| `dpms_designations` / `dpms_cadres` | Designation references (normalised from HRMS text); cadre reserved | Unique (tenant, code) |
| `dpms_history_raw` | HRMS history rows as received, plus DPMS's own dated observations | Unique (tenant, source system, source ID) |
| `dpms_assignments` | Dated company, department, team, designation, cadre and manager per person | No overlap per person; replaced rows kept, with `supersededAt` set |
| `dpms_subjects` | Assessment subjects at the Employee, Team, Department, Company and Group levels | Unique (tenant, level, ref) |
| `dpms_settings_versions` | Versioned settings and grade bands, with effective dates | Validated; published versions can't be changed |
| `dpms_grants` | Scoped DPMS roles (model only; screens come later) | Revoked, never deleted |
| `dpms_sync_runs` | Each run: mode, trigger, outcome, warnings, counts, reconciliation | One running per source; idempotency key |
| `dpms_sync_items` | Rows set aside or to review, with reason and retry count | Unique per (entity, source ID, code) |
| `dpms_sync_checkpoints` | Where each company's next incremental read starts | Unique per (company, entity) |
| `dpms_audit` | Every change, with before and after | Insert-only: updates and deletes are refused |

### Changes in the Task 01 review

- `dpms_sync_runs` gained `outcome` (in_progress / successful / successful_with_warnings / failed), `warnings` (text) and `counts.review`. Runs saved before this change have their outcome worked out when read. No migration is needed.
- `dpms_history_raw` rows of kind `company` written by DPMS now carry the HRMS organization ID. `companySourceId` is no longer required.
- `dpms_assignments.company` is now dated per period instead of always being the person's current company.

### Migration and rollback

```bash
bun run dpms:migrate -- --dry-run     # lists what it would create; changes nothing
bun run dpms:migrate                  # creates collections and indexes, the Group, and a draft of the default settings
bun run dpms:migrate -- --rollback --yes   # drops the dpms_* collections only
```

The migration can be run again safely. The default settings (100 points; A+ 95, A 90, B+ 80, B 70, C 60, D 50, F 0; monthly; 2 decimal places) are created as a draft. Publishing them is management's decision.

## 4. API

All endpoints are under `/api/v1/dpms`. They need a signed-in root admin; anyone else gets 403. Responses use the portal's usual `{ success, message, data }` shape. Lists return `items`, `cursor` and `as_of`.

| Method and path | Purpose |
|---|---|
| GET `/sync-status` | Last successful sync, stale flag, latest run (with outcome and warnings), open set-aside and review counts |
| GET `/sync-runs?status=&cursor=&limit=` | Recent runs, newest first, each with `outcome` and `warnings` |
| POST `/sync-runs` `{ mode, idempotency_key }` | Start a run. Returns 202, 200 if the key was already used, or 409 if a run is already going. |
| GET `/sync-runs/:id` | One run and the rows it set aside |
| GET `/sync-items?status=&kind=&entity=&cursor=` | Rows set aside or to review |
| GET `/overview?as_of=` | Totals for a day, per-company counts, `historical` flag, current assessment eligibility |
| GET `/organizations?as_of=&company=&status=` | The tree for a day, with counts and each unit's `hrmsId` |
| GET `/facets?as_of=` | Filter values, labelled with company and department so repeated names are told apart |
| GET `/employees?as_of=&company=&department=&team=&designation=&status=&q=&cursor=&limit=` | People and their assignment on the day, with `hrmsId` |
| GET `/employees/:id` | One person, every dated period, and their audit entries |
| GET `/audit-events?action=&entity_type=&actor=&from=&to=&cursor=` | Audit trail, each entry with `changes` (field, before, after), where IDs are replaced by names |

`as_of` is `YYYY-MM-DD` and means the end of that day. A future date is read as now.

### HRMS (separate repo)

- `GET /api/v1/integrations/directory/employment-history?organizationId=&updatedSince=&page=&limit=` is read-only and signed like the other directory calls. It returns company, department, designation, team and manager rows with their dates.
- The employees directory now also returns `reportingToId`, the current manager when that manager is an employee.

## 5. Screens

| Screen | Shows |
|---|---|
| Overview | Counts for the chosen day, per-company table, sync outcome, and current assessment eligibility (always today) |
| Organization | The tree for the chosen day, with HRMS IDs, counts, and links to each unit's people |
| Employees | Search and filters (company, department, team, designation, status), with each person's assignment on the day |
| Employee | HRMS ID, joining date, when the record starts, every dated period, and audit entries |
| HRMS sync | Last successful sync; Sync changes and Full sync buttons; outcome and warnings; counts against HRMS; rows needing attention; recent runs |
| Audit history | Filters (action, record, who, dates). Each entry opens to show readable fields, before and after. |

**The "As of" date is shared by Overview, Organization and Employees.** It survives moving between them and reloading the page. A banner says when a past day is shown. Employment status is always today's, because HRMS doesn't date it.

## 6. Known limitations

- **No database transaction around a company's sync.** If a company fails part-way, rows already saved stay saved, the company's checkpoint doesn't move, and the next run reads the same rows again and finishes. Tests show nothing is lost or duplicated, but it is not an atomic rollback. Real transactions would need MongoDB running as a replica set.
- **HRMS only has history from its GreytHR import.** HRMS doesn't write history rows for changes made in HRMS itself. From the first DPMS sync on, DPMS records those changes dated the day it sees them. A change made and reverted between two syncs is not seen.
- **Teams have no HRMS ID.** HRMS keeps teams only as names in the imported history. A team is identified by its department's HRMS ID plus the normalised name.
- **Designations have no HRMS ID.** HRMS stores designation as free text. DPMS normalises the text into a reference; two spellings of one title become two references.
- **Cadre has no source in HRMS.** It is left empty.
- **Employment status isn't dated in HRMS.** The status shown is today's on every date. A leaver's last assignment stays open-ended, because HRMS doesn't give a leaving date through this feed.
- **Branch and business unit** are supported by the model but not filled, because HRMS has neither.
- **Structure before the first sync.** Each unit is assumed to have been where DPMS first recorded it, and the screens say so.
- **Access is root admins only.** Scoped roles (company admin, HOD, team manager, employee self-view) are modelled but not enforced yet.

## 7. Tests

`bun run check:dpms` (`backend/scripts/dpms-check.sh`) starts a throwaway MongoDB and a stand-in HRMS that answers only GET requests, then runs the whole sync and the read APIs against invented data. It refuses to start if the database isn't a scratch one on 127.0.0.1, or if HRMS points anywhere but the stand-in.
