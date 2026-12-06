"""Upload finals to Google Drive (one folder per hotel) and set "anyone with the link can view".

Prints a CSV of file name -> Drive link that you can paste into the Drive Link column.

Setup: pip install google-api-python-client google-auth
       export GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json
       Share the parent Drive folder with the service account email (Editor).

Usage:
  python drive_upload.py finals/ <PARENT_FOLDER_ID> > drive_links.csv
Files must be named {HotelID}_{Category}_{N}.mp4 (folder per HotelID is created automatically).
"""
import csv
import os
import sys

from google.oauth2 import service_account
from googleapiclient.discovery import build
from googleapiclient.http import MediaFileUpload


def main():
    src, parent = sys.argv[1], sys.argv[2]
    creds = service_account.Credentials.from_service_account_file(
        os.environ["GOOGLE_APPLICATION_CREDENTIALS"], scopes=["https://www.googleapis.com/auth/drive"])
    drive = build("drive", "v3", credentials=creds)
    folders = {}

    def folder_for(hotel_id):
        if hotel_id not in folders:
            q = (f"name='{hotel_id}' and '{parent}' in parents and "
                 "mimeType='application/vnd.google-apps.folder' and trashed=false")
            found = drive.files().list(q=q, fields="files(id)").execute().get("files", [])
            folders[hotel_id] = found[0]["id"] if found else drive.files().create(
                body={"name": hotel_id, "mimeType": "application/vnd.google-apps.folder", "parents": [parent]},
                fields="id").execute()["id"]
        return folders[hotel_id]

    w = csv.writer(sys.stdout)
    w.writerow(["file", "drive_link"])
    for name in sorted(os.listdir(src)):
        if not name.lower().endswith(".mp4"):
            continue
        hotel_id = name.split("_")[0]
        f = drive.files().create(body={"name": name, "parents": [folder_for(hotel_id)]},
                                 media_body=MediaFileUpload(os.path.join(src, name), mimetype="video/mp4"),
                                 fields="id,webViewLink").execute()
        drive.permissions().create(fileId=f["id"], body={"type": "anyone", "role": "reader"}).execute()
        w.writerow([name, f["webViewLink"]])


if __name__ == "__main__":
    main()
