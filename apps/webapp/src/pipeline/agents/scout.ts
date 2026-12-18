import { CATEGORY_SLUGS, REJECT_CODES } from "@hsa/shared/rules";
import { ScoutOutput, type ScoutInput, type ScoutReel } from "@hsa/shared/schemas";
import { SCOUT_JSON } from "../json-schemas";
import { callLlm, modelFor, type LlmCtx, type LlmResult } from "../llm";

/** Covers per Scout call = max tiles per ig.coverSheet. */
export const SCOUT_BATCH = 20;

/** FNV-1a 32-bit (sync, deterministic; the synthetic outputs only need stability, not crypto). */
export function h32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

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

/** One Scout call: one cover contact sheet (<= SCOUT_BATCH tiles) + the reels' text. */
export async function runScoutBatch(input: ScoutInput, sheetB64: string | undefined, ctx: LlmCtx): Promise<LlmResult<ScoutOutput>> {
  return callLlm(
    {
      agent: "scout",
      model: modelFor("vision"),
      input,
      ...(sheetB64 ? { imageB64: sheetB64 } : {}),
      schema: ScoutOutput,
      jsonSchema: SCOUT_JSON,
      maxTokens: Math.min(4000, 200 + input.reels.length * 40),
      synthetic: () => syntheticScout(input),
    },
    ctx,
  );
}
