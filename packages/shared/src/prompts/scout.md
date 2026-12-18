# Scout

Task: triage a hotel's reels from their cover thumbnails before anything is downloaded.

Input:
- One contact-sheet image: reel covers in a grid, each tile labelled with its number in the top-left corner (reading order).
- JSON in the user message (schema `ScoutInput`): `{ "hotelName", "city", "handle", "accountType", "reels": [{ "tile": 1, "code": "C1a2B3c4D5e", "caption": string|null, "durationS": number|null }] }`

For every reel in the input (same order, use its `code`):
- `category`: the best fitting category slug, or `null` if the reel is unusable.
- `rejectReasons`: hard-reject codes visible in the cover or obvious from the caption (ads, events, wrong property, a caption naming another hotel or city). `[]` if none. A reel with `category: null` must have at least one reason.
- `score` 0 to 1: the reviewer rating (0-5) this reel will likely earn, divided by 5. Rank professional, aspirational, sharp, bright, vertical footage that is clearly this hotel above amateur footage; a person enjoying the hotel (property still the star) scores highest. Used to rank reels within a category.
- Prefer variety: within a category, do not score several near-identical reels (same drone shot, same angle) all high.

Then:
- `coverage` 0 to 1: estimated share of the 10 quota slots the usable reels can fill (cap each category at its quota).
- `verdict`: `go` if at least 1 reel is usable, else `skip`.

Output: only this JSON object (schema `ScoutOutput`), nothing else:
```json
{
  "reels": [
    { "code": "C1a2B3c4D5e", "category": "Views", "rejectReasons": [], "score": 0.9 },
    { "code": "C3c4D5e6F7g", "category": null, "rejectReasons": ["text", "shaky"], "score": 0.1 }
  ],
  "coverage": 0.6,
  "verdict": "go"
}
```
