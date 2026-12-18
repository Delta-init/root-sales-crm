# DPMS production integration readiness matrix (Task 04B)

**No system is connected to DPMS in production, and nothing here has been tested against a live system.**

**Stages:**
- **Working, fixture-tested:** the adapter is built and passes checks against an isolated fixture that mimics the system's contract, auth included.
- **Contract only:** the record shape, auth, identity path and history are documented, but no adapter is built.
- **Blocked:** something outside DPMS must exist first.

The full contracts are in the review package (*ADAPTER-CONTRACTS-AND-READINESS.md*), outside the repository because they describe each system's authentication.

| System | Adapter | Stage | What it would read | Before production | Owner |
|---|---|---|---|---|---|
| HRMS attendance | `hrms-attendance` | Working, fixture-tested | `attendance-day`: attendance and worked minutes per employee and day | A DPMS-specific HMAC client (today one client is shared); a holiday route before any absence-based metric; review of a first collection by HR | HRMS team, operations |
| Root lead traffic | `root-lead-traffic` | Working, fixture-tested | `trafficleads`, declared fields only | Campaign ownership mappings verified by Marketing | Marketing, DPMS |
| Delta Sales CRM | `crm-leads` | Working, fixture-tested | `leads`: qualification, original cohort | A read-only database user; credential provisioning after the pending credential rotation; Marketing sign-off of the qualification rules | CRM owner, operations, Marketing |
| Draw CRM | `crm-leads` | Working, fixture-tested | `leads` | As Delta; Draw computes no qualification today, so rules must be agreed | same |
| Remote CRM | `crm-leads` | Working, fixture-tested | `leads` | As Delta | same |
| Bangalore CRM | `crm-leads` (scope: exclude) | Contract only | `leads` | Excluded from Marketing by scope rule; needs its own access review before any Bangalore KPI | CRM owner |
| Finance ERP | `finance-expenses` | Blocked | Advertising expense lines (reconciliation); later revenue events | An event-level endpoint (only aggregates exist); the FX direction defect fixed before any revenue figure is read | Finance |
| Media ERP (Meta, Google delivery spend) | `media-erp-marketing` | Blocked | `marketing_data` daily campaign spend | A service read endpoint; Google's currency labelling fixed (quarantined until then); confirmation that the platform connectors run in production | Media ERP owner |
| Meta Ads (direct) | — | Contract only | Insights spend by campaign and day | Only if Media ERP proves unreliable; app review and a system-user token | Marketing |
| Google Ads (direct) | — | Contract only | GAQL `metrics.cost_micros` by campaign and day | Only if needed; developer token and OAuth client | Marketing |
| LMS | — | Contract only | Training enrolments, completions, attendance | A service endpoint with a supported auth scheme and an `updatedSince` filter | LMS owner |
| CS Portal | — | Contract only | Tickets, response and resolution times | A service endpoint; its open security item first | CS Portal owner |
| IT systems | — | Blocked | HRMS helpdesk (category "it"), machine security audits, Root backup runs | Bugs, incidents, uptime and deployments are not recorded anywhere; an integration endpoint for helpdesk and audits (IT discovery report) | IT, HRMS team |
| CSV import | `csv-file` | Working, fixture-tested | The DPMS template, with column mapping | — (second-person verification on every upload) | — |
| Excel import | `excel-file` | Working, fixture-tested | First sheet of .xlsx | — | — |
| Manual observations | `manual-entry` | Working, fixture-tested | Typed figures | — | — |

## Framework capabilities added so these are buildable

- **Auth schemes** beyond Bearer: a named secret header, and Delta HMAC signing.
- **Read-only database connections** for READONLY_DB sources. The connection string is the source's bound credential, and the host must match the source and be on an allowlist.
- **Credential binding** to source, destinations and adapter contract (A8).
- **Unverified-currency quarantine**, per platform.

## Switching on a system (each, separately approved)

1. The owner provides a read-only endpoint or user.
2. Operations provisions `DPMS_CRED_*` and the allowlist entry.
3. Identity, organisation and campaign mappings are verified.
4. The first collection runs in a production-like environment and the owner reviews it.
5. Management approves the system as an official source.

None of these steps has been taken.
