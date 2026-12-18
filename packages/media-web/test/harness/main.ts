// Test harness: exposes window.harness with serialisable wrappers around @hsa/media-web for Playwright.
import * as media from "../../src/index";
import type { CutOptions } from "../../src/index";

media.setMediabunnyWorkerUrl("/mediabunny.worker.js");

async function fixture(name: string): Promise<Blob> {
  const res = await fetch(`/fixtures/${name}`);
  if (!res.ok) throw new Error(`fixture ${name}: ${res.status}`);
  return res.blob();
}

const harness = {
  supportsH264: () => media.supportsH264Encode(),
  probe: async (name: string) => media.probe(await fixture(name)),
  checks: async (name: string) => media.localChecks(await fixture(name)),
  inspectSheet: async (name: string) => {
    const blob = await fixture(name);
    const checks = await media.localChecks(blob);
    const sheet = await media.inspectSheet(blob, checks);
    return { width: sheet.width, height: sheet.height, tiles: sheet.tiles, jpegBytes: Math.floor((sheet.jpegB64.length * 3) / 4), b64Head: sheet.jpegB64.slice(0, 8) };
  },
  coverSheet: async () => {
    // covers arrive as JPEG blobs; one unreadable blob must become a grey tile without shifting numbering
    const frames = await media.grabFrames(await fixture("portrait_cut.mp4"), [1, 5]);
    const blobs = await Promise.all(frames.map(async (f) => {
      const c = new OffscreenCanvas(f.bitmap.width / 4, f.bitmap.height / 4);
      c.getContext("2d")!.drawImage(f.bitmap, 0, 0, c.width, c.height);
      return c.convertToBlob({ type: "image/jpeg" });
    }));
    const tiles = [...blobs, new Blob(["not an image"])].map((image, i) => ({ image, label: String(i + 1), code: `C${i}` }));
    const sheet = await media.contactSheet(tiles, 256);
    return { width: sheet.width, height: sheet.height, tiles: sheet.tiles, b64Head: sheet.jpegB64.slice(0, 4) };
  },
  grab: async (name: string, times: number[]) => {
    const frames = await media.grabFrames(await fixture(name), times);
    const out = frames.map((f) => ({ tS: f.tS, w: f.bitmap.width, h: f.bitmap.height }));
    frames.forEach((f) => f.bitmap.close());
    return out;
  },
  cut: async (name: string, opts: Omit<CutOptions, "onProgress">, returnB64 = false) => {
    const blob = await fixture(name);
    const progress: number[] = [];
    const t0 = performance.now();
    const r = await media.cut(blob, { ...opts, onProgress: (f) => progress.push(f) });
    const encodeMs = Math.round(performance.now() - t0);
    const outProbe = await media.probe(r.mp4);
    const spec = await media.specCheck(r.mp4);
    let b64: string | null = null;
    if (returnB64) {
      const bytes = new Uint8Array(await r.mp4.arrayBuffer());
      let s = "";
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      b64 = btoa(s);
    }
    return {
      size: r.mp4.size, width: r.width, height: r.height, durationS: r.durationS, bitrateKbps: r.bitrateKbps,
      spec: r.spec, specAgain: spec, outProbe, posterBytes: r.posterJpeg.size, posterType: r.posterJpeg.type,
      sha: await media.sha256(r.mp4), encodeMs, progressLast: progress[progress.length - 1] ?? null, progressCount: progress.length, b64,
    };
  },
};

(window as unknown as { harness: typeof harness }).harness = harness;
document.getElementById("status")!.textContent = "ready";
