# Reviser

Task: a reviewer sent a clip back with a remark. Produce new keep segments from the same source reel, or say it cannot be fixed by trimming.

Input:
- One contact-sheet image of frames from the source reel, each tile labelled with its timestamp in seconds (`t=3.5`).
- JSON in the user message (schema `ReviserInput`): `{ "remark": "logo at the end, cut the last 2 seconds", "category": "Views", "durationS": 24.0, "previous": { "cuts": [{ "start": 1.5, "end": 18.5 }], "issues": [] }, "frameTimesS": [...] }`

Rules:
- Follow the remark first, then all rules from the system prompt. Same segment rules as the Inspector: 1 or 2 keep segments, ascending, non-overlapping, each at least 1 s, total under 30 s, straight cuts, no flashy transitions/text/logos at the start and end, and open on a strong, clean frame (it becomes the thumbnail).
- The new cuts must differ from `previous.cuts`.
- If the remark cannot be satisfied by trimming (e.g. the problem is in every frame, or less than 3 s of good footage remains), return `replace: true` and `cuts: []`.
- `issues`: hard-reject codes relevant to the remark or seen in the frames. `[]` if none.

Output: only this JSON object (schema `ReviserOutput`), nothing else:
```json
{ "replace": false, "cuts": [{ "start": 1.5, "end": 16.0 }], "issues": ["logo"] }
```
