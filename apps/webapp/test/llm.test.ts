import type Anthropic from "@anthropic-ai/sdk";
import { FinderOutput } from "@hsa/shared/schemas";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../src/lib/log";
import { FatalError } from "../src/pipeline/errors";
import { FINDER_JSON } from "../src/pipeline/json-schemas";
import { callLlm, configureLlm, costUsd, replayKey, setAnthropicClient, type LlmRequest } from "../src/pipeline/llm";
import { PROMPTS } from "../src/pipeline/prompts";
import { quiet } from "./helpers/quiet";

const input = { hotelName: "Hotel Mi", city: "Singapore", country: "SG", igHint: null, candidates: [] };
const req = (): LlmRequest<FinderOutput> => ({
  agent: "finder", model: "claude-haiku-5-5", input, schema: FinderOutput, jsonSchema: FINDER_JSON, maxTokens: 300,
  synthetic: () => ({ handle: "synthetic", accountType: "hotel", confidence: 0.3, evidence: "synthetic" }),
});
function ctx() {
  const events: { kind: string; data: Record<string, unknown> }[] = [];
  return { events, log: createLogger("test"), jobId: "22222222-2222-4222-8222-222222222222", emit: async (kind: string, data: object = {}) => void events.push({ kind, data: data as Record<string, unknown> }) };
}
function fakeClient(texts: string[], usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 }) {
  const calls: Anthropic.MessageCreateParams[] = [];
  const client = {
    messages: {
      create: async (p: Anthropic.MessageCreateParams) => {
        calls.push(JSON.parse(JSON.stringify(p)));
        return { content: [{ type: "text", text: texts.shift() ?? "{}" }], stop_reason: "end_turn", usage };
      },
    },
  };
  return { client: client as unknown as Anthropic, calls };
}

beforeEach(quiet);
afterEach(() => setAnthropicClient(undefined));

describe("llm client", () => {
  it("prompts load via ?raw", () => {
    expect(PROMPTS.rules.length).toBeGreaterThan(100);
    expect(PROMPTS.finder).toMatch(/Finder/i);
  });

  it("replay hit: fixture keyed by sha256(model+system+user), cost 0, llm_call event", async () => {
    const key = await replayKey("finder", "claude-haiku-5-5", input);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
    configureLlm({ mode: "replay", replay: new Map([[`finder/${key}`, { agent: "finder", model: "claude-haiku-5-5", key, output: { handle: "hotelmi", accountType: "hotel", confidence: 0.9, evidence: "fixture" }, usage }]]) });
    const c = ctx();
    const r = await callLlm(req(), c);
    expect(r.source).toBe("replay");
    expect(r.output.handle).toBe("hotelmi");
    expect(c.events[0]).toMatchObject({ kind: "llm_call", data: { agent: "finder", model: "claude-haiku-5-5", inputTokens: 10, costUsd: 0, replay: true } });
  });

  it("image changes the replay key", async () => {
    const a = await replayKey("scout", "m", { x: 1 }, btoa("abc"));
    const b = await replayKey("scout", "m", { x: 1 }, btoa("abd"));
    expect(a).not.toBe(b);
  });

  it("replay miss -> synthetic", async () => {
    configureLlm({ mode: "replay", replay: new Map() });
    const r = await callLlm(req(), ctx());
    expect(r.source).toBe("synthetic");
    expect(r.output.handle).toBe("synthetic");
  });

  it("live: cached system blocks, structured output, cost from usage", async () => {
    configureLlm({ mode: "live", apiKey: "sk-test" });
    const { client, calls } = fakeClient([JSON.stringify({ handle: "hotelmi", accountType: "hotel", confidence: 0.8, evidence: "bio" })]);
    setAnthropicClient(client);
    const c = ctx();
    const r = await callLlm(req(), c);
    expect(r.source).toBe("live");
    expect(r.output.handle).toBe("hotelmi");
    const p = calls[0]! as unknown as Record<string, unknown> & { system: { cache_control?: unknown }[] };
    expect(p.model).toBe("claude-haiku-5-5");
    expect(p.system).toHaveLength(2);
    expect(p.system.every((b) => b.cache_control)).toBe(true);
    expect(p.output_config).toMatchObject({ format: { type: "json_schema" } });
    expect(p.thinking).toEqual({ type: "disabled" });
    const cost = costUsd("claude-haiku-5-5", { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 2000, cacheWriteTokens: 0 });
    expect(cost).toBeCloseTo((1000 * 0.1 + 100 * 0.5 + 2000 * 0.01) / 1e6, 9);
    expect(c.events[0]!.data).toMatchObject({ costUsd: cost, replay: false, cacheReadTokens: 2000 });
  });

  it("live: one corrective retry on schema failure, usage summed", async () => {
    configureLlm({ mode: "live", apiKey: "sk-test" });
    const { client, calls } = fakeClient(['{"handle": null, "accountType": "hotel", "confidence": 2, "evidence": "x"}', '{"handle": null, "accountType": "none", "confidence": 0.2, "evidence": "none"}']);
    setAnthropicClient(client);
    const r = await callLlm(req(), ctx());
    expect(calls).toHaveLength(2);
    expect(r.output.accountType).toBe("none");
    expect(r.usage.inputTokens).toBe(2000);
    expect(JSON.stringify(calls[1]!.messages.at(-1))).toMatch(/failed validation/);
  });

  it("live without a key -> FatalError", async () => {
    configureLlm({ mode: "live", apiKey: null });
    await expect(callLlm(req(), ctx())).rejects.toBeInstanceOf(FatalError);
    configureLlm({ mode: "replay" });
  });
});

describe("replay fixtures (import.meta.glob)", () => {
  it("loads fixtures/llm/{agent}/{key}.json into a map keyed agent/key", async () => {
    const { loadReplayFixtures } = await import("../src/pipeline/replay-fixtures");
    const m = loadReplayFixtures();
    expect(m).toBeInstanceOf(Map);
    for (const k of m.keys()) expect(k).toMatch(/^(finder|scout|inspector|reviser)\/[0-9a-f]{64}$/);
  });
});
