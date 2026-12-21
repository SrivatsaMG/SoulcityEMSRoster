const SHEET_HEADERS = [
  "ID",
  "Name",
  "Department",
  "Rank",
  "Rank order",
  "Assignment",
  "Unit ID",
  "Status",
  "Shift",
  "Certifications",
  "Joined date",
  "Discord ID",
  "Notes",
];

function getConfig() {
  const properties = PropertiesService.getScriptProperties();
  return {
    siteUrl: properties.getProperty("ROSTER_SITE_URL"),
    secret: properties.getProperty("SHEET_SYNC_SECRET"),
    tabName: properties.getProperty("ROSTER_TAB") || "Roster",
  };
}

function getRosterSheet() {
  const config = getConfig();
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(config.tabName);
  if (!sheet) throw new Error(`Sheet tab not found: ${config.tabName}`);
  if (sheet.getRange(1, 1, 1, SHEET_HEADERS.length).getValues()[0].join("") === "") {
    sheet.getRange(1, 1, 1, SHEET_HEADERS.length).setValues([SHEET_HEADERS]);
  }
  return sheet;
}

function memberToRow(member) {
  return [
    member.id || "",
    member.name || "",
    member.department || "",
    member.rank || "",
    member.rankOrder || "",
    member.assignment || "",
    member.unitId || "",
    member.status || "",
    member.shift || "",
    (member.certifications || []).join(", "),
    member.joinedAt || "",
    member.discordId || "",
    member.notes || "",
  ];
}

function rowToMember(row) {
  return {
    id: String(row[0] || "").trim(),
    name: String(row[1] || "").trim(),
    department: String(row[2] || "").trim(),
    rank: String(row[3] || "").trim(),
    rankOrder: Number(row[4] || 0),
    assignment: String(row[5] || "").trim(),
    unitId: String(row[6] || "").trim(),
    status: String(row[7] || "").trim(),
    shift: String(row[8] || "").trim(),
    certifications: String(row[9] || "").split(",").map((value) => value.trim()).filter(Boolean),
    joinedAt: String(row[10] || "").trim(),
    discordId: String(row[11] || "").trim(),
    notes: String(row[12] || "").trim(),
  };
}

function postToRoster(payload) {
  const config = getConfig();
  if (!config.siteUrl || !config.secret) throw new Error("Configure ROSTER_SITE_URL and SHEET_SYNC_SECRET.");
  const response = UrlFetchApp.fetch(`${config.siteUrl.replace(/\/$/, "")}/api/sheet-sync`, {
    method: "post",
    contentType: "application/json",
    headers: { "X-Sheet-Sync-Secret": config.secret },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  if (response.getResponseCode() >= 400) {
    throw new Error(response.getContentText());
  }
}

function onEdit(event) {
  const sheet = event.source.getActiveSheet();
  const config = getConfig();
  if (sheet.getName() !== config.tabName) return;
  if (event.range.getRow() === 1) return;

  const row = sheet.getRange(event.range.getRow(), 1, 1, SHEET_HEADERS.length).getValues()[0];
  const member = rowToMember(row);
  if (!member.id) return;
  if (!member.name) {
    postToRoster({ action: "delete", id: member.id });
  } else {
    postToRoster({ action: "upsert", member });
  }
}

function doPost(request) {
  const config = getConfig();
  const secret = request.headers["X-Sheet-Sync-Secret"] || request.headers["x-sheet-sync-secret"];
  if (!config.secret || secret !== config.secret) {
    return ContentService.createTextOutput("Unauthorized").setMimeType(ContentService.MimeType.TEXT);
  }

  const payload = JSON.parse(request.postData.contents);
  if (payload.action === "replace") {
    const sheet = getRosterSheet();
    sheet.getRange(1, 1, 1, SHEET_HEADERS.length).setValues([SHEET_HEADERS]);
    sheet.getRange(2, 1, Math.max(sheet.getLastRow() - 1, 1), SHEET_HEADERS.length).clearContent();
    if (payload.members.length) {
      sheet.getRange(2, 1, payload.members.length, SHEET_HEADERS.length).setValues(
        payload.members.map(memberToRow),
      );
    }
  } else if (payload.action === "upsert") {
    const member = payload.member;
    const values = getRosterSheet().getDataRange().getValues();
    let rowIndex = -1;
    for (let index = 1; index < values.length; index += 1) {
      if (String(values[index][0] || "").trim() === String(member.id || "").trim()) {
        rowIndex = index + 1;
        break;
      }
    }
    const sheet = getRosterSheet();
    if (rowIndex > 0) {
      sheet.getRange(rowIndex, 1, 1, SHEET_HEADERS.length).setValues([memberToRow(member)]);
    } else {
      sheet.appendRow(memberToRow(member));
    }
  } else if (payload.action === "delete") {
    const sheet = getRosterSheet();
    const values = sheet.getDataRange().getValues();
    for (let index = values.length - 1; index >= 1; index -= 1) {
      if (String(values[index][0] || "").trim() === String(payload.id || "").trim()) {
        sheet.deleteRow(index + 1);
      }
    }
  }
  return ContentService.createTextOutput(JSON.stringify({ ok: true })).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function doGet(request) {
  const config = getConfig();
  const secret = request.parameter.secret;
  if (!config.secret || secret !== config.secret) {
    return ContentService.createTextOutput(JSON.stringify({ error: "Unauthorized" }))
      .setMimeType(ContentService.MimeType.JSON);
  }

  const sheet = getRosterSheet();
  const values = sheet.getDataRange().getValues();
  const members = values.slice(1).filter((row) => row.some((value) => String(value).trim())).map((row) => ({
    id: String(row[0] || "").trim(),
    name: String(row[1] || "").trim(),
    department: String(row[2] || "").trim(),
    rank: String(row[3] || "").trim(),
    rankOrder: Number(row[4] || 0),
    assignment: String(row[5] || "").trim(),
    unitId: String(row[6] || "").trim(),
    status: String(row[7] || "").trim(),
    shift: String(row[8] || "").trim(),
    certifications: String(row[9] || "").split(",").map((value) => value.trim()).filter(Boolean),
    joinedAt: String(row[10] || "").trim(),
    discordId: String(row[11] || "").trim(),
    notes: String(row[12] || "").trim(),
  }));

  return ContentService.createTextOutput(JSON.stringify({ members })).setMimeType(
    ContentService.MimeType.JSON,
  );
}
