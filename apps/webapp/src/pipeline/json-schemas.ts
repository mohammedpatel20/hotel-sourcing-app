import { CATEGORY_SLUGS, REJECT_CODES } from "@hsa/shared/rules";

// JSON Schemas for structured outputs (output_config.format). Port of apps/worker/src/agents/json-schemas.ts.
// No numeric/length constraints (unsupported by structured outputs); zod re-validates everything after the call.

const obj = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const nullable = (s: Record<string, unknown>) => ({ anyOf: [s, { type: "null" }] });
const category = { type: "string", enum: [...CATEGORY_SLUGS] };
const rejectCodes = { type: "array", items: { type: "string", enum: [...REJECT_CODES] } };
const cuts = { type: "array", items: obj({ start: { type: "number" }, end: { type: "number" } }) };

export const FINDER_JSON = obj({
  handle: nullable({ type: "string" }),
  accountType: { type: "string", enum: ["hotel", "chain", "none"] },
  confidence: { type: "number" },
  evidence: { type: "string" },
});

export const SCOUT_JSON = obj({
  reels: {
    type: "array",
    items: obj({ code: { type: "string" }, category: nullable(category), rejectReasons: rejectCodes, score: { type: "number" } }),
  },
  coverage: { type: "number" },
  verdict: { type: "string", enum: ["go", "skip"] },
});

export const INSPECTOR_JSON = obj({ keep: { type: "boolean" }, category: nullable(category), cuts, issues: rejectCodes });

export const REVISER_JSON = obj({ replace: { type: "boolean" }, cuts, issues: rejectCodes });
