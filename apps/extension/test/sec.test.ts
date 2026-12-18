// SEC-FIX (wave1-review L7, L8, M4): URL guards and re-export cleanup.
import { describe, expect, it } from "vitest";
import { isIgCdnUrl, isIgUrl } from "../src/config";
import { staleExportFiles } from "../src/lib/export-clean";

describe("isIgUrl (L8)", () => {
  it("accepts only the exact Instagram https origin", () => {
    expect(isIgUrl("https://www.instagram.com/reels/abc/")).toBe(true);
    expect(isIgUrl("https://www.instagram.com.evil.example/")).toBe(false);
    expect(isIgUrl("http://www.instagram.com/")).toBe(false);
    expect(isIgUrl("https://www.instagram.com:8443/")).toBe(false);
    expect(isIgUrl(undefined)).toBe(false);
    expect(isIgUrl("not a url")).toBe(false);
  });
});

describe("isIgCdnUrl (L7)", () => {
  it("accepts https Instagram CDN hosts only", () => {
    expect(isIgCdnUrl("https://scontent-sin6-1.cdninstagram.com/v/t51/x.jpg?a=1")).toBe(true);
    expect(isIgCdnUrl("https://video.fxx1-1.fna.fbcdn.net/o1/v.mp4")).toBe(true);
    expect(isIgCdnUrl("http://scontent.cdninstagram.com/x.jpg")).toBe(false);
    expect(isIgCdnUrl("https://cdninstagram.com.evil.example/x.jpg")).toBe(false);
    expect(isIgCdnUrl("https://evilcdninstagram.com/x.jpg")).toBe(false);
    expect(isIgCdnUrl("https://localhost/x.jpg")).toBe(false);
    expect(isIgCdnUrl("https://192.168.1.1/x.jpg")).toBe(false);
    expect(isIgCdnUrl("https://u:p@a.cdninstagram.com/x.jpg")).toBe(false);
    expect(isIgCdnUrl("https://a.cdninstagram.com:444/x.jpg")).toBe(false);
    expect(isIgCdnUrl("file:///etc/passwd")).toBe(false);
  });
});

describe("staleExportFiles (M4)", () => {
  it("removes only .mp4 files not in the new export", () => {
    const entries = [
      { name: "H_Rooms_01.mp4", kind: "file" as const },
      { name: "H_Rooms_02.MP4", kind: "file" as const },
      { name: "submission.csv", kind: "file" as const },
      { name: "notes.txt", kind: "file" as const },
      { name: "old.mp4", kind: "directory" as const },
    ];
    expect(staleExportFiles(entries, ["H_Rooms_01.mp4"])).toEqual(["H_Rooms_02.MP4"]);
    expect(staleExportFiles([], ["a.mp4"])).toEqual([]);
  });
});
