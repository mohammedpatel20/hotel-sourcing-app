// Service worker: the bridge endpoint for the web app. Checks sender.origin, validates every request
// with the @hsa/ig-bridge contract, routes IG kinds to the IG controller and media/file kinds to the
// offscreen document, and maps every failure to a BridgeErrorCode.
import { BridgeRequest, PROTOCOL_VERSION, type BridgeError } from "@hsa/ig-bridge";
import { EXT_VERSION, PORTAL_ORIGIN_KEY, isAllowedOrigin } from "./config";
import { BridgeFailure, fail, toBridgeError } from "./errors";
import { cachedLoggedIn, igListReels, igProfile, igSearch, probeLoggedIn, resolveVideo } from "./ig/controller";
import { pagePortalCards } from "./ig/page";
import { parsePortalCards } from "./ig/parse";
import { OFFSCREEN_TARGET, type InternalResponse, type OffscreenMessage, type OffscreenOp, type OffscreenOps } from "./lib/internal";
import { createLogger, since } from "./log";

const log = createLogger("ext-sw");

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
async function handle(req: BridgeRequest): Promise<unknown> {
  switch (req.kind) {
    case "hello": {
      const [st, igLoggedIn] = await Promise.all([
        offscreen("status", {}).catch((e: unknown) => { log.warn({ err: e }, "offscreen status failed"); return { folderReady: false, folderName: null, webcodecsH264: false }; }),
        probeLoggedIn().catch(() => cachedLoggedIn()),
      ]);
      return { extVersion: EXT_VERSION, protocol: PROTOCOL_VERSION, ...st, igLoggedIn };
    }
    case "openSettings":
      await chrome.runtime.openOptionsPage();
      return { opened: true };
    case "ig.search": return igSearch(req.query);
    case "ig.profile": return igProfile(req.username);
    case "ig.listReels": return igListReels(req.username, req.limit);
    case "reel.download": {
      const have = await offscreen("rawStatus", { hotelId: req.hotelId, code: req.code }); // NO_FOLDER before any IG work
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
export async function onBridgeMessage(raw: unknown, origin: string | undefined): Promise<{ ok: true; result: unknown } | { ok: false; error: BridgeError }> {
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
    const result = await track(handle(req));
    bound[req.kind === "hello" || req.kind === "clip.read" ? "debug" : "info"]({ durationMs: since(t0) }, "bridge ok");
    return { ok: true, result };
  } catch (e) {
    const error = toBridgeError(e);
    bound[error.code === "INTERNAL" ? "error" : "warn"]({ code: error.code, err: e, durationMs: since(t0) }, "bridge failed");
    return { ok: false, error };
  }
}

chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  void onBridgeMessage(msg, sender.origin).then(sendResponse);
  return true;
});

chrome.action.onClicked.addListener(() => void chrome.runtime.openOptionsPage());

chrome.runtime.onInstalled.addListener((d) => log.info({ reason: d.reason, version: EXT_VERSION }, "installed"));
