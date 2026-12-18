# DPMS Task 05: demonstration KPI definitions

These show the generic engine for every department. They are **not approved department KPI policies**:
- they are drafts;
- they are flagged as demonstrations, and the engine refuses to publish them;
- their formulas are data (`services/dpms/kpi/demonstrations.ts`), not application logic.

They are created on request (`POST /kpis/demonstrations`, or "Load the demonstration drafts" on the KPI overview).

**Support:**
- **Fixture only:** every metric exists in the registry with a fixture-tested adapter from Task 04B. The definition is valid and can be simulated, including on fixture snapshots. It is still not real data.
- **Blocked:** no verified metric exists. The draft names the metric it would need, stays invalid ("X isn't a metric in the registry"), and no data is invented for it.

| Department | KPI (code) | Formula | Target · direction | Scoring | Support | Why |
|---|---|---|---|---|---|---|
| Marketing | CPL (`DEMO_MKT_CPL`) | SUM(AD_SPEND_DELIVERED) ÷ SUM(AD_LEADS_UNIQUE) | 250 AED per lead · lower | Slabs on achievement (5 slabs, 20 pts); sample ≥ 30 leads | Fixture only | Media ERP fixture spend; Google quarantined (DEP-25). Company CPL is the ratio of sums. |
| Marketing | CPQL (`DEMO_MKT_CPQL`) | SUM(AD_SPEND_DELIVERED) ÷ SUM(LEADS_QUALIFIED) | 1,200 · lower | Proportional (20) | Fixture only | Qualification rules are a draft (DEP-28) |
| Marketing | Qualified lead % (`DEMO_MKT_QUALIFIED_PCT`) | LEADS_QUALIFIED as % of AD_LEADS_UNIQUE | 25% · higher | Threshold 50% (10) | Fixture only | Pending leads make it provisional |
| Sales | Sales conversion % (`DEMO_SALES_CONVERSION`) | SALES_CLOSED as % of LEADS_ASSIGNED | 8% · higher | Proportional (25) | Blocked | No verified CRM sales metrics (DEP-18, DEP-31) |
| Sales | Revenue achievement (`DEMO_SALES_REVENUE_ACH`) | ACHIEVEMENT(REVENUE_COLLECTED) | per period (Sep 120k, Q4 110k, default 100k) · higher | Slabs (20) | Blocked | Finance endpoint and FX defect (DEP-26) |
| Sales | Follow-up completion (`DEMO_SALES_FOLLOWUP`) | FOLLOWUPS_DONE as % of FOLLOWUPS_DUE | ≥ 90% · higher | Pass/fail (10) | Blocked | Draw and Bangalore CRMs have no follow-up fields |
| Media | Task completion (`DEMO_MEDIA_TASK_COMPLETION`) | MEDIA_TASKS_DONE as % of MEDIA_TASKS_ASSIGNED | 95% · higher | Proportional (15) | Blocked | No Media ERP task endpoint (DEP-25) |
| Media | On-time delivery (`DEMO_MEDIA_ON_TIME`) | MEDIA_TASKS_ON_TIME as % of MEDIA_TASKS_DONE | 90% · higher | Slabs (15) | Blocked | Same |
| HR | Attendance % (`DEMO_HR_ATTENDANCE_PCT`) | ACHIEVEMENT(ATTENDANCE_DAYS) | 1 per working day · higher | Slabs (10) | Fixture only | Working days count weekends only: the target is provisional, never official (DEP-27) |
| HR | Late minutes (`DEMO_HR_LATE_MINUTES`) | LATE_MINUTES | ≤ 60 min · lower | Threshold on value, 240 min (5) | Fixture only | HRMS fixture late minutes |
| Finance | Collection achievement (`DEMO_FIN_COLLECTION_ACH`) | ACHIEVEMENT(COLLECTIONS) | 500,000 · higher | Proportional (20) | Blocked | DEP-26 |
| Mentors | Class punctuality (`DEMO_MENTOR_PUNCTUALITY`) | CLASSES_ON_TIME as % of CLASSES_HELD | ≥ 95% · higher | Pass/fail (10); sample ≥ 8 classes | Blocked | No LMS endpoint for class timings |
| Mentors | Student attendance (`DEMO_MENTOR_STUDENT_ATTENDANCE`) | STUDENTS_PRESENT as % of STUDENTS_EXPECTED | 85% · higher | Slabs (10) | Blocked | No LMS attendance endpoint |
| Customer Service | Ticket first-response time (`DEMO_CS_FIRST_RESPONSE`) | AVG(TICKET_FIRST_RESPONSE_MINUTES) | ≤ 30 min · lower | Threshold on value, 120 min (10); sample ≥ 20 | Blocked | CS Portal has no endpoint; the helpdesk has no first-response field |
| IT | Incident resolution within SLA (`DEMO_IT_INCIDENT_SLA`) | INCIDENTS_IN_SLA as % of INCIDENTS_RESOLVED | 95% · higher | Conditional: ≥ 100% achievement passes, else proportional (15) | Blocked | Incidents are recorded nowhere (DEP-29) |
| IT | Project milestone completion (`DEMO_IT_MILESTONES`) | MILESTONES_DONE as % of MILESTONES_DUE | 90% · higher | Proportional (15) | Blocked | No project records exist (DEP-29) |

That is 5 fixture-only and 11 blocked. On the local copy, the CPL demonstration was also taken through submission and an independent review to show the workflow; it stops at "Approved, not published".
