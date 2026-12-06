import { checkCuts, InspectorInput, InspectorOutput } from "@hsa/shared/schemas";
import { INSPECTOR_JSON } from "./json-schemas";
import { callLlm, modelFor, type LlmCtx, type LlmResult } from "./llm";

/** Frame positions (% of duration) for Inspector/Reviser: dense near start and end to place cuts. */
export const INSPECT_PCTS = [1, 6, 15, 30, 50, 70, 85, 94, 99];
export const INSPECT_TILE_WIDTH = 256;
export const INSPECT_COLS = 5;

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Synthetic Inspector (replay miss): keep the reel minus 0.5 s at each end, capped at 20 s. */
export function syntheticInspector(input: InspectorInput): InspectorOutput {
  const d = input.durationS;
  if (d < 3) return { keep: false, category: null, cuts: [], issues: ["static"] };
  const edge = d > 4 ? 0.5 : 0;
  const start = r1(edge);
  const end = r1(Math.min(d - edge, start + 20));
  return { keep: true, category: input.category, cuts: [{ start, end }], issues: [] };
}

export async function runInspector(input: InspectorInput, image: Buffer, ctx: LlmCtx): Promise<LlmResult<InspectorOutput>> {
  const parsed = InspectorInput.parse(input);
  const schema = InspectorOutput.superRefine((o, c) => {
    if (o.keep) for (const p of checkCuts(o.cuts, parsed.durationS)) c.addIssue({ code: "custom", message: p, path: ["cuts"] });
  });
  return callLlm(
    {
      agent: "inspector",
      model: modelFor("vision"),
      input: parsed,
      image,
      schema,
      jsonSchema: INSPECTOR_JSON,
      maxTokens: 400,
      synthetic: () => syntheticInspector(parsed),
    },
    ctx,
  );
}
