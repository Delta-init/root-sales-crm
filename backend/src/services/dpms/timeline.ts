/**
 * Turns somebody's dated history rows into non-overlapping assignment periods
 * (DPMS, 2026-12-17). Pure: no database, so the checks can feed it anything.
 *
 * Each kind (department, designation, team, manager) has rows with a from and
 * an optional to. Every from and to is a point where something may change, so
 * the periods are the gaps between consecutive points, and each period takes,
 * for each kind, the row in force at its start. A kind with no row in force is
 * left empty for that period rather than filled with a guess. Neighbouring
 * periods that came out identical are joined.
 *
 * Where two rows of one kind overlap (HRMS opened a new department without
 * closing the old one), the later start wins, and the overlap is reported so
 * somebody can look at it.
 */

export type TimelineKind = "company" | "department" | "designation" | "team" | "manager";
export const TIMELINE_KINDS: TimelineKind[] = ["company", "department", "designation", "team", "manager"];

export interface TimelineRow {
  id: string;
  kind: TimelineKind;
  /** The readable value: the department's name, the designation, the team, the manager's name. */
  value: string;
  /** The HRMS id behind the value: the organization for company rows, the department, or the manager (an employee). */
  refId: string | null;
  from: Date;
  to: Date | null;
}

export interface TimelineSlot {
  value: string;
  refId: string | null;
}

export interface TimelinePeriod {
  validFrom: Date;
  validTo: Date | null;
  company: TimelineSlot | null;
  department: TimelineSlot | null;
  designation: TimelineSlot | null;
  team: TimelineSlot | null;
  manager: TimelineSlot | null;
}

export interface TimelineProblem {
  rowId: string;
  code: "INVALID_DATES" | "OVERLAPPING_HISTORY";
  message: string;
}

export interface TimelineResult {
  periods: TimelinePeriod[];
  coverageFrom: Date | null;
  problems: TimelineProblem[];
}

const sameSlot = (a: TimelineSlot | null, b: TimelineSlot | null) =>
  a === b || (!!a && !!b && a.value === b.value && a.refId === b.refId);

const samePeriodValues = (a: TimelinePeriod, b: TimelinePeriod) =>
  TIMELINE_KINDS.every((k) => sameSlot(a[k], b[k]));

export function buildTimeline(rows: TimelineRow[]): TimelineResult {
  const problems: TimelineProblem[] = [];
  const valid = rows.filter((r) => {
    const ok = r.from instanceof Date && !Number.isNaN(r.from.getTime())
      && (r.to === null || (r.to instanceof Date && !Number.isNaN(r.to.getTime()) && r.to > r.from));
    if (!ok) problems.push({ rowId: r.id, code: "INVALID_DATES", message: "The row ends on or before it starts, or has no valid date" });
    return ok;
  });
  if (!valid.length) return { periods: [], coverageFrom: null, problems };

  // Overlaps within one kind, reported once per later row.
  for (const kind of TIMELINE_KINDS) {
    const ofKind = valid.filter((r) => r.kind === kind).sort((a, b) => a.from.getTime() - b.from.getTime());
    for (let i = 1; i < ofKind.length; i++) {
      const prev = ofKind[i - 1];
      if (prev.to === null || prev.to > ofKind[i].from) {
        problems.push({
          rowId: ofKind[i].id,
          code: "OVERLAPPING_HISTORY",
          message: `Two ${kind} rows overlap from ${ofKind[i].from.toISOString().slice(0, 10)}; the later one is used`,
        });
      }
    }
  }

  const points = new Set<number>();
  for (const r of valid) {
    points.add(r.from.getTime());
    if (r.to) points.add(r.to.getTime());
  }
  const sorted = [...points].sort((a, b) => a - b);

  const inForce = (kind: TimelineKind, t: number): TimelineSlot | null => {
    let best: TimelineRow | null = null;
    for (const r of valid) {
      if (r.kind !== kind) continue;
      if (r.from.getTime() <= t && (r.to === null || r.to.getTime() > t)) {
        if (!best || r.from > best.from) best = r;
      }
    }
    return best ? { value: best.value, refId: best.refId } : null;
  };

  const periods: TimelinePeriod[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    const end = i + 1 < sorted.length ? sorted[i + 1] : null;
    const period: TimelinePeriod = {
      validFrom: new Date(start),
      validTo: end === null ? null : new Date(end),
      company: inForce("company", start),
      department: inForce("department", start),
      designation: inForce("designation", start),
      team: inForce("team", start),
      manager: inForce("manager", start),
    };
    const empty = TIMELINE_KINDS.every((k) => period[k] === null);
    const last = periods[periods.length - 1];
    if (last && last.validTo?.getTime() === start && samePeriodValues(last, period)) {
      last.validTo = period.validTo;
    } else if (!empty) {
      periods.push(period);
    }
  }

  return { periods, coverageFrom: periods[0]?.validFrom ?? null, problems };
}

/** No two periods may overlap. buildTimeline never makes such a list; this is the check that says so. */
export function overlapping(periods: { validFrom: Date; validTo: Date | null }[]): boolean {
  const s = [...periods].sort((a, b) => a.validFrom.getTime() - b.validFrom.getTime());
  for (let i = 1; i < s.length; i++) {
    const prevEnd = s[i - 1].validTo;
    if (prevEnd === null || prevEnd > s[i].validFrom) return true;
  }
  return false;
}
