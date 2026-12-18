// Pure parsers for Instagram web responses and in-page scrapes. No chrome.* here (unit-tested in node).
// Shapes follow what instagram.com's own web client loads (api/v1 JSON), with HTML/DOM fallbacks
// ported from scripts/browser/*.js.
import { IgCandidate, IgReel } from "@hsa/ig-bridge";
import { BridgeFailure, fail } from "../errors";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.length ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const int = (v: unknown): number | null => { const n = num(v); return n === null ? null : Math.round(n); };
const bool = (v: unknown): boolean => v === true;

export const HANDLE_RE = /^[A-Za-z0-9_][A-Za-z0-9._]{0,29}$/;
export const CODE_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Result of a same-origin fetch run inside the Instagram tab. */
export interface IgFetchResult { status: number; url: string; text: string; redirected?: boolean }

// ---------- response classification ----------
/** Map an Instagram HTTP response to a typed failure, or null if it looks usable. Order: challenge, rate limit, login, not found. */
export function classifyIgResponse(r: IgFetchResult): BridgeFailure | null {
  const path = safePath(r.url);
  // Body heuristics only on error statuses: a 200 JSON body can contain any caption text.
  const head = r.status >= 400 ? r.text.slice(0, 4000) : "";
  if (/^\/(challenge|checkpoint)\b/.test(path) || /challenge_required|checkpoint_required/.test(head)) {
    return fail("IG_CHALLENGE", `instagram challenge/checkpoint (${r.status})`);
  }
  if (r.status === 429 || /please wait a few minutes|feedback_required|"spam":\s*true|rate.?limit/i.test(head)) {
    return fail("IG_RATE_LIMITED", `instagram rate limited (${r.status})`);
  }
  // A 404 page marked "not-logged-in" is ambiguous (ended session, or a retired endpoint): treated as 404, then the
  // controller opens the page itself, where a login form settles it.
  if (r.status === 401 || /^\/accounts\/login/.test(path) || /login_required|"require_login":\s*true/.test(head)) {
    return fail("IG_LOGGED_OUT", `instagram session not logged in (${r.status})`);
  }
  if (r.status === 404) return fail("IG_NOT_FOUND", "instagram returned 404");
  if (r.status === 403) return fail("IG_LOGGED_OUT", "instagram returned 403 (session/csrf)");
  if (r.status >= 500) return fail("INTERNAL", `instagram server error ${r.status}`, { retryable: true, retryAfterS: 120 });
  if (r.status >= 400) return fail("INTERNAL", `instagram http ${r.status}`);
  return null;
}

function safePath(url: string): string {
  try { return new URL(url).pathname; } catch { return ""; }
}

/** Throw the classified failure, else parse JSON (HTML instead of JSON = page shape changed). */
export function igJson(r: IgFetchResult): Json {
  const f = classifyIgResponse(r);
  if (f) throw f;
  const t = r.text.trimStart();
  if (!t.startsWith("{")) throw fail("PARSE_FAILED", "expected JSON from instagram, got HTML/text");
  try {
    const j = obj(JSON.parse(t));
    if (!j) throw new Error("not an object");
    if (j.status === "fail") {
      const msg = String(j.message ?? "fail");
      if (/challenge|checkpoint/i.test(msg)) throw fail("IG_CHALLENGE", `instagram: ${msg}`);
      if (/login/i.test(msg)) throw fail("IG_LOGGED_OUT", `instagram: ${msg}`);
      if (/wait|feedback|spam|rate/i.test(msg)) throw fail("IG_RATE_LIMITED", `instagram: ${msg}`);
      throw fail("PARSE_FAILED", `instagram status fail: ${msg.slice(0, 200)}`);
    }
    return j;
  } catch (e) {
    if (e instanceof BridgeFailure) throw e;
    throw fail("PARSE_FAILED", `invalid JSON from instagram: ${(e as Error).message}`);
  }
}

// ---------- search ----------
/** /api/v1/web/search/topsearch/ -> candidates (accounts only). */
export function parseTopsearch(j: Json): IgCandidate[] {
  // topsearch / top_serp: users: [{ user: {...} }]; users/search: users: [{...}] (flat).
  if (!Array.isArray(j.users)) throw fail("PARSE_FAILED", "search: no users array");
  const out: IgCandidate[] = [];
  for (const entry of j.users) {
    const e = obj(entry);
    const u = obj(e?.user) ?? (e && typeof e.username === "string" ? e : null);
    if (!u) continue;
    const c = IgCandidate.safeParse({
      username: str(u.username),
      fullName: str(u.full_name),
      isVerified: bool(u.is_verified),
      followers: int(u.follower_count),
      bio: str(u.biography),
      externalUrl: str(u.external_url),
      isPrivate: bool(u.is_private),
    });
    if (c.success) out.push(c.data);
  }
  return out;
}

// ---------- profile ----------
export interface ParsedProfile {
  userId: string | null;
  profile: IgCandidate & { reelCount: number | null; recentCaptions: string[] };
}

/** /api/v1/users/web_profile_info/?username= -> profile + numeric user id (needed for the clips endpoint). */
export function parseWebProfileInfo(j: Json): ParsedProfile {
  const data = obj(j.data);
  if (!data) throw fail("PARSE_FAILED", "web_profile_info: no data");
  const u = obj(data.user);
  if (!u) throw fail("IG_NOT_FOUND", "instagram account not found");
  const timeline = obj(u.edge_owner_to_timeline_media);
  const recentCaptions: string[] = [];
  for (const e of arr(timeline?.edges)) {
    const node = obj(obj(e)?.node);
    const capEdge = obj(arr(obj(node?.edge_media_to_caption)?.edges)[0]);
    const text = str(obj(capEdge?.node)?.text);
    if (text) recentCaptions.push(text.slice(0, 500));
    if (recentCaptions.length >= 12) break;
  }
  const reelCount = int(u.total_clips_count) ?? int(obj(u.edge_felix_video_timeline)?.count) ?? null;
  const base = IgCandidate.safeParse({
    username: str(u.username),
    fullName: str(u.full_name),
    isVerified: bool(u.is_verified),
    followers: int(obj(u.edge_followed_by)?.count) ?? int(u.follower_count),
    bio: str(u.biography),
    externalUrl: str(u.external_url) ?? str(obj(arr(u.bio_links)[0])?.url),
    isPrivate: bool(u.is_private),
  });
  if (!base.success) throw fail("PARSE_FAILED", "web_profile_info: user shape invalid");
  return { userId: str(u.id) ?? str(u.pk), profile: { ...base.data, reelCount: reelCount && reelCount > 0 ? reelCount : null, recentCaptions } };
}

/** Parse a count like "1,234", "12.5K", "1.2M", "3,4 Mio" (best effort). */
export function parseCount(s: string): number | null {
  const m = s.trim().match(/^([\d.,]+)\s*([KkMm])?/);
  if (!m || !m[1]) return null;
  const suffix = m[2]?.toLowerCase();
  let digits = m[1];
  if (suffix) digits = digits.replace(",", ".");
  else digits = digits.replace(/[.,](?=\d{3}\b)/g, "");
  const n = Number(digits.replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * (suffix === "k" ? 1e3 : suffix === "m" ? 1e6 : 1));
}

const decodeEntities = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#039;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)));

function meta(html: string, prop: string): string | null {
  const re = new RegExp(`<meta[^>]+(?:property|name)="${prop}"[^>]+content="([^"]*)"`, "i");
  const re2 = new RegExp(`<meta[^>]+content="([^"]*)"[^>]+(?:property|name)="${prop}"`, "i");
  const m = html.match(re) ?? html.match(re2);
  return m?.[1] !== undefined ? decodeEntities(m[1]) : null;
}

/** Fallback: profile HTML page (og:title / og:description), ported from ig_profile_check.js header read. */
export function parseProfileHtml(html: string, username: string): ParsedProfile {
  if (/Sorry, this page isn(?:'|&#039;|’)t available/i.test(html)) throw fail("IG_NOT_FOUND", "instagram account not found");
  const title = meta(html, "og:title");
  const desc = meta(html, "og:description") ?? meta(html, "description");
  if (!title && !desc) throw fail("PARSE_FAILED", "profile page has no og meta");
  const nameMatch = title?.match(/^(.*?)\s*\(@([A-Za-z0-9._]+)\)/);
  const followersMatch = desc?.match(/([\d.,]+\s*[KkMm]?)\s+Followers/i);
  const bioMatch = desc?.match(/on Instagram:\s*"([\s\S]*)"\s*$/);
  const handle = nameMatch?.[2] ?? username;
  const parsed = IgCandidate.safeParse({
    username: handle,
    fullName: nameMatch?.[1]?.trim() || null,
    isVerified: /"is_verified":\s*true/.test(html),
    followers: followersMatch?.[1] ? parseCount(followersMatch[1]) : null,
    bio: bioMatch?.[1] ?? null,
    externalUrl: null,
    isPrivate: /This (account|Account) is (private|Private)|"is_private":\s*true/.test(html),
  });
  if (!parsed.success) throw fail("PARSE_FAILED", "profile page shape invalid");
  const idMatch = html.match(/"profile_id":"(\d+)"|"profilePage_(\d+)"/);
  return { userId: idMatch?.[1] ?? idMatch?.[2] ?? null, profile: { ...parsed.data, reelCount: null, recentCaptions: [] } };
}

const RESERVED = new Set(["explore", "reels", "reel", "p", "direct", "stories", "accounts", "about", "legal", "web"]);
/** Accounts read from Instagram's search box: link "/handle/", text "handle\nFull name • 12.3K followers". */
export function candidatesFromSearchLinks(links: { href: string; text: string; verified: boolean }[]): IgCandidate[] {
  const out: IgCandidate[] = [];
  for (const { href, text, verified } of links) {
    const username = href.match(/^\/([\w.]+)\/$/)?.[1];
    if (!username || RESERVED.has(username.toLowerCase()) || out.some((c) => c.username === username)) continue;
    const rest = text.split(/\n+/).map((t) => t.trim()).filter((t) => t && t !== username && t !== "Verified").join(" • ");
    const followers = rest.match(/([\d.,]+\s*[KkMm]?)\s+followers/i)?.[1];
    const c = IgCandidate.safeParse({
      username, fullName: rest.split("•")[0]?.trim() || null, isVerified: verified,
      followers: followers ? parseCount(followers) : null, bio: null, externalUrl: null, isPrivate: false,
    });
    if (c.success) out.push(c.data);
  }
  return out;
}

/** The open profile page: the tab title carries "Name (@handle)" in every language. */
export function parseProfilePage(p: { title: string; header: string; html: string }, username: string): ParsedProfile {
  const m = p.title.match(/^(?:\(\d+\)\s*)?(.*?)\s*\(@([A-Za-z0-9._]+)\)/);
  if (!m || m[2]!.toLowerCase() !== username.toLowerCase()) {
    if (/isn(?:'|’)t available|page not found/i.test(`${p.title} ${p.header}`)) throw fail("IG_NOT_FOUND", "instagram account not found");
    throw fail("PARSE_FAILED", "profile page did not load");
  }
  const followers = p.header.match(/([\d.,]+\s*[KkMm]?)\s+followers/i)?.[1];
  const profile = IgCandidate.parse({
    username: m[2], fullName: m[1]?.trim() || null, isVerified: false, followers: followers ? parseCount(followers) : null,
    bio: null, externalUrl: null, isPrivate: /this account is private/i.test(p.header),
  });
  return { userId: p.html.match(/\d+/)?.[0] ?? null, profile: { ...profile, reelCount: null, recentCaptions: [] } };
}

// ---------- reels ----------
export function reelFromMedia(m: Json): IgReel | null {
  const code = str(m.code) ?? str(m.shortcode);
  if (!code || !CODE_RE.test(code)) return null;
  const candidates = arr(obj(m.image_versions2)?.candidates).map(obj).filter((c): c is Json => !!c);
  candidates.sort((a, b) => (num(b.width) ?? 0) - (num(a.width) ?? 0));
  const cover = candidates.find((c) => (num(c.width) ?? 0) <= 720) ?? candidates[0];
  const takenAt = num(m.taken_at) ?? num(m.taken_at_timestamp);
  const cap = obj(m.caption);
  const reel = IgReel.safeParse({
    code,
    url: `https://www.instagram.com/reel/${code}/`,
    coverUrl: str(cover?.url) ?? str(m.display_url) ?? str(m.thumbnail_src),
    caption: str(cap?.text) ?? str(m.caption) ?? null,
    durationS: num(m.video_duration),
    takenAt: takenAt ? new Date(takenAt * 1000).toISOString() : null,
    views: int(m.play_count) ?? int(m.ig_play_count) ?? int(m.view_count) ?? int(m.video_view_count),
  });
  return reel.success ? reel.data : null;
}

export interface ClipsPage { reels: IgReel[]; nextMaxId: string | null; more: boolean }

/** POST /api/v1/clips/user/ -> one page of reels. */
export function parseClipsPage(j: Json): ClipsPage {
  if (!Array.isArray(j.items)) throw fail("PARSE_FAILED", "clips/user: no items array");
  const reels: IgReel[] = [];
  for (const it of j.items) {
    const m = obj(obj(it)?.media) ?? obj(it);
    const r = m ? reelFromMedia(m) : null;
    if (r) reels.push(r);
  }
  const paging = obj(j.paging_info);
  return { reels, nextMaxId: str(paging?.max_id), more: bool(paging?.more_available) };
}

/** Fallback: reel codes collected from the profile's Reels grid (port of ig_reels_grid_label.js). */
export function reelsFromGridHrefs(links: { href: string; cover: string | null }[], limit: number): IgReel[] {
  const seen = new Set<string>();
  const out: IgReel[] = [];
  for (const { href, cover } of links) {
    const code = href.match(/\/(?:reel|reels|p)\/([\w-]+)/)?.[1];
    if (!code || seen.has(code) || !CODE_RE.test(code)) continue;
    seen.add(code);
    out.push({ code, url: `https://www.instagram.com/reel/${code}/`, coverUrl: cover, caption: null, durationS: null, takenAt: null, views: null });
    if (out.length >= limit) break;
  }
  return out;
}

// ---------- download ----------
const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** Shortcode -> numeric media pk (base64url digits). Long private codes: first 11 chars carry the id. */
export function shortcodeToPk(code: string): string {
  const c = code.length > 11 ? code.slice(0, 11) : code;
  let n = 0n;
  for (const ch of c) {
    const i = B64URL.indexOf(ch);
    if (i < 0) throw fail("BAD_REQUEST", `invalid shortcode char in ${code}`);
    n = n * 64n + BigInt(i);
  }
  return n.toString();
}

export interface VideoTrack { url: string; width: number | null; height: number | null; bandwidth: number; source: "dash" | "progressive" | "efg" }

/** Video representations of a DASH manifest (video-only tracks are fine: output is silent). */
export function parseDashManifest(xml: string): VideoTrack[] {
  const out: VideoTrack[] = [];
  const repRe = /<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/g;
  for (const m of xml.matchAll(repRe)) {
    const attrs = m[1] ?? "";
    const body = m[2] ?? "";
    const a = (name: string) => attrs.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? null;
    const width = Number(a("width"));
    const height = Number(a("height"));
    const mime = a("mimeType") ?? "";
    if (!width || !height || /audio/.test(mime)) continue;
    const base = body.match(/<BaseURL>([^<]+)<\/BaseURL>/)?.[1];
    if (!base) continue;
    out.push({ url: decodeEntities(base.trim()), width, height, bandwidth: Number(a("bandwidth")) || 0, source: "dash" });
  }
  return out;
}

export interface MediaVideo { best: VideoTrack; durationS: number | null; width: number | null; height: number | null }

/** /api/v1/media/{pk}/info/ -> the best video track (highest resolution, then bandwidth). */
export function parseMediaInfo(j: Json): MediaVideo {
  const item = obj(arr(j.items)[0]);
  if (!item) throw fail("PARSE_FAILED", "media/info: no items");
  const tracks: VideoTrack[] = [];
  const dash = str(item.video_dash_manifest);
  if (dash) tracks.push(...parseDashManifest(dash));
  for (const v of arr(item.video_versions)) {
    const o = obj(v);
    const url = str(o?.url);
    if (url) tracks.push({ url, width: num(o?.width), height: num(o?.height), bandwidth: 0, source: "progressive" });
  }
  if (!tracks.length) {
    if (item.media_type === 1 || item.media_type === 8) throw fail("IG_NOT_FOUND", "media is not a video");
    throw fail("PARSE_FAILED", "media/info: no video tracks");
  }
  const best = pickBest(tracks);
  return { best, durationS: num(item.video_duration), width: num(item.original_width), height: num(item.original_height) };
}

function pickBest(tracks: VideoTrack[]): VideoTrack {
  const px = (t: VideoTrack) => (t.width ?? 0) * (t.height ?? 0);
  // Prefer progressive (has proper moov) on ties; dash wins when strictly larger.
  return [...tracks].sort((a, b) => px(b) - px(a) || b.bandwidth - a.bandwidth || (a.source === "progressive" ? -1 : 1))[0]!;
}

/**
 * Fallback (port of ig_download_best_mp4.js): DASH segment URLs seen by the reel page carry an `efg`
 * param (base64 JSON with vencode_tag, duration_s, bitrate). Pick the best video track whose duration
 * matches the <video>, skipping audio and ad tracks, and strip byte-range params.
 */
export function pickBestEfgTrack(urls: string[], videoDurationS: number | null, decodeB64: (s: string) => string = atob): VideoTrack | null {
  const tracks: (VideoTrack & { q: number })[] = [];
  for (const u of urls) {
    if (!u.includes(".mp4")) continue;
    try {
      const url = new URL(u);
      const efg = url.searchParams.get("efg");
      if (!efg) continue;
      const meta = JSON.parse(decodeB64(decodeURIComponent(efg))) as { vencode_tag?: string; duration_s?: number; bitrate?: number };
      const tag = meta.vencode_tag ?? "";
      if (/audio/i.test(tag) || tag.includes(".ad.")) continue;
      if (videoDurationS && meta.duration_s && Math.abs(meta.duration_s - videoDurationS) > 1.5) continue;
      url.searchParams.delete("bytestart");
      url.searchParams.delete("byteend");
      const q = Number(tag.match(/(\d{3,4})p(?![a-z])/i)?.[1] ?? 0); // "_1080p"; not the "264" of "h264"
      tracks.push({ url: url.toString(), width: null, height: q || null, bandwidth: meta.bitrate ?? 0, source: "efg", q });
    } catch { /* not a DASH url */ }
  }
  if (!tracks.length) return null;
  const uniq = [...new Map(tracks.map((t) => [t.url.split("?")[0], t])).values()];
  uniq.sort((a, b) => b.q - a.q || b.bandwidth - a.bandwidth);
  const { q: _q, ...best } = uniq[0]!;
  return best;
}

// ---------- Client Portal ----------
export interface PortalCardRaw { id: string; text: string; links: { href: string; label: string }[] }
export interface PortalRow { portalId: string; name: string; city: string | null; country: string | null; igHint: string | null }

export function handleFromIgHref(href: string): string | null {
  const m = href.match(/^https?:\/\/(?:www\.)?instagram\.com\/([^/?#]+)/i);
  const h = m?.[1];
  if (!h || ["p", "reel", "reels", "explore", "stories", "accounts"].includes(h.toLowerCase())) return null;
  return HANDLE_RE.test(h) ? h : null;
}

/** Cards scraped from the portal list page (port of portal_extract_ig_links.js) -> import rows. Hotel IG beats Chain IG. */
export function parsePortalCards(cards: PortalCardRaw[]): PortalRow[] {
  const byId = new Map<string, PortalRow>();
  for (const c of cards) {
    const id = c.id.replace(/^#/, "").trim();
    if (!/^H\d{3,}$/.test(id)) continue;
    const lines = c.text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const isNoise = (l: string) => /#H\d{3,}/.test(l) || /instagram|\b(hotel|chain) ig\b/i.test(l) || l.length > 120;
    const name = lines.find((l) => !isNoise(l)) ?? id;
    const loc = lines.find((l) => l !== name && !isNoise(l) && /^[^,\d]{2,40},\s*[^,\d]{2,40}$/.test(l));
    const [city, country] = loc ? loc.split(/,\s*/) : [null, null];
    const hotelLink = c.links.find((l) => !/chain/i.test(l.label) && handleFromIgHref(l.href));
    const chainLink = c.links.find((l) => handleFromIgHref(l.href));
    const igHint = handleFromIgHref((hotelLink ?? chainLink)?.href ?? "");
    const prev = byId.get(id);
    if (!prev) byId.set(id, { portalId: id, name, city: city ?? null, country: country ?? null, igHint });
    else if (!prev.igHint && igHint) prev.igHint = igHint;
  }
  return [...byId.values()];
}
