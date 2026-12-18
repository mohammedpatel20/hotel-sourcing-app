import { checkCuts, InspectorInput, InspectorOutput } from "@hsa/shared/schemas";
import type { LocalChecks } from "@hsa/ig-bridge";
import { INSPECTOR_JSON } from "../json-schemas";
import { callLlm, modelFor, type LlmCtx, type LlmResult } from "../llm";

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

/** Subset of the extension's local checks that helps placing cuts (sent next to InspectorInput in the user JSON). */
export function checksHint(c: LocalChecks) {
  return { sceneCutsS: c.sceneCutsS, fadeAtStartS: c.fadeAtStartS, fadeAtEndS: c.fadeAtEndS, meanLuma: Math.round(c.meanLuma), staticShot: c.staticShot };
}

export async function runInspector(input: InspectorInput, sheetB64: string, checks: LocalChecks | null, ctx: LlmCtx): Promise<LlmResult<InspectorOutput>> {
  const parsed = InspectorInput.parse(input);
  const schema = InspectorOutput.superRefine((o, c) => {
    if (o.keep) for (const p of checkCuts(o.cuts, parsed.durationS)) c.addIssue({ code: "custom", message: p, path: ["cuts"] });
  });
  return callLlm(
    {
      agent: "inspector",
      model: modelFor("vision"),
      input: checks ? { ...parsed, localChecks: checksHint(checks) } : parsed,
      imageB64: sheetB64,
      schema,
      jsonSchema: INSPECTOR_JSON,
      maxTokens: 400,
      synthetic: () => syntheticInspector(parsed),
    },
    ctx,
  );
}
