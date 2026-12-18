import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "../pw";
import { expect, test } from "../pw";

type H = Record<string, (...a: any[]) => Promise<any>>;
const call = <T = any>(page: Page, fn: string, ...args: unknown[]): Promise<T> =>
  page.evaluate(([f, a]) => (window as unknown as { harness: H }).harness[f as string]!(...(a as unknown[])), [fn, args] as const);

let page: Page;
const errors: string[] = [];
test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto("/harness/index.html");
  await expect(page.locator("#status")).toHaveText("ready");
});
test.afterAll(() => {
  // CSP violations (eval, blob: workers) would show up here
  expect(errors.filter((e) => /Content Security Policy|unsafe-eval/i.test(e))).toEqual([]);
});

test("H.264 encode is available", async () => {
  expect(await call(page, "supportsH264")).toBe(true);
});

test("probe", async () => {
  const p = await call(page, "probe", "portrait_cut.mp4");
  expect(p).toMatchObject({ width: 1080, height: 1920, codec: "avc", hasAudio: true });
  expect(p.durationS).toBeCloseTo(10, 0);
  expect(p.fps).toBeCloseTo(30, 0);
});

test("checks: portrait with a hard cut at 4 s", async () => {
  const c = await call(page, "checks", "portrait_cut.mp4");
  expect(c).toMatchObject({ portrait: true, blackBars: false, dark: false, staticShot: false, fadeAtStartS: null, fadeAtEndS: null, hardRejects: [] });
  expect(c.sceneCutsS).toHaveLength(1);
  expect(Math.abs(c.sceneCutsS[0] - 4)).toBeLessThan(0.3);
});

test("checks: dark clip", async () => {
  const c = await call(page, "checks", "dark.mp4");
  expect(c.dark).toBe(true);
  expect(c.meanLuma).toBeLessThan(25);
  expect(c.hardRejects).toContain("dark");
  expect(c.blackBars).toBe(false);
});

test("checks: letterboxed landscape (black bars)", async () => {
  const c = await call(page, "checks", "letterbox.mp4");
  expect(c.portrait).toBe(true);
  expect(c.blackBars).toBe(true);
  expect(c.hardRejects).toContain("landscape");
});

test("checks: plain landscape", async () => {
  const c = await call(page, "checks", "landscape.mp4");
  expect(c.portrait).toBe(false);
  expect(c.hardRejects).toEqual(expect.arrayContaining(["landscape", "low_quality"]));
});

test("checks: 3 s fade-in", async () => {
  const c = await call(page, "checks", "fade_in.mp4");
  expect(c.fadeAtStartS).not.toBeNull();
  expect(c.fadeAtStartS).toBeGreaterThan(2);
  expect(c.fadeAtStartS).toBeLessThan(3.5);
  expect(c.fadeAtEndS).toBeNull();
  expect(c.sceneCutsS).toEqual([]);
  expect(c.hardRejects).toEqual([]);
});

test("checks: static image clip", async () => {
  const c = await call(page, "checks", "static.mp4");
  expect(c.staticShot).toBe(true);
  expect(c.hardRejects).toContain("static");
});

test("checks: low-res 640x1136", async () => {
  const c = await call(page, "checks", "lowres.mp4");
  expect(c).toMatchObject({ width: 640, height: 1136, portrait: true });
  expect(c.hardRejects).toEqual(["low_quality"]);
});

test("grabFrames + inspectSheet", async () => {
  const g = await call(page, "grab", "portrait_cut.mp4", [5, 1, 9.99]);
  expect(g.map((x: { tS: number }) => x.tS)).toEqual([5, 1, 9.99]);
  expect(g[0]).toMatchObject({ w: 1080, h: 1920 });
  const s = await call(page, "inspectSheet", "portrait_cut.mp4");
  expect(s.b64Head.startsWith("/9j/")).toBe(true); // JPEG
  expect(s.tiles.length).toBeGreaterThanOrEqual(5);
  expect(s.tiles.length).toBeLessThanOrEqual(9);
  expect(s.tiles[0].index).toBe(1);
});

test("contactSheet from cover blobs (one unreadable)", async () => {
  const s = await call(page, "coverSheet");
  expect(s.b64Head).toBe("/9j/");
  expect(s.tiles).toEqual([{ index: 1, code: "C0" }, { index: 2, code: "C1" }, { index: 3, code: "C2" }]);
  expect(s.width).toBe(3 * 256 + 4 * 4);
  expect(s.height).toBe(454 + 2 * 4);
});

const SPEC_OK = { pass: true, failures: [] };

test("cut: one 10 s segment -> spec pass, < 10 MB, ffprobe agrees", async () => {
  const r = await call(page, "cut", "portrait_cut.mp4", { segments: [{ startS: 0, endS: 10 }] }, true);
  console.log(`ENCODE_SPEED portrait_cut 10s 1080x1920->720x1280: ${(r.encodeMs / 1000).toFixed(2)} s (${r.bitrateKbps} kbps, ${(r.size / 1e6).toFixed(2)} MB)`);
  expect(r.spec).toEqual(SPEC_OK);
  expect(r.specAgain).toEqual(SPEC_OK);
  expect(r).toMatchObject({ width: 720, height: 1280, posterType: "image/jpeg" });
  expect(r.size).toBeLessThan(10 * 1024 * 1024);
  expect(r.durationS).toBeCloseTo(10, 1);
  expect(r.outProbe).toMatchObject({ width: 720, height: 1280, codec: "avc", hasAudio: false });
  expect(r.posterBytes).toBeGreaterThan(1000);
  expect(r.posterBytes).toBeLessThanOrEqual(30 * 1024);
  expect(r.progressLast).toBe(1);
  expect(r.sha).toMatch(/^[0-9a-f]{64}$/);
  // independent check with ffprobe: stream layout, fps, faststart (moov before mdat)
  const dir = mkdtempSync(join(tmpdir(), "media-web-"));
  const file = join(dir, "out.mp4");
  const bytes = Buffer.from(r.b64, "base64");
  writeFileSync(file, bytes);
  const info = JSON.parse(execFileSync(process.env.FFPROBE ?? "ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file]).toString());
  expect(info.streams).toHaveLength(1);
  expect(info.streams[0]).toMatchObject({ codec_name: "h264", width: 720, height: 1280, r_frame_rate: "30/1" });
  // Mac Chrome encodes yuv420p (limited range); Linux Chrome (software encoder) yuvj420p (full range). Both 8-bit 4:2:0.
  expect(info.streams[0].pix_fmt).toMatch(/^yuvj?420p$/);
  expect(Number(info.format.duration)).toBeCloseTo(10, 1);
  expect(bytes.indexOf("moov")).toBeLessThan(bytes.indexOf("mdat"));
});

test("cut: three segments joined (straight cuts)", async () => {
  const r = await call(page, "cut", "portrait_cut.mp4", { segments: [{ startS: 0.5, endS: 2 }, { startS: 3, endS: 5 }, { startS: 6, endS: 9 }] });
  expect(r.spec).toEqual(SPEC_OK);
  expect(r.durationS).toBeCloseTo(6.5, 1);
  expect(r.outProbe.durationS).toBeCloseTo(6.5, 1);
});

test("cut: 4:5 25 fps source -> centre crop, 30 fps", async () => {
  const r = await call(page, "cut", "four_five_25fps.mp4", { segments: [{ startS: 1, endS: 7 }] });
  expect(r.spec).toEqual(SPEC_OK);
  expect(r.outProbe.fps).toBeCloseTo(30, 0);
  expect(r.durationS).toBeCloseTo(6, 1);
});

test("cut: low-res source is not upscaled and fails spec", async () => {
  const r = await call(page, "cut", "lowres.mp4", { segments: [{ startS: 0, endS: 4 }] });
  expect(r.width).toBeLessThan(720);
  expect(r.outProbe.width).toBe(r.width);
  expect(r.spec.pass).toBe(false);
  expect(r.spec.failures.join(" ")).toMatch(/resolution/);
});

test("cut: 32 s noisy source capped < 30 s and < 10 MB", async () => {
  const r = await call(page, "cut", "long_noise.mp4", { segments: [{ startS: 0, endS: 32 }] });
  console.log(`ENCODE_SPEED long_noise 29.9s: ${(r.encodeMs / 1000).toFixed(2)} s (${r.bitrateKbps} kbps, ${(r.size / 1e6).toFixed(2)} MB)`);
  expect(r.spec).toEqual(SPEC_OK);
  expect(r.durationS).toBeLessThan(30);
  expect(r.durationS).toBeGreaterThan(29.5);
  expect(r.size).toBeLessThan(10 * 1024 * 1024);
});

test("cut: bitrate ladder steps down when over maxBytes", async () => {
  const r = await call(page, "cut", "portrait_cut.mp4", { segments: [{ startS: 0, endS: 10 }], maxBytes: 1_500_000, bitrateLadderKbps: [6000, 1000, 600] });
  expect([1000, 600]).toContain(r.bitrateKbps);
  expect(r.size).toBeLessThan(1_500_000);
});

test("cut: bad segments rejected", async () => {
  await expect(call(page, "cut", "portrait_cut.mp4", { segments: [] })).rejects.toThrow(/segments/);
  await expect(call(page, "cut", "portrait_cut.mp4", { segments: [{ startS: 20, endS: 25 }] })).rejects.toThrow(/segment/);
});
