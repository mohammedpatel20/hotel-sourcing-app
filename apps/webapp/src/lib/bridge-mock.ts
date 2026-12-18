// Deterministic mock of the extension (VITE_BRIDGE=mock, unit tests, e2e demo). Implements every BridgeKind with
// fixtures/ig/*.json listings, a placeholder JPEG for sheets/posters and a tiny embedded 720x1280 mp4 for clip.read.
// Errors can be injected per kind (mock.failNext). State (downloads, clip files) is in memory per mock instance, so
// each instance behaves like one computer's folder: clip.read / hotel.export of a clip never cut here -> NOT_DOWNLOADED.
import type { BridgeError, BridgeErrorCode, BridgeKind, BridgeRequest, BridgeResponse, BridgeResult, IgReel } from "@hsa/ig-bridge";
import defaultListing from "../../../../fixtures/ig/default-listing.json";
import hotelmi from "../../../../fixtures/ig/hotelmi.json";
import restdetailhuahin from "../../../../fixtures/ig/restdetailhuahin.json";
import shibuya from "../../../../fixtures/ig/shibuya_excel_hotel_tokyu.json";
import type { Bridge, RequestOf } from "./bridge";

interface Listing {
  handle: string;
  portalId?: string;
  reels: { code: string; url: string; coverUrl: string | null; caption: string | null; durationS: number | null; takenAt: string | null }[];
}
const LISTINGS: Listing[] = [hotelmi, restdetailhuahin, shibuya, defaultListing] as Listing[];

/** 96x96 solid JPEG. */
export const PLACEHOLDER_JPEG_B64 =
  "/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAxAP/bAEMACBAQExATFhYWFhYWGhgaGxsbGhoaGhsbGx0dHSIiIh0dHRsbHR0gICIiJSYlIyMiIyYmKCgoMDAuLjg4OkVFU//EAEwAAQEAAAAAAAAAAAAAAAAAAAAGAQEBAAAAAAAAAAAAAAAAAAAABRABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAGAAYAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AJkBVTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAH//Z";
/** 1 s, 720x1280, 30 fps, silent H.264 mp4 (faststart). */
export const TINY_MP4_B64 =
  "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAQtbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAA1h0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAtAAAAUAAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAEAAABAAAAAALQbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAA8AAAAPABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACe21pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAjtzdGJsAAAAw3N0c2QAAAAAAAAAAQAAALNhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAtAFAABIAAAASAAAAAAAAAABFExhdmM2My4xLjEwMSBsaWJ4MjY0AAAAAAAAAAAAAAAAGP//AAAAOWF2Y0MBZAAy/+EAG2dkADKscgRAtAobARAAAAMAEAAAAwPA8YMYRgEAB2joQ4OSyLD9+PgAAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAAPrAAAAAAAAAAGHN0dHMAAAAAAAAAAQAAAB4AAAIAAAAAFHN0c3MAAAAAAAAAAQAAAAEAAACIY3R0cwAAAAAAAAAPAAAAAQAABAAAAAABAAAUAAAAAAEAAAgAAAAAAwAAAAAAAAAEAAACAAAAAAEAABQAAAAAAQAACAAAAAADAAAAAAAAAAQAAAIAAAAAAQAAFAAAAAABAAAIAAAAAAMAAAAAAAAABAAAAgAAAAABAAAGAAAAAAEAAAIAAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAAeAAAAAQAAAIxzdHN6AAAAAAAAAAAAAAAeAAADjQAAACYAAAAkAAAAJQAAACUAAAAlAAAAJQAAACUAAAAlAAAAJQAAACsAAAAlAAAAJQAAACUAAAAlAAAAJQAAACUAAAAlAAAAJQAAAC0AAAAlAAAAJQAAACUAAAAlAAAAJQAAACUAAAAlAAAAJQAAAC8AAAAlAAAAFHN0Y28AAAAAAAAAAQAABF0AAABhdWR0YQAAAFltZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAACxpbHN0AAAAJKl0b28AAAAcZGF0YQAAAAEAAAAATGF2ZjYzLjEuMTAxAAAACGZyZWUAAAfebWRhdAAAArEGBf//rdxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjUgcjMyMjIgYjM1NjA1YSAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjUgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0xIHJlZj0xNiBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgzOjB4MTMzIG1lPXVtaCBzdWJtZT0xMCBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTI0IGNocm9tYV9tZT0xIHRyZWxsaXM9MiA4eDhkY3Q9MSBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0tMiB0aHJlYWRzPTE1IGxvb2thaGVhZF90aHJlYWRzPTIgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9OCBiX3B5cmFtaWQ9MiBiX2FkYXB0PTIgYl9iaWFzPTAgZGlyZWN0PTMgd2VpZ2h0Yj0xIG9wZW5fZ29wPTAgd2VpZ2h0cD0yIGtleWludD0yNTAga2V5aW50X21pbj0yNSBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTYwIHJjPWNyZiBtYnRyZWU9MSBjcmY9NDAuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAANRliIEAB//9s5vwKEWND4E1H+I9esx4156bL+pLYAAAAwAAAwAACQWIR7RnKH0AAAMAACUAESA7ARwF8CmBoA3wggXwSAOUAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAADAAA2YQAAACJBmgktiHf/AAADAAADAAADAAADAAADAAADAAADAAADAAH+AAAAIEGeEIcQzwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwJXAAAAIQGeGCaIT/8AAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMDAgAAACEBnhhGiE//AAADAAADAAADAAADAAADAAADAAADAAADAwMAAAAhAZ4YZohP/wAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwMDAAAAIQGeGK1IT/8AAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMDAwAAACEBnhjNSE//AAADAAADAAADAAADAAADAAADAAADAAADAwMAAAAhAZ4Y7UhP/wAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwMCAAAAIQGeGQ1IT/8AAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMDAgAAACdBmhpJNQIC0TKYEO8AAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAf8AAAAhQZ4hpcQz/wAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwJWAAAAIQGeKUWiE/8AAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMDAgAAACEBnillohP/AAADAAADAAADAAADAAADAAADAAADAAADAwMAAAAhAZ4phaIT/wAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwMDAAAAIQGeKcySE/8AAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMDAwAAACEBninskhP/AAADAAADAAADAAADAAADAAADAAADAAADAwIAAAAhAZ4qDJIT/wAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwMCAAAAIQGeKiySE/8AAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMDAwAAAClBmitptQIC2tEymAEL/wAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAMGAAAACFBnjLEsQz/AAADAAADAAADAAADAAADAAADAAADAAADAlYAAAAhAZ46ZKiE/wAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwMDAAAAIQGeOoSohP8AAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMDAgAAACEBnjqkqIT/AAADAAADAAADAAADAAADAAADAAADAAADAwMAAAAhAZ467NIT/wAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwMDAAAAIQGeOwzSE/8AAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMDAgAAACEBnjss0hP/AAADAAADAAADAAADAAADAAADAAADAAADAwMAAAAhAZ47TNIT/wAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwMCAAAAK0GaO6iNQIC2trRMpgAEJ/8AAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAHHEAAAAhAZ5DhPIT/wAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwMD";

export interface MockBridgeOptions {
  /** hello overrides (folderReady, igLoggedIn, ...) */
  hello?: Partial<BridgeResult<"hello">>;
  /** usernames that answer IG_NOT_FOUND */
  missingAccounts?: string[];
  /** reel codes whose local checks carry hard rejects */
  hardRejectCodes?: string[];
  /** artificial latency per call (ms), default 0 */
  latencyMs?: number;
}

export interface MockBridge extends Bridge {
  readonly calls: BridgeRequest[];
  /** Fail the next `times` calls of `kind` with this error code (or full error). */
  failNext(kind: BridgeKind, error: BridgeErrorCode | BridgeError, times?: number): void;
  setHello(patch: Partial<BridgeResult<"hello">>): void;
  /** raw reels "on disk": hotelId -> codes */
  readonly downloaded: Map<string, Set<string>>;
  /** clip files "on disk": `${hotelId}/${localName}` */
  readonly clipFiles: Set<string>;
  reset(): void;
}

const RETRYABLE: ReadonlySet<BridgeErrorCode> = new Set(["IG_RATE_LIMITED", "IG_NO_TAB", "INTERNAL", "NO_FOLDER", "IG_LOGGED_OUT"]);

function hashHex(s: string, len = 64): string {
  // deterministic, not cryptographic: FNV-1a rounds
  let out = "";
  let h = 0x811c9dc5;
  for (let round = 0; out.length < len; round++) {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i) + round;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    out += h.toString(16).padStart(8, "0");
  }
  return out.slice(0, len);
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9._]/g, "").slice(0, 30) || "hotel";
function listingFor(username: string): Listing {
  return LISTINGS.find((l) => l.handle === username) ?? { ...defaultListing, handle: username } as Listing;
}

export function createMockBridge(opts: MockBridgeOptions = {}): MockBridge {
  const calls: BridgeRequest[] = [];
  const failures = new Map<BridgeKind, { error: BridgeError; times: number }>();
  const downloaded = new Map<string, Set<string>>();
  const clipFiles = new Set<string>();
  const durations = new Map<string, number>();
  let hello: BridgeResult<"hello"> = {
    extVersion: "0.2.2-mock", protocol: 1, folderReady: true, folderName: "HSA (mock)", igLoggedIn: true, webcodecsH264: true, ...opts.hello,
  };
  const missing = new Set(opts.missingAccounts ?? []);
  const hard = new Set(opts.hardRejectCodes ?? []);
  const err = (code: BridgeErrorCode, message: string): BridgeError => ({ code, message, retryable: RETRYABLE.has(code) });

  const isDownloaded = (hotelId: string, code: string) => downloaded.get(hotelId)?.has(code) ?? false;
  const durationOf = (code: string) => {
    if (!durations.has(code)) {
      const fromListing = LISTINGS.flatMap((l) => l.reels).find((r) => r.code === code)?.durationS;
      durations.set(code, fromListing ?? 8 + (parseInt(hashHex(code, 2), 16) % 12));
    }
    return durations.get(code)!;
  };

  function handle(req: BridgeRequest): BridgeResult<BridgeKind> | BridgeError {
    switch (req.kind) {
      case "hello":
        return hello;
      case "ig.showTab":
      case "openSettings":
        return { opened: true };
      case "web.findInstagram":
        return { website: null, fromWebsite: [], fromGoogle: [], detail: "mock: no website lookup" };
      case "ig.search": {
        const q = req.query.toLowerCase();
        const exact = LISTINGS.find((l) => l.handle !== "default" && (q.includes(l.handle) || l.handle.includes(slug(q))));
        const main = exact?.handle ?? slug(q.split(/\s+/).slice(0, 3).join(""));
        return {
          candidates: [
            { username: main, fullName: req.query, isVerified: true, followers: 12_000, bio: `Official account of ${req.query}`, externalUrl: null, isPrivate: false },
            { username: `${main.slice(0, 22)}_fan`, fullName: `${req.query} fans`, isVerified: false, followers: 300, bio: "fan page", externalUrl: null, isPrivate: false },
          ],
        };
      }
      case "ig.profile": {
        if (missing.has(req.username)) return err("IG_NOT_FOUND", `account ${req.username} not found`);
        const l = listingFor(req.username);
        return {
          profile: {
            username: req.username, fullName: req.username, isVerified: true, followers: 12_000, bio: "Official hotel account",
            externalUrl: null, isPrivate: false, reelCount: l.reels.length, recentCaptions: l.reels.slice(0, 3).map((r) => r.caption ?? ""),
          },
        };
      }
      case "ig.listReels": {
        if (missing.has(req.username)) return err("IG_NOT_FOUND", `account ${req.username} not found`);
        const reels: IgReel[] = listingFor(req.username).reels.slice(0, req.limit).map((r) => ({
          code: r.code, url: r.url, coverUrl: r.coverUrl ?? `https://mock.invalid/covers/${r.code}.jpg`,
          caption: r.caption, durationS: r.durationS, takenAt: r.takenAt, views: null,
        }));
        return { reels };
      }
      case "ig.coverSheet":
        return {
          sheet: { jpegB64: PLACEHOLDER_JPEG_B64, width: 96, height: 96, tiles: req.reels.map((r, i) => ({ index: i + 1, code: r.code })) },
          missing: [],
        };
      case "reel.download": {
        const already = isDownloaded(req.hotelId, req.code);
        if (!downloaded.has(req.hotelId)) downloaded.set(req.hotelId, new Set());
        downloaded.get(req.hotelId)!.add(req.code);
        return { localName: `${req.code}.mp4`, sizeBytes: 2_000_000 + (parseInt(hashHex(req.code, 4), 16) % 1_000_000), width: 1080, height: 1920, durationS: durationOf(req.code), alreadyPresent: already };
      }
      case "reel.inspect": {
        if (!isDownloaded(req.hotelId, req.code)) return err("NOT_DOWNLOADED", `raw/${req.hotelId}/${req.code}.mp4 missing`);
        const d = durationOf(req.code);
        const r1 = (n: number) => Math.round(n * 10) / 10;
        return {
          checks: {
            width: 1080, height: 1920, durationS: d, fps: 30, portrait: true, blackBars: false, meanLuma: 118, dark: false, staticShot: false,
            fadeAtStartS: null, fadeAtEndS: null, sceneCutsS: [r1(d * 0.4)], hardRejects: hard.has(req.code) ? ["dark"] : [],
          },
          sheet: { jpegB64: PLACEHOLDER_JPEG_B64, width: 96, height: 96, tiles: [10, 30, 50, 70, 90].map((p, i) => ({ index: i + 1, tS: r1((d * p) / 100) })) },
        };
      }
      case "clip.cut": {
        if (!isDownloaded(req.hotelId, req.code)) return err("NOT_DOWNLOADED", `raw/${req.hotelId}/${req.code}.mp4 missing`);
        const dur = Math.round(req.segments.reduce((n, s) => n + (s.endS - s.startS), 0) * 100) / 100;
        clipFiles.add(`${req.hotelId}/${req.clipId}_v${req.version}.mp4`);
        return {
          localName: `${req.clipId}_v${req.version}.mp4`, sizeBytes: Math.round(dur * 450_000), width: 720, height: 1280, durationS: dur,
          sha256: hashHex(`${req.clipId}:${req.version}:${JSON.stringify(req.segments)}`), posterJpegB64: PLACEHOLDER_JPEG_B64,
          spec: { pass: true, failures: [] }, bitrateKbps: 3600,
        };
      }
      case "clip.read": {
        if (!clipFiles.has(`${req.hotelId}/${req.localName}`)) return err("NOT_DOWNLOADED", `clip ${req.localName} not found in folder`);
        const total = Math.floor((TINY_MP4_B64.length * 3) / 4) - (TINY_MP4_B64.endsWith("==") ? 2 : TINY_MP4_B64.endsWith("=") ? 1 : 0);
        const bin = atob(TINY_MP4_B64);
        const end = Math.min(total, req.offset + req.length);
        return { b64: btoa(bin.slice(req.offset, end)), totalBytes: total, done: end >= total };
      }
      case "hotel.export": {
        const missingFile = req.files.find((f) => !clipFiles.has(`${req.hotelId}/${f.from}`));
        if (missingFile) return err("NOT_DOWNLOADED", `clip ${missingFile.from} not found in folder`);
        return { folder: `export/${req.folderName}`, written: [...req.files.map((f) => f.to), "submission.csv"] };
      }
      case "hotel.cleanupRaw": {
        const n = downloaded.get(req.hotelId)?.size ?? 0;
        downloaded.delete(req.hotelId);
        return { deletedFiles: n };
      }
      case "portal.import":
        return {
          rows: LISTINGS.filter((l) => l.portalId).map((l) => ({ portalId: l.portalId!, name: l.handle.replace(/_/g, " "), city: null, country: null, igHint: l.handle })),
        };
    }
  }

  return {
    mode: "mock",
    calls,
    downloaded,
    clipFiles,
    failNext(kind, error, times = 1) {
      failures.set(kind, { error: typeof error === "string" ? err(error, `injected ${error}`) : error, times });
    },
    setHello(patch) {
      hello = { ...hello, ...patch };
    },
    reset() {
      calls.length = 0;
      failures.clear();
      downloaded.clear();
      clipFiles.clear();
    },
    async call<K extends BridgeKind>(req: RequestOf<K>): Promise<BridgeResponse<K>> {
      calls.push(req);
      if (opts.latencyMs) await new Promise((r) => setTimeout(r, opts.latencyMs));
      const f = failures.get(req.kind);
      if (f && f.times > 0) {
        if (--f.times === 0) failures.delete(req.kind);
        return { ok: false, error: f.error };
      }
      const out = handle(req);
      if (out && typeof out === "object" && "code" in out && "retryable" in out) return { ok: false, error: out as BridgeError };
      return { ok: true, result: out as BridgeResult<K> };
    },
  };
}
