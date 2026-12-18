# Creating a scorecard template (user guide)

This guide is for the people who build, review and assign scorecard templates in DPMS: **Scorecards** in the DPMS menu. A template says which published KPIs make up a plan, in which categories, with which weights and targets. Nothing in Task 06 scores anyone: scoring is Task 07.

**Before you start:**
- **Every KPI must be published** (Task 05) and in force from the template's first day.
- **You need the right permissions.** `template.create` and `template.edit` let you draft. Review, publication and assignment are done by other people with their own permissions.
- **No real department template should be published** until management has approved it. You'll need its approval reference to publish.

---

## 1. Create the draft (Scorecards → Create a template)

The wizard has six steps. You can save at any step: a draft keeps its problems and shows them.

1. **Basics**
   - **Permanent code**, such as `TPL_INSIDE_SALES`: capital letters, digits and `_`. It can never change or be reused.
   - **Name and description.**
   - **Owner.** Group-wide, one company or one department. A company- or department-owned template can only be assigned inside its owner.
   - **Assessment level.** Employee, team, department, company or group: the subject being assessed, not who it is assigned to.
   - **Frequency.**
   - **Only for departments or designations** (optional). A person outside them is **excluded**, visibly. Cadres can't be used yet (DEP-04).
2. **KPIs.** Search the published KPIs by code, name or category, then add them.
   - Each shows its unit, direction, published target and version.
   - A KPI not assessed at the template's level is marked and refused.
   - Demonstration KPIs can't be used.
3. **Categories and weights.**
   - Add categories (key, name, weight) and put each KPI in one.
   - Give each KPI a weight and maximum points, and mark it mandatory or optional.
   - Reorder with the arrows.
   - The bar shows the category weights against the policy total (100 by default). Each category shows "KPIs in this category: x of y"; amber means they don't add up.
   - Weights are exact decimals with at most 4 places.
4. **Targets.** For each KPI, keep **the KPI's own** published target, or set the template's own: fixed, minimum or maximum threshold, range, and so on. Each is checked as you type.
5. **Rules.**
   - **Data needed:** the share of weight that must have data, and whether every mandatory KPI must have data. These are stored now for Task 07.
   - **Provisional history:** whether provisional organization history may be used.
   - **Minimum days in a period**, **pro-rating**, and what a change inside a period does (split it or block it).
   - **Reviews:** how many independent reviewers are needed (1 or 2), and whether every assignment needs a second person's approval.
6. **Check and save.**
   - **Problems (red)** must be fixed before review.
   - **Warnings (amber)** don't block, for example: "K_DEALS-V1 starts on 2027-01-01: the template can't start before that", "no complete collection of this metric from an active source yet", or "no group policy is published: weights are checked against the built-in defaults".

**Missing data never moves weight.** If a KPI has no data, its weight isn't handed to the others; Task 07 decides what that means using your step 5 rules.

## 2. Review

1. The author **submits** the draft (Template page → Submit for review). This is refused while problems remain.
2. **Reviewers** open it from **Review and publication**, read the definition and the checks, and **Approve** or **Send back** with a note.
   - Nobody who wrote or edited the template can review it.
   - With two reviewers required, it is approved after the second approval.

## 3. Publish

Someone with `template.publish`, who is neither the author nor an editor, publishes from the Template page:
- **In force from:** the first day it applies. Versions never overlap: publishing V2 from 1 February ends V1 on 31 January.
- **Management approval reference:** required. It records management's decision; it doesn't replace it.
- **Reason.**
- **Verified approval**, only for a start in the past: a historical-change approval recorded and verified under **Change approvals**.
- **If data isn't ready:** what you accept, and why. This is needed when some KPI's data isn't collected yet.

At publication DPMS pins the exact KPI versions and the policy version. **A published version never changes.** To change it:
- **Clone** with no code makes a new version of the same template. It goes through review and publication again.
- **Clone** with a new code makes a new template.
- **Retire** ends it from a day. Plans that already cite it keep citing it.

**Versions and comparison** on the Template page lists every version and compares any two, field by field.

## 4. Assign

Go to **Scorecards → Assignment rules → Assign**:
1. Pick the **published template** and **who it's assigned to**:
   - a person;
   - a permanent team (none exist yet, DEP-02);
   - a designation (optionally in one company);
   - a department;
   - a company;
   - the group.
2. **Responsibility:** **Primary plan**, or **Additional responsibility**. An additional responsibility is for one person, from an employee-level template, with the share of their assessment it takes. It always needs a second person's approval.
3. **From** and optionally **To** (the last day). A start in the past needs a verified historical-change approval.
4. Give a **reason**, then **Preview who it reaches**. The preview shows:
   - every affected person, before and after;
   - how many plans change;
   - resolved, blocked, excluded and unassigned counts;
   - refused targets and clashes.
5. **Record.** It is all or nothing: if anything changed since the preview, you're asked to preview again.

Which rule wins is explained in [SCORECARD-PRECEDENCE.md](SCORECARD-PRECEDENCE.md). In short: employee, then team, then designation, then department (deepest first), then company, then group. Two rules at the winning level are a **conflict** that someone must resolve; DPMS never picks one.

## 5. Overrides

**Scorecards → Overrides → Request an override** changes, for a while, one KPI's target or the whole set of weights, for a company, a department, a team or one person:
- **Dates.** It must end on a day (`To`).
- **Approval.** Another person approves it. Nobody overrides their own targets or weights.
- **No overlap.** Two overrides of the same thing can't overlap; revoke one first.
- **Weights are re-checked** against the policy, and the plan is blocked if they don't reconcile.
- **Nothing upstream changes.** The published KPI and template stay as they are. The person's plan shows each layer: the KPI's target, the template's, the inherited one, the individual one, and the final one.

## 6. Check coverage and plans

- **Overview** shows, for a period, how many people are resolved, provisional, excluded, unassigned, in conflict or blocked, and which templates are in use.
- **Conflicts and unassigned** lists each person who needs action, with the reason.
- **Clicking a person** opens their **KPI plan**:
  - segments, if their organization changed in the period;
  - the winning rule and the shadowed ones;
  - each KPI's pinned version, weight and layered target.
- **Freeze this plan** stores it with every version it cites. **Reproduce** later checks that it still comes out the same, and lists what would differ if it were resolved today. Re-freezing a period must be explicit, and both versions are kept.

## 7. Demonstration templates

**Template library → Add demonstrations** creates eight synthetic drafts (Sales, Marketing, Media, IT, HR, Finance, Mentors, CS):
- They are labelled **Demonstration only**.
- They use the Task 05 demonstration KPIs, so every one shows its missing dependencies rather than invented values.
- They can never be published or assigned.
- Their weights are illustrative, not proposed policy.
