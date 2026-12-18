# Hotel Sourcing extension: install, setup, update

The extension is the web app's media engine: it talks to Instagram in your own logged-in Chrome, saves reels and clips into a local folder you choose, and cuts/encodes clips with WebCodecs. It is loaded **unpacked** (developer mode).

Extension ID (fixed by the manifest `key`): **`fohmobnmgijkpiplkbppnbhgdpdncook`** (also in `apps/extension/EXTENSION_ID`; the web app reads it from `VITE_EXTENSION_ID`).

## Install (Chrome 116+, Mac or Windows)
1. Get the extension folder: unzip the release zip, or build it: `pnpm --filter @hsa/extension build --dev` (local web app on localhost:3200/3201) -> `apps/extension/dist/`.
2. Chrome -> `chrome://extensions` -> turn on **Developer mode** (top right).
3. **Load unpacked** -> select the folder that contains `manifest.json` (`dist/`).
4. Check the card shows ID `fohmobnmgijkpiplkbppnbhgdpdncook`. If the ID differs, the build lost its `key`; rebuild from the repo.
5. Pin it if you like; clicking the icon opens its settings in Chrome's **side panel** (right side). The web app's "Open extension panel" buttons open the same panel (or a settings tab if Chrome refuses).

## Set up
1. **Pick a folder**: panel (toolbar icon, or "Choose folder" in the web app) -> **Choose folder** -> pick or create e.g. `Documents/HotelSourcing`. When Chrome asks, choose **Allow on every visit**.
   Layout: `clips/{hotelId}/{clipId}_v{n}.mp4` (a copy of every finished clip) and `export/{HotelID} - {HotelName}/` (final files + `submission.csv`).
   Downloads and cutting happen in the extension's own storage on the same computer (Chrome profile; needs no permission), so a disconnected folder stops only the export. Clips made meanwhile are copied in after **Reconnect folder**. Removing the extension deletes that own storage, not your folder.
2. **Log into Instagram**: in the panel press **Open Instagram to log in** (opens/brings up the extension's pinned Instagram tab), log in with your own account, and the panel turns to **✓ Logged in** within a few seconds. **Check login** re-checks any time. The extension opens one pinned background Instagram tab when the web app needs it; leave it open. It works at human pace (3–6 s between page actions). If Instagram shows a checkpoint/captcha, solve it in that tab; the web app pauses Instagram jobs for 3 h on a challenge or rate limit.
3. **Client Portal (optional)**: in settings enter the portal's URL (https) and **Save**; Chrome asks to allow that one site. To import: open the portal's hotel list in a tab, then use "Import from Client Portal" in the web app.
4. Open the web app; Settings should show the extension as connected, folder ready, Instagram logged in.

## Update
Unpacked extensions don't auto-update. When the web app shows "extension update available": download/unzip the new release over the old folder (same path), then `chrome://extensions` -> the extension's **reload** button. The ID stays the same; your folder choice and portal setting are kept.

## Build options (OPS)
- `EXT_PAGES_ORIGIN=https://<owner>.github.io pnpm --filter @hsa/extension build` adds the deployed web app origin to `externally_connectable` **and** to the in-code `sender.origin` allow-list (exact match). Release builds trust ONLY these origins (review M2); `http://localhost:3200`/`:3201` are trusted only with `--dev` or `EXT_DEV_ORIGINS=1`. A build with no origin at all warns and no page can connect.
- `EXT_EXTRA_ORIGINS=https://a.example,https://b.example` adds more exact origins (custom domain).
- `node build.mjs --dev` -> debug log level + inline source maps + localhost:3200/3201 origins.
- The signing key lives in `apps/extension/.keys/` (gitignored, never commit). Only the public key (`apps/extension/manifest.key.pub`) is committed; it alone fixes the ID for unpacked loads. Keep the private key safe in case the extension is ever packed (.crx) or published.

## Permissions and why
| Permission | Why |
|---|---|
| `scripting` | Run the Instagram/portal read functions inside the Instagram tab and the open Client Portal tab (same-origin JSON requests with your session; DOM fallback). |
| `offscreen` | Offscreen document that runs WebCodecs decode/encode (mediabunny) and holds the folder handle; service workers can't do either. |
| `sidePanel` | Show the settings in Chrome's side panel instead of a separate page. |
| `storage` | Remember the Instagram tab id and login state for the session (`storage.session`) and the Client Portal origin (`storage.local`). |
| host `https://www.instagram.com/*` | Inject into the Instagram tab and read its URL/state. |
| host `https://*.cdninstagram.com/*`, `https://*.fbcdn.net/*` | Download reel mp4s and cover images from Instagram's CDN straight into your folder (no CORS proxy). |
| optional host `https://*/*` | Never granted at install. Only the single Client Portal origin you enter in settings is requested, at that moment, with Chrome's prompt. |
| `externally_connectable` | Only the web app origins listed above can send messages; every message is also checked against an exact origin allow-list and validated with the shared zod contract (`packages/ig-bridge`). |

Not requested: `tabs`, `cookies`, `downloads`, `webRequest`, `<all_urls>`. No remote code: everything is bundled; CSP `script-src 'self' 'wasm-unsafe-eval'`. Your Instagram session never leaves the browser; raw reels never leave the extension's storage (only JSON and small JPEGs cross to the web app; clips cross only as chunks for QC playback).

## Troubleshooting
- Web app says "extension not reachable": check the ID, that the extension is enabled, and that the web app's origin was included at build time.
- "Chrome disconnected your folder": press **Reconnect folder** (work continues meanwhile).
- Instagram errors: look at the pinned Instagram tab (logged out? checkpoint?). Logs: `chrome://extensions` -> the extension -> "service worker" (Inspect) and the offscreen document.
