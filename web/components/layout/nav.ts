/*
 * What is in the navigation, in one place.
 *
 * Shared because it is rendered twice and must not drift: a row of tabs at the
 * top on a wide screen, a bar along the bottom on a phone. Two copies of this
 * list would mean a tab that exists on a laptop and not on a phone, and the
 * person who hit that would have no way to tell it was a bug.
 */
import type { LucideIcon } from "lucide-react";
import {
  ArrowRightLeft, BarChart3, CalendarDays, ClipboardCheck, ClipboardList, Coins, Columns2, DatabaseBackup, FileBarChart, Gauge, Gift, GraduationCap, Headset, Images, Inbox, LayoutGrid, Mail, Mic, Phone, MonitorPlay, MonitorUp, Shuffle, Tv, Users2,
  WalletCards,
} from "lucide-react";

export interface NavLink {
  href: string;
  label: string;
  icon: LucideIcon;
  rootOnly?: boolean;
  /** Shown to root admins and to anybody given lead-traffic access. */
  traffic?: boolean;
  /** Shown to root admins and to anybody given a Pending tab (2026-10-24). */
  pending?: boolean;
  /** Shown to root admins and to anybody given a Reports tab (2026-10-27). */
  reports?: boolean;
  /** Shown to root admins and to anybody given Salespeople access (2026-12-04). */
  salespeople?: boolean;
}

export interface NavItem extends Partial<NavLink> {
  label: string;
  icon: LucideIcon;
  rootOnly?: boolean;
  /** Present instead of an href: this opens rather than goes anywhere. */
  children?: NavLink[];
  /** A group that shows as a plain link, under its own name, when only one of its links is someone's to see. */
  flatWhenOne?: boolean;
}

export const NAV: NavItem[] = [
  { href: "/dashboard", label: "Organisations", icon: LayoutGrid },
  // What is waiting in every portal, and for whom — each portal's sidebar
  // counts on one page. Root admins, and since 2026-10-24 anybody given one of
  // its tabs (the CS lead the CS portal, a Sales Manager their CRM).
  { href: "/pending", label: "Pending", icon: Inbox, pending: true },
  // What got done in a period, a tab per portal like Pending (2026-10-17). Root admins, and since 2026-10-27 anybody
  // given one of its tabs.
  { href: "/portal-reports", label: "Reports", icon: FileBarChart, reports: true },
  /*
   * Sales, root admins only.
   *
   * Two permanent tabs for reports that are read now and then, next to the
   * ones used all day. Folded into one that opens, which also puts the two of
   * them where they belong — both answer the same question about the same
   * three CRMs, and neither means anything for the rest of the estate.
   *
   * rootOnly hides it. The API refuses it as well, which is the part that
   * actually decides: a menu that leaves something out is tidy, and an
   * endpoint that answers anybody who types its address is open regardless.
   */
  {
    label: "Sales",
    icon: BarChart3,
    children: [
      { href: "/reports", label: "Group report", icon: BarChart3, rootOnly: true },
      // Dubai Sales, Draw and Remote live on one screen, with an open link for the office TVs (2026-10-20).
      { href: "/sales-tv", label: "Sales TV", icon: Tv, rootOnly: true },
      // The Sales TV with the CS team as a fourth card, and its own open link (2026-10-23).
      { href: "/manager-tv", label: "Manager TV", icon: MonitorPlay, rootOnly: true },
      // Mentors' revenue — course payments after their meetings — on its own TV (2026-11-17).
      { href: "/mentors-tv", label: "Mentors TV", icon: GraduationCap, rootOnly: true },
      // The CS and the mentors side by side, with their teams' leaders, on one TV (2026-11-18).
      { href: "/cs-mentors-tv", label: "CS & Mentors TV", icon: Columns2, rootOnly: true },
      // Photos and videos every office TV shows between its boards (2026-11-02).
      { href: "/tv-media", label: "TV photos & videos", icon: Images, rootOnly: true },
      // Amounts typed for a Bangalore employee that the CS TV shows like payments — on the Dubai TV, Bangalore's or both (2026-11-14).
      { href: "/cs-tv-amounts", label: "CS TV amounts", icon: MonitorUp, rootOnly: true },
      // Everyone in the sales CRMs, each with their own page (2026-10-11).
      { href: "/salespeople", label: "Salespeople", icon: Users2, salespeople: true },
      // Gifts for reaching the month's target in the sales CRMs: targets, the shelf, the gifts chosen (2026-11-04).
      { href: "/rewards", label: "Gift rewards", icon: Gift, rootOnly: true },
      // CS Portal's CSEs: students, deposits, commission and what waits on each (2026-10-11) — in Sales since 2026-10-17.
      { href: "/cses", label: "CSEs", icon: Headset, rootOnly: true },
      // Every portal's 3CX calls and their recordings (2026-10-14).
      { href: "/calls", label: "3CX calls", icon: Phone, rootOnly: true },
      // Pocket recordings: summaries, transcripts and audio, matched to the person and the client (2026-12-07).
      { href: "/pocket", label: "Pocket recordings", icon: Mic, rootOnly: true },
      { href: "/tracker", label: "Daily tracker", icon: ClipboardList, rootOnly: true },
      // Where the Meta lead sheet's leads go: split between Delta and Draw.
      // Also for anybody a root admin has given lead-traffic access.
      { href: "/traffic", label: "Lead traffic", icon: Shuffle, traffic: true },
      // Moving leads between the Sales, Draw and Remote CRMs, and every move (2026-11-19). Lead-traffic access.
      { href: "/lead-moves", label: "Lead moves", icon: ArrowRightLeft, traffic: true },
      // Each sales CRM's commission plan, read only — nobody edits it any more (2026-10-09).
      { href: "/commission", label: "Commission plans", icon: Coins, rootOnly: true },
    ],
  },
  // Root admins only: deciding who may open which production system is the
  // portal's most consequential act, and the API refuses anybody else anyway.
  { href: "/users", label: "Users", icon: Users2, rootOnly: true },
  // Every portal's database into R2, twice a day (2026-10-16). Root admins only.
  { href: "/backups", label: "Backups", icon: DatabaseBackup, rootOnly: true },
  // The Root portal's own sent mail: sign-in codes and backup alerts (2026-12-18). Root admins only.
  { href: "/email-logs", label: "Email logs", icon: Mail, rootOnly: true },
  /* Not root-only. It began that way, on the reasoning that a staff timetable
     is nobody's business by default — booking changed that. The people who
     need an hour with a mentor are the people doing the work, and a calendar
     only they cannot see is one they have to ask somebody else to read. */
  {
    label: "Mentors",
    icon: CalendarDays,
    // One link for whoever sees only the calendar, as before; a menu for root admins.
    flatWhenOne: true,
    children: [
      { href: "/mentors", label: "Mentor calendar", icon: CalendarDays },
      // Mentor KPIs: the plan (weights, targets) edited and approved here only, and every mentor's points worked out
      // here (2026-11-09). Root admins only while it is a preview.
      { href: "/mentor-kpis", label: "Mentor KPIs", icon: Gauge, rootOnly: true },
      // The open screens with today's classes, and the lines they call each mentor with — recorded here (2026-11-14).
      { href: "/class-tv", label: "Class TV", icon: GraduationCap, rootOnly: true },
    ],
  },
  /* Also open to everybody: raising work and clearing approvals are jobs the
     people doing the work do, and Media ERP decides who may actually do
     either. */
  { href: "/tasks", label: "Tasks", icon: ClipboardCheck },
  // Everybody's own pay from the HRMS — a day at a time, deductions and why, commission, what finance paid (2026-11-04).
  { href: "/wallet", label: "My Wallet", icon: WalletCards },
  /*
   * Registry and Role map are not in the navigation.
   *
   * Both are still there and still work — /registry reports which systems are
   * configured and names the variables any of them is missing, and /role-map
   * edits the rules that make a role in one system imply a role in another.
   * They are just not things anybody needs weekly, and two permanent links to
   * them crowded out the ones that are used daily.
   *
   * Reachable by address. Put them back here the moment that becomes a
   * nuisance rather than a tidy-up.
   */
];

/**
 * The menu for one person.
 *
 * A group shows when any of its links does: somebody given lead-traffic access
 * sees Sales with just Lead traffic in it, and somebody with nothing in a group
 * does not see an empty one.
 */
export function navFor(admin: { role: string; trafficAccess?: string; pendingAccess?: string[]; reportAccess?: string[]; salespeopleAccess?: boolean } | null): NavItem[] {
  const root = admin?.role === "root_admin";
  const traffic = root || (!!admin?.trafficAccess && admin.trafficAccess !== "none");
  const pending = root || (admin?.pendingAccess ?? []).length > 0;
  const reports = root || (admin?.reportAccess ?? []).length > 0;
  const salespeople = root || admin?.salespeopleAccess === true;
  const canSee = (x: { rootOnly?: boolean; traffic?: boolean; pending?: boolean; reports?: boolean; salespeople?: boolean }) =>
    (x.traffic ? traffic : x.pending ? pending : x.reports ? reports : x.salespeople ? salespeople : !x.rootOnly || root);
  return NAV.flatMap((item) => {
    if (!item.children) return canSee(item) ? [item] : [];
    if (item.rootOnly && !root) return [];
    const children = item.children.filter(canSee);
    if (children.length === 1 && item.flatWhenOne) return [{ ...children[0], label: item.label }];
    return children.length ? [{ ...item, children }] : [];
  });
}
