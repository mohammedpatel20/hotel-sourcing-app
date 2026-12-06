"""Create and format a Submissions + Summary (+ optional IG Check) Google Sheet for one person.

Same layout we use by hand: dropdowns for Video No., Category, Review (Pending / Approved /
Needs editing / Rejected) and Rating 1-5, a checkbox for Uploaded to Portal, colour coding,
frozen header, filter, and a Summary tab with counts, approval rate and average rating.

Setup (once):
  pip install google-api-python-client google-auth
  Create a Google Cloud service account, enable the Sheets + Drive APIs, download its key JSON.
  export GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json

Usage:
  python sheet_setup.py --title "Rushaan - Hotel Video Submissions" --share you@gmail.com \
      [--rows out/submission_rows.csv] [--ig data/ig_check_batch1.csv]

Without credentials, add --dry-run to just print the batchUpdate requests as JSON.
"""
import argparse
import csv
import json
import os

CATS = ["Views & Vantage Points", "Unique Hotel Features & Experiences", "Rooms & Suites",
        "Food & Beverage", "Property Surroundings & Location", "Hotel Amenities", "NOT FOUND"]
REVIEW = [("Pending", "EEEEEE", "555555"), ("Approved", "D9EAD3", "1E7E34"),
          ("Needs editing", "FCE8B2", "9C6500"), ("Rejected", "F4CCCC", "C0392B")]
WIDTHS = [95, 75, 220, 75, 230, 250, 250, 220, 125, 90, 105, 280]
ROWS = 1000


def c(h):
    return {"red": int(h[0:2], 16) / 255, "green": int(h[2:4], 16) / 255, "blue": int(h[4:6], 16) / 255}


def gr(sid, r0, r1, c0, c1):
    return {"sheetId": sid, "startRowIndex": r0, "endRowIndex": r1, "startColumnIndex": c0, "endColumnIndex": c1}


def lst(vals):
    return {"condition": {"type": "ONE_OF_LIST", "values": [{"userEnteredValue": v} for v in vals]},
            "strict": True, "showCustomUi": True}


def submission_requests(sid=0):
    R = [
        {"updateSheetProperties": {"properties": {"sheetId": sid, "title": "Submissions",
                                                  "gridProperties": {"frozenRowCount": 1}},
                                   "fields": "title,gridProperties.frozenRowCount"}},
        {"repeatCell": {"range": gr(sid, 0, 1, 0, 12), "cell": {"userEnteredFormat": {
            "backgroundColor": c("1E1E1E"), "horizontalAlignment": "CENTER", "verticalAlignment": "MIDDLE",
            "wrapStrategy": "WRAP", "textFormat": {"bold": True, "foregroundColor": c("FFFFFF")}}},
            "fields": "userEnteredFormat"}},
    ]
    for col in (8, 9, 11):  # reviewer columns in red
        R.append({"repeatCell": {"range": gr(sid, 0, 1, col, col + 1),
                                 "cell": {"userEnteredFormat": {"backgroundColor": c("C0392B")}},
                                 "fields": "userEnteredFormat.backgroundColor"}})
    R += [
        {"repeatCell": {"range": gr(sid, 1, ROWS, 0, 1), "cell": {"userEnteredFormat": {
            "numberFormat": {"type": "DATE", "pattern": "dd mmm yyyy"}}}, "fields": "userEnteredFormat.numberFormat"}},
        {"setDataValidation": {"range": gr(sid, 1, ROWS, 3, 4), "rule": lst([str(i) for i in range(1, 11)])}},
        {"setDataValidation": {"range": gr(sid, 1, ROWS, 4, 5), "rule": lst(CATS)}},
        {"setDataValidation": {"range": gr(sid, 1, ROWS, 8, 9), "rule": lst([r[0] for r in REVIEW])}},
        {"setDataValidation": {"range": gr(sid, 1, ROWS, 9, 10), "rule": lst([str(i) for i in range(1, 6)])}},
        {"setDataValidation": {"range": gr(sid, 1, ROWS, 10, 11), "rule": {"condition": {"type": "BOOLEAN"}}}},
        {"setBasicFilter": {"filter": {"range": gr(sid, 0, ROWS, 0, 12)}}},
    ]
    for txt, bg, fg in REVIEW:
        R.append({"addConditionalFormatRule": {"rule": {"ranges": [gr(sid, 1, ROWS, 8, 9)], "booleanRule": {
            "condition": {"type": "TEXT_EQ", "values": [{"userEnteredValue": txt}]},
            "format": {"backgroundColor": c(bg), "textFormat": {"bold": True, "foregroundColor": c(fg)}}}}}})
    for formula, bg, fg in [('=AND(J2<>"",J2<=2)', "F4CCCC", "C0392B"), ('=AND(J2<>"",J2=3)', "D9EAD3", "1E7E34"),
                            ('=AND(J2<>"",J2>=4)', "1E7E34", "FFFFFF")]:
        R.append({"addConditionalFormatRule": {"rule": {"ranges": [gr(sid, 1, ROWS, 9, 10)], "booleanRule": {
            "condition": {"type": "CUSTOM_FORMULA", "values": [{"userEnteredValue": formula}]},
            "format": {"backgroundColor": c(bg), "textFormat": {"bold": True, "foregroundColor": c(fg)}}}}}})
    for i, w in enumerate(WIDTHS):
        R.append({"updateDimensionProperties": {"range": {"sheetId": sid, "dimension": "COLUMNS",
                                                          "startIndex": i, "endIndex": i + 1},
                                                "properties": {"pixelSize": w}, "fields": "pixelSize"}})
    notes = {8: "Reviewer: Pending, Approved, Needs editing or Rejected.",
             9: "Reviewer rating. 1-2 Rejected, 3 Approved, 4-5 Best.",
             10: "Tick after uploading an Approved video to the portal.",
             11: "Reviewer feedback. Read before fixing or replacing."}
    for col, n in notes.items():
        R.append({"updateCells": {"rows": [{"values": [{"note": n}]}], "fields": "note",
                                  "start": {"sheetId": sid, "rowIndex": 0, "columnIndex": col}}})
    return R


SUMMARY = [
    ["Review summary", ""], ["Counts every filled row in Submissions.", ""], ["Status", "Videos"],
    ["Pending", '=COUNTIF(Submissions!I2:I,A4)'], ["Approved", '=COUNTIF(Submissions!I2:I,A5)'],
    ["Needs editing", '=COUNTIF(Submissions!I2:I,A6)'], ["Rejected", '=COUNTIF(Submissions!I2:I,A7)'],
    ["Total videos sent", "=SUM(B4:B7)"], ["Approval rate (of reviewed)", "=IF(SUM(B5:B7)=0,0,B5/SUM(B5:B7))"],
    ["Uploaded to portal", "=COUNTIF(Submissions!K2:K,TRUE)"],
    ["Hotels started (at least 1 video sent)", '=COUNTUNIQUEIFS(Submissions!B2:B,Submissions!G2:G,"<>")'],
    ["Average rating (1-5)", "=IFERROR(ROUND(AVERAGE(Submissions!J2:J),1),0)"],
    ["Best videos (rated 4-5)", '=COUNTIF(Submissions!J2:J,">=4")'],
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--title", required=True)
    ap.add_argument("--share", help="email to give edit access")
    ap.add_argument("--rows", help="CSV from build_submission_rows.py")
    ap.add_argument("--ig", help="IG check CSV to add as a tab")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    reqs = submission_requests(0) + [{"addSheet": {"properties": {"sheetId": 1, "title": "Summary"}}}]
    if a.dry_run:
        print(json.dumps(reqs, indent=1))
        return

    from google.oauth2 import service_account
    from googleapiclient.discovery import build
    creds = service_account.Credentials.from_service_account_file(
        os.environ["GOOGLE_APPLICATION_CREDENTIALS"],
        scopes=["https://www.googleapis.com/auth/spreadsheets", "https://www.googleapis.com/auth/drive"])
    sheets = build("sheets", "v4", credentials=creds)
    drive = build("drive", "v3", credentials=creds)

    ss = sheets.spreadsheets().create(body={"properties": {"title": a.title, "locale": "en_GB",
                                                           "timeZone": "Asia/Kolkata"}}).execute()
    sid = ss["spreadsheetId"]
    sheets.spreadsheets().batchUpdate(spreadsheetId=sid, body={"requests": reqs}).execute()

    header = ["Date", "Hotel ID", "Hotel Name", "Video No.", "Category", "Instagram Link", "Drive Link",
              "Intern Note", "Review", "Rating (1-5)", "Uploaded to Portal", "Remark / Feedback"]
    values = [header]
    if a.rows:
        rows = list(csv.reader(open(a.rows, encoding="utf-8")))[1:]
        values += [[*r[:10], r[10] == "TRUE", r[11]] for r in rows]
    vr = lambda rng, v: sheets.spreadsheets().values().update(
        spreadsheetId=sid, range=rng, valueInputOption="USER_ENTERED", body={"values": v}).execute()
    vr("Submissions!A1", values)
    vr("Summary!A1", SUMMARY)

    if a.ig:
        sheets.spreadsheets().batchUpdate(spreadsheetId=sid, body={"requests": [
            {"addSheet": {"properties": {"sheetId": 2, "title": "IG Check", "index": 0,
                                         "gridProperties": {"frozenRowCount": 1}}}}]}).execute()
        vr("'IG Check'!A1", list(csv.reader(open(a.ig, encoding="utf-8"))))

    if a.share:
        drive.permissions().create(fileId=sid, body={"type": "user", "role": "writer",
                                                     "emailAddress": a.share}).execute()
    print(f"https://docs.google.com/spreadsheets/d/{sid}/edit")


if __name__ == "__main__":
    main()
