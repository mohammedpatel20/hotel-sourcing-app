import { z } from "zod";
import { HotelListItem, Verdict } from "@hsa/shared/schemas";

/** Web-only contract additions (docs/API.md "Phase 3 additions"). */
export const HotelListItemWithCost = HotelListItem.extend({ costUsd: z.number().nonnegative().optional() });
export const HotelListResponseWithCost = z.object({ hotels: z.array(HotelListItemWithCost) });
export const HotelsQuery = z.object({
  status: z.string().optional(),
  q: z.string().optional(),
  verdict: z.union([Verdict, z.literal("none")]).optional(),
});
export const CostsResponse = z.object({
  costs: z.array(z.object({ hotelId: z.string(), llmCalls: z.number().int(), costUsd: z.number() })),
  totalUsd: z.number(),
});
export type CostsResponse = z.infer<typeof CostsResponse>;
