import { Types } from "mongoose";
import { getSources } from "./crmConnections.js";
import { resolveTarget, callTarget } from "../lib/targetClient.js";
import { inrPerAed } from "./bangaloreRevenue.js";
import { rupeeShareOf, splitByCurrency } from "./commissionEngine.js";
import { isPortal } from "./commissionPlanService.js";

/**
 * GET /service/crm-commission?month=YYYY-MM — finance's CRM commission tab (the user, 2026-10-21: "commission of each
 * CRM needs to show here, a manager approves, then accounts mark it paid with the receipt").
 *
 * For each sales CRM, the month's counted commission (CommissionSale, state "counted" — its five steps done, who earns
 * what decided once), per person: their lines as salesperson, team leader or sales manager added up, and the sales
 * behind them. Amounts in the CRM's own currency, major units, as the CRM keeps them. Sales still on their way (in
 * progress or waiting) are counted, not listed. A CRM that can't be reached says so and the others still answer.
 * A salesperson's sale that earns nothing (no commission on its course) is listed at 0, as My Pay counts it.
 *
 * And what finance pays (the user, 2026-10-21: "finance pays My Pay's commission payable"): each person's My Pay
 * figures from the CRM's own API (GET /service/pay) — the commission earned × their salary-slab level's percent,
 * "payable" — which can only be worked out there. A CRM whose API can't say gives `payError` and no payable.
 *
 * And for finance's Collected column (2026-10-31: a Bangalore sale's INR 57,375 was added up as AED 57,375): each
 * sale's student — its invoice's external id in finance, as invoice numbers repeat across finance's organizations —
 * and the CRM's rupees-per-dirham rate, the one its revenue (and the TV) counts rupees at.
 *
 * Paid in full first, as the CRMs count it (2026-10-31: "on the first payment it never gets the commission — only
 * once the full payment is got"): a sale's commission is earned whole in the month of its last payment, once the
 * client owes nothing (the CRM's owedShare and collections); while they still owe, all of it is "waiting". The
 * month's sales and older ones with money received in it are read — as the CRM's own Commission page and My Pay.
 * Read-only.
 */

export interface CommissionLine {
  saleId: string; saleDate: string; student: string; course: string; invoiceNumber: string; role: string;
  /** Earned in the month (the line's whole amount once paid in full in it); `waiting` while the client still owes. */
  amount: number; waiting: number;
  /** When the client finished paying; null while they owe. */
  paidInFullAt: string | null;
  /** Who sold it and their team leader (2026-10-31: "show the salesperson and team leader"); "" when none. */
  salesName: string; tlName: string;
  /** The CRM's student (finance's invoice external id); "" when the sale doesn't say. */
  studentId: string;
  /**
   * Paid in rupees (the user, 2026-11-13: "INR payment only gets commission in INR… separate INR commission for each
   * course"): `amountInr` is what the line earned in INR this month — the share of the fee the client paid in rupees
   * (`rupeeShare`, 0–1) at the course's own rupee amount (`planInr`) — and `amount` then only the rest, in the CRM's
   * currency, of the line's whole amount (`plan`). No rupee amount on the course, or nothing paid in rupees: 0, and
   * `amount` is the whole line as before.
   */
  amountInr: number; rupeeShare: number; plan: number; planInr: number;
  /** A sale made with a mentor's meeting (2026-12-03): who held it, and what its fee took off this line, AED. Absent: none. */
  mentorName?: string; mentorCut?: number;
}

/**
 * The mentors' meeting fees (the user, 2026-12-03: "add the mentor commission showing on this page also"): each mentor
 * once — by email, whatever name a close wrote — with every CRM's sales made with a meeting they held. The fee is what
 * the sale keeps (taken off the sales, TL and SM lines, so nothing more is paid); always AED, no slab level, and earned
 * as the lines are: once the client has paid in full (or by share, on a course that pays on part payments).
 */
export interface MentorLine {
  saleId: string; saleDate: string; student: string; course: string; invoiceNumber: string; role: "mentor";
  amount: number; waiting: number; paidInFullAt: string | null; salesName: string; tlName: string; studentId: string;
  /** The CRM the sale is in, and what came off whom for the fee. */
  crm: string; crmName: string; cuts: { role: string; name: string; amount: number }[];
}
export interface MentorPerson { email: string; name: string; amount: number; waiting: number; sales: number; lines: MentorLine[] }
export interface MentorCommission { error: string | null; people: MentorPerson[]; total: number; waitingTotal: number }

export interface CommissionPerson {
  userId: string; name: string; roles: string[]; amount: number; sales: number; lines: CommissionLine[];
  /** Commission waiting for clients to pay in full. */
  waiting: number;
  /** My Pay's commission payable, the level's percent and name; null when the CRM's API couldn't say. */
  payable: number | null; percent: number | null; level: string | null;
  /** Earned in INR this month, and what the level pays of it (null like `payable`); apart from `amount` / `payable`. */
  amountInr: number; payableInr: number | null;
  /** Their login's email in the CRM — what finance's payroll matches them to an employee by (2026-11-01). */
  email?: string;
}
export interface CrmCommission {
  code: string; name: string; currency: string; error: string | null;
  people: CommissionPerson[]; total: number; pending: { progress: number; waiting: number };
  /** Commission waiting for clients to pay in full, all people. */
  waitingTotal: number;
  /** Payable this month, all people; null with payError when the CRM's My Pay figures couldn't be had. */
  payableTotal: number | null; payError: string | null;
  /** 1 AED = this many rupees, the CRM's Settings rate; null when it couldn't be read. */
  inrPerAed: number | null;
  /** Earned and payable in INR this month, all people (2026-11-13); payable null with payError. */
  totalInr: number; payableInrTotal: number | null;
}

export interface PayPerson {
  user: string; name: string; role?: string; percent: number; level: string; earned: number; balance?: number; payable: number; notCountedYet?: number;
  /** In INR (2026-11-13); absent from a CRM before them. */
  earnedInr?: number; payableInr?: number;
}

/** A CRM's My Pay figures for the month, through its API — or why not. */
export async function payOf(code: string, month: string): Promise<{ people: PayPerson[] } | { error: string }> {
  try {
    const target = await resolveTarget(code);
    const data = await callTarget<{ people?: PayPerson[] }>(target, `/pay?month=${encodeURIComponent(month)}`, { method: "GET", verb: "share My Pay" });
    return { people: data?.people ?? [] };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Its My Pay figures could not be had" };
  }
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A UAE month as two instants, inclusive — as the CRMs' monthRange. */
function monthRange(month: string): { from: Date; to: Date } {
  const from = new Date(`${month}-01T00:00:00+04:00`);
  const [y, m] = month.split("-").map(Number);
  const next = new Date(`${m === 12 ? y! + 1 : y}-${String(m === 12 ? 1 : m! + 1).padStart(2, "0")}-01T00:00:00+04:00`);
  return { from, to: new Date(next.getTime() - 1) };
}

/** When the client finished paying, as the CRMs' paidInFullAt: null while owing; else the last payment's day, else the sale day. */
function paidInFullAt(s: { owedShare?: unknown; collections?: unknown; saleDate?: unknown }): Date | null {
  if (typeof s.owedShare === "number" && s.owedShare > 0) return null;
  const list = Array.isArray(s.collections) ? (s.collections as { paidAt?: unknown; share?: unknown }[]).filter((c) => Number(c.share) > 0 && c.paidAt) : [];
  if (!list.length) return s.saleDate ? new Date(s.saleDate as string) : null;
  return new Date(Math.max(...list.map((c) => new Date(c.paidAt as string).getTime())));
}

/** The share of the fee received between two instants; a sale not followed payment by payment, all of it on its sale day. */
function receivedShare(s: { collections?: unknown; saleDate?: unknown }, from: Date, to: Date): number {
  if (!Array.isArray(s.collections)) {
    const at = s.saleDate ? new Date(s.saleDate as string) : null;
    return at && at >= from && at <= to ? 1 : 0;
  }
  const sum = (s.collections as { paidAt?: unknown; share?: unknown }[])
    .filter((c) => c.paidAt && new Date(c.paidAt as string) >= from && new Date(c.paidAt as string) <= to)
    .reduce((t, c) => t + (Number(c.share) || 0), 0);
  return Math.round(sum * 10000) / 10000;
}

export function validMonth(v: unknown): v is string {
  return typeof v === "string" && MONTH.test(v);
}

export async function crmCommission(month: string): Promise<{ month: string; crms: CrmCommission[]; mentors: MentorCommission }> {
  const mentorLines: Array<{ email: string; name: string; line: MentorLine }> = [];
  const { sources, failures } = await getSources();
  const crms: CrmCommission[] = await Promise.all(sources.map(async (src) => {
    const { org, conn } = src;
    const base = { code: org.code, name: org.name, currency: (org as { currency?: string }).currency || "AED" };
    const pay = await payOf(org.code, month);
    const payByUser = "people" in pay ? new Map(pay.people.map((p) => [String(p.user), p])) : null;
    const payError = "error" in pay ? pay.error : null;
    const rate = await inrPerAed(src).catch(() => null);
    try {
      const sales = conn.collection("commissionsales");
      const { from, to } = monthRange(month);
      const [counted, progress, waiting] = await Promise.all([
        sales.find(
          { state: "counted", $or: [{ month }, { collections: { $elemMatch: { paidAt: { $gte: from, $lte: to } } } }] },
          { projection: { student: 1, studentName: 1, courseName: 1, invoiceNumber: 1, saleDate: 1, month: 1, lines: 1, owedShare: 1, collections: 1, closerName: 1, "plan.partPays": 1, mentor: 1 } },
        ).sort({ saleDate: 1 }).toArray(),
        sales.countDocuments({ month, state: "progress" }),
        sales.countDocuments({ month, state: "waiting" }),
      ]);
      const byPerson = new Map<string, CommissionPerson>();
      for (const s of counted as Record<string, any>[]) {
        // Earned here: paid in full in this month. Waiting here: still owed, and sold or paid into in this month.
        const fullAt = paidInFullAt(s);
        // A course that pays on part payments (2026-12-03): the share of the fee received in this month is earned in
        // it, and only the share still owed waits.
        const partPays = s.plan?.partPays === true;
        const earnedShare = partPays ? receivedShare(s, from, to) : fullAt && fullAt >= from && fullAt <= to ? 1 : 0;
        const waitingShare = partPays ? (typeof s.owedShare === "number" && s.owedShare > 0 ? Math.min(1, s.owedShare) : 0) : fullAt ? 0 : 1;
        if (!(earnedShare > 0) && !(waitingShare > 0)) continue;   // paid in full in another month: earned there
        const nameAs = (role: string) => String((s.lines ?? []).find((l: Record<string, unknown>) => l.role === role)?.userName ?? "");
        const salesName = nameAs("sales") || String(s.closerName ?? ""), tlName = nameAs("tl");
        const sold = new Set<string>();
        // How much of what the client paid came in rupees (2026-11-13): that share of each line is earned in INR.
        const rupeeShare = rupeeShareOf(s);
        const share = (n: number, of: number) => Math.round(n * of * 100) / 100;
        // The mentor's meeting fee on it (2026-12-03): its own line, for the mentors' list.
        const mentorFee = Number(s.mentor?.amount) || 0, mentorEmail = String(s.mentor?.email ?? "").trim().toLowerCase();
        const mentorName = String(s.mentor?.name ?? "").trim() || mentorEmail;
        const hasMentor = mentorFee > 0 && !!mentorEmail;
        if (hasMentor) {
          mentorLines.push({ email: mentorEmail, name: mentorName, line: {
            saleId: String(s._id), saleDate: new Date(s.saleDate).toISOString(), student: String(s.studentName ?? ""), course: String(s.courseName ?? ""),
            invoiceNumber: String(s.invoiceNumber ?? ""), role: "mentor", amount: share(mentorFee, earnedShare), waiting: share(mentorFee, waitingShare),
            paidInFullAt: fullAt ? fullAt.toISOString() : null, salesName, tlName, studentId: s.student ? String(s.student) : "", crm: org.code, crmName: org.name,
            cuts: (s.lines ?? []).filter((l: Record<string, unknown>) => Number(l.mentorCut) > 0)
              .map((l: Record<string, unknown>) => ({ role: String(l.role), name: String(l.userName ?? ""), amount: Number(l.mentorCut) })),
          } });
        }
        for (const l of s.lines ?? []) {
          const amount = Number(l.amount) || 0, planInr = Number(l.amountInr) || 0;
          // A salesperson's own sale stays even at 0 — a course with no commission on the plan still counts toward
          // their slab in My Pay (2026-10-31: finance listed 11 sales where My Pay and the TV had 12); a team leader's
          // or sales manager's 0 is left out.
          if (!l.user || !(amount > 0 || planInr > 0 || l.role === "sales")) continue;
          const id = String(l.user);
          const mine = payByUser?.get(id);
          const p = byPerson.get(id) ?? {
            userId: id, name: String(l.userName || "—"), roles: [], amount: 0, waiting: 0, sales: 0, lines: [],
            payable: payByUser ? Math.round((Number(mine?.payable) || 0) * 100) / 100 : null,
            percent: mine ? Number(mine.percent) || 0 : payByUser ? 0 : null, level: mine?.level ?? null,
            amountInr: 0, payableInr: payByUser ? Math.round((Number(mine?.payableInr) || 0) * 100) / 100 : null,
          };
          if (!p.roles.includes(String(l.role))) p.roles.push(String(l.role));
          // Earned: split by how the client paid. Waiting: all in dirhams until they have paid — how they pay the rest decides.
          const by = splitByCurrency(amount, planInr, rupeeShare);
          const part = (n: number, share: number) => Math.round(n * share * 100) / 100;
          const earned = part(by.aed, earnedShare), earnedInr = part(by.inr, earnedShare), held = part(amount, waitingShare);
          p.amount += earned;
          p.amountInr += earnedInr;
          p.waiting += held;
          if (!sold.has(id)) { p.sales++; sold.add(id); }
          p.lines.push({
            saleId: String(s._id), saleDate: new Date(s.saleDate).toISOString(), student: String(s.studentName ?? ""), course: String(s.courseName ?? ""),
            invoiceNumber: String(s.invoiceNumber ?? ""), role: String(l.role), amount: earned, waiting: held,
            paidInFullAt: fullAt ? fullAt.toISOString() : null, salesName, tlName, studentId: s.student ? String(s.student) : "",
            amountInr: earnedInr, rupeeShare: planInr > 0 ? rupeeShare : 0, plan: amount, planInr,
            ...(hasMentor ? { mentorName, mentorCut: Number(l.mentorCut) || 0 } : {}),
          });
          byPerson.set(id, p);
        }
      }
      // Each person's email, for finance's payroll to find their payslip by (2026-11-01).
      const emailOf = new Map(
        (await conn.collection("users").find({ _id: { $in: [...byPerson.keys()].filter((k) => Types.ObjectId.isValid(k)).map((k) => new Types.ObjectId(k)) } }, { projection: { email: 1 } }).toArray())
          .map((u) => [String(u._id), String(u.email ?? "").trim().toLowerCase()]),
      );
      for (const p of byPerson.values()) p.email = emailOf.get(p.userId) ?? "";
      const people = [...byPerson.values()]
        .map((p) => ({ ...p, amount: Math.round(p.amount * 100) / 100, waiting: Math.round(p.waiting * 100) / 100, amountInr: Math.round(p.amountInr * 100) / 100 }))
        .sort((a, b) => b.amount - a.amount || b.amountInr - a.amountInr || a.name.localeCompare(b.name));
      const payableTotal = payByUser ? Math.round(people.reduce((t, p) => t + (p.payable ?? 0), 0) * 100) / 100 : null;
      const payableInrTotal = payByUser ? Math.round(people.reduce((t, p) => t + (p.payableInr ?? 0), 0) * 100) / 100 : null;
      return {
        ...base, error: null, people, total: Math.round(people.reduce((t, p) => t + p.amount, 0) * 100) / 100, pending: { progress, waiting },
        waitingTotal: Math.round(people.reduce((t, p) => t + p.waiting, 0) * 100) / 100, payableTotal, payError, inrPerAed: rate,
        totalInr: Math.round(people.reduce((t, p) => t + p.amountInr, 0) * 100) / 100, payableInrTotal,
      };
    } catch (e) {
      return { ...base, error: e instanceof Error ? e.message : "Could not read its commission", people: [], total: 0, pending: { progress: 0, waiting: 0 }, waitingTotal: 0, payableTotal: null, payError, inrPerAed: rate, totalInr: 0, payableInrTotal: null };
    }
  }));
  for (const f of failures) crms.push({ code: f.code, name: f.name, currency: "AED", error: f.error, people: [], total: 0, pending: { progress: 0, waiting: 0 }, waitingTotal: 0, payableTotal: null, payError: null, inrPerAed: null, totalInr: 0, payableInrTotal: null });
  return { month, crms, mentors: mentorsOf(mentorLines, crms) };
}

/**
 * Each mentor once, every CRM's sales together. A CRM that couldn't be read, of those whose plan is kept in Root (the
 * only ones with meeting fees), makes the list incomplete: `error` says which, so nothing is approved short.
 */
export function mentorsOf(found: Array<{ email: string; name: string; line: MentorLine }>, crms: Array<{ code: string; name: string; error: string | null }>): MentorCommission {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const by = new Map<string, MentorPerson>();
  for (const { email, name, line } of found) {
    const p = by.get(email) ?? { email, name, amount: 0, waiting: 0, sales: 0, lines: [] };
    // A name typed from the email's first part gives way to one with a space in it.
    if (!p.name.includes(" ") && name.includes(" ")) p.name = name;
    p.amount = r2(p.amount + line.amount);
    p.waiting = r2(p.waiting + line.waiting);
    p.sales++;
    p.lines.push(line);
    by.set(email, p);
  }
  const people = [...by.values()].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
  for (const p of people) p.lines.sort((a, b) => a.saleDate.localeCompare(b.saleDate));
  const unread = crms.filter((c) => c.error && isPortal(c.code)).map((c) => c.name);
  return {
    error: unread.length ? `${unread.join(", ")} can't be read right now — the mentors' figures may be short` : null,
    people, total: r2(people.reduce((t, p) => t + p.amount, 0)), waitingTotal: r2(people.reduce((t, p) => t + p.waiting, 0)),
  };
}
