// Clip playback: read the local clip from the extension in <=2 MB chunks (clip.read) and expose a Blob URL.
// Small LRU so moving between clips does not re-read; evicted URLs are revoked.
import { useEffect, useState } from "react";
import { getBridge } from "./bridge";
import { createLogger } from "./log";

const log = createLogger("clip-url");
const CHUNK = 2 * 1024 * 1024;
const MAX_CACHED = 6;
const cache = new Map<string, Promise<string>>();

function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** clip.read failure with the bridge error code (NOT_DOWNLOADED = file not in this computer's folder). */
export class ClipReadError extends Error {
  override name = "ClipReadError";
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** The clip file is not on this computer (e.g. hotel reassigned: files stay on the previous owner's disk). */
export const isMissingFileCode = (code: string | null) => code === "NOT_DOWNLOADED" || code === "BAD_REQUEST";

async function readClip(hotelId: string, localName: string, clipId?: string): Promise<string> {
  const bridge = await getBridge();
  const started = performance.now();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (let guard = 0; guard < 64; guard++) {
    const r = await bridge.call({ kind: "clip.read", hotelId, localName, offset, length: CHUNK });
    if (!r.ok) throw new ClipReadError(r.error.code, r.error.code === "NO_FOLDER" ? "No folder chosen in the extension (open extension settings)" : `${r.error.code}: ${r.error.message}`);
    const bytes = b64ToBytes(r.result.b64);
    parts.push(bytes);
    offset += bytes.length;
    if (r.result.done || offset >= r.result.totalBytes || bytes.length === 0) break;
  }
  log.debug({ hotelId, clipId, kind: "clip.read", bytes: offset, durationMs: Math.round(performance.now() - started) }, "clip loaded");
  return URL.createObjectURL(new Blob(parts, { type: "video/mp4" }));
}

function load(hotelId: string, localName: string, clipId?: string): Promise<string> {
  const key = `${hotelId}/${localName}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const p = readClip(hotelId, localName, clipId);
  p.catch(() => cache.delete(key));
  cache.set(key, p);
  while (cache.size > MAX_CACHED) {
    const [oldKey, old] = cache.entries().next().value as [string, Promise<string>];
    cache.delete(oldKey);
    void old.then((u) => URL.revokeObjectURL(u), () => {});
  }
  return p;
}

/** Blob URL for a local clip; only loads when `enabled` (e.g. the focused card). */
export function useClipUrl(hotelId: string, localName: string | null, enabled: boolean, clipId?: string) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!enabled || !localName) return;
    let alive = true;
    setLoading(true);
    setError(null);
    setErrorCode(null);
    load(hotelId, localName, clipId).then(
      (u) => alive && (setUrl(u), setLoading(false)),
      (e: unknown) => {
        if (!alive) return;
        setError(e instanceof Error ? e.message : String(e));
        setErrorCode(e instanceof ClipReadError ? e.code : null);
        setLoading(false);
        log.warn({ hotelId, clipId, err: e }, "clip read failed");
      },
    );
    return () => {
      alive = false;
    };
  }, [hotelId, localName, enabled, clipId]);
  return { url, error, errorCode, loading };
}
