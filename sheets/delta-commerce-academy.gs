/**
 * DELTA COMMERCE ACADEMY website sheet → Root portal (Lead traffic), as "Delta Commerce Academy"
 *
 * Every new row goes to the Root portal, which sends it on as set for this sheet on Root's Lead traffic page — every
 * lead to Remote CRM for its CMA team (Basit, once he is picked there under Edit split), labelled DELTA COMMERCE
 * ACADEMY — and says where each one went.
 *
 * Sheet1 has no header row; by column:
 *   A date | B name | C phone | D message | E the website page
 * The message, page and date go into the CRM lead's note. There is no email.
 *
 * The answer is written into column F (no header — row 1 is a lead too):
 *   ✅ Remote                sent
 *   ⚠️ Duplicate · Remote    already in Remote CRM (or sent before) — nothing new made
 *   🔁 Came in again · …     a lead Remote has, passed on to its holder
 *   ⏳ Waiting · Remote      Root has it; the CRM could not take it yet, Root keeps trying
 *   ⏸ Paused · Remote        routing is paused on Root; sent when it is resumed
 *   ❌ Invalid: …            not sent, and why (fix the row and it goes on the next run)
 *
 * Only rows added after Setup triggers is first run are sent: the rows already there (the website's test enquiries)
 * are left alone. To send from an earlier row, set the Script property DCA_START_ROW to it.
 *
 * Every function here starts with "dca", so it can sit in a project with other scripts; Setup triggers removes only
 * this script's triggers.
 *
 * Setup, once:
 *   1. Extensions → Apps Script: add this file.
 *   2. Project Settings → Script properties:
 *        ROOT_API_URL   https://root-api-sales-crm.deltainstitutions.com
 *        TRAFFIC_KEY    the LEAD_TRAFFIC_SHEET_KEY set on the Root server
 *   3. From the editor, run dcaSetupTriggers once and allow the permissions.
 *   4. Reload the sheet. 🔀 Lead traffic → Test connection, then Preview.
 */

var DCA = {
  SHEET_ID: "delta-commerce-academy", // which sheet this is, on Root
  TAB: "Sheet1",
  START_PROP: "DCA_START_ROW", // Script property: the first row this script sends
  CHUNK_SIZE: 100, // Root takes up to 200 rows a request
  TIME_BUDGET_MS: 4.5 * 60 * 1000, // under Apps Script's 6 minutes; the next run carries on
  COL: { DATE: 1, NAME: 2, PHONE: 3, MESSAGE: 4, PAGE: 5, MARK: 6 },
};

var DCA_COLORS = { "✅": "#d9ead3", "⚠️": "#fff2cc", "🔁": "#fff2cc", "⏳": "#fce5cd", "⏸": "#efefef", "❌": "#f4cccc" };

// ── Settings ─────────────────────────────────────────────────────────────────

function dcaConfig_() {
  var p = PropertiesService.getScriptProperties();
  var url = String(p.getProperty("ROOT_API_URL") || "").trim().replace(/\/+$/, "").replace(/\/api\/v1$/, "");
  var key = String(p.getProperty("TRAFFIC_KEY") || "").trim();
  if (!url || !key) throw new Error("Set ROOT_API_URL and TRAFFIC_KEY in Project Settings → Script properties.");
  return { url: url, key: key, sheet: DCA.SHEET_ID };
}

function dcaAlert_(msg) {
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log("ALERT: " + msg); }
}

function dcaTab_() {
  var tab = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(DCA.TAB);
  if (!tab) throw new Error('Tab "' + DCA.TAB + '" not found');
  return tab;
}

// ── Reading the rows ─────────────────────────────────────────────────────────

function dcaText_(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? "" : v.toISOString();
  return String(v === null || v === undefined ? "" : v).trim();
}

/** A phone kept as a number keeps every digit; spaces, dashes and brackets go. */
function dcaPhone_(v) {
  if (typeof v === "number") return isFinite(v) && v > 0 ? String(Math.round(v)) : "";
  return String(v || "").replace(/[\s\-()]/g, "").trim();
}

/** The answer column: F, fixed — the sheet has no header row. */
function dcaColumn_() {
  return DCA.COL.MARK;
}

function dcaStartRow_() {
  var v = Number(PropertiesService.getScriptProperties().getProperty(DCA.START_PROP));
  return v >= 1 ? v : 0;
}

/** The website writes the date as a Date, or as text like "2026-12-14 13:29:36.357". */
function dcaDate_(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  var m = String(v || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
  return isNaN(d.getTime()) ? null : d;
}

/** The row as Root takes it, or null without a name and a phone. */
function dcaRowFor_(row, rowIndex) {
  var c = DCA.COL;
  var name = dcaText_(row[c.NAME - 1]);
  var phone = dcaPhone_(row[c.PHONE - 1]);
  if (!name || !phone) return null;
  var date = dcaDate_(row[c.DATE - 1]);
  var submitted = date ? Utilities.formatDate(date, Session.getScriptTimeZone(), "dd MMM yyyy, HH:mm") : dcaText_(row[c.DATE - 1]);
  var message = dcaText_(row[c.MESSAGE - 1]);
  var page = dcaText_(row[c.PAGE - 1]);
  var details = [
    message ? "Message: " + message : "",
    page ? "Page: " + page : "",
    submitted ? "Submitted: " + submitted : "",
    "Sheet row: " + rowIndex,
  ].filter(Boolean).join("\n");
  return {
    id: "",
    tab: DCA.TAB,
    created_time: date ? date.toISOString() : "",
    full_name: name,
    phone_number: phone,
    email: "",
    platform: "Website",
    details: details.slice(0, 1500),
  };
}

/** Sent, or already somewhere: never asked about again. */
function dcaIsDone_(marker) {
  var s = String(marker || "").trim();
  return s.indexOf("✅") === 0 || s.indexOf("⚠️") === 0 || s.indexOf("🔁") === 0;
}

/** The rows to send, oldest first. */
function dcaPending_(create) {
  var tab = dcaTab_();
  var start = dcaStartRow_();
  var col = dcaColumn_();
  var last = tab.getLastRow();
  if (!start || last < start) return { tab: tab, col: col, send: [], start: start };
  var widca = Math.max(col, DCA.COL.DATE);
  var values = tab.getRange(start, 1, last - start + 1, widca).getValues();
  var send = [];
  values.forEach(function (row, i) {
    var marker = row[col - 1];
    if (dcaIsDone_(marker)) return;
    var data = dcaRowFor_(row, start + i);
    if (data) send.push({ rowIndex: start + i, data: data });
  });
  return { tab: tab, col: col, send: send, start: start };
}

// ── Talking to Root ──────────────────────────────────────────────────────────

function dcaPost_(cfg, rows) {
  try {
    var res = UrlFetchApp.fetch(cfg.url + "/api/v1/traffic/intake", {
      method: "post",
      contentType: "application/json",
      headers: { "x-traffic-key": cfg.key },
      payload: JSON.stringify({ sheet: cfg.sheet, rows: rows }),
      muteHttpExceptions: true,
    });
    var body = {};
    try { body = JSON.parse(res.getContentText()); } catch (e) {}
    Logger.log("Root → HTTP " + res.getResponseCode() + " | " + res.getContentText().substring(0, 300));
    return { code: res.getResponseCode(), body: body };
  } catch (err) {
    Logger.log("Root unreachable: " + err);
    return { code: 0, body: { message: String(err) } };
  }
}

function dcaColor_(label) {
  for (var k in DCA_COLORS) if (label.indexOf(k) === 0) return DCA_COLORS[k];
  return null;
}

function dcaWrite_(tab, col, chunk, response) {
  var ok = response.code >= 200 && response.code < 300 && response.body && response.body.success;
  var results = ok && response.body.data ? response.body.data.results || [] : null;
  for (var i = 0; i < chunk.length; i++) {
    var target = tab.getRange(chunk[i].rowIndex, col);
    var r = null;
    if (results) for (var j = 0; j < results.length; j++) if (results[j].index === i) { r = results[j]; break; }
    if (r) {
      target.setValue(r.label).setBackground(dcaColor_(r.label));
      target.setNote((r.crmLeadId ? "CRM lead: " + r.crmLeadId + "\n" : "") + (r.reason ? r.reason + "\n" : "") + "Checked: " + new Date().toISOString());
    } else {
      // Root never took it, so nothing was decided: the next run sends it again.
      target.setValue("⏳ Not sent yet — will retry").setBackground(DCA_COLORS["⏳"]);
      target.setNote("Root did not take it: " + ((response.body && response.body.message) || "HTTP " + response.code) + "\n" + new Date().toISOString());
    }
  }
}

// ── Menu actions and triggers ────────────────────────────────────────────────

/** New rows from the start row on, and any not yet ✅, ⚠️ or 🔁. */
function dcaSync() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log("Another run is going — skipped."); return; }
  try {
    if (!dcaStartRow_()) { Logger.log("Run dcaSetupTriggers first."); return; }
    var cfg = dcaConfig_();
    var started = Date.now();
    var p = dcaPending_(true);
    Logger.log("[" + DCA.TAB + "] sending " + p.send.length + " row(s) from row " + p.start);
    for (var c = 0; c < p.send.length; c += DCA.CHUNK_SIZE) {
      if (Date.now() - started > DCA.TIME_BUDGET_MS) break;
      var chunk = p.send.slice(c, c + DCA.CHUNK_SIZE);
      dcaWrite_(p.tab, p.col, chunk, dcaPost_(cfg, chunk.map(function (x) { return x.data; })));
      Utilities.sleep(300);
    }
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

function dcaOnChange(e) {
  try { dcaSync(); } catch (err) { Logger.log("dcaOnChange: " + err); }
}

function dcaScheduled() {
  try { dcaSync(); } catch (err) { Logger.log("dcaScheduled: " + err); }
}

function dcaSyncNow() {
  try { dcaSync(); dcaStatus(); } catch (err) { dcaAlert_("❌ " + err); }
}

/**
 * Once, from the editor: replaces this script's triggers and sets the start row — the row after the last one there
 * now, so the rows already in the sheet are not sent — unless one is already set.
 */
function dcaSetupTriggers() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction().indexOf("dca") === 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("dcaOnOpen").forSpreadsheet(ss).onOpen().create();
  ScriptApp.newTrigger("dcaOnChange").forSpreadsheet(ss).onChange().create();
  ScriptApp.newTrigger("dcaScheduled").timeBased().everyMinutes(5).create();
  var props = PropertiesService.getScriptProperties();
  if (!dcaStartRow_()) props.setProperty(DCA.START_PROP, String(dcaTab_().getLastRow() + 1));
  dcaAlert_("✅ Triggers installed. Rows from " + dcaStartRow_() +
    " on go to Root's Lead traffic. Reload the sheet, then 🔀 Lead traffic → Test connection.");
}

function dcaRemoveTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction().indexOf("dca") === 0) ScriptApp.deleteTrigger(t);
  });
  dcaAlert_("🗑 This script's triggers removed. Nothing is sent until Setup triggers is run again.");
}

function dcaTestConnection() {
  try {
    var cfg = dcaConfig_();
    var res = UrlFetchApp.fetch(cfg.url + "/api/v1/traffic/intake/ping?sheet=" + encodeURIComponent(cfg.sheet), {
      headers: { "x-traffic-key": cfg.key },
      muteHttpExceptions: true,
    });
    var body = {};
    try { body = JSON.parse(res.getContentText() || "{}"); } catch (e) {}
    if (res.getResponseCode() === 200 && body.success) {
      var crms = (body.data.crms || []).map(function (c) { return (c.ready ? "✅ " : "❌ ") + c.name; }).join("\n");
      dcaAlert_("✅ Connected to Root as " + (body.data.name || cfg.sheet) + ".\nRouting: " + (body.data.paused ? "PAUSED" : "on") + "\n\n" + crms);
    } else {
      dcaAlert_("❌ Root answered " + res.getResponseCode() + ": " + (body.message || res.getContentText()));
    }
  } catch (e) {
    dcaAlert_("❌ " + e);
  }
}

function dcaStatus() {
  var p = dcaPending_(false);
  var counts = { "✅ sent": 0, "⚠️/🔁 already in Remote": 0, "⏳ waiting": 0, "⏸ paused": 0, "❌ not sent": 0 };
  var last = p.tab.getLastRow();
  if (p.start && last >= p.start) {
    p.tab.getRange(p.start, p.col, last - p.start + 1, 1).getValues().forEach(function (v) {
      var s = dcaText_(v[0]);
      if (s.indexOf("✅") === 0) counts["✅ sent"]++;
      else if (s.indexOf("⚠️") === 0 || s.indexOf("🔁") === 0) counts["⚠️/🔁 already in Remote"]++;
      else if (s.indexOf("⏳") === 0) counts["⏳ waiting"]++;
      else if (s.indexOf("⏸") === 0) counts["⏸ paused"]++;
      else if (s.indexOf("❌") === 0) counts["❌ not sent"]++;
    });
  }
  dcaAlert_(Object.keys(counts).map(function (k) { return k + ": " + counts[k]; }).join("\n") +
    "\n\nTo send now: " + p.send.length + "\nSending from row: " + (p.start || "not set — run dcaSetupTriggers"));
}

function dcaPreview() {
  var p = dcaPending_(false);
  var lines = [DCA.TAB + ": " + p.send.length + " to send, from row " + (p.start || "— (run dcaSetupTriggers)")];
  for (var i = 0; i < Math.min(p.send.length, 5); i++) lines.push("   row " + p.send[i].rowIndex + " | " + p.send[i].data.full_name);
  dcaAlert_(lines.join("\n"));
}

function dcaOnOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu("🔀 Lead traffic")
      .addItem("Send new rows now", "dcaSyncNow")
      .addItem("Sync status…", "dcaStatus")
      .addSeparator()
      .addItem("👁 Preview what will be sent", "dcaPreview")
      .addItem("🔌 Test connection", "dcaTestConnection")
      .addItem("⚙️ Setup triggers", "dcaSetupTriggers")
      .addItem("🗑 Remove triggers", "dcaRemoveTriggers")
      .addToUi();
  } catch (e) {
    Logger.log("dcaOnOpen: " + e);
  }
}
