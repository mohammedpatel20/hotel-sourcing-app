import { readFileSync } from "node:fs";
import { join } from "node:path";
import { IgCandidate, IgReel } from "@hsa/ig-bridge";
import { describe, expect, it } from "vitest";
import { BridgeFailure } from "../src/errors";
import { handlesFromHrefs, pickWebsite } from "../src/web/parse";
import {
  classifyIgResponse, handleFromIgHref, igJson, parseClipsPage, parseCount, parseDashManifest, parseMediaInfo,
  parsePortalCards, parseProfileHtml, parseTopsearch, parseWebProfileInfo, pickBestEfgTrack, reelsFromGridHrefs, shortcodeToPk,
  candidatesFromSearchLinks, parseProfilePage,
} from "../src/ig/parse";

const fx = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");
const json = (name: string) => JSON.parse(fx(name)) as Record<string, unknown>;
const ok = (text: string, url = "https://www.instagram.com/api/v1/x/") => ({ status: 200, url, text });
const codeOf = (fn: () => unknown) => {
  try { fn(); } catch (e) { return (e as BridgeFailure).code; }
  return "no error";
};

describe("classifyIgResponse / igJson", () => {
  it("maps statuses and redirects to bridge codes", () => {
    expect(classifyIgResponse({ status: 429, url: "https://www.instagram.com/api/v1/x/", text: "" })?.code).toBe("IG_RATE_LIMITED");
    expect(classifyIgResponse({ status: 200, url: "https://www.instagram.com/accounts/login/?next=%2Fapi", text: "<html>" })?.code).toBe("IG_LOGGED_OUT");
    expect(classifyIgResponse({ status: 200, url: "https://www.instagram.com/challenge/action/AXG/", text: "<html>" })?.code).toBe("IG_CHALLENGE");
    // ambiguous (ended session or retired endpoint; seen live 2026-12-11): 404, the page itself decides
    expect(classifyIgResponse({ status: 404, url: "https://www.instagram.com/api/v1/users/web_profile_info/", text: '<!DOCTYPE html> <html lang="None" class="no-js not-logged-in "> <head>' })?.code).toBe("IG_NOT_FOUND");
    expect(classifyIgResponse({ status: 404, url: "https://www.instagram.com/api/v1/x/", text: "<!DOCTYPE html><html class=\"_9dls\">" })?.code).toBe("IG_NOT_FOUND");
    expect(classifyIgResponse({ status: 400, url: "https://www.instagram.com/api/v1/x/", text: '{"message":"challenge_required","challenge":{"url":"/challenge/"},"status":"fail"}' })?.code).toBe("IG_CHALLENGE");
    expect(classifyIgResponse({ status: 400, url: "https://www.instagram.com/api/v1/x/", text: '{"message":"Please wait a few minutes before you try again.","status":"fail"}' })?.code).toBe("IG_RATE_LIMITED");
    expect(classifyIgResponse({ status: 401, url: "https://www.instagram.com/api/v1/x/", text: '{"message":"login_required"}' })?.code).toBe("IG_LOGGED_OUT");
    expect(classifyIgResponse({ status: 404, url: "https://www.instagram.com/api/v1/x/", text: "" })?.code).toBe("IG_NOT_FOUND");
    expect(classifyIgResponse({ status: 503, url: "https://www.instagram.com/api/v1/x/", text: "" })?.code).toBe("INTERNAL");
    expect(classifyIgResponse(ok(fx("topsearch.json")))).toBeNull();
  });

  it("does not treat caption text in a 200 body as an error", () => {
    expect(classifyIgResponse(ok('{"items":[{"caption":{"text":"no rate limit on fun, challenge_required lol"}}]}'))).toBeNull();
  });

  it("challenge/rate-limit failures carry the 3 h breaker hint", () => {
    const f = classifyIgResponse({ status: 429, url: "https://www.instagram.com/", text: "" })!;
    expect(f).toBeInstanceOf(BridgeFailure);
    expect(f.retryable).toBe(true);
    expect(f.retryAfterS).toBe(10800);
  });

  it("igJson: HTML instead of JSON is PARSE_FAILED, status fail messages are classified", () => {
    expect(codeOf(() => igJson(ok("<!DOCTYPE html><html></html>")))).toBe("PARSE_FAILED");
    expect(codeOf(() => igJson(ok('{"message":"feedback_required","spam":true,"status":"fail"}')))).toBe("IG_RATE_LIMITED");
    expect(codeOf(() => igJson(ok('{"message":"checkpoint_required","status":"fail"}')))).toBe("IG_CHALLENGE");
    expect(codeOf(() => igJson(ok('{"message":"login_required","status":"fail"}')))).toBe("IG_LOGGED_OUT");
  });
});

describe("search", () => {
  it("parses topsearch users into contract candidates, dropping invalid handles", () => {
    const c = parseTopsearch(igJson(ok(fx("topsearch.json"))));
    expect(c.map((x) => x.username)).toEqual(["azure_bay_resort", "azurebay.dining", "azure.bay.private"]);
    for (const x of c) expect(IgCandidate.safeParse(x).success).toBe(true);
    expect(c[0]).toMatchObject({ fullName: "Azure Bay Resort & Spa", isVerified: true, followers: null, isPrivate: false });
    expect(c[1]!.followers).toBe(3210);
    expect(c[2]).toMatchObject({ isPrivate: true, fullName: null });
  });
  it("missing users array is PARSE_FAILED", () => {
    expect(codeOf(() => parseTopsearch({ status: "ok" }))).toBe("PARSE_FAILED");
  });

  it("parses the flat users/search shape too", () => {
    const c = parseTopsearch({ users: [{ username: "hotel_one", full_name: "Hotel One", is_private: false, follower_count: 1200 }, { pk: 1 }] });
    expect(c.map((x) => x.username)).toEqual(["hotel_one"]);
    expect(c[0]!.followers).toBe(1200);
  });
});

describe("profile", () => {
  it("parses web_profile_info", () => {
    const p = parseWebProfileInfo(json("web_profile_info.json"));
    expect(p.userId).toBe("1234567890");
    expect(p.profile).toMatchObject({
      username: "azure_bay_resort", fullName: "Azure Bay Resort & Spa", isVerified: true, followers: 12456,
      externalUrl: "https://azurebay.example/", isPrivate: false, reelCount: null,
    });
    expect(p.profile.bio).toContain("Andaman coast");
    expect(p.profile.recentCaptions).toEqual(["Golden hour from the infinity pool 🌅 #azurebay", "Breakfast by the sea"]);
  });
  it("user null is IG_NOT_FOUND (not retryable)", () => {
    let err: BridgeFailure | null = null;
    try { parseWebProfileInfo({ data: { user: null }, status: "ok" }); } catch (e) { err = e as BridgeFailure; }
    expect(err?.code).toBe("IG_NOT_FOUND");
    expect(err?.retryable).toBe(false);
  });
  it("falls back to og meta of the profile HTML", () => {
    const p = parseProfileHtml(fx("profile.html"), "azure_bay_resort");
    expect(p.profile).toMatchObject({ username: "azure_bay_resort", fullName: "Azure Bay Resort & Spa", followers: 12000, isVerified: true, isPrivate: false });
    expect(p.userId).toBe("1234567890");
    expect(codeOf(() => parseProfileHtml(fx("profile_missing.html"), "nope"))).toBe("IG_NOT_FOUND");
    expect(codeOf(() => parseProfileHtml("<html><head></head></html>", "x"))).toBe("PARSE_FAILED");
  });
  it("parses follower counts", () => {
    expect(parseCount("1,234")).toBe(1234);
    expect(parseCount("12.5K")).toBe(12500);
    expect(parseCount("1.2M")).toBe(1200000);
    expect(parseCount("1,2M")).toBe(1200000);
    expect(parseCount("987")).toBe(987);
    expect(parseCount("x")).toBeNull();
  });
});

describe("reels", () => {
  it("parses a clips/user page", () => {
    const page = parseClipsPage(json("clips_user_page1.json"));
    expect(page.more).toBe(true);
    expect(page.nextMaxId).toBe("QVFCa2xxY2V5TmZB");
    expect(page.reels).toHaveLength(2);
    for (const r of page.reels) expect(IgReel.safeParse(r).success).toBe(true);
    expect(page.reels[0]).toEqual({
      code: "DTSmK8LjDqL",
      url: "https://www.instagram.com/reel/DTSmK8LjDqL/",
      coverUrl: "https://scontent-sin6-2.cdninstagram.com/v/t51.2885-15/a_n.jpg?stp=dst-jpg_e15_p640x640&oh=00_A2&oe=6760A1B2",
      caption: "Golden hour from the infinity pool 🌅 #azurebay",
      durationS: 14.233,
      takenAt: "2025-12-05T16:00:00.000Z",
      views: 15800,
    });
    expect(page.reels[1]).toMatchObject({ code: "DTRk9Lm0aBc", caption: null, views: 2300 });
    const last = parseClipsPage(json("clips_user_last.json"));
    expect(last).toEqual({ reels: [], nextMaxId: null, more: false });
  });
  it("grid fallback dedupes and limits", () => {
    const r = reelsFromGridHrefs(["/azure_bay_resort/reel/AAA111/", "/reel/AAA111/", "/p/BBB222/", "/explore/", "/reel/CCC333/"].map((href) => ({ href, cover: "https://x.cdninstagram.com/a.jpg" })), 2);
    expect(r[0]!.coverUrl).toBe("https://x.cdninstagram.com/a.jpg");
    expect(r.map((x) => x.code)).toEqual(["AAA111", "BBB222"]);
    expect(r[0]!.url).toBe("https://www.instagram.com/reel/AAA111/");
  });
});

describe("page fallbacks", () => {
  it("search box links -> candidates", () => {
    const c = candidatesFromSearchLinks([
      { href: "/hotelmi/", text: "hotelmi\nVerified\nHotel Mi Singapore • 12.3K followers", verified: true },
      { href: "/explore/", text: "Explore", verified: false },
      { href: "/hotelmi/", text: "hotelmi", verified: false },
    ]);
    expect(c).toEqual([expect.objectContaining({ username: "hotelmi", fullName: "Hotel Mi Singapore", followers: 12300, isVerified: true })]);
  });
  it("profile page title", () => {
    const p = parseProfilePage({ title: "(2) Hotel Mi (@hotelmi) • Instagram photos and videos", header: "hotelmi\n1,234 followers", html: '"profile_id":"42"' }, "HotelMi");
    expect(p).toMatchObject({ userId: "42", profile: { username: "hotelmi", fullName: "Hotel Mi", followers: 1234, isPrivate: false } });
    expect(codeOf(() => parseProfilePage({ title: "Instagram", header: "Sorry, this page isn't available.", html: "" }, "x"))).toBe("IG_NOT_FOUND");
    expect(codeOf(() => parseProfilePage({ title: "Instagram", header: "", html: "" }, "x"))).toBe("PARSE_FAILED");
  });
});

describe("download", () => {
  it("shortcode -> pk", () => {
    expect(shortcodeToPk("B")).toBe("1");
    expect(shortcodeToPk("BA")).toBe("64");
    expect(shortcodeToPk("_")).toBe("63");
    expect(shortcodeToPk("DTSmK8LjDqL")).toBe(shortcodeToPk("DTSmK8LjDqLxyzPRIVATE"));
    expect(BigInt(shortcodeToPk("DTSmK8LjDqL")) > 3_000_000_000_000_000_000n).toBe(true);
  });
  it("parses DASH representations (video only, entities decoded)", () => {
    const info = json("media_info.json") as { items: { video_dash_manifest: string }[] };
    const t = parseDashManifest(info.items[0]!.video_dash_manifest);
    expect(t.map((x) => [x.width, x.height])).toEqual([[1080, 1920], [720, 1280]]);
    expect(t[0]!.url).toContain("_nc_cat=1&efg=");
    expect(t[0]!.url).not.toContain("&amp;");
  });
  it("picks the highest resolution track from media info", () => {
    const m = parseMediaInfo(json("media_info.json"));
    expect(m.best).toMatchObject({ width: 1080, height: 1920, source: "dash" });
    expect(m.durationS).toBe(14.233);
    const noDash = json("media_info.json") as { items: Record<string, unknown>[] };
    delete noDash.items[0]!.video_dash_manifest;
    expect(parseMediaInfo(noDash).best).toMatchObject({ width: 720, source: "progressive" });
  });
  it("photo posts are IG_NOT_FOUND, empty items PARSE_FAILED", () => {
    expect(codeOf(() => parseMediaInfo(json("media_info_photo.json")))).toBe("IG_NOT_FOUND");
    expect(codeOf(() => parseMediaInfo({ items: [] }))).toBe("PARSE_FAILED");
  });
  it("efg fallback: best video track, skips audio/ads/other durations, strips byte ranges", () => {
    const efg = (o: object) => encodeURIComponent(Buffer.from(JSON.stringify(o)).toString("base64"));
    const base = "https://scontent-sin6-2.cdninstagram.com/o1/v/t2/f2/m78";
    const urls = [
      `${base}/v720.mp4?efg=${efg({ vencode_tag: "dash_h264-basic-gen2_720p", duration_s: 14, bitrate: 1300000 })}&bytestart=0&byteend=9999`,
      `${base}/v1080.mp4?efg=${efg({ vencode_tag: "dash_h264-basic-gen2_1080p", duration_s: 14, bitrate: 2800000 })}&bytestart=0&byteend=9999`,
      `${base}/v1080b.mp4?efg=${efg({ vencode_tag: "dash_h264-basic-gen2_1080p", duration_s: 14, bitrate: 2800000 })}&bytestart=10000&byteend=20000`,
      `${base}/audio.mp4?efg=${efg({ vencode_tag: "dash_ln_heaac_vbr3_audio", duration_s: 14 })}`,
      `${base}/ad.mp4?efg=${efg({ vencode_tag: "xpv.ad.1080p", duration_s: 14 })}`,
      `${base}/other.mp4?efg=${efg({ vencode_tag: "dash_1440p", duration_s: 45 })}`,
      "https://www.instagram.com/static/bundle.js",
    ];
    const best = pickBestEfgTrack(urls, 14.2, (s) => Buffer.from(s, "base64").toString("utf8"));
    expect(best?.height).toBe(1080);
    expect(best?.url).toMatch(/v1080b?\.mp4\?efg=/);
    expect(best?.url).not.toContain("bytestart");
    expect(pickBestEfgTrack([], null)).toBeNull();
  });
});

describe("portal", () => {
  it("extracts handles from instagram links", () => {
    expect(handleFromIgHref("https://www.instagram.com/azure_bay_resort/?hl=en")).toBe("azure_bay_resort");
    expect(handleFromIgHref("https://instagram.com/loftgroup")).toBe("loftgroup");
    expect(handleFromIgHref("https://www.instagram.com/p/DTSmK8LjDqL/")).toBeNull();
    expect(handleFromIgHref("https://example.com/x")).toBeNull();
  });
  it("turns scraped cards into import rows (hotel IG beats chain IG, dedupe by id)", () => {
    const rows = parsePortalCards(JSON.parse(fx("portal_cards.json")));
    expect(rows).toEqual([
      { portalId: "H001", name: "Azure Bay Resort & Spa", city: "Krabi", country: "Thailand", igHint: "azure_bay_resort" },
      { portalId: "H002", name: "City Loft Hotel", city: "Lisbon", country: "Portugal", igHint: "loftgroup" },
      { portalId: "H003", name: "Mountain Lodge Zermatt", city: null, country: null, igHint: null },
      { portalId: "H004", name: "Harbour View Inn", city: "Hobart", country: "Australia", igHint: null },
    ]);
  });
});

describe("hotel website lookup", () => {
  it("picks the hotel's own website, never a booking site", () => {
    const r = [
      { href: "https://www.booking.com/hotel/ch/central-continental.html", text: "Hotel Central Continental - Booking.com" },
      { href: "https://www.tripadvisor.com/Hotel_Review-x", text: "Central Continental" },
      { href: "https://www.hotel-central-continental.ch/en/rooms", text: "Hotel Central Continental Interlaken" },
    ];
    expect(pickWebsite(null, r, "Hotel Central Continental")).toBe("https://www.hotel-central-continental.ch/");
    expect(pickWebsite("https://central.example/?utm=1", r, "Hotel Central Continental")).toBe("https://central.example/");
    expect(pickWebsite("https://www.booking.com/x", r.slice(0, 2), "Hotel Central Continental")).toBeNull();
    expect(pickWebsite(null, [{ href: "https://www.someblog.com/best", text: "Top 10 hotels" }], "Hotel Central Continental")).toBeNull();
  });
  it("reads account handles from links", () => {
    expect(handlesFromHrefs(["https://www.instagram.com/hotelcentral/", "http://instagram.com/HotelCentral?hl=en", "https://www.instagram.com/p/ABC/", "https://www.instagram.com/reel/XYZ/", "https://instagram.com/explore/"]))
      .toEqual(["hotelcentral"]);
  });
});
