import { FinderInput, FinderOutput } from "@hsa/shared/schemas";
import { FINDER_JSON } from "../json-schemas";
import { callLlm, modelFor, type LlmCtx, type LlmResult } from "../llm";

const FILLER = new Set(["hotel", "hotels", "the", "by", "and", "a", "an", "at", "in", "of", "de", "la", "le", "resort", "spa"]);
const plain = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
/** Share (0..1) of the hotel name's telling words found in the account's handle or display name. */
export function nameMatch(hotelName: string, c: { handle: string; fullName?: string | undefined }): number {
  const words = plain(hotelName).split(/[^\p{L}\p{N}]+/u).filter((w) => w && !FILLER.has(w));
  const hay = `${plain(c.handle).replace(/[._]/g, "")} ${plain(c.fullName ?? "")}`;
  return words.length ? words.filter((w) => hay.includes(w)).length / words.length : 0;
}

/** Test mode (no AI): the given account, else the candidate whose name clearly matches, else none (the user is asked). Never a guess. */
export function syntheticFinder(input: FinderInput): FinderOutput {
  const hint = input.igHint?.replace(/^@/, "").trim();
  if (hint) return { handle: hint, accountType: "hotel", confidence: 0.7, evidence: "test mode: account given with the hotel" };
  const best = input.candidates.map((c) => ({ c, m: nameMatch(input.hotelName, c) })).sort((a, b) => b.m - a.m)[0];
  if (best && best.m >= 0.75) return { handle: best.c.handle, accountType: "hotel", confidence: 0.5, evidence: "test mode: name matches" };
  return { handle: null, accountType: "none", confidence: 0.2, evidence: "test mode: no candidate with a matching name" };
}

export async function runFinder(input: FinderInput, ctx: LlmCtx): Promise<LlmResult<FinderOutput>> {
  const parsed = FinderInput.parse(input);
  return callLlm(
    { agent: "finder", model: modelFor("small"), input: parsed, schema: FinderOutput, jsonSchema: FINDER_JSON, maxTokens: 300, synthetic: () => syntheticFinder(parsed) },
    ctx,
  );
}
