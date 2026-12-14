import { Types, type Connection } from "mongoose";
import { TrafficLead } from "../models/TrafficLead.js";
import { TrafficStatusLink } from "../models/TrafficStatusLink.js";
import { targetConfig } from "../config/targets.js";
import { getSources } from "./crmConnections.js";
import { byPhone, statusLabel } from "./leadStatusService.js";
import { ORGS } from "./trafficService.js";
import type { TrafficOrg } from "../types/index.js";

/*
 * What happened to a Lead traffic lead in its CRM (2026-12-13): on the Leads table its CRM status, who holds it, how
 * many calls and the latest note; behind "Open", its WhatsApp chat, calls, activity and notes. Read-only — the CRMs'
 * databases over the connections the reports use; nothing is written to them, and nothing new is kept in Root.
 *
 * Which CRM lead it is: where Root sent it (destination + crmLeadId); else the link the sheets' status refresh found
 * (TrafficStatusLink); else the lead with the same last nine phone digits, the CRM that heard from them last.
 * Calls are each CRM's 3CX calls kept against the lead: `threecx_calls` in the Sales CRM, `lead_calls` in Draw and
 * Remote. WhatsApp: messages linked to the lead or to its number.
 */

const READ_MS = 8_000;
const CALLS_COLL: Record<TrafficOrg, string> = { delta: "threecx_calls", draw: "lead_calls", remote: "lead_calls" };

type Where = { org: TrafficOrg; leadId: string };
type Src = { code: TrafficOrg; conn: Connection };
type Sources = Awaited<ReturnType<typeof getSources>>["sources"];

export interface CrmRow {
  /** null: no CRM lead found for it. */
  crm: TrafficOrg | null;
  /** The CRM could not be read just now. */
  unreadable?: boolean;
  leadId?: string;
  status?: string;
  assignedTo?: string;
  team?: string;
  calls?: number;
  lastNote?: string;
  lastNoteAt?: Date | null;
}

const oid = (s: string) => new Types.ObjectId(s);
const str = (v: unknown, max = 2000) => String(v ?? "").trim().slice(0, max);
const date = (v: unknown): Date | null => (v instanceof Date ? v : v ? new Date(String(v)) : null);

async function crmSources(): Promise<{ list: Src[]; down: Set<TrafficOrg>; raw: Sources }> {
  const { sources, failures } = await getSources();
  const list = sources.filter((s) => (ORGS as string[]).includes(s.org.code)).map((s) => ({ code: s.org.code as TrafficOrg, conn: s.conn }));
  const down = new Set(failures.map((f) => f.code).filter((c): c is TrafficOrg => (ORGS as string[]).includes(c)));
  return { list, down, raw: sources };
}

/** Which CRM lead each traffic lead is, by its id in Root. */
async function resolve(ids: string[], raw: Sources): Promise<Map<string, Where>> {
  const docs = await TrafficLead.find({ _id: { $in: ids.filter((i) => Types.ObjectId.isValid(i)).map(oid) } })
    .select("sourceKey destination crmLeadId phone9").lean();
  const where = new Map<string, Where>();
  for (const d of docs) {
    if (d.destination && d.crmLeadId && Types.ObjectId.isValid(d.crmLeadId)) where.set(String(d._id), { org: d.destination as TrafficOrg, leadId: d.crmLeadId });
  }
  const rest = docs.filter((d) => !where.has(String(d._id)));
  if (!rest.length) return where;
  const links = await TrafficStatusLink.find({ sourceKey: { $in: rest.map((d) => d.sourceKey) }, leadId: { $ne: "" } }).lean();
  const linkOf = new Map(links.map((l) => [l.sourceKey, l]));
  const byTail: typeof rest = [];
  for (const d of rest) {
    const l = linkOf.get(d.sourceKey);
    if (l?.org && l.leadId) where.set(String(d._id), { org: l.org as TrafficOrg, leadId: l.leadId });
    else if (d.phone9) byTail.push(d);
  }
  if (byTail.length) {
    const hits = await byPhone(byTail.map((d) => d.phone9), raw);
    for (const d of byTail) {
      const h = hits.get(d.phone9);
      if (h) where.set(String(d._id), h);
    }
  }
  return where;
}

/** People's and teams' names in one CRM. */
async function names(conn: Connection, coll: "users" | "teams", ids: unknown[]): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter(Boolean).map(String))].filter((i) => Types.ObjectId.isValid(i));
  if (!want.length) return new Map();
  const rows = await conn.collection(coll).find({ _id: { $in: want.map(oid) } }, { projection: { name: 1 }, maxTimeMS: READ_MS }).toArray();
  return new Map(rows.map((r) => [String(r._id), str(r.name, 120)]));
}

/** The Leads table's columns for the rows on screen (up to 100), keyed by the traffic lead's id. */
export const crmColumns = (ids: string[]) => crmFacts(ids.slice(0, 100));

/**
 * The same for every lead the table's CRM filters look through (2026-12-14: up to FILTER_CAP), kept a minute so paging
 * through the filtered list and the filter's pick lists do not read the CRMs again each time.
 */
export const FILTER_CAP = 5000;
const factsCache = new Map<string, { at: number; facts: Record<string, CrmRow> }>();
export async function crmFactsCached(ids: string[]): Promise<Record<string, CrmRow>> {
  const key = ids.join(",");
  const hit = factsCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.facts;
  const facts = await crmFacts(ids.slice(0, FILTER_CAP));
  if (factsCache.size > 20) factsCache.clear();
  factsCache.set(key, { at: Date.now(), facts });
  return facts;
}

async function crmFacts(ids: string[]): Promise<Record<string, CrmRow>> {
  const { list, down, raw } = await crmSources();
  const where = await resolve(ids, raw);
  const out: Record<string, CrmRow> = {};
  for (const id of ids) {
    const w = where.get(id);
    out[id] = w ? { crm: w.org, leadId: w.leadId, ...(down.has(w.org) ? { unreadable: true } : {}) } : { crm: null };
  }
  await Promise.all(list.map(async (s) => {
    const mine = [...where].filter(([, w]) => w.org === s.code);
    const leadIds = [...new Set(mine.map(([, w]) => w.leadId))];
    if (!leadIds.length) return;
    try {
      const [leads, calls] = await Promise.all([
        s.conn.collection("leads").find(
          { _id: { $in: leadIds.map(oid) } },
          { projection: { status: 1, assignedTo: 1, team: 1, notes: { $slice: -1 } }, maxTimeMS: READ_MS },
        ).toArray(),
        s.conn.collection(CALLS_COLL[s.code]).aggregate<{ _id: Types.ObjectId; n: number }>(
          [{ $match: { lead: { $in: leadIds.map(oid) } } }, { $group: { _id: "$lead", n: { $sum: 1 } } }],
          { maxTimeMS: READ_MS },
        ).toArray(),
      ]);
      const [users, teams] = await Promise.all([
        names(s.conn, "users", leads.map((l) => l.assignedTo)),
        names(s.conn, "teams", leads.map((l) => l.team)),
      ]);
      const leadOf = new Map(leads.map((l) => [String(l._id), l]));
      const callsOf = new Map(calls.map((c) => [String(c._id), c.n]));
      for (const [id, w] of mine) {
        const l = leadOf.get(w.leadId);
        if (!l) { out[id] = { crm: null }; continue; }
        const note = Array.isArray(l.notes) ? l.notes[l.notes.length - 1] : null;
        out[id] = {
          crm: s.code,
          leadId: w.leadId,
          status: statusLabel(l.status),
          assignedTo: users.get(String(l.assignedTo ?? "")) ?? "",
          team: teams.get(String(l.team ?? "")) ?? "",
          calls: callsOf.get(w.leadId) ?? 0,
          lastNote: note ? str(note.content, 160) : "",
          lastNoteAt: note ? date(note.createdAt) : null,
        };
      }
    } catch {
      for (const [id, w] of mine) out[id] = { crm: w.org, leadId: w.leadId, unreadable: true };
    }
  }));
  return out;
}

export interface LeadDetail {
  crm: TrafficOrg | null;
  unreadable?: boolean;
  /** The lead's page in its CRM, when that CRM's web address is set on Root. */
  crmUrl: string;
  lead: { name: string; status: string; assignedTo: string; team: string; source: string; createdAt: Date | null } | null;
  whatsapp: { at: Date | null; direction: "in" | "out"; body: string; by: string; media: string }[];
  calls: { at: Date | null; direction: "in" | "out"; status: string; talkSeconds: number; by: string }[];
  activity: { at: Date | null; text: string; by: string }[];
  notes: { at: Date | null; text: string; by: string }[];
  /** Root's own steps: came in, which split, which CRM. */
  traffic: { at: Date | null; text: string }[];
}

const LIMIT = 200;

/** One traffic lead's pop-up. */
export async function leadDetail(id: string): Promise<LeadDetail> {
  if (!Types.ObjectId.isValid(id)) throw Object.assign(new Error("Invalid ID format"), { statusCode: 400 });
  const doc = await TrafficLead.findById(id).lean();
  if (!doc) throw Object.assign(new Error("No such lead"), { statusCode: 404 });

  const traffic: LeadDetail["traffic"] = [{ at: doc.receivedAt ?? null, text: `Came in from ${doc.sheet}${doc.tab ? ` · ${doc.tab}` : ""}` }];
  if (doc.destination) {
    traffic.push({
      at: doc.sentAt ?? null,
      text: doc.reason === "known"
        ? `Already in ${doc.destination} — went to the lead that was there`
        : `Sent to ${doc.destination}${doc.share ? ` (${doc.share})` : ""}${doc.assignTo?.name ? ` for ${doc.assignTo.name}` : ""} by the split`,
    });
  }
  const empty: LeadDetail = { crm: null, crmUrl: "", lead: null, whatsapp: [], calls: [], activity: [], notes: [], traffic };

  const { list, down, raw } = await crmSources();
  const w = (await resolve([id], raw)).get(id);
  if (!w) return empty;
  const src = list.find((s) => s.code === w.org);
  if (!src || down.has(w.org)) return { ...empty, crm: w.org, unreadable: true };
  const app = targetConfig(w.org).appUrl.replace(/\/+$/, "");
  const crmUrl = app ? `${app}/leads/${w.leadId}` : "";

  try {
    const lead = await src.conn.collection("leads").findOne(
      { _id: oid(w.leadId) },
      { projection: { name: 1, phone: 1, status: 1, source: 1, assignedTo: 1, team: 1, createdAt: 1, notes: { $slice: -LIMIT }, activityLogs: { $slice: -LIMIT }, followUps: { $slice: -LIMIT } }, maxTimeMS: READ_MS },
    );
    if (!lead) return { ...empty, crm: w.org, crmUrl };
    const tail = String(lead.phone ?? "").replace(/\D/g, "").slice(-9);

    const [wa, calls] = await Promise.all([
      src.conn.collection("whatsapp_messages").find(
        tail.length === 9 ? { $or: [{ lead: lead._id }, { key: tail }] } : { lead: lead._id },
        { projection: { at: 1, direction: 1, body: 1, sentByName: 1, ownerName: 1, media: 1, deleted: 1, call: 1 }, sort: { at: -1 }, limit: LIMIT, maxTimeMS: READ_MS },
      ).toArray(),
      src.conn.collection(CALLS_COLL[w.org]).find(
        { lead: lead._id },
        { projection: { startedAt: 1, direction: 1, status: 1, talkSeconds: 1, userName: 1, agentName: 1 }, sort: { startedAt: -1 }, limit: LIMIT, maxTimeMS: READ_MS },
      ).toArray(),
    ]);

    const notes = Array.isArray(lead.notes) ? lead.notes : [];
    const logs = Array.isArray(lead.activityLogs) ? lead.activityLogs : [];
    const fups = Array.isArray(lead.followUps) ? lead.followUps : [];
    const people = await names(src.conn, "users", [
      lead.assignedTo, ...notes.map((n) => n.author), ...logs.map((a) => a.performedBy), ...fups.map((f) => f.followedUpBy),
    ]);
    const team = await names(src.conn, "teams", [lead.team]);
    const who = (v: unknown) => people.get(String(v ?? "")) ?? "";

    const activity: LeadDetail["activity"] = [
      ...logs.map((a) => ({ at: date(a.createdAt), text: str(a.description, 500) || str(a.action, 80), by: who(a.performedBy) })),
      ...fups.map((f) => ({
        at: date(f.followedUpAt ?? f.createdAt),
        text: `Followed up${f.note ? `: ${str(f.note, 300)}` : ""}${f.nextFollowUpAt ? ` · next ${new Date(f.nextFollowUpAt).toISOString().slice(0, 16).replace("T", " ")} UTC` : ""}`,
        by: who(f.followedUpBy),
      })),
    ].sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));

    return {
      crm: w.org,
      crmUrl,
      traffic,
      lead: {
        name: str(lead.name, 200),
        status: statusLabel(lead.status),
        assignedTo: who(lead.assignedTo),
        team: team.get(String(lead.team ?? "")) ?? "",
        source: str(lead.source, 120),
        createdAt: date(lead.createdAt),
      },
      // Oldest first, as a chat reads.
      whatsapp: wa.reverse().map((m) => ({
        at: date(m.at),
        direction: m.direction === "out" ? "out" : "in",
        body: m.deleted ? "This message was deleted" : str(m.body, 4000),
        by: m.direction === "out" ? str(m.sentByName || m.ownerName, 120) : "",
        media: m.media?.type ? str(m.media.fileName || m.media.type, 120) : m.call ? "WhatsApp call" : "",
      })),
      calls: calls.map((c) => ({
        at: date(c.startedAt),
        direction: c.direction === "in" ? "in" : "out",
        status: str(c.status, 20),
        talkSeconds: Number(c.talkSeconds) || 0,
        by: str(c.userName || c.agentName, 120),
      })),
      activity,
      notes: notes.map((n) => ({ at: date(n.createdAt), text: str(n.content), by: who(n.author) }))
        .sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0)),
    };
  } catch {
    return { ...empty, crm: w.org, crmUrl, unreadable: true };
  }
}
