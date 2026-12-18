// Offscreen document: media engine (@hsa/media-web, WebCodecs) + local folder I/O.
// Receives OffscreenMessage from the service worker only (offscreen documents get chrome.runtime only).
import { forwardActivity } from "../lib/activity";
import { paths, type BridgeRequest, type BridgeResult } from "@hsa/ig-bridge";
import {
  contactSheet, cut, grabFrames, inspectSheet, localChecks, probe, setMediabunnyWorkerUrl, sha256, specCheck, supportsH264Encode,
  type MediaApi,
} from "@hsa/media-web";
import { isIgCdnUrl } from "../config";
import { BridgeFailure, fail, toBridgeError } from "../errors";
import { staleExportFiles } from "../lib/export-clean";
import { countFiles, findFile, folderStatus, getDir, requireRoot, syncClips, workRoot, writeFile } from "../lib/folder";
import { OFFSCREEN_TARGET, type DownloadResult, type InternalResponse, type OffscreenMessage, type OffscreenOps } from "../lib/internal";
import { createLogger, since } from "../log";

// Named functions from @hsa/media-web (contract: packages/media-web/src/api.ts).
const media: MediaApi = { probe, grabFrames, contactSheet, localChecks, inspectSheet, cut, specCheck, supportsH264Encode, sha256 };
const log = createLogger("ext-offscreen");
// Extension CSP blocks blob: workers; mediabunny's helper worker is copied into dist/ by build.mjs.
setMediabunnyWorkerUrl(chrome.runtime.getURL("mediabunny.worker.js"));

const CDN_TIMEOUT_MS = 150_000;

function need<T extends keyof MediaApi>(name: T): MediaApi[T] {
  const fn = media[name];
  if (typeof fn !== "function") throw fail("INTERNAL", `@hsa/media-web does not export ${name} yet`);
  return (fn as (...a: unknown[]) => unknown).bind(media) as MediaApi[T];
}

export function blobToB64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function fetchWithTimeout(url: string, ms: number): Promise<Response> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    return await fetch(url, { signal: ac.signal, credentials: "omit", referrerPolicy: "no-referrer" });
  } finally {
    clearTimeout(t);
  }
}

let h264: boolean | null = null;
async function webcodecsH264(): Promise<boolean> {
  if (h264 !== null) return h264;
  try { h264 = await need("supportsH264Encode")(); } catch { return false; }
  return h264;
}

async function rawFile(hotelId: string, code: string): Promise<File> {
  const f = await findFile(paths.raw(hotelId, code));
  if (!f) throw fail("NOT_DOWNLOADED", `raw reel ${code} not downloaded (or cleaned up)`);
  return f;
}

async function describeRaw(f: File, code: string, alreadyPresent: boolean, fallback: { width: number | null; height: number | null; durationS: number | null }): Promise<DownloadResult> {
  let width = fallback.width ?? 0, height = fallback.height ?? 0, durationS = fallback.durationS ?? 0;
  try {
    const p = await need("probe")(f);
    ({ width, height, durationS } = p);
  } catch (e) {
    log.warn({ code, err: e }, "probe failed, using instagram metadata");
  }
  return { localName: `${code}.mp4`, sizeBytes: f.size, width: Math.round(width), height: Math.round(height), durationS, alreadyPresent };
}

let folderWasReady = false;
/** Folder (re)connected: bring it up to date with the clips finished meanwhile. */
async function copyMissingClips(): Promise<void> {
  try {
    const n = await syncClips();
    if (n) log.info({ files: n }, "finished clips copied to your folder");
  } catch (e) { log.warn({ err: e }, "copying clips to the folder failed"); }
}

// ---------- ops ----------
async function status(): Promise<OffscreenOps["status"]["res"]> {
  const fs = await folderStatus();
  if (fs.ready && !folderWasReady) void copyMissingClips();
  folderWasReady = fs.ready;
  return { folderReady: fs.ready, folderName: fs.name, webcodecsH264: await webcodecsH264() };
}

async function rawStatus({ hotelId, code }: OffscreenOps["rawStatus"]["req"]): Promise<OffscreenOps["rawStatus"]["res"]> {
  const f = await findFile(paths.raw(hotelId, code));
  if (!f) return { present: false };
  return { present: true, ...(await describeRaw(f, code, true, { width: null, height: null, durationS: null })) };
}

async function downloadRaw(p: OffscreenOps["downloadRaw"]["req"]): Promise<DownloadResult> {
  const root = await workRoot();
  const t0 = performance.now();
  if (!isIgCdnUrl(p.url)) throw fail("BAD_REQUEST", "video URL is not an https Instagram CDN URL");
  const r = await fetchWithTimeout(p.url, CDN_TIMEOUT_MS);
  if (r.status === 429) throw fail("IG_RATE_LIMITED", "instagram CDN 429");
  if (r.status === 403 || r.status === 410) throw fail("IG_NOT_FOUND", `video URL rejected by CDN (${r.status}); URL expired?`, { retryable: true, retryAfterS: 60 });
  if (!r.ok || !r.body) throw fail("INTERNAL", `CDN download failed: HTTP ${r.status}`);
  const size = await writeFile(root, paths.raw(p.hotelId, p.code), r.body);
  log.info({ hotelId: p.hotelId, code: p.code, sizeBytes: size, durationMs: since(t0) }, "reel downloaded");
  const f = await rawFile(p.hotelId, p.code);
  return describeRaw(f, p.code, false, p);
}

async function coverSheet(req: Extract<BridgeRequest, { kind: "ig.coverSheet" }>): Promise<BridgeResult<"ig.coverSheet">> {
  const tiles: { image: ImageBitmap; label: string; code: string }[] = [];
  const missing: string[] = [];
  const t0 = performance.now();
  await Promise.all(req.reels.map(async (r, i) => {
    try {
      if (!isIgCdnUrl(r.coverUrl)) throw new Error("cover URL is not an https Instagram CDN URL");
      const res = await fetchWithTimeout(r.coverUrl, 20_000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      tiles[i] = { image: await createImageBitmap(await res.blob()), label: String(i + 1), code: r.code };
    } catch (e) {
      log.debug({ code: r.code, err: e }, "cover fetch failed");
      missing.push(r.code);
    }
  }));
  const present = tiles.filter(Boolean);
  if (!present.length) throw fail("IG_NOT_FOUND", "no cover could be fetched (expired URLs?)", { retryable: true, retryAfterS: 60 });
  const sheet = await need("contactSheet")(present, 256);
  for (const t of present) t.image.close();
  log.info({ kind: "ig.coverSheet", tiles: present.length, missing: missing.length, durationMs: since(t0) }, "cover sheet built");
  return { sheet, missing };
}

async function inspect(req: Extract<BridgeRequest, { kind: "reel.inspect" }>): Promise<BridgeResult<"reel.inspect">> {
  const f = await rawFile(req.hotelId, req.code);
  const t0 = performance.now();
  const checks = await need("localChecks")(f);
  const sheet = await need("inspectSheet")(f, checks);
  log.info({ hotelId: req.hotelId, code: req.code, durationMs: since(t0), hardRejects: checks.hardRejects }, "reel inspected");
  return { checks, sheet };
}

async function cutClip(req: Extract<BridgeRequest, { kind: "clip.cut" }>): Promise<BridgeResult<"clip.cut">> {
  const f = await rawFile(req.hotelId, req.code);
  const t0 = performance.now();
  const res = await need("cut")(f, { segments: req.segments });
  const clog = log.child({ hotelId: req.hotelId, clipId: req.clipId, code: req.code, version: req.version });
  if (!res.spec.pass) {
    clog.warn({ failures: res.spec.failures, durationMs: since(t0) }, "clip failed spec");
    // Still too big after the whole bitrate ladder = SPEC_FAILED. Other failures (e.g. below-spec source
    // resolution, never upscaled) are returned with spec.pass=false so the pipeline can reject the reel.
    if (res.spec.failures.some((f) => f.startsWith("size"))) throw fail("SPEC_FAILED", `spec check failed: ${res.spec.failures.join("; ")}`);
  }
  const parts = paths.clip(req.hotelId, req.clipId, req.version);
  const sizeBytes = await writeFile(await workRoot(), parts, res.mp4);
  // Copy for the user's folder. Not connected right now: syncClips copies it as soon as the folder is back.
  let inFolder = true;
  try { await writeFile(await requireRoot(), parts, res.mp4); } catch (e) { inFolder = false; clog.warn({ err: e }, "clip not copied to your folder yet (folder not connected)"); }
  const sha256 = await need("sha256")(res.mp4);
  const posterJpegB64 = blobToB64(await res.posterJpeg.arrayBuffer());
  clog.info({ sizeBytes, inFolder, bitrateKbps: res.bitrateKbps, durationMs: since(t0) }, "clip encoded");
  return {
    localName: parts[2], sizeBytes, width: res.width, height: res.height, durationS: res.durationS,
    sha256, posterJpegB64, spec: res.spec, bitrateKbps: res.bitrateKbps,
  };
}

async function readClip(req: Extract<BridgeRequest, { kind: "clip.read" }>): Promise<BridgeResult<"clip.read">> {
  const f = await findFile(["clips", req.hotelId, req.localName]);
  if (!f) throw fail("NOT_DOWNLOADED", `clip ${req.localName} not found on this computer`);
  const end = Math.min(f.size, req.offset + req.length);
  const b64 = req.offset >= f.size ? "" : blobToB64(await f.slice(req.offset, end).arrayBuffer());
  return { b64, totalBytes: f.size, done: end >= f.size };
}

async function exportHotel(req: Extract<BridgeRequest, { kind: "hotel.export" }>): Promise<BridgeResult<"hotel.export">> {
  const root = await requireRoot();
  const dirParts = paths.exportDir(req.folderName);
  const written: string[] = [];
  // Re-export: drop .mp4 files of an earlier export that are not in this one (only inside this export folder).
  const dir = await getDir(root, dirParts, false);
  if (dir) {
    const entries: { name: string; kind: "file" | "directory" }[] = [];
    for await (const h of dir.values()) entries.push({ name: h.name, kind: h.kind });
    const stale = staleExportFiles(entries, req.files.map((f) => f.to));
    for (const name of stale) await dir.removeEntry(name);
    if (stale.length) log.info({ hotelId: req.hotelId, removed: stale }, "stale export files removed");
  }
  for (const { from, to } of req.files) {
    const f = await findFile(["clips", req.hotelId, from]);
    if (!f) throw fail("NOT_DOWNLOADED", `clip ${from} not found on this computer`);
    await writeFile(root, [...dirParts, to], f);
    written.push(to);
  }
  await writeFile(root, [...dirParts, "submission.csv"], new Blob([req.csv], { type: "text/csv" }));
  written.push("submission.csv");
  log.info({ hotelId: req.hotelId, files: written.length }, "hotel exported");
  return { folder: `${root.name}/${dirParts.join("/")}`, written };
}

async function cleanupRaw(req: Extract<BridgeRequest, { kind: "hotel.cleanupRaw" }>): Promise<BridgeResult<"hotel.cleanupRaw">> {
  const rawDir = await getDir(await workRoot(), ["raw"], false);
  const dir = rawDir ? await getDir(rawDir, [req.hotelId], false) : null;
  if (!rawDir || !dir) return { deletedFiles: 0 };
  const deletedFiles = await countFiles(dir);
  await rawDir.removeEntry(req.hotelId, { recursive: true });
  log.info({ hotelId: req.hotelId, deletedFiles }, "raw cleaned");
  return { deletedFiles };
}

async function bridge(req: OffscreenOps["bridge"]["req"]): Promise<unknown> {
  switch (req.kind) {
    case "ig.coverSheet": return coverSheet(req);
    case "reel.inspect": return inspect(req);
    case "clip.cut": return cutClip(req);
    case "clip.read": return readClip(req);
    case "hotel.export": return exportHotel(req);
    case "hotel.cleanupRaw": return cleanupRaw(req);
  }
}

const OPS: { [O in keyof OffscreenOps]: (p: OffscreenOps[O]["req"]) => Promise<OffscreenOps[O]["res"]> } = { status, rawStatus, downloadRaw, bridge };

chrome.runtime.onMessage.addListener((msg: OffscreenMessage, sender, sendResponse) => {
  if (msg?.target !== OFFSCREEN_TARGET || sender.id !== chrome.runtime.id) return false;
  const handler = OPS[msg.op] as ((p: unknown) => Promise<unknown>) | undefined;
  if (!handler) return false;
  handler(msg.payload)
    .then((result) => sendResponse({ ok: true, result } satisfies InternalResponse<unknown>))
    .catch((e: unknown) => {
      const error = toBridgeError(e);
      if (!(e instanceof BridgeFailure)) log.error({ op: msg.op, err: e }, "offscreen op failed");
      sendResponse({ ok: false, error } satisfies InternalResponse<unknown>);
    });
  return true;
});
forwardActivity("offscreen");
log.info("offscreen ready");
