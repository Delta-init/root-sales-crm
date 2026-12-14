/**
 * Lead traffic → each lead in its CRM (services/trafficLeadDetailService.ts). Run by scripts/traffic-lead-detail-check.sh
 * against a throwaway mongod; refuses any database whose name does not say "scratch".
 *
 * Cases: a lead Root sent (by its CRM lead id), a lead that was already there (found by phone), a lead in no CRM,
 * a lead whose CRM cannot be read, the pop-up's four lists, and who may open the routes.
 */
import mongoose, { Types } from "mongoose";

const ROOT = process.env.MONGODB_URI ?? "";
for (const uri of [ROOT, process.env.DELTA_MONGODB_URI ?? "", process.env.DRAW_MONGODB_URI ?? ""]) {
  if (!/scratch/.test(uri.split("/").pop() ?? "")) {
    console.error("Refusing: every database here must be a scratch one.");
    process.exit(1);
  }
}

let passed = 0, failed = 0;
const check = (name: string, ok: boolean, info?: unknown) => {
  if (ok) { passed++; console.log(`  ok   ${name}`); }
  else { failed++; console.log(`  FAIL ${name}${info === undefined ? "" : ` — ${JSON.stringify(info)}`}`); }
};

async function main() {
  await mongoose.connect(ROOT);
  const { Organization } = await import("../models/Organization.js");
  const { TrafficLead } = await import("../models/TrafficLead.js");
  const { crmColumns, leadDetail } = await import("../services/trafficLeadDetailService.js");
  const { requireTrafficAccess } = await import("../middleware/auth.js");

  for (const [code, name] of [["delta", "Sales CRM"], ["draw", "Draw"], ["remote", "Remote"]] as const) {
    await Organization.create({ code, kind: "crm", name, timezone: "Asia/Dubai", currency: "AED", fxToBase: 1, isActive: true });
  }

  const delta = await mongoose.createConnection(process.env.DELTA_MONGODB_URI!).asPromise();
  const draw = await mongoose.createConnection(process.env.DRAW_MONGODB_URI!).asPromise();

  const t0 = new Date("2026-12-13T09:00:00Z");
  const at = (min: number) => new Date(t0.getTime() + min * 60_000);
  const rep = new Types.ObjectId(), tl = new Types.ObjectId(), team = new Types.ObjectId();
  await draw.collection("users").insertMany([{ _id: rep, name: "Rep One" }, { _id: tl, name: "Lead Two" }]);
  await draw.collection("teams").insertOne({ _id: team, name: "Team Nepal" });

  // A lead Root sent to Draw.
  const drawLead = new Types.ObjectId();
  await draw.collection("leads").insertOne({
    _id: drawLead, name: "Lead A", phone: "+971501234567", status: "followup", source: "NEPALI LEADS",
    assignedTo: rep, team, createdAt: at(1),
    notes: [
      { _id: new Types.ObjectId(), content: "First call, no answer", author: rep, createdAt: at(5) },
      { _id: new Types.ObjectId(), content: "Asked for fee details, call after 6", author: rep, createdAt: at(60) },
    ],
    activityLogs: [
      { action: "assigned", description: "Assigned to Rep One", performedBy: tl, createdAt: at(2) },
      { action: "status_changed", description: "Status New → Follow Up", performedBy: rep, createdAt: at(61) },
    ],
    followUps: [{ note: "Call after 6", followedUpAt: at(62), followedUpBy: rep, nextFollowUpAt: at(600) }],
  });
  await draw.collection("lead_calls").insertMany([
    { lead: drawLead, startedAt: at(4), direction: "out", status: "no_answer", talkSeconds: 0, userName: "Rep One" },
    { lead: drawLead, startedAt: at(59), direction: "out", status: "answered", talkSeconds: 372, userName: "Rep One" },
    { lead: new Types.ObjectId(), startedAt: at(70), direction: "out", status: "answered", talkSeconds: 10, userName: "Someone" },
  ]);
  await draw.collection("whatsapp_messages").insertMany([
    { lead: drawLead, key: "501234567", direction: "in", body: "What's the fee?", at: at(10) },
    { lead: null, key: "501234567", direction: "out", body: "Sending the details now", sentByName: "Rep One", at: at(12) },
    { lead: null, key: "509999999", direction: "in", body: "someone else", at: at(13) },
  ]);

  // A lead that was already in the Sales CRM — Root kept no CRM lead id; found by the phone's last nine digits.
  const salesRep = new Types.ObjectId(), salesLead = new Types.ObjectId();
  await delta.collection("users").insertOne({ _id: salesRep, name: "Sales Rep" });
  await delta.collection("leads").insertOne({
    _id: salesLead, name: "Lead B", phone: "00966551112223", status: "pending_response", assignedTo: salesRep,
    createdAt: at(-3000), updatedAt: at(3), notes: [], activityLogs: [],
  });
  await delta.collection("threecx_calls").insertOne({ lead: salesLead, startedAt: at(20), direction: "in", status: "missed", talkSeconds: 0, agentName: "Sales Rep" });

  const base = { tab: "Form 1", segment: "all", source: "X", receivedAt: t0, status: "sent", reason: "split" };
  const [a, b, c, d] = await TrafficLead.create([
    { ...base, sheet: "nepali-leads", sourceKey: "meta:a", name: "Lead A", phone: "+971501234567", phone9: "501234567", destination: "draw", crmLeadId: String(drawLead), share: "dinesh", sentAt: at(1) },
    { ...base, sheet: "abhin", sourceKey: "meta:b", name: "Lead B", phone: "+966551112223", phone9: "551112223", destination: "delta", reason: "known", crmLeadId: "" },
    { ...base, sheet: "abhin", sourceKey: "meta:c", name: "Lead C", phone: "+910000000001", phone9: "000000001", destination: null, status: "invalid", reason: "invalid" },
    { ...base, sheet: "ai-leads", sourceKey: "meta:d", name: "Lead D", phone: "+971527777777", phone9: "527777777", destination: "remote", crmLeadId: String(new Types.ObjectId()) },
  ]);

  console.log("Table columns");
  const cols = await crmColumns([a, b, c, d].map((x) => String(x._id)));
  const ca = cols[String(a._id)], cb = cols[String(b._id)], cc = cols[String(c._id)], cd = cols[String(d._id)];
  check("sent lead: its CRM", ca?.crm === "draw", ca);
  check("sent lead: CRM status in the CRM's words", ca?.status === "Follow Up", ca?.status);
  check("sent lead: who holds it, and their team", ca?.assignedTo === "Rep One" && ca?.team === "Team Nepal", ca);
  check("sent lead: only its own calls counted", ca?.calls === 2, ca?.calls);
  check("sent lead: the latest note", ca?.lastNote === "Asked for fee details, call after 6", ca?.lastNote);
  check("already-there lead: found by phone in the Sales CRM", cb?.crm === "delta" && cb?.leadId === String(salesLead), cb);
  check("already-there lead: status, holder, calls", cb?.status === "Pending Response" && cb?.assignedTo === "Sales Rep" && cb?.calls === 1, cb);
  check("already-there lead: no notes is an empty note", cb?.lastNote === "", cb?.lastNote);
  check("lead in no CRM: says so", cc?.crm === null, cc);
  check("lead whose CRM can't be read: marked, not an error", cd?.crm === "remote" && cd?.unreadable === true, cd);

  console.log("Pop-up");
  const pa = await leadDetail(String(a._id));
  check("WhatsApp: the lead's own and its number's, oldest first", pa.whatsapp.map((m) => m.body).join("|") === "What's the fee?|Sending the details now", pa.whatsapp);
  check("WhatsApp: who sent ours", pa.whatsapp[1]?.by === "Rep One" && pa.whatsapp[1]?.direction === "out");
  check("calls: newest first, with result and length", pa.calls.length === 2 && pa.calls[0].status === "answered" && pa.calls[0].talkSeconds === 372, pa.calls);
  check("notes: newest first, with author", pa.notes[0]?.text.startsWith("Asked for fee") && pa.notes[0]?.by === "Rep One", pa.notes);
  check("activity: the CRM's log and follow-ups, newest first", pa.activity.length === 3 && pa.activity[0].text.startsWith("Followed up: Call after 6") && pa.activity[2].by === "Lead Two", pa.activity);
  check("activity: Root's own steps", pa.traffic.length === 2 && pa.traffic[1].text.includes("Sent to draw (dinesh)"), pa.traffic);
  check("header: name, holder, team, status", pa.lead?.name === "Lead A" && pa.lead?.assignedTo === "Rep One" && pa.lead?.team === "Team Nepal" && pa.lead?.status === "Follow Up", pa.lead);
  check("Open in CRM: the lead's page when the CRM's address is set", pa.crmUrl === `https://draw.example.test/leads/${drawLead}`, pa.crmUrl);
  const pb = await leadDetail(String(b._id));
  check("already-there lead: pop-up reads the Sales CRM's 3CX calls", pb.crm === "delta" && pb.calls.length === 1 && pb.calls[0].status === "missed", pb.calls);
  check("no CRM address set: no Open in CRM link", pb.crmUrl === "", pb.crmUrl);
  check("already-there lead: Root says it went to the lead already there", pb.traffic[1]?.text.startsWith("Already in delta"), pb.traffic);
  const pc = await leadDetail(String(c._id));
  check("lead in no CRM: empty lists and Root's step only", pc.crm === null && !pc.whatsapp.length && !pc.calls.length && pc.traffic.length === 1, pc);
  const pd = await leadDetail(String(d._id));
  check("CRM can't be read: marked unreadable", pd.crm === "remote" && pd.unreadable === true, pd);
  let bad = 0;
  try { await leadDetail("nope"); } catch (e) { bad = (e as { statusCode?: number }).statusCode ?? 0; }
  check("a bad id is a 400", bad === 400, bad);
  let missing = 0;
  try { await leadDetail(String(new Types.ObjectId())); } catch (e) { missing = (e as { statusCode?: number }).statusCode ?? 0; }
  check("an unknown lead is a 404", missing === 404, missing);

  console.log("Table filters");
  const { listLeads, leadFilterOptions } = await import("../services/trafficService.js");
  const names = async (f: Record<string, unknown>) =>
    ((await listLeads({ sheet: "all", filter: "all", org: "all", page: 1, limit: 25, ...f })).items as { name: string }[]).map((l) => l.name).sort().join(",");
  check("CRM status: Follow Up", (await names({ crmStatus: ["Follow Up"] })) === "Lead A", await names({ crmStatus: ["Follow Up"] }));
  check("CRM status: two at once", (await names({ crmStatus: ["Follow Up", "Pending Response"] })) === "Lead A,Lead B");
  check("CRM status: Not found takes no-CRM and unreadable leads", (await names({ crmStatus: ["Not found"] })) === "Lead C,Lead D", await names({ crmStatus: ["Not found"] }));
  check("Assigned: one person", (await names({ assigned: ["Sales Rep"] })) === "Lead B");
  check("Calls: called", (await names({ calls: "some" })) === "Lead A,Lead B");
  check("Calls: not called yet (only leads found in a CRM)", (await names({ calls: "none" })) === "");
  check("Note: has one / has none", (await names({ note: "yes" })) === "Lead A" && (await names({ note: "no" })) === "Lead B");
  check("CRM filters together", (await names({ crmStatus: ["Follow Up", "Pending Response"], note: "no" })) === "Lead B");
  check("Search: by name", (await names({ q: "lead b" })) === "Lead B");
  check("Search: by phone digits", (await names({ q: "551112" })) === "Lead B");
  check("Search: odd characters are text, not a pattern", (await names({ q: "Lead (A" })) === "");
  check("Statuses: several at once", (await names({ filters: ["invalid"] })) === "Lead C" && (await names({ filters: ["invalid", "sent"] })) === "Lead A,Lead B,Lead C,Lead D");
  check("Sheets: only those", (await names({ sheets: ["ai-leads"] })) === "Lead D" && (await names({ sheets: ["abhin", "ai-leads"] })) === "Lead B,Lead C,Lead D");
  const paged = await listLeads({ sheet: "all", filter: "all", org: "all", page: 2, limit: 1, crmStatus: ["Follow Up", "Pending Response"] });
  check("CRM filters page and count", paged.total === 2 && paged.items.length === 1, { total: paged.total, n: paged.items.length });
  const opts = await leadFilterOptions({ sheet: "all", filter: "all", org: "all", page: 1, limit: 25 });
  const asMap = (l: { name: string; count: number }[]) => Object.fromEntries(l.map((x) => [x.name, x.count]));
  check("options: each CRM status with how many", JSON.stringify(asMap(opts.crmStatuses)) === JSON.stringify({ "Not found": 2, "Follow Up": 1, "Pending Response": 1 }), opts.crmStatuses);
  check("options: each person with how many", JSON.stringify(asMap(opts.assigned)) === JSON.stringify({ "Rep One": 1, "Sales Rep": 1 }), opts.assigned);

  console.log("Read only");
  const count = async (conn: mongoose.Connection) => Promise.all(["leads", "users", "teams", "lead_calls", "threecx_calls", "whatsapp_messages"].map((n) => conn.collection(n).countDocuments()));
  const before = JSON.stringify([await count(draw), await count(delta)]);
  await crmColumns([String(a._id), String(b._id)]);
  await leadDetail(String(a._id));
  check("nothing written to the CRMs", JSON.stringify([await count(draw), await count(delta)]) === before);
  const leadAfter = await draw.collection("leads").findOne({ _id: drawLead });
  check("the CRM lead itself unchanged", leadAfter?.status === "followup" && leadAfter?.notes?.length === 2);

  console.log("Who may open it");
  const gate = (admin: Record<string, unknown> | undefined) => {
    let status = 200, nexted = false;
    const res = { status(s: number) { status = s; return this; }, json() { return this; } };
    requireTrafficAccess("view")({ admin } as never, res as never, () => { nexted = true; });
    return nexted ? 200 : status;
  };
  check("root admin", gate({ role: "root_admin" }) === 200);
  check("someone given Lead traffic view", gate({ role: "admin", trafficAccess: "view" }) === 200);
  check("anyone else is refused", gate({ role: "admin", trafficAccess: "none" }) === 403);
  check("signed out is refused", gate(undefined) === 403);

  await delta.close(); await draw.close(); await mongoose.disconnect();
  console.log(`\n${passed}/${passed + failed} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
