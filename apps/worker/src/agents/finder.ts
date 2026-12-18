import { FinderInput, FinderOutput } from "@hsa/shared/schemas";
import { FINDER_JSON } from "./json-schemas";
import { callLlm, modelFor, type LlmCtx, type LlmResult } from "./llm";

/** Synthetic Finder (replay miss): igHint > first candidate > handle derived from the hotel name. */
export function syntheticFinder(input: FinderInput): FinderOutput {
  const clean = (h: string) => h.replace(/^@/, "").replace(/[^A-Za-z0-9._]/g, "").slice(0, 30);
  const hint = input.igHint ? clean(input.igHint) : "";
  if (hint) return { handle: hint, accountType: "hotel", confidence: 0.7, evidence: "synthetic: import IG hint" };
  const cand = input.candidates[0] ? clean(input.candidates[0].handle) : "";
  if (cand) return { handle: cand, accountType: "hotel", confidence: 0.5, evidence: "synthetic: first candidate" };
  const derived = clean(input.hotelName.toLowerCase());
  if (!derived) return { handle: null, accountType: "none", confidence: 0.2, evidence: "synthetic: no hint" };
  return { handle: derived, accountType: "hotel", confidence: 0.3, evidence: "synthetic: derived from hotel name" };
}

export async function runFinder(input: FinderInput, ctx: LlmCtx): Promise<LlmResult<FinderOutput>> {
  const parsed = FinderInput.parse(input);
  return callLlm(
    {
      agent: "finder",
      model: modelFor("small"),
      input: parsed,
      schema: FinderOutput,
      jsonSchema: FINDER_JSON,
      maxTokens: 300,
      synthetic: () => syntheticFinder(parsed),
    },
    ctx,
  );
}
