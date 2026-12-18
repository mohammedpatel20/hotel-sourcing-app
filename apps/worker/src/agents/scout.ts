import { createHash } from "node:crypto";
import { CATEGORY_SLUGS, REJECT_CODES } from "@hsa/shared/rules";
import { ScoutOutput, type ScoutInput, type ScoutReel } from "@hsa/shared/schemas";
import { coverGrid } from "../media";
import { SCOUT_JSON } from "./json-schemas";
import { callLlm, modelFor, type LlmCtx, type LlmUsage } from "./llm";

/** Covers per Scout call (one grid image each). 30 = 6 x 5 tiles of 256 px. */
export const SCOUT_BATCH = 30;
export const SCOUT_COLS = 6;

export interface ScoutReelIn {
  code: string;
  caption: string | null;
  durationS: number | null;
  /** local path of the cover jpg (null/unreadable -> blank tile) */
  coverPath: string | null;
}

export interface ScoutRunInput {
  hotelName: string;
  city: string | null;
  handle: string;
  accountType: ScoutInput["accountType"];
  reels: ScoutReelIn[];
}

const h32 = (s: string) => createHash("sha256").update(s).digest().readUInt32BE(0);

/** Synthetic Scout (replay miss): category/score from a hash of the code; ~25% unusable. */
export function syntheticScout(input: ScoutInput): ScoutOutput {
  const reels: ScoutReel[] = input.reels.map(({ code }) => {
    const h = h32(code);
    const k = h % 8;
    const category = k < CATEGORY_SLUGS.length ? CATEGORY_SLUGS[k]! : null;
    return {
      code,
      category,
      rejectReasons: category ? [] : [REJECT_CODES[(h >>> 4) % REJECT_CODES.length]!],
      score: Math.round((((h >>> 8) % 90) / 100 + 0.1) * 100) / 100,
    };
  });
  const usable = reels.filter((r) => r.category).length;
  return { reels, coverage: Math.min(1, Math.round((usable / 10) * 100) / 100), verdict: usable >= 5 ? "go" : "skip" };
}

/**
 * Scout all reels in batches of SCOUT_BATCH (one grid per call). Returns one ScoutReel per input reel, in input order.
 * Reels the model skipped come back as unusable (category null, ["generic"]).
 */
export async function runScout(
  input: ScoutRunInput,
  ctx: LlmCtx,
): Promise<{ reels: ScoutReel[]; grids: Buffer[]; usage: LlmUsage; costUsd: number }> {
  const out = new Map<string, ScoutReel>();
  const grids: Buffer[] = [];
  const usage: LlmUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  let cost = 0;
  for (let i = 0; i < input.reels.length; i += SCOUT_BATCH) {
    const batch = input.reels.slice(i, i + SCOUT_BATCH);
    const grid = await coverGrid(batch.map((r) => r.coverPath ?? "/nonexistent"), SCOUT_COLS, 256, ctx.log);
    grids.push(grid);
    const agentInput: ScoutInput = {
      hotelName: input.hotelName,
      city: input.city,
      handle: input.handle,
      accountType: input.accountType,
      reels: batch.map((r, k) => ({ tile: k + 1, code: r.code, caption: r.caption ? r.caption.slice(0, 300) : null, durationS: r.durationS })),
    };
    const r = await callLlm(
      {
        agent: "scout",
        model: modelFor("vision"),
        input: agentInput,
        image: grid,
        schema: ScoutOutput,
        jsonSchema: SCOUT_JSON,
        maxTokens: Math.min(4000, 200 + batch.length * 40),
        synthetic: () => syntheticScout(agentInput),
      },
      ctx,
    );
    for (const k of Object.keys(usage) as (keyof LlmUsage)[]) usage[k] += r.usage[k];
    cost += r.costUsd;
    const codes = new Set(batch.map((b) => b.code));
    for (const reel of r.output.reels) if (codes.has(reel.code)) out.set(reel.code, reel);
  }
  const missing = input.reels.filter((r) => !out.has(r.code)).map((r) => r.code);
  if (missing.length) ctx.log.warn({ missing }, "scout omitted reels; marking unusable");
  return {
    reels: input.reels.map((r) => out.get(r.code) ?? { code: r.code, category: null, rejectReasons: ["generic"], score: 0 }),
    grids,
    usage,
    costUsd: Math.round(cost * 1e6) / 1e6,
  };
}
