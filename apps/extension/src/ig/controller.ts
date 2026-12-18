// Instagram controller (service worker side). One background Instagram tab in the user's own logged-in
// session; every page action (fetch or navigation) is serialised and spaced 3–6 s apart (human pace).
// Prefers the JSON the site's web client already loads; falls back to page HTML/DOM.
import type { BridgeResult, IgReel } from "@hsa/ig-bridge";
import { IG_MAX_GAP_MS, IG_MIN_GAP_MS, IG_ORIGIN, isIgUrl } from "../config";
import { BridgeFailure, fail } from "../errors";
import { createLogger, since, type Logger } from "../log";
import {
  igJson, parseClipsPage, parseMediaInfo, parseProfileHtml, parseTopsearch, parseWebProfileInfo, pickBestEfgTrack,
  reelsFromGridHrefs, shortcodeToPk, candidatesFromSearchLinks, parseProfilePage, classifyIgResponse, type IgFetchResult, type ParsedProfile, type VideoTrack,
} from "./parse";
import { pageCollectGrid, pageCollectVideoUrls, pageIgFetch, pageProfile, pageSearchAccounts, pageSessionState, pageSummary } from "./page";

const log = createLogger("ext-ig");
const TAB_KEY = "igTabId";
const LOGIN_KEY = "igLoggedIn";
const TAB_LOAD_TIMEOUT_MS = 45_000;

// ---------- pacing ----------
let lastActionAt = 0;
let queue: Promise<unknown> = Promise.resolve();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const jitterGapMs = (rand = Math.random) => IG_MIN_GAP_MS + rand() * (IG_MAX_GAP_MS - IG_MIN_GAP_MS);

/** Run one Instagram page action after the human-pace gap; actions never overlap. */
function paced<T>(what: string, fn: () => Promise<T>, l: Logger): Promise<T> {
  const run = async () => {
    const wait = Math.round(jitterGapMs() - (Date.now() - lastActionAt));
    if (lastActionAt && wait > 0) { l.debug({ what, waitMs: wait }, "ig pace wait"); await sleep(wait); }
    const t0 = performance.now();
    try {
      const out = await fn();
      l.debug({ what, durationMs: since(t0) }, "ig action ok");
      return out;
    } catch (e) {
      l.warn({ what, err: e, durationMs: since(t0) }, "ig action failed");
      throw e;
    } finally {
      lastActionAt = Date.now();
    }
  };
  const p = queue.then(run, run);
  queue = p.catch(() => undefined);
  return p;
}

// ---------- tab ----------
async function setLoggedIn(v: boolean | null) { await chrome.storage.session.set({ [LOGIN_KEY]: v }); }
export async function cachedLoggedIn(): Promise<boolean | null> {
  const v = (await chrome.storage.session.get(LOGIN_KEY))[LOGIN_KEY];
  return typeof v === "boolean" ? v : null;
}

async function existingTab(): Promise<number | null> {
  const id = (await chrome.storage.session.get(TAB_KEY))[TAB_KEY];
  if (typeof id !== "number") return null;
  try {
    const t = await chrome.tabs.get(id);
    return isIgUrl(t.url) || isIgUrl(t.pendingUrl) ? id : null;
  } catch { return null; }
}

function waitComplete(tabId: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { done(); reject(fail("IG_NO_TAB", "instagram tab did not finish loading")); }, TAB_LOAD_TIMEOUT_MS);
    const onUpd = (id: number, info: chrome.tabs.OnUpdatedInfo) => { if (id === tabId && info.status === "complete") { done(); resolve(); } };
    const onRem = (id: number) => { if (id === tabId) { done(); reject(fail("IG_NO_TAB", "instagram tab was closed")); } };
    const done = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(onUpd); chrome.tabs.onRemoved.removeListener(onRem); };
    chrome.tabs.onUpdated.addListener(onUpd);
    chrome.tabs.onRemoved.addListener(onRem);
    chrome.tabs.get(tabId).then((t) => { if (t.status === "complete") { done(); resolve(); } }, () => undefined);
  });
}

/** The pinned background Instagram tab, created (inactive) if missing. */
async function ensureTab(): Promise<number> {
  const id = await existingTab();
  if (id !== null) { await waitComplete(id); return id; }
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.create({ url: `${IG_ORIGIN}/`, active: false, pinned: true });
  } catch (e) {
    throw fail("IG_NO_TAB", `could not open an Instagram tab: ${(e as Error).message}`);
  }
  if (tab.id === undefined) throw fail("IG_NO_TAB", "could not open an Instagram tab");
  await chrome.storage.session.set({ [TAB_KEY]: tab.id });
  log.info({ tabId: tab.id }, "instagram tab opened");
  await waitComplete(tab.id);
  return tab.id;
}

async function exec<A extends unknown[], R>(tabId: number, func: (...args: A) => R | Promise<R>, args: A, world: "ISOLATED" | "MAIN" = "ISOLATED"): Promise<R> {
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args, world });
    return res?.result as R;
  } catch (e) {
    throw fail("IG_NO_TAB", `script injection failed: ${(e as Error).message}`);
  }
}

/** Login state of the tab. A page scripts cannot read (browser error page: offline, DNS) counts as logged out of nothing: IG_NO_TAB. */
async function sessionOf(tabId: number): Promise<{ loggedIn: boolean; path: string }> {
  const s = await exec(tabId, pageSessionState, []);
  if (!s || typeof s.loggedIn !== "boolean") throw fail("IG_NO_TAB", "the Instagram tab shows no Instagram page (offline?)");
  return s;
}

/** Throws IG_LOGGED_OUT / IG_CHALLENGE from the tab's current state. */
async function checkSession(tabId: number): Promise<void> {
  const s = await sessionOf(tabId);
  if (/^\/(challenge|checkpoint)\b/.test(s.path)) { await setLoggedIn(true); throw fail("IG_CHALLENGE", "instagram shows a challenge/checkpoint"); }
  await setLoggedIn(s.loggedIn);
  if (!s.loggedIn) throw fail("IG_LOGGED_OUT", "log into Instagram in this Chrome profile");
}

/** Cheap login probe for `hello`: only if our tab already exists (never opens one). */
export async function probeLoggedIn(): Promise<boolean | null> {
  const id = await existingTab();
  if (id === null) return cachedLoggedIn();
  try {
    const s = await sessionOf(id);
    await setLoggedIn(s.loggedIn);
    return s.loggedIn;
  } catch { return cachedLoggedIn(); }
}

/** Settings panel: current Instagram login state. `open` = open the pinned background tab if it is missing. */
export async function igLoginStatus(open: boolean): Promise<{ loggedIn: boolean | null; challenge: boolean; verified?: boolean; detail?: string }> {
  const id = open ? await ensureTab() : await existingTab();
  if (id === null) return { loggedIn: await cachedLoggedIn(), challenge: false };
  let s: { loggedIn: boolean; path: string };
  try { s = await sessionOf(id); } catch { return { loggedIn: await cachedLoggedIn(), challenge: false }; }
  const challenge = /^\/(challenge|checkpoint)\b/.test(s.path);
  if (!open || challenge || !s.loggedIn) {
    await setLoggedIn(challenge || s.loggedIn);
    return { loggedIn: s.loggedIn, challenge };
  }
  // "Check login": one real API request, so a stale cookie without a working session is caught.
  const r = await exec(id, pageIgFetch, ["/api/v1/users/web_profile_info/?username=instagram", "GET", null], "MAIN");
  let failure = classifyIgResponse(r);
  let verified = r.status === 200 && !failure;
  if (!verified && (!failure || failure.code === "IG_NOT_FOUND")) {
    // This endpoint is gone for the account; what the home page shows decides.
    try { await navigate(`${IG_ORIGIN}/`, log); await sleep(1500); await checkSession(id); verified = true; failure = null; }
    catch (e) { if (!(e instanceof BridgeFailure)) throw e; failure = e; }
  }
  log.info({ status: r.status, verified }, "instagram session check");
  await setLoggedIn(verified || failure?.code !== "IG_LOGGED_OUT");
  return {
    loggedIn: verified ? true : failure?.code === "IG_LOGGED_OUT" ? false : s.loggedIn,
    challenge: failure?.code === "IG_CHALLENGE",
    verified,
    ...(verified ? {} : { detail: `Instagram answered ${r.status}${failure ? ` (${failure.code})` : ""}` }),
  };
}

/** Settings panel "Log in" button: bring the extension's Instagram tab to the front (creating it if needed). */
export async function igShowTab(): Promise<void> {
  let id = await existingTab();
  if (id === null) {
    const tab = await chrome.tabs.create({ url: `${IG_ORIGIN}/`, active: true, pinned: true });
    if (tab.id === undefined) throw fail("IG_NO_TAB", "could not open an Instagram tab");
    id = tab.id;
    await chrome.storage.session.set({ [TAB_KEY]: id });
  }
  const t = await chrome.tabs.update(id, { active: true });
  await waitComplete(id);
  // Logged out: go to the login page. Instagram sends a session that does work straight back to the home page.
  if (!(await sessionOf(id)).loggedIn) await chrome.tabs.update(id, { url: `${IG_ORIGIN}/accounts/login/` });
  if (t?.windowId !== undefined) await chrome.windows.update(t.windowId, { focused: true });
}

async function igFetch(path: string, l: Logger, method: "GET" | "POST" = "GET", body: string | null = null): Promise<IgFetchResult> {
  const tabId = await ensureTab();
  await checkSession(tabId);
  const t0 = performance.now();
  // MAIN world: the request is made exactly like the site's own client makes it.
  const r = await paced(`${method} ${path.split("?")[0]}`, () => exec(tabId, pageIgFetch, [path, method, body], "MAIN"), l);
  l.info({ request: `${method} ${path.split("?")[0]}`, status: r.status, durationMs: since(t0) }, "instagram request");
  if (r.status === 0) throw fail("INTERNAL", `network error talking to instagram: ${r.text.slice(0, 200)}`, { retryable: true, retryAfterS: 60 });
  return r;
}

async function navigate(url: string, l: Logger): Promise<number> {
  const tabId = await ensureTab();
  await paced(`navigate ${new URL(url).pathname}`, async () => {
    await chrome.tabs.update(tabId, { url });
    await sleep(300);
    await waitComplete(tabId);
  }, l);
  await checkSession(tabId);
  return tabId;
}

/**
 * Session-level failures stop everything. Any other failure of an internal endpoint (a 404 included: Instagram retires
 * them per account) says nothing about the account or reel, so the page itself is read next.
 */
const sessionFailure = (e: unknown) => e instanceof BridgeFailure && (e.code === "IG_CHALLENGE" || e.code === "IG_RATE_LIMITED" || e.code === "IG_LOGGED_OUT");

/**
 * Read the current page; when the background tab yields nothing (Chrome freezes lazy loading in hidden tabs), show the
 * tab for a moment, read again, then go back to the tab the user was on.
 */
async function readPage<T>(tabId: number, read: () => Promise<T>, empty: (r: T) => boolean): Promise<T> {
  const first = await read();
  const tab = await chrome.tabs.get(tabId);
  if (!empty(first)) return first;
  await checkSession(tabId); // nothing there because Instagram shows its login page?
  if (tab.active) return first;
  const [prev] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  log.info("showing the Instagram tab for a moment to read it");
  await chrome.tabs.update(tabId, { active: true });
  try {
    await sleep(1500);
    return await read();
  } finally {
    if (prev?.id !== undefined) await chrome.tabs.update(prev.id, { active: true }).catch(() => undefined);
  }
}

// ---------- kinds ----------
/** Search endpoints, newest first. Instagram retires these from time to time (topsearch now 404s for many accounts). */
export const SEARCH_PATHS: ((q: string) => string)[] = [
  (q) => `/api/v1/web/search/topsearch/?context=blended&query=${q}&include_reel=true`,
  (q) => `/api/v1/fbsearch/web/top_serp/?enable_metadata=true&query=${q}`,
  (q) => `/api/v1/users/search/?q=${q}&count=30`,
  (q) => `/web/search/topsearch/?context=blended&query=${q}`,
];
/** Endpoint that answered last time: tried first, so a retired one costs a request only once per worker start. */
let searchOk = 0;

export async function igSearch(query: string): Promise<BridgeResult<"ig.search">> {
  const l = log.child({ kind: "ig.search" });
  const q = encodeURIComponent(query);
  const tried: string[] = [];
  for (const path of [...SEARCH_PATHS.slice(searchOk), ...SEARCH_PATHS.slice(0, searchOk)]) {
    const endpoint = path("").split("?")[0]!;
    try {
      const r = await igFetch(path(q), l);
      const candidates = parseTopsearch(igJson(r));
      if (tried.length) l.info({ endpoint, tried }, "search worked on a fallback endpoint");
      searchOk = SEARCH_PATHS.indexOf(path);
      return { candidates };
    } catch (e) {
      if (sessionFailure(e)) throw e;
      tried.push(`${endpoint} -> ${e instanceof Error ? e.message : String(e)}`.slice(0, 160));
      l.warn({ err: e, endpoint }, "search endpoint failed, trying the next one");
    }
  }
  // Every endpoint failed: use the search box like a person does.
  l.info("using Instagram's own search box");
  const tabId = await navigate(`${IG_ORIGIN}/explore/`, l);
  const links = await paced("search box", () => readPage(tabId, () => exec(tabId, pageSearchAccounts, [query]), (x) => !x.length), l);
  const candidates = candidatesFromSearchLinks(links);
  l.info({ candidates: candidates.map((c) => c.username).join(" ") }, "search box read");
  if (!candidates.length) throw fail("PARSE_FAILED", `instagram search gave no accounts: ${tried.join(" | ")}`);
  return { candidates };
}

const userIds = new Map<string, string>();

async function fetchProfile(username: string, l: Logger): Promise<ParsedProfile> {
  let parsed: ParsedProfile;
  try {
    parsed = parseWebProfileInfo(igJson(await igFetch(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`, l)));
  } catch (e) {
    if (sessionFailure(e)) throw e;
    l.warn({ err: e }, "web_profile_info failed, reading the profile HTML");
    try {
      const h = await igFetch(`/${encodeURIComponent(username)}/`, l);
      const f = classifyIgResponse(h);
      if (f) throw f;
      parsed = parseProfileHtml(h.text, username);
    } catch (e2) {
      if (sessionFailure(e2)) throw e2;
      l.warn({ err: e2 }, "profile HTML failed, opening the profile page");
      const tabId = await navigate(`${IG_ORIGIN}/${encodeURIComponent(username)}/`, l);
      const shown = await exec(tabId, pageProfile, [username]);
      await checkSession(tabId);
      parsed = parseProfilePage(shown, username);
    }
  }
  if (parsed.userId) userIds.set(username.toLowerCase(), parsed.userId);
  return parsed;
}

export async function igProfile(username: string): Promise<BridgeResult<"ig.profile">> {
  return { profile: (await fetchProfile(username, log.child({ kind: "ig.profile", username }))).profile };
}

const PAGE_SIZE = 12;

export async function igListReels(username: string, limit: number): Promise<BridgeResult<"ig.listReels">> {
  const l = log.child({ kind: "ig.listReels", username });
  let userId = userIds.get(username.toLowerCase()) ?? null;
  if (!userId) {
    const p = await fetchProfile(username, l);
    if (p.profile.isPrivate) throw fail("IG_NOT_FOUND", "account is private");
    userId = p.userId;
  }
  try {
    if (!userId) throw fail("PARSE_FAILED", "no user id for clips endpoint");
    const reels: IgReel[] = [];
    let maxId: string | null = null;
    for (let page = 0; page < Math.ceil(limit / PAGE_SIZE) + 2 && reels.length < limit; page++) {
      const body = new URLSearchParams({ target_user_id: userId, page_size: String(PAGE_SIZE), include_feed_video: "true" });
      if (maxId) body.set("max_id", maxId);
      const res = parseClipsPage(igJson(await igFetch("/api/v1/clips/user/", l, "POST", body.toString())));
      for (const r of res.reels) if (!reels.some((x) => x.code === r.code)) reels.push(r);
      if (!res.more || !res.nextMaxId) break;
      maxId = res.nextMaxId;
    }
    return { reels: reels.slice(0, limit) };
  } catch (e) {
    if (sessionFailure(e)) throw e;
    l.warn({ err: e }, "clips endpoint failed, falling back to the Reels grid");
    const tabId = await navigate(`${IG_ORIGIN}/${encodeURIComponent(username)}/reels/`, l);
    const scrolls = Math.min(12, Math.ceil(limit / 12) + 1);
    const links = await paced("scroll reels grid", () => readPage(tabId, () => exec(tabId, pageCollectGrid, [scrolls]), (x) => !x.length), l);
    const reels = reelsFromGridHrefs(links, limit);
    if (!reels.length) {
      const s = await exec(tabId, pageSummary, []);
      throw fail("PARSE_FAILED", `no reels found on the Reels grid (page: ${s})`);
    }
    return { reels };
  }
}

export interface ResolvedVideo { track: VideoTrack; width: number | null; height: number | null; durationS: number | null }

/** Best mp4 URL for a reel: media info JSON (DASH manifest + progressive versions), else the reel page's DASH requests. */
export async function resolveVideo(code: string, l: Logger): Promise<ResolvedVideo> {
  let notVideo: unknown = null;
  try {
    const json = igJson(await igFetch(`/api/v1/media/${shortcodeToPk(code)}/info/`, l));
    let info;
    try { info = parseMediaInfo(json); } catch (e) { if (e instanceof BridgeFailure && e.code === "IG_NOT_FOUND") notVideo = e; throw e; }
    return { track: info.best, width: info.best.width ?? info.width, height: info.best.height ?? info.height, durationS: info.durationS };
  } catch (e) {
    if (notVideo || sessionFailure(e)) throw e;
    l.warn({ err: e, code }, "media info failed, falling back to reel page");
    const tabId = await navigate(`${IG_ORIGIN}/reel/${code}/`, l);
    const seen = await paced("read reel page", () => readPage(tabId, () => exec(tabId, pageCollectVideoUrls, []), (x) => !x.urls.length && !x.gone), l);
    if (seen.gone) throw fail("IG_NOT_FOUND", "reel is no longer on Instagram");
    const track = pickBestEfgTrack(seen.urls, seen.durationS);
    if (!track) throw fail("PARSE_FAILED", "no video track found on the reel page");
    return { track, width: null, height: track.height, durationS: seen.durationS };
  }
}
