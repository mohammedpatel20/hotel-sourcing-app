import { describe, expect, it } from "vitest";
import { DownloadReelPayload, IgCode, IgHandle, ListReelsPayload } from "../src/schemas/jobs";

describe("IG handle / code validation (REV Gate 2)", () => {
  it("rejects flags, path separators and traversal", () => {
    for (const bad of ["-o", "--exec=x", "../x", "a/b", "a b", "", ".hidden", "x".repeat(31)]) {
      expect(IgHandle.safeParse(bad).success, bad).toBe(false);
    }
    for (const bad of ["../../etc", "a/b", "%(title)s", "", "x".repeat(65)]) {
      expect(IgCode.safeParse(bad).success, bad).toBe(false);
    }
  });
  it("accepts real handles and shortcodes", () => {
    expect(IgHandle.safeParse("glam.milano_official").success).toBe(true);
    expect(IgCode.safeParse("C-x_9AbC").success).toBe(true);
  });
  it("is enforced in job payloads", () => {
    const hotelId = "00000000-0000-4000-8000-000000000001";
    expect(ListReelsPayload.safeParse({ hotelId, handle: "--cookies" }).success).toBe(false);
    expect(DownloadReelPayload.safeParse({ hotelId, reelId: hotelId, igCode: "../x", category: "Views", slot: 1 }).success).toBe(false);
  });
});
