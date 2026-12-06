"""Turn a hotel list into submission rows: 10 rows per hotel, one per category slot.

Usage:
  python build_submission_rows.py data/hotels_batch1.csv out/submission_rows.csv [--start H071] [--count 25]

Input CSV columns: hotel_id,hotel_name,city,country
Output CSV columns match the Submissions tab:
  Date, Hotel ID, Hotel Name, Video No., Category, Instagram Link, Drive Link,
  Intern Note, Review, Rating (1-5), Uploaded to Portal, Remark / Feedback
Paste the output into the sheet (File > Import > Append) or use sheet_setup.py --rows.
"""
import argparse
import csv
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
RULES = json.load(open(os.path.join(HERE, "..", "..", "data", "rules.json")))
HEADER = ["Date", "Hotel ID", "Hotel Name", "Video No.", "Category", "Instagram Link", "Drive Link",
          "Intern Note", "Review", "Rating (1-5)", "Uploaded to Portal", "Remark / Feedback"]


def slots():
    out = []
    for cat, n in RULES["quota"]:
        out += [cat] * n
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("hotels_csv")
    ap.add_argument("out_csv")
    ap.add_argument("--start", help="first hotel_id to include, e.g. H071")
    ap.add_argument("--count", type=int, help="number of hotels")
    a = ap.parse_args()

    hotels = list(csv.DictReader(open(a.hotels_csv, encoding="utf-8")))
    if a.start:
        idx = next(i for i, h in enumerate(hotels) if h["hotel_id"] == a.start)
        hotels = hotels[idx:]
    if a.count:
        hotels = hotels[: a.count]

    os.makedirs(os.path.dirname(a.out_csv) or ".", exist_ok=True)
    with open(a.out_csv, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(HEADER)
        for h in hotels:
            for n, cat in enumerate(slots(), 1):
                w.writerow(["", h["hotel_id"], h["hotel_name"], n, cat, "", "", "", "", "", "FALSE", ""])
    print(f"{len(hotels)} hotels -> {len(hotels) * len(slots())} rows -> {a.out_csv}")


if __name__ == "__main__":
    main()
