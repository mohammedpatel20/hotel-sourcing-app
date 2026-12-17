// SEC-FIX (wave1-review): CSV formula escaping, filename trimming, log redaction, poster src, IG budget estimate,
// lease loss aborts the handler.
import { beforeEach, describe, expect, it } from "vitest";
import { createMockBridge } from "../src/lib/bridge-mock";
import { posterSrc } from "../src/lib/format";
import { createLogger, redact } from "../src/lib/log";
import { igCall, igCost, LeaseLostError } from "../src/pipeline/bridge-call";
import { exportFileNames, exportFolderName, sanitizeName, submissionCsv } from "../src/pipeline/export-naming";
import { PipelineRunner } from "../src/pipeline/loop";
import type { JobHandler } from "../src/pipeline/types";
import { makeCtx, WORKER } from "./helpers/ctx";
import { FakeSupabase, seedHotel } from "./helpers/fake-supabase";
import { quiet } from "./helpers/quiet";

beforeEach(quiet);

describe("submission.csv formula escaping (L10)", () => {
  it("prefixes ' to cells starting with = + - @ tab CR", () => {
    const clip = { file: "a.mp4", reelUrl: null, category: "Rooms" as const, checks: [], rating: null, notes: "=1+1" };
    const csv = submissionCsv({ portalId: "P1", name: "=HYPERLINK(\"x\")", city: "+city", country: "@c" }, [clip]);
    const row = csv.split("\n")[1]!;
    expect(row).toContain(`"'=HYPERLINK(""x"")"`);
    expect(row).toMatch(/'\+city/);
    expect(row).toMatch(/'@c/);
    expect(row).toContain("'=1+1");
    const csv2 = submissionCsv({ portalId: "P2", name: "-1", city: "\tx", country: "ok" }, [clip]);
    expect(csv2.split("\n")[1]).toMatch(/^P2,"'-1",/);
    expect(csv2).toContain("'\tx");
  });
});

describe("export names never end with '.' or space (L12)", () => {
  it("trims again after truncation", () => {
    const name = `${"a".repeat(78)}. b`; // slice(0, 80) ends with ". "
    const s = sanitizeName(name);
    expect(s.length).toBeLessThanOrEqual(80);
    expect(s).not.toMatch(/[.\s]$/);
    expect(sanitizeName(`${"b".repeat(79)}.c`)).toBe("b".repeat(79));
    expect(exportFolderName("P1", `${"c".repeat(79)} d`)).toBe(`P1 - ${"c".repeat(79)}`);
    expect(exportFileNames("P1", `${"d".repeat(79)}.x`, [{ clipId: "1", category: "Rooms", slot: 1, localName: "a.mp4" }])[0]!.to).toBe(`${"d".repeat(79)}_Rooms_01.mp4`);
  });
});

describe("log redaction of secret-looking strings (L11)", () => {
  it("masks sk-ant keys, bearer tokens and JWTs inside any string, also in errors and deep objects", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl";
    const out = JSON.stringify(redact({
      msg: "key sk-ant-api03-AbC_d-123 failed",
      nested: { header: `Bearer ${jwt}`, list: [`token=${jwt}`] },
      err: new Error("401 for sk-ant-xyz"),
      deep: { a: { b: { c: { d: { e: { f: { g: "sk-ant-deep" } } } } } } },
    }));
    expect(out).not.toMatch(/sk-ant-/);
    expect(out).not.toContain("eyJhbGci");
    expect(out).toContain("[redacted]");
    expect(redact("plain text")).toBe("plain text");
    expect(redact({ inputTokens: 5 })).toEqual({ inputTokens: 5 });
    createLogger("t").info({ note: "sk-ant-should-not-print" }, "x"); // smoke: no throw
  });
});

describe("poster src (L9)", () => {
  it("only data:image/jpeg;base64 with a strict base64 body", () => {
    expect(posterSrc("/9j/4AAQ")).toBe("data:image/jpeg;base64,/9j/4AAQ");
    expect(posterSrc("data:image/jpeg;base64,/9j/4AAQ")).toBe("data:image/jpeg;base64,/9j/4AAQ");
    expect(posterSrc("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(posterSrc("https://evil.example/x.jpg")).toBeNull();
    expect(posterSrc("abc\"><x")).toBeNull();
    expect(posterSrc(null)).toBeNull();
  });
});

describe("IG budget per real request (M3)", () => {
  it("estimates cost per kind", () => {
    expect(igCost({ kind: "ig.search" })).toBe(1);
    expect(igCost({ kind: "ig.profile" })).toBe(1);
    expect(igCost({ kind: "ig.listReels", limit: 60 })).toBe(6);
    expect(igCost({ kind: "ig.listReels", limit: 5 })).toBe(2);
    expect(igCost({ kind: "ig.listReels", limit: 13 })).toBe(3);
    expect(igCost({ kind: "reel.download" })).toBe(1);
    expect(igCost({ kind: "reel.download" }, { rawLocal: true })).toBe(0);
    expect(igCost({ kind: "ig.coverSheet" })).toBe(0);
  });

  it("ig.listReels takes ceil(limit/12)+1 units before the call", async () => {
    const db = new FakeSupabase();
    db.budgetLeft = 10;
    const ctx = makeCtx(db, createMockBridge());
    await igCall(ctx, { kind: "ig.listReels", username: "hotelmi", limit: 60 }).catch(() => undefined);
    expect(db.calls("web_ig_take_budget")).toEqual([{ p_worker: ctx.workerId, p_n: 6 }]);
  });

  it("cost 0 (raw file local): no budget RPC", async () => {
    const db = new FakeSupabase();
    const ctx = makeCtx(db, createMockBridge());
    await igCall(ctx, { kind: "reel.download", hotelId: "33333333-3333-4333-8333-333333333333", code: "ABC" }, { cost: 0 }).catch(() => undefined);
    expect(db.calls("web_ig_take_budget")).toHaveLength(0);
  });
});

describe("lease lost aborts the handler (M5)", () => {
  it("touch=false -> signal aborted, DB refuses new queries, job neither completed nor failed", async () => {
    const db = new FakeSupabase();
    const h = seedHotel(db);
    const j = db.enqueue("scout_reels", { hotelId: h.id });
    db.rpcOverrides.web_touch_job = () => ({ data: false, error: null });
    let sawAbort = false;
    let dbErr: unknown = null;
    const slow: JobHandler = async (_job, ctx) => {
      await new Promise<void>((resolve) => ctx.signal!.addEventListener("abort", () => resolve(), { once: true }));
      sawAbort = ctx.signal!.aborted;
      try {
        ctx.supabase.from("reels").update({ picked: true });
      } catch (e) {
        dbErr = e;
      }
      throw dbErr;
    };
    const r = new PipelineRunner({ supabase: db as never, bridge: createMockBridge(), userId: "user-1", workerId: WORKER, log: createLogger("test"), handlers: { scout_reels: slow }, touchMs: 5 });
    expect(await r.tick()).toBe(true);
    expect(sawAbort).toBe(true);
    expect(dbErr).toBeInstanceOf(LeaseLostError);
    expect(db.calls("web_complete_job")).toHaveLength(0);
    expect(db.calls("web_fail_job")).toHaveLength(0);
    expect(j.status).toBe("running");
    expect(r.counts).toEqual({ done: 0, failed: 0, retried: 0 });
  });

  it("handler that finishes after the lease was lost is not completed", async () => {
    const db = new FakeSupabase();
    const h = seedHotel(db);
    db.enqueue("scout_reels", { hotelId: h.id });
    db.rpcOverrides.web_touch_job = () => ({ data: false, error: null });
    const r = new PipelineRunner({
      supabase: db as never, bridge: createMockBridge(), userId: "user-1", workerId: WORKER, log: createLogger("test"), touchMs: 5,
      handlers: { scout_reels: (async (_j, ctx) => { await new Promise((res) => ctx.signal!.addEventListener("abort", res, { once: true })); }) as JobHandler },
    });
    await r.tick();
    expect(db.calls("web_complete_job")).toHaveLength(0);
    expect(db.calls("web_fail_job")).toHaveLength(0);
  });
});
