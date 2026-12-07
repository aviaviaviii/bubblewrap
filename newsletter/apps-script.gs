// bubblewrap newsletter signups, written to this Google Sheet.
//
// The site is static, so this Apps Script is the only backend: the footer form
// POSTs { email, website, page } here and each new email becomes a row.
// Chosen over Substack (no public endpoint, so readers had to confirm on Substack's
// page), Formspark (a third party holding the list) and Supabase (a database for
// one column). The list is a sheet you own and can export as CSV.
//
// Bound to the spreadsheet (SpreadsheetApp.getActiveSpreadsheet()), so it does
// not hardcode a spreadsheet ID. The signups tab, headers, timestamp, page
// field and duplicate check are unchanged.
//
// doPost replies with JSON: {ok: true} only after a new row has been flushed,
// or when the email is already on the sheet, or when the honeypot is filled
// (bots get a success and no row). Otherwise {ok: false, error: "<short code>"}.
// The reply never includes the email address.
//
// Setup: see "Newsletter" in the README. Paste this whole file into the sheet's
// Extensions > Apps Script. To update a live deploy, use Deploy > Manage
// deployments, edit the existing web app, Version: New version, and keep
// Execute as: Me and Who has access: Anyone, so the URL stays the same.

const SHEET_NAME = "signups";
const HEADERS = ["signed up", "email", "page"];
// Same shape check the browser's type="email" uses, roughly; real validity is the inbox's call.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function doPost(e) {
  const p = (e && e.parameter) || {};
  // Honeypot: people never see the "website" field, so anything in it is a bot.
  if (p.website) return json({ ok: true });

  const email = String(p.email || "").trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) return json({ ok: false, error: "invalid_email" });

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000); // two signups at once shouldn't both pass the duplicate check
  } catch (err) {
    return json({ ok: false, error: "write_failed" });
  }
  try {
    const sheet = getSheet();
    const last = sheet.getLastRow();
    const existing = last > 1 ? sheet.getRange(2, 2, last - 1, 1).getValues().flat() : [];
    if (existing.indexOf(email) === -1) {
      sheet.appendRow([new Date(), email, String(p.page || "").slice(0, 200)]);
      SpreadsheetApp.flush();
    }
    return json({ ok: true });
  } catch (err) {
    return json({ ok: false, error: "write_failed" });
  } finally {
    lock.releaseLock();
  }
}

// Opening the web app URL in a browser shows this, so you can tell the deploy worked.
function doGet() {
  return ContentService.createTextOutput("bubblewrap signups are open").setMimeType(ContentService.MimeType.TEXT);
}

function getSheet() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = book.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = book.insertSheet(SHEET_NAME);
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function json(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
