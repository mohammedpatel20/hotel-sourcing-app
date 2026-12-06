import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import type { Logger } from "@hsa/shared/logger";
import { FatalError, RetryableError } from "@hsa/shared/jobs";

// One Claude client wrapper for all runtime agents.
// LLM_MODE=replay (default): fixtures/llm/{agent}/{key}.json, miss -> deterministic synthetic output (warn llm_replay_miss).
// LLM_MODE=live: real call; rules.md + agent prompt as cached system blocks; image = one JPEG contact sheet;
// JSON via structured outputs (output_config.format), zod-validated, one corrective retry. LLM_RECORD=1 saves fixtures.

export type AgentName = "finder" | "scout" | "inspector" | "reviser";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

export function modelFor(tier: "small" | "vision"): string {
  return tier === "small"
    ? (process.env.ANTHROPIC_MODEL_SMALL ?? "claude-haiku-5-5")
    : (process.env.ANTHROPIC_MODEL_VISION ?? "claude-sonnet-5-5");
}

/** USD per 1M tokens. Cache write = 5-minute TTL (1.25x input). */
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

export function costUsd(model: string, u: LlmUsage): number {
  const p = PRICING[model];
  if (!p) return 0;
  const c = (u.inputTokens * p.input + u.outputTokens * p.output + u.cacheReadTokens * p.cacheRead + u.cacheWriteTokens * p.cacheWrite) / 1e6;
  return Math.round(c * 1e6) / 1e6;
}

// ---- prompts ----
const promptCache = new Map<string, string>();
export function loadPrompt(name: "rules" | AgentName): string {
  const hit = promptCache.get(name);
  if (hit) return hit;
  let path: string;
  try {
    path = createRequire(import.meta.url).resolve(`@hsa/shared/prompts/${name}.md`);
  } catch {
    path = join(REPO_ROOT, "packages/shared/src/prompts", `${name}.md`);
  }
  const text = readFileSync(path, "utf8");
  promptCache.set(name, text);
  return text;
}

export function fixturesDir(): string {
  const d = process.env.FIXTURES_DIR ?? "./fixtures";
  return isAbsolute(d) ? d : join(REPO_ROOT, d);
}

// ---- call ----
export interface LlmCtx {
  log: Logger;
  emit(kind: string, data?: object): Promise<void>;
  jobId?: string;
}

export interface LlmRequest<T> {
  agent: AgentName;
  model: string;
  /** JSON put in the user message (after the image) */
  input: unknown;
  /** one JPEG contact sheet */
  image?: Buffer;
  schema: z.ZodType<T>;
  /** JSON Schema for structured outputs (no numeric/length constraints; zod checks those) */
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

interface Fixture {
  agent: AgentName;
  model: string;
  key: string;
  output: unknown;
  usage: LlmUsage;
  recordedAt: string;
}

const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

export function userText(input: unknown): string {
  return JSON.stringify(input);
}

/** Replay key = sha256(model + system + user content incl. image hash). */
export function replayKey(agent: AgentName, model: string, input: unknown, image?: Buffer): string {
  const system = loadPrompt("rules") + "\n" + loadPrompt(agent);
  return sha256([model, system, userText(input), image ? `image:${sha256(image)}` : ""].join("\n\u0000"));
}

/** Thinking off where the model allows it: JSON-only classification, tight max_tokens. */
function thinkingFor(model: string): Anthropic.ThinkingConfigParam | undefined {
  if (model.startsWith("claude-haiku-5")) return { type: "disabled" };
  if (model.startsWith("claude-sonnet-5-5")) return { type: "between_tools" };
  return undefined;
}

let client: Anthropic | undefined;
function anthropic(): Anthropic {
  client ??= new Anthropic({ maxRetries: 2 });
  return client;
}
/** Tests inject a fake client. */
export function setAnthropicClient(c: Anthropic | undefined) {
  client = c;
}

function extractText(msg: Anthropic.Message): string {
  return msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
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

function parseJson<T>(schema: z.ZodType<T>, text: string): { ok: true; value: T } | { ok: false; error: string } {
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

async function callLive<T>(req: LlmRequest<T>, log: Logger): Promise<{ output: T; usage: LlmUsage }> {
  const system: Anthropic.TextBlockParam[] = [
    { type: "text", text: loadPrompt("rules"), cache_control: { type: "ephemeral" } },
    { type: "text", text: loadPrompt(req.agent), cache_control: { type: "ephemeral" } },
  ];
  const content: Anthropic.ContentBlockParam[] = [];
  if (req.image) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: req.image.toString("base64") } });
  content.push({ type: "text", text: userText(req.input) });
  const messages: Anthropic.MessageParam[] = [{ role: "user", content }];
  const thinking = thinkingFor(req.model);
  let usage: LlmUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

  for (let attempt = 1; attempt <= 2; attempt++) {
    let msg: Anthropic.Message;
    try {
      msg = await anthropic().messages.create({
        model: req.model,
        max_tokens: req.maxTokens,
        system,
        messages,
        ...(thinking ? { thinking } : {}),
        output_config: { effort: "low", format: { type: "json_schema", schema: req.jsonSchema } },
      });
    } catch (err) {
      throw mapApiError(err);
    }
    usage = addUsage(usage, usageOf(msg));
    if (msg.stop_reason === "refusal") throw new FatalError(`${req.agent}: model refused`);
    const text = extractText(msg);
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
  const mode = process.env.LLM_MODE === "live" ? "live" : "replay";
  const key = replayKey(req.agent, req.model, req.input, req.image);
  const file = join(fixturesDir(), "llm", req.agent, `${key}.json`);
  const t0 = performance.now();
  let output: T;
  let usage: LlmUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  let source: LlmResult<T>["source"];

  if (mode === "live") {
    const r = await callLive(req, ctx.log);
    output = r.output;
    usage = r.usage;
    source = "live";
    if (process.env.LLM_RECORD === "1") {
      const fx: Fixture = { agent: req.agent, model: req.model, key, output: r.output, usage, recordedAt: new Date().toISOString() };
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(fx, null, 2) + "\n");
      ctx.log.debug({ agent: req.agent, file }, "llm response recorded");
    }
  } else {
    const fx = existsSync(file) ? (JSON.parse(await readFile(file, "utf8")) as Fixture) : null;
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
  await ctx.emit("llm_call", data);
  return { output, usage, costUsd: cost, durationMs, source };
}
