import { checkCuts, ReviserInput, ReviserOutput } from "@hsa/shared/schemas";
import { TRIM } from "@hsa/shared/rules";
import { REVISER_JSON } from "./json-schemas";
import { callLlm, modelFor, type LlmCtx, type LlmResult } from "./llm";

const r1 = (n: number) => Math.round(n * 10) / 10;
const sameCuts = (a: { start: number; end: number }[], b: { start: number; end: number }[]) =>
  a.length === b.length && a.every((s, i) => Math.abs(s.start - b[i]!.start) < 0.05 && Math.abs(s.end - b[i]!.end) < 0.05);

/** Synthetic Reviser (replay miss): trim 1 s more off both ends of the previous cuts; too short -> replace. */
export function syntheticReviser(input: ReviserInput): ReviserOutput {
  const prev = input.previous.cuts;
  if (prev.length === 0) return { replace: true, cuts: [], issues: [] };
  const cuts = prev.map((s) => ({ ...s }));
  cuts[0]!.start = r1(cuts[0]!.start + 1);
  cuts[cuts.length - 1]!.end = r1(cuts[cuts.length - 1]!.end - 1);
  const total = cuts.reduce((n, s) => n + s.end - s.start, 0);
  if (total < 3 || cuts.some((s) => s.end - s.start < TRIM.minSegmentS)) return { replace: true, cuts: [], issues: [] };
  return { replace: false, cuts, issues: [] };
}

export async function runReviser(input: ReviserInput, image: Buffer, ctx: LlmCtx): Promise<LlmResult<ReviserOutput>> {
  const parsed = ReviserInput.parse(input);
  const schema = ReviserOutput.superRefine((o, c) => {
    if (o.replace) return;
    for (const p of checkCuts(o.cuts, parsed.durationS)) c.addIssue({ code: "custom", message: p, path: ["cuts"] });
    if (sameCuts(o.cuts, parsed.previous.cuts)) c.addIssue({ code: "custom", message: "new cuts must differ from previous.cuts", path: ["cuts"] });
  });
  return callLlm(
    {
      agent: "reviser",
      model: modelFor("vision"),
      input: parsed,
      image,
      schema,
      jsonSchema: REVISER_JSON,
      maxTokens: 400,
      synthetic: () => syntheticReviser(parsed),
    },
    ctx,
  );
}
