import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkSpec, coverGrid, encode, ffmpeg, probe, sampleFrames, SpecError, trim } from "../src/media";

let dir: string;
let vertical: string;
let landscape: string;
let small: string;

async function testsrc(out: string, size: string, seconds: number, audio = false) {
  const a = audio ? ["-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`] : [];
  await ffmpeg([
    "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=30:duration=${seconds}`, ...a,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", ...(audio ? ["-c:a", "aac", "-shortest"] : []), out,
  ]);
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "hsa-media-"));
  vertical = join(dir, "vertical.mp4");
  landscape = join(dir, "landscape.mp4");
  small = join(dir, "small.mp4");
  await Promise.all([
    testsrc(vertical, "720x1280", 12, true),
    testsrc(landscape, "1280x720", 4),
    testsrc(small, "360x640", 3),
  ]);
}, 120_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8;

describe("media", () => {
  it("probe reads dimensions, duration, audio", async () => {
    const p = await probe(vertical);
    expect(p.width).toBe(720);
    expect(p.height).toBe(1280);
    expect(p.durationS).toBeGreaterThan(11.5);
    expect(p.hasAudio).toBe(true);
    expect(p.codec).toBe("h264");
  });

  it("coverGrid makes one labelled jpeg; bad images become blank tiles", async () => {
    const cover = join(dir, "cover.jpg");
    await ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=540x960", "-frames:v", "1", cover]);
    const bad = join(dir, "bad.jpg");
    await writeFile(bad, "not an image");
    const sheet = await coverGrid([cover, cover, bad, cover], 3, 128);
    expect(isJpeg(sheet)).toBe(true);
    const out = join(dir, "grid.jpg");
    await writeFile(out, sheet);
    const p = await probe(out);
    // 3 cols x 2 rows of 128x228 + 4px gaps
    expect(p.width).toBe(3 * 128 + 4 * 4);
    expect(p.height).toBe(2 * 228 + 3 * 4);
  }, 60_000);

  it("sampleFrames returns a sheet and timestamps per pct", async () => {
    const r = await sampleFrames(vertical, [0, 50, 100], 192);
    expect(isJpeg(r.sheet)).toBe(true);
    expect(r.timesS).toHaveLength(3);
    expect(r.timesS[0]).toBe(0);
    expect(r.timesS[1]).toBe(6);
    expect(r.timesS[2]).toBeLessThan(12);
  }, 60_000);

  it("trim with 2 segments + encode passes checkSpec (silent, 9:16, < 30 s)", async () => {
    const out = join(dir, "clip.mp4");
    const r = await encode(vertical, out, [{ start: 1, end: 4 }, { start: 6, end: 10 }]);
    expect(r.crf).toBe(22);
    expect(r.durationS).toBeGreaterThan(6.5);
    expect(r.durationS).toBeLessThan(7.5);
    const spec = await checkSpec(out);
    expect(spec.problems).toEqual([]);
    expect(spec.ok).toBe(true);
  }, 120_000);

  it("rejects landscape source with SpecError (no crop)", async () => {
    await expect(encode(landscape, join(dir, "l.mp4"))).rejects.toBeInstanceOf(SpecError);
    await expect(trim(landscape, [{ start: 0, end: 2 }], join(dir, "l2.mp4"))).rejects.toMatchObject({ code: "landscape" });
  });

  it("rejects low-res source and bad segments", async () => {
    await expect(encode(small, join(dir, "s.mp4"))).rejects.toMatchObject({ code: "low_quality" });
    const bad = [{ start: 0, end: 2 }, { start: 3, end: 5 }, { start: 6, end: 8 }];
    await expect(trim(vertical, bad, join(dir, "x.mp4"))).rejects.toMatchObject({ code: "cuts" });
    await expect(trim(vertical, [{ start: 3, end: 5 }, { start: 4, end: 6 }], join(dir, "x.mp4"))).rejects.toMatchObject({ code: "cuts" });
  });

  it("checkSpec flags landscape, audio, short side", async () => {
    const r = await checkSpec(vertical);
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toContain("audio");
    const l = await checkSpec(landscape);
    expect(l.problems.some((p) => p.includes("9:16") || p.includes("resolution"))).toBe(true);
  });
});
