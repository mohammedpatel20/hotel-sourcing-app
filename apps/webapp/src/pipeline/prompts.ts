// Runtime agent prompts (same files as the MVP worker), bundled as text by Vite `?raw`.
import finder from "@hsa/shared/prompts/finder.md?raw";
import inspector from "@hsa/shared/prompts/inspector.md?raw";
import reviser from "@hsa/shared/prompts/reviser.md?raw";
import rules from "@hsa/shared/prompts/rules.md?raw";
import scout from "@hsa/shared/prompts/scout.md?raw";

export type AgentName = "finder" | "scout" | "inspector" | "reviser";
export const PROMPTS: Record<"rules" | AgentName, string> = { rules, finder, scout, inspector, reviser };
