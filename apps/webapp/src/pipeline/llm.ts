// Claude client for the runtime agents, in the browser. Port of apps/worker/src/agents/llm.ts.
// replay (default): fixtures/llm/{agent}/{key}.json bundled by ./replay-fixtures.ts; miss -> deterministic synthetic
//   output (warn llm_replay_miss). live: real call with dangerouslyAllowBrowser; rules.md + agent prompt as cached
//   system blocks; image = one JPEG contact sheet; JSON via structured outputs, zod-validated, one corrective retry.
// Every call logs llm_call (model, tokens, costUsd, durationMs) and writes an events row kind llm_call.
// Config comes from configureLlm() (index.ts reads VITE_LLM_MODE and the key from app_secrets); no import.meta.env here.
import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import type { Logger } from "../lib/log";
import { FatalError, RetryableError } from "./errors";
import { PROMPTS, type AgentName } from "./prompts";

export type { AgentName };
export type LlmMode = "live" | "replay";

export const MODELS = { small: "claude-haiku-5-5", vision: "claude-sonnet-5-5" } as const;
export function modelFor(tier: "small" | "vision"): string {
  return MODELS[tier];
}

/** USD per 1M tokens. Cache write = 5-minute TTL (1.25x input). Same table as the MVP. */
export const PRICING: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
};

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}
const ZERO: LlmUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

export function costUsd(model: string, u: LlmUsage): number {
  const p = PRICING[model];
  if (!p) return 0;
  const c = (u.inputTokens * p.input + u.outputTokens * p.output + u.cacheReadTokens * p.cacheRead + u.cacheWriteTokens * p.cacheWrite) / 1e6;
  return Math.round(c * 1e6) / 1e6;
}

export interface ReplayFixture {
  agent: AgentName;
  model: string;
  key: string;
  output: unknown;
  usage: LlmUsage;
  recordedAt?: string;
}

interface LlmConfig {
  mode: LlmMode;
  apiKey: string | null;
  /** "{agent}/{key}" -> fixture */
  replay: Map<string, ReplayFixture>;
}
const config: LlmConfig = { mode: "replay", apiKey: null, replay: new Map() };
let client: Anthropic | undefined;

export function configureLlm(c: { mode?: LlmMode; apiKey?: string | null; replay?: Map<string, ReplayFixture> }): void {
  if (c.mode) config.mode = c.mode;
  if (c.apiKey !== undefined && c.apiKey !== config.apiKey) {
    config.apiKey = c.apiKey;
    client = undefined;
  }
  if (c.replay) config.replay = c.replay;
}
export function llmMode(): LlmMode {
  return config.mode;
}
/** Tests inject a fake client. */
export function setAnthropicClient(c: Anthropic | undefined): void {
  client = c;
}
function anthropic(): Anthropic {
  if (client) return client;
  if (!config.apiKey || config.apiKey === "replay-mode") throw new FatalError("anthropic api key not loaded (app_secrets.anthropic_api_key)");
  client = new Anthropic({ apiKey: config.apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
  return client;
}

// ---- hashing (Web Crypto; also available in Node >= 20) ----
const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return hex(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
}
export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function userText(input: unknown): string {
  return JSON.stringify(input);
}
export function systemPrompt(agent: AgentName): string {
  return PROMPTS.rules + "\n" + PROMPTS[agent];
}

/** Replay key = sha256(model + system + user content incl. image hash). Same scheme as the MVP worker. */
export async function replayKey(agent: AgentName, model: string, input: unknown, imageB64?: string): Promise<string> {
  const img = imageB64 ? `image:${await sha256Hex(b64ToBytes(imageB64))}` : "";
  return sha256Hex([model, systemPrompt(agent), userText(input), img].join("\n\u0000"));
}

// ---- call ----
export interface LlmCtx {
  log: Logger;
  emit(kind: string, data?: object): Promise<void>;
  jobId?: string;
  /** Job lease signal: aborted -> the request is cancelled and no result is used. */
  signal?: AbortSignal;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw Object.assign(new Error("job lease lost; llm call aborted"), { name: "LeaseLostError" });
}

export interface LlmRequest<T> {
  agent: AgentName;
  model: string;
  input: unknown;
  /** one JPEG contact sheet, base64 */
  imageB64?: string;
  schema: z.ZodType<T>;
  jsonSchema: Record<string, unknown>;
  maxTokens: number;
  /** deterministic schema-valid output used on replay miss */
  synthetic: () => T;
}

export interface LlmResult<T> {
  output: T;
  usage: LlmUsage;
  costUsd: number;
  durationMs: number;
  source: "live" | "replay" | "synthetic";
}

function thinkingFor(model: string): Anthropic.ThinkingConfigParam | undefined {
  if (model.startsWith("claude-haiku-5")) return { type: "disabled" };
  if (model.startsWith("claude-sonnet-5-5")) return { type: "between_tools" };
  return undefined;
}

function usageOf(msg: Anthropic.Message): LlmUsage {
  return {
    inputTokens: msg.usage.input_tokens ?? 0,
    outputTokens: msg.usage.output_tokens ?? 0,
    cacheReadTokens: msg.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: msg.usage.cache_creation_input_tokens ?? 0,
  };
}
const addUsage = (a: LlmUsage, b: LlmUsage): LlmUsage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
});

export function parseJson<T>(schema: z.ZodType<T>, text: string): { ok: true; value: T } | { ok: false; error: string } {
  let raw: unknown;
  try {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    raw = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
  } catch (e) {
    return { ok: false, error: `invalid JSON: ${(e as Error).message}` };
  }
  const r = schema.safeParse(raw);
  return r.success ? { ok: true, value: r.data } : { ok: false, error: r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ") };
}

function mapApiError(err: unknown): Error {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError || err instanceof Anthropic.BadRequestError || err instanceof Anthropic.NotFoundError) {
    return new FatalError(`anthropic ${err.status}: ${err.message}`, { cause: err });
  }
  if (err instanceof Anthropic.APIError || err instanceof Anthropic.APIConnectionError) {
    return new RetryableError(`anthropic: ${err.message}`, { cause: err });
  }
  return err as Error;
}

async function callLive<T>(req: LlmRequest<T>, log: Logger, signal?: AbortSignal): Promise<{ output: T; usage: LlmUsage }> {
  const system: Anthropic.TextBlockParam[] = [
    { type: "text", text: PROMPTS.rules, cache_control: { type: "ephemeral" } },
    { type: "text", text: PROMPTS[req.agent], cache_control: { type: "ephemeral" } },
  ];
  const content: Anthropic.ContentBlockParam[] = [];
  if (req.imageB64) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: req.imageB64 } });
  content.push({ type: "text", text: userText(req.input) });
  const messages: Anthropic.MessageParam[] = [{ role: "user", content }];
  const thinking = thinkingFor(req.model);
  let usage = ZERO;

  for (let attempt = 1; attempt <= 2; attempt++) {
    let msg: Anthropic.Message;
    throwIfAborted(signal);
    try {
      msg = await anthropic().messages.create({
        model: req.model,
        max_tokens: req.maxTokens,
        system,
        messages,
        ...(thinking ? { thinking } : {}),
        output_config: { effort: "low", format: { type: "json_schema", schema: req.jsonSchema } },
      }, signal ? { signal } : undefined);
    } catch (err) {
      throwIfAborted(signal);
      throw mapApiError(err);
    }
    usage = addUsage(usage, usageOf(msg));
    if (msg.stop_reason === "refusal") throw new FatalError(`${req.agent}: model refused`);
    const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    const parsed = parseJson(req.schema, text);
    if (parsed.ok) return { output: parsed.value, usage };
    log.warn({ agent: req.agent, attempt, stopReason: msg.stop_reason, error: parsed.error }, "llm output failed schema");
    if (attempt === 2) throw new RetryableError(`${req.agent}: output failed schema twice: ${parsed.error}`);
    messages.push({ role: "assistant", content: text || "{}" });
    messages.push({ role: "user", content: `That JSON failed validation: ${parsed.error}. Return the corrected JSON object only.` });
  }
  throw new Error("unreachable");
}

export async function callLlm<T>(req: LlmRequest<T>, ctx: LlmCtx): Promise<LlmResult<T>> {
  const t0 = performance.now();
  let output: T;
  let usage = ZERO;
  let source: LlmResult<T>["source"];

  throwIfAborted(ctx.signal);
  if (config.mode === "live") {
    const r = await callLive(req, ctx.log, ctx.signal);
    output = r.output;
    usage = r.usage;
    source = "live";
  } else {
    const key = await replayKey(req.agent, req.model, req.input, req.imageB64);
    const fx = config.replay.get(`${req.agent}/${key}`) ?? null;
    const parsed = fx ? req.schema.safeParse(fx.output) : null;
    if (fx && parsed?.success) {
      output = parsed.data;
      usage = fx.usage;
      source = "replay";
    } else {
      ctx.log.warn({ agent: req.agent, key, invalidFixture: Boolean(fx) }, "llm_replay_miss");
      output = req.schema.parse(req.synthetic());
      source = "synthetic";
    }
  }

  const durationMs = Math.round(performance.now() - t0);
  const cost = source === "live" ? costUsd(req.model, usage) : 0;
  const data = { agent: req.agent, model: req.model, ...usage, costUsd: cost, durationMs, replay: source !== "live", ...(ctx.jobId ? { jobId: ctx.jobId } : {}) };
  ctx.log.info({ ...data, source }, "llm_call");
  await ctx.emit("llm_call", data); // still recorded after a lost lease: the cost was spent
  throwIfAborted(ctx.signal);
  return { output, usage, costUsd: cost, durationMs, source };
}
