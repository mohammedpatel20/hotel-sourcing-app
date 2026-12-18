import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { checkCuts, FinderOutput, InspectorOutput, ReviserOutput, ScoutOutput } from "@hsa/shared/schemas";
import { runFinder, syntheticFinder } from "../src/agents/finder";
import { runInspector, syntheticInspector } from "../src/agents/inspector";
import { costUsd, replayKey, setAnthropicClient } from "../src/agents/llm";
import { syntheticReviser, runReviser } from "../src/agents/reviser";
import { syntheticScout } from "../src/agents/scout";

let dir: string;
const env = { ...process.env };
const noop = () => {};
const warn = vi.fn();
const log: any = { info: noop, debug: noop, error: noop, warn, child: () => log };
const events: any[] = [];
const ctx = { log, emit: async (kind: string, data?: object) => void events.push({ kind, data }), jobId: "00000000-0000-4000-8000-000000000001" };
const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "hsa-llm-"));
  process.env.FIXTURES_DIR = dir;
});
afterEach(() => {
  process.env.LLM_MODE = "replay";
  delete process.env.LLM_RECORD;
  setAnthropicClient(undefined);
  events.length = 0;
  warn.mockClear();
});
afterAll(async () => {
  process.env = env;
  await rm(dir, { recursive: true, force: true });
});

const finderIn = { hotelName: "Hotel Glam Milano", city: "Milan", country: "Italy", igHint: null, candidates: [] };

describe("synthetic generators produce schema-valid output", () => {
  it("finder", () => {
    expect(FinderOutput.parse(syntheticFinder({ ...finderIn, igHint: "@glam.milano" }))).toMatchObject({ handle: "glam.milano", accountType: "hotel" });
    expect(syntheticFinder(finderIn).handle).toBe("hotelglammilano");
    expect(syntheticFinder({ ...finderIn, hotelName: "!!!" })).toMatchObject({ handle: null, accountType: "none" });
  });
  it("scout is deterministic and covers every reel", () => {
    const input = { hotelName: "x", city: null, handle: "h", accountType: "hotel" as const, reels: Array.from({ length: 20 }, (_, i) => ({ tile: i + 1, code: `C${i}abc`, caption: null, durationS: 10 })) };
    const a = ScoutOutput.parse(syntheticScout(input));
    expect(a.reels.map((r) => r.code)).toEqual(input.reels.map((r) => r.code));
    expect(syntheticScout(input)).toEqual(a);
    expect(a.reels.every((r) => r.category !== null || r.rejectReasons.length > 0)).toBe(true);
  });
  it("inspector cuts pass checkCuts; short reels are rejected", () => {
    for (const d of [3.5, 8, 15, 29.9, 60]) {
      const o = InspectorOutput.parse(syntheticInspector({ category: "Views", durationS: d, frameTimesS: [] }));
      expect(o.keep).toBe(true);
      expect(checkCuts(o.cuts, d)).toEqual([]);
    }
    expect(syntheticInspector({ category: "Views", durationS: 2, frameTimesS: [] }).keep).toBe(false);
  });
  it("reviser shrinks cuts or replaces", () => {
    const base = { remark: "logo at end", category: "Rooms" as const, durationS: 20, frameTimesS: [] };
    const o = ReviserOutput.parse(syntheticReviser({ ...base, previous: { cuts: [{ start: 1, end: 10 }, { start: 12, end: 18 }], issues: [] } }));
    expect(o).toEqual({ replace: false, cuts: [{ start: 2, end: 10 }, { start: 12, end: 17 }], issues: [] });
    expect(syntheticReviser({ ...base, previous: { cuts: [{ start: 1, end: 4 }], issues: [] } }).replace).toBe(true);
  });
});

describe("callLlm replay mode", () => {
  it("miss -> synthetic, warns llm_replay_miss, emits llm_call with zero cost", async () => {
    const r = await runFinder(finderIn, ctx);
    expect(r.source).toBe("synthetic");
    expect(r.output.handle).toBe("hotelglammilano");
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ agent: "finder" }), "llm_replay_miss");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "llm_call", data: { agent: "finder", model: "claude-haiku-5-5", costUsd: 0, replay: true, jobId: ctx.jobId } });
  });

  it("hit -> fixture output", async () => {
    const key = replayKey("finder", "claude-haiku-5-5", finderIn);
    await mkdir(join(dir, "llm", "finder"), { recursive: true });
    const output = { handle: "hotelglammilano_official", accountType: "hotel", confidence: 0.95, evidence: "fixture" };
    const usage = { inputTokens: 100, outputTokens: 40, cacheReadTokens: 900, cacheWriteTokens: 0 };
    await writeFile(join(dir, "llm", "finder", `${key}.json`), JSON.stringify({ agent: "finder", model: "claude-haiku-5-5", key, output, usage }));
    const r = await runFinder(finderIn, ctx);
    expect(r.source).toBe("replay");
    expect(r.output.handle).toBe("hotelglammilano_official");
    expect(events[0].data).toMatchObject({ inputTokens: 100, cacheReadTokens: 900, replay: true });
  });

  it("image is part of the key", () => {
    const input = { category: "Views", durationS: 10, frameTimesS: [1] };
    expect(replayKey("inspector", "m", input, image)).not.toBe(replayKey("inspector", "m", input, Buffer.from([1])));
  });
});

describe("callLlm live mode (fake client)", () => {
  const msg = (text: string) => ({
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    usage: { input_tokens: 2000, output_tokens: 60, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 },
  });

  it("validates, retries once on schema failure, sums usage, records fixture", async () => {
    process.env.LLM_MODE = "live";
    process.env.LLM_RECORD = "1";
    const create = vi
      .fn()
      .mockResolvedValueOnce(msg(JSON.stringify({ keep: true, category: "Views", cuts: [{ start: 0, end: 40 }], issues: [] })))
      .mockResolvedValueOnce(msg(JSON.stringify({ keep: true, category: "Views", cuts: [{ start: 0.5, end: 9 }], issues: [] })));
    setAnthropicClient({ messages: { create } } as any);
    const input = { category: "Views" as const, durationS: 12, width: 1080, height: 1920, frameTimesS: [0.1, 6, 11.9] };
    const r = await runInspector(input, image, ctx);
    expect(r.source).toBe("live");
    expect(r.output.cuts).toEqual([{ start: 0.5, end: 9 }]);
    expect(create).toHaveBeenCalledTimes(2);
    const req = create.mock.calls[0]![0];
    expect(req.model).toBe("claude-sonnet-5-5");
    expect(req.max_tokens).toBeLessThanOrEqual(800);
    expect(req.system).toHaveLength(2);
    expect(req.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(req.messages[0].content[0]).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/jpeg" } });
    expect(req.output_config.format.type).toBe("json_schema");
    const retryReq = create.mock.calls[1]![0];
    expect(retryReq.messages).toHaveLength(3);
    expect(retryReq.messages[2].content).toContain("failed validation");
    // usage summed over both calls; sonnet 5.5: $2 in, $10 out, $0.10 cache read per 1M
    expect(r.usage).toEqual({ inputTokens: 4000, outputTokens: 120, cacheReadTokens: 2000, cacheWriteTokens: 0 });
    expect(r.costUsd).toBeCloseTo((4000 * 2 + 120 * 10 + 2000 * 0.1) / 1e6, 8);
    expect(events[0].data).toMatchObject({ replay: false, agent: "inspector" });
    const files = await readdir(join(dir, "llm", "inspector"));
    expect(files).toHaveLength(1);
    const fx = JSON.parse(await readFile(join(dir, "llm", "inspector", files[0]!), "utf8"));
    expect(fx.output.cuts).toEqual([{ start: 0.5, end: 9 }]);

    // the recorded fixture replays
    process.env.LLM_MODE = "replay";
    const again = await runInspector(input, image, ctx);
    expect(again.source).toBe("replay");
  });

  it("two schema failures -> RetryableError; refusal -> FatalError", async () => {
    process.env.LLM_MODE = "live";
    const bad = msg(JSON.stringify({ replace: false, cuts: [{ start: 1, end: 5 }], issues: [] })); // same as previous
    setAnthropicClient({ messages: { create: vi.fn().mockResolvedValue(bad) } } as any);
    const input = { remark: "shorter", category: "Rooms" as const, durationS: 10, previous: { cuts: [{ start: 1, end: 5 }], issues: [] }, frameTimesS: [] };
    await expect(runReviser(input, image, ctx)).rejects.toMatchObject({ name: "RetryableError" });
    setAnthropicClient({ messages: { create: vi.fn().mockResolvedValue({ ...bad, stop_reason: "refusal" }) } } as any);
    await expect(runReviser(input, image, ctx)).rejects.toMatchObject({ name: "FatalError" });
  });
});

describe("costUsd", () => {
  it("haiku 5.5 and unknown models", () => {
    expect(costUsd("claude-haiku-5-5", { inputTokens: 1e6, outputTokens: 1e6, cacheReadTokens: 1e6, cacheWriteTokens: 1e6 })).toBeCloseTo(0.1 + 0.5 + 0.01 + 0.125, 6);
    expect(costUsd("other", { inputTokens: 5, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBe(0);
  });
});
