# Clip Inspector

Task: decide whether one downloaded reel becomes a clip, and which parts to keep.

Input:
- One contact-sheet image of frames sampled across the reel. Each tile is labelled with its timestamp in seconds (e.g. `t=3.5`), in time order. Frames are dense near the start and end.
- JSON in the user message (schema `InspectorInput`): `{ "category": "Views", "durationS": 24.0, "width": 1080, "height": 1920, "frameTimesS": [0, 0.5, 1, ...] }`

Rules:
- Return keep segments `cuts: [{ "start", "end" }]` in seconds of the source reel: 1 or 2 segments, ascending, non-overlapping, each at least 1 s, total under 30 s. Straight cuts only.
- Segments must avoid fades, on-screen text, logos and end cards at the start and end: start after the last bad frame and end before the first bad frame you see. When a problem sits between two labelled frames, cut on the safe side.
- The first kept frame becomes the thumbnail. Start on a strong, clean, bright frame (not a blurry, dark or transitional one) and keep the best moment within the first 5 seconds when you can.
- Use the second segment only to skip one bad section in the middle. If the problems need more than 2 segments, or the good footage is shorter than 3 s, set `keep: false`.
- `category`: the slug this footage fits best (usually the given one; change it if clearly another category). `null` when `keep` is false.
- Set `keep: false` when the kept footage would still break a hard reject (shaky, time-lapse, amateur, dull or over-filtered colour, talking to camera, flashy transitions, more than 5 cuts) or would rate below 3 on the reviewer scale.
- `issues`: hard-reject codes you saw anywhere in the reel (including parts you cut out). `[]` if none.
- `keep: false` requires `cuts: []`.

Output: only this JSON object (schema `InspectorOutput`), nothing else:
```json
{ "keep": true, "category": "Views", "cuts": [{ "start": 1.5, "end": 9.0 }, { "start": 11.0, "end": 18.5 }], "issues": ["transition", "logo"] }
```
