/**
 * @OnlyCurrentDoc
 * Hedgewise live sync. It can only see this one spreadsheet. Every minute it reads the "AS6 - 2025" tab,
 * builds the same records as the Dec 16 import (buildPayload, pasted above this block)
 * and sends them to Hedgewise when something changed.
 * It only READS the sheet: it never writes to, formats or deletes anything in it.
 * Run install() once to switch it on, uninstall() to switch it off.
 * Hedgewise decides when changes start applying. Until Claude switches that on, every push is a test:
 * Hedgewise logs what would change and changes nothing.
 */
var SUPABASE_URL = "https://ueueajalybkbjbjubieo.supabase.co";
var SUPABASE_ANON_KEY = "PASTE_ANON_KEY";
var SYNC_SECRET = "PASTE_SECRET";
var TAB = "AS6 - 2025";
var APPLY = true;                // Hedgewise still treats pushes as tests until its own switch is on
var EVERY_MINUTES = 1;          // 1, 5, 10, 15 or 30. Each run takes a couple of seconds of the daily trigger allowance.
var COLS = 48;                  // columns A to AV, the ones the import reads
var TIME_COLS = [16, 29];       // P and AC: game times (1-based)
var DATE_COLS = [15, 28, 39];   // O, AB, AM: play date, second-leg date, payment date

function tab_() {
  var sheets = SpreadsheetApp.getActiveSpreadsheet().getSheets();
  for (var i = 0; i < sheets.length; i++) if (sheets[i].getName().trim() === TAB) return sheets[i];   // the real tab name is padded with spaces
  throw new Error('Hedgewise sync: no tab named "' + TAB + '".');
}

/** "10:10 PM", "22:10" or "22:10:00" as shown in the sheet → "22:10". Anything else is passed through. */
function time_(shown) {
  var m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(?:([AaPp])\.?[Mm]\.?)?$/.exec(String(shown).trim());
  if (!m) return String(shown);
  var h = parseInt(m[1], 10);
  if (m[3]) h = (h % 12) + (m[3].toLowerCase() === "p" ? 12 : 0);
  return ("0" + h).slice(-2) + ":" + m[2];
}

/** The tab as buildPayload expects it: row 1 first, dates "yyyy-MM-dd", times "HH:mm", everything else as is. */
function readGrid_() {
  var sh = tab_(), tz = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
  var last = sh.getLastRow(), names = sh.getRange(1, 2, last, 1).getValues(), first = 0, i, c;
  for (i = 0; i < last; i++) if (String(names[i][0]).trim().replace(/\s+/g, " ").toLowerCase() === "kayti kull") { first = i + 1; break; }
  if (!first) throw new Error("Hedgewise sync: could not find the first client (Kayti Kull) in column B. Nothing was sent.");
  var n = last - first + 1, width = Math.min(COLS, sh.getLastColumn());
  var rows = sh.getRange(first, 1, n, width).getValues(), shown = {};
  TIME_COLS.forEach(function (col) { if (col <= width) shown[col] = sh.getRange(first, col, n, 1).getDisplayValues(); });
  for (i = 0; i < n; i++) {
    for (c = 0; c < width; c++) {
      var v = rows[i][c];
      if (v instanceof Date) {
        if (shown[c + 1]) {                                          // a game time: trust what the sheet shows
          var t = time_(shown[c + 1][i][0]);
          rows[i][c] = /^\d{2}:\d{2}$/.test(t) ? t : Utilities.formatDate(v, tz, "HH:mm");
        } else {                                                     // a time with no date is stored on Dec 30, 1899
          rows[i][c] = Utilities.formatDate(v, tz, v.getFullYear() < 1905 ? "HH:mm" : "yyyy-MM-dd");
        }
      } else if (typeof v === "string" && shown[c + 1]) {
        rows[i][c] = time_(v);                                       // a time typed as text ("7:15 PM")
      } else if (typeof v === "string" && DATE_COLS.indexOf(c + 1) !== -1) {
        var d = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(v.trim());   // a date typed as text, month first
        if (d) rows[i][c] = (d[3].length === 2 ? "20" + d[3] : d[3]) + "-" + ("0" + d[1]).slice(-2) + "-" + ("0" + d[2]).slice(-2);
      }
    }
  }
  var grid = [];
  for (i = 1; i < first; i++) grid.push([]);       // rows above the first client are not needed; keep the row numbers right
  return grid.concat(rows);
}

/** One pass: read, build, and send only when the sheet changed (or once an hour, so Hedgewise knows the link is alive). */
function syncNow() {
  if (SUPABASE_ANON_KEY.indexOf("PASTE_") === 0 || SYNC_SECRET.indexOf("PASTE_") === 0) throw new Error("Hedgewise sync: paste the key and the secret at the top of the script first.");
  var began = Date.now(), p0 = PropertiesService.getScriptProperties();
  var dayKey = "HW_MS_" + Utilities.formatDate(new Date(), "Etc/UTC", "yyyyMMdd"), used = Number(p0.getProperty(dayKey) || 0);
  if (used > 60 * 60 * 1000 && new Date().getMinutes() % 5 !== 0) return "skipped: saving today's Google run-time allowance";
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return "skipped: the previous run is still going";
  try {
    var tz = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
    var payload = buildPayload(readGrid_(), Utilities.formatDate(new Date(), tz, "yyyy-MM-dd"));
    var body = JSON.stringify(payload);
    var hash = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, body, Utilities.Charset.UTF_8)
      .map(function (b) { return ("0" + (b & 255).toString(16)).slice(-2); }).join("") + (APPLY ? ":apply" : ":dry");
    var props = PropertiesService.getScriptProperties(), now = Date.now();
    if (props.getProperty("HW_HASH") === hash && now - Number(props.getProperty("HW_PUSHED") || 0) < 60 * 60 * 1000) return "no change";
    var res = UrlFetchApp.fetch(SUPABASE_URL + "/rest/v1/rpc/sheet_sync", {
      method: "post", contentType: "application/json", muteHttpExceptions: true,
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + SUPABASE_ANON_KEY },
      payload: JSON.stringify({ p_secret: SYNC_SECRET, p_payload: payload, p_apply: APPLY })
    });
    var code = res.getResponseCode(), text = res.getContentText().slice(0, 500);
    Logger.log("Hedgewise sync: HTTP " + code + " · " + payload.plays.length + " plays, " + payload.payments.length + " payments · " + text);
    if (code >= 200 && code < 300) { props.setProperty("HW_HASH", hash); props.setProperty("HW_PUSHED", String(now)); }
    return "HTTP " + code + " · " + text;
  } finally {
    lock.releaseLock();
    p0.setProperty(dayKey, String(used + (Date.now() - began)));
  }
}

/** Switch the sync on: one run now, then every EVERY_MINUTES. Safe to run again; it replaces its own trigger. */
function install() {
  uninstall();
  ScriptApp.newTrigger("syncNow").timeBased().everyMinutes(EVERY_MINUTES).create();
  PropertiesService.getScriptProperties().deleteProperty("HW_HASH");
  Logger.log(syncNow());
}

/** Switch the sync off. Nothing in the sheet or in Hedgewise is removed. */
function uninstall() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === "syncNow") ScriptApp.deleteTrigger(t); });
}
