// Service worker: the bridge endpoint for the web app. Checks sender.origin, validates every request
// with the @hsa/ig-bridge contract, routes IG kinds to the IG controller and media/file kinds to the
// offscreen document, and maps every failure to a BridgeErrorCode.
import { BridgeRequest, PROTOCOL_VERSION, type BridgeError } from "@hsa/ig-bridge";
import { BUILD_ID, EXT_VERSION, PORTAL_ORIGIN_KEY, isAllowedOrigin } from "./config";
import { BridgeFailure, fail, toBridgeError } from "./errors";
import { cachedLoggedIn, igListReels, igLoginStatus, igProfile, igSearch, igShowTab, probeLoggedIn, resolveVideo } from "./ig/controller";
import { pagePortalCards } from "./ig/page";
import { findInstagram, hasWebAccess } from "./web/find";
import { parsePortalCards } from "./ig/parse";
import { OFFSCREEN_TARGET, SW_TARGET, type InternalResponse, type OffscreenMessage, type OffscreenOp, type OffscreenOps } from "./lib/internal";
import { createLogger, since } from "./log";
import { collectActivity, type StoredActivity } from "./lib/activity";

const log = createLogger("ext-sw");
const activityFeed = collectActivity();

// ---------- offscreen ----------
let creating: Promise<void> | null = null;
async function ensureOffscreen(): Promise<void> {
  if (await chrome.offscreen.hasDocument()) return;
  creating ??= chrome.offscreen
    .createDocument({
      url: "offscreen.html",
      reasons: [chrome.offscreen.Reason.BLOBS, chrome.offscreen.Reason.WORKERS],
      justification: "Decode/encode reels with WebCodecs and read/write clips in the user's chosen folder.",
    })
    .catch((e: unknown) => { if (!/single offscreen/i.test(String((e as Error).message))) throw e; })
    .finally(() => { creating = null; });
  await creating;
}

async function offscreen<O extends OffscreenOp>(op: O, payload: OffscreenOps[O]["req"]): Promise<OffscreenOps[O]["res"]> {
  await ensureOffscreen();
  const msg: OffscreenMessage<O> = { target: OFFSCREEN_TARGET, op, payload };
  const resp = (await chrome.runtime.sendMessage(msg)) as InternalResponse<OffscreenOps[O]["res"]> | undefined;
  if (!resp) throw fail("INTERNAL", `offscreen did not answer ${op}`);
  if (!resp.ok) throw new BridgeFailure(resp.error.code, resp.error.message, { retryable: resp.error.retryable, ...(resp.error.retryAfterS !== undefined ? { retryAfterS: resp.error.retryAfterS } : {}) });
  return resp.result;
}

// ---------- keep the worker alive while requests run (long encodes/downloads) ----------
let inflight = 0;
let keepAlive: ReturnType<typeof setInterval> | null = null;
function track<T>(p: Promise<T>): Promise<T> {
  inflight++;
  keepAlive ??= setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);
  return p.finally(() => {
    if (--inflight === 0 && keepAlive) { clearInterval(keepAlive); keepAlive = null; }
  });
}

// ---------- self-update ----------
const RELOADED_FOR = "reloadedFor";
/** Files on disk are newer than the running code (unpacked extension rebuilt/replaced): reload once when idle. */
async function reloadIfRebuilt(): Promise<void> {
  if (inflight > 1) return; // 1 = the hello that asked
  try {
    const { id } = (await (await fetch(chrome.runtime.getURL("build.json"), { cache: "no-store" })).json()) as { id: string };
    if (!id || id === BUILD_ID || (await chrome.storage.local.get(RELOADED_FOR))[RELOADED_FOR] === id) return;
    await chrome.storage.local.set({ [RELOADED_FOR]: id });
    log.info({ from: BUILD_ID, to: id }, "new build on disk, reloading the extension");
    setTimeout(() => chrome.runtime.reload(), 500); // let the answer go out
  } catch { /* build in progress */ }
}

// ---------- portal ----------
async function portalImport() {
  const origin = (await chrome.storage.local.get(PORTAL_ORIGIN_KEY))[PORTAL_ORIGIN_KEY];
  if (typeof origin !== "string" || !origin) throw fail("PORTAL_NO_TAB", "set the Client Portal URL in extension settings first");
  if (!(await chrome.permissions.contains({ origins: [`${origin}/*`] }))) throw fail("PORTAL_NO_TAB", "Client Portal access not granted; re-save it in extension settings");
  const tabs = await chrome.tabs.query({ url: `${origin}/*` });
  const tab = tabs.find((t) => t.active) ?? tabs[0];
  if (tab?.id === undefined) throw fail("PORTAL_NO_TAB", "open the Client Portal hotel list in a tab first");
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pagePortalCards });
  const rows = parsePortalCards(res?.result ?? []);
  if (!rows.length) throw fail("PARSE_FAILED", "no hotel cards (#H123) found on the open portal tab");
  return { rows };
}

// ---------- router ----------
async function handle(req: BridgeRequest, windowId?: number): Promise<unknown> {
  switch (req.kind) {
    case "hello": {
      const [st, igLoggedIn] = await Promise.all([
        offscreen("status", {}).catch((e: unknown) => { log.warn({ err: e }, "offscreen status failed"); return { folderReady: false, folderName: null, webcodecsH264: false }; }),
        probeLoggedIn().catch(() => cachedLoggedIn()),
      ]);
      void reloadIfRebuilt();
      return { extVersion: EXT_VERSION, protocol: PROTOCOL_VERSION, ...st, igLoggedIn, webAccess: await hasWebAccess() };
    }
    case "openSettings":
      await openPanel(windowId);
      return { opened: true };
    case "ig.showTab":
      await igShowTab();
      return { opened: true };
    case "ig.search": return igSearch(req.query);
    case "web.findInstagram": return findInstagram(req.hotelName, req.city, req.country);
    case "ig.profile": return igProfile(req.username);
    case "ig.listReels": return igListReels(req.username, req.limit);
    case "reel.download": {
      const have = await offscreen("rawStatus", { hotelId: req.hotelId, code: req.code });
      if (have.present) { const { present: _p, ...r } = have; return r; }
      const v = await resolveVideo(req.code, log.child({ kind: req.kind, hotelId: req.hotelId, code: req.code }));
      return offscreen("downloadRaw", { hotelId: req.hotelId, code: req.code, url: v.track.url, width: v.width, height: v.height, durationS: v.durationS });
    }
    case "portal.import": return portalImport();
    case "ig.coverSheet":
    case "reel.inspect":
    case "clip.cut":
    case "clip.read":
    case "hotel.export":
    case "hotel.cleanupRaw":
      return offscreen("bridge", req);
  }
}

/** Validate + dispatch one external message. Exported for tests of the guard logic. */
export async function onBridgeMessage(raw: unknown, origin: string | undefined, windowId?: number): Promise<{ ok: true; result: unknown } | { ok: false; error: BridgeError }> {
  const kind = (raw as { kind?: unknown } | null)?.kind;
  const l = log.child({ kind: typeof kind === "string" ? kind.slice(0, 40) : "?" });
  if (!isAllowedOrigin(origin)) {
    l.warn({ origin }, "rejected message from origin not on the allow-list");
    return { ok: false, error: { code: "FORBIDDEN_ORIGIN", message: "origin not allowed", retryable: false } };
  }
  const parsed = BridgeRequest.safeParse(raw);
  if (!parsed.success) {
    l.warn({ issues: parsed.error.issues.slice(0, 5) }, "invalid bridge request");
    return { ok: false, error: { code: "BAD_REQUEST", message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 500), retryable: false } };
  }
  const req = parsed.data;
  const bound = l.child({ ...("hotelId" in req ? { hotelId: req.hotelId } : {}), ...("clipId" in req ? { clipId: req.clipId } : {}), ...("code" in req ? { code: req.code } : {}) });
  const t0 = performance.now();
  try {
    const result = await track(handle(req, windowId));
    bound[req.kind === "hello" || req.kind === "clip.read" ? "debug" : "info"]({ durationMs: since(t0) }, "bridge ok");
    return { ok: true, result };
  } catch (e) {
    const error = toBridgeError(e);
    bound[error.code === "INTERNAL" ? "error" : "warn"]({ code: error.code, err: e, durationMs: since(t0) }, "bridge failed");
    return { ok: false, error };
  }
}

chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  void onBridgeMessage(msg, sender.origin, sender.tab?.windowId).then(sendResponse);
  return true;
});

// ---------- side panel ----------
// The settings page lives in Chrome's side panel (toolbar icon opens it). sidePanel.open needs a user gesture;
// when the web app's click does not carry one through, fall back to the settings tab.
async function openPanel(windowId?: number): Promise<void> {
  try {
    if (windowId === undefined) throw new Error("no window");
    await chrome.sidePanel.open({ windowId });
  } catch (e) {
    log.debug({ err: e }, "side panel open failed; opening settings tab");
    await chrome.runtime.openOptionsPage();
  }
}
const panelBehavior = () => chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((e: unknown) => log.warn({ err: e }, "setPanelBehavior failed"));
void panelBehavior();

// Internal messages from the settings panel (same extension only).
type SwMessage =
  | { target: typeof SW_TARGET; op: "igStatus"; open?: boolean }
  | { target: typeof SW_TARGET; op: "igShowTab" }
  | { target: typeof SW_TARGET; op: "engineFolder"; restart?: boolean }
  | { target: typeof SW_TARGET; op: "activity"; entry: StoredActivity }
  | { target: typeof SW_TARGET; op: "activityClear" };

/** Folder status as the offscreen document (which does all file IO) sees it. `restart` recreates the document first,
 *  so a permission just granted in the settings panel is picked up. */
async function engineFolder(restart: boolean) {
  if (restart && (await chrome.offscreen.hasDocument())) {
    await chrome.offscreen.closeDocument().catch((e: unknown) => log.warn({ err: e }, "closeDocument failed"));
  }
  return offscreen("status", {});
}
chrome.runtime.onMessage.addListener((msg: SwMessage, sender, sendResponse) => {
  if (msg?.target !== SW_TARGET || sender.id !== chrome.runtime.id) return false;
  if (msg.op === "activity") { activityFeed.add(msg.entry); return false; }
  if (msg.op === "activityClear") { void activityFeed.clear(); return false; }
  const run = msg.op === "igStatus" ? igLoginStatus(Boolean(msg.open)) : msg.op === "igShowTab" ? igShowTab().then(() => null) : msg.op === "engineFolder" ? engineFolder(Boolean(msg.restart)) : null;
  if (!run) return false;
  run
    .then((result) => sendResponse({ ok: true, result } satisfies InternalResponse<unknown>))
    .catch((e: unknown) => sendResponse({ ok: false, error: toBridgeError(e) } satisfies InternalResponse<unknown>));
  return true;
});

chrome.runtime.onInstalled.addListener((d) => log.info({ reason: d.reason, version: EXT_VERSION }, "installed"));
