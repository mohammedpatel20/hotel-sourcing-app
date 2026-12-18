import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pino from "pino";
import {
  DEFAULT_LISTING_FILE,
  FixtureInstagramSource,
  IgBudgetExceededError,
  IgChallengeError,
  IgError,
  IgNotFoundError,
  IgRateLimitError,
  IgThrottle,
  mapIgError,
  sanitize,
  toListing,
  type InstagramSource,
} from "../src/instagram/index";
import { FatalError, RetryableError, type Db } from "../src/jobs/index";

const silent = pino({ level: "silent" });
const repoFixtures = fileURLToPath(new URL("../../../fixtures", import.meta.url));

describe("mapIgError (stderr -> error)", () => {
  const cases: Array<[string, string, new (...a: never[]) => IgError]> = [
    ["instaloader", "JSON Query to graphql/query: 429 Too Many Requests", IgRateLimitError],
    ["instaloader", 'Please wait a few minutes before you try again.', IgRateLimitError],
    ["yt-dlp", "ERROR: [Instagram] abc: HTTP Error 429: Too Many Requests", IgRateLimitError],
    ["instaloader", "Fatal error: checkpoint_required challenge", IgChallengeError],
    ["instaloader", "Login error: login required", IgChallengeError],
    ["yt-dlp", "ERROR: [Instagram] abc: Requested content is not available, rate-limit reached or login required", IgRateLimitError],
    ["yt-dlp", "ERROR: [Instagram] abc: login required. Use --cookies-from-browser", IgChallengeError],
    ["instaloader", "Redirected to login page. Use --login or --load-cookies.", IgChallengeError],
    ["instaloader", 'Profile "nosuchhotel" does not exist.', IgNotFoundError],
    ["yt-dlp", "ERROR: [Instagram] xyz: HTTP Error 404: Not Found", IgNotFoundError],
    ["yt-dlp", "ERROR: [Instagram] xyz: This content isn't available", IgNotFoundError],
    ["yt-dlp", "ERROR: Unable to download webpage: <urlopen error timed out>", IgError],
  ];
  it.each(cases)("%s: %s", (tool, stderr, cls) => {
    const e = mapIgError(tool, stderr);
    expect(e).toBeInstanceOf(cls);
    if (cls === IgError) {
      expect(e).not.toBeInstanceOf(IgRateLimitError);
      expect(e).not.toBeInstanceOf(IgChallengeError);
      expect(e).not.toBeInstanceOf(IgNotFoundError);
    }
    expect(e.message.startsWith(tool)).toBe(true);
  });
  it("never leaks cookies into messages", () => {
    const e = mapIgError("yt-dlp", "ERROR: login required\nCookie: sessionid=SECRET123; csrftoken=abc");
    expect(e.message).not.toContain("SECRET123");
    expect(sanitize("sessionid=SECRET; x")).not.toContain("SECRET");
  });
});

describe("toListing", () => {
  it("parses instaloader graphql node", () => {
    const l = toListing({
      node: {
        shortcode: "C1abc",
        display_url: "https://cdn/x.jpg",
        video_duration: 9.5,
        taken_at_timestamp: 1_700_000_000,
        edge_media_to_caption: { edges: [{ node: { text: "Rooftop views" } }] },
      },
    });
    expect(l).toEqual({
      code: "C1abc",
      url: "https://www.instagram.com/reel/C1abc/",
      coverUrl: "https://cdn/x.jpg",
      caption: "Rooftop views",
      durationS: 9.5,
      takenAt: new Date(1_700_000_000_000).toISOString(),
    });
  });
  it("parses a yt-dlp flat entry", () => {
    expect(toListing({ id: "C2", description: "hi", duration: 7, timestamp: 1_700_000_000, thumbnails: [{ url: "a" }, { url: "b" }] }))
      .toMatchObject({ code: "C2", caption: "hi", durationS: 7, coverUrl: "b" });
  });
});

describe("FixtureInstagramSource", () => {
  let dir = "";
  const reel = (code: string, takenAt: string) => ({ code, url: `https://www.instagram.com/reel/${code}/`, coverUrl: null, caption: code, durationS: 6, takenAt });
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "hsa-fx-"));
    await mkdir(join(dir, "ig"), { recursive: true });
    await writeFile(
      join(dir, "ig", "testhotel.json"),
      JSON.stringify({ handle: "testhotel", reels: [reel("FXold", "2026-01-01T00:00:00Z"), reel("FXnew", "2026-06-01T00:00:00Z"), reel("FXmid", "2026-03-01T00:00:00Z")] }),
    );
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("lists newest first with limit and generates file:// covers", async () => {
    const src = new FixtureInstagramSource(dir);
    const reels = await src.listReels("@testhotel", 2);
    expect(reels.map((r) => r.code)).toEqual(["FXnew", "FXmid"]);
    expect(reels[0]!.coverUrl).toMatch(/^file:\/\/.*FXnew\.jpg$/);
  }, 30_000);

  it("downloads a synthetic vertical clip when the mp4 is missing", async () => {
    const src = new FixtureInstagramSource(dir);
    const dest = join(dir, "out", "x.mp4");
    const d = await src.downloadReel("FXold", dest);
    expect(d).toMatchObject({ path: dest, width: 720, height: 1280 });
    expect(d.durationS).toBeGreaterThanOrEqual(6);
    expect(d.durationS).toBeLessThanOrEqual(12);
  }, 30_000);

  it("unknown handle -> IgNotFoundError when there is no default listing", async () => {
    await expect(new FixtureInstagramSource(dir).listReels("nobody", 5)).rejects.toBeInstanceOf(IgNotFoundError);
  });

  it("unknown handle falls back to default-listing.json (P3.1b); invalid handle stays not found", async () => {
    await writeFile(join(dir, "ig", DEFAULT_LISTING_FILE), JSON.stringify({ handle: "default", reels: [reel("FXdef", "2026-02-01T00:00:00Z")] }));
    try {
      const src = new FixtureInstagramSource(dir);
      expect((await src.readListing("invented_by_finder")).reels.map((r) => r.code)).toEqual(["FXdef"]);
      expect((await src.readListing("testhotel")).handle).toBe("testhotel");
      await expect(src.readListing("../etc")).rejects.toBeInstanceOf(IgNotFoundError);
    } finally {
      await rm(join(dir, "ig", DEFAULT_LISTING_FILE));
    }
  });

  it("repo fixtures: 3 go hotels with 15-25 reels each", async () => {
    const src = new FixtureInstagramSource(repoFixtures);
    for (const h of ["hotelmi", "restdetailhuahin", "shibuya_excel_hotel_tokyu"]) {
      const l = await src.readListing(h);
      expect(l.reels.length).toBeGreaterThanOrEqual(15);
      expect(l.reels.length).toBeLessThanOrEqual(25);
      expect(new Set(l.reels.map((r) => r.code)).size).toBe(l.reels.length);
    }
  });
});

/** In-memory runners/events tables + pause_runner_jobs RPC. */
function fakeDb(initial?: Record<string, unknown>) {
  const state = {
    runner: initial ? { ...initial } : (null as Record<string, unknown> | null),
    events: [] as Array<Record<string, unknown>>,
    pauses: [] as Array<Record<string, unknown>>,
  };
  const ok = (data: unknown = null) => Promise.resolve({ data, error: null });
  const db = {
    from(table: string) {
      if (table === "events") return { insert: (row: Record<string, unknown>) => (state.events.push(row), ok()) };
      return {
        select: () => ({ eq: () => ({ maybeSingle: () => ok(state.runner ? { ...state.runner } : null) }) }),
        upsert: (row: Record<string, unknown>) => ((state.runner = { ...(state.runner ?? {}), ...row }), ok()),
        update: (patch: Record<string, unknown>) => ({ eq: () => ((state.runner = { ...(state.runner ?? {}), ...patch }), ok()) }),
      };
    },
    rpc: (name: string, args: Record<string, unknown>) => {
      if (name === "pause_runner_jobs") state.pauses.push(args);
      return ok(4);
    },
  };
  return { db: db as unknown as Db, state };
}

function clock(start = "2026-12-06T10:00:00Z") {
  let t = new Date(start).getTime();
  const sleeps: number[] = [];
  return {
    now: () => new Date(t),
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    advance: (ms: number) => (t += ms),
    sleeps,
  };
}

describe("IgThrottle", () => {
  const mk = (db: Db, c: ReturnType<typeof clock>, extra = {}) =>
    new IgThrottle({ supabase: db, runnerId: "ig-test", log: silent, minDelayMs: 3000, maxDelayMs: 6000, dailyBudget: 3, now: c.now, sleep: c.sleep, random: () => 0.5, ...extra });

  it("waits a random min..max gap between requests (not before the first)", async () => {
    const { db } = fakeDb();
    const c = clock();
    const t = mk(db, c);
    await t.beforeRequest();
    expect(c.sleeps).toEqual([]);
    c.advance(1000);
    await t.beforeRequest();
    expect(c.sleeps).toEqual([3500]); // 3000 + 0.5 * 3000 - 1000 elapsed
    c.advance(10_000);
    await t.beforeRequest();
    expect(c.sleeps).toEqual([3500]); // gap already passed
  });

  it("counts the daily budget, blocks at the limit and resets on a new UTC day", async () => {
    const { db, state } = fakeDb();
    const c = clock("2026-12-06T22:00:00Z");
    const t = mk(db, c, { minDelayMs: 0, maxDelayMs: 0 });
    for (let i = 0; i < 3; i++) await t.beforeRequest();
    expect(state.runner).toMatchObject({ requests_today: 3, budget_date: "2026-12-06" });
    expect(await t.gate()).toBe(false);
    const err = await t.beforeRequest().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IgBudgetExceededError);
    const jobErr = t.toJobError(err) as RetryableError;
    expect(jobErr).toBeInstanceOf(RetryableError);
    expect(jobErr.delayS).toBe(2 * 3600); // until UTC midnight
    c.advance(2 * 3600 * 1000 + 1);
    expect(await t.gate()).toBe(true);
    await t.beforeRequest();
    expect(state.runner).toMatchObject({ requests_today: 1, budget_date: "2026-12-07" });
  });

  it("challenge trips the breaker: jobs paused 3 h, runner paused, event, retry after the pause", async () => {
    const { db, state } = fakeDb();
    const c = clock();
    const t = mk(db, c);
    const bad: InstagramSource = {
      listReels: async () => {
        throw new IgChallengeError("checkpoint_required");
      },
      downloadReel: async () => {
        throw new Error("unused");
      },
    };
    const err = (await t.wrap(bad).listReels("x", 5).catch((e: unknown) => e)) as RetryableError;
    expect(err).toBeInstanceOf(RetryableError);
    expect(err.delayS).toBe(3 * 3600);
    expect(err.keepAttempt).toBe(true); // P3.1f: breaker requeue does not consume an attempt
    const until = "2026-12-06T13:00:00.000Z";
    expect(state.pauses).toEqual([{ p_runner: "local", p_until: until }]);
    expect(state.runner).toMatchObject({ status: "paused", paused_until: until });
    expect(state.events[0]).toMatchObject({ entity: "runner", entity_id: "ig-test", kind: "runner_paused" });
    expect(await t.gate()).toBe(false);
    c.advance(3 * 3600 * 1000 + 1);
    expect(await t.gate()).toBe(true);
    expect(state.runner).toMatchObject({ status: "online", paused_until: null });
    expect(state.events.at(-1)).toMatchObject({ kind: "runner_resumed" });
  });

  it("rate limit trips the breaker too; not-found is fatal; other IG errors retry", async () => {
    const { db, state } = fakeDb();
    const t = mk(db, clock(), { minDelayMs: 0, maxDelayMs: 0 });
    const src = (e: Error): InstagramSource => ({ listReels: async () => Promise.reject(e), downloadReel: async () => Promise.reject(e) });
    await expect(t.wrap(src(new IgRateLimitError("429"))).downloadReel("a", "/tmp/x")).rejects.toBeInstanceOf(RetryableError);
    expect(state.pauses).toHaveLength(1);
    await expect(t.wrap(src(new IgNotFoundError("gone"))).listReels("a", 1)).rejects.toBeInstanceOf(FatalError);
    await expect(t.wrap(src(new IgError("timeout"))).listReels("a", 1)).rejects.toBeInstanceOf(RetryableError);
    expect(state.pauses).toHaveLength(1);
  });
});
