# Local scripts (manual workflow)

Everything we used to source the trial batch and the first 50 hotels by hand.
These run on your own computer. The cloud app in `docs/DEV_PLAN.md` will automate the same steps.

Confidential: never write the client's name in files, sheets or commits.

## Setup (once)

- **Chrome** logged into Instagram (and the sourcing portal).
- **ffmpeg + ffprobe** on PATH (`winget install ffmpeg` / `brew install ffmpeg`). Bash scripts run in Git Bash on Windows.
- **Python 3.10+**: `pip install -r scripts/requirements.txt`
- For Sheets/Drive scripts: a Google service account key, then
  `export GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json`

## The workflow, step by step

| Step | What | Script |
|---|---|---|
| 1 | Get hotel IDs + IG links from the portal list page | `browser/portal_extract_ig_links.js` |
| 2 | Verify each account (exists, posts, right hotel) | `browser/ig_profile_check.js` |
| 3 | No account? Search Instagram for it | `browser/ig_search_results.js` |
| 4 | Scan the Reels tab, number every reel | `browser/ig_reels_grid_label.js` |
| 5 | Optional: compare many covers side by side | `browser/ig_cover_grid.js` |
| 6 | Check frames inside a candidate reel | `browser/ig_reel_frames.js` |
| 7 | Download the reel in best quality | `browser/ig_download_best_mp4.js` |
| 8 | Look at a contact sheet to find text/logo/face seconds | `video/contact_sheet.sh` |
| 9 | Trim + export the final | `video/make_final.sh` (or `video/batch_from_csv.sh`) |
| 10 | Join short clips with straight cuts (only if asked) | `video/make_combo.sh` |
| 11 | Check finals meet the spec | `video/check_spec.sh` |
| 12 | Upload finals to Drive, get share links | `sheets/drive_upload.py` |
| 13 | Make a person's submission sheet with hotel rows | `sheets/build_submission_rows.py` + `sheets/sheet_setup.py` |
| 14 | Intern handbook PDF | `docs/make_handbook_pdf.py` |

Browser scripts: open the page in Chrome, press F12, Console tab, paste the file's contents, Enter.
Keep a human pace on Instagram (a few seconds between pages) so the account does not get blocked.

## Examples

```bash
# 9. trim seconds 0.5 to 16, export to spec
scripts/video/make_final.sh raw/DVFhtmsgOwA.mp4 finals/H049_Views_1.mp4 0.5 16

# 10. three short clips, straight cuts, in story order
scripts/video/make_combo.sh finals/H007_Unique_1.mp4 raw/a.mp4:0:4 raw/b.mp4:1.2:6 raw/c.mp4:0:5

# 11. check all finals
scripts/video/check_spec.sh finals/*.mp4

# 13. rows for hotels H071..H095, then create the sheet and share it
python scripts/sheets/build_submission_rows.py data/hotels_batch1.csv out/rows.csv --start H071 --count 25
python scripts/sheets/sheet_setup.py --title "Intern - Hotel Video Submissions" --rows out/rows.csv --share intern@email.com

# 12. upload finals, one Drive folder per hotel
python scripts/sheets/drive_upload.py finals/ <PARENT_FOLDER_ID> > out/drive_links.csv

# 14. handbook PDF (thumbs folder optional)
python scripts/docs/make_handbook_pdf.py thumbs/ "Hotel Sourcing Intern Handbook.pdf"
```

## Delivery spec (also in `data/rules.json`)

Vertical 9:16, at least 720x1280, under 30 s, under 10 MB, silent, H.264.
Name `{HotelID}_{Category}_{N}.mp4`. Straight cuts only, max 2 cuts per reel.

## Data

- `data/hotels_batch1.csv`: the 50 hotels in batch 1.
- `data/ig_check_batch1.csv`: account found, type, coverage and Go/Skip verdict per hotel.
- `data/rules.json`: category quota, hard rejects, file spec (single source of truth).
