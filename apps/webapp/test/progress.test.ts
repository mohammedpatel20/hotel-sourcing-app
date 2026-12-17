import { describe, expect, it } from "vitest";
import { parseIgHandle } from "../src/lib/format";
import { syntheticFinder } from "../src/pipeline/agents/finder";
import { explainError, hotelProgress, type OpenJob } from "../src/lib/progress";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const h = (p = {}) => ({ status: "finding" as const, clips_pending: 0, clips_approved: 0, clips_total: 0, ...p });
const job = (p: Partial<OpenJob>): OpenJob => ({ hotel_id: "h", type: "find_account", status: "queued", not_before: new Date(NOW).toISOString(), error: null, ...p });
const on = { running: true, folderReady: true };

describe("hotelProgress: one sentence, one action", () => {
  it("running job", () => {
    expect(hotelProgress(h({ status: "sourcing" }), [job({ type: "download_reel", status: "running" })], on, NOW)).toMatchObject({ step: 2, tone: "work", text: "Downloading a video from Instagram…", action: null });
  });
  it("waiting to retry says why and when", () => {
    const p = hotelProgress(h(), [job({ not_before: new Date(NOW + 125_000).toISOString(), error: "BridgeCallError: ig.profile: INTERNAL: x" })], on, NOW);
    expect(p).toMatchObject({ tone: "wait", text: "This Instagram account could not be opened. Trying again in 2m 5s.", action: "retry" });
  });
  it("logged out: a login button, no countdown", () => expect(hotelProgress(h(), [job({ not_before: new Date(NOW + 9e5).toISOString(), error: "IG_LOGGED_OUT" })], { ...on, igLoggedOut: true }, NOW)).toMatchObject({ tone: "you", action: "login" }));
  it("processing off", () => expect(hotelProgress(h(), [job({})], { ...on, running: false }, NOW).action).toBe("start"));
  it("account not found asks for it", () => expect(hotelProgress(h({ status: "not_found" }), [], on, NOW)).toMatchObject({ tone: "you", action: "account" }));
  it("failed listing asks for the account", () => expect(hotelProgress(h({ status: "listing" }), [job({ type: "list_reels", status: "failed", error: "ig.listReels: IG_NOT_FOUND" })], on, NOW)).toMatchObject({ tone: "you", action: "account" }));
  it("old clips do not hide that the account is wrong", () => expect(hotelProgress(h({ status: "listing", clips_pending: 7 }), [job({ type: "list_reels", status: "failed", error: "ig.listReels: IG_NOT_FOUND" })], on, NOW).action).toBe("account"));
  it("clips to review beat waiting jobs", () => expect(hotelProgress(h({ status: "sourcing", clips_pending: 2 }), [job({ type: "download_reel" })], on, NOW)).toMatchObject({ step: 3, action: "review", text: "2 clips ready for you to review." }));
  it("export waits for the folder", () => expect(hotelProgress(h({ status: "exporting", clips_approved: 3 }), [job({ type: "export_hotel" })], { ...on, folderReady: false }, NOW).action).toBe("folder"));
  it("approved -> export; exported -> done", () => {
    expect(hotelProgress(h({ status: "reviewing", clips_approved: 3 }), [], on, NOW).action).toBe("export");
    expect(hotelProgress(h({ status: "exported", clips_approved: 3 }), [], on, NOW)).toMatchObject({ step: 5, tone: "done", action: null });
    expect(hotelProgress(h({ status: "exported", clips_approved: 3, clips_pending: 1 }), [], on, NOW)).toMatchObject({ step: 5, tone: "done", action: "review" });
  });
  it("known errors are explained", () => {
    expect(explainError("RetryableError: IG daily budget exhausted")).toMatch(/limit/);
    expect(explainError("weird")).toBe("Something went wrong");
  });
});

describe("test-mode finder", () => {
  const find = (hotelName: string, ...c: [string, string][]) => syntheticFinder({ hotelName, city: null, country: null, igHint: null, candidates: c.map(([handle, fullName]) => ({ handle, fullName })) }).handle;
  it("takes only a clear name match, never the first stranger", () => {
    expect(find("Hotel Central Continental", ["shridhama_kn", "Shri Dhama"], ["central_continental", "Hotel Central Continental Interlaken"])).toBe("central_continental");
    expect(find("Hotel Central Continental", ["shridhama_kn", "Shri Dhama"])).toBeNull();
    expect(find("Hotel Central Continental")).toBeNull();
  });
});

describe("parseIgHandle", () => {
  it("accepts names and links, rejects the rest", () => {
    for (const s of ["hotelmi", " @hotelmi ", "https://www.instagram.com/hotelmi/?hl=en", "instagram.com/hotelmi"]) expect(parseIgHandle(s)).toBe("hotelmi");
    for (const s of ["", null, "Hotel Mi", "https://www.instagram.com/reel/ABC/", "https://example.com/x", "www.instagram.com"]) expect(parseIgHandle(s)).toBeNull();
  });
});
