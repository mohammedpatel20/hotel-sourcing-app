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
`dark` dark/night; `grading` heavy filters, colour grading or dull grey colour; `text` on-screen text, captions, offer/price text; `logo` logos, watermarks, creator handles, app buttons (a plain hotel logo at the very end is fine); `stacked` stacked/split frames, frame inside a frame; `static` photos, stills or slideshows; `faces` talking to camera, narration or voiceover; `landscape` landscape, cropped landscape or black bars; `lowquality` below 720p, blurry, soft upscale, screen recorded; `shaky` shaky handheld; `timelapse` time-lapse, fast-forward or 360; `amateur` amateur phone-grab look; `ad` product or person is the subject, not the hotel; `generic` could be any hotel, or not relevant; `party` parties/events as the subject; `fades` flashy or blurred transitions, or more than 5 cuts; `wronghotel` chain account posting another property.

A reel with several faults lists all of them (`text;logo`). Label every fault you see, since recall is scored per slug.

## Template mix (40 rows)
20 keep (spread across the 6 categories) and 20 rejects: text 4, logo 4, stacked 4, faces 4, dark 2, shaky 1, static 1.
