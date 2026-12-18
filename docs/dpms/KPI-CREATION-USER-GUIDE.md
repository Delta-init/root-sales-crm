# How to create a KPI in DPMS (for managers and department heads)

You don't need any technical knowledge. A KPI is built in eight steps, and DPMS checks it as you go: a step with something to fix shows an orange number, and the message says what to change.

Open **DPMS → KPIs → Create a KPI**.

## 1. What it is
- **KPI code:** a short permanent name, such as `MKT_CPL`. It can never be reused or changed.
- **Name, what it measures, business objective:** in plain words, as people will read them.
- **Category and owner:** for example "Marketing" and "Head of Marketing".
- **Belongs to:** the whole group, one company or one department. This decides who can see and manage it.
- **Responsible departments** and **assessed at:** employee, team, department, company and/or group.
- **Measured and assessed:** how often (monthly, quarterly…).
- **Designations (optional):** limits the KPI to some job titles. Cadres can't be used yet, because there is no cadre list in HRMS.

## 2. Metrics
This is the list of figures DPMS collects: their type, unit, how they add up, the levels they can be read at, and their source. A KPI can only use these; it never reads another system directly. Metrics already in your formula are marked.

## 3. Formula
Build the calculation with blocks.

**Quick starts:**
- **A ÷ B**, for example spend ÷ leads = cost per lead.
- **A as a % of B**, for example qualified leads as a % of leads.
- **Achievement of A against the target**, for example revenue against the revenue target.

**Blocks** can be nested: a metric, a number, + − × ÷, sum/average/smallest/largest of several, weighted average, "if … then … else", the target, or another KPI's result.

For each metric, choose how its records combine for the period: total, average, number of records, number of distinct events…

The line at the top shows the formula as text.

**Above one person:** choose how the KPI combines for a team, department or company. Normally it is **recomputed from the combined figures**: a company's cost per lead is its total spend divided by its total leads, never an average of each person's cost per lead.

## 4. Target
- **Which way is better:** higher, lower, or within a range.
- **Target type:**
  - a fixed number;
  - a percentage;
  - a minimum or maximum threshold;
  - a range;
  - zero tolerance;
  - a target per period (month, quarter, year);
  - a formula;
  - a target per working day. This one is shown as provisional until a holiday calendar exists.

Targets for particular people or teams come later, with assignments.

## 5. Scoring
Choose how results turn into points:
- **Proportional:** 85% achievement earns 85% of the points.
- **Slabs:** bands with their points. Use the table, or the standard 5-slab pattern. Every value must fall in exactly one band; DPMS tells you about gaps and overlaps.
- **Pass or fail**, **range**, **threshold**, **conditional rules**, **verified manual assessment**, **checklist**, or **composite** (several published KPIs, weighted).

Also set:
- **Maximum and minimum points.** Points are never negative.
- **Above the target:** capped at the maximum, or a stretch. A stretch needs the reference of the policy decision that allows it.
- **Decimal places and rounding:** leave them as the policy says unless you have a reason.

## 6. Data quality
- **Minimum sample:** for example at least 30 leads before cost per lead can be official.
- **Data completeness:** how much of the collected data must have been placed.
- **Maximum data age.**
- **When data is missing:** wait (pending), not applicable, or blocked. Missing data is **never** scored as zero.
- **Accepted coverage gaps:** by default, data with gaps that were only "accepted" can't make a KPI official. You can allow it, with a reason.
- **Evidence:** describe it if a reviewer must see some before results count.

## 7. Try it
The simulator lets you:
- type example values (or leave one empty to see "missing");
- mark values as stale, incomplete or unverified;
- set a number of records, to test the minimum sample;
- try a zero denominator;
- with permission to read collected data, run it on real collected data at a snapshot.

You see the result, the achievement, the points, the slab used, the step-by-step calculation, and whether it would be eligible for an official assessment, and why not.

**A simulation never saves anything and never creates an assessment.**

## 8. Review
Check the summary and fix anything listed. Then:
- **Save draft** to continue later, or
- **Save and submit for review.**

## After you submit
1. **Review:** someone with the review right who neither wrote nor edited the KPI approves it, or sends it back with a note.
2. **Publication:** someone with the publish right, again not an author, publishes it. They give the first day it applies, a reason and the **management approval reference**. A start date in the past changes history and needs a separate approval.
3. **Published versions never change.** To change a KPI, open it and choose **Start a new version**. It goes through review and publication again, starting after the version in force. The Versions tab shows what changed between any two versions.
4. **Retiring** stops a KPI from a date. Its past results keep using it.

Every step is recorded in the KPI's **Audit history**.
