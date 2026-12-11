/**
 * DELTA TRADING HUB lead sheet → Root portal (Lead traffic), as "Delta Trading Hub"
 *
 * Replaces the Remote CRM sync script that sent every new row straight to
 * dilshad. Every new row now goes to the Root portal, which sends it on as set
 * for this sheet on Root's Lead traffic page — to start with, every lead to
 * Remote CRM with nobody named, so Remote shares it out by its own team rules,
 * labelled DELTA TRADING HUB as before — and says where each one went.
 *
 * Sheet1, by column (the header row does not match the data, so columns are
 * fixed, not found by header):
 *   A name | B email | C phone | D message | E subject | F date
 * The subject, message and date go into the CRM lead's note.
 *
 * The answer is written into a "LEAD TRAFFIC" column (made after the last used
 * column if missing):
 *   ✅ Remote                sent
 *   ⚠️ Duplicate · Remote    already in Remote CRM (or sent before) — nothing new made
 *   🔁 Came in again · …     a lead Remote has, passed on to its holder
 *   ⏳ Waiting · Remote      Root has it; the CRM could not take it yet, Root keeps trying
 *   ⏸ Paused · Remote        routing is paused on Root; sent when it is resumed
 *   ❌ Invalid: …            not sent, and why (fix the row and it goes on the next run)
 *
 * Only rows after the last one the old script marked in its "REMOTE CRM"
 * column are sent: those leads are in Remote CRM already, and the older
 * unmarked rows were left out on purpose.
 *
 * This file can sit in the same Apps Script project as the form's doPost
 * handler and the Delta CRM sync (column G): every function here starts with
 * "dth", its menu comes from its own open trigger, and Setup triggers removes
 * only this script's triggers and the old Remote CRM sync's (remoteCrm…).
 *
 * Setup, once:
 *   1. Extensions → Apps Script: delete the old Remote CRM sync file (the one
 *      with remoteCrmSync) and add this file. Leave the doPost file alone.
 *   2. Project Settings → Script properties:
 *        ROOT_API_URL   https://root-api-sales-crm.deltainstitutions.com
 *        TRAFFIC_KEY    the LEAD_TRAFFIC_SHEET_KEY set on the Root server
 *      The old script's Remote CRM key is not used any more.
 *   3. From the editor, run dthSetupTriggers once and allow the permissions.
 *   4. Reload the sheet. 🔀 Lead traffic → Test connection, then Preview.
 */

var DTH = {
  SHEET_ID: "delta-trading-hub", // which sheet this is, on Root
  TAB: "Sheet1",
  HEADER: "LEAD TRAFFIC",
  OLD_HEADER: "REMOTE CRM", // the old script's marker column
  START_PROP: "DTH_START_ROW", // Script property: the first row this script sends
  CHUNK_SIZE: 100, // Root takes up to 200 rows a request
  TIME_BUDGET_MS: 4.5 * 60 * 1000, // under Apps Script's 6 minutes; the next run carries on
  COL: { NAME: 1, EMAIL: 2, PHONE: 3, MESSAGE: 4, SUBJECT: 5, DATE: 6 },
};

var DTH_COLORS = { "✅": "#d9ead3", "⚠️": "#fff2cc", "🔁": "#fff2cc", "⏳": "#fce5cd", "⏸": "#efefef", "❌": "#f4cccc" };

// ── Settings ─────────────────────────────────────────────────────────────────

function dthConfig_() {
  var p = PropertiesService.getScriptProperties();
  var url = String(p.getProperty("ROOT_API_URL") || "").trim().replace(/\/+$/, "").replace(/\/api\/v1$/, "");
  var key = String(p.getProperty("TRAFFIC_KEY") || "").trim();
  if (!url || !key) throw new Error("Set ROOT_API_URL and TRAFFIC_KEY in Project Settings → Script properties.");
  return { url: url, key: key, sheet: DTH.SHEET_ID };
}

function dthAlert_(msg) {
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log("ALERT: " + msg); }
}

function dthTab_() {
  var tab = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(DTH.TAB);
  if (!tab) throw new Error('Tab "' + DTH.TAB + '" not found');
  return tab;
}

// ── Reading the rows ─────────────────────────────────────────────────────────

function dthText_(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? "" : v.toISOString();
  return String(v === null || v === undefined ? "" : v).trim();
}

/** A phone kept as a number keeps every digit; spaces, dashes and brackets go. */
function dthPhone_(v) {
  if (typeof v === "number") return isFinite(v) && v > 0 ? String(Math.round(v)) : "";
  return String(v || "").replace(/[\s\-()]/g, "").trim();
}

/** A column (1-based) by its header, or -1. */
function dthFind_(tab, header) {
  var lastCol = Math.max(tab.getLastColumn(), 1);
  var heads = tab.getRange(1, 1, 1, lastCol).getValues()[0];
  for (var i = 0; i < heads.length; i++) if (String(heads[i]).trim().toUpperCase() === header) return i + 1;
  return -1;
}

/** The LEAD TRAFFIC column, made after the last used column when `create` is set and it is missing. */
function dthColumn_(tab, create) {
  var col = dthFind_(tab, DTH.HEADER);
  if (col !== -1 || !create) return col;
  col = Math.max(tab.getLastColumn(), 1) + 1;
  tab.getRange(1, col).setValue(DTH.HEADER).setFontWeight("bold").setBackground("#cfe2f3");
  return col;
}

/** The row after the last one the old script marked in REMOTE CRM; row 2 when it has no such column. */
function dthRowAfterOldMarks_(tab) {
  var col = dthFind_(tab, DTH.OLD_HEADER);
  var last = tab.getLastRow();
  if (col === -1 || last < 2) return 2;
  var marks = tab.getRange(2, col, last - 1, 1).getValues();
  for (var i = marks.length - 1; i >= 0; i--) if (String(marks[i][0]).trim() !== "") return i + 3;
  return 2;
}

function dthStartRow_() {
  var v = Number(PropertiesService.getScriptProperties().getProperty(DTH.START_PROP));
  return v >= 2 ? v : 0;
}

/** The row as Root takes it, or null without a name and a phone. */
function dthRowFor_(row, rowIndex) {
  var c = DTH.COL;
  var name = dthText_(row[c.NAME - 1]);
  var phone = dthPhone_(row[c.PHONE - 1]);
  if (!name || !phone) return null;
  var date = row[c.DATE - 1];
  var created = date instanceof Date && !isNaN(date.getTime()) ? date.toISOString() : "";
  var submitted = date instanceof Date && !isNaN(date.getTime())
    ? Utilities.formatDate(date, Session.getScriptTimeZone(), "dd MMM yyyy, HH:mm")
    : dthText_(date);
  var subject = dthText_(row[c.SUBJECT - 1]);
  var message = dthText_(row[c.MESSAGE - 1]);
  var details = [
    subject ? "Subject: " + subject : "",
    message ? "Message: " + message : "",
    submitted ? "Submitted: " + submitted : "",
    "Sheet row: " + rowIndex,
  ].filter(Boolean).join("\n");
  return {
    id: "",
    tab: DTH.TAB,
    created_time: created,
    full_name: name,
    phone_number: phone,
    email: dthText_(row[c.EMAIL - 1]),
    platform: "Website",
    details: details.slice(0, 1500),
  };
}

/** Sent, or already somewhere: never asked about again. */
function dthIsDone_(marker) {
  var s = String(marker || "").trim();
  return s.indexOf("✅") === 0 || s.indexOf("⚠️") === 0 || s.indexOf("🔁") === 0;
}

/** The rows to send, oldest first. */
function dthPending_(create) {
  var tab = dthTab_();
  var start = dthStartRow_();
  var col = dthColumn_(tab, create);
  var last = tab.getLastRow();
  if (!start || last < start) return { tab: tab, col: col, send: [], start: start };
  var width = Math.max(col, DTH.COL.DATE);
  var values = tab.getRange(start, 1, last - start + 1, width).getValues();
  var send = [];
  values.forEach(function (row, i) {
    var marker = col === -1 ? "" : row[col - 1];
    if (dthIsDone_(marker)) return;
    var data = dthRowFor_(row, start + i);
    if (data) send.push({ rowIndex: start + i, data: data });
  });
  return { tab: tab, col: col, send: send, start: start };
}

// ── Talking to Root ──────────────────────────────────────────────────────────

function dthPost_(cfg, rows) {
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

function dthColor_(label) {
  for (var k in DTH_COLORS) if (label.indexOf(k) === 0) return DTH_COLORS[k];
  return null;
}

function dthWrite_(tab, col, chunk, response) {
  var ok = response.code >= 200 && response.code < 300 && response.body && response.body.success;
  var results = ok && response.body.data ? response.body.data.results || [] : null;
  for (var i = 0; i < chunk.length; i++) {
    var target = tab.getRange(chunk[i].rowIndex, col);
    var r = null;
    if (results) for (var j = 0; j < results.length; j++) if (results[j].index === i) { r = results[j]; break; }
    if (r) {
      target.setValue(r.label).setBackground(dthColor_(r.label));
      target.setNote((r.crmLeadId ? "CRM lead: " + r.crmLeadId + "\n" : "") + (r.reason ? r.reason + "\n" : "") + "Checked: " + new Date().toISOString());
    } else {
      // Root never took it, so nothing was decided: the next run sends it again.
      target.setValue("⏳ Not sent yet — will retry").setBackground(DTH_COLORS["⏳"]);
      target.setNote("Root did not take it: " + ((response.body && response.body.message) || "HTTP " + response.code) + "\n" + new Date().toISOString());
    }
  }
}

// ── Menu actions and triggers ────────────────────────────────────────────────

/** New rows from the start row on, and any not yet ✅, ⚠️ or 🔁. */
function dthSync() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log("Another run is going — skipped."); return; }
  try {
    if (!dthStartRow_()) { Logger.log("Run dthSetupTriggers first."); return; }
    var cfg = dthConfig_();
    var started = Date.now();
    var p = dthPending_(true);
    Logger.log("[" + DTH.TAB + "] sending " + p.send.length + " row(s) from row " + p.start);
    for (var c = 0; c < p.send.length; c += DTH.CHUNK_SIZE) {
      if (Date.now() - started > DTH.TIME_BUDGET_MS) break;
      var chunk = p.send.slice(c, c + DTH.CHUNK_SIZE);
      dthWrite_(p.tab, p.col, chunk, dthPost_(cfg, chunk.map(function (x) { return x.data; })));
      Utilities.sleep(300);
    }
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

function dthOnChange(e) {
  try { dthSync(); } catch (err) { Logger.log("dthOnChange: " + err); }
}

function dthScheduled() {
  try { dthSync(); } catch (err) { Logger.log("dthScheduled: " + err); }
}

function dthSyncNow() {
  try { dthSync(); dthStatus(); } catch (err) { dthAlert_("❌ " + err); }
}

/**
 * Once, from the editor: removes the old Remote CRM sync's triggers and this script's, installs this script's, and
 * sets the start row — after the last row the old script marked, unless one is already set.
 */
function dthSetupTriggers() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f.indexOf("remoteCrm") === 0 || f.indexOf("dth") === 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("dthOnOpen").forSpreadsheet(ss).onOpen().create();
  ScriptApp.newTrigger("dthOnChange").forSpreadsheet(ss).onChange().create();
  ScriptApp.newTrigger("dthScheduled").timeBased().everyMinutes(5).create();
  var props = PropertiesService.getScriptProperties();
  if (!dthStartRow_()) props.setProperty(DTH.START_PROP, String(dthRowAfterOldMarks_(dthTab_())));
  dthAlert_("✅ Triggers installed (the old Remote CRM sync's removed). Rows from " + dthStartRow_() +
    " on go to Root's Lead traffic. Reload the sheet, then 🔀 Lead traffic → Test connection.");
}

function dthRemoveTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction().indexOf("dth") === 0) ScriptApp.deleteTrigger(t);
  });
  dthAlert_("🗑 This script's triggers removed. Nothing is sent until Setup triggers is run again.");
}

function dthTestConnection() {
  try {
    var cfg = dthConfig_();
    var res = UrlFetchApp.fetch(cfg.url + "/api/v1/traffic/intake/ping?sheet=" + encodeURIComponent(cfg.sheet), {
      headers: { "x-traffic-key": cfg.key },
      muteHttpExceptions: true,
    });
    var body = {};
    try { body = JSON.parse(res.getContentText() || "{}"); } catch (e) {}
    if (res.getResponseCode() === 200 && body.success) {
      var crms = (body.data.crms || []).map(function (c) { return (c.ready ? "✅ " : "❌ ") + c.name; }).join("\n");
      dthAlert_("✅ Connected to Root as " + (body.data.name || cfg.sheet) + ".\nRouting: " + (body.data.paused ? "PAUSED" : "on") + "\n\n" + crms);
    } else {
      dthAlert_("❌ Root answered " + res.getResponseCode() + ": " + (body.message || res.getContentText()));
    }
  } catch (e) {
    dthAlert_("❌ " + e);
  }
}

function dthStatus() {
  var p = dthPending_(false);
  var counts = { "✅ sent": 0, "⚠️/🔁 already in Remote": 0, "⏳ waiting": 0, "⏸ paused": 0, "❌ not sent": 0 };
  var last = p.tab.getLastRow();
  if (p.col !== -1 && p.start && last >= p.start) {
    p.tab.getRange(p.start, p.col, last - p.start + 1, 1).getValues().forEach(function (v) {
      var s = dthText_(v[0]);
      if (s.indexOf("✅") === 0) counts["✅ sent"]++;
      else if (s.indexOf("⚠️") === 0 || s.indexOf("🔁") === 0) counts["⚠️/🔁 already in Remote"]++;
      else if (s.indexOf("⏳") === 0) counts["⏳ waiting"]++;
      else if (s.indexOf("⏸") === 0) counts["⏸ paused"]++;
      else if (s.indexOf("❌") === 0) counts["❌ not sent"]++;
    });
  }
  dthAlert_(Object.keys(counts).map(function (k) { return k + ": " + counts[k]; }).join("\n") +
    "\n\nTo send now: " + p.send.length + "\nSending from row: " + (p.start || "not set — run dthSetupTriggers"));
}

function dthPreview() {
  var p = dthPending_(false);
  var lines = [DTH.TAB + ": " + p.send.length + " to send, from row " + (p.start || "— (run dthSetupTriggers)")];
  for (var i = 0; i < Math.min(p.send.length, 5); i++) lines.push("   row " + p.send[i].rowIndex + " | " + p.send[i].data.full_name);
  dthAlert_(lines.join("\n"));
}

function dthOnOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu("🔀 Lead traffic")
      .addItem("Send new rows now", "dthSyncNow")
      .addItem("Sync status…", "dthStatus")
      .addSeparator()
      .addItem("👁 Preview what will be sent", "dthPreview")
      .addItem("🔌 Test connection", "dthTestConnection")
      .addItem("⚙️ Setup triggers", "dthSetupTriggers")
      .addItem("🗑 Remove triggers", "dthRemoveTriggers")
      .addToUi();
  } catch (e) {
    Logger.log("dthOnOpen: " + e);
  }
}
