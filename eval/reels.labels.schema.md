# Reel label format (`eval/reels.labels.csv`)

One row per reel. Codes and labels only. Never commit videos or covers.

| Column | Type | Meaning |
|---|---|---|
| reelCode | string | Instagram shortcode (the part after `/reel/` in the URL). Blank in the template. |
| hotelId | string | e.g. `H009`; must exist in `eval/hotels.ground-truth.json`. |
| igUrl | url | `https://www.instagram.com/reel/<reelCode>/` |
| expectedKeep | `true`/`false` | Would Mo approve this reel under the rules in `data/rules.json`? |
| expectedCategory | one of the 6 categories, or empty | Required when expectedKeep=true: Views & Vantage Points; Unique Hotel Features & Experiences; Rooms & Suites; Food & Beverage; Property Surroundings & Location; Hotel Amenities. Empty for rejects. |
| rejectReasons | slugs separated by `;` | Required when expectedKeep=false. Empty for keeps. |
| notes | string | Free text. Template rows carry `TODO_MO`; remove it once filled. |

## Reject slugs (hard-reject list)
`dark` dark/night; `grading` heavy colour grading; `text` on-screen text; `logo` logo intro/outro/end card; `stacked` stacked/split frames; `static` single static shot or slideshow; `faces` faces to camera; `swimwear`; `landscape` landscape or black bars; `lowquality` below 720p, blurry, screen recorded; `ad` brand ads/collabs; `generic` could be any hotel; `party` parties/events; `fades` fades/transitions; `wronghotel` chain account posting another property.

A reel with several faults lists all of them (`text;logo`). Label every fault you see, since recall is scored per slug.

## Template mix (40 rows)
20 keep (spread across the 6 categories) and 20 rejects: text 4, logo 4, stacked 4, faces 4, dark 2, swimwear 1, static 1.
